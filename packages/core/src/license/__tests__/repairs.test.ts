import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLicenseFacade } from '../../agent/depsLicenseFacade.js';
import { checkCompatibility } from '../compat.js';
import { chooseDualLicense, parseOrExpression } from '../dual.js';
import { checkGpl } from '../gpl.js';
import { evaluatePolicy } from '../policy.js';
import { aggregateLicenseReport, buildLicenseReport, buildLicenseReportData } from '../report.js';
import { clearLicenseDecisionsForTests, detectUnknown, recordLicenseDecision } from '../unknown.js';
import type { DeclaredLicense, LicensePolicy } from '../types.js';

const policy: LicensePolicy = {
  allow: ['permissive'],
  denyUnknown: true,
  requireAttribution: true,
  targetLicense: 'MIT',
};
const pkg = (name: string, licenses: string, version = '1'): DeclaredLicense => ({
  package: name,
  version,
  licenses,
});
const roots: string[] = [];

beforeEach(clearLicenseDecisionsForTests);
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('approved group1 license regressions', () => {
  it('fails closed before materializing excessive Cartesian license choices', () => {
    for (const count of [12, 25]) {
      const expression = Array(count).fill('(MIT OR Apache-2.0)').join(' AND ');
      // The 12-term assertion fails first on the old implementation, avoiding a 25-term OOM.
      expect(parseOrExpression(expression)).toEqual([]);
      expect(chooseDualLicense(expression, policy, 'MIT')).toMatchObject({
        alternatives: [],
        allCompliant: false,
        recommendedCompliant: false,
      });
      expect(checkCompatibility([expression], policy).decision).toBe('deny');
      expect(checkCompatibility([expression], { ...policy, denyUnknown: false }).decision).toBe(
        'review'
      );
    }
  });

  it('continues to evaluate ordinary nested choices within the branch budget', () => {
    const expression = Array(8).fill('(MIT OR Apache-2.0)').join(' AND ');
    expect(parseOrExpression(expression)).toHaveLength(256);
    expect(checkCompatibility([expression], policy).decision).toBe('allow');
  });

  it('honors an unknown OR approval through the dual gate and report row', () => {
    const declared = [pkg('demo', 'Custom-A OR Custom-B')];
    const report = buildLicenseReport(
      declared,
      policy,
      checkCompatibility(
        declared.map(d => d.licenses),
        policy
      ),
      undefined,
      undefined,
      undefined,
      undefined,
      new Map([['demo@1', 'allow']])
    );
    expect(report.matrix.decision).toBe('allow');
    expect(report.verdict).toBe('allow');
    expect(report.blocking).toBe(false);
    expect(
      buildLicenseReportData(declared, report, {
        dual: report.dual,
        gpl: [],
        unknown: report.unknown,
      }).rows[0]?.decision
    ).toBe('allow');
  });

  it('does not share unknown OR approvals across identities or versions', () => {
    for (const extra of [
      pkg('other', 'Custom-A OR Custom-B'),
      pkg('demo', 'Custom-A OR Custom-B', '2'),
    ]) {
      const declared = [pkg('demo', 'Custom-A OR Custom-B'), extra];
      const report = buildLicenseReport(
        declared,
        policy,
        checkCompatibility(
          declared.map(d => d.licenses),
          policy
        ),
        undefined,
        undefined,
        undefined,
        undefined,
        new Map([['demo@1', 'allow']])
      );
      expect(report.verdict).toBe('deny');
      expect(report.blocking).toBe(true);
      expect(report.reasons.some(r => r.startsWith('dual-deny:'))).toBe(true);
    }
  });

  it('preserves unrelated dual denials and injected matrix failures after unknown OR approval', () => {
    const declared = [
      pkg('demo', 'Custom-A OR Custom-B'),
      pkg('blocked', 'GPL-3.0-only OR AGPL-3.0-only'),
    ];
    const report = buildLicenseReport(
      declared,
      policy,
      checkCompatibility(
        declared.map(d => d.licenses),
        policy
      ),
      undefined,
      undefined,
      undefined,
      undefined,
      new Map([['demo@1', 'allow']])
    );
    expect(report.verdict).toBe('deny');
    expect(report.reasons.some(r => r.startsWith('dual-deny: GPL-3.0-only OR AGPL-3.0-only'))).toBe(
      true
    );
    const injected = buildLicenseReport(
      [declared[0]!],
      policy,
      { decision: 'deny', reasons: ['independent scan denial'], failingCategories: [] },
      undefined,
      undefined,
      undefined,
      undefined,
      new Map([['demo@1', 'allow']])
    );
    expect(injected.verdict).toBe('deny');
    expect(injected.reasons).toContain('matrix-deny: independent scan denial');
  });

  it('terminates compatibility evaluation for OR nested beneath AND', () => {
    expect(checkCompatibility(['MIT AND (Apache-2.0 OR BSD-3-Clause)'], policy).decision).toBe(
      'allow'
    );
  });

  it('evaluates nested AND/OR choices without recursion on an unchanged expression', () => {
    const expression = 'MIT AND (Apache-2.0 OR BSD-3-Clause)';
    const dual = chooseDualLicense(expression, policy, 'MIT');
    expect(dual.recommended).toBe('MIT AND Apache-2.0');
    expect(dual.allCompliant).toBe(true);
    expect(checkCompatibility([expression], policy).decision).toBe('allow');
  });

  it('requires every AND operand and picks an actually compliant nested OR branch', () => {
    expect(checkCompatibility(['MIT AND GPL-3.0-only'], policy).decision).toBe('deny');
    expect(
      checkCompatibility(['(GPL-3.0-only AND MIT) OR (Apache-2.0 AND ISC)'], policy).decision
    ).toBe('allow');
    expect(checkCompatibility(['MIT AND (GPL-3.0-only OR Apache-2.0)'], policy).decision).toBe(
      'allow'
    );
  });

  it('considers the target when selecting a branch and preserves WITH relaxation', () => {
    const all = { ...policy, allow: ['permissive', 'network-copyleft'] } satisfies LicensePolicy;
    expect(chooseDualLicense('AGPL-3.0-only OR MIT', all, 'MIT').allCompliant).toBe(false);
    expect(
      checkCompatibility(['GPL-3.0-only WITH Classpath-exception-2.0'], {
        ...policy,
        allow: ['permissive', 'weak-copyleft'],
      }).decision
    ).toBe('allow');
  });

  it('fails closed on malformed nested expressions and inherited object keys', () => {
    for (const expression of ['MIT AND (Apache-2.0 OR)', '__proto__', 'constructor', 'toString']) {
      expect(checkCompatibility([expression], policy).decision).toBe('deny');
    }
  });

  it('allows the chosen MIT branch without blocking on rejected GPL alternatives', () => {
    const declared = [pkg('dual', 'MIT OR GPL-3.0-only')];
    const matrix = checkCompatibility(
      declared.map(d => d.licenses),
      policy
    );
    const report = aggregateLicenseReport(declared, policy, matrix);
    expect(report.dual[0]?.allCompliant).toBe(false);
    expect(report.verdict).toBe('allow');
    expect(report.blocking).toBe(false);
    expect(report.gplWarnings).toEqual([]);
    const data = buildLicenseReportData(declared, report, {
      dual: report.dual,
      gpl: checkGpl(declared, true),
      unknown: report.unknown,
    });
    expect(data.rows[0]?.decision).toBe('allow');
    expect(data.summary.gplWarnings).toBe(0);
  });

  it('does not attribute a dual expression to a different package with the same license', () => {
    const declared = [pkg('dual', 'MIT OR GPL-3.0-only'), pkg('plain', 'MIT')];
    const report = aggregateLicenseReport(declared, policy, checkCompatibility(['MIT'], policy));
    const data = buildLicenseReportData(declared, report, {
      dual: report.dual,
      gpl: report.gplWarnings,
      unknown: report.unknown,
    });
    expect(data.rows[1]).toMatchObject({ package: 'plain', decision: 'allow' });
    expect(data.rows[1]?.reason).toBeUndefined();
  });

  it('allows an explicitly approved unknown in the default report path', () => {
    const declared = [pkg('demo', 'UNKNOWN')];
    const report = buildLicenseReport(
      declared,
      policy,
      checkCompatibility(['UNKNOWN'], policy),
      undefined,
      undefined,
      undefined,
      undefined,
      new Map([['demo@1', 'allow']])
    );
    expect(report.verdict).toBe('allow');
    expect(report.blocking).toBe(false);
    expect(report.unknown[0]?.decision).toBe('allow');
    const data = buildLicenseReportData(declared, report, {
      dual: [],
      gpl: [],
      unknown: detectUnknown(declared),
    });
    expect(data.rows[0]?.decision).toBe('allow');
    expect(data.summary.unknown).toBe(0);
  });

  it('does not clear a known hard denial or another unapproved UNKNOWN identity', () => {
    for (const extra of [
      pkg('gpl', 'AGPL-3.0-only'),
      pkg('other', 'UNKNOWN'),
      pkg('demo', 'UNKNOWN', '2'),
    ]) {
      const declared = [pkg('demo', 'UNKNOWN'), extra];
      const report = buildLicenseReport(
        declared,
        policy,
        checkCompatibility(
          declared.map(d => d.licenses),
          policy
        ),
        undefined,
        undefined,
        undefined,
        undefined,
        new Map([['demo@1', 'allow']])
      );
      expect(report.verdict).toBe('deny');
      expect(report.blocking).toBe(true);
      expect(report.unknown.find(u => u.package === 'demo' && u.version === '1')?.decision).toBe(
        'allow'
      );
    }
  });

  it('honors recorded decisions and never downgrades a deny because a later unknown is pending', () => {
    recordLicenseDecision('demo@1', 'deny');
    const declared = [pkg('demo', 'UNKNOWN'), pkg('other', 'UNKNOWN')];
    const report = evaluatePolicy(
      {
        declared,
        unknown: detectUnknown(declared),
        gplWarnings: [],
        matrix: { decision: 'allow', reasons: [], failingCategories: [] },
        dual: [],
        deep: null,
      },
      { ...policy, denyUnknown: false },
      new Map()
    );
    expect(report.verdict).toBe('deny');
    recordLicenseDecision('demo@1', 'allow');
    const allowed = aggregateLicenseReport(
      [declared[0]!],
      policy,
      checkCompatibility(['UNKNOWN'], policy)
    );
    expect(allowed.verdict).toBe('allow');
  });

  it('keeps GPL warnings for required selected branches and other package identities', () => {
    const declared = [pkg('dual', 'MIT OR GPL-3.0-only'), pkg('required', 'GPL-3.0-only')];
    const report = aggregateLicenseReport(
      declared,
      policy,
      checkCompatibility(
        declared.map(d => d.licenses),
        policy
      )
    );
    expect(report.verdict).toBe('deny');
    expect(report.gplWarnings.map(w => w.package)).toEqual(['required']);
    expect(
      aggregateLicenseReport(
        [pkg('and', 'MIT AND GPL-3.0-only')],
        policy,
        checkCompatibility(['MIT AND GPL-3.0-only'], policy)
      ).gplWarnings
    ).toHaveLength(1);
  });

  it('repairs the real facade gate with its default policy and scan path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'stitch-group1-'));
    roots.push(root);
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0', license: 'UNKNOWN' })
    );
    const facade = createLicenseFacade({ stage: root });
    const unknown = await facade.complianceGate(undefined, new Map([['demo@1.0.0', 'allow']]));
    expect(unknown.blocking).toBe(false);
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0', license: 'MIT OR GPL-3.0-only' })
    );
    const dual = await facade.complianceGate();
    expect(dual.blocking).toBe(false);
    expect(dual.report.gplWarnings).toEqual([]);
  });
});
