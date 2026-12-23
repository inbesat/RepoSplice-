// P-227: the frame at phone and desktop widths. jsdom has no layout, so these check which
// form is rendered; the sizes themselves are in index.css.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { AppShell } from './AppShell.js';
import { IDLE_RUN, useRunStore } from '../store/run.js';
import { installMatchMediaStub } from '../test/setup.js';
import { serve } from '../test/server.js';

function show(width: number): void {
  installMatchMediaStub(query => {
    const max = /max-width:\s*([\d.]+)px/.exec(query);
    return max !== null && width <= Number(max[1]);
  });
  render(
    <MemoryRouter initialEntries={['/sources']}>
      <AppShell />
    </MemoryRouter>
  );
}

beforeEach(() => {
  useRunStore.getState().reset();
  serve({ '/api/merge/current': IDLE_RUN });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  installMatchMediaStub();
});

describe('responsive shell', () => {
  it('puts the steps in a bottom bar on a phone', () => {
    show(375);
    expect(screen.getByTestId('bottom-stepper').getAttribute('aria-label')).toBe('Merge steps');
    expect(screen.queryByTestId('run-status')).toBeNull();
    expect(screen.getByTestId('settings-link')).toBeTruthy();
  });

  it('shows each step with its fact on a wide screen', () => {
    show(1280);
    expect(screen.queryByTestId('bottom-stepper')).toBeNull();
    expect(screen.getByTestId('run-status').textContent).toBe('Not run yet');
  });
});
