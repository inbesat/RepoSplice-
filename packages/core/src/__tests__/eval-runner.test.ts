// P-323 — the bun-side mirror of the eval harness contract.
//
// The CI is bun-only, so this file enforces what the python tests assert:
// the per-pair result shape, the parallel bound, the emitted result schema
// and the failure capture (one broken pair must not hide the others).

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { err, ok } from 'neverthrow';
import { EvalRunner, type EvalPorts } from '../eval/runner.js';
import { evalResultJsonSchema, evalResultSchema } from '../eval/types.js';
import type { StitchError } from '../result/index.js';
import type { EvalPair } from '../eval/schema.js';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..', '..');

const PAIR: EvalPair = {
  pair_id: 'mirror-1',
  repo_a_url: 'https://github.com/example/alpha',
  repo_b_url: 'https://github.com/example/beta',
  repo_a_sha: '1111111111111111111111111111111111111111',
  repo_b_sha: '2222222222222222222222222222222222222222',
  extract_paths_a: ['./src'],
  extract_paths_b: ['./src'],
  ecosystem: 'js',
  license_a: 'MIT',
  license_b: 'MIT',
  expected_outcome: 'clean',
};

const PAIR_B = { ...PAIR, pair_id: 'mirror-2', repo_a_url: 'https://github.com/example/gamma' };

function ports(failingUrl?: string): EvalPorts {
  return {
    clone: async (url, targetDir) => {
      if (failingUrl !== undefined && url === failingUrl) {
        return err({ code: 'GIT_ERROR', message: `clone failed for ${url}` });
      }
      return ok(targetDir);
    },
    extract: async repoPath => ok(repoPath),
    agent: async () => ok({ tokens: 7, cost: 0.02 }),
    sandbox: async () => ok({ buildPass: true }),
    now: () => Date.now(),
    mkdirp: async () => undefined,
    writeJson: async () => undefined,
  };
}

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'eval-mirror-'));
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(workDir, { recursive: true, force: true });
});

async function writeCorpus(pairs: unknown[]): Promise<string> {
  const file = join(workDir, 'corpus.json');
  await writeFile(file, JSON.stringify(pairs), 'utf8');
  return file;
}

