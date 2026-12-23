// P-168 — Sandbox: Docker client.
//
// The container-lifecycle wrapper the rest of the Sandbox epic builds on
// (P-169 images, P-170 install, P-171 build, P-172 test, P-173 capture,
// P-174 limits, P-177 cleanup). `dockerode` (P-029) is the transport; this
// module is the thin, testable surface over it, so no other phase talks to
// `dockerode` directly and every container operation is exercised in unit
// tests with an injected fake.
//
// Design points that matter:
//
// - **Injected instance, not a module-global.** The constructor takes a
//   `DockerLike`; `SandboxClient.create()` builds a real one via the P-067
//   `createDockerClient` factory. Tests pass a fake — no daemon, no Docker.
//   The seam is a NARROW structural interface (the `DockerPingable` precedent
//   in `docker.ts`), so a fake is a few lines rather than a `dockerode` mock,
//   and the real `Docker` satisfies it structurally.
// - **Availability NEVER throws.** `isAvailable()` delegates to the P-067
//   `pingDocker` probe and returns a boolean; `false` is the expected state
//   that drives the P-175 GH Actions fallback, not an error.
// - **Cleanup is structural.** `run()` removes its container in a `finally`,
//   so a timeout, an abort, a start failure, or a log failure all still leave
//   no container behind. `rm()` never throws (cleanup is best-effort by
//   contract) — it is the last thing that should be able to fail a job.
// - **Logs are demultiplexed and bounded.** Docker multiplexes stdout/stderr
//   into one stream with 8-byte frame headers when TTY is off; `demuxDockerLogs`
//   splits them, falls back to "everything is stdout" for a raw/TTY stream, and
//   keeps at most `maxLogLines` per stream so a chatty build cannot exhaust
//   memory (the phase handoff's explicit requirement).
// - **Network is denied by default.** Only `spec.networkDisabled: false` opts
//   into online execution, and a client-wide deny still overrides that opt-in.

import { ok, err, type Result } from 'neverthrow';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, unlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type Docker from 'dockerode';
import { type StitchError } from '../result/index.js';
import { createDockerClient, pingDocker, type DockerClientOptions } from './docker.js';
import { safeEnvPlan, scrubSecrets, type EnvPolicy } from './secrets.js';
import { DEFAULT_LIMITS, type LimitsConfig } from './limits.js';
import { collectDockerLogs, DockerLogTail } from './logs.js';

/** How many log lines per stream are kept (the phase handoff's bound). */
export const MAX_CONTAINER_LOG_LINES = 500;

/** Default wall-clock budget for one container run. */
export const DEFAULT_RUN_TIMEOUT_MS = 600_000;
export const DEFAULT_MAX_CAPTURE_BYTES = 100 * 1024 * 1024;

class ArtifactLimitError extends Error {
  constructor(
    readonly bytes: number,
    readonly limitBytes: number
  ) {
    super(`artifact exceeded ${limitBytes} bytes`);
  }
}

// ---------------------------------------------------------------------------
// Narrow structural dockerode seam (real client satisfies it; tests fake it)
// ---------------------------------------------------------------------------

/** `HostConfig` fields this client sets. */
export interface HostConfigLike {
  Binds?: string[];
  Memory?: number;
  NanoCpus?: number;
  NetworkMode?: string;
  ReadonlyRootfs?: boolean;
  CapDrop?: string[];
  CapAdd?: string[];
  SecurityOpt?: string[];
  Tmpfs?: Record<string, string>;
}

/**
 * The `createContainer` options this client builds.
 *
 * Aliased to dockerode's own `ContainerCreateOptions` rather than a narrowed
 * shape: a narrow required-`Image` interface makes an overloaded
 * `Docker.createContainer` assignment fail on arity, and the real type is
 * already all-optional, so a structural supertype is both looser where it
 * must be and honest about the wire contract.
 */
export type ContainerCreateOptionsLike = Docker.ContainerCreateOptions;

/** The `buildImage` options this client sets (dockerode's `ImageBuildOptions`). */
export interface ImageBuildOptionsLike {
  /** The tag to produce (`-t`). */
  t?: string;
  /** Dockerfile path (`-f`), absolute or relative to the context. */
  dockerfile?: string;
  /** `--build-arg` values. */
  buildargs?: Record<string, string>;
}

/** The container operations the client uses. */
export interface ContainerLike {
  /** The daemon-side id, when the handle exposes one (used in errors). */
  readonly id?: string;
  start(): Promise<unknown>;
  wait(options?: {
    condition?: 'not-running' | 'next-exit' | 'removed';
    abortSignal?: AbortSignal;
  }): Promise<unknown>;
  logs(options?: {
    stdout?: boolean;
    stderr?: boolean;
    follow?: boolean;
  }): Promise<Buffer | string | NodeJS.ReadableStream>;
  remove(options?: { force?: boolean; v?: boolean }): Promise<unknown>;
  stats(options?: { stream?: false }): Promise<unknown>;
  inspect(): Promise<unknown>;
  getArchive(options?: { path: string }): Promise<NodeJS.ReadableStream>;
  /** The raw multiplexed log stream (P-173), for a live capture. */
  followLogs(): Promise<NodeJS.ReadableStream>;
}

