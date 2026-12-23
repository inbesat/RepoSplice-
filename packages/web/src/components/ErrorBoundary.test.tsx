import { cleanup, render, screen } from '@testing-library/react';
import type { JSX } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toUiError } from '../lib/errors.js';
import { ErrorBoundary } from './ErrorBoundary.js';

function Thrower({ message }: { readonly message: string }): JSX.Element {
  throw new Error(message);
}

describe('ErrorBoundary', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('replaces a broken page with the reason and a way on', () => {
    render(
      <ErrorBoundary label="probe">
        <Thrower message="CONFIG_ERROR: bad port" />
      </ErrorBoundary>
    );
    expect(screen.getByText('The merge could not start with this setup')).toBeTruthy();
    expect(screen.getByText('CONFIG_ERROR: bad port')).toBeTruthy();
    expect(screen.getByTestId('error-id').textContent).toMatch(/^Error id: \S/);
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy error id' })).toBeTruthy();
  });

  it('leaves its neighbours alone', () => {
    render(
      <>
        <ErrorBoundary>
          <p>still here</p>
        </ErrorBoundary>
        <ErrorBoundary>
          <Thrower message="broken" />
        </ErrorBoundary>
      </>
    );
    expect(screen.getByText('still here')).toBeTruthy();
  });
});

describe('toUiError', () => {
  it('maps a code to a title and a next step, and keeps the message', () => {
    expect(toUiError('LICENSE_VIOLATION', new Error('GPL-3.0'))).toMatchObject({
      family: 'license',
      title: 'A licence stopped the run',
      message: 'GPL-3.0',
    });
    expect(toUiError('AI_PROVIDER_ERROR', 'upstream 500').recovery).toContain('key in Settings');
    expect(toUiError('SANDBOX_FAILED', '').message).toBe('No reason was given.');
    expect(toUiError(undefined, new Error('CONFIG_ERROR: missing field')).family).toBe('config');
    expect(toUiError(undefined, new Error('mystery')).title).toBe('Something went wrong');
  });
});
