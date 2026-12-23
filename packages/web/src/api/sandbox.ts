// P-221: what Docker reported for a run's build and tests.

import { describeFailure } from './repos.js';

export type SandboxBackendKind = 'docker' | 'unavailable';

export interface SandboxCapabilities {
  backend: SandboxBackendKind;
  detail?: string;
}

export interface SandboxBuildInfo {
  status: 'ok' | 'failed';
  exit: number;
  durationMs: number;
  command?: string;
}

export interface SandboxTestFailure {
  name: string;
  message: string;
}

export interface SandboxTestsInfo {
  command?: string;
  exit?: number;
  durationMs?: number;
  passed: number;
  failed: number;
  skipped: number;
  failures: SandboxTestFailure[];
}

export interface SandboxLogSection {
  name: string;
  lines: string[];
}

/** The evidence one run saved. A project without a script has no entry for it. */
export interface SandboxEvidence {
  image?: string;
  network?: boolean;
  build?: SandboxBuildInfo;
  tests?: SandboxTestsInfo;
  logs: SandboxLogSection[];
  limits: { timeoutMs: number; memoryMb: number };
  verdict: 'pass' | 'fail';
}

export interface SandboxResult extends SandboxEvidence {
  jobId: string;
}

export async function getSandboxResult(jobId: string): Promise<SandboxResult> {
  const response = await fetch(`/api/sandbox/${encodeURIComponent(jobId)}`);
  if (!response.ok) throw new Error(await describeFailure(response));
  return (await response.json()) as SandboxResult;
}

export async function getSandboxCapabilities(): Promise<SandboxCapabilities> {
  const response = await fetch('/api/sandbox/capabilities');
  if (!response.ok) throw new Error(await describeFailure(response));
  return (await response.json()) as SandboxCapabilities;
}