/** The dockerode surface the client uses. */
export interface DockerLike {
  ping(): Promise<unknown>;
  pull(repoTag: string, options?: { platform?: string }): Promise<unknown>;
  buildImage(
    file: string | NodeJS.ReadableStream,
    options: ImageBuildOptionsLike
  ): Promise<unknown>;
  createContainer(options: ContainerCreateOptionsLike): Promise<ContainerLike>;
  getContainer(id: string): ContainerLike;
  /** P-177: cleanup handles. */
  getImage(name: string): ImageLike;
  getVolume(name: string): VolumeLike;
  getNetwork(id: string): NetworkLike;
  pruneImages(): Promise<unknown>;
}

/** P-177: an image handle (only `remove` is used). */
export interface ImageLike {
  remove(options?: { force?: boolean }): Promise<unknown>;
}

/** P-177: a volume handle. */
export interface VolumeLike {
  remove(options?: { force?: boolean }): Promise<unknown>;
}

/** P-177: a network handle. */
export interface NetworkLike {
  remove(): Promise<unknown>;
}

function adaptImage(image: Docker.Image): ImageLike {
  return { remove: options => image.remove(options ?? {}) };
}

function adaptVolume(volume: Docker.Volume): VolumeLike {
  return { remove: options => volume.remove(options ?? {}) };
}

function adaptNetwork(network: Docker.Network): NetworkLike {
  return { remove: () => network.remove() };
}

/**
 * Adapt a real `Docker` / `Container` to the narrow seams.
 *
 * Needed because dockerode declares `createContainer`, `wait`, `logs`,
 * `remove` and `stats` as OVERLOAD SETS (`(options, callback)` + `(options)`),
 * and TypeScript checks a single-signature target against the first overload
 * only — so assigning the instance directly fails with `Expected 2 or more
 * arguments, but got 1`. Naming each member explicitly sidesteps the
 * structural-overload comparison entirely, with no cast, and records exactly
 * which dockerode calls this client is allowed to make.
 */
function adaptContainer(container: Docker.Container): ContainerLike {
  return {
    id: container.id,
    start: () => container.start(),
    wait: options => container.wait(options ?? {}),
    logs: options => container.logs({ ...options, follow: true }),
    remove: options => container.remove(options ?? {}),
    stats: options => container.stats(options ?? {}),
    inspect: () => container.inspect(),
    getArchive: options => container.getArchive(options ?? {}),
    followLogs: () => container.logs({ stdout: true, stderr: true, follow: true }),
  };
}

function adaptDocker(docker: Docker): DockerLike {
  return {
    ping: () => docker.ping(),
    pull: (repoTag, options) => docker.pull(repoTag, options ?? {}),
    buildImage: (file, options) => docker.buildImage(file, options),
    createContainer: async options => adaptContainer(await docker.createContainer(options)),
    getContainer: id => adaptContainer(docker.getContainer(id)),
    getImage: name => adaptImage(docker.getImage(name)),
    getVolume: name => adaptVolume(docker.getVolume(name)),
    getNetwork: id => adaptNetwork(docker.getNetwork(id)),
    pruneImages: () => docker.pruneImages(),
  };
}

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

/** What to run. Verbatim from the phase spec (PHASES_DETAILED.md:8502). */
export interface ContainerSpec {
  image: string;
  workingDir: string;
  bindMounts?: { host: string; container: string }[];
  /** Only the separate dependency-install phase needs a writable image layer. */
  readOnlyRootfs?: boolean;
  env?: Record<string, string>;
  cmd?: string[];
  memory?: number;
  cpus?: number;
  networkDisabled?: boolean;
}

/** What a finished container reports. */
export interface ContainerRun {
  exitCode: number;
  /** Newest stdout: line cap, 1 MiB total, 16 KiB per line. */
  stdout: string[];
  /** Newest stderr: line cap, 1 MiB total, 16 KiB per line. */
  stderr: string[];
  durationMs: number;
  /** Host archive path, when `RunOptions.capture` succeeded. */
  capturedArchive?: string;
}

/** A point-in-time resource sample (P-173 capture / P-174 limits). */
export interface SandboxStats {
  /** CPU utilisation as a percentage (0 when the daemon reports nothing). */
  cpuPercent: number;
  /** Bytes of memory in use (0 when unknown). */
  memoryUsage: number;
  /** Bytes of the memory limit (0 when unknown). */
  memoryLimit: number;
}

