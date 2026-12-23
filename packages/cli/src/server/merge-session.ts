import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  friendlyError,
  parsePackageJson,
  type DependencyReport,
  type FileOrigin,
  type StitchError,
} from '@repo-stitcher/core';
import type {
  ActivityEvent,
  MergePhase,
  MergeRunRequest,
  MergeState,
  MergeSummary,
  ProposedDiff,
} from '@repo-stitcher/shared';
import { err, ok, type Result } from 'neverthrow';
import type { LicenseReportData } from '../commands/license.js';
import { createQueuedMergeDriver, type QueuedDriverOptions } from '../commands/merge-job.js';
import {
  previewText,
  type MergeProposal,
  type MergeReport,
  type ReviewDecision,
  type SandboxEvidence,
} from '../commands/merge-proposal.js';
import type { MergePipelineOptions } from '../commands/merge.js';
import type { WsHub } from './ws.js';

const MAX_ACTIVITY = 1_000;
const MAX_ARGUMENT = 240;
const ACTIVE = new Set<MergePhase>(['running', 'review', 'revising', 'publishing']);

/** The evidence one run produced. It is saved beside the output for later. */
export interface RunEvidence {
  deps?: DependencyReport;
  licenses?: LicenseReportData;
  sandbox?: SandboxEvidence;
  provenance?: { origins: FileOrigin[]; credits: string; sbom: string };
}

/** What is kept on disk about a finished run. */
export interface SavedRun {
  state: MergeState;
  evidence: RunEvidence;
  proposal?: ProposedDiff;
}

interface Run {
  phase: MergePhase;
  jobId?: string;
  startedAt: string;
  finishedAt?: string;
  request: MergeRunRequest;
  stages: Record<string, string>;
  activity: ActivityEvent[];
  summary?: MergeSummary;
  error?: { code: string; message: string };
  reason?: string;
  proposal?: MergeProposal;
  evidence: RunEvidence;
  controller: AbortController;
  outputPath: string;
  /** Settles when the run next needs a person, or ends. */
  turn: Deferred<Result<MergeSummary, StitchError>>;
  decide?: (decision: ReviewDecision) => void;
  recorded: Deferred<string | undefined>;
  ended: Promise<void>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

export interface MergeSessionOptions {
  cwd: string;
  offline: boolean;
  hub: Pick<WsHub, 'publish'>;
  driver: Omit<QueuedDriverOptions, 'onProgress' | 'onReport' | 'onJob' | 'review' | 'signal'>;
  perf?: MergePipelineOptions['perf'];
  /** Replaces the pipeline in tests. */
  createDriver?: typeof createQueuedMergeDriver;
}

function refusal(message: string): StitchError {
  return { code: 'CONFIG_ERROR', field: 'merge', message };
}

export function describeError(error: StitchError): string {
  if ('message' in error && error.message) return error.message;
  if (error.code === 'DEPENDENCY_CONFLICT') return error.details;
  if (error.code === 'LICENSE_VIOLATION')
    return 'The licences of these two repositories cannot be combined as they are.';
  if (error.code === 'SANDBOX_FAILED')
    return `The combined project failed its ${error.step} step. Read the log for the cause.`;
  return friendlyError(error);
}

/** Tool arguments can hold whole files. Keep enough to say what was touched. */
function shorten(args: unknown): Record<string, unknown> {
  if (typeof args !== 'object' || args === null) return {};
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key,
      typeof value === 'string' && value.length > MAX_ARGUMENT
        ? `${value.slice(0, MAX_ARGUMENT)}…`
        : value,
    ])
  );
}

/** Runs one merge at a time and holds it open until a person decides. */
export class MergeSession {
  readonly #options: MergeSessionOptions;
  #run: Run | undefined;
  #closed = false;

  constructor(options: MergeSessionOptions) {
    this.#options = options;
  }

  get active(): boolean {
    return this.#run !== undefined && ACTIVE.has(this.#run.phase);
  }

