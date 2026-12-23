// P-222: client for the provenance routes: the file map, CREDITS and the SBOM.
// Wire types are local because this package cannot import the core barrel (TS6059, ADR-104).

import { describeFailure } from './repos.js';
import { parseConfidence, type ConfidenceView } from './confidence.js';

/**
 * Simplified per-file attribution, per the P-222 spec.
 * Tolerates core's richer `FileOrigin` (P-181) fields via fallbacks:
 * `commit` ← `sourceCommit`, `author` ← `sourceAuthor`.
 */
export interface OriginRow {
  repo: string;
  commit: string;
  author?: string;
  /** Where the file was in its own repository. */
  sourcePath?: string;
  /** P-352: the file's composite confidence, when provenance recorded one. */
  confidence?: ConfidenceView;
}

/** One attribution as a finished run saved it (core's `FileOrigin`). */
export interface FileOrigin {
  readonly file: string;
  readonly repo: string;
  readonly sourceCommit: string;
  readonly sourcePath: string;
  readonly sourceAuthor?: string;
}

/** `GET /api/provenance/map`: path to simplified origin. */
export type ProvenanceMap = Record<string, OriginRow>;

/** One repo group in the generated CREDITS document. */
export interface CreditsGroup {
  label: string;
  files: readonly string[];
}

/** `GET /api/provenance/credits` — the generated markdown plus its groups. */
export interface CreditsDoc {
  text: string;
  groups: readonly CreditsGroup[];
}

/**
 * `GET /api/provenance/map` — attribution per file.
 * `commit` ← `sourceCommit`, `author` ← `sourceAuthor` when the server
 * emits core's full `FileOrigin` shape.
 */
export async function getProvenanceMap(): Promise<ProvenanceMap> {
  const response = await fetch('/api/provenance/map');
  if (!response.ok) throw new Error(await describeFailure(response));
  const raw = (await response.json()) as Record<string, Record<string, unknown>>;
  const map: Record<string, OriginRow> = {};
  for (const path of Object.keys(raw)) {
    const v = raw[path] ?? {};
    const author = v.author ?? v.sourceAuthor;
    const confidence = parseConfidence(v.confidence);
    map[path] = {
      repo: String(v.repo ?? 'unknown'),
      commit: String(v.commit ?? v.sourceCommit ?? ''),
      ...(author !== undefined && author !== null ? { author: String(author) } : {}),
      ...(typeof v.sourcePath === 'string' ? { sourcePath: v.sourcePath } : {}),
      ...(confidence !== undefined ? { confidence } : {}),
    };
  }
  return map;
}

/** `GET /api/provenance/credits` — the generated CREDITS markdown + groups. */
export async function getCredits(): Promise<CreditsDoc | null> {
  const response = await fetch('/api/provenance/credits');
  if (!response.ok) throw new Error(await describeFailure(response));
  return (await response.json()) as CreditsDoc | null;
}

/**
 * `GET /api/provenance/sbom` — the rendered SBOM document (P-183,
 * CycloneDX JSON). Parsed as a plain object; the SBOM tab pretty-prints it.
 */
export async function getSbom(): Promise<Record<string, unknown> | null> {
  const response = await fetch('/api/provenance/sbom');
  if (!response.ok) throw new Error(await describeFailure(response));
  return (await response.json()) as Record<string, unknown> | null;
}
