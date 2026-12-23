// P-219: the dependency report and the versions a person chose.
//
// These types mirror core's DependencyReport as it is serialised. They stay local because
// the browser bundle must not pull in the core package.

import { describeFailure } from './repos.js';

export { resolveDep } from './client.generated.js';

export type ConflictStatus = 'auto-resolved' | 'needs-attention' | 'warning';

export interface DepsConflictEntry {
  type: 'version' | 'peer' | 'script' | 'config';
  package: string;
  values: Record<string, string>;
  suggestedResolution?: string;
  dedupeStrategy?: 'hoist' | 'nest' | 'error';
  severity: 'error' | 'warning';
  status: ConflictStatus;
  resolution?: string;
}

export interface DependencyReport {
  generatedAt: string;
  ecosystem: 'npm' | 'python' | 'cargo' | 'go';
  inputSources: { repoName: string; manifestPath: string }[];
  merged: object;
  dependencyCount: { direct: number; dev: number; peer: number; total: number };
  conflicts: DepsConflictEntry[];
  dedupe: object[];
  scripts: { merged: Record<string, string>; collisions: DepsConflictEntry[] };
  lockfile: {
    status: 'generated' | 'failed' | 'skipped';
    path?: string;
    command?: string;
    error?: string;
  } | null;
  summary: { mergeable: boolean; needsHuman: boolean; blockedBy: string[] };
}

/** `null` until a run has combined the manifests. */
export async function getDepsReport(): Promise<DependencyReport | null> {
  const response = await fetch('/api/deps/report');
  if (!response.ok) throw new Error(await describeFailure(response));
  return (await response.json()) as DependencyReport | null;
}
