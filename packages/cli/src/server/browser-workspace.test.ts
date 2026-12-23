import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateApiResponse } from '@repo-stitcher/core';
import type { MergeState, SettingsData } from '@repo-stitcher/shared';
import { err, ok } from 'neverthrow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueuedDriverOptions } from '../commands/merge-job.js';
import type { MergeProposal } from '../commands/merge-proposal.js';
import type { MergePipelineOptions } from '../commands/merge.js';
import { openStore, resetConfigCache } from '../config.js';
import { createApp } from './app.js';
import { describeError } from './merge-session.js';

let root: string;
let close: () => Promise<void>;

function repository(name: string): string {
  const path = join(root, name);
  mkdirSync(path);
  writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
  const git = (...args: string[]) => execFileSync('git', ['-C', path, ...args]);
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=Author', '-c', 'user.email=a@example.test', 'commit', '-qm', 'seed');
  return path;
}

interface Script {
  /** The proposals offered, one per review round. */
  rounds?: Partial<MergeProposal>[];
  before?: (driver: QueuedDriverOptions) => void;
  calls: MergePipelineOptions[];
}

/** Stands in for the pipeline: same callbacks, no Git, no Docker. */
function fakeDriver(script: Script) {
  let run = 0;
  return (driver: QueuedDriverOptions) =>
    (async (options: MergePipelineOptions) => {
      script.calls.push(options);
      driver.onJob?.(`job-${++run}`);
      script.before?.(driver);
      const staged = join(root, `staged-${run}`);
      mkdirSync(staged, { recursive: true });
      writeFileSync(join(staged, 'package.json'), JSON.stringify({ dependencies: { left: '1' } }));
      writeFileSync(join(staged, 'secret.txt'), 'not listed');
      const aborted = new Promise<'aborted'>(done => {
        if (driver.signal?.aborted) done('aborted');
        driver.signal?.addEventListener('abort', () => done('aborted'));
      });
      try {
        for (const round of script.rounds ?? [{}]) {
          const decision = await Promise.race([
            driver.review?.({
              directory: staged,
              files: [{ path: 'feature.js', kind: 'add', origin: 'agent', newText: 'x' }],
              carried: [{ path: 'package.json', source: 'A' }],
              ...round,
            }),
            aborted,
          ]);
          if (decision === 'aborted' || decision === undefined)
            return err({ code: 'ABORTED' as const, message: 'stopped' });
          if (decision.type === 'approve') {
            mkdirSync(options.outDir, { recursive: true });
            return ok({ outcome: 'completed' as const, records: [] });
          }
          if (decision.type === 'reject')
            return err({ code: 'USER_CANCELLED' as const, reason: decision.reason });
        }
        return err({ code: 'INTERNAL' as const, message: 'script ran out' });
      } finally {
        rmSync(staged, { recursive: true, force: true });
      }
    }) as never;
}

