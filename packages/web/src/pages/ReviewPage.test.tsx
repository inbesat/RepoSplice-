// The decision page: what a proposal shows, and what each answer sends.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MergeState, ProposedDiff } from '@repo-stitcher/shared';
import { useRunStore } from '../store/run.js';
import { PROPOSAL, REVIEW } from '../test/fixtures.js';
import { Refusal, serve } from '../test/server.js';
import { ReviewPage } from './ReviewPage.js';

const EMPTY_DEPS = {
  conflicts: [],
  dependencyCount: { direct: 0, dev: 0, peer: 0, total: 0 },
  lockfile: null,
};

function open(
  answers: Record<string, unknown> = {},
  run: MergeState = REVIEW,
  proposal: ProposedDiff = PROPOSAL
) {
  useRunStore.getState().setRun(run);
  const server = serve({
    '/api/merge/proposed-diff': proposal,
    '/api/deps/report': EMPTY_DEPS,
    '/api/merge/approve': { files: 3, deps: [], licenses: [] },
    '/api/merge/reject': {},
    '/api/merge/revise': { ...REVIEW, phase: 'revising' },
    ...answers,
  });
  render(
    <MemoryRouter initialEntries={['/review']}>
      <Routes>
        <Route path="/review" element={<ReviewPage />} />
        <Route path="/results" element={<p>Results page</p>} />
        <Route path="/stitch" element={<p>Run page</p>} />
      </Routes>
    </MemoryRouter>
  );
  return server;
}

const button = (name: string | RegExp) => screen.findByRole('button', { name });
const answerDialog = async (name: string) =>
  fireEvent.click(await within(screen.getByRole('dialog')).findByRole('button', { name }));

beforeEach(() => useRunStore.getState().reset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ReviewPage', () => {
  it('shows what was asked, what the agent says, and every kind of evidence', async () => {
    open();
    expect(await screen.findByText('Dates are long now.')).toBeTruthy();
    expect(screen.getByText('Long dates')).toBeTruthy();
    expect(screen.getByText(/2 files copied, 3 files written/)).toBeTruthy();
    expect(screen.getAllByRole('tab').map(tab => tab.getAttribute('data-tab'))).toEqual([
      'changes',
      'files',
      'deps',
      'licences',
      'checks',
      'origins',
    ]);
  });

  it('creates nothing until the question is answered', async () => {
    const server = open();
    fireEvent.click(await button('Create repository'));
    expect(server.sent('/api/merge/approve')).toEqual([]);
    await answerDialog('Create repository');
    await waitFor(() =>
      expect(server.sent('/api/merge/approve')).toEqual([{ include: [], exclude: [], note: '' }])
    );
  });

  it('asks for an update, not an approval, once a file is left out', async () => {
    const server = open();
    fireEvent.click(await screen.findByLabelText('Keep repo-a/test/new.test.js'));
    expect(((await button('Create repository')) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(await button('Update without 1 file'));
    await answerDialog('Update and test again');
    await waitFor(() =>
      expect(server.sent('/api/merge/revise')).toEqual([{ exclude: ['repo-a/test/new.test.js'] }])
    );
    expect(await screen.findByRole('heading', { name: 'Changing the proposal' })).toBeTruthy();
  });

  it('sends feedback to the agent, and refuses an empty request', async () => {
    const server = open();
    fireEvent.click(await button('Ask for changes'));
    const send = within(screen.getByRole('dialog')).getByRole('button', {
      name: 'Send to the agent',
    }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('What should change?'), {
      target: { value: '  Use short months ' },
    });
    fireEvent.click(send);
    await waitFor(() =>
      expect(server.sent('/api/merge/revise')).toEqual([{ feedback: 'Use short months' }])
    );
  });

  it('discards with a reason, or says that none was given', async () => {
    const server = open();
    fireEvent.click(await button('Discard'));
    await answerDialog('Discard proposal');
    await waitFor(() =>
      expect(server.sent('/api/merge/reject')).toEqual([{ reason: 'No reason given' }])
    );
  });

  it('keeps the question open with the message when the server refuses', async () => {
    open({ '/api/merge/approve': new Refusal(409, 'There is no proposal waiting.') });
    fireEvent.click(await button('Create repository'));
    await answerDialog('Create repository');
    expect((await screen.findByRole('alert')).textContent).toContain('no proposal waiting');
    fireEvent.click(within(screen.getByRole('dialog')).getByText('Keep reviewing'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says when a revision was undone', async () => {
    open({}, REVIEW, { ...PROPOSAL, problem: 'That revision was undone.' });
    expect(await screen.findByText(/undone. This is the proposal from before it/)).toBeTruthy();
  });

  it('blocks creation while a dependency still needs a choice', async () => {
    open({
      '/api/deps/report': {
        ...EMPTY_DEPS,
        conflicts: [
          {
            package: 'react',
            type: 'version',
            values: { A: '^18', B: '^19' },
            status: 'needs-attention',
            severity: 'error',
            suggestedResolution: '^19',
          },
        ],
      },
    });
    await screen.findByText(/choose a version of react/);
    expect(((await button('Create repository')) as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers no revision when no agent worked on it', async () => {
    const files = PROPOSAL.files.filter(file => file.origin === 'generated');
    open({}, REVIEW, { files, carried: PROPOSAL.carried });
    await button('Create repository');
    expect(screen.queryByRole('button', { name: 'Ask for changes' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /^Keep/ })).toBeNull();
  });

  it('lets a failed read be tried again', async () => {
    let fail = true;
    open({
      '/api/merge/proposed-diff': () => (fail ? new Refusal(500, 'Disk error') : PROPOSAL),
    });
    expect((await screen.findByRole('alert')).textContent).toContain('Disk error');
    fail = false;
    fireEvent.click(await button('Try again'));
    expect(await screen.findByText('Dates are long now.')).toBeTruthy();
  });

  it('follows the run to its result, and points elsewhere when nothing waits', async () => {
    open({}, { ...REVIEW, phase: 'publishing' });
    expect(screen.getByRole('heading', { name: 'Creating the repository' })).toBeTruthy();
    useRunStore.getState().apply({ type: 'phase', phase: 'published' });
    expect(await screen.findByText('Results page')).toBeTruthy();
    cleanup();
    open({}, { ...REVIEW, phase: 'idle' });
    expect(screen.getByRole('link', { name: 'Go to Run' })).toBeTruthy();
  });
});
