// P-315 — the cross-cutting WIRE types: the shapes the CLI server must
// implement and the web client consumes. One owner (inbesat) edits this
// package; the web lane reads it (ADR-002's rejected "both lanes edit a
// shared package" conflict is avoided by single ownership).
//
// The P-314-frozen contracts stay where they are: core/src/events/*,
// core/src/jobs/types.ts and web/src/lib/ws.ts are NOT duplicated here.
//
// Every declaration below is copied verbatim from the web client's local
// declarations, so adopting the package cannot change the wire contract.

/** Where a source comes from: a GitHub repo or a local path. */
export const SOURCE_KINDS = ['github', 'local'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** A source's readiness (P-215's status field). */
export const SOURCE_STATUSES = ['ready', 'pending', 'error'] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

/** Narrowing helper for untrusted wire input. */
export function isSourceKind(value: unknown): value is SourceKind {
  return typeof value === 'string' && (SOURCE_KINDS as readonly string[]).includes(value);
}

/** Narrowing helper for untrusted wire input. */
export function isSourceStatus(value: unknown): value is SourceStatus {
  return typeof value === 'string' && (SOURCE_STATUSES as readonly string[]).includes(value);
}

/** One configured source (the A/B slot content). */
export interface SourceRecord {
  readonly id: string;
  readonly kind: SourceKind;
  /** `owner/repo` (github kind). */
  readonly repo?: string;
  /** Filesystem path (local kind). */
  readonly path?: string;
  /** Optional ref (branch/tag/sha) for github sources. */
  readonly ref?: string;
  /** P-215's status field, seeded `ready` on success. */
  readonly status: SourceStatus;
}

/** One entry of a source's flat file tree. */
export interface TreeEntry {
  /** Repo-relative POSIX path (`src/index.ts`). */
  readonly path: string;
  readonly type: 'file' | 'dir';
  /** Files: byte size. Directories: 0 (or the server's aggregate). */
  readonly size: number;
  /** Content hash, when the server has one (P-103's blobHash). */
  readonly blobSha?: string;
}

/** One directory page (P-232's paginated tree contract). */
export interface TreePage {
  readonly entries: readonly TreeEntry[];
  readonly nextCursor?: string;
}

/** What a merge run reports back. */
export interface MergeSummary {
  readonly files: number;
  readonly deps: string[];
  readonly licenses: string[];
  readonly outputPath?: string;
  /** The job that produced it, once the run is recorded. */
  readonly jobId?: string;
  /** Why the last revision was undone, when it was. */
  readonly problem?: string;
}

/** Body: the A/B selections (sorted repo-relative paths, ADR-099). */
export interface MergeRunRequest {
  readonly selectionA: readonly string[];
  readonly selectionB: readonly string[];
  readonly sourceA?: string;
  readonly sourceB?: string;
  /** The feature to build. Absent combines the files as they are. */
  readonly prompt?: string;
}

/** Body: change a proposal that is waiting for review. */
export interface MergeReviseRequest {
  readonly feedback?: string;
  readonly exclude?: readonly string[];
}

export type MergePhase =
  | 'idle'
  | 'running'
  | 'review'
  | 'revising'
  | 'publishing'
  | 'published'
  | 'rejected'
  | 'cancelled'
  | 'failed';

export type StageStatus =
  'pending' | 'running' | 'passed' | 'failed' | 'skipped' | 'paused' | 'rolled-back';

/** One line of a run's activity log, in arrival order. */
export type ActivityEvent =
  | { readonly type: 'reasoning'; readonly id: string; readonly text: string }
  | {
      readonly type: 'tool';
      readonly id: string;
      readonly toolName: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly status: 'running' | 'done' | 'failed';
      readonly summary?: string;
    }
  | { readonly type: 'note'; readonly id: string; readonly text: string };

/** What the merge socket topic carries. */
export type MergeStreamEvent =
  | ActivityEvent
  | { readonly type: 'progress'; readonly step: string; readonly status: string }
  | { readonly type: 'phase'; readonly phase: MergePhase };

/** The dashboard's one active run, so a reload can pick it up again. */
export interface MergeState {
  readonly phase: MergePhase;
  readonly jobId?: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly request?: MergeRunRequest;
  readonly stages: Readonly<Record<string, string>>;
  readonly activity: readonly ActivityEvent[];
  readonly summary?: MergeSummary;
  readonly error?: { readonly code: string; readonly message: string };
  readonly reason?: string;
}

/** One file of a proposal that the merge wrote itself. */
export interface ProposedFile {
  readonly path: string;
  readonly kind: 'add' | 'modify' | 'delete';
  readonly origin: 'agent' | 'generated';
  readonly oldText?: string;
  readonly newText?: string;
  readonly omitted?: boolean;
}

export interface ProposedDiff {
  readonly files: readonly ProposedFile[];
  readonly carried: readonly { readonly path: string; readonly source: 'A' | 'B' }[];
  readonly agent?: {
    readonly prompt: string;
    readonly summary: string;
    readonly model: string;
    readonly tokens: number;
  };
  readonly problem?: string;
}

/** Body: approve a proposal and create repo C. */
export interface MergeApproveRequest {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly note: string;
}

/** Body: reject a proposal with a reason. */
export interface MergeRejectRequest {
  readonly reason: string;
}

/** The UI theme choice (P-226). */
export type ThemeChoice = 'light' | 'dark' | 'auto';

/** The three license policy lists (P-220). */
export type LicenseListName = 'allow' | 'warn' | 'deny';

export type AgentProvider = 'anthropic' | 'openrouter' | 'openai' | 'ollama';

/** Effective settings. `keys` says which are set and never carries a value. */
export interface SettingsData {
  readonly agent: {
    readonly provider?: AgentProvider;
    readonly model?: string;
    readonly maxTokens: number;
    readonly maxCostUsd: number;
    /** Whether a feature request can run now, and with what. */
    readonly ready: boolean;
    readonly using?: { readonly provider: AgentProvider; readonly model: string };
    readonly reason?: string;
  };
  readonly ollamaUrl?: string;
  readonly sandbox: {
    readonly timeoutSec: number;
    readonly memory: string;
    readonly network: boolean;
    readonly image?: string;
  };
  readonly licensePolicy: Readonly<Record<LicenseListName, readonly string[]>>;
  readonly keys: Readonly<Record<string, boolean>>;
  /** Set when the server was started with `--offline`. */
  readonly offline: boolean;
  /** The file these settings are saved to. */
  readonly file: string;
}

/** Deep-partial patch body for PATCH /api/settings. `null` clears a value. */
export interface SettingsPatch {
  agent?: {
    provider?: AgentProvider | null;
    model?: string | null;
    maxTokens?: number;
    maxCostUsd?: number;
  };
  ollamaUrl?: string | null;
  sandbox?: { timeoutSec?: number; memory?: string; network?: boolean; image?: string | null };
  licensePolicy?: Record<LicenseListName, readonly string[]>;
}

/** The exported/importable session bundle (P-230). */
export interface SessionBundle {
  version: 1;
  exportedAt: string;
  sources: { A: SourceRecord[]; B: SourceRecord[] };
  selection: { A: string[]; B: string[] };
  resolutions: Record<string, string>;
  licenseDecisions: Record<string, 'allow' | 'deny'>;
}
