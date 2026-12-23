// P-221: what happened when Docker installed, built and tested the new repository.

import type { JSX } from 'react';
import { getSandboxResult, type SandboxEvidence } from '../api/sandbox.js';
import { useRemote } from '../hooks/useRemote.js';
import { BuildLog } from './BuildLog.js';
import { Notice, formatDuration } from './kit.js';

export function SandboxView({ evidence }: { readonly evidence: SandboxEvidence }): JSX.Element {
  const { build, tests, limits, verdict } = evidence;
  const counted = tests !== undefined && tests.passed + tests.failed + tests.skipped > 0;
  return (
    <div className="space-y-5">
      <p data-testid="sandbox-verdict">
        <strong className={verdict === 'pass' ? 'text-success' : 'text-danger'}>
          {verdict === 'pass' ? 'Passed.' : 'Failed.'}
        </strong>{' '}
        Checked in a Docker container
        {evidence.network === undefined
          ? ''
          : evidence.network
            ? ' that could use the network'
            : ' with no network access'}
        .
      </p>
      <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        <div>
          <dt className="font-semibold">Build</dt>
          {build === undefined ? (
            <dd className="text-muted">Neither repository has a build script.</dd>
          ) : (
            <dd>
              <span className={build.status === 'ok' ? 'text-success' : 'text-danger'}>
                {build.status === 'ok' ? 'Succeeded' : `Failed with exit code ${build.exit}`}
              </span>{' '}
              in {formatDuration(build.durationMs)}
              {build.command !== undefined && (
                <span className="path text-muted block">{build.command}</span>
              )}
            </dd>
          )}
        </div>
        <div>
          <dt className="font-semibold">Tests</dt>
          {tests === undefined ? (
            <dd className="text-muted">Neither repository has a test script.</dd>
          ) : (
            <dd>
              {counted ? (
                <>
                  {tests.passed} passed,{' '}
                  <span className={tests.failed > 0 ? 'text-danger' : ''}>
                    {tests.failed} failed
                  </span>
                  , {tests.skipped} skipped
                </>
              ) : (
                <span className={(tests.exit ?? 0) === 0 ? 'text-success' : 'text-danger'}>
                  {(tests.exit ?? 0) === 0
                    ? 'Succeeded, but the runner did not print a count'
                    : `Failed with exit code ${tests.exit}`}
                </span>
              )}
              {tests.durationMs !== undefined && ` in ${formatDuration(tests.durationMs)}`}
              {tests.command !== undefined && (
                <span className="path text-muted block">{tests.command}</span>
              )}
            </dd>
          )}
        </div>
      </dl>
      {tests !== undefined && tests.failures.length > 0 && (
        <ul aria-label="Failed tests" className="space-y-2">
          {tests.failures.map(failure => (
            <li key={failure.name}>
              <strong>{failure.name}</strong>
              <span className="path text-muted block">{failure.message}</span>
            </li>
          ))}
        </ul>
      )}
      <div>
        {evidence.logs.map(log => (
          <BuildLog key={log.name} name={log.name} lines={log.lines} />
        ))}
      </div>
      <p className="hint" data-testid="sandbox-limits">
        Limits: {Math.round(limits.timeoutMs / 1000)} s and {limits.memoryMb} MB of memory
        {evidence.image === undefined ? '.' : `. Image: ${evidence.image}`}
      </p>
    </div>
  );
}

export function SandboxPanel({ jobId }: { readonly jobId: string }): JSX.Element {
  const [remote] = useRemote(() => getSandboxResult(jobId), jobId);
  return (
    <section aria-label="Verification">
      {remote.status === 'loading' && <p className="text-muted">Loading the Docker results…</p>}
      {remote.status === 'error' && <Notice tone="danger">{remote.message}</Notice>}
      {remote.status === 'ready' && <SandboxView evidence={remote.data} />}
    </section>
  );
}
