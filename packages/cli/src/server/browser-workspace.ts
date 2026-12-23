import {
  friendlyError,
  mergeReviseRequestSchema,
  mergeRunRequestSchema,
  SandboxClient,
  type sessionBundleSchema,
  settingsPatchSchema,
  type JobQueue,
  type JobRecord,
  type sourceRecordSchema,
  type StitchError,
  validRange,
} from '@repo-stitcher/core';
import type { MergeRunRequest, SettingsPatch } from '@repo-stitcher/shared';
import { Elysia } from 'elysia';
import { err, ok, type Result } from 'neverthrow';
import { checkRequestBody, checkResponseBody } from '../api/openapi.serve.js';
import type { SourceSelection } from '../commands/add.js';
import {
  readDepResolutions,
  saveDepResolutions,
  stampResolvedConflicts,
} from '../commands/deps.js';
import { openDockerTransport } from '../commands/docker-transport.js';
import {
  decideLicense,
  readLicenseDecisions,
  saveLicenseDecisions,
  type PersistedLicenseDecision,
} from '../commands/license.js';
import type { StitchStore } from '../config.js';
import type { PerfConfig } from '../flags.js';
import type { GlobalOptions } from '../globals.js';
import { summarizeJob } from './job-history.js';
import { MergeSession, type MergeSessionOptions } from './merge-session.js';
import { patchSettings, readSettings, type SettingsOptions } from './settings.js';
import { createSourceCatalog } from './source-catalog.js';
import type { WsHub } from './ws.js';

export interface BrowserWorkspaceOptions {
  globals: GlobalOptions & { cwd: string };
  store: StitchStore;
  token?: string;
  perf?: PerfConfig;
  jobs?: Pick<JobQueue, 'get'>;
  /** Hands back a function that stops the open run and removes its files. */
  onReady?: (close: () => Promise<void>) => void;
  /** Replaces the pipeline in tests. */
  createDriver?: MergeSessionOptions['createDriver'];
}

type SessionBundle = (typeof sessionBundleSchema)['_output'];
type SourceRecord = (typeof sourceRecordSchema)['_output'];
type SourceCatalog = ReturnType<typeof createSourceCatalog>;

const MAX_SELECTION = 20_000;
const PING_TIMEOUT_MS = 5_000;

function refuse(message: string, status: number, code = 'CONFIG_ERROR'): Response {
  return Response.json({ message, code }, { status });
}

function reply<T>(route: string, result: Result<T, StitchError>, status = 422): Response {
  if (result.isOk()) return checkResponseBody(route, result.value) ?? Response.json(result.value);
  const issue = result.error;
  const message =
    'message' in issue ? issue.message : 'details' in issue ? issue.details : friendlyError(issue);
  return refuse(message, issue.code === 'INTERNAL' ? 500 : status, issue.code);
}

/** Guard local repository paths and workspace writes against cross-origin browser requests. */
export function localOnly(request: Request, devOrigin: string | false): Response | undefined {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  if (
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    (origin !== null && origin !== url.origin && origin !== devOrigin)
  ) {
    return refuse('Open the workspace from its local dashboard URL.', 403);
  }
  return undefined;
}

/** Read a body and check it against the contract before a handler uses it. */
async function readBody<T>(route: string, request: Request): Promise<Result<T, Response>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return err(refuse('Send a JSON body.', 422));
  }
  const refused = checkRequestBody(route, body);
  return refused ? err(refused) : ok(body as T);
}

function selection(
  catalog: SourceCatalog,
  id: string,
  paths: string[]
): Result<SourceSelection, StitchError> {
  return catalog.find(id).map(record => ({
    kind: record.kind,
    source: record.kind === 'local' ? record.path : record.repo,
    ...(record.kind === 'github' && record.ref !== 'HEAD' ? { ref: record.ref } : {}),
    expectedCommit: record.commit,
    paths: [...new Set(paths)],
  }));
}

