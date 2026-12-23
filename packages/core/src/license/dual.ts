// Dual-license handling (P-122).
//
// Handles OR expressions like "MIT OR Apache-2.0" or "Apache-2.0 OR GPL-3.0".
// Under a dual license the user may choose either option, which can change
// compliance. This module parses OR branches, evaluates each against the
// policy, and picks the most permissive compliant option.

import { LICENSE_CATEGORIES } from './categories.js';
import { parseExpr, type LicenseExpr } from './expr.js';
import type { LicenseCategory, LicensePolicy } from './types.js';

export interface DualDecision {
  expression: string;
  recommended: string;
  alternatives: string[];
  allCompliant: boolean;
  /** Whether the chosen branch complies; other OR alternatives may not. */
  recommendedCompliant?: boolean;
  reasons: string[];
}

const permissivenessRank: Record<LicenseCategory, number> = {
  permissive: 0,
  'weak-copyleft': 1,
  'strong-copyleft': 2,
  'network-copyleft': 3,
  unknown: 4,
};

function categoryFor(id: string): LicenseCategory {
  return Object.hasOwn(LICENSE_CATEGORIES, id) ? LICENSE_CATEGORIES[id]! : 'unknown';
}

// Fail closed before expanding untrusted expressions into exponential choices.
const MAX_BRANCHES = 256;

function branchesFor(node: LicenseExpr): string[] {
  if (node.kind === 'license') {
    return [
      `${node.license}${node.plus ? '+' : ''}${node.exception ? ` WITH ${node.exception}` : ''}`,
    ];
  }
  const left = branchesFor(node.left);
  if (left.length === 0) return [];
  const right = branchesFor(node.right);
  if (right.length === 0) return [];
  const count = node.op === 'or' ? left.length + right.length : left.length * right.length;
  if (count > MAX_BRANCHES) return [];
  return node.op === 'or'
    ? [...left, ...right]
    : left.flatMap(a => right.map(b => `${a} AND ${b}`));
}

/**
 * Parse SPDX choices, distributing AND over nested OR. Each returned branch
 * contains only required AND terms, keeping choices ordered as written.
 * Invalid expressions or expansions exceeding 256 choices return no branches.
 */
export function parseOrExpression(expr: string): string[] {
  const parsed = parseExpr(expr);
  return parsed.isOk() ? branchesFor(parsed.value) : [];
}

function isAllowed(category: LicenseCategory, policy: LicensePolicy): boolean {
  if (category === 'unknown') return false;
  return policy.allow.includes(
    category as 'permissive' | 'weak-copyleft' | 'strong-copyleft' | 'network-copyleft'
  );
}

export function chooseDualLicense(
  expr: string,
  policy: LicensePolicy,
  targetLicense: string
): DualDecision {
  const branches = parseOrExpression(expr);
  const reasons: string[] = [];
  if (branches.length === 0) {
    return {
      expression: expr,
      recommended: expr,
      alternatives: [],
      allCompliant: false,
      recommendedCompliant: false,
      reasons: [
        expr.trim() ? 'invalid SPDX expression or branch limit exceeded' : 'empty expression',
      ],
    };
  }

  const evaluated = branches.map(branch => {
    const terms = branch.split(' AND ').map(term => {
      const withIdx = term.search(/\s+WITH\s+/i);
      let licPart = term;
      let hasWith = false;
      if (withIdx >= 0) {
        licPart = term.slice(0, withIdx).trim();
        hasWith = true;
      }
      const cat = categoryFor(licPart.replace(/\+$/, ''));
      let effectiveCat: LicenseCategory = cat;
      let withNote: string | null = null;
      if (hasWith && cat === 'strong-copyleft') {
        effectiveCat = 'weak-copyleft';
        withNote = `branch ${branch} contains WITH exception, relaxed from ${cat} to ${effectiveCat} for linking`;
      }
      // Direct compliance check without importing checkCompatibility to avoid cycle
      const allowed = isAllowed(effectiveCat, policy);
      let isCompliant = allowed;
      if (effectiveCat === 'network-copyleft' && categoryFor(targetLicense) === 'permissive') {
        isCompliant = false;
      }
      // If WITH and it was strong, we may want to treat it as more permissive
      // The relaxation above already handles it; ensure note exists
      if (hasWith && effectiveCat === 'weak-copyleft' && policy.allow.includes('weak-copyleft')) {
        isCompliant = true;
        if (withNote === null) {
          withNote = `WITH exception relaxes ${licPart}`;
        }
      }
      // For unknown, isCompliant stays false (requires explicit allow)
      // Build compatibility reason for non-compliant
      let compatReasons: string[] = [];
      if (!isCompliant) {
        if (effectiveCat === 'unknown') {
          compatReasons = [`license ${licPart} is unknown`];
        } else {
          compatReasons = [
            `license ${licPart} category ${effectiveCat} not in allow list [${policy.allow.join(', ')}]`,
          ];
        }
      }
      return { cat, effectiveCat, isCompliant, withNote, compatReasons };
    });
    const strictest = terms.reduce((a, b) =>
      permissivenessRank[a.effectiveCat] >= permissivenessRank[b.effectiveCat] ? a : b
    );
    return {
      branch,
      cat: strictest.cat,
      effectiveCat: strictest.effectiveCat,
      isCompliant: terms.every(term => term.isCompliant),
      withNotes: terms.flatMap(term => (term.withNote === null ? [] : [term.withNote])),
      compatReasons: terms.flatMap(term => term.compatReasons),
    };
  });

  const compliant = evaluated.filter(e => e.isCompliant);
  const allCompliant = compliant.length === evaluated.length;

  // Pick recommended: most permissive compliant one, or if none, most permissive overall
  const candidates = compliant.length > 0 ? compliant : evaluated;
  candidates.sort((a, b) => {
    const rankA = permissivenessRank[a.effectiveCat] ?? 4;
    const rankB = permissivenessRank[b.effectiveCat] ?? 4;
    if (rankA !== rankB) return rankA - rankB;
    return a.branch.localeCompare(b.branch);
  });
  const recommended = candidates[0]!.branch;
  const alternatives = branches.filter(b => b !== recommended);

  for (const e of evaluated) {
    if (!e.isCompliant) {
      reasons.push(`branch ${e.branch} (${e.cat}) not compliant: ${e.compatReasons.join('; ')}`);
    }
    reasons.push(...e.withNotes);
  }
  if (compliant.length === 0) {
    reasons.push('no permissive branch compliant under current policy');
  }

  return {
    expression: expr,
    recommended,
    alternatives,
    allCompliant,
    recommendedCompliant: candidates[0]!.isCompliant,
    reasons,
  };
}
