import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  JobQueue,
  STITCH_DB_FILENAME,
  checkpoint,
  openSqlite,
  sweepStale,
  type StitchError,
} from '@repo-stitcher/core';
import { err } from 'neverthrow';
import { createMergeDriver, type DriverOptions } from './merge-driver.js';
import type { MergeDeps, MergePipelineOptions } from './merge.js';

const LEASE_MS = 60_000;

export interface QueuedDriverOptions extends DriverOptions {
  /** Receives the job id as soon as the run is recorded. */
  onJob?: (id: string) => void;
}

export function createQueuedMergeDriver(driver: QueuedDriverOptions): MergeDeps['runPipeline'] {
  return async options => {
    if (options.dryRun) return createMergeDriver(driver)(options);

    const path = resolve(driver.globals.cwd ?? '.', STITCH_DB_FILENAME);
    const opened = await openSqlite(path);
    if (opened.isErr()) return err(opened.error);
    const db = opened.value;
    try {
      db.exec('PRAGMA busy_timeout = 3000;');
      return await runTrackedMerge(new JobQueue({ db, leaseTtlMs: LEASE_MS }), options, driver);
    } catch (cause) {
      return err({
        code: 'INTERNAL',
        message: `Merge job database: ${cause instanceof Error ? cause.message : String(cause)}`,
      });
    } finally {
      db.close();
    }
  };
}

async function runTrackedMerge(
  queue: JobQueue,
  options: MergePipelineOptions,
  driver: QueuedDriverOptions
) {
  const owner = randomUUID();
  const swept = await sweepStale(queue, { owner });
  if (swept.isErr()) return err(swept.error);
  const created = await queue.enqueue({ kind: 'merge', ctx: { ...options } });
  if (created.isErr()) return err(created.error);
  const id = created.value.id;
  const claimed = await queue.claim(id, owner);
  if (claimed.isErr()) return err(claimed.error);
  const token = claimed.value?.leaseToken;
  if (!token) return err({ code: 'ABORTED', message: `Could not claim merge job ${id}.` } as const);

  driver.write(`Merge job: ${id}`);
  driver.onJob?.(id);
  const controller = new AbortController();
  let heartbeat: Promise<void> | undefined;
  let leaseFailure: StitchError | undefined;
  const timer = setInterval(() => {
    heartbeat ??= queue
      .renewLease(id, token)
      .then(result => {
        if (result.isErr()) {
          leaseFailure = result.error;
          controller.abort();
        }
      })
      .finally(() => {
        heartbeat = undefined;
      });
  }, LEASE_MS / 4);
  timer.unref();

  try {
    const result = await createMergeDriver({
      ...driver,
      lease: {
        signal: controller.signal,
        checkpoint: records => checkpoint(queue, id, { records }, token),
        confirm: async () => (await queue.renewLease(id, token)).map(() => undefined),
      },
    })(options);
    clearInterval(timer);
    await heartbeat;

    if (leaseFailure !== undefined) return err(leaseFailure);
    if (result.isErr()) {
      const stopped = result.error.code === 'USER_CANCELLED' || driver.signal?.aborted === true;
      const failed = stopped
        ? await queue.cancel(id)
        : await queue.fail(id, { code: result.error.code }, token);
      if (failed.isErr()) driver.write(`Could not record the result for merge job ${id}.`);
      return result;
    }
    const outcome = result.value.outcome;
    const saved =
      outcome === 'completed'
        ? await queue.finish(id, { commitTarget: options.outDir }, token)
        : outcome === 'paused'
          ? await queue.pause(id, { stage: result.value.stoppedAt }, token)
          : await queue.fail(id, { stage: result.value.stoppedAt }, token);
    return saved.isErr() ? err(saved.error) : result;
  } finally {
    clearInterval(timer);
    await heartbeat;
  }
}
