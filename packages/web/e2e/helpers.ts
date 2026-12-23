// P-233: the browser tests' stand-in for `stitch serve`.
//
// The page under test is the real one. Only the server is replaced, inside the browser, so
// the suite needs neither Docker nor a model (ADR-118). The stand-in keeps one run, moves it
// through the same phases as the server and announces each over the socket, so the tests
// cover what the page does with a run that changes under it.
//
// The file lists come from the fixture folders, so they cannot drift from the files.

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, type Route, type WebSocketRoute } from '@playwright/test';
import type {
  MergeState,
  MergeStreamEvent,
  ProposedDiff,
  SourceRecord,
} from '@repo-stitcher/shared';

const HERE = fileURLToPath(new URL('.', import.meta.url));

/** Root of the committed fixture repos. */
export const FIXTURE_ROOT = join(HERE, 'fixtures', 'repos');

/** Absolute path of fixture repo A / B (what the picker adds as a local source). */
export const FIXTURE_PATH = {
  a: join(FIXTURE_ROOT, 'a'),
  b: join(FIXTURE_ROOT, 'b'),
} as const;

export interface FixtureEntry {
  readonly path: string;
  readonly type: 'file' | 'dir';
  readonly size: number;
}

/** Read one fixture repo as the flat entry list `/api/repos/:id/tree` returns. */
export function readFixtureTree(repo: 'a' | 'b'): FixtureEntry[] {
  const root = FIXTURE_PATH[repo];
  const entries: FixtureEntry[] = [];
  const walk = (dir: string, prefix: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      const full = join(dir, name);
      let stats;
      try {
        stats = statSync(full);
      } catch {
        continue;
      }
      const relative = prefix === '' ? name : `${prefix}/${name}`;
      if (stats.isDirectory()) {
        entries.push({ path: relative, type: 'dir', size: 0 });
        walk(full, relative);
      } else {
        entries.push({ path: relative, type: 'file', size: stats.size });
      }
    }
  };
  walk(root, '');
  return entries;
}

const PROPOSAL: ProposedDiff = {
  files: [
    {
      path: 'repo-a/src/index.ts',
      kind: 'modify',
      origin: 'agent',
      oldText: 'export const alpha = 1;\n',
      newText: 'export const alpha = 2;\n',
    },
    { path: 'CREDITS.md', kind: 'add', origin: 'generated', newText: '# Credits\n' },
  ],
  carried: [
    { path: 'repo-a/src/alpha.ts', source: 'A' },
    { path: 'repo-b/src/beta.ts', source: 'B' },
  ],
  agent: { prompt: 'Use beta in alpha', summary: 'Done.', model: 'stand-in', tokens: 10 },
};

const SETTINGS = {
  agent: {
    maxTokens: 0,
    maxCostUsd: 0,
    ready: true,
    using: { provider: 'ollama', model: 'stand-in' },
  },
  sandbox: { timeoutSec: 600, memory: '2g', network: false },
  licensePolicy: { allow: [], warn: [], deny: [] },
  keys: {},
  offline: false,
  file: '/project/stitch.toml',
};

export interface FakeServer {
  /** Bodies sent to one endpoint. */
  sent: (path: string) => unknown[];
}

