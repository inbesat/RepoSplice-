// Choosing files from both repositories.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSourcesStore } from '../store/selection.js';
import { DAYKIT, LEDGER } from '../test/fixtures.js';
import { serve } from '../test/server.js';
import { SelectPage } from './SelectPage.js';

const file = (path: string) => ({ path, type: 'file', size: 100 });

function open(): void {
  render(
    <MemoryRouter>
      <SelectPage />
    </MemoryRouter>
  );
}

const pane = (slot: 'A' | 'B') => within(screen.getByLabelText(`Files from ${slot}`));

beforeEach(() => {
  useSourcesStore.getState().reset();
  serve({
    '/api/repos/r1/tree': { entries: [file('alpha.md'), file('README.md')] },
    '/api/repos/r2/tree': { entries: [file('beta.md'), file('README.md')] },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SelectPage', () => {
  it('needs a file from each side before it continues, and keeps the choice', async () => {
    useSourcesStore.getState().addSource('A', LEDGER);
    useSourcesStore.getState().addSource('B', DAYKIT);
    open();
    expect(
      (screen.getByRole('button', { name: 'Continue to Run' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(screen.getByText('Choose at least one file from A and B.')).toBeTruthy();
    fireEvent.click(await pane('A').findByLabelText('alpha.md'));
    expect(screen.getByText('Choose at least one file from B.')).toBeTruthy();
    fireEvent.click(await pane('B').findByLabelText('beta.md'));
    expect(screen.getByRole('link', { name: 'Continue to Run' }).getAttribute('href')).toBe(
      '/stitch'
    );
    expect(useSourcesStore.getState().selectionA).toEqual(['alpha.md']);
    cleanup();
    open();
    expect(((await pane('B').findByLabelText('beta.md')) as HTMLInputElement).checked).toBe(true);
  });

  it('sends a person without repositories back to choose them', () => {
    open();
    expect(screen.getByText('Choose both repositories first.')).toBeTruthy();
    cleanup();
    useSourcesStore.getState().addSource('A', LEDGER);
    open();
    expect(screen.getByText('Repository B is still missing.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Choose repositories' })).toBeTruthy();
  });
});