  state(): MergeState {
    const run = this.#run;
    if (!run) return { phase: 'idle', stages: {}, activity: [] };
    return {
      phase: run.phase,
      ...(run.jobId !== undefined ? { jobId: run.jobId } : {}),
      startedAt: run.startedAt,
      ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
      request: run.request,
      stages: run.stages,
      activity: run.activity,
      ...(run.summary !== undefined ? { summary: run.summary } : {}),
      ...(run.error !== undefined ? { error: run.error } : {}),
      ...(run.reason !== undefined ? { reason: run.reason } : {}),
    };
  }

  /** Begin a run. `ready` settles at the first review, or when it ends early. */
  start(
    request: MergeRunRequest,
    sources: MergePipelineOptions['sources']
  ): Result<
    { ready: Promise<Result<MergeSummary, StitchError>>; job: Promise<string | undefined> },
    StitchError
  > {
    if (this.#closed) return err(refusal('The server is stopping.'));
    if (this.active) return err(refusal('A merge is already open. Finish or cancel it first.'));
    const run: Run = {
      phase: 'running',
      startedAt: new Date().toISOString(),
      request,
      stages: {},
      activity: [],
      evidence: {},
      controller: new AbortController(),
      outputPath: join(this.#options.cwd, '.stitch', 'outputs', randomUUID()),
      turn: deferred(),
      recorded: deferred(),
      ended: Promise.resolve(),
    };
    this.#run = run;
    this.#setPhase(run, 'running');
    run.ended = this.#execute(run, sources);
    return ok({ ready: run.turn.promise, job: run.recorded.promise });
  }

  approve(): Result<Promise<Result<MergeSummary, StitchError>>, StitchError> {
    return this.#answer({ type: 'approve' }, 'publishing');
  }

  revise(input: {
    feedback?: string;
    exclude?: string[];
  }): Result<Promise<Result<MergeSummary, StitchError>>, StitchError> {
    const editable = new Set(
      this.#run?.proposal?.files.filter(file => file.origin === 'agent').map(file => file.path)
    );
    const unknown = input.exclude?.find(path => !editable.has(path));
    if (unknown !== undefined && this.#run?.phase === 'review')
      return err(refusal(`${unknown} is not one of the agent's changes.`));
    const answered = this.#answer({ type: 'revise', ...input }, 'revising');
    if (answered.isOk() && this.#run) {
      const asked = [
        ...(input.exclude?.length ? [`You left out ${input.exclude.join(', ')}.`] : []),
        ...(input.feedback?.trim() ? [`You asked for: ${input.feedback.trim()}`] : []),
      ];
      if (asked.length > 0)
        this.#log(this.#run, { type: 'note', id: randomUUID(), text: asked.join(' ') });
    }
    return answered;
  }

  async reject(reason: string): Promise<Result<void, StitchError>> {
    const run = this.#run;
    if (run?.phase !== 'review') return err(refusal('There is no proposal waiting for review.'));
    run.decide?.({ type: 'reject', reason });
    await run.ended;
    return ok(undefined);
  }

  async cancel(): Promise<boolean> {
    const run = this.#run;
    if (!run || !ACTIVE.has(run.phase)) return false;
    run.controller.abort();
    await run.ended;
    // Publication may have finished before the abort was seen.
    return run.phase === 'cancelled';
  }

  /** Stop the active run and wait until its workspace is removed. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.cancel();
  }

  proposal(): ProposedDiff | undefined {
    return this.#run?.proposal && publicProposal(this.#run.proposal);
  }

  async file(path: string): Promise<Result<{ path: string; text?: string }, StitchError>> {
    const proposal = this.#run?.proposal;
    const known =
      proposal?.carried.some(file => file.path === path) ||
      proposal?.files.some(file => file.path === path);
    if (!proposal || !known) return err(refusal('That file is not part of the proposal.'));
    const text = await previewText(join(proposal.directory, ...path.split('/')));
    return ok({ path, ...(text !== undefined ? { text } : {}) });
  }

  get evidence(): RunEvidence {
    return this.#run?.evidence ?? {};
  }

  /** Let a decision show up in the report it answers, without a new run. */
  amend(change: (evidence: RunEvidence) => RunEvidence): void {
    if (this.#run) this.#run.evidence = change(this.#run.evidence);
  }

  async saved(jobId: string): Promise<SavedRun | undefined> {
    if (this.#run?.jobId === jobId) {
      const proposal = this.proposal();
      return {
        state: this.state(),
        evidence: this.#run.evidence,
        ...(proposal ? { proposal } : {}),
      };
    }
    if (!/^[\w-]{1,100}$/.test(jobId)) return undefined;
    try {
      return JSON.parse(await readFile(this.#file(jobId), 'utf8')) as SavedRun;
    } catch {
      return undefined;
    }
  }

  #file(jobId: string): string {
    return join(this.#options.cwd, '.stitch', 'runs', `${jobId}.json`);
  }

  #answer(
    decision: ReviewDecision,
    phase: MergePhase
  ): Result<Promise<Result<MergeSummary, StitchError>>, StitchError> {
    const run = this.#run;
    if (run?.phase !== 'review' || !run.decide)
      return err(refusal('There is no proposal waiting for review.'));
    const decide = run.decide;
    delete run.decide;
    run.turn = deferred();
    this.#setPhase(run, phase);
    decide(decision);
    return ok(run.turn.promise);
  }

  async #execute(run: Run, sources: MergePipelineOptions['sources']): Promise<void> {
    const prompt = run.request.prompt?.trim();
    const drive = (this.#options.createDriver ?? createQueuedMergeDriver)({
      ...this.#options.driver,
      signal: run.controller.signal,
      onJob: id => {
        run.jobId = id;
        run.recorded.resolve(id);
      },
      onProgress: event => this.#move(run, event.stage, event.to),
      onReport: report => this.#receive(run, report),
      review: proposal => this.#review(run, proposal),
    });
    let result: Awaited<ReturnType<typeof drive>>;
    try {
      result = await drive({
        sources,
        outDir: run.outputPath,
        offline: this.#options.offline,
        dryRun: false,
        yes: false,
        ...(prompt ? { prompt } : {}),
        ...(this.#options.perf !== undefined ? { perf: this.#options.perf } : {}),
      });
    } catch (cause) {
      result = err({
        code: 'INTERNAL',
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
    run.finishedAt = new Date().toISOString();
    run.recorded.resolve(run.jobId);
    if (result.isOk() && result.value.outcome === 'completed') {
      if (run.proposal) run.proposal = { ...run.proposal, directory: run.outputPath };
      run.summary = { ...(run.summary ?? EMPTY), ...id(run), outputPath: run.outputPath };
      await this.#finish(run, 'published', ok(run.summary));
      return;
    }
    const error: StitchError = result.isErr()
      ? result.error
      : { code: 'INTERNAL', message: 'The merge stopped before it finished.' };
    if (error.code === 'USER_CANCELLED') run.reason = error.reason;
    else if (!run.controller.signal.aborted)
      run.error = { code: error.code, message: describeError(error) };
    const phase =
      error.code === 'USER_CANCELLED'
        ? 'rejected'
        : run.controller.signal.aborted
          ? 'cancelled'
          : 'failed';
    // The staged files are gone, so nothing can be read from them any more.
    if (run.proposal) run.proposal = { ...run.proposal, carried: [] };
    await this.#finish(run, phase, err(error));
  }

  async #finish(
    run: Run,
    phase: MergePhase,
    result: Result<MergeSummary, StitchError>
  ): Promise<void> {
    run.phase = phase;
    await this.#save(run);
    this.#setPhase(run, phase);
    run.turn.resolve(result);
  }

  async #review(run: Run, proposal: MergeProposal): Promise<ReviewDecision> {
    run.proposal = proposal;
    const summary = await summarize(run, proposal);
    run.summary = summary;
    return new Promise(done => {
      run.decide = done;
      this.#setPhase(run, 'review');
      run.turn.resolve(ok(summary));
    });
  }

  #receive(run: Run, report: MergeReport): void {
    switch (report.type) {
      case 'deps':
        run.evidence.deps = report.report;
        return;
      case 'licenses':
        run.evidence.licenses = report.data;
        return;
      case 'sandbox':
        run.evidence.sandbox = report.evidence;
        return;
      case 'provenance':
        run.evidence.provenance = {
          origins: report.origins,
          credits: report.credits,
          sbom: report.sbom,
        };
        return;
      case 'stage':
        this.#move(run, report.stage, report.status);
        return;
      case 'activity':
        this.#log(run, { type: 'note', id: randomUUID(), text: report.message });
        return;
      case 'agent': {
        const { event } = report;
        if (event.type === 'plan' && event.text.trim() !== '') {
          this.#log(run, { type: 'reasoning', id: randomUUID(), text: event.text });
        } else if (event.type === 'tool_call') {
          this.#log(run, {
            type: 'tool',
            id: randomUUID(),
            toolName: event.tool,
            args: shorten(event.args),
            status: 'running',
          });
        } else if (event.type === 'tool_result') {
          const at = run.activity.findIndex(
            entry =>
              entry.type === 'tool' && entry.toolName === event.tool && entry.status === 'running'
          );
          const open = run.activity[at];
          if (open?.type !== 'tool') return;
          const settled: ActivityEvent = {
            ...open,
            status: event.ok ? 'done' : 'failed',
            ...(event.ok ? {} : { summary: event.summary.slice(0, MAX_ARGUMENT) }),
          };
          run.activity[at] = settled;
          this.#publish(settled);
        }
      }
    }
  }

  #move(run: Run, stage: string, status: string): void {
    run.stages[stage] = status;
    this.#publish({ type: 'progress', step: stage, status });
  }

  #log(run: Run, entry: ActivityEvent): void {
    run.activity.push(entry);
    if (run.activity.length > MAX_ACTIVITY) run.activity.shift();
    this.#publish(entry);
  }

