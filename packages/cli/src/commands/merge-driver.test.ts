import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ChatProvider, ChatResponse } from '@repo-stitcher/core';
import { err, ok } from 'neverthrow';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openStore, resetConfigCache } from '../config.js';
import { saveDepResolutions } from './deps.js';
import { createMergeDriver, type DriverOptions } from './merge-driver.js';
import type { MergeProposal, MergeReport } from './merge-proposal.js';
import type { MergePipelineOptions } from './merge.js';

type Turn = { text?: string; call?: { name: string; arguments: Record<string, unknown> } };

/** A provider that replays scripted turns and records the prompts it was sent. */
function scripted(turns: Turn[]): ChatProvider & { prompts: string[] } {
  const prompts: string[] = [];
  let index = 0;
  return {
    name: 'scripted',
    id: 'mock/scripted',
    provider: 'mock',
    model: 'scripted',
    prompts,
    async *chat(messages): AsyncIterable<ChatResponse> {
      const last = messages.at(-1);
      if (last?.role === 'user') prompts.push(String(last.content));
      const turn = turns[index++] ?? { text: 'Nothing left to do.' };
      yield {
        content: turn.text ?? '',
        toolCalls: turn.call ? [{ id: `call-${index}`, ...turn.call }] : [],
        finishReason: turn.call ? 'tool_calls' : 'stop',
        usage: { input: 10, output: 5, total: 15 },
      };
    },
    countTokens: () => 1,
    isRetryable: () => false,
  };
}

const write = (path: string, content: string): Turn => ({
  call: { name: 'write_file', arguments: { path, content } },
});

let root: string;

function repository(name: string, files: Record<string, string>): string {
  const directory = join(root, name);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), content);
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', directory, ...args]);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=Author', '-c', 'user.email=a@example.test', 'commit', '-qm', `seed ${name}`);
  return directory;
}

function manifest(name: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name,
    version: '1.0.0',
    license: 'MIT',
    scripts: { test: 'bun test' },
    ...extra,
  });
}

function setup(extraA = {}, extraB = {}) {
  const a = repository('a', {
    'package.json': manifest('app', extraA),
    'src/main.js': 'export const main = 1;\n',
  });
  const b = repository('b', {
    'package.json': manifest('donor', extraB),
    'src/util.js': 'export const util = 2;\n',
  });
  const store = openStore(join(root, 'state'))._unsafeUnwrap();
  const reports: MergeReport[] = [];
  const outDir = join(root, 'out');
  const options: MergePipelineOptions = {
    outDir,
    sources: [
      { source: a, kind: 'local', paths: ['src/main.js'] },
      { source: b, kind: 'local', paths: ['src/util.js'] },
    ],
    dryRun: false,
    offline: false,
    yes: true,
  };
  const driver: DriverOptions = {
    globals: { cwd: root, offline: false, verbose: false, yes: true, color: false },
    store,
    write: () => undefined,
    onReport: report => reports.push(report),
    verify: async () => ok(undefined),
  };
  return { driver, options, outDir, reports, store };
}

