// P-193 — `stitch serve`: start the local HTTP/WS server (P-043 Elysia) that
// hosts the REST + WS API and, when built, the web UI (P-235).
//
// THIN ORCHESTRATION, like `merge.ts`: the app itself lives in `server/app.ts`;
// this file validates the port, opens the P-187 audit database, listens, wires
// SIGINT, and prints the URL. Everything environmental is injected so every
// mandated behaviour is testable under vitest's Node runtime (Elysia's
// WebStandard adapter cannot `.listen()` there — see the P-043 note in
// `src/serve.test.ts`; the shipped path runs on Bun, the TECH_STACK runtime).
//
// ON THE PORT AND "FROM CONFIG": the phase's context says the port comes from
// config (default 3434), but `ConfigSchema` has NO server/host/port section
// (grepped, ADR-078); a config key is never invented here. The port therefore
// comes from `--port` (default 3434) until a config section owns it.
//
// ON `FLUSH AUDIT` (SIGINT): P-187's `ProvenanceAudit` appends to SQLite
// synchronously — there is no buffer to flush, and `AUDIT_ACTIONS` has no
// 'serve' action to invent a record for. The flush IS the clean close of the
// `stitch.db` handle (WAL checkpoint on close), after the server has stopped.

import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { err, ok, type Result } from 'neverthrow';
import {
  JobQueue,
  openSqlite,
  STITCH_DB_FILENAME,
  sweepStale,
  type SqliteHandle,
  type StitchError,
} from '@repo-stitcher/core';
import type { GlobalOptions } from '../globals.js';
import { DEFAULT_SERVE_HOST, DEFAULT_SERVE_PORT, createApp } from '../server/app.js';
import { buildHashOf } from '../server/static.js';
import { readJobHistory } from '../server/job-history.js';
import type { BrowserWorkspaceOptions } from '../server/browser-workspace.js';
import { loadConfig, openStore } from '../config.js';
import { describePerf, parsePerfFlags, type PerfConfig, type PerfFlagsInput } from '../flags.js';

/** What the command accepts, on top of the globals. */
export interface ServeOptions extends GlobalOptions {
  /** `--host <host>`: bind address. Default `127.0.0.1`. */
  host?: string;
  /** `--port <port>`: HTTP port. Commander hands a string; must be integer 1-65535. */
  port?: number | string;
  /** `--no-web` (commander sets this to `false`): skip the web UI; keep /health, /api, /ws. */
  web?: boolean;
  resume?: boolean;
  // P-204 perf flags — parsed and reported, since the app itself (P-043/P-193)
  // has no knobs to thread into yet.
  /** `--jobs <n>`: parallel sandbox/build jobs. */
  jobs?: number | string;
  /** `--memory <mb>`: sandbox/agent memory cap. */
  memory?: number | string;
  /** `--timeout <s>`: whole-operation cap, 0 = unlimited. */
  timeout?: number | string;
  /** `--max-files <n>`: selection file-count cap. */
  maxFiles?: number | string;
  /** `--max-size <mb>`: selection byte cap. */
  maxSize?: number | string;
  /** `--concurrency <n>`: AI/dependency async-concurrency. */
  concurrency?: number | string;
}

/** What the command reports once the server is listening. */
export interface ServeOutcome {
  /** The URL the user opens. */
  url: string;
}

