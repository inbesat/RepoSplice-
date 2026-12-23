// P-231: every page scans clean, and the file tree works from the keyboard. The tabs'
// keyboard is tested in components/kit.test.tsx.
//
// jsdom has no layout engine, so 'color-contrast' is disabled for the
// scan (P-209's token tests own contrast); any further exclusion gets
// recorded in ADR-116 rather than silently dropped.

import 'axe-core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileTree } from '../components/FileTree.js';
import { AppShellRoutes } from '../router.js';
import { useRunStore } from '../store/run.js';
import { useSourcesStore } from '../store/selection.js';
import { chooseBoth, PROPOSAL, REVIEW, SETTINGS } from '../test/fixtures.js';
import { serve } from '../test/server.js';

interface AxeViolation {
  id: string;
  impact: string | null;
}

interface AxeLike {
  run: (
    context: Element,
    options?: Record<string, unknown>
  ) => Promise<{ violations: AxeViolation[] }>;
}

const axeOf = (): AxeLike => (window as unknown as { axe?: AxeLike }).axe as AxeLike;

async function scan(): Promise<AxeViolation[]> {
  const engine = axeOf();
  const res = await engine.run(document.body, {
    rules: { 'color-contrast': { enabled: false } },
  });
  return res.violations;
}

const SOURCE = { id: 'r1', kind: 'local', path: '/tmp/rA', status: 'ready' } as const;

const TREE = [
  { path: 'src', type: 'dir', size: 0 },
  { path: 'src/a.ts', type: 'file', size: 512 },
];

const SERVER = {
  '/api/repos/sources': { sources: [] },
  '/api/repos/r1/tree': { entries: TREE },
  '/api/repos/r2/tree': { entries: TREE },
  '/api/merge/current': REVIEW,
  '/api/merge/proposed-diff': PROPOSAL,
  '/api/settings': SETTINGS,
  '/api/sandbox/capabilities': { backend: 'docker' },
  '/api/jobs': { jobs: [] },
};

describe('a11y (P-231)', () => {
  beforeEach(() => {
    document.documentElement.lang = 'en';
    document.title = 'RepoSplice';
    chooseBoth();
    serve(SERVER);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    useSourcesStore.getState().reset();
    useRunStore.getState().reset();
  });

  it.each([
    ['/sources', 'heading'],
    ['/select', 'tree'],
    ['/stitch', 'link'],
    ['/review', 'tablist'],
    ['/results', 'link'],
    ['/history', 'heading'],
    ['/settings', 'form'],
  ])('%s has no axe violations', async (path, ready) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <AppShellRoutes />
      </MemoryRouter>
    );
    const main = within(screen.getByRole('main'));
    await waitFor(
      () => {
        expect(main.getByRole('heading', { level: 1 })).toBeTruthy();
        if (ready === 'form') expect(main.getByTestId('agent-status')).toBeTruthy();
        else expect(main.getAllByRole(ready).length).toBeGreaterThan(0);
        expect(main.queryByText(/^(Loading|Reading)/)).toBeNull();
      },
      { timeout: 15_000 }
    );
    expect(await scan()).toEqual([]);
  });

  it('tree keyboard', async () => {
    render(<FileTree source={SOURCE} height={300} />);
    await screen.findByRole('treeitem', { name: /src/ });
    const tree = screen.getByRole('tree');
    const rowSrc = within(tree).getAllByRole('treeitem')[0] as HTMLElement;
    // ArrowRight expands the focused directory (arborist's store update
    // lands on the next act flush — poll before asserting the attribute).
    fireEvent.keyDown(rowSrc, { key: 'ArrowRight' });
    await screen.findByText('a.ts');
    // arborist remounts rows on open — re-query before reading the attribute.
    expect(within(tree).getAllByRole('treeitem')[0]?.getAttribute('aria-expanded')).toBe('true');
    // ArrowDown moves focus to the next visible row.
    const rows = within(tree).getAllByRole('treeitem');
    rows[1]?.focus();
    fireEvent.keyDown(rows[0] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[1]);
    // ArrowUp moves back.
    fireEvent.keyDown(rows[1] as HTMLElement, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rows[0]);
  });
});
