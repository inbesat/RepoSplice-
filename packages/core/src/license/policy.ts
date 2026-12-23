// License policy evaluation engine (P-127).
//
// Converges all license signals (scan, matrix, GPL, dual, unknown, deep scan)
// into a single policy verdict that gates C creation. Side-effect-free and
// trivially testable.

import { checkCompatibility } from './compat.js';
import { parseLicenses, normalizeToSPDX } from './spdx.js';
import { isFlaggedAsUnknown } from './unknown.js';
import type {
  LicensePolicy,
  CompatibilityResult,
  LicenseReport,
  DualDecision,
  GplWarning,
  UnknownLicense,
  DeepScanResult,
  NoticeResult,
  GeneratedLicense,
  DeclaredLicense,
} from './types.js';

interface LicenseAggregateFields {
  declared: DeclaredLicense[];
  unknown: UnknownLicense[];
  gplWarnings: GplWarning[];
  matrix: CompatibilityResult;
  dual: DualDecision[];
  deep: DeepScanResult | null;
  notice?: NoticeResult;
  generatedLicense?: GeneratedLicense;
}

type PolicyOverrides = Map<string, 'allow' | 'deny'>;

/**
 * Evaluate the license policy against all collected signals.
 *
 * @param fields - Aggregated license findings from scan/matrix/GPL/dual/unknown/deep
 * @param policy - LicensePolicy (allow/denyUnknown/requireAttribution/targetLicense)
 * @param overrides - Human decisions for unknown packages (Map<pkg@version, 'allow'|'deny'>)
 * @returns LicenseReport with verdict, blocking, and reasons
 */
export function evaluatePolicy(
  fields: LicenseAggregateFields,
  policy: LicensePolicy,
  overrides: PolicyOverrides
): LicenseReport {
  let verdict: 'allow' | 'deny' | 'review' = 'allow';
  let blocking = false;
  const reasons: string[] = [];

  // 1. Pending unknowns
  const unknown = fields.unknown.map(u => ({
    ...u,
    decision: overrides.get(`${u.package}@${u.version}`) ?? overrides.get(u.package) ?? u.decision,
  }));
  for (const u of unknown) {
    if (u.decision === 'allow') {
      // Resolved by human allow
      reasons.push(`unknown-resolved: ${u.package}@${u.version} overridden to allow`);
    } else if (u.decision === 'deny') {
      // Deny override forces deny
      verdict = 'deny';
      blocking = true;
      reasons.push(`unknown-denied: ${u.package}@${u.version} overridden to deny`);
    } else {
      // No override → review + blocking
      if (verdict !== 'deny') verdict = 'review';
      blocking = true;
      reasons.push(
        `unknown-pending: ${u.package}@${u.version} (${u.rawLicense}) awaiting decision`
      );
    }
  }

  // 2. Matrix decision (compatibility check)
  const approved = new Set(
    unknown.filter(u => u.decision === 'allow').map(u => `${u.package}@${u.version}`)
  );
  let matrix = fields.matrix;
  if (approved.size > 0) {
    const baseline = checkCompatibility(
      fields.declared.map(d => normalizeToSPDX(d.licenses)),
      policy
    );
    // Only replace the matrix we can reproduce. Injected scan failures or
    // additional hard-deny findings must not disappear with an unknown allow.
    if (JSON.stringify(baseline) === JSON.stringify(fields.matrix)) {
      matrix = checkCompatibility(
        fields.declared
          .filter(d => !(approved.has(`${d.package}@${d.version}`) && isFlaggedAsUnknown(d)))
          .map(d => normalizeToSPDX(d.licenses)),
        policy
      );
    }
  }
  if (matrix.decision === 'deny') {
    verdict = 'deny';
    blocking = true;
    reasons.push(...matrix.reasons.map(r => `matrix-deny: ${r}`));
  } else if (matrix.decision === 'review') {
    if (verdict !== 'deny') verdict = 'review';
    blocking = true;
    reasons.push(...matrix.reasons.map(r => `matrix-review: ${r}`));
  }

  // 3. GPL warnings (never downgrade below review)
  const gplWarnings = fields.gplWarnings.filter(warning => {
    const entries = fields.declared.filter(
      d => d.package === warning.package && d.version === warning.version
    );
    return (
      entries.length === 0 ||
      entries.some(entry => {
        const choice = fields.dual.find(d => d.expression === entry.licenses);
        return !choice || parseLicenses(choice.recommended).includes(warning.license);
      })
    );
  });
  if (gplWarnings.length > 0) {
    if (verdict !== 'deny') verdict = 'review';
    blocking = true;
    for (const w of gplWarnings) {
      reasons.push(`gpl-warning: ${w.package}@${w.version} (${w.license}) - ${w.suggestion}`);
    }
  }

  // 4. OR requires one compliant choice, not compliance of every alternative.
  for (const d of fields.dual) {
    const selected = checkCompatibility([d.recommended], policy);
    const entries = fields.declared.filter(entry => entry.licenses === d.expression);
    // Dual decisions carry expressions, not identities: suppress an unknown-only
    // failure only when EVERY declaration using it has an explicit approval.
    if (
      selected.failingCategories.length === 1 &&
      selected.failingCategories[0] === 'unknown' &&
      entries.length > 0 &&
      entries.every(
        entry => approved.has(`${entry.package}@${entry.version}`) && isFlaggedAsUnknown(entry)
      )
    )
      continue;
    if (selected.decision !== 'allow') {
      if (selected.decision === 'deny') {
        verdict = 'deny';
        blocking = true;
      } else if (verdict !== 'deny') {
        verdict = 'review';
        blocking = true;
      }
      for (const r of selected.reasons) {
        reasons.push(`dual-${verdict}: ${d.expression} -> ${r}`);
      }
    }
  }

  // 5. Deep scan unexpected licenses (if opt-in was on)
  if (fields.deep && fields.deep.optIn && fields.deep.files.length > 0) {
    // Deep scan findings would be folded in at P-129; for now note opt-in
    reasons.push('deep-scan: opt-in enabled, unexpected licenses reported via P-129');
  }

  // 6. All clear → allow
  if (verdict === 'allow' && !blocking) {
    reasons.push('policy-eval: all clear, permissive licenses only');
  }

  // Dedupe reasons while preserving order
  const uniqueReasons = [...new Set(reasons)];

  return {
    ...fields,
    unknown,
    matrix,
    gplWarnings,
    verdict,
    blocking,
    reasons: uniqueReasons,
  };
}

/**
 * Final gate check used by orchestration (P-205) and UI (P-218).
 * Returns true only when verdict is 'allow'.
 */
export function finalGate(report: LicenseReport): boolean {
  return report.verdict === 'allow';
}

/**
 * Build a LicenseReport from raw aggregate fields (convenience for callers).
 * This is the single gate the pipeline calls.
 */
export function buildLicenseReport(
  fields: LicenseAggregateFields,
  policy: LicensePolicy,
  overrides: PolicyOverrides
): LicenseReport {
  return evaluatePolicy(fields, policy, overrides);
}