/** The sources a recorded merge used, or nothing when it cannot be repeated. */
function recordedSources(job: JobRecord): SourceSelection[] | undefined {
  const sources = job.ctx['sources'];
  if (job.kind !== 'merge' || !Array.isArray(sources) || sources.length !== 2) return undefined;
  const usable = sources.every((entry: unknown) => {
    const row = entry as Partial<SourceSelection> | null;
    return (
      (row?.kind === 'local' || row?.kind === 'github') &&
      typeof row.source === 'string' &&
      Array.isArray(row.paths) &&
      row.paths.every(path => typeof path === 'string')
    );
  });
  return usable ? (sources as SourceSelection[]) : undefined;
}

async function sandboxCapabilities(): Promise<{
  backend: 'docker' | 'unavailable';
  detail: string;
}> {
  const unavailable = {
    backend: 'unavailable' as const,
    detail: 'Docker is not answering. Start Docker, then check again.',
  };
  const transport = await openDockerTransport();
  if (transport.isErr()) return unavailable;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const client = SandboxClient.create({ ...transport.value.options });
    if (client.isErr()) return unavailable;
    const available = await Promise.race([
      client.value.isAvailable(),
      new Promise<false>(done => {
        timer = setTimeout(() => done(false), PING_TIMEOUT_MS);
      }),
    ]);
    return available ? { backend: 'docker', detail: 'Docker is running.' } : unavailable;
  } catch {
    return unavailable;
  } finally {
    clearTimeout(timer);
    await transport.value.close();
  }
}

function provenanceMap(session: MergeSession) {
  const origins = session.evidence.provenance?.origins ?? [];
  return Object.fromEntries(
    origins.map(origin => [
      origin.file,
      {
        repo: origin.repo,
        commit: origin.sourceCommit,
        sourcePath: origin.sourcePath,
        ...(origin.remoteUrl !== undefined ? { remoteUrl: origin.remoteUrl } : {}),
        ...(origin.sourceAuthor !== undefined ? { author: origin.sourceAuthor } : {}),
      },
    ])
  );
}

function credits(session: MergeSession) {
  const provenance = session.evidence.provenance;
  if (!provenance) return null;
  const groups = new Map<string, string[]>();
  for (const origin of provenance.origins) {
    groups.set(origin.repo, [...(groups.get(origin.repo) ?? []), origin.file]);
  }
  return {
    text: provenance.credits,
    groups: [...groups].map(([label, files]) => ({ label, files })),
  };
}

function sbom(session: MergeSession): unknown {
  const text = session.evidence.provenance?.sbom;
  return text === undefined ? null : (JSON.parse(text) as unknown);
}