const log = (directory: string, ...args: string[]): string =>
  execFileSync('git', ['-C', directory, 'log', ...args], { encoding: 'utf8' });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stitch-driver-'));
  resetConfigCache();
});
afterEach(() => {
  resetConfigCache();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

// Each case clones, filters and commits real repositories.
describe('merge driver', { timeout: 120_000 }, () => {
  it('publishes the agent change only after approval, with separate history and attribution', async () => {
    const { driver, options, outDir, reports } = setup();
    const seen: MergeProposal[] = [];
    const result = await createMergeDriver({
      ...driver,
      openProvider: async () =>
        ok(
          scripted([
            write('repo-a/src/feature.js', 'export const feature = 3;\n'),
            { text: 'Added the feature.' },
          ])
        ),
      review: async proposal => {
        expect(existsSync(outDir)).toBe(false);
        seen.push(proposal);
        return { type: 'approve' };
      },
    })({ ...options, prompt: 'Add the feature' });

    expect(result.isOk(), JSON.stringify(result)).toBe(true);
    expect(seen[0]?.agent?.summary).toBe('Added the feature.');
    expect(seen[0]?.files.find(file => file.path === 'repo-a/src/feature.js')).toMatchObject({
      kind: 'add',
      origin: 'agent',
      newText: 'export const feature = 3;\n',
    });
    expect(seen[0]?.files.some(file => file.path === 'package.json')).toBe(true);
    expect(seen[0]?.carried).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'repo-b/src/util.js', source: 'B' })])
    );
    expect(log(outDir, '--format=%an|%s')).toContain('RepoSplice agent|');
    expect(log(outDir, '--format=%s')).toContain('seed b');
    expect(readFileSync(join(outDir, 'CREDITS.md'), 'utf8')).toContain('- `repo-a/src/feature.js`');
    const provenance = reports.find(report => report.type === 'provenance');
    expect(
      provenance?.type === 'provenance' &&
        provenance.origins.find(origin => origin.file === 'repo-a/src/feature.js')
    ).toMatchObject({ repo: 'unknown', stitchedBy: 'agent' });
  });

  it('writes nothing when the reviewer rejects', async () => {
    const { driver, options, outDir } = setup();
    const result = await createMergeDriver({
      ...driver,
      review: async () => ({ type: 'reject', reason: 'Not what I asked for' }),
    })(options);
    expect(result._unsafeUnwrapErr()).toMatchObject({
      code: 'USER_CANCELLED',
      reason: 'Not what I asked for',
    });
    expect(existsSync(outDir)).toBe(false);
  });

  it('feeds a failed check back to the agent and verifies again', async () => {
    const { driver, options, outDir } = setup();
    const provider = scripted([
      write('repo-a/src/feature.js', 'broken'),
      { text: 'First try.' },
      write('repo-a/src/feature.js', 'export const feature = 3;\n'),
      { text: 'Fixed.' },
    ]);
    let checks = 0;
    const result = await createMergeDriver({
      ...driver,
      openProvider: async () => ok(provider),
      verify: async workspace => {
        checks += 1;
        return readFileSync(join(workspace, 'repo-a/src/feature.js'), 'utf8') === 'broken'
          ? err({ code: 'SANDBOX_FAILED', step: 'test', logs: 'SyntaxError: broken' })
          : ok(undefined);
      },
    })({ ...options, prompt: 'Add the feature' });
    expect(result.isOk(), JSON.stringify(result)).toBe(true);
    expect(checks).toBe(2);
    expect(provider.prompts[1]).toContain('SyntaxError: broken');
    expect(log(outDir, '--format=%an').match(/RepoSplice agent/g)).toHaveLength(1);
  });

  it('re-checks after the reviewer drops a file, and returns to review', async () => {
    const { driver, options, outDir } = setup();
    let checks = 0;
    const rounds: string[][] = [];
    const result = await createMergeDriver({
      ...driver,
      openProvider: async () =>
        ok(
          scripted([
            write('repo-a/src/keep.js', 'export const keep = 1;\n'),
            write('repo-a/src/drop.js', 'export const drop = 1;\n'),
            write('repo-a/src/main.js', 'export const main = 9;\n'),
            { text: 'Done.' },
          ])
        ),
      verify: async () => {
        checks += 1;
        return ok(undefined);
      },
      review: async proposal => {
        rounds.push(proposal.files.filter(f => f.origin === 'agent').map(f => f.path));
        return rounds.length === 1
          ? { type: 'revise', exclude: ['repo-a/src/drop.js', 'repo-a/src/main.js'] }
          : { type: 'approve' };
      },
    })({ ...options, prompt: 'Add files' });
    expect(result.isOk(), JSON.stringify(result)).toBe(true);
    expect(checks).toBe(2);
    expect(rounds[1]).toEqual(['repo-a/src/keep.js']);
    expect(existsSync(join(outDir, 'repo-a/src/drop.js'))).toBe(false);
    expect(readFileSync(join(outDir, 'repo-a/src/main.js'), 'utf8')).toBe(
      'export const main = 1;\n'
    );
    expect(readFileSync(join(outDir, 'checksums.sha256'), 'utf8')).not.toContain('drop.js');
  });

  it('keeps the last good proposal when a revision fails its checks', async () => {
    const { driver, options, outDir } = setup();
    let failing = false;
    const problems: (string | undefined)[] = [];
    const result = await createMergeDriver({
      ...driver,
      openProvider: async () =>
        ok(scripted([write('repo-a/src/keep.js', 'export const keep = 1;\n'), { text: 'Done.' }])),
      verify: async () =>
        failing ? err({ code: 'SANDBOX_FAILED', step: 'test', logs: 'boom' }) : ok(undefined),
      review: async proposal => {
        problems.push(proposal.problem);
        if (problems.length > 1) return { type: 'approve' };
        failing = true;
        return { type: 'revise', exclude: ['repo-a/src/keep.js'] };
      },
    })({ ...options, prompt: 'Add files' });
    expect(result.isOk(), JSON.stringify(result)).toBe(true);
    expect(problems[0]).toBeUndefined();
    expect(problems[1]).toContain('test');
    expect(existsSync(join(outDir, 'repo-a/src/keep.js'))).toBe(true);
    expect(execFileSync('git', ['-C', outDir, 'status', '--porcelain'], { encoding: 'utf8' })).toBe(
      ''
    );
  });

  it('reports each stage of a revision, and keeps every request and answer in the account', async () => {
    const { driver, options, outDir, reports } = setup();
    const proposals: MergeProposal[] = [];
    const result = await createMergeDriver({
      ...driver,
      openProvider: async () =>
        ok(
          scripted([
            write('repo-a/src/one.js', 'export const one = 1;\n'),
            { text: 'Added one.' },
            write('repo-a/src/two.js', 'export const two = 2;\n'),
            { text: 'Added two.' },
          ])
        ),
      review: async proposal => {
        proposals.push(proposal);
        if (proposals.length > 1) return { type: 'approve' };
        reports.length = 0;
        return { type: 'revise', feedback: 'Add two as well' };
      },
    })({ ...options, prompt: 'Add one' });
    expect(result.isOk(), JSON.stringify(result)).toBe(true);
    expect(
      reports.flatMap(report =>
        report.type === 'stage' ? [`${report.stage} ${report.status}`] : []
      )
    ).toEqual([
      'finalize pending',
      'provenance pending',
      'sandbox pending',
      'agent running',
      'agent passed',
      'sandbox running',
      'sandbox passed',
      'provenance running',
      'provenance passed',
      'finalize awaiting_hil',
      'finalize running',
    ]);
    expect(proposals[1]?.agent).toMatchObject({
      prompt: 'Add one\n\nAdd two as well',
      summary: 'Added one.\n\nAdded two.',
    });
    expect(log(outDir, '--format=%B', '--author=RepoSplice agent')).toContain('Add two as well');
  });

  it('refuses a feature request offline instead of silently skipping it', async () => {
    const { driver, options } = setup();
    const result = await createMergeDriver(driver)({ ...options, offline: true, prompt: 'Add it' });
    expect(result._unsafeUnwrapErr()).toMatchObject({ code: 'CONFIG_ERROR', field: 'prompt' });
  });

  it('reports a dependency conflict, then applies the recorded resolution', async () => {
    const { driver, options, outDir, reports, store } = setup(
      { dependencies: { lodash: '^4.17.21' } },
      { dependencies: { lodash: '^3.10.1' } }
    );
    const blocked = await createMergeDriver(driver)(options);
    expect(blocked._unsafeUnwrapErr().code).toBe('DEPENDENCY_CONFLICT');
    const first = reports.find(report => report.type === 'deps');
    expect(first?.type === 'deps' && first.report.summary.blockedBy).toEqual(['lodash']);

    saveDepResolutions(store, [], [{ package: 'lodash', resolution: '^4.17.21' }]);
    const result = await createMergeDriver(driver)(options);
    expect(result.isOk(), JSON.stringify(result)).toBe(true);
    const root = JSON.parse(readFileSync(join(outDir, 'package.json'), 'utf8'));
    expect(root.dependencies.lodash).toBe('^4.17.21');
    expect(root.overrides).toEqual({ lodash: '^4.17.21' });
  });

  it('reports the licence evidence even when it blocks the run', async () => {
    const { driver, options, reports } = setup({}, { license: 'SEE LICENSE IN terms.txt' });
    const result = await createMergeDriver(driver)(options);
    expect(result._unsafeUnwrapErr().code).toBe('LICENSE_VIOLATION');
    const report = reports.find(entry => entry.type === 'licenses');
    expect(report?.type === 'licenses' && report.data.blocking).toBe(true);
  });

  it('stops waiting for review when the run is cancelled', async () => {
    const { driver, options, outDir } = setup();
    const controller = new AbortController();
    const result = await createMergeDriver({
      ...driver,
      signal: controller.signal,
      review: () => {
        controller.abort();
        return new Promise(() => undefined);
      },
    })(options);
    expect(result._unsafeUnwrapErr().code).toBe('ABORTED');
    expect(existsSync(outDir)).toBe(false);
  });
});
