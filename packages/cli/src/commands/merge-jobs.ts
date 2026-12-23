import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  JobQueue,
  openSqlite,
  PIPELINE_STAGES,
  STITCH_DB_FILENAME,
  type StitchError,
} from '@repo-stitcher/core';
import { err, ok, type Result } from 'neverthrow';
import { loadConfig, openStore, type StitchStore } from '../config.js';
import { createSourceCatalog } from '../server/source-catalog.js';
import { looksRemote, type SourceSelection } from './add.js';
import { createQueuedMergeDriver } from './merge-job.js';

export type MergeJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface MergeJobSnapshot {
  readonly jobId: string;
  readonly status: MergeJobStatus;
  readonly progress: {
    readonly completed: number;
    readonly total: number;
    readonly stage?: string;
    readonly message?: string;
  };
  readonly result?: Readonly<Record<string, unknown>>;
}

export interface MergeJobRequest {
  readonly repoA: string;
  readonly repoB: string;
  /** Files or folders. Empty takes the whole repository. */
  readonly pathsA: readonly string[];
  readonly pathsB: readonly string[];
  readonly options: Readonly<Record<string, unknown>>;
}

type Listener = (snapshot: MergeJobSnapshot) => void;

export interface MergeJobRunner {
  createJob: (request: MergeJobRequest) => Promise<Result<{ jobId: string }, StitchError>>;
  getJob: (jobId: string) => Promise<Result<MergeJobSnapshot | undefined, StitchError>>;
  cancelJob: (jobId: string) => Promise<Result<MergeJobSnapshot | undefined, StitchError>>;
  subscribe: (jobId: string, listener: Listener) => Promise<Result<() => void, StitchError>>;
}

export interface MergeJobRunnerOptions {
  cwd?: string;
  store?: StitchStore;
  /** Replaces the pipeline in tests. */
  createDriver?: typeof createQueuedMergeDriver;
}

interface LiveJob {
  snapshot: MergeJobSnapshot;
  controller: AbortController;
  listeners: Set<Listener>;
  ended: Promise<void>;
}

const TOTAL = PIPELINE_STAGES.length;
const OPTIONS = new Set(['output_dir', 'offline']);

function refusal(field: string, message: string): StitchError {
  return { code: 'CONFIG_ERROR', field, message };
}

function describe(error: StitchError): string {
  if ('message' in error) return error.message;
  return 'details' in error ? error.details : error.code;
}

interface RunOptions {
  outputDir: string;
  offline: boolean;
}

function readOptions(
  raw: Readonly<Record<string, unknown>>,
  cwd: string
): Result<RunOptions, StitchError> {
  const unknown = Object.keys(raw).find(name => !OPTIONS.has(name));
  if (unknown === 'prompt') {
    return err(
      refusal(
        'options.prompt',
        'A feature request needs a person to review the changes. Use the dashboard or `stitch merge --prompt`.'
      )
    );
  }
  if (unknown !== undefined)
    return err(refusal(`options.${unknown}`, `Unknown merge option: ${unknown}.`));
  const outputDir = raw['output_dir'] ?? 'stitch-out';
  if (typeof outputDir !== 'string' || outputDir.trim() === '')
    return err(refusal('options.output_dir', 'output_dir must be a folder path.'));
  const offline = raw['offline'] ?? false;
  if (typeof offline !== 'boolean')
    return err(refusal('options.offline', 'offline must be true or false.'));
  const path = resolve(cwd, outputDir);
  if (existsSync(path))
    return err(refusal('options.output_dir', `${path} already exists. Choose a new folder.`));
  return ok({ outputDir: path, offline });
}

/** `https://github.com/owner/repo(.git)` and `owner/repo` name the same thing. */
function githubName(source: string, cwd: string): string | undefined {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(source);
  if (match) return match[1];
  return looksRemote(source) && !existsSync(resolve(cwd, source)) ? source : undefined;
}

