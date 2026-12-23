// P-255 — the CLI end-to-end harness.
//
// These tests drive the REAL binary (the bun build of `src/index.ts`, P-062,
// wired by P-255) rather than the CLI's internals: every assertion in
// `cli.spec.ts` reads an exit code, an emitted file or stdout, exactly as a user
// or a CI script would. Two properties make that hermetic and deterministic:
//
//   1. A FAKE HOME. `defaultStoreDir()` is `join(os.homedir(), '.stitch')`
//      (config.ts), so every run gets `USERPROFILE`/`HOME` pointed at a temp
//      directory and the developer's own store is never written.
//   2. NO NETWORK. Every run passes the global `--offline` flag, which skips
//      provider validation, so no test ever needs an API key.
//
// The fixtures are the P-254 integration corpus: two committed git repos whose
// dependency ranges genuinely conflict (`lodash` `^4.17.21` vs `^3.10.1`).

import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** `packages/cli`. */
export const CLI_PACKAGE_DIR = resolve(HERE, '..');
/** The repository root. */
export const REPOSITORY_ROOT = resolve(CLI_PACKAGE_DIR, '..', '..');
/** The built entry point the suite drives — the same file `bin.stitch` names. */
export const CLI_ENTRY = join(CLI_PACKAGE_DIR, 'dist', 'index.js');
/** The stub project configs (`stitch.toml`, and a deliberately invalid one). */
export const E2E_CONFIG_DIR = join(HERE, 'config');
/** The A/B fixture repos of the P-254 integration corpus. */
export const FIXTURE_REPOS_DIR = join(
  REPOSITORY_ROOT,
  'packages',
  'core',
  'test-fixtures',
  'integration',
  'repos'
);

/**
 * The runtime the CLI is executed with.
 *
 * `bun` ships as the TECH_STACK runtime and is what the built artifact expects
 * (its shebang is `#!/usr/bin/env bun`); the override exists for a machine where
 * bun is not on the PATH under that name.
 */
const BUN = process.env['BUN_BIN'] ?? 'bun';

/** What one CLI invocation produced. */
export interface CliRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** stdout then stderr, for a single "did it say this" assertion. */
  readonly output: string;
}

/** Per-run overrides. */
export interface CliRunOptions {
  /** Working directory (default: the temp project directory). */
  readonly cwd?: string;
  /** Extra environment variables, merged over the harness defaults. */
  readonly env?: Readonly<Record<string, string>>;
  /** Pass `--offline` (default true — a test that wants the network says so). */
  readonly offline?: boolean;
}

/** A temp project plus the way to run the CLI against it. */
export interface E2eProject {
  /** The temp root holding the project, the fake home and the fixture clones. */
  readonly root: string;
  /** The fake home the store resolves against. */
  readonly home: string;
  /** The temp project the CLI runs in. */
  readonly dir: string;
  /** The committed A/B fixture repos: `[absoluteA, absoluteB]`. */
  readonly repos: readonly [string, string];
  run(args: readonly string[], options?: CliRunOptions): Promise<CliRun>;
  dispose(): Promise<void>;
}

interface SpawnResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Run `command` and resolve with its code and output — a non-zero code is data, not a throw. */
function spawn(
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv }
): Promise<SpawnResult> {
  return new Promise<SpawnResult>(resolvePromise => {
    execFile(
      command,
      [...args],
      {
        cwd: options.cwd,
        env: options.env,
        maxBuffer: 32 * 1024 * 1024,
        timeout: 150_000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const raw = (error as { code?: unknown } | null)?.code;
        const code = error === null ? 0 : typeof raw === 'number' ? raw : 1;
        resolvePromise({ code, stdout, stderr });
      }
    );
  });
}

/** `git -C <dir> <args>` — a real repo, so the CLI sees real history. */
async function git(dir: string, args: readonly string[]): Promise<void> {
  const result = await spawn('git', ['-C', dir, ...args], {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${result.code}): ${result.stderr}`);
  }
}

let built: Promise<void> | undefined;

/**
 * Build the CLI (`bun run build` → `packages/cli/dist/index.js`).
 *
 * Memoised so the whole suite pays it once. The suite tests what the build
 * produces, so a stale `dist/` can never mask a source change.
 */
export function buildCli(): Promise<void> {
  built ??= spawn(BUN, ['run', 'build'], { cwd: CLI_PACKAGE_DIR, env: process.env }).then(
    result => {
      if (result.code !== 0) {
        throw new Error(
          `buildCli: \`bun run build\` failed (${result.code})\n${result.stdout}${result.stderr}`
        );
      }
    }
  );
  return built;
}

/**
 * Create a temp project with a fake home and both fixture repos committed.
 *
 * The caller must `dispose()` it (a `finally`, or `withProject`).
 */
export async function withProject(): Promise<E2eProject> {
  await buildCli();
  const root = await mkdtemp(join(tmpdir(), 'stitch-e2e-'));
  const home = join(root, 'home');
  const dir = join(root, 'project');
  await mkdir(home, { recursive: true });
  await mkdir(dir, { recursive: true });

  const repos: string[] = [];
  for (const name of ['a', 'b']) {
    const target = join(root, `repo-${name}`);
    await cp(join(FIXTURE_REPOS_DIR, name), target, { recursive: true });
    await git(target, ['init', '-q', '-b', 'main']);
    await git(target, ['add', '-A']);
    await git(target, [
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'user.name=fixture',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      'commit',
      '-q',
      '-m',
      'fixture',
    ]);
    repos.push(target);
  }

  const run = async (args: readonly string[], runOptions: CliRunOptions = {}): Promise<CliRun> => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      USERPROFILE: home,
      HOME: home,
      NO_COLOR: '1',
      ...runOptions.env,
    };
    const argv = [...args, ...(runOptions.offline === false ? [] : ['--offline'])];
    const result = await spawn(BUN, [CLI_ENTRY, ...argv], {
      cwd: runOptions.cwd ?? dir,
      env,
    });
    return {
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      output: `${result.stdout}${result.stderr}`,
    };
  };

  return {
    root,
    home,
    dir,
    repos: [repos[0] ?? '', repos[1] ?? ''],
    run,
    dispose: async (): Promise<void> => {
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    },
  };
}
