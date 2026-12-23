import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SandboxClient,
  imageFor,
  installDeps,
  parseCpuCount,
  parseMemoryToMb,
  parsePackageJson,
  runBuild,
  runTests,
  type Config,
  type DockerClientOptions,
  type StitchError,
} from '@repo-stitcher/core';
import { err, ok, type Result } from 'neverthrow';
import type { MergePipelineOptions } from './merge.js';
import type { SandboxEvidence } from './merge-proposal.js';
import { openDockerTransport } from './docker-transport.js';

function sandboxFailure(
  step: 'build' | 'test',
  logs: { stdout: string[]; stderr: string[] }
): StitchError {
  return { code: 'SANDBOX_FAILED', step, logs: [...logs.stdout, ...logs.stderr].join('\n') };
}

function logOf(name: string, logs: { stdout: string[]; stderr: string[] }) {
  return { name, lines: [...logs.stdout, ...logs.stderr] };
}

export async function verifyMergeWorkspace(
  workspace: string,
  config: Config,
  options: MergePipelineOptions,
  signal?: AbortSignal,
  onEvidence?: (evidence: SandboxEvidence) => void
): Promise<Result<void, StitchError>> {
  const sandbox = config.sandbox;
  if (sandbox.mode === 'github' || sandbox.backend === 'github-actions') {
    return err({
      code: 'SANDBOX_UNAVAILABLE',
      backend: 'github-actions',
      message: 'This merge verifier needs Docker. No GitHub workflow was dispatched.',
    });
  }
  if (sandbox.dockerHost !== undefined) {
    return err({
      code: 'CONFIG_ERROR',
      field: 'sandbox.dockerHost',
      message: 'The merge verifier currently requires a local Docker socket.',
    });
  }
  const transport = await openDockerTransport();
  if (transport.isErr()) return err(transport.error);
  try {
    return await verifyWithDocker(workspace, sandbox, options, {
      transport: transport.value.options,
      ...(signal !== undefined ? { signal } : {}),
      ...(onEvidence !== undefined ? { onEvidence } : {}),
    });
  } finally {
    await transport.value.close();
  }
}

async function verifyWithDocker(
  workspace: string,
  sandbox: Config['sandbox'],
  options: MergePipelineOptions,
  runtime: {
    transport: DockerClientOptions;
    signal?: AbortSignal;
    onEvidence?: (evidence: SandboxEvidence) => void;
  }
): Promise<Result<void, StitchError>> {
  const networkAllowed = !options.offline && sandbox.networkAllow === true;
  const memory = parseMemoryToMb(sandbox.limits.memory);
  if (memory.isErr()) return err(memory.error);
  const cpu = parseCpuCount(sandbox.limits.cpu);
  if (cpu.isErr()) return err(cpu.error);
  const client = SandboxClient.create({
    ...runtime.transport,
    networkAllowed,
    limits: {
      memMb: options.perf?.memoryMb ?? memory.value,
      cpuCount: cpu.value,
    },
  });
  if (client.isErr()) return err(client.error);
  const image = sandbox.overrideImage?.node ?? imageFor('node');
  if (!options.offline && sandbox.overrideImage?.node === undefined) {
    const pulled = await client.value.pull(image);
    if (pulled.isErr()) return err(pulled.error);
  }
  const timeoutMs = sandbox.limits.timeout * 1000;
  const evidence: SandboxEvidence = {
    image,
    network: networkAllowed,
    logs: [],
    limits: { timeoutMs, memoryMb: options.perf?.memoryMb ?? memory.value },
    verdict: 'fail',
  };
  const runOptions = {
    image,
    timeoutMs,
    ...(runtime.signal !== undefined ? { signal: runtime.signal } : {}),
  };
  const manifestPath = join(workspace, 'package.json');
  const parsed = parsePackageJson(await readFile(manifestPath, 'utf8'), manifestPath);
  if (parsed.isErr()) return err(parsed.error);
  if (parsed.value.ecosystem !== 'npm') {
    return err({ code: 'CONFIG_ERROR', field: 'manifest', message: 'Expected an npm manifest.' });
  }
  const manifest = parsed.value.manifest;
  const requiresInstall = [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.peerDependencies,
    manifest.optionalDependencies,
  ].some(group => Object.keys(group ?? {}).length > 0);
  if (requiresInstall) {
    const installed = await installDeps(
      'node',
      workspace,
      { ...runOptions, networkAllowed },
      client.value
    );
    if (installed.isErr()) return err(installed.error);
  }

  if (manifest.scripts?.['build']) {
    const build = await runBuild('node', workspace, runOptions, client.value);
    if (build.isErr()) return err(build.error);
    evidence.build = {
      status: build.value.pass ? 'ok' : 'failed',
      exit: build.value.exitCode,
      durationMs: build.value.durationMs,
      command: build.value.command,
    };
    evidence.logs.push(logOf('Build', build.value.logs));
    if (!build.value.pass) {
      runtime.onEvidence?.(evidence);
      return err(sandboxFailure('build', build.value.logs));
    }
  }

  const tests = await runTests(
    'node',
    workspace,
    { ...runOptions, nodePackageTest: Boolean(manifest.scripts?.['test']) },
    client.value
  );
  if (tests.isErr()) return err(tests.error);
  evidence.tests = {
    command: tests.value.command,
    exit: tests.value.exitCode,
    durationMs: tests.value.durationMs,
    passed: tests.value.passed,
    failed: tests.value.failed,
    skipped: tests.value.skipped,
    failures: tests.value.failures.map(({ name, message }) => ({ name, message })),
  };
  evidence.logs.push(logOf('Tests', tests.value.logs));
  evidence.verdict = tests.value.pass ? 'pass' : 'fail';
  runtime.onEvidence?.(evidence);
  if (!tests.value.pass) return err(sandboxFailure('test', tests.value.logs));
  return ok(undefined);
}