/** Everything environmental, injected (mirrors `MergeDeps`). */
export interface ServeDeps {
  /** Where the URL report goes. Default: stdout. */
  write?: (line: string) => void;
  /**
   * Probe that the host:port is free BEFORE opening anything.
   * Default: a throwaway `node:net` bind.
   */
  probePort?: (host: string, port: number) => Promise<Result<void, StitchError>>;
  /**
   * Open the P-187 audit store; its `close()` IS the shutdown flush.
   * Default: core's `openSqlite` on `<cwd>/stitch.db`. Query-capable handles
   * supply the job history and startup recovery reads.
   */
  openAuditDb?: (
    filePath: string
  ) => Promise<
    Result<Pick<SqliteHandle, 'close'> & Partial<Pick<SqliteHandle, 'exec' | 'query'>>, StitchError>
  >;
  /** Register the SIGINT handler. Default: `process.once`. */
  registerSignal?: (handler: () => void) => void;
  /**
   * Bind and keep listening. Default: `app.listen({ hostname, port })` on the
   * Bun runtime. Tests inject a stand-in, because vitest's Node runtime cannot
   * listen (see the P-043 note in `src/serve.test.ts`).
   */
  runListen?: () => void | Promise<void>;
}

/**
 * Build the SIGINT shutdown: stop the server, THEN close the audit store
 * (WAL flush), then report — and drop any second invocation silently.
 */
export function createShutdown(halt: {
  stop: () => unknown;
  closeAudit: () => void;
  write?: (line: string) => void;
}): () => Promise<void> {
  let done = false;
  return async (): Promise<void> => {
    if (done) return;
    done = true;
    // Graceful stop (no `closeActiveConnections`): inflight responses finish.
    try {
      await Promise.resolve(halt.stop());
    } finally {
      halt.closeAudit();
    }
    halt.write?.('stitch serve stopped. (SIGINT)');
  };
}

/** Default port probe: bind a throwaway server; free ⇒ closed, busy ⇒ refused. */
function probePortDefault(host: string, port: number): Promise<Result<void, StitchError>> {
  return new Promise(settle => {
    const server = net.createServer();
    const detail = (cause: unknown): string =>
      cause instanceof Error ? cause.message : String(cause);
    server.once('error', (cause: unknown) => {
      const busy = (cause as { code?: unknown }).code === 'EADDRINUSE';
      server.close();
      settle(
        err({
          code: 'INTERNAL',
          message: busy
            ? `serve: port ${port} on ${host} is already in use`
            : `serve: cannot probe ${host}:${port}: ${detail(cause)}`,
        })
      );
    });
    server.once('listening', () => server.close(() => settle(ok(undefined))));
    try {
      server.listen(port, host);
    } catch (cause: unknown) {
      server.close();
      settle(err({ code: 'INTERNAL', message: `serve: probe failed: ${detail(cause)}` }));
    }
  });
}

function webDistPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const sourceLayout = resolve(here, '../../../web/dist');
  const bundleLayout = resolve(here, '../../web/dist');
  const bundled = resolve(here, 'web');
  return (
    [bundled, sourceLayout, bundleLayout].find(path => existsSync(join(path, 'index.html'))) ??
    sourceLayout
  );
}

/**
 * Start the server.
 *
 * Order: normalize port → probe → open audit → build app → listen → register
 * SIGINT → report. A busy port is refused BEFORE anything is opened, so a
 * double-`serve` costs nothing.
 */