export function createBrowserWorkspace(
  opts: BrowserWorkspaceOptions,
  hub: WsHub,
  devOrigin: string | false
) {
  const { cwd } = opts.globals;
  const offline = opts.globals.offline === true;
  const catalog = createSourceCatalog({
    cwd,
    store: opts.store,
    offline,
    ...(opts.token ? { token: opts.token } : {}),
  });
  const session = new MergeSession({
    cwd,
    offline,
    hub,
    driver: { globals: opts.globals, store: opts.store, write: () => undefined },
    ...(opts.perf !== undefined ? { perf: opts.perf } : {}),
    ...(opts.createDriver !== undefined ? { createDriver: opts.createDriver } : {}),
  });
  opts.onReady?.(() => session.close());
  const settings: SettingsOptions = {
    cwd,
    offline,
    ...(opts.globals.configPath ? { configPath: opts.globals.configPath } : {}),
  };

  async function findJob(id: string): Promise<JobRecord | undefined> {
    const found = await opts.jobs?.get(id);
    return found?.isOk() ? found.value : undefined;
  }

  async function begin(
    request: MergeRunRequest,
    sources: SourceSelection[]
  ): Promise<Result<string | undefined, StitchError>> {
    const started = session.start(request, sources);
    if (started.isErr()) return err(started.error);
    return ok(await started.value.job);
  }

  async function restore(bundle: SessionBundle) {
    const warnings: string[] = [];
    const readd = async (records: SourceRecord[]): Promise<SourceRecord[]> => {
      const restored: SourceRecord[] = [];
      for (const record of records) {
        const name = record.path ?? record.repo;
        if (name === undefined) continue;
        const added = await catalog.add(
          record.kind === 'local'
            ? { kind: 'local', path: name }
            : { kind: 'github', repo: name, ref: record.ref ?? 'HEAD' }
        );
        if (added.isErr()) {
          warnings.push(`${name} could not be opened, so it was left out.`);
          continue;
        }
        if (added.value.id !== record.id)
          warnings.push(`${name} has new commits since this session was saved. Check its files.`);
        restored.push(added.value);
      }
      return restored;
    };
    const sources = { A: await readd(bundle.sources.A), B: await readd(bundle.sources.B) };
    const saved = saveDepResolutions(
      opts.store,
      readDepResolutions(opts.store),
      Object.entries(bundle.resolutions).flatMap(([name, resolution]) =>
        validRange(resolution).isOk() ? [{ package: name, resolution }] : []
      )
    ).andThen(() =>
      saveLicenseDecisions(
        opts.store,
        readLicenseDecisions(opts.store),
        Object.entries(bundle.licenseDecisions).flatMap<PersistedLicenseDecision>(
          ([id, decision]) => {
            const at = id.lastIndexOf('@');
            return at > 0
              ? [{ package: id.slice(0, at), version: id.slice(at + 1), decision }]
              : [];
          }
        )
      )
    );
    return saved.map(() => ({ warnings, sources }));
  }

  return (
    new Elysia({ name: 'stitch.browser-workspace' })
      .onBeforeHandle(({ request }) => localOnly(request, devOrigin))

      // Sources
      .get('/api/repos/sources', () =>
        reply(
          'repos.sources',
          catalog.list().map(sources => ({ sources }))
        )
      )
      .post(
        '/api/repos/local',
        async ({ server, request }) => {
          server?.timeout(request, 0);
          const body = await readBody<{ path: string }>('repos.local', request);
          if (body.isErr()) return body.error;
          return reply('repos.local', await catalog.add({ kind: 'local', path: body.value.path }));
        },
        { parse: 'none' }
      )
      .post(
        '/api/repos/from-url',
        async ({ server, request }) => {
          server?.timeout(request, 0);
          const body = await readBody<{ ownerRepo: string; ref?: string }>(
            'repos.fromUrl',
            request
          );
          if (body.isErr()) return body.error;
          return reply(
            'repos.fromUrl',
            await catalog.add({
              kind: 'github',
              repo: body.value.ownerRepo,
              ref: body.value.ref ?? 'HEAD',
            })
          );
        },
        { parse: 'none' }
      )
      .get('/api/repos/:id/tree', async ({ params, query, server, request }) => {
        server?.timeout(request, 0);
        return reply('repos.tree', await catalog.tree(params.id, query));
      })

      // The run
      .post(
        '/api/merge',
        async ({ server, request }) => {
          const parsed = mergeRunRequestSchema.safeParse(await request.json().catch(() => null));
          if (!parsed.success)
            return refuse('A merge requires two sources and their selected files.', 422);
          const { sourceA, sourceB, selectionA, selectionB } = parsed.data;
          const prompt = parsed.data.prompt?.trim();
          if (
            !sourceA ||
            !sourceB ||
            !selectionA.length ||
            !selectionB.length ||
            selectionA.length + selectionB.length > MAX_SELECTION
          ) {
            return refuse(
              `Choose two sources and at least one file from each, up to ${MAX_SELECTION} in total.`,
              422
            );
          }
          if (session.active)
            return refuse('A merge is already open. Finish or cancel it first.', 409);
          const first = selection(catalog, sourceA, selectionA);
          if (first.isErr()) return reply('merge.run', first);
          const second = selection(catalog, sourceB, selectionB);
          if (second.isErr()) return reply('merge.run', second);
          server?.timeout(request, 0);
          const started = await begin(
            { sourceA, sourceB, selectionA, selectionB, ...(prompt ? { prompt } : {}) },
            [first.value, second.value]
          );
          return reply(
            'merge.run',
            started.map(() => session.state()),
            409
          );
        },
        { parse: 'none' }
      )
      .get('/api/merge/current', () => reply('merge.current', ok(session.state())))
      .get('/api/merge/proposed-diff', () => {
        const proposal = session.proposal();
        return proposal
          ? reply('merge.proposedDiff', ok(proposal))
          : refuse('There is no proposal to show yet.', 404);
      })
      .get('/api/merge/file', async ({ query }) =>
        reply('merge.file', await session.file(query['path'] ?? ''), 404)
      )
      .post(
        '/api/merge/revise',
        async ({ request }) => {
          const parsed = mergeReviseRequestSchema.safeParse(await request.json().catch(() => null));
          if (!parsed.success) return refuse('Send feedback, files to drop, or both.', 422);
          const { feedback, exclude } = parsed.data;
          return reply(
            'merge.revise',
            session
              .revise({
                ...(feedback !== undefined ? { feedback } : {}),
                ...(exclude !== undefined ? { exclude } : {}),
              })
              .map(() => session.state()),
            409
          );
        },
        { parse: 'none' }
      )
      .post(
        '/api/merge/cancel',
        async ({ server, request }) => {
          server?.timeout(request, 0);
          return reply('merge.cancel', ok({ cancelled: await session.cancel() }));
        },
        { parse: 'none' }
      )
      .post(
        '/api/merge/approve',
        async ({ server, request }) => {
          server?.timeout(request, 0);
          const body = await readBody<{ exclude: string[] }>('merge.approve', request);
          if (body.isErr()) return body.error;
          // What is published must be exactly what was checked.
          if (body.value.exclude.length > 0)
            return refuse('Drop files with a revision first, so the result is checked again.', 409);
          const approved = session.approve();
          if (approved.isErr()) return reply('merge.approve', approved, 409);
          return reply('merge.approve', await approved.value, 409);
        },
        { parse: 'none' }
      )
      .post(
        '/api/merge/reject',
        async ({ server, request }) => {
          server?.timeout(request, 0);
          const body = await readBody<{ reason: string }>('merge.reject', request);
          if (body.isErr()) return body.error;
          const rejected = await session.reject(body.value.reason);
          return reply(
            'merge.reject',
            rejected.map(() => ({ rejected: true })),
            409
          );
        },
        { parse: 'none' }
      )

      // Evidence from the open run
      .get('/api/deps/report', () => reply('deps.report', ok(session.evidence.deps ?? null)))
      .post(
        '/api/deps/resolve',
        async ({ request }) => {
          const body = await readBody<{ pkg: string; resolution: string }>('deps.resolve', request);
          if (body.isErr()) return body.error;
          const { pkg, resolution } = body.value;
          const report = session.evidence.deps;
          if (!report?.conflicts.some(conflict => conflict.package === pkg))
            return refuse(`${pkg} is not a conflict in the current run.`, 422);
          const range = validRange(resolution);
          if (range.isErr()) return refuse(`${resolution} is not a valid version range.`, 422);
          const saved = saveDepResolutions(opts.store, readDepResolutions(opts.store), [
            { package: pkg, resolution },
          ]);
          if (saved.isErr()) return reply('deps.resolve', saved);
          const next = stampResolvedConflicts(report, new Map([[pkg, resolution]]));
          session.amend(evidence => ({ ...evidence, deps: next }));
          return reply('deps.resolve', ok(next));
        },
        { parse: 'none' }
      )
      .get('/api/licenses/report', () =>
        reply('licenses.report', ok(session.evidence.licenses ?? null))
      )
      .post(
        '/api/licenses/decide',
        async ({ request }) => {
          const body = await readBody<{ licenseId: string; verdict: 'allow' | 'deny' }>(
            'licenses.decide',
            request
          );
          if (body.isErr()) return body.error;
          const { licenseId, verdict } = body.value;
          const report = session.evidence.licenses;
          const entry = report?.unknown.find(row => `${row.package}@${row.version}` === licenseId);
          if (!report || !entry)
            return refuse(`${licenseId} is not waiting for a license decision.`, 422);
          const decision = { package: entry.package, version: entry.version, decision: verdict };
          const saved = saveLicenseDecisions(opts.store, readLicenseDecisions(opts.store), [
            decision,
          ]);
          if (saved.isErr()) return reply('licenses.decide', saved);
          const next = decideLicense(report, decision);
          session.amend(evidence => ({ ...evidence, licenses: next }));
          return reply('licenses.decide', ok(next));
        },
        { parse: 'none' }
      )
      .get('/api/provenance', () =>
        reply(
          'provenance.report',
          ok(
            session.evidence.provenance
              ? { map: provenanceMap(session), credits: credits(session), sbom: sbom(session) }
              : null
          )
        )
      )
      .get('/api/provenance/map', () => reply('provenance.map', ok(provenanceMap(session))))
      .get('/api/provenance/credits', () => reply('provenance.credits', ok(credits(session))))
      .get('/api/provenance/sbom', () => reply('provenance.sbom', ok(sbom(session))))
      .get('/api/sandbox/capabilities', async () =>
        reply('sandbox.capabilities', ok(await sandboxCapabilities()))
      )
      .get('/api/sandbox/:jobId', async ({ params }) => {
        const saved = await session.saved(params.jobId);
        return saved?.evidence.sandbox
          ? reply('sandbox.result', ok({ jobId: params.jobId, ...saved.evidence.sandbox }))
          : refuse('No sandbox check was recorded for this run.', 404);
      })

      // History
      .get('/api/jobs/:jobId', async ({ params }) => {
        const job = await findJob(params.jobId);
        const summary = job && summarizeJob(job);
        if (!summary) return refuse('That run is not in the history.', 404);
        const saved = await session.saved(params.jobId);
        return reply('jobs.detail', ok({ summary, ...(saved ? { extras: { ...saved } } : {}) }));
      })
      .post(
        '/api/jobs/:jobId/rerun',
        async ({ params, server, request }) => {
          const body = await readBody<{ jobId: string }>('jobs.rerun', request);
          if (body.isErr()) return body.error;
          if (session.active)
            return refuse('A merge is already open. Finish or cancel it first.', 409);
          const job = await findJob(params.jobId);
          if (!job) return refuse('That run is not in the history.', 404);
          const sources = recordedSources(job);
          if (!sources) return refuse('That run does not say which files it used.', 422);
          const before = (await session.saved(params.jobId))?.state.request;
          const prompt = job.ctx['prompt'];
          server?.timeout(request, 0);
          const started = await begin(
            {
              ...(before?.sourceA !== undefined ? { sourceA: before.sourceA } : {}),
              ...(before?.sourceB !== undefined ? { sourceB: before.sourceB } : {}),
              selectionA: sources[0]?.paths ?? [],
              selectionB: sources[1]?.paths ?? [],
              ...(typeof prompt === 'string' ? { prompt } : {}),
            },
            sources
          );
          if (started.isErr()) return reply('jobs.rerun', started, 409);
          const next = started.value === undefined ? undefined : await findJob(started.value);
          const summary = next && summarizeJob(next);
          return summary
            ? reply('jobs.rerun', ok(summary))
            : refuse(session.state().error?.message ?? 'The run could not be recorded.', 500);
        },
        { parse: 'none' }
      )

      // Session file
      .get('/api/session/export', () => {
        const { request } = session.state();
        const record = (id: string | undefined): SourceRecord[] =>
          catalog
            .list()
            .unwrapOr([])
            .filter(source => source.id === id);
        return reply(
          'session.export',
          ok({
            version: 1 as const,
            exportedAt: new Date().toISOString(),
            sources: { A: record(request?.sourceA), B: record(request?.sourceB) },
            selection: {
              A: [...(request?.selectionA ?? [])],
              B: [...(request?.selectionB ?? [])],
            },
            resolutions: Object.fromEntries(
              readDepResolutions(opts.store).map(entry => [entry.package, entry.resolution])
            ),
            licenseDecisions: Object.fromEntries(
              readLicenseDecisions(opts.store).map(entry => [
                `${entry.package}@${entry.version}`,
                entry.decision,
              ])
            ),
          })
        );
      })
      .post(
        '/api/session/import',
        async ({ server, request }) => {
          server?.timeout(request, 0);
          const body = await readBody<SessionBundle>('session.import', request);
          if (body.isErr()) return body.error;
          return reply('session.import', await restore(body.value));
        },
        { parse: 'none' }
      )

      // Settings
      .get('/api/settings', () => reply('settings.get', readSettings(settings)))
      .patch(
        '/api/settings',
        async ({ request }) => {
          const parsed = settingsPatchSchema.safeParse(await request.json().catch(() => null));
          if (!parsed.success)
            return refuse(parsed.error.issues[0]?.message ?? 'Those settings are not valid.', 422);
          return reply('settings.patch', patchSettings(settings, parsed.data as SettingsPatch));
        },
        { parse: 'none' }
      )
  );
}