/** Options for {@link SandboxClient.pull}. */
export interface PullOptions {
  /** Pull the image for a specific platform (e.g. `linux/amd64`). */
  platform?: string;
  /** Streaming-progress hook; receives raw pull chunks. */
  onProgress?: (chunk: string) => void;
}

/** Options for {@link SandboxClient.buildImage}. */
export interface BuildImageOptions {
  /** Build context: a path to a tar archive, or a readable stream. */
  context: string | NodeJS.ReadableStream;
  /** The tag to produce (e.g. `stitch-node:eph-1a2b3c`). */
  tag: string;
  /** Dockerfile path (`-f`), absolute or relative to the context. */
  dockerfile?: string;
  /** `--build-arg` values. */
  buildArgs?: Record<string, string>;
  /** Streaming-progress hook; receives raw build chunks. */
  onProgress?: (chunk: string) => void;
}

/** Options for {@link SandboxClient.run}. */
export interface RunOptions {
  /** Wall-clock budget. Default {@link DEFAULT_RUN_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Abort signal; aborting kills and removes the container. */
  signal?: AbortSignal;
  /**
   * Copy a container path out to the host before the container is removed.
   *
   * P-171 needs build artifacts, and P-168's `run` removes its container in a
   * `finally` — so the copy must happen INSIDE the container's lifetime, which
   * is what this requests. A failed capture never fails the run (the command
   * ran); the absence is reported by an undefined `capturedArchive`.
   */
  capture?: { containerPath: string; hostDir: string; maxBytes?: number };
  /**
   * P-173: receive the container's output lines.
   *
   * Delivered from the collected log buffer when the run settles (the entries
   * the client already reads), so a capture sink sees the same bytes without a
   * second reader racing the daemon. Callers that want lines as they are
   * emitted use {@link SandboxClient.followLogs} instead.
   */
  onLog?: (line: string) => void;
}

/** Construction options for {@link SandboxClient}. */
export interface SandboxClientOptions {
  /** The dockerode instance (or a fake). Required — never a hidden global. */
  docker: DockerLike;
  /** Resolved memory/CPU config; explicit per-spec resource limits take precedence. */
  limits?: Pick<LimitsConfig, 'memMb' | 'cpuCount'>;
  /**
   * Whether containers may reach the network. `false` forces
   * `NetworkMode: 'none'`. Otherwise only an explicit per-run opt-in is online.
   */
  networkAllowed?: boolean;
  /** Per-stream log-line cap. Default {@link MAX_CONTAINER_LOG_LINES}. */
  maxLogLines?: number;
  /**
   * P-179: how environment variables are treated before a container sees them.
   * Default `'block'` — every secret-keyed variable is removed. There is no
   * "pass through" value, because host env is never passed wholesale.
   */
  envPolicy?: EnvPolicy;
  /** P-179: `config.sandbox.allowedEnv` — the `allow-list` policy's key set. */
  allowedEnv?: readonly string[];
}

/** Options for {@link SandboxClient.create}: a real dockerode client + policy. */
export interface SandboxClientFactoryOptions extends DockerClientOptions {
  limits?: Pick<LimitsConfig, 'memMb' | 'cpuCount'>;
  networkAllowed?: boolean;
  maxLogLines?: number;
  /** P-179: the environment policy. Default `'block'`. */
  envPolicy?: EnvPolicy;
  /** P-179: the `allow-list` policy's key set. */
  allowedEnv?: readonly string[];
  /** Platform for the daemon's own image pulls (rarely needed). */
  platform?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function detailOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Is a value a Node readable stream (a real pull returns one)? */
function isReadableStream(value: unknown): value is NodeJS.ReadableStream {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { on?: unknown }).on === 'function'
  );
}

/**
 * Split a Docker multiplexed log buffer into stdout/stderr lines.
 *
 * Frame format (TTY off): `[stream(1), 0, 0, 0, size(4 BE)]` + `size` payload
 * bytes, where stream `1` is stdout and `2` is stderr. A buffer that does not
 * begin with a valid frame (a TTY/raw stream) is treated as all-stdout rather
 * than being dropped — an unparseable stream must still yield the logs.
 * Blank lines are dropped and each stream keeps its newest `maxLines`.
 */
export function demuxDockerLogs(
  buffer: Buffer,
  maxLines: number = MAX_CONTAINER_LOG_LINES
): { stdout: string[]; stderr: string[] } {
  const tail = new DockerLogTail(Math.max(0, maxLines));
  tail.append(buffer);
  return tail.finish();
}

/** Read a nested number out of an unknown stats blob. */
function numberAt(root: unknown, path: readonly string[]): number {
  let node: unknown = root;
  for (const key of path) {
    if (typeof node !== 'object' || node === null) return 0;
    node = (node as Record<string, unknown>)[key];
  }
  return typeof node === 'number' && Number.isFinite(node) ? node : 0;
}

