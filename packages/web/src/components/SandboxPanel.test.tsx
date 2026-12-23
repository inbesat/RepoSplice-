import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SandboxEvidence } from '../api/sandbox.js';
import { Refusal, serve } from '../test/server.js';
import { SandboxPanel, SandboxView } from './SandboxPanel.js';

const FAILED: SandboxEvidence = {
  image: 'oven/bun:1.1',
  network: false,
  build: { status: 'failed', exit: 1, durationMs: 4200, command: 'bun run build' },
  tests: {
    passed: 7,
    failed: 1,
    skipped: 0,
    failures: [{ name: 'math adds', message: 'expected 2 to be 3' }],
  },
  logs: [{ name: 'Build', lines: ['+ bun run build', 'error TS2345 boom'] }],
  limits: { timeoutMs: 900_000, memoryMb: 512 },
  verdict: 'fail',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SandboxPanel', () => {
  it('reports the verdict, the build and each failed test', async () => {
    serve({ '/api/sandbox/j1': { ...FAILED, jobId: 'j1' } });
    render(<SandboxPanel jobId="j1" />);
    expect((await screen.findByTestId('sandbox-verdict')).textContent).toBe(
      'Failed. Checked in a Docker container with no network access.'
    );
    expect(screen.getByText('Failed with exit code 1')).toBeTruthy();
    expect(screen.getByLabelText('Failed tests').textContent).toContain('expected 2 to be 3');
    expect(screen.getByTestId('sandbox-limits').textContent).toContain('900 s and 512 MB');
    fireEvent.click(screen.getByRole('button', { name: /^Build/ }));
    expect(screen.getByText(/error TS2345 boom/)).toBeTruthy();
  });

  it('does not invent a test count', () => {
    const tests = { passed: 0, failed: 0, skipped: 0, exit: 0, failures: [] };
    render(<SandboxView evidence={{ ...FAILED, tests, verdict: 'pass' }} />);
    expect(screen.getByText(/did not print a count/)).toBeTruthy();
    expect(screen.queryByText(/0 passed/)).toBeNull();
  });

  it('says when a script does not exist', () => {
    const { logs, limits } = FAILED;
    render(<SandboxView evidence={{ logs, limits, network: true, verdict: 'pass' }} />);
    expect(screen.getByText('Neither repository has a build script.')).toBeTruthy();
    expect(screen.getByText('Neither repository has a test script.')).toBeTruthy();
    expect(screen.getByTestId('sandbox-verdict').textContent).toContain('could use the network');
  });

  it('shows why the results could not be read', async () => {
    serve({ '/api/sandbox/j1': new Refusal(404, 'Unknown run.') });
    render(<SandboxPanel jobId="j1" />);
    expect((await screen.findByRole('alert')).textContent).toContain('Unknown run.');
  });
});
