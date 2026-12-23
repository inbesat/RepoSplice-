// P-220: the licence report, and deciding on a licence nothing recognises.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LicenseReportData } from '../api/licenses.js';
import { useLicensesStore } from '../store/licenses.js';
import { Refusal, serve } from '../test/server.js';
import { LicensePanel, LicenseView } from './LicensePanel.js';

const REPORT: LicenseReportData = {
  reportVersion: 1,
  generatedAt: '2026-10-18T00:00:00.000Z',
  verdict: 'deny',
  blocking: true,
  rows: [
    {
      package: 'binutils',
      version: '2.42',
      declared: 'GPL-3.0',
      normalized: 'GPL-3.0-only',
      category: 'strong-copyleft',
      decision: 'deny',
      reason: 'target license excludes strong copyleft',
    },
    {
      package: 'lodash',
      version: '4.17.21',
      declared: 'MIT',
      normalized: 'MIT',
      category: 'permissive',
      decision: 'allow',
    },
  ],
  summary: { total: 2, allow: 1, review: 0, deny: 1, unknown: 1, gplWarnings: 1 },
  dualLicenses: [
    {
      expression: 'MIT OR Apache-2.0',
      recommended: 'MIT',
      alternatives: ['Apache-2.0'],
      allCompliant: true,
      reasons: ['both candidates compliant with target'],
    },
  ],
  gplWarnings: [
    {
      package: 'inquirer',
      version: '9.0.0',
      license: 'GPL-3.0',
      category: 'strong-copyleft',
      severity: 'warning',
      suggestion: 'replace or pin an MIT-licensed fork',
    },
  ],
  unknown: [
    {
      package: 'left-pad',
      version: '1.3.0',
      rawLicense: 'LicenseRef-Mystery',
      path: 'packages/left-pad/package.json',
      decision: 'pending',
    },
  ],
};

beforeEach(() => useLicensesStore.getState().reset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function deciding() {
  let decision: LicenseReportData['unknown'][number]['decision'] = 'pending';
  return serve({
    '/api/licenses/report': () => ({
      ...REPORT,
      unknown: REPORT.unknown.map(entry => ({ ...entry, decision })),
    }),
    '/api/licenses/decide': ({ body }: { body: unknown }) => {
      decision = (body as { verdict: 'allow' | 'deny' }).verdict;
      return {};
    },
  });
}

describe('LicensePanel', () => {
  it('gives the verdict, and the reason for each package', async () => {
    deciding();
    render(<LicensePanel />);
    expect((await screen.findByTestId('license-verdict')).textContent).toBe(
      'Not allowed. 2 packages checked: 1 allowed, 0 to look at, 1 not allowed.'
    );
    const denied = screen.getByTestId('license-binutils').textContent;
    expect(denied).toContain('GPL-3.0-only (declared GPL-3.0)');
    expect(denied).toContain('target license excludes strong copyleft');
  });

  it('never offers to allow a denied licence', async () => {
    deciding();
    render(<LicensePanel />);
    await screen.findByTestId('license-binutils');
    expect(screen.queryByRole('button', { name: /binutils/ })).toBeNull();
  });

  it('records a decision and leaves only the hard deny blocking', async () => {
    const server = deciding();
    render(<LicensePanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow left-pad@1.3.0' }));
    expect(useLicensesStore.getState().blockers).toHaveLength(2);
    expect(await screen.findByText('You allowed this')).toBeTruthy();
    expect(server.sent('/api/licenses/decide')).toEqual([
      { licenseId: 'left-pad@1.3.0', verdict: 'allow' },
    ]);
    await waitFor(() =>
      expect(useLicensesStore.getState()).toMatchObject({
        clear: false,
        blockers: ['binutils uses GPL-3.0-only, which is not allowed'],
      })
    );
  });

  it('says when the report could not be read', async () => {
    serve({ '/api/licenses/report': new Refusal(500, 'license scan failed') });
    render(<LicensePanel />);
    expect((await screen.findByRole('alert')).textContent).toContain('license scan failed');
  });

  it('is read-only for a finished run', () => {
    render(<LicenseView report={REPORT} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Never decided')).toBeTruthy();
  });

  it('names a copyleft package once, in plain words', () => {
    const row = {
      ...REPORT.rows[0]!,
      package: 'inquirer',
      decision: 'review' as const,
      reason: 'gpl-warning: replace or pin an MIT-licensed fork',
    };
    render(<LicenseView report={{ ...REPORT, rows: [row] }} />);
    expect(screen.queryByText(/gpl-warning|pin an MIT/)).toBeNull();
    expect(screen.getByTestId('gpl-inquirer')).toHaveTextContent(
      'inquirer uses GPL-3.0. Its terms can reach the whole combined project, so RepoSplice stops here.'
    );
  });
});
