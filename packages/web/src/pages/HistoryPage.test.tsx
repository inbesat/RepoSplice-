// The list of runs, and the page of one run.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobSummary } from '../api/jobs.js';
import { useRunStore } from '../store/run.js';
import { PROPOSAL, REVIEW } from '../test/fixtures.js';
import { Refusal, serve } from '../test/server.js';
import { HistoryPage } from './HistoryPage.js';
import { JobPage } from './JobPage.js';

const MERGE: JobSummary = {
  id: 'j1',
  kind: 'merge',
  status: 'succeeded',
  started: '2026-12-20T10:00:00Z',
  durationMs: 90_000,
  prompt: 'Long dates',
  sources: ['C:\\work\\ledger', 'acme/daykit'],
};
const CHECK: JobSummary = {
  id: 'j2',
  kind: 'verify',
  status: 'failed',
  started: '2026-12-20T11:00:00Z',
};

function open(answers: Record<string, unknown>, at = '/history') {
  const server = serve(answers);
  render(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/history/:jobId" element={<JobPage />} />
        <Route path="/stitch" element={<p>Run page</p>} />
      </Routes>
    </MemoryRouter>
  );
  return server;
}

beforeEach(() => useRunStore.getState().reset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('HistoryPage', () => {
  it('lists runs with their request, repositories, status and length', async () => {
    open({ '/api/jobs': { jobs: [MERGE, CHECK] } });
    const row = within(await screen.findByTestId('job-j1'));
    expect(row.getByRole('link', { name: 'Long dates' }).getAttribute('href')).toBe('/history/j1');
    expect(row.getByText('ledger + daykit')).toBeTruthy();
    expect(row.getByText('Succeeded')).toBeTruthy();
    expect(row.getByText('1 min 30 s')).toBeTruthy();
    expect(within(screen.getByTestId('job-j2')).queryByRole('button')).toBeNull();
  });

  it('filters by status', async () => {
    open({ '/api/jobs': { jobs: [MERGE, CHECK] } });
    fireEvent.change(await screen.findByLabelText('Show'), { target: { value: 'failed' } });
    expect(screen.queryByTestId('job-j1')).toBeNull();
    expect(screen.getByTestId('job-j2')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'cancelled' } });
    expect(screen.getByText('No run has this status.')).toBeTruthy();
  });

  it('reads the list again when the live run changes', async () => {
    const jobs = [CHECK];
    open({ '/api/jobs': () => ({ jobs }) });
    await screen.findByTestId('job-j2');
    jobs.unshift(MERGE);
    act(() => useRunStore.getState().apply({ type: 'phase', phase: 'published' }));
    expect(await screen.findByTestId('job-j1')).toBeTruthy();
  });

  it('runs a merge again and goes to it, or says why it did not start', async () => {
    let busy = true;
    const server = open({
      '/api/jobs': { jobs: [MERGE] },
      '/api/jobs/j1/rerun': () => (busy ? new Refusal(409, 'A merge is already open.') : MERGE),
    });
    fireEvent.click(await screen.findByRole('button', { name: /Run again/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('already open');
    busy = false;
    fireEvent.click(screen.getByRole('button', { name: /Run again/ }));
    expect(await screen.findByText('Run page')).toBeTruthy();
    expect(server.sent('/api/jobs/j1/rerun')).toHaveLength(2);
  });

  it('explains an empty history and a failed read', async () => {
    open({ '/api/jobs': { jobs: [] } });
    expect(await screen.findByText(/Nothing has been run yet/)).toBeTruthy();
    cleanup();
    open({ '/api/jobs': new Refusal(500, 'Database is locked') });
    expect((await screen.findByRole('alert')).textContent).toContain('Database is locked');
    expect(screen.queryByText(/Nothing has been run yet/)).toBeNull();
  });
});

describe('JobPage', () => {
  it('shows the saved record of a run', async () => {
    open(
      {
        '/api/jobs/j1': {
          summary: MERGE,
          extras: {
            state: { ...REVIEW, phase: 'published', summary: { outputPath: 'C:\\work\\out' } },
            proposal: PROPOSAL,
            evidence: {
              sandbox: {
                logs: [],
                limits: { timeoutMs: 600_000, memoryMb: 2048 },
                verdict: 'pass',
              },
            },
          },
        },
      },
      '/history/j1'
    );
    expect((await screen.findByTestId('output-path')).textContent).toBe('C:\\work\\out');
    expect(screen.getByTestId('rail-CREDITS.md')).toBeTruthy();
    expect(screen.getAllByRole('tab').map(tab => tab.getAttribute('data-tab'))).toEqual([
      'changes',
      'checks',
      'steps',
    ]);
  });

  it('says when nothing more was saved, and when the run is unknown', async () => {
    open({ '/api/jobs/j2': { summary: CHECK } }, '/history/j2');
    expect(await screen.findByText(/No details were saved for this run/)).toBeTruthy();
    cleanup();
    open({}, '/history/gone');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('could not be'));
  });
});
