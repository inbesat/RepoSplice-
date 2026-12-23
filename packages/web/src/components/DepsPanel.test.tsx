// P-219: the dependency report, and choosing a version when the two sides disagree.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DependencyReport } from '../api/deps.js';
import { useDepsStore } from '../store/deps.js';
import { Refusal, serve } from '../test/server.js';
import { DepsPanel, DepsView } from './DepsPanel.js';

function conflict(extra: {
  package: string;
  severity: 'error' | 'warning';
  status: 'auto-resolved' | 'needs-attention' | 'warning';
  suggestedResolution?: string;
  resolution?: string;
}): DependencyReport['conflicts'][number] {
  return {
    type: 'version',
    package: extra.package,
    values: { 'repo-a': '^1.0.0', 'repo-b': '^2.0.0' },
    ...(extra.suggestedResolution !== undefined
      ? { suggestedResolution: extra.suggestedResolution }
      : {}),
    severity: extra.severity,
    status: extra.status,
    ...(extra.resolution !== undefined ? { resolution: extra.resolution } : {}),
  };
}

function report(conflicts: DependencyReport['conflicts']): DependencyReport {
  return {
    generatedAt: '2026-10-17T00:00:00.000Z',
    ecosystem: 'npm',
    inputSources: [{ repoName: 'rA', manifestPath: 'package.json' }],
    merged: {},
    dependencyCount: { direct: 3, dev: 1, peer: 0, total: 4 },
    conflicts,
    dedupe: [],
    scripts: { merged: {}, collisions: [] },
    lockfile: { status: 'generated' },
    summary: {
      mergeable: conflicts.every(c => c.severity !== 'error'),
      needsHuman: false,
      blockedBy: [],
    },
  };
}

const LODASH = conflict({
  package: 'lodash',
  severity: 'warning',
  status: 'needs-attention',
  suggestedResolution: '^2.0.0',
});
const PAD = conflict({ package: 'left-pad', severity: 'error', status: 'needs-attention' });

/** A server that remembers each choice, as the real one does. */
function choosing(...conflicts: DependencyReport['conflicts'][number][]) {
  let current = conflicts;
  return serve({
    '/api/deps/report': () => report(current),
    '/api/deps/resolve': ({ body }: { body: unknown }) => {
      const choice = body as { pkg: string; resolution: string };
      current = current.map(entry =>
        entry.package === choice.pkg ? { ...entry, resolution: choice.resolution } : entry
      );
      return {};
    },
  });
}

beforeEach(() => useDepsStore.getState().reset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DepsPanel', () => {
  it('shows what each side asked for, and saves a choice', async () => {
    const server = choosing(LODASH);
    render(<DepsPanel />);
    const row = within(await screen.findByTestId('conflict-lodash'));
    expect(screen.getByTestId('deps-counts').textContent).toContain('4 packages');
    expect(row.getByText('^1.0.0', { selector: '.path' })).toBeTruthy();
    fireEvent.change(row.getByLabelText('Version of lodash'), { target: { value: '^1.0.0' } });
    fireEvent.click(row.getByRole('button', { name: 'Use this version' }));
    expect(await screen.findByText(/installed and tested the next time/)).toBeTruthy();
    expect(server.sent('/api/deps/resolve')).toEqual([{ pkg: 'lodash', resolution: '^1.0.0' }]);
    await waitFor(() => expect(screen.queryByLabelText('Version of lodash')).toBeNull());
  });

  it('takes every suggestion at once', async () => {
    const server = choosing(LODASH, { ...LODASH, package: 'axios' });
    render(<DepsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Use the suggestion for all 2' }));
    await waitFor(() => expect(server.sent('/api/deps/resolve')).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
  });

  it('blocks approval until a conflict without a safe version is settled', async () => {
    choosing(PAD);
    render(<DepsPanel />);
    const row = within(await screen.findByTestId('conflict-left-pad'));
    const button = row.getByRole<HTMLButtonElement>('button', { name: 'Use this version' });
    expect(button.disabled).toBe(true);
    await waitFor(() =>
      expect(useDepsStore.getState()).toMatchObject({
        resolved: false,
        blockers: ['choose a version of left-pad'],
      })
    );
    fireEvent.change(row.getByLabelText('Version of left-pad'), { target: { value: '^2.0.0' } });
    fireEvent.click(button);
    await waitFor(() =>
      expect(useDepsStore.getState()).toMatchObject({ resolved: true, blockers: [] })
    );
  });

  it('says when a choice was not saved', async () => {
    serve({
      '/api/deps/report': report([LODASH]),
      '/api/deps/resolve': new Refusal(409, 'A merge is running'),
    });
    render(<DepsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Use this version' }));
    expect((await screen.findByRole('alert')).textContent).toContain('A merge is running');
  });

  it('is read-only for a finished run', () => {
    render(<DepsView report={report([LODASH])} />);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText('No version was chosen')).toBeTruthy();
  });
});
