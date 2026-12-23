// P-210: the frame, the step navigation and the routes.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { MergePhase } from '@repo-stitcher/shared';
import { AppShellRoutes } from '../router.js';
import { Stepper, stepStates } from './Stepper.js';
import { useSourcesStore } from '../store/selection.js';
import { IDLE_RUN, useRunStore } from '../store/run.js';
import { serve } from '../test/server.js';
import { chooseBoth, DAYKIT, LEDGER } from '../test/fixtures.js';

const open = (path: string): void => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppShellRoutes />
    </MemoryRouter>
  );
};

const steps = (): HTMLElement => screen.getByRole('navigation', { name: 'Merge steps' });

beforeEach(() => {
  useSourcesStore.getState().reset();
  useRunStore.getState().reset();
  serve({ '/api/merge/current': IDLE_RUN, '/api/repos/sources': { sources: [] } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('stepStates', () => {
  const at = (phase: MergePhase, files = true): string[] => {
    const states = stepStates({
      sourcesA: files ? [LEDGER] : [],
      sourcesB: files ? [DAYKIT] : [],
      selectionA: files ? ['a.js'] : [],
      selectionB: files ? ['b.js', 'c.js'] : [],
      phase,
    });
    return Object.entries(states)
      .filter(([, state]) => state.open)
      .map(([id]) => id);
  };

  it('opens each step when its data exists', () => {
    expect(at('idle', false)).toEqual(['sources']);
    expect(at('idle')).toEqual(['sources', 'select', 'stitch']);
    expect(at('review')).toEqual(['sources', 'select', 'stitch', 'review']);
    expect(at('published')).toEqual(['sources', 'select', 'stitch', 'review', 'results']);
  });

  it('keeps Run open for a run this tab did not start', () => {
    expect(at('running', false)).toEqual(['sources', 'stitch']);
  });

  it('closes Review again when the proposal is gone', () => {
    for (const phase of ['rejected', 'cancelled', 'failed'] as const) {
      expect(at(phase)).not.toContain('review');
    }
  });
});

describe('shell', () => {
  it('shows the frame and the first page', async () => {
    open('/');
    expect(screen.getByRole('link', { name: 'RepoSplice' })).toBeTruthy();
    expect(steps()).toBeTruthy();
    expect(screen.getByTestId('settings-link').getAttribute('href')).toBe('/settings');
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
  });

  it('says why a step is closed, and gives it no link', () => {
    render(
      <MemoryRouter initialEntries={['/sources']}>
        <Stepper />
      </MemoryRouter>
    );
    expect(within(steps()).getAllByRole('link')).toHaveLength(1);
    const closed = within(steps()).getByText('Files').closest('[aria-disabled]');
    expect(closed?.textContent).toContain('Choose both repositories first');
  });

  it('marks the current step and states each fact', () => {
    chooseBoth();
    render(
      <MemoryRouter initialEntries={['/sources']}>
        <Stepper />
      </MemoryRouter>
    );
    const files = within(steps()).getByRole('link', { name: /Files/ });
    expect(files.textContent).toContain('1 + 2 files');
    expect(files.getAttribute('aria-current')).toBeNull();
    fireEvent.click(files);
    expect(files.getAttribute('aria-current')).toBe('step');
    act(() => useRunStore.getState().apply({ type: 'phase', phase: 'running' }));
    expect(screen.getByTestId('run-status').textContent).toBe('Working');
  });

  it('says so when the server does not answer', async () => {
    serve({});
    open('/sources');
    expect(await screen.findByText(/RepoSplice is not answering/)).toBeTruthy();
  });

  it('opens every page from its address', async () => {
    for (const path of ['/select', '/stitch', '/review', '/results', '/history', '/settings']) {
      open(path);
      const title = await screen.findByRole('heading', { level: 1 }, { timeout: 15_000 });
      expect(title.textContent, path).not.toBe('');
      cleanup();
    }
  });

  it('starts at the top when the page, or what it shows, is replaced', () => {
    const scroll = vi.spyOn(window, 'scrollTo');
    useRunStore.getState().setRun({ ...IDLE_RUN, phase: 'review' });
    open('/review');
    scroll.mockClear();
    act(() => useRunStore.getState().apply({ type: 'progress', step: 'agent', status: 'running' }));
    expect(scroll).not.toHaveBeenCalled();
    act(() => useRunStore.getState().apply({ type: 'phase', phase: 'revising' }));
    expect(scroll).toHaveBeenCalledWith(0, 0);
    scroll.mockClear();
    fireEvent.click(screen.getByTestId('settings-link'));
    expect(scroll).toHaveBeenCalledWith(0, 0);
  });

  it('sends an unknown address to the first page', async () => {
    open('/nowhere');
    await screen.findByRole('heading', { level: 1 }, { timeout: 15_000 });
    expect(
      within(steps())
        .getByRole('link', { name: /Source/ })
        .getAttribute('aria-current')
    ).toBe('step');
  });
});