/** Shape a dockerode stats blob into the small public verdict. */
function shapeStats(raw: unknown): SandboxStats {
  const cpuTotal = numberAt(raw, ['cpu_stats', 'cpu_usage', 'total_usage']);
  const systemTotal = numberAt(raw, ['cpu_stats', 'system_cpu_usage']);
  const preCpu = numberAt(raw, ['precpu_stats', 'cpu_usage', 'total_usage']);
  const preSystem = numberAt(raw, ['precpu_stats', 'system_cpu_usage']);
  const onlineCpus = numberAt(raw, ['cpu_stats', 'online_cpus']) || 1;
  const cpuDelta = cpuTotal - preCpu;
  const systemDelta = systemTotal - preSystem;
  const cpuPercent =
    cpuDelta > 0 && systemDelta > 0 ? (cpuDelta / systemDelta) * onlineCpus * 100 : 0;
  return {
    cpuPercent: Math.round(cpuPercent * 100) / 100,
    memoryUsage: numberAt(raw, ['memory_stats', 'usage']),
    memoryLimit: numberAt(raw, ['memory_stats', 'limit']),
  };
}

function containerIdOf(container: ContainerLike): string | undefined {
  const raw = container.id;
  return typeof raw === 'string' && raw !== '' ? raw : undefined;
}

// ---------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------

/**
 * A thin, testable wrapper over the container lifecycle.
 *
 * Construct with an injected dockerode instance, or use
 * {@link SandboxClient.create} to build a real one.
 */
export class SandboxClient {
  readonly #docker: DockerLike;
  readonly #networkAllowed: boolean;
  readonly #maxLogLines: number;
  readonly #envPolicy: EnvPolicy;
  readonly #allowedEnv: readonly string[];
  readonly #limits: Pick<LimitsConfig, 'memMb' | 'cpuCount'>;

  constructor(options: SandboxClientOptions) {
    this.#docker = options.docker;
    this.#limits = options.limits ?? DEFAULT_LIMITS;
    this.#networkAllowed = options.networkAllowed ?? true;
    this.#maxLogLines = Math.max(1, options.maxLogLines ?? MAX_CONTAINER_LOG_LINES);
    this.#envPolicy = options.envPolicy ?? 'block';
    this.#allowedEnv = options.allowedEnv ?? [];
  }

  /**
   * Build a client over a real dockerode instance.
   *
   * Returns `err` only when construction itself fails (the P-067 factory's
   * `INTERNAL`); it never pings, so it cannot fail for daemon reasons.
   */
  static create(options: SandboxClientFactoryOptions = {}): Result<SandboxClient, StitchError> {
    const created = createDockerClient(options);
    if (created.isErr()) return err(created.error);
    return ok(
      new SandboxClient({
        docker: adaptDocker(created.value.docker),
        ...(options.limits !== undefined ? { limits: options.limits } : {}),
        ...(options.networkAllowed !== undefined ? { networkAllowed: options.networkAllowed } : {}),
        ...(options.maxLogLines !== undefined ? { maxLogLines: options.maxLogLines } : {}),
        ...(options.envPolicy !== undefined ? { envPolicy: options.envPolicy } : {}),
        ...(options.allowedEnv !== undefined ? { allowedEnv: options.allowedEnv } : {}),
      })
    );
  }