describe('eval runner (P-323)', () => {
  it('passes both corpus pins to clone before extraction', async () => {
    const clone = vi.fn(ports().clone);
    const result = await new EvalRunner({ ...ports(), clone }).runPair(PAIR, {
      outputDir: workDir,
    });
    expect(result.status).toBe('succeeded');
    expect(clone.mock.calls[0]?.[2]).toEqual(expect.objectContaining({ sha: PAIR.repo_a_sha }));
    expect(clone.mock.calls[1]?.[2]).toEqual(expect.objectContaining({ sha: PAIR.repo_b_sha }));
  });

  it('holds the slot until an uncooperative timed-out port settles', async () => {
    const corpus = await writeCorpus([PAIR, PAIR_B]);
    vi.useFakeTimers();
    let live = 0;
    let maximum = 0;
    let settled = false;
    const sandbox = vi.fn(ports().sandbox);
    const run = new EvalRunner({
      ...ports(),
      sandbox,
      agent: async () => {
        live += 1;
        maximum = Math.max(maximum, live);
        await new Promise(resolve => setTimeout(resolve, 100));
        live -= 1;
        return ok({ tokens: 0, cost: 0 });
      },
    }).run(corpus, { outputDir: workDir, parallel: 1, timeoutMs: 10 });
    void run.then(() => {
      settled = true;
    });
    // Allow the real corpus read to finish before advancing fake timers.
    await vi.waitFor(() => expect(live).toBe(1));
    await vi.advanceTimersByTimeAsync(20);
    expect(settled).toBe(false);
    expect(maximum).toBe(1);
    await vi.advanceTimersByTimeAsync(300);
    const result = await run;
    expect(live).toBe(0);
    expect(maximum).toBe(1);
    expect(sandbox).not.toHaveBeenCalled();
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.results.map(entry => entry.error_code)).toEqual([
        'SANDBOX_TIMEOUT',
        'SANDBOX_TIMEOUT',
      ]);
      expect(result.value.results[0]?.duration).toBeGreaterThanOrEqual(100);
    }
  });

  it.each(['clone', 'extract', 'agent', 'sandbox'] as const)(
    'propagates cancellation during %s and never reports success',
    async stage => {
      const controller = new AbortController();
      let received: AbortSignal | undefined;
      const fake: { -readonly [K in keyof EvalPorts]: EvalPorts[K] } = ports();
      const cancel = (signal?: AbortSignal): void => {
        received = signal;
        controller.abort();
      };
      if (stage === 'clone')
        fake.clone = async (_url, target, options) => {
          cancel(options?.signal);
          return ok(target);
        };
      if (stage === 'extract')
        fake.extract = async (repo, _paths, signal) => {
          cancel(signal);
          return ok(repo);
        };
      if (stage === 'agent')
        fake.agent = async context => {
          cancel(context.signal);
          return ok({ tokens: 0, cost: 0 });
        };
      if (stage === 'sandbox')
        fake.sandbox = async context => {
          cancel(context.signal);
          return ok({ buildPass: true });
        };
      const result = await new EvalRunner(fake).runPair(PAIR, {
        outputDir: workDir,
        signal: controller.signal,
      });
      expect(received).toBe(controller.signal);
      expect(result.status).toBe('failed');
      expect(result.error_code).toBe('USER_CANCELLED');
    }
  );

  it('aborts active work and queued pairs on caller cancellation', async () => {
    const corpus = await writeCorpus([PAIR, PAIR_B]);
    const controller = new AbortController();
    const clone = vi.fn(ports().clone);
    const sandbox = vi.fn(ports().sandbox);
    const result = await new EvalRunner({
      ...ports(),
      clone,
      sandbox,
      agent: async context => {
        controller.abort();
        expect(context.signal?.aborted).toBe(true);
        return ok({ tokens: 0, cost: 0 });
      },
    }).run(corpus, { outputDir: workDir, parallel: 1, signal: controller.signal });
    expect(clone).toHaveBeenCalledTimes(2);
    expect(sandbox).not.toHaveBeenCalled();
    expect(result.isOk()).toBe(true);
    if (result.isOk())
      expect(result.value.results.every(r => r.error_code === 'USER_CANCELLED')).toBe(true);
  });

  it('a single pair emits the required fields', async () => {
    const corpus = await writeCorpus([PAIR]);
    const runner = new EvalRunner(ports());
    const result = await runner.run(corpus, { outputDir: join(workDir, 'out') });
    expect(result.isOk()).toBe(true);
    if (result.isErr()) return;
    const [first] = result.value.results;
    expect(first?.pair_id).toBe('mirror-1');
    expect(first?.status).toBe('succeeded');
    expect(first?.build_pass).toBe(true);
    expect(first?.tokens).toBe(7);
    expect(first?.cost).toBe(0.02);
    expect(first?.duration).not.toBeNull();
    expect(first?.error_code).toBeNull();
    expect(result.value.pairs).toBe(1);
    expect(result.value.succeeded).toBe(1);
    expect(result.value.failed).toBe(0);
  });

  it('respects the parallel bound', async () => {
    const corpus = await writeCorpus([PAIR, PAIR_B]);
    const serial = await new EvalRunner(ports()).run(corpus, {
      outputDir: join(workDir, 'out-serial'),
      parallel: 1,
    });
    expect(serial.isOk()).toBe(true);
    if (serial.isOk()) expect(serial.value.max_concurrency).toBe(1);
    const parallel = await new EvalRunner(ports()).run(corpus, {
      outputDir: join(workDir, 'out-parallel'),
      parallel: 2,
    });
    expect(parallel.isOk()).toBe(true);
    if (parallel.isOk()) {
      expect(parallel.value.max_concurrency).toBeLessThanOrEqual(2);
      expect(parallel.value.parallel).toBe(2);
    }
  });

  it('the result json validates against the emitted result schema', async () => {
    const corpus = await writeCorpus([PAIR]);
    const result = await new EvalRunner(ports()).run(corpus, { outputDir: join(workDir, 'out') });
    expect(result.isOk()).toBe(true);
    if (result.isErr()) return;
    const parsed = evalResultSchema.safeParse(result.value.results[0]);
    expect(parsed.success).toBe(true);
    const committed = JSON.parse(
      await readFile(join(REPO_ROOT, 'eval', 'corpus', 'result-schema.json'), 'utf8')
    ) as unknown;
    expect(committed).toEqual(evalResultJsonSchema());
  });

  it('captures a failing step and keeps going', async () => {
    const corpus = await writeCorpus([PAIR, PAIR_B]);
    const result = await new EvalRunner(ports(PAIR.repo_a_url)).run(corpus, {
      outputDir: join(workDir, 'out'),
    });
    expect(result.isOk()).toBe(true);
    if (result.isErr()) return;
    const failed = result.value.results.find(entry => entry.pair_id === 'mirror-1');
    const passed = result.value.results.find(entry => entry.pair_id === 'mirror-2');
    expect(failed?.status).toBe('failed');
    expect(failed?.error_code).toBe('GIT_ERROR');
    expect(failed?.error_message).toContain('clone failed');
    expect(passed?.status).toBe('succeeded');
    expect(result.value.failed).toBe(1);
    expect(result.value.succeeded).toBe(1);
  });

  it('reports an unusable corpus as a config error', async () => {
    const corpus = await writeCorpus([{ ...PAIR, ecosystem: 'cobol' }]);
    const result = await new EvalRunner(ports()).run(corpus, { outputDir: join(workDir, 'out') });
    expect(result.isErr()).toBe(true);
    if (result.isOk()) return;
    const error: StitchError = result.error;
    expect(error.code).toBe('CONFIG_ERROR');
  });
});
