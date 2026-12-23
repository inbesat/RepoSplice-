import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { err, ok } from 'neverthrow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openStore, resetConfigCache } from '../config.js';
import { createMergeJobRunner, type MergeJobSnapshot } from './merge-jobs.js';
import type { QueuedDriverOptions } from './merge-job.js';
import type { MergePipelineOptions } from './merge.js';

let root: string;

function repository(name: string): string {
  const directory = join(root, name);
  for (const path of ['package.json', 'src/a.js', 'src/deep/b.js', 'docs/c.md']) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), '{}');
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', directory, ...args]);
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=Author', '-c', 'user.email=a@example.test', 'commit', '-qm', 'seed');
  return directory;
}

function runner(run: (driver: QueuedDriverOptions, options: MergePipelineOptions) => unknown) {
  return createMergeJobRunner({
    cwd: root,
    store: openStore(join(root, 'state'))._unsafeUnwrap(),
    createDriver: ((driver: QueuedDriverOptions) => (options: MergePipelineOptions) =>
      run(driver, options)) as never,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stitch-jobs-'));
  resetConfigCache();
});
afterEach(() => {
  resetConfigCache();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const request = (extra = {}) => ({
  repoA: repository('a'),
  repoB: repository('b'),
  pathsA: ['src/'],
  pathsB: [],
  options: {},
  ...extra,
});

describe('background merge jobs', { timeout: 30_000 }, () => {
  it('returns the id at once, then reports progress and the result', async () => {
    let release: () => void = () => undefined;
    let received: MergePipelineOptions | undefined;
    const jobs = runner(async (driver, options) => {
      received = options;
      driver.onJob?.('job-1');
      await new Promise<void>(done => (release = done));
      driver.onProgress?.({ stage: 'sources', to: 'passed' } as never);
      return ok({ outcome: 'completed', records: [] });
    });
    const started = await jobs.createJob(request());
    expect(started._unsafeUnwrap()).toEqual({ jobId: 'job-1' });
    expect(received?.sources[0]?.paths).toEqual(['src/a.js', 'src/deep/b.js']);
    expect(received?.sources[1]?.paths).toHaveLength(4);
    expect(received?.sources[0]?.expectedCommit).toMatch(/^[a-f0-9]{40}$/);

    const seen: MergeJobSnapshot[] = [];
    await jobs.subscribe('job-1', snapshot => seen.push(snapshot));
    release();
    await vi.waitFor(() => expect(seen.at(-1)?.status).toBe('succeeded'));
    expect(seen[0]?.progress).toMatchObject({ stage: 'sources', completed: 2 });
    expect((await jobs.getJob('job-1'))._unsafeUnwrap()?.result).toEqual({
      output_dir: join(root, 'stitch-out'),
    });
  });

  it('cancels a running job', async () => {
    const jobs = runner(async driver => {
      driver.onJob?.('job-1');
      await new Promise<void>(done => driver.signal?.addEventListener('abort', () => done()));
      return err({ code: 'ABORTED', message: 'stopped' });
    });
    await jobs.createJob(request());
    expect((await jobs.cancelJob('job-1'))._unsafeUnwrap()?.status).toBe('cancelled');
  });

  it('refuses what it cannot do before starting', async () => {
    const drive = vi.fn();
    const jobs = runner(drive);
    const sources = request();
    const attempt = async (extra: object) =>
      (await jobs.createJob({ ...sources, ...extra }))._unsafeUnwrapErr();
    expect(await attempt({ pathsA: ['nope'] })).toMatchObject({ field: 'paths' });
    expect(await attempt({ options: { prompt: 'x' } })).toMatchObject({ field: 'options.prompt' });
    expect(await attempt({ options: { force: true } })).toMatchObject({ field: 'options.force' });
    expect(await attempt({ options: { output_dir: 'a' } })).toMatchObject({
      field: 'options.output_dir',
    });
    expect(drive).not.toHaveBeenCalled();
    expect((await jobs.getJob('missing'))._unsafeUnwrap()).toBeUndefined();
  });
});