  #setPhase(run: Run, phase: MergePhase): void {
    run.phase = phase;
    this.#publish({ type: 'phase', phase });
  }

  #publish(payload: unknown): void {
    this.#options.hub.publish('merge', payload);
  }

  async #save(run: Run): Promise<void> {
    if (run.jobId === undefined) return;
    const proposal = run.proposal && publicProposal(run.proposal);
    const saved: SavedRun = {
      state: { ...this.state() },
      evidence: run.evidence,
      ...(proposal ? { proposal } : {}),
    };
    const path = this.#file(run.jobId);
    try {
      await mkdir(join(this.#options.cwd, '.stitch', 'runs'), { recursive: true });
      await writeFile(`${path}.tmp`, JSON.stringify(saved));
      await rename(`${path}.tmp`, path);
    } catch (cause) {
      this.#options.driver.write(
        `Could not save the record of merge job ${run.jobId}: ${cause instanceof Error ? cause.message : String(cause)}`
      );
    }
  }
}

const EMPTY: MergeSummary = { files: 0, deps: [], licenses: [] };

function id(run: Run): { jobId?: string } {
  return run.jobId === undefined ? {} : { jobId: run.jobId };
}

function publicProposal({ directory: _directory, ...proposal }: MergeProposal): ProposedDiff {
  return proposal;
}

async function summarize(run: Run, proposal: MergeProposal): Promise<MergeSummary> {
  const path = join(proposal.directory, 'package.json');
  const text = await readFile(path, 'utf8').catch(() => '');
  const parsed = parsePackageJson(text, path);
  const manifest =
    parsed.isOk() && parsed.value.ecosystem === 'npm' ? parsed.value.manifest : undefined;
  const groups = [
    manifest?.dependencies,
    manifest?.devDependencies,
    manifest?.peerDependencies,
    manifest?.optionalDependencies,
  ];
  return {
    files:
      proposal.carried.length +
      proposal.files.filter(file => file.origin === 'agent' && file.kind !== 'delete').length,
    deps: [...new Set(groups.flatMap(group => Object.keys(group ?? {})))].sort(),
    licenses: [...new Set(run.evidence.licenses?.rows.map(row => row.declared) ?? [])],
    ...id(run),
    ...(proposal.problem !== undefined ? { problem: proposal.problem } : {}),
  };
}
