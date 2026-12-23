import type { MergeState } from '@repo-stitcher/shared';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResultsPage } from './ResultsPage.js';
import { IDLE_RUN, useRunStore } from '../store/run.js';
import { PROPOSAL, REVIEW } from '../test/fixtures.js';
import { serve } from '../test/server.js';

const open = (): void => {
  render(
    <MemoryRouter>
      <ResultsPage />
    </MemoryRouter>
  );
};

beforeEach(() => useRunStore.getState().reset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ResultsPage', () => {
  it('shows where the repository is, and its record', async () => {
    const state: MergeState = {
      ...REVIEW,
      phase: 'published',
      summary: { outputPath: '/work/out', files: 5, deps: [], licenses: [] },
    };
    useRunStore.getState().setRun(state);
    serve({
      '/api/jobs/job-1': {
        summary: { id: 'job-1', kind: 'merge', status: 'succeeded', started: REVIEW.startedAt },
        extras: { state, proposal: PROPOSAL },
      },
    });
    open();
    expect((await screen.findByTestId('output-path')).textContent).toBe('/work/out');
    expect(screen.getByLabelText('Commands').textContent).toContain('cd "/work/out"');
    expect(screen.getByRole('tab', { name: /Changes/ })).toBeTruthy();
  });

  it('leads to the next step while there is no repository', () => {
    useRunStore.getState().setRun(REVIEW);
    open();
    expect(screen.getByRole('link', { name: 'Review the proposal' })).toBeTruthy();
    cleanup();
    useRunStore.getState().setRun(IDLE_RUN);
    open();
    expect(screen.getByRole('link', { name: 'Go to Run' })).toBeTruthy();
  });
});