function workspace(script: Script) {
  const store = openStore(join(root, 'state'))._unsafeUnwrap();
  const app = createApp({
    browserWorkspace: {
      globals: { cwd: root, offline: false, verbose: false, yes: false, color: false },
      store,
      createDriver: fakeDriver(script) as never,
      onReady: stop => {
        close = stop;
      },
    },
  });
  const call = async (method: string, path: string, body?: unknown, headers = {}) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    );
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : undefined) as never };
  };
  const phase = async (wanted: MergeState['phase']): Promise<MergeState> =>
    vi.waitFor(async () => {
      const { body } = await call('GET', '/api/merge/current');
      expect((body as MergeState).phase).toBe(wanted);
      return body as MergeState;
    });
  const start = async (prompt?: string) => {
    const a = await call('POST', '/api/repos/local', { path: repository(`a${Math.random()}`) });
    const b = await call('POST', '/api/repos/local', { path: repository(`b${Math.random()}`) });
    return call('POST', '/api/merge', {
      sourceA: (a.body as { id: string }).id,
      sourceB: (b.body as { id: string }).id,
      selectionA: ['package.json'],
      selectionB: ['package.json'],
      ...(prompt ? { prompt } : {}),
    });
  };
  return { app, call, phase, start, store };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stitch-workspace-'));
  close = async () => undefined;
  resetConfigCache();
  for (const name of ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'GITHUB_TOKEN'])
    vi.stubEnv(name, '');
});
afterEach(async () => {
  await close();
  vi.unstubAllEnvs();
  resetConfigCache();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

describe('dashboard merge session', { timeout: 30_000 }, () => {
  it('answers at once, waits for review, and publishes only on approval', async () => {
    const script: Script = { calls: [] };
    const { call, phase, start } = workspace(script);
    const started = await start('  Add search  ');
    expect(started.status).toBe(200);
    expect(validateApiResponse('merge.run', started.body).isOk()).toBe(true);

    const waiting = await phase('review');
    expect(waiting).toMatchObject({ jobId: 'job-1', summary: { files: 2, deps: ['left'] } });
    expect(script.calls[0]).toMatchObject({ prompt: 'Add search', yes: false });
    expect(existsSync(script.calls[0]?.outDir ?? '')).toBe(false);

    const approved = await call('POST', '/api/merge/approve', {
      include: [],
      exclude: [],
      note: '',
    });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ outputPath: script.calls[0]?.outDir });
    await phase('published');
    expect(existsSync(join(root, '.stitch', 'runs', 'job-1.json'))).toBe(true);
  });

  it('refuses a second run, and a decision when nothing is waiting', async () => {
    const { call, phase, start } = workspace({ calls: [] });
    const early = await call('POST', '/api/merge/reject', { reason: 'no' });
    expect(early.status).toBe(409);
    await start();
    await phase('review');
    expect((await start()).status).toBe(409);
  });

  it('refuses to publish something other than what was checked', async () => {
    const { call, phase, start } = workspace({ calls: [] });
    await start();
    await phase('review');
    const partial = { include: [], exclude: ['feature.js'], note: '' };
    expect((await call('POST', '/api/merge/approve', partial)).status).toBe(409);
    await phase('review');
  });

  it('sends a revision back and reviews the new proposal', async () => {
    const { call, phase, start } = workspace({
      calls: [],
      rounds: [{}, { problem: 'The build failed.' }],
    });
    await start('Add search');
    await phase('review');
    const wrong = await call('POST', '/api/merge/revise', { exclude: ['package.json'] });
    expect(wrong.status).toBe(409);
    expect((await call('POST', '/api/merge/revise', {})).status).toBe(422);
    expect((await call('POST', '/api/merge/revise', { feedback: 'Smaller' })).status).toBe(200);
    await vi.waitFor(async () => {
      const { body } = await call('GET', '/api/merge/proposed-diff');
      expect(body).toMatchObject({ problem: 'The build failed.' });
    });
    expect(await phase('review')).toMatchObject({ summary: { problem: 'The build failed.' } });
  });

  it('records a rejection with its reason and a cancellation without an error', async () => {
    const { call, phase, start } = workspace({ calls: [] });
    await start();
    await phase('review');
    expect((await call('POST', '/api/merge/reject', { reason: 'Wrong file' })).status).toBe(200);
    expect(await phase('rejected')).toMatchObject({ reason: 'Wrong file' });

    await start();
    await phase('review');
    expect((await call('POST', '/api/merge/cancel')).body).toEqual({ cancelled: true });
    expect((await phase('cancelled')).error).toBeUndefined();
  });

  it('reads only files that belong to the proposal', async () => {
    const { call, phase, start } = workspace({ calls: [] });
    await start();
    await phase('review');
    const listed = await call('GET', '/api/merge/file?path=package.json');
    expect(listed.body).toMatchObject({ path: 'package.json', text: expect.any(String) });
    for (const path of ['secret.txt', '../state/config.json', '']) {
      const hidden = await call('GET', `/api/merge/file?path=${encodeURIComponent(path)}`);
      expect(hidden.status).toBe(404);
    }
  });

  it('keeps the log of what the agent did, without whole files in it', async () => {
    const { phase, start } = workspace({
      calls: [],
      before: driver => {
        driver.onReport?.({ type: 'agent', event: { type: 'plan', text: 'First, read it.' } });
        driver.onReport?.({
          type: 'agent',
          event: { type: 'tool_call', tool: 'write_file', args: { content: 'x'.repeat(5_000) } },
        } as never);
        driver.onReport?.({
          type: 'agent',
          event: { type: 'tool_result', tool: 'write_file', ok: true, summary: 'ok' },
        } as never);
      },
    });
    await start('Add search');
    const { activity } = await phase('review');
    expect(activity).toMatchObject([
      { type: 'reasoning', text: 'First, read it.' },
      { type: 'tool', toolName: 'write_file', status: 'done' },
    ]);
    expect(JSON.stringify(activity).length).toBeLessThan(1_000);
  });

  it('stops the open run when the server closes', async () => {
    const { phase, start } = workspace({ calls: [] });
    await start();
    await phase('review');
    await close();
    await phase('cancelled');
    expect(existsSync(join(root, 'staged-1'))).toBe(false);
  });

  it('resolves only conflicts and licenses the run actually raised', async () => {
    const { call, phase, start } = workspace({
      calls: [],
      before: driver => {
        driver.onReport?.({
          type: 'deps',
          report: {
            conflicts: [{ package: 'zod', status: 'needs-attention', values: {} }],
            summary: {},
          },
        } as never);
        driver.onReport?.({
          type: 'licenses',
          data: {
            rows: [
              { package: 'donor', version: '1.0.0', declared: 'Custom', decision: 'review' },
              { package: 'app', version: '1.0.0', declared: 'MIT', decision: 'allow' },
            ],
            unknown: [
              { package: 'donor', version: '1.0.0', rawLicense: 'Custom', decision: 'pending' },
            ],
            summary: { gplWarnings: 0, total: 2 },
          },
        } as never);
      },
    });
    await start();
    await phase('review');
    const resolve = (pkg: string, resolution: string) =>
      call('POST', '/api/deps/resolve', { pkg, resolution });
    expect((await resolve('react', '^19.0.0')).status).toBe(422);
    expect((await resolve('zod', 'not a range')).status).toBe(422);
    expect((await resolve('zod', '^4.0.0')).body).toMatchObject({
      conflicts: [{ package: 'zod', status: 'auto-resolved', resolution: '^4.0.0' }],
    });

    const decide = (licenseId: string) =>
      call('POST', '/api/licenses/decide', { licenseId, verdict: 'allow' });
    expect((await decide('app@1.0.0')).status).toBe(422);
    expect((await decide('donor@1.0.0')).body).toMatchObject({
      summary: { allow: 2, review: 0, unknown: 0 },
    });
  });

  it('keeps other websites out', async () => {
    const { call } = workspace({ calls: [] });
    for (const path of ['/api/jobs', '/api/merge/current', '/api/settings']) {
      const answer = await call('GET', path, undefined, { origin: 'https://example.test' });
      expect(answer.status).toBe(403);
    }
  });
});

