// P-216: describing a run, starting it, and following it.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MergePage } from './MergePage.js';
import { useBriefStore } from '../store/brief.js';
import { IDLE_RUN, useRunStore } from '../store/run.js';
import { useSourcesStore } from '../store/selection.js';
import { chooseBoth, REVIEW, SETTINGS } from '../test/fixtures.js';
import { Refusal, serve } from '../test/server.js';
import type { MergeState } from '@repo-stitcher/shared';

const READY = {
  '/api/settings': SETTINGS,
  '/api/sandbox/capabilities': { backend: 'docker' },
};
const RUNNING: MergeState = { ...REVIEW, phase: 'running', stages: { config: 'passed' } };

function open(answers: Record<string, unknown> = READY) {
  const server = serve(answers);
  render(
    <MemoryRouter initialEntries={['/stitch']}>
      <Routes>
        <Route path="/stitch" element={<MergePage />} />
        <Route path="/review" element={<p>Review page</p>} />
        <Route path="/results" element={<p>Result page</p>} />
      </Routes>
    </MemoryRouter>
  );
  return server;
}

const start = (): HTMLButtonElement => screen.getByTestId<HTMLButtonElement>('run-merge');
const ask = (value: string): void => {
  fireEvent.change(screen.getByLabelText('What should the combined project do?'), {
    target: { value },
  });
};

beforeEach(() => {
  useRunStore.getState().reset();
  useBriefStore.getState().setPrompt('');
  chooseBoth();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSourcesStore.getState().reset();
});

describe('MergePage', () => {
  it('starts a run with the chosen files and the request, and shows it working', async () => {
    const server = open({ ...READY, '/api/merge': RUNNING });
    await screen.findByText('Ready to build and test the result.');
    ask('  Long dates  ');
    expect(await screen.findByText(/The chosen files are sent to it/)).toBeTruthy();
    fireEvent.click(start());
    expect(await screen.findByRole('heading', { name: 'Running the merge' })).toBeTruthy();
    expect(server.sent('/api/merge')).toEqual([
      {
        sourceA: 'r1',
        sourceB: 'r2',
        selectionA: ['src/report.js'],
        selectionB: ['package.json', 'src/format.js'],
        prompt: 'Long dates',
      },
    ]);
  });

  it('needs an agent only when something was asked for', async () => {
    const agent = { maxTokens: 0, maxCostUsd: 0, ready: false, reason: 'No key is set.' };
    open({ ...READY, '/api/settings': { ...SETTINGS, agent } });
    expect(await screen.findByText('Not used, because there is no request.')).toBeTruthy();
    expect(start().disabled).toBe(false);
    ask('Long dates');
    expect(screen.getByText(/No key is set/)).toBeTruthy();
    expect(start().disabled).toBe(true);
  });

  it('waits for Docker, and checks again when asked', async () => {
    let backend = 'none';
    open({ ...READY, '/api/sandbox/capabilities': () => ({ backend }) });
    expect(await screen.findByText(/Docker is not running/)).toBeTruthy();
    expect(start().disabled).toBe(true);
    backend = 'docker';
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText('Ready to build and test the result.');
    expect(start().disabled).toBe(false);
  });

  it('sends the person back when files are missing', () => {
    useSourcesStore.getState().setSelection('B', []);
    open();
    expect(screen.getByRole('link', { name: 'Choose files' }).getAttribute('href')).toBe('/select');
    expect(start().disabled).toBe(true);
  });

  it('says why a run did not start', async () => {
    open({ ...READY, '/api/merge': new Refusal(409, 'A merge is already open.') });
    await screen.findByText('Ready to build and test the result.');
    fireEvent.click(start());
    expect((await screen.findByRole('alert')).textContent).toContain('already open');
    expect(start().disabled).toBe(false);
  });

  it('follows a run to its outcome, but only from the page', () => {
    useRunStore.getState().setRun(RUNNING);
    open();
    act(() => {
      useRunStore.getState().apply({ type: 'progress', step: 'agent', status: 'running' });
      useRunStore.getState().apply({
        type: 'tool',
        id: 't1',
        toolName: 'read_file',
        args: { path: 'repo-a/src/report.js' },
        status: 'done',
      });
    });
    expect(screen.getByTestId('stage-agent').getAttribute('data-status')).toBe('running');
    expect(within(screen.getByRole('log')).getByText(/repo-a\/src\/report\.js/)).toBeTruthy();
    act(() => useRunStore.getState().setRun(REVIEW));
    expect(screen.getByText('Review page')).toBeTruthy();
    cleanup();

    open();
    expect(screen.getByRole('heading', { name: 'A proposal is waiting' })).toBeTruthy();
  });

  it('cancels a run', async () => {
    useRunStore.getState().setRun(RUNNING);
    const server = open({ '/api/merge/cancel': {} });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel this run' }));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Stopping…' }).disabled).toBe(
      true
    );
    await vi.waitFor(() => expect(server.sent('/api/merge/cancel')).toHaveLength(1));
    act(() => useRunStore.getState().setRun({ ...RUNNING, phase: 'cancelled' }));
    expect(screen.getByText(/The last run was cancelled/)).toBeTruthy();
  });

  it('leads to the setting that fixes a blocked download', () => {
    useRunStore.getState().setRun({
      ...IDLE_RUN,
      phase: 'failed',
      error: { code: 'DEP_INSTALL_OFFLINE_BLOCKED', message: 'No network.' },
    });
    open();
    const alert = within(screen.getByRole('alert'));
    expect(alert.getByText(/Let the container download packages/)).toBeTruthy();
    expect(alert.getByRole('link', { name: 'Open Settings' }).getAttribute('href')).toBe(
      '/settings'
    );
  });

  it('explains a failure and offers another run', () => {
    useRunStore.getState().setRun({
      ...IDLE_RUN,
      phase: 'failed',
      error: { code: 'SANDBOX_UNAVAILABLE', message: 'The Docker daemon stopped.' },
    });
    open();
    expect(screen.getByRole('alert').textContent).toContain('The Docker daemon stopped.');
    expect(start().textContent).toBe('Run again');
  });
});