/** Runs merges in the background, for callers that poll instead of waiting. */
export function createMergeJobRunner(options: MergeJobRunnerOptions = {}): MergeJobRunner {
  const cwd = resolve(options.cwd ?? '.');
  const jobs = new Map<string, LiveJob>();

  function update(job: LiveJob, change: Partial<MergeJobSnapshot>): void {
    job.snapshot = { ...job.snapshot, ...change };
    for (const listener of job.listeners) listener(job.snapshot);
  }

  async function createJob(
    request: MergeJobRequest
  ): Promise<Result<{ jobId: string }, StitchError>> {
    const parsed = readOptions(request.options, cwd);
    if (parsed.isErr()) return err(parsed.error);
    const { outputDir, offline } = parsed.value;
    const config = loadConfig({ cwd });
    if (config.isErr()) return err(config.error);
    const store = options.store ? ok(options.store) : openStore();
    if (store.isErr()) return err(store.error);
    const token = config.value.github.token;
    const catalog = createSourceCatalog({
      cwd,
      store: store.value,
      offline,
      ...(token ? { token } : {}),
    });

    async function select(
      source: string,
      wanted: readonly string[]
    ): Promise<Result<SourceSelection, StitchError>> {
      const repo = githubName(source, cwd);
      const added = await catalog.add(
        repo === undefined ? { kind: 'local', path: source } : { kind: 'github', repo, ref: 'HEAD' }
      );
      if (added.isErr()) return err(added.error);
      const pinned = catalog.find(added.value.id);
      if (pinned.isErr()) return err(pinned.error);
      const tree = await catalog.tree(added.value.id, {});
      if (tree.isErr()) return err(tree.error);
      const files = tree.value.entries.filter(entry => entry.type === 'file');
      const roots = wanted.map(path => path.replace(/^\.\//, '').replace(/\/+$/, ''));
      const covers = (root: string, path: string): boolean =>
        root === '' || root === '.' || path === root || path.startsWith(`${root}/`);
      const missing = roots.find(root => !files.some(file => covers(root, file.path)));
      if (missing !== undefined)
        return err(refusal('paths', `${missing} does not exist in ${source}.`));
      return ok({
        kind: pinned.value.kind,
        source: pinned.value.kind === 'local' ? pinned.value.path : pinned.value.repo,
        expectedCommit: pinned.value.commit,
        paths: files
          .map(file => file.path)
          .filter(path => roots.length === 0 || roots.some(root => covers(root, path))),
      });
    }

    const a = await select(request.repoA, request.pathsA);
    if (a.isErr()) return err(a.error);
    const b = await select(request.repoB, request.pathsB);
    if (b.isErr()) return err(b.error);

    return new Promise(started => {
      const controller = new AbortController();
      let job: LiveJob | undefined;
      let settle: () => void = () => undefined;
      const ended = new Promise<void>(done => {
        settle = done;
      });
      const drive = (options.createDriver ?? createQueuedMergeDriver)({
        globals: { cwd, offline, verbose: false, yes: true, color: false },
        store: store.value,
        write: () => undefined,
        signal: controller.signal,
        onJob: jobId => {
          job = {
            snapshot: { jobId, status: 'running', progress: { completed: 0, total: TOTAL } },
            controller,
            listeners: new Set(),
            ended,
          };
          jobs.set(jobId, job);
          started(ok({ jobId }));
        },
        onProgress: event => {
          if (!job) return;
          const done = event.to === 'passed' || event.to === 'skipped' ? 1 : 0;
          const completed = PIPELINE_STAGES.indexOf(event.stage) + done;
          update(job, { progress: { completed, total: TOTAL, stage: event.stage } });
        },
      });

      const finish = (status: MergeJobStatus, change: Partial<MergeJobSnapshot> = {}): void => {
        if (job) update(job, { status, ...change });
        settle();
      };
      const fail = (error: StitchError): void => {
        // Refused before a job was recorded, so the caller hears it directly.
        if (!job) started(err(error));
        finish(controller.signal.aborted ? 'cancelled' : 'failed', {
          result: { code: error.code, message: describe(error) },
        });
      };
      drive({
        sources: [a.value, b.value],
        outDir: outputDir,
        dryRun: false,
        offline,
        yes: true,
      }).then(
        result => {
          if (result.isErr()) fail(result.error);
          else if (result.value.outcome === 'completed')
            finish('succeeded', {
              progress: { completed: TOTAL, total: TOTAL },
              result: { output_dir: outputDir },
            });
          else fail({ code: 'INTERNAL', message: 'The merge stopped before it finished.' });
        },
        (cause: unknown) =>
          fail({
            code: 'INTERNAL',
            message: cause instanceof Error ? cause.message : String(cause),
          })
      );
    });
  }

  /** A run this process did not start, such as one from the dashboard. */
  async function recorded(
    jobId: string
  ): Promise<Result<MergeJobSnapshot | undefined, StitchError>> {
    const path = resolve(cwd, STITCH_DB_FILENAME);
    if (!existsSync(path)) return ok(undefined);
    const opened = await openSqlite(path);
    if (opened.isErr()) return err(opened.error);
    try {
      return (await new JobQueue({ db: opened.value }).get(jobId)).map(job => {
        if (!job) return undefined;
        const status: MergeJobStatus =
          job.status === 'queued' || job.status === 'succeeded' || job.status === 'failed'
            ? job.status
            : job.status === 'running' || job.status === 'cancelling'
              ? 'running'
              : 'cancelled';
        const output = job.result?.['commitTarget'];
        return {
          jobId,
          status,
          progress: { completed: status === 'succeeded' ? TOTAL : 0, total: TOTAL },
          ...(typeof output === 'string' ? { result: { output_dir: output } } : {}),
        };
      });
    } finally {
      opened.value.close();
    }
  }

  return {
    createJob,
    async getJob(jobId) {
      const job = jobs.get(jobId);
      return job ? ok(job.snapshot) : recorded(jobId);
    },
    async cancelJob(jobId) {
      const job = jobs.get(jobId);
      if (!job) {
        const found = await recorded(jobId);
        if (found.isOk() && found.value?.status === 'running')
          return err(refusal('job_id', 'Another program is running this job. Cancel it there.'));
        return found;
      }
      job.controller.abort();
      await job.ended;
      return ok(job.snapshot);
    },
    async subscribe(jobId, listener) {
      const job = jobs.get(jobId);
      if (!job) return err(refusal('job_id', `No live job ${jobId}.`));
      job.listeners.add(listener);
      return ok(() => void job.listeners.delete(listener));
    },
  };
}
