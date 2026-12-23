// Choosing the two repositories.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseGitHub } from '../components/RepoSourceForm.js';
import { useSourcesStore } from '../store/selection.js';
import { useTourStore } from '../store/tour.js';
import { DAYKIT, LEDGER } from '../test/fixtures.js';
import { Refusal, serve } from '../test/server.js';
import { SourcesPage } from './SourcesPage.js';

function open(answers: Record<string, unknown> = {}) {
  const server = serve({ '/api/repos/sources': { sources: [] }, ...answers });
  render(
    <MemoryRouter initialEntries={['/sources']}>
      <Routes>
        <Route path="/sources" element={<SourcesPage />} />
        <Route path="/select" element={<p>Files page</p>} />
      </Routes>
    </MemoryRouter>
  );
  return server;
}

const picker = (slot: 'A' | 'B') => within(screen.getByLabelText(`Repository ${slot}`));

function addGitHub(slot: 'A' | 'B', name: string, ref = ''): void {
  fireEvent.change(picker(slot).getByLabelText('Repository'), { target: { value: name } });
  fireEvent.change(picker(slot).getByLabelText('Branch or tag'), { target: { value: ref } });
  fireEvent.click(picker(slot).getByRole('button', { name: `Use as repository ${slot}` }));
}

beforeEach(() => useSourcesStore.getState().reset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SourcesPage', () => {
  it('adds a repository from GitHub', async () => {
    const server = open({ '/api/repos/from-url': DAYKIT });
    addGitHub('A', 'https://github.com/acme/daykit', 'v2');
    expect(await picker('A').findByTestId('chosen-A')).toBeTruthy();
    expect(server.sent('/api/repos/from-url')).toEqual([{ ownerRepo: 'acme/daykit', ref: 'v2' }]);
  });

  it('adds a folder on this computer', async () => {
    const server = open({ '/api/repos/local': LEDGER });
    fireEvent.click(picker('A').getByRole('button', { name: 'This computer' }));
    fireEvent.change(picker('A').getByLabelText('Folder'), { target: { value: ' /work/ledger ' } });
    fireEvent.click(picker('A').getByRole('button', { name: 'Use as repository A' }));
    expect((await picker('A').findByTestId('chosen-A')).textContent).toContain('ledger');
    expect(server.sent('/api/repos/local')).toEqual([{ path: '/work/ledger' }]);
  });

  it('checks what was typed before it asks the server', () => {
    const server = open();
    addGitHub('A', 'no-slash');
    expect(picker('A').getByRole('alert').textContent).toContain('owner/name');
    addGitHub('A', 'acme/daykit', 'two words');
    expect(picker('A').getByRole('alert').textContent).toContain('cannot contain spaces');
    fireEvent.click(picker('A').getByRole('button', { name: 'This computer' }));
    fireEvent.click(picker('A').getByRole('button', { name: 'Use as repository A' }));
    expect(picker('A').getByRole('alert').textContent).toContain('path of the folder');
    expect(server.calls.filter(call => call.method === 'POST')).toEqual([]);
  });

  it('shows the reason when the server refuses a repository', async () => {
    open({ '/api/repos/from-url': new Refusal(404, 'Repository not found.') });
    addGitHub('B', 'ghost/nope');
    expect((await picker('B').findByRole('alert')).textContent).toContain('Repository not found.');
    expect(useSourcesStore.getState().sourcesB).toEqual([]);
  });

  it('moves on when the second repository is chosen, not before', async () => {
    open({ '/api/repos/sources': { sources: [LEDGER, DAYKIT] } });
    fireEvent.click(await picker('A').findByRole('button', { name: /Use \/work\/ledger/ }));
    expect(screen.queryByText('Files page')).toBeNull();
    // One repository cannot be both sides, so B no longer offers it.
    expect(picker('B').queryByRole('button', { name: /ledger/ })).toBeNull();
    fireEvent.click(picker('B').getByRole('button', { name: /Use acme\/daykit/ }));
    expect(await screen.findByText('Files page')).toBeTruthy();
  });

  it('stays when a person comes back, and can swap or change', async () => {
    useSourcesStore.getState().addSource('A', LEDGER);
    useSourcesStore.getState().addSource('B', DAYKIT);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Swap A and B' }));
    await waitFor(() => expect(screen.getByTestId('chosen-A').textContent).toContain('daykit'));
    fireEvent.click(picker('A').getByRole('button', { name: 'Change' }));
    expect(picker('A').getByLabelText('Repository')).toBeTruthy();
    fireEvent.click(picker('A').getByRole('button', { name: 'Keep this one' }));
    expect(picker('A').queryByLabelText('Repository')).toBeNull();
    expect(screen.getByRole('link', { name: 'Choose files' })).toBeTruthy();
  });

  it('opens the walkthrough only when asked', () => {
    open();
    expect(useTourStore.getState().active).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'How it works' }));
    expect(useTourStore.getState().active).toBe(true);
    useTourStore.getState().close();
  });
});

describe('parseGitHub', () => {
  it.each([
    ['acme/daykit', { ownerRepo: 'acme/daykit' }],
    [' https://github.com/acme/daykit.git ', { ownerRepo: 'acme/daykit' }],
    ['github.com/acme/daykit/', { ownerRepo: 'acme/daykit' }],
    [
      'https://github.com/acme/daykit/tree/release/2',
      { ownerRepo: 'acme/daykit', ref: 'release/2' },
    ],
    ['https://example.com/acme/daykit', undefined],
    ['daykit', undefined],
  ])('reads %s', (text, expected) => {
    expect(parseGitHub(text)).toEqual(expected);
  });
});