/** Answer everything the app asks. A path without an answer is a 404 with its name. */
export async function installApiFixtures(page: Page): Promise<FakeServer> {
  const calls: { path: string; body: unknown }[] = [];
  const repoOf = new Map<string, 'a' | 'b'>();
  const sources: SourceRecord[] = [];
  let run: MergeState = { phase: 'idle', stages: {}, activity: [] };
  let socket: WebSocketRoute | undefined;
  let frame = 0;

  await page.routeWebSocket(/\/ws/, ws => {
    // Vite's own reload socket is not on this path.
    socket = ws;
  });
  const announce = (payload: MergeStreamEvent): void => {
    frame += 1;
    socket?.send(JSON.stringify({ id: `s${frame}`, topic: 'merge', payload, ts: Date.now() }));
  };
  const move = (phase: MergeState['phase'], more: Partial<MergeState> = {}): void => {
    run = { ...run, ...more, phase };
    announce({ type: 'phase', phase });
  };
  /** Work, then arrive. The page has time to show the working view. */
  const work = (via: MergeState['phase'], to: MergeState['phase'], more = {}): MergeState => {
    move(via);
    setTimeout(() => move(to, more), 400);
    return run;
  };

  const answer = (method: string, path: string, body: Record<string, unknown>): unknown => {
    const tree = /^\/api\/repos\/([^/]+)\/tree$/.exec(path);
    if (tree !== null) {
      const repo = repoOf.get(decodeURIComponent(tree[1] ?? ''));
      return { entries: repo === undefined ? [] : readFixtureTree(repo) };
    }
    if (path.startsWith('/api/jobs/')) {
      return {
        summary: { id: 'job-1', kind: 'merge', status: 'succeeded', started: run.startedAt },
        extras: { state: run, proposal: PROPOSAL },
      };
    }
    switch (`${method} ${path}`) {
      case 'GET /api/repos/sources':
        return { sources };
      case 'POST /api/repos/local': {
        const target = String(body['path']);
        const repo = target === FIXTURE_PATH.b ? 'b' : 'a';
        const record: SourceRecord = {
          id: `local-${repo}`,
          kind: 'local',
          path: target,
          status: 'ready',
        };
        repoOf.set(record.id, repo);
        sources.push(record);
        return record;
      }
      case 'GET /api/merge/current':
        return run;
      case 'POST /api/merge':
        run = {
          phase: 'running',
          jobId: 'job-1',
          startedAt: new Date().toISOString(),
          stages: { config: 'passed', agent: 'running' },
          activity: [],
        };
        return work('running', 'review');
      case 'POST /api/merge/revise':
        return work('revising', 'review');
      case 'POST /api/merge/approve':
        return work('publishing', 'published', {
          summary: { files: 4, deps: [], licenses: [], outputPath: '/project/out/new-repo' },
        });
      case 'POST /api/merge/reject':
        move('rejected', { reason: String(body['reason']) });
        return {};
      case 'GET /api/merge/proposed-diff':
        return PROPOSAL;
      case 'GET /api/deps/report':
      case 'GET /api/licenses/report':
        return null;
      case 'GET /api/settings':
        return SETTINGS;
      case 'GET /api/sandbox/capabilities':
        return { backend: 'docker' };
      case 'GET /api/jobs':
        return { jobs: [] };
      default:
        return undefined;
    }
  };

  // A `**\/api/**` pattern would also catch Vite's own modules under /src/api/.
  await page.route(
    url => url.pathname.startsWith('/api/'),
    async (route: Route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const body = (JSON.parse(request.postData() ?? '{}') ?? {}) as Record<string, unknown>;
      if (request.method() !== 'GET') calls.push({ path: pathname, body });
      const found = answer(request.method(), pathname, body);
      await route.fulfill(
        found === undefined
          ? { status: 404, json: { message: `No answer for ${request.method()} ${pathname}` } }
          : { json: found }
      );
    }
  );
  return { sent: path => calls.filter(call => call.path === path).map(call => call.body) };
}

/** Choose one fixture repository through the form. */
export async function addLocalSource(page: Page, slot: 'A' | 'B', repo: 'a' | 'b'): Promise<void> {
  const form = page.getByRole('form', { name: `Add repository ${slot}` });
  await form.getByRole('button', { name: 'This computer' }).click();
  await form.getByLabel('Folder').fill(FIXTURE_PATH[repo]);
  await form.getByRole('button', { name: `Use as repository ${slot}` }).click();
}

/** Choose both. The page moves on to Files by itself after the second one. */
export async function addBothSources(page: Page): Promise<void> {
  await addLocalSource(page, 'A', 'a');
  await expect(page.getByTestId('chosen-A')).toBeVisible();
  await addLocalSource(page, 'B', 'b');
  await page.waitForURL('**/select');
}

/** Choose one file from each repository. */
export async function selectOneFilePerSlot(page: Page): Promise<void> {
  for (const [slot, file] of [
    ['A', 'src/alpha.ts'],
    ['B', 'src/beta.ts'],
  ] as const) {
    const side = page.getByRole('region', { name: `Files from ${slot}` });
    await side.getByRole('button', { name: 'Toggle src' }).click();
    await side.getByRole('checkbox', { name: file }).check();
  }
}
