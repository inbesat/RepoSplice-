// P-323 — `stitch eval run`: the headless corpus harness.
//
// Git ports reuse the core modules. Child-producing pipeline wiring is
// deferred with P-192, so defaults fail closed rather than score a parent.
// Exit codes: 0 = every pair succeeded, 1 = at least one pair failed,
// 2 = corpus/usage/integration is unusable.

import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { err, ok, type Result } from 'neverthrow';
import {
  cloneRepo,
  createGit,
  DEFAULT_SUBSET_SIZE,
  EvalRunner,
  evalPairSchema,
  extractPathsViaFilterRepo,
  selectSubset,
  type EvalPorts,
  type StitchError,
} from '@repo-stitcher/core';
import type { GlobalOptions } from '../globals.js';

export interface EvalRunOptions extends GlobalOptions {
  /** The corpus directory (or a manifest path). Default: eval/corpus. */
  corpus?: string;
  /** How many pairs run at once (1..16). Default: 1. */
  parallel?: string;
  /** Where the per-pair results and the summary land. Default: eval/out. */
  outputDir?: string;
  /** The per-pair budget in milliseconds. Default: unset (no budget). */
  timeout?: string;
  /** Print the run summary as JSON. */
  json?: boolean;
  /**
   * P-328 — run a SUBSET of the corpus: 'representative' (one pair per
   * ecosystem, the CI default), 'all' (no subset) or a pair count.
   */
  subset?: string;
}

export interface EvalRunDeps {
  /** Injected runner (the tests drive a fake-port runner). */
  readonly runner?: EvalRunner;
}

function messageOf(error: StitchError): string {
  return 'message' in error && typeof error.message === 'string' ? error.message : error.code;
}

/** Abort requests termination; wait for close before releasing any pool slot. */
async function runEvalCommand(
  file: string,
  args: readonly string[],
  cwd: string,
  signal?: AbortSignal
): Promise<string> {
  let child: ReturnType<typeof execFile>;
  const result = new Promise<string>((resolve, reject) => {
    child = execFile(
      file,
      [...args],
      {
        cwd,
        timeout: 300_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        ...(signal !== undefined ? { signal } : {}),
      },
      (error, stdout) => {
        if (error !== null) reject(error);
        else resolve(stdout);
      }
    );
  });
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  try {
    return await result;
  } finally {
    await closed;
  }
}

function integrationUnavailable(): Result<never, StitchError> {
  return err({
    code: 'CONFIG_ERROR',
    field: 'eval.integration',
    message:
      'eval: real child-producing integration is unavailable (P-192 wiring deferred); inject working agent and child-sandbox ports. Parent repositories are not scored.',
  });
}

