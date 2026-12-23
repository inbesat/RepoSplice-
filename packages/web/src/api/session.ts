// P-230: saving a setup to a file and opening it again. Export, import and coerceBundle
// share one wire type, so they cannot drift apart. The server keeps the dependency and
// licence decisions of a bundle; the page restores the repositories and the chosen files.

import { describeFailure } from './repos.js';
import type { SourceRecord } from './repos.js';
import { useSourcesStore } from '../store/selection.js';
import type { SessionBundle } from '@repo-stitcher/shared';

export type { SessionBundle };

/** Older bundles import with defaults (P-200 coercion rule). */
export function coerceBundle(raw: unknown): SessionBundle {
  const source = (raw ?? {}) as Record<string, unknown>;
  const version = typeof source['version'] === 'number' ? source['version'] : 1;
  if (version !== 1) throw new Error(`unsupported session bundle version: ${String(version)}`);
  const sources = (source['sources'] ?? {}) as Record<string, unknown>;
  const selection = (source['selection'] ?? {}) as Record<string, unknown>;
  const asRecords = (value: unknown): SourceRecord[] =>
    Array.isArray(value) ? (value as SourceRecord[]) : [];
  const asPaths = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((p): p is string => typeof p === 'string') : [];
  const asRecord = (value: unknown): Record<string, string> =>
    value !== null && typeof value === 'object' ? (value as Record<string, string>) : {};
  const licences = asRecord(source['licenseDecisions']);
  return {
    version: 1,
    exportedAt:
      typeof source['exportedAt'] === 'string' ? source['exportedAt'] : new Date().toISOString(),
    sources: { A: asRecords(sources['A']), B: asRecords(sources['B']) },
    selection: { A: asPaths(selection['A']), B: asPaths(selection['B']) },
    resolutions: asRecord(source['resolutions']),
    licenseDecisions: licences as Record<string, 'allow' | 'deny'>,
  };
}

/** Put a bundle on screen: its repositories first in their slots, then its files. */
export function applyBundle(bundle: Pick<SessionBundle, 'sources' | 'selection'>): void {
  const store = useSourcesStore.getState();
  const [sourceA] = bundle.sources.A;
  const [sourceB] = bundle.sources.B;
  if (sourceA !== undefined) store.chooseSource('A', sourceA);
  if (sourceB !== undefined) store.chooseSource('B', sourceB);
  if (bundle.selection.A.length > 0) store.setSelection('A', bundle.selection.A);
  if (bundle.selection.B.length > 0) store.setSelection('B', bundle.selection.B);
}

/**
 * The server knows the decisions and the last run; the page knows what is chosen now.
 * What is on screen wins, because that is what the person thinks they are saving.
 */
export async function exportSession(): Promise<SessionBundle> {
  const response = await fetch('/api/session/export');
  if (!response.ok) throw new Error(await describeFailure(response));
  const bundle = coerceBundle(await response.json());
  const { sourcesA, sourcesB, selectionA, selectionB } = useSourcesStore.getState();
  if (sourcesA.length === 0 && sourcesB.length === 0) return bundle;
  return {
    ...bundle,
    sources: { A: sourcesA.slice(0, 1), B: sourcesB.slice(0, 1) },
    selection: { A: [...selectionA], B: [...selectionB] },
  };
}

export interface ImportedSession {
  /** What could not be restored, e.g. a branch that no longer exists. */
  readonly warnings: string[];
  /** The repositories as this server knows them. Their ids differ between machines. */
  readonly sources: SessionBundle['sources'];
}

export async function importSession(bundle: SessionBundle): Promise<ImportedSession> {
  const response = await fetch('/api/session/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bundle),
  });
  if (!response.ok) throw new Error(await describeFailure(response));
  const body = (await response.json()) as Partial<ImportedSession>;
  return {
    warnings: Array.isArray(body.warnings)
      ? body.warnings.filter((warning): warning is string => typeof warning === 'string')
      : [],
    sources: body.sources ?? { A: [], B: [] },
  };
}