describe('describeError', () => {
  it('leaves the reasons for a licence stop to the licence report', () => {
    expect(
      describeError({
        code: 'LICENSE_VIOLATION',
        license: 'matrix-review: MIT (permissive) vs GPL-3.0-only; gpl-warning: lib@1.0.0',
        policy: 'warn',
      })
    ).toBe('The licences of these two repositories cannot be combined as they are.');
  });
});

describe('dashboard settings', () => {
  it('saves to stitch.toml without copying keys out of the environment', async () => {
    const secret = ['sk', 'env', 'value'].join('-');
    vi.stubEnv('ANTHROPIC_API_KEY', secret);
    const { call } = workspace({ calls: [] });
    const saved = await call('PATCH', '/api/settings', {
      agent: { provider: 'anthropic', model: 'claude-opus-5-6' },
      sandbox: { timeoutSec: 90 },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body as SettingsData).toMatchObject({
      agent: { model: 'claude-opus-5-6', ready: true },
      sandbox: { timeoutSec: 90 },
      keys: { anthropic: true, openai: false },
    });
    expect(JSON.stringify(saved.body)).not.toContain(secret);
    expect(readFileSync(join(root, 'stitch.toml'), 'utf8')).not.toContain(secret);
  });

  it('refuses unknown or invalid fields and leaves the file alone', async () => {
    writeFileSync(join(root, 'stitch.toml'), '[agent]\nmodel = "kept"\n');
    const { call } = workspace({ calls: [] });
    const before = readFileSync(join(root, 'stitch.toml'), 'utf8');
    for (const patch of [
      { anthropic: { apiKey: 'x' } },
      { sandbox: { memory: 'lots' } },
      { ollamaUrl: 'file:///etc/passwd' },
    ]) {
      expect((await call('PATCH', '/api/settings', patch)).status).toBe(422);
    }
    expect(readFileSync(join(root, 'stitch.toml'), 'utf8')).toBe(before);
  });

  it('clears a value with null', async () => {
    writeFileSync(join(root, 'stitch.toml'), '[agent]\nmodel = "old"\nmaxTokens = 5\n');
    const { call } = workspace({ calls: [] });
    const { body } = await call('PATCH', '/api/settings', { agent: { model: null } });
    expect((body as SettingsData).agent.model).toBeUndefined();
    expect((body as SettingsData).agent.maxTokens).toBe(5);
  });
});

describe('session files', () => {
  it('restores sources it can open and names the ones it cannot', async () => {
    const { call } = workspace({ calls: [] });
    const { body } = await call('POST', '/api/session/import', {
      version: 1,
      exportedAt: new Date().toISOString(),
      sources: {
        A: [{ id: 'old', kind: 'local', path: repository('app'), status: 'ready' }],
        B: [{ id: 'gone', kind: 'local', path: join(root, 'missing'), status: 'ready' }],
      },
      selection: { A: [], B: [] },
      resolutions: { zod: '^4.0.0', bad: 'nope nope' },
      licenseDecisions: { '@scope/pkg@1.0.0': 'allow' },
    });
    const restored = body as { warnings: string[]; sources: { A: unknown[]; B: unknown[] } };
    expect(restored.sources.A).toHaveLength(1);
    expect(restored.sources.B).toHaveLength(0);
    expect(restored.warnings).toHaveLength(2);
    const exported = await call('GET', '/api/session/export');
    expect(exported.body).toMatchObject({
      resolutions: { zod: '^4.0.0' },
      licenseDecisions: { '@scope/pkg@1.0.0': 'allow' },
    });
  });
});
