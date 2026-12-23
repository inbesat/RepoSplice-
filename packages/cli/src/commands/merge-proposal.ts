import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  DependencyReport,
  FileOrigin,
  PipelineStage,
  ReasoningEventLike,
} from '@repo-stitcher/core';
import type { LicenseReportData } from './license.js';

/** One file the merge wrote itself, as opposed to one it carried over. */
export interface ProposalFile {
  path: string;
  kind: 'add' | 'modify' | 'delete';
  origin: 'agent' | 'generated';
  oldText?: string;
  newText?: string;
  /** The text was left out because it is binary or too large to show. */
  omitted?: boolean;
}

export interface CarriedFile {
  path: string;
  source: 'A' | 'B';
}

/** What a person reviews: a child repository that has already been checked. */
export interface MergeProposal {
  /** The staged child. It is deleted once the run ends without approval. */
  directory: string;
  files: ProposalFile[];
  carried: CarriedFile[];
  agent?: { prompt: string; summary: string; model: string; tokens: number };
  /** Why the last revision was undone, when it was. */
  problem?: string;
}

export type ReviewDecision =
  | { type: 'approve' }
  | { type: 'reject'; reason: string }
  | { type: 'revise'; feedback?: string; exclude?: string[] };

export interface SandboxEvidence {
  image: string;
  network: boolean;
  build?: { status: 'ok' | 'failed'; exit: number; durationMs: number; command: string };
  tests?: {
    command: string;
    exit: number;
    durationMs: number;
    passed: number;
    failed: number;
    skipped: number;
    failures: { name: string; message: string }[];
  };
  logs: { name: string; lines: string[] }[];
  limits: { timeoutMs: number; memoryMb: number };
  verdict: 'pass' | 'fail';
}

/** Evidence the driver publishes as it is produced, including on failure. */
export type MergeReport =
  | { type: 'deps'; report: DependencyReport }
  | { type: 'licenses'; data: LicenseReportData }
  | { type: 'sandbox'; evidence: SandboxEvidence }
  | { type: 'provenance'; origins: FileOrigin[]; credits: string; sbom: string }
  | { type: 'agent'; event: ReasoningEventLike }
  | { type: 'activity'; message: string }
  /** A stage that moved outside the pipeline's one pass, while a proposal was open. */
  | { type: 'stage'; stage: PipelineStage; status: StageReportStatus };

export type StageReportStatus =
  'pending' | 'running' | 'passed' | 'skipped' | 'failed' | 'awaiting_hil';

export const MAX_PREVIEW_BYTES = 256 * 1024;

/** Read a text file for display. `undefined` means it cannot be shown. */
export async function previewText(path: string): Promise<string | undefined> {
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile() || info.size > MAX_PREVIEW_BYTES) return undefined;
  const text = await readFile(path, 'utf8');
  return text.includes('\0') ? undefined : text;
}

export async function generatedFiles(child: string, paths: string[]): Promise<ProposalFile[]> {
  return Promise.all(
    paths.map(async path => {
      const newText = await previewText(join(child, path));
      return {
        path,
        kind: 'add' as const,
        origin: 'generated' as const,
        ...(newText === undefined ? { omitted: true } : { newText }),
      };
    })
  );
}