  /**
   * Can a container run right now?
   *
   * `false` covers every "no usable daemon" mode (missing socket, refused,
   * timed out, permission) and is an expected state that drives the P-175
   * fallback — this NEVER throws and never returns `err`.
   */
  async isAvailable(): Promise<boolean> {
    const reachability = await pingDocker(this.#docker);
    return reachability.isOk() && reachability.value.reachable;
  }

  /**
   * Pull an image, consuming the progress stream to completion.
   *
   * A `{"error": ...}` line inside the stream IS a failed pull even though the
   * HTTP call resolved, so the stream is drained and inspected; a rejection is
   * mapped directly. Both become `DOCKER_PULL_FAILED` with the image named.
   */
  async pull(image: string, opts: PullOptions = {}): Promise<Result<void, StitchError>> {
    if (image.trim() === '') {
      return err({ code: 'CONFIG_ERROR', field: 'image', message: 'pull: image is required' });
    }
    let stream: unknown;
    try {
      stream = await this.#docker.pull(
        image,
        opts.platform !== undefined ? { platform: opts.platform } : {}
      );
    } catch (cause: unknown) {
      return err({
        code: 'DOCKER_PULL_FAILED',
        image,
        message: `docker pull "${image}" failed: ${detailOf(cause)}`,
      });
    }
    // A fake may resolve nothing meaningful; a real daemon always returns a
    // stream. Only drain what is actually a stream.
    if (!isReadableStream(stream)) return ok(undefined);
    return this.#drainStream(
      stream,
      detail => ({
        code: 'DOCKER_PULL_FAILED',
        image,
        message: `docker pull "${image}" failed: ${detail}`,
      }),
      opts.onProgress
    );
  }

  /**
   * Build an image from a context, consuming the build stream to completion.
   *
   * `context` is dockerode's `file` argument — a path to a tar archive or a
   * readable stream; this client passes it through unchanged (shaping a real
   * build context is the pipeline's job, and no `tar` dependency is added for
   * it). A `{"error": ...}` line is a failed build even when the call resolved,
   * so the stream is drained and inspected. Both failures become
   * `DOCKER_BUILD_FAILED` naming the produced tag.
   */
  async buildImage(options: BuildImageOptions): Promise<Result<string, StitchError>> {
    if (options.tag.trim() === '') {
      return err({ code: 'CONFIG_ERROR', field: 'tag', message: 'buildImage: tag is required' });
    }
    let stream: unknown;
    try {
      stream = await this.#docker.buildImage(options.context, {
        t: options.tag,
        ...(options.dockerfile !== undefined ? { dockerfile: options.dockerfile } : {}),
        ...(options.buildArgs !== undefined ? { buildargs: options.buildArgs } : {}),
      });
    } catch (cause: unknown) {
      return err({
        code: 'DOCKER_BUILD_FAILED',
        image: options.tag,
        message: `docker build "${options.tag}" failed: ${detailOf(cause)}`,
      });
    }
    // A fake may resolve nothing meaningful; only drain a real stream.
    if (!isReadableStream(stream)) return ok(options.tag);
    const drained = await this.#drainStream(
      stream,
      detail => ({
        code: 'DOCKER_BUILD_FAILED',
        image: options.tag,
        message: `docker build "${options.tag}" failed: ${detail}`,
      }),
      options.onProgress
    );
    return drained.isErr() ? err(drained.error) : ok(options.tag);
  }

  /** Drain a pull/build stream; a stream-level `error` line is a failure. */
  #drainStream(
    stream: NodeJS.ReadableStream,
    makeError: (detail: string) => StitchError,
    onProgress?: (chunk: string) => void
  ): Promise<Result<void, StitchError>> {
    return new Promise<Result<void, StitchError>>(resolve => {
      let settled = false;
      let streamError: string | undefined;
      const finish = (outcome: Result<void, StitchError>): void => {
        if (settled) return;
        settled = true;
        resolve(outcome);
      };
      const onData = (chunk: unknown): void => {
        const text =
          typeof chunk === 'string'
            ? chunk
            : Buffer.isBuffer(chunk)
              ? chunk.toString('utf8')
              : String(chunk);
        onProgress?.(text);
        for (const line of text.split('\n')) {
          const trimmed = line.trim();
          if (trimmed === '') continue;
          try {
            const parsed = JSON.parse(trimmed) as {
              error?: unknown;
              errorDetail?: { message?: unknown };
            };
            const message = parsed.error ?? parsed.errorDetail?.message;
            if (typeof message === 'string' && message !== '') streamError = message;
          } catch {
            // Progress noise (plain-text layers) is not an error.
          }
        }
      };
      stream.on('data', onData);
      stream.on('error', (cause: unknown) => finish(err(makeError(detailOf(cause)))));
      stream.on('end', () =>
        finish(streamError === undefined ? ok(undefined) : err(makeError(streamError)))
      );
    });
  }

  /**
   * Create, start, wait for, log, and remove one container.
   *
   * The container is removed in a `finally`, so a start failure, a wait
   * rejection, a timeout, or an abort all still clean up. On timeout or abort
   * the returned error is `DOCKER_ERROR` / `ABORTED` respectively.
   */
  async run(
    spec: ContainerSpec,
    opts: RunOptions = {}
  ): Promise<Result<ContainerRun, StitchError>> {
    const invalid = validateSpec(spec);
    if (invalid.isErr()) return err(invalid.error);
    if (opts.signal?.aborted === true) {
      return err({ code: 'SANDBOX_ABORTED', message: 'sandbox run aborted before start' });
    }
    const timeoutMs = opts.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;

    // P-179: the container only ever sees the SANITISED environment. `spec.env`
    // is the caller's object, so a new spec is built rather than mutating it,
    // and the plan's value list is what scrubs the logs collected below. Host
    // `process.env` is never read here — `spec.env` is the only source.
    const plan = safeEnvPlan(spec.env ?? {}, this.#envPolicy, { allowedEnv: this.#allowedEnv });
    const safeSpec: ContainerSpec = spec.env === undefined ? spec : { ...spec, env: plan.env };

    let container: ContainerLike;
    try {
      container = await this.#docker.createContainer(this.#createOptions(safeSpec));
    } catch (cause: unknown) {
      return err({ code: 'DOCKER_ERROR', message: `createContainer failed: ${detailOf(cause)}` });
    }
    const containerId = containerIdOf(container);

    const startedAt = Date.now();
    try {
      try {
        await container.start();
      } catch (cause: unknown) {
        return err({
          code: 'DOCKER_ERROR',
          ...(containerId !== undefined ? { containerId } : {}),
          message: `container start failed: ${detailOf(cause)}`,
        });
      }

      const waited = await this.#waitForExit(container, containerId, timeoutMs, opts.signal);
      if (waited.isErr()) return err(waited.error);

      const raw = await this.#collectLogs(container);
      // P-179: scrub at the source, before `onLog` or the returned arrays can
      // observe the bytes — the same "nothing unscrubbed leaves the run" rule
      // P-173's capture applies at ingress.
      const logs = {
        stdout: raw.stdout.map(line => scrubSecrets(line, plan.secretValues)),
        stderr: raw.stderr.map(line => scrubSecrets(line, plan.secretValues)),
      };
      // P-173: hand the collected lines to the capture sink.
      if (opts.onLog !== undefined) {
        for (const line of logs.stdout) opts.onLog(line);
        for (const line of logs.stderr) opts.onLog(line);
      }
      // Capture BEFORE the `finally` removes the container: the handle is only
      // valid inside its lifetime. A failed capture is non-fatal.
      let capturedArchive: string | undefined;
      if (opts.capture !== undefined) {
        const captured = await this.#copyArchive(
          container,
          opts.capture.containerPath,
          opts.capture.hostDir,
          { maxBytes: opts.capture.maxBytes ?? DEFAULT_MAX_CAPTURE_BYTES }
        );
        if (captured.isOk()) capturedArchive = captured.value;
      }
      return ok({
        exitCode: waited.value,
        stdout: logs.stdout,
        stderr: logs.stderr,
        durationMs: Date.now() - startedAt,
        ...(capturedArchive !== undefined ? { capturedArchive } : {}),
      });
    } finally {
      await this.rm(container);
    }
  }

  /**
   * Copy a path out of a container onto the host, returned as an archive.
   *
   * dockerode's `getArchive` streams a TAR of the container path; with no
   * tar-extraction dependency declared (the same decision ADR-042 recorded for
   * build contexts) the archive is written VERBATIM to
   * `<hostDir>/<basename>.tar`, and unpacking is the artifact consumer's step
   * (P-173). Returns the host archive path.
   */
  async copyFrom(
    containerOrId: string | ContainerLike,
    containerPath: string,
    hostDir: string,
    options: { maxBytes?: number; runId?: string } = {}
  ): Promise<Result<string, StitchError>> {
    const container =
      typeof containerOrId === 'string' ? this.#docker.getContainer(containerOrId) : containerOrId;
    return this.#copyArchive(container, containerPath, hostDir, options);
  }

  /** The archive write, shared by `copyFrom` and `run`'s in-lifetime capture. */
  async #copyArchive(
    container: ContainerLike,
    containerPath: string,
    hostDir: string,
    options: { maxBytes?: number; runId?: string } = {}
  ): Promise<Result<string, StitchError>> {
    if (containerPath.trim() === '') {
      return err({
        code: 'CONFIG_ERROR',
        field: 'containerPath',
        message: 'copyFrom: containerPath is required',
      });
    }
    if (hostDir.trim() === '') {
      return err({
        code: 'CONFIG_ERROR',
        field: 'hostDir',
        message: 'copyFrom: hostDir is required',
      });
    }
    try {
      const archive = await container.getArchive({ path: containerPath });
      await mkdir(hostDir, { recursive: true });
      const trimmed = containerPath.replace(/[/\\]+$/, '');
      const name = basename(trimmed);
      const target = join(hostDir, `${name === '' ? 'archive' : name}.tar`);
      const temporary = `${target}.${randomUUID()}.tmp`;
      let bytes = 0;
      const limit = options.maxBytes ?? Number.POSITIVE_INFINITY;
      const bound = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          callback(bytes > limit ? new ArtifactLimitError(bytes, limit) : null, chunk);
        },
      });
      try {
        await pipeline(archive, bound, createWriteStream(temporary));
        await rename(temporary, target);
      } catch (cause: unknown) {
        await unlink(temporary).catch(() => undefined);
        if (cause instanceof ArtifactLimitError && options.runId !== undefined) {
          return err({
            code: 'SANDBOX_ARTIFACT_LIMIT',
            runId: options.runId,
            bytes: cause.bytes,
            limitBytes: cause.limitBytes,
            message: `run ${options.runId} artifact exceeded ${cause.limitBytes} bytes (${containerPath})`,
          });
        }
        throw cause;
      }
      return ok(target);
    } catch (cause: unknown) {
      return err({
        code: 'DOCKER_ERROR',
        message: `copyFrom("${containerPath}") failed: ${detailOf(cause)}`,
      });
    }
  }

  /** P-177: force-remove an image. */
  async removeImage(ref: string, force = true): Promise<Result<void, StitchError>> {
    if (ref.trim() === '') {
      return err({ code: 'CONFIG_ERROR', field: 'ref', message: 'removeImage: ref is required' });
    }
    try {
      await this.#docker.getImage(ref).remove({ force });
      return ok(undefined);
    } catch (cause: unknown) {
      return err({
        code: 'DOCKER_ERROR',
        message: `removeImage("${ref}") failed: ${detailOf(cause)}`,
      });
    }
  }

  /** P-177: remove a volume. */
  async removeVolume(name: string, force = true): Promise<Result<void, StitchError>> {
    if (name.trim() === '') {
      return err({
        code: 'CONFIG_ERROR',
        field: 'name',
        message: 'removeVolume: name is required',
      });
    }
    try {
      await this.#docker.getVolume(name).remove({ force });
      return ok(undefined);
    } catch (cause: unknown) {
      return err({
        code: 'DOCKER_ERROR',
        message: `removeVolume("${name}") failed: ${detailOf(cause)}`,
      });
    }
  }

  /** P-177: remove a network. */
  async removeNetwork(id: string): Promise<Result<void, StitchError>> {
    if (id.trim() === '') {
      return err({ code: 'CONFIG_ERROR', field: 'id', message: 'removeNetwork: id is required' });
    }
    try {
      await this.#docker.getNetwork(id).remove();
      return ok(undefined);
    } catch (cause: unknown) {
      return err({
        code: 'DOCKER_ERROR',
        message: `removeNetwork("${id}") failed: ${detailOf(cause)}`,
      });
    }
  }

  /**
   * P-177: prune dangling images.
   *
   * Deliberately NOT called by default anywhere: it removes images repo-stitcher
   * did not create, including a developer's cached dev images, so only
   * `config.sandbox.pruneImages` opts into it.
   */
  async pruneImages(): Promise<Result<number, StitchError>> {
    try {
      const info = await this.#docker.pruneImages();
      const reclaimed = (info as { ImagesDeleted?: unknown[] } | null)?.ImagesDeleted;
      return ok(Array.isArray(reclaimed) ? reclaimed.length : 0);
    } catch (cause: unknown) {
      return err({ code: 'DOCKER_ERROR', message: `pruneImages failed: ${detailOf(cause)}` });
    }
  }

  /** Force-remove a container. Best-effort: cleanup must never fail a job. */
  async rm(containerOrId: string | ContainerLike): Promise<void> {
    try {
      const container =
        typeof containerOrId === 'string'
          ? this.#docker.getContainer(containerOrId)
          : containerOrId;
      await container.remove({ force: true, v: true });
    } catch {
      // Deliberately swallowed — see the method contract above.
    }
  }

  /** Sample CPU/memory for a running container (P-173/P-174). */
  async stats(containerId: string): Promise<Result<SandboxStats, StitchError>> {
    if (containerId.trim() === '') {
      return err({
        code: 'CONFIG_ERROR',
        field: 'containerId',
        message: 'stats: containerId is required',
      });
    }
    try {
      const raw = await this.#docker.getContainer(containerId).stats({ stream: false });
      return ok(shapeStats(raw));
    } catch (cause: unknown) {
      return err({
        code: 'DOCKER_ERROR',
        containerId,
        message: `stats failed: ${detailOf(cause)}`,
      });
    }
  }

  /** The `createContainer` options for a spec. Exposed for assertions. */
  #createOptions(spec: ContainerSpec): ContainerCreateOptionsLike {
    // Go and other XDG-aware tools need a writable cache with a read-only rootfs.
    const env = Object.entries({ XDG_CACHE_HOME: '/tmp/.cache', ...spec.env }).map(
      ([k, v]) => `${k}=${v}`
    );
    // ADR-044: project commands write in-tree; workspace binds intentionally stay RW.
    const binds = spec.bindMounts?.map(mount => `${mount.host}:${mount.container}:rw`);
    const disableNetwork = spec.networkDisabled !== false || !this.#networkAllowed;
    const hostConfig: HostConfigLike = {
      ...(binds !== undefined ? { Binds: binds } : {}),
      Memory: spec.memory ?? this.#limits.memMb * 1024 * 1024,
      NanoCpus: Math.round((spec.cpus ?? this.#limits.cpuCount) * 1e9),
      ...(disableNetwork ? { NetworkMode: 'none' } : {}),
      ReadonlyRootfs: spec.readOnlyRootfs ?? true,
      CapDrop: ['ALL'],
      // RW bind files belong to the host uid, not necessarily the image's root uid.
      CapAdd: ['DAC_OVERRIDE'],
      SecurityOpt: ['no-new-privileges'],
      Tmpfs: { '/tmp': 'rw,nosuid,nodev,size=256m,mode=1777' },
    };
    return {
      Image: spec.image,
      ...(spec.cmd !== undefined ? { Cmd: spec.cmd } : {}),
      ...(spec.workingDir !== '' ? { WorkingDir: spec.workingDir } : {}),
      ...(env !== undefined ? { Env: env } : {}),
      ...(Object.keys(hostConfig).length > 0 ? { HostConfig: hostConfig } : {}),
    };
  }

  /** Race the container's exit against the timeout and the abort signal. */
  #waitForExit(
    container: ContainerLike,
    containerId: string | undefined,
    timeoutMs: number,
    signal: AbortSignal | undefined
  ): Promise<Result<number, StitchError>> {
    return new Promise<Result<number, StitchError>>(resolve => {
      let settled = false;
      const finish = (outcome: Result<number, StitchError>): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(outcome);
      };
      const timer = setTimeout(
        () =>
          finish(
            err({
              code: 'SANDBOX_TIMEOUT',
              timeoutMs,
              message: `container exceeded its time budget (${timeoutMs}ms${containerId !== undefined ? `, ${containerId}` : ''})`,
            })
          ),
        timeoutMs
      );
      const onAbort = (): void =>
        finish(err({ code: 'SANDBOX_ABORTED', message: 'sandbox run aborted' }));

      if (signal !== undefined) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      Promise.resolve(
        container.wait({
          condition: 'not-running',
          ...(signal !== undefined ? { abortSignal: signal } : {}),
        })
      )
        .then((outcome: unknown) => {
          const status = (outcome as { StatusCode?: unknown } | null)?.StatusCode;
          finish(ok(typeof status === 'number' ? status : 0));
        })
        .catch((cause: unknown) =>
          finish(
            err({
              code: 'DOCKER_ERROR',
              ...(containerId !== undefined ? { containerId } : {}),
              message: `container wait failed: ${detailOf(cause)}`,
            })
          )
        );
    });
  }

  /** Read the container's logs; a failure yields empty streams, never err. */
  async #collectLogs(container: ContainerLike): Promise<{ stdout: string[]; stderr: string[] }> {
    try {
      const raw = await container.logs({ stdout: true, stderr: true, follow: true });
      return await collectDockerLogs(raw, this.#maxLogLines);
    } catch {
      return { stdout: [], stderr: [] };
    }
  }

  /**
   * Read a container's logs as demultiplexed stdout/stderr lines (P-173).
   *
   * Separate from `run` so a capture manager can drain logs for a container it
   * did not start. `FILE_NOT_FOUND`-style failures are a typed `DOCKER_ERROR`.
   */
  async logs(
    containerOrId: string | ContainerLike
  ): Promise<Result<{ stdout: string[]; stderr: string[] }, StitchError>> {
    const container =
      typeof containerOrId === 'string' ? this.#docker.getContainer(containerOrId) : containerOrId;
    try {
      const raw = await container.logs({ stdout: true, stderr: true, follow: true });
      return ok(await collectDockerLogs(raw, this.#maxLogLines));
    } catch (cause: unknown) {
      return err({ code: 'DOCKER_ERROR', message: `logs failed: ${detailOf(cause)}` });
    }
  }

  /**
   * Follow a container's logs as a raw multiplexed stream (P-173).
   *
   * The caller owns the stream: it is the raw docker payload, so a `json`
   * capture splits it on newlines while the default `docker` capture uses
   * {@link logs}'s demultiplexing.
   */
  async followLogs(
    containerOrId: string | ContainerLike
  ): Promise<Result<NodeJS.ReadableStream, StitchError>> {
    const container =
      typeof containerOrId === 'string' ? this.#docker.getContainer(containerOrId) : containerOrId;
    try {
      const stream = await container.followLogs();
      return ok(stream);
    } catch (cause: unknown) {
      return err({ code: 'DOCKER_ERROR', message: `followLogs failed: ${detailOf(cause)}` });
    }
  }
}

/** Validate the required spec fields before touching the daemon. */
function validateSpec(spec: ContainerSpec): Result<void, StitchError> {
  if (spec.image.trim() === '') {
    return err({ code: 'CONFIG_ERROR', field: 'image', message: 'run: image is required' });
  }
  if (spec.workingDir.trim() === '') {
    return err({
      code: 'CONFIG_ERROR',
      field: 'workingDir',
      message: 'run: workingDir is required',
    });
  }
  return ok(undefined);
}
