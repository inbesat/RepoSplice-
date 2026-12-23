import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EvalRunner, evalPairSchema } from '@repo-stitcher/core';
import { err } from 'neverthrow';
import { defaultEvalPorts, evalRun } from './eval.js';

const exec = promisify(execFile);
const GLOBALS = { verbose: false, yes: false, offline: false, color: false };
const pair = evalPairSchema.parse({
  pair_id: 'pin-test',
  repo_a_url: 'https://github.com/example/a',
  repo_b_url: 'https://github.com/example/b',
  repo_a_sha: 'a'.repeat(40),
  repo_b_sha: 'b'.repeat(40),
  extract_paths_a: ['src'],
  extract_paths_b: ['src'],
  ecosystem: 'js',
  license_a: 'MIT',
  license_b: 'MIT',
  expected_outcome: 'clean',
});
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'eval-default-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('default eval safety', () => {
  it('reports the deferred integration when using the default runner', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const code = await evalRun({ ...GLOBALS, corpus: join(dir, 'not-a-corpus') });
    expect(code).toBe(2);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('P-192'));
  });

  it('checks out and verifies an older pinned commit rather than HEAD', async () => {
    const source = join(dir, 'source');
    await exec('git', ['init', source]);
    const git = async (...args: string[]): Promise<string> =>
      (await exec('git', ['-C', source, ...args])).stdout.trim();
    await git('config', 'user.name', 'Eval Test');
    await git('config', 'user.email', 'eval@example.invalid');
    await writeFile(join(source, 'version.txt'), 'pinned');
    await git('add', '.');
    await git('commit', '-m', 'pinned');
    const sha = await git('rev-parse', 'HEAD');
    await writeFile(join(source, 'version.txt'), 'head');
    await git('commit', '-am', 'head');
    const target = join(dir, 'clone');
    const result = await defaultEvalPorts().clone(source, target, { sha });
    expect(result.isOk()).toBe(true);
    expect(await readFile(join(target, 'version.txt'), 'utf8')).toBe('pinned');
    expect((await exec('git', ['-C', target, 'rev-parse', 'HEAD'])).stdout.trim()).toBe(sha);
    const missing = await defaultEvalPorts().clone(source, join(dir, 'missing'), {
      sha: 'f'.repeat(40),
    });
    expect(missing.isErr()).toBe(true);
  });

  it('rejects absent/invalid pins before cloning', async () => {
    const missing = await defaultEvalPorts().clone('missing', join(dir, 'clone'));
    const invalid = await defaultEvalPorts().clone('missing', join(dir, 'clone'), {
      sha: '--help',
    });
    expect(missing.isErr()).toBe(true);
    expect(invalid.isErr()).toBe(true);
    if (missing.isErr())
      expect(missing.error).toMatchObject({ code: 'CONFIG_ERROR', field: 'sha' });
    if (invalid.isErr())
      expect(invalid.error).toMatchObject({ code: 'CONFIG_ERROR', field: 'sha' });
  });

  it('fails closed instead of accepting an empty agent or scoring parent B', async () => {
    const context = { pair, workDir: dir, repoA: dir, repoB: dir };
    const defaults = defaultEvalPorts();
    const agent = await defaults.agent(context);
    const sandbox = await defaults.sandbox(context);
    expect(agent.isErr()).toBe(true);
    expect(sandbox.isErr()).toBe(true);
    if (agent.isErr())
      expect(agent.error).toMatchObject({
        code: 'CONFIG_ERROR',
        message: expect.stringContaining('P-192'),
      });
  });

  it('installs SIGINT cancellation only for the command lifecycle', async () => {
    const before = process.listenerCount('SIGINT');
    let signal: AbortSignal | undefined;
    const runner = new EvalRunner(defaultEvalPorts());
    vi.spyOn(runner, 'run').mockImplementation(async (_corpus, options) => {
      signal = options.signal;
      process.emit('SIGINT');
      return err({ code: 'USER_CANCELLED', reason: 'test' });
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await evalRun(GLOBALS, { runner });
    expect(signal?.aborted).toBe(true);
    expect(process.listenerCount('SIGINT')).toBe(before);
  });
});