/** Reuse git modules; fail closed until the deferred child integration exists. */
export function defaultEvalPorts(): EvalPorts {
  return {
    clone: async (url, targetDir, options) => {
      if (options === undefined || !/^[0-9a-f]{40}$/.test(options.sha)) {
        return err({
          code: 'CONFIG_ERROR',
          field: 'sha',
          message: 'eval clone requires a full pinned commit SHA',
        });
      }
      const { sha, signal } = options;
      const cloned = await cloneRepo(
        { url, targetDir, shallow: false },
        {
          createGit: config => {
            const git = createGit(config);
            return {
              clone: (source, target, args = []) =>
                runEvalCommand('git', ['clone', ...args, '--', source, target], targetDir, signal),
              status: () => git.status(),
            };
          },
        }
      );
      if (cloned.isErr()) return cloned;
      try {
        await runEvalCommand('git', ['checkout', '--detach', sha], targetDir, signal);
        const head = await runEvalCommand('git', ['rev-parse', 'HEAD'], targetDir, signal);
        if (head.trim() !== sha)
          return err({
            code: 'GIT_ERROR',
            message: `eval clone did not checkout pinned commit ${sha}`,
          });
        return ok(targetDir);
      } catch {
        return err({
          code: 'GIT_ERROR',
          message: `eval clone could not checkout/verify pinned commit ${sha}`,
        });
      }
    },
    extract: async (repoPath, paths, signal) =>
      extractPathsViaFilterRepo(
        {
          repoPath,
          paths: [...paths],
          targetSubdir: paths[0]?.replace(/^\.\//, '') ?? 'root',
        },
        {
          filterRepo: async (args, cwd) => ({
            stdout: await runEvalCommand('git-filter-repo', args, cwd, signal),
            stderr: '',
          }),
          git: (args, cwd) => runEvalCommand('git', args, cwd, signal),
        }
      ),
    agent: async () => integrationUnavailable(),
    sandbox: async () => integrationUnavailable(),
    now: () => Date.now(),
    mkdirp: async dir => {
      await mkdir(dir, { recursive: true });
    },
    writeJson: async (path, value) => {
      await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    },
  };
}

/** Run the corpus; returns the process exit code. */
export async function evalRun(options: EvalRunOptions, deps: EvalRunDeps = {}): Promise<number> {
  const corpus = options.corpus ?? 'eval/corpus';
  const outputDir = options.outputDir ?? 'eval/out';
  const parallel = Number.parseInt(options.parallel ?? '1', 10);
  const timeoutRaw =
    options.timeout === undefined ? undefined : Number.parseInt(options.timeout, 10);

  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 16) {
    process.stderr.write('eval: --parallel must be an integer between 1 and 16\n');
    return 2;
  }
  if (timeoutRaw !== undefined && (!Number.isInteger(timeoutRaw) || timeoutRaw <= 0)) {
    process.stderr.write('eval: --timeout must be a positive number of milliseconds\n');
    return 2;
  }

  if (deps.runner === undefined) {
    const unavailable = integrationUnavailable();
    if (unavailable.isErr()) process.stderr.write(`${messageOf(unavailable.error)}\n`);
  }
  const runner = deps.runner ?? new EvalRunner(defaultEvalPorts());
  // P-328: a subset run writes the selected pairs to <outputDir>/subset and
  // runs the runner on THAT file — the runner itself stays untouched.
  let corpusPath = corpus;
  if (options.subset !== undefined && options.subset !== 'all') {
    const size =
      options.subset === 'representative'
        ? DEFAULT_SUBSET_SIZE
        : Number.parseInt(options.subset, 10);
    if (!Number.isInteger(size) || size <= 0) {
      process.stderr.write('eval: --subset must be "representative", "all" or a positive number\n');
      return 2;
    }
    const manifestPath = corpus.endsWith('.json') ? corpus : join(corpus, 'pairs.json');
    try {
      const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown;
      const entries = Array.isArray(parsed) ? parsed : [];
      const pairs = entries.flatMap(entry => {
        const result = evalPairSchema.safeParse(entry);
        return result.success ? [result.data] : [];
      });
      const subset = selectSubset(pairs, size);
      const subsetDir = join(outputDir, 'subset');
      await mkdir(subsetDir, { recursive: true });
      corpusPath = join(subsetDir, 'pairs.json');
      await writeFile(corpusPath, `${JSON.stringify(subset, null, 2)}\n`, 'utf8');
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      process.stderr.write(`eval: cannot build the subset - ${reason}\n`);
      return 2;
    }
  }
  const controller = new AbortController();
  const onInterrupt = (): void => controller.abort();
  process.on('SIGINT', onInterrupt);
  let result: Awaited<ReturnType<EvalRunner['run']>>;
  try {
    result = await runner.run(corpusPath, {
      outputDir,
      parallel,
      signal: controller.signal,
      ...(timeoutRaw !== undefined ? { timeoutMs: timeoutRaw } : {}),
    });
  } finally {
    process.off('SIGINT', onInterrupt);
  }
  if (result.isErr()) {
    process.stderr.write(`eval: ${messageOf(result.error)}\n`);
    return 2;
  }
  const summary = result.value;
  if (options.json === true) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(
      `eval: ${summary.succeeded}/${summary.pairs} pairs succeeded ` +
        `(max concurrency ${summary.max_concurrency}/${summary.parallel})\n`
    );
  }
  return summary.failed === 0 ? 0 : 1;
}
