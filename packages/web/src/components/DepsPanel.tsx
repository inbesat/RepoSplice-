// P-219: how the two manifests were combined, and the versions a person has to choose.
//
// A choice is saved by the server and used by the next run, because the versions are
// installed and tested during a run. A conflict without a choice stops the run, which is
// why this panel also appears on the Run page after a failure.

import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import {
  getDepsReport,
  resolveDep,
  type DependencyReport,
  type DepsConflictEntry,
} from '../api/deps.js';
import { messageOf, useRemote } from '../hooks/useRemote.js';
import { useDepsStore } from '../store/deps.js';
import { ConflictRow } from './ConflictRow.js';
import { Notice, plural } from './kit.js';

export function isSettled(conflict: DepsConflictEntry): boolean {
  return conflict.status === 'auto-resolved' || conflict.resolution !== undefined;
}

export function depsBlockers(report: DependencyReport): string[] {
  return report.conflicts
    .filter(conflict => conflict.severity === 'error' && !isSettled(conflict))
    .map(conflict => `choose a version of ${conflict.package}`);
}

export function DepsView({
  report,
  onResolve,
}: {
  readonly report: DependencyReport;
  /** Omitted for a finished run, which is read-only. */
  readonly onResolve?: (changes: ReadonlyMap<string, string>) => Promise<void>;
}): JSX.Element {
  const { direct, dev, peer, total } = report.dependencyCount;
  const conflicts = report.conflicts.filter(conflict => conflict.type !== 'script');
  const suggested = new Map(
    conflicts.flatMap(conflict =>
      !isSettled(conflict) && conflict.suggestedResolution !== undefined
        ? [[conflict.package, conflict.suggestedResolution] as const]
        : []
    )
  );
  const { lockfile } = report;
  return (
    <div className="space-y-4">
      <p data-testid="deps-counts">
        {plural(total, 'package')}: {direct} runtime, {dev} development, {peer} peer.{' '}
        <span className="text-muted">
          {lockfile === null || lockfile.status === 'skipped'
            ? 'No lockfile was written.'
            : lockfile.status === 'failed'
              ? `The lockfile could not be written${lockfile.error === undefined ? '' : `: ${lockfile.error}`}.`
              : 'The lockfile was written.'}
        </span>
      </p>
      {conflicts.length === 0 ? (
        <p>
          {total === 0
            ? 'Neither repository needs any packages.'
            : 'Both repositories ask for compatible versions. There is nothing to choose.'}
        </p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="data-table min-w-[36rem]">
              <caption className="sr-only">Packages the two repositories disagree on</caption>
              <thead>
                <tr>
                  <th scope="col">Package</th>
                  <th scope="col">Asked for</th>
                  <th scope="col">Used in the new repository</th>
                </tr>
              </thead>
              <tbody>
                {conflicts.map(conflict => (
                  <ConflictRow
                    key={`${conflict.package}-${conflict.type}`}
                    conflict={conflict}
                    {...(onResolve === undefined
                      ? {}
                      : {
                          onResolve: (version: string) =>
                            onResolve(new Map([[conflict.package, version]])),
                        })}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {onResolve !== undefined && suggested.size > 1 && (
            <button type="button" className="btn" onClick={() => void onResolve(suggested)}>
              Use the suggestion for all {suggested.size}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function DepsPanel(): JSX.Element {
  const setDepsOutcome = useDepsStore(state => state.setDepsOutcome);
  const [remote, reload] = useRemote(getDepsReport);
  const [failure, setFailure] = useState('');
  const [chosen, setChosen] = useState(false);
  const report = remote.status === 'ready' ? remote.data : undefined;

  useEffect(() => {
    if (report === undefined) return;
    const blockers = report === null ? [] : depsBlockers(report);
    setDepsOutcome({ resolved: blockers.length === 0, blockers });
  }, [report, setDepsOutcome]);

  const resolve = async (changes: ReadonlyMap<string, string>): Promise<void> => {
    setFailure('');
    try {
      for (const [name, version] of changes) await resolveDep(name, version);
      setChosen(true);
      reload();
    } catch (cause) {
      setFailure(messageOf(cause));
    }
  };

  return (
    <section aria-label="Dependencies" className="space-y-4">
      {remote.status === 'loading' && <p className="text-muted">Loading the dependency report…</p>}
      {remote.status === 'error' && <Notice tone="danger">{remote.message}</Notice>}
      {failure !== '' && <Notice tone="danger">That choice was not saved. {failure}</Notice>}
      {chosen && (
        <Notice tone="info">
          Saved. The chosen version is installed and tested the next time you run the merge.
        </Notice>
      )}
      {report === null && (
        <p className="text-muted">This run stopped before it combined the dependencies.</p>
      )}
      {report != null && <DepsView report={report} onResolve={resolve} />}
    </section>
  );
}