export async function serve(
  opts: ServeOptions,
  deps: ServeDeps = {}
): Promise<Result<ServeOutcome, StitchError>> {
  const write = deps.write ?? ((line: string): void => void process.stdout.write(`${line}\n`));
  const probePort = deps.probePort ?? probePortDefault;
  const openAuditDb = deps.openAuditDb ?? (async filePath => openSqlite(filePath));

  const host = opts.host ?? DEFAULT_SERVE_HOST;

  // Commander hands `--port` as a string; `Number('')` unfolding to 0 is
  // rejected by the range check below.
  const port = opts.port === undefined ? DEFAULT_SERVE_PORT : Number(opts.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return err({
      code: 'CONFIG_ERROR',
      field: 'port',
      message: `serve: --port must be an integer between 1 and 65535, got ${JSON.stringify(opts.port ?? null)}`,
    });
  }

  const free = await probePort(host, port);
  if (free.isErr()) return err(free.error);

  // P-204: validate any perf flags BEFORE anything is opened, and report the
  // effective values with the startup lines. Flags absent → nothing reported.
  const raw: PerfFlagsInput = {
    jobs: opts.jobs,
    memory: opts.memory,
    timeout: opts.timeout,
    maxFiles: opts.maxFiles,
    maxSize: opts.maxSize,
    concurrency: opts.concurrency,
  };
  let perf: PerfConfig | undefined;
  if (Object.values(raw).some(value => value !== undefined)) {
    const parsed = parsePerfFlags(raw);
    if (parsed.isErr()) return err(parsed.error);
    perf = parsed.value;
  }

  const cwd = opts.cwd === undefined ? process.cwd() : resolve(opts.cwd);
  const audit = await openAuditDb(join(cwd, STITCH_DB_FILENAME));
  if (audit.isErr()) return err(audit.error);
  const database = audit.value;
  const jobs =
    database.exec && database.query
      ? new JobQueue({
          db: {
            close: database.close.bind(database),
            exec: database.exec.bind(database),
            query: database.query.bind(database),
          },
        })
      : undefined;
  if (jobs !== undefined && opts.resume !== false) {
    const recovered = await sweepStale(jobs, { owner: 'stitch serve' });
    if (recovered.isErr()) {
      database.close();
      return err(recovered.error);
    }
  }

  let closeWorkspace = async (): Promise<void> => undefined;
  let browserWorkspace: BrowserWorkspaceOptions | undefined;
  if (jobs !== undefined) {
    const config = loadConfig({ cwd, ...(opts.configPath ? { config: opts.configPath } : {}) });
    const store = openStore();
    if (config.isErr() || store.isErr()) {
      database.close();
      if (config.isErr()) return err(config.error);
      if (store.isErr()) return err(store.error);
    } else {
      const token = config.value.github.token;
      browserWorkspace = {
        globals: { ...opts, cwd },
        store: store.value,
        jobs,
        onReady: close => {
          closeWorkspace = close;
        },
        ...(token ? { token } : {}),
        ...(perf === undefined ? {} : { perf }),
      };
    }
  }

  const webDist = opts.web === false ? undefined : webDistPath();
  // P-235: the identity of the web build this process serves — printed at
  // boot so the user knows which build they are looking at.
  const webBuild = webDist === undefined ? undefined : buildHashOf(webDist);
  const app = createApp({
    ...(webDist === undefined ? {} : { webDist }),
    ...(jobs === undefined ? {} : { data: { jobs: () => readJobHistory(jobs) } }),
    ...(browserWorkspace === undefined ? {} : { browserWorkspace }),
  });

  const stop = createShutdown({
    // Cancel the open run first: its staged files must not outlive the server.
    stop: async () => {
      await closeWorkspace();
      await app.stop();
    },
    closeAudit: () => audit.value.close(),
    write,
  });

  const runListen = deps.runListen ?? (() => app.listen({ hostname: host, port }));
  try {
    await runListen();
  } catch (cause: unknown) {
    audit.value.close();
    const detail = cause instanceof Error ? cause.message : String(cause);
    return err({
      code: 'INTERNAL',
      message: `serve: listening failed: ${detail}`,
    });
  }

  const register =
    deps.registerSignal ?? ((handler: () => void) => void process.once('SIGINT', handler));
  register(stop);

  const url = `http://${host}:${port}`;
  write(`stitch serve on ${url}`);
  write('  /health  /api/*  /ws    (Ctrl-C to stop)');
  // P-235: which web build is being served (or how to make one).
  if (webBuild !== undefined) {
    write(
      webBuild === 'none'
        ? '  no web build found - run: bun --filter @repo-stitcher/web run build'
        : `  web build ${webBuild}`
    );
  }
  // P-204: the effective perf values, so the user sees what was applied.
  if (perf !== undefined) write(`  ${describePerf(perf)}`);
  return ok({ url });
}
