// What a finished run left behind. Results shows it for the latest run, and History for
// any earlier one, so both read the saved record and not the live reports.

import type { JSX } from 'react';
import { getJob, type JobDetail, type RunRecord } from '../api/jobs.js';
import { useRemote } from '../hooks/useRemote.js';
import { DepsView } from './DepsPanel.js';
import { DiffViewer } from './DiffViewer.js';
import { LicenseView } from './LicensePanel.js';
import { ProvenanceView, mapOrigins } from './ProvenancePanel.js';
import { ActivityLog, StageLedger } from './RunProgress.js';
import { SandboxView } from './SandboxPanel.js';
import { CopyButton, Notice, Tabs, type TabSpec } from './kit.js';

export function JobLoader({
  id,
  children,
}: {
  readonly id: string;
  readonly children: (detail: JobDetail) => JSX.Element;
}): JSX.Element {
  const [remote, reload] = useRemote(() => getJob(id), id);
  if (remote.status === 'loading') return <p className="text-muted">Loading the run…</p>;
  if (remote.status === 'error') {
    return (
      <Notice tone="danger">
        This run could not be read. {remote.message}{' '}
        <button type="button" className="link" onClick={reload}>
          Try again
        </button>
      </Notice>
    );
  }
  return children(remote.data);
}

/** Where the repository is, and how to use it. */
export function OutputLocation({
  path,
  record,
}: {
  readonly path: string;
  readonly record: RunRecord | undefined;
}): JSX.Element {
  const sandbox = record?.evidence?.sandbox;
  const commands = [
    `cd "${path}"`,
    'git log --oneline --graph',
    ...[sandbox?.build?.command, sandbox?.tests?.command].filter(
      (command): command is string => command !== undefined
    ),
  ];
  return (
    <section aria-label="Repository location" className="mb-8 max-w-3xl space-y-4">
      <div>
        <h2 className="font-semibold">Folder</h2>
        <p className="path mt-1 mb-2" data-testid="output-path">
          {path}
        </p>
        <CopyButton text={path} label="Copy path" />
      </div>
      <div>
        <h2 className="mb-1 font-semibold">Open it, look at its history, and run its checks</h2>
        <pre className="mono-block mb-2" tabIndex={0} aria-label="Commands">
          {commands.join('\n')}
        </pre>
        <CopyButton text={commands.join('\n')} label="Copy commands" />
      </div>
    </section>
  );
}

export function RunRecordView({ record }: { readonly record: RunRecord | undefined }): JSX.Element {
  const { state, evidence, proposal } = record ?? {};
  const tabs: TabSpec[] = [];
  if (proposal !== undefined) {
    tabs.push({
      id: 'changes',
      label: 'Changes',
      note: String(proposal.files.length),
      content: <DiffViewer files={proposal.files} />,
    });
  }
  if (evidence?.sandbox !== undefined) {
    tabs.push({
      id: 'checks',
      label: 'Build and tests',
      note: evidence.sandbox.verdict === 'pass' ? 'passed' : 'failed',
      tone: evidence.sandbox.verdict === 'pass' ? 'success' : 'danger',
      content: <SandboxView evidence={evidence.sandbox} />,
    });
  }
  if (evidence?.deps !== undefined) {
    tabs.push({
      id: 'deps',
      label: 'Dependencies',
      content: <DepsView report={evidence.deps} />,
    });
  }
  if (evidence?.licenses !== undefined) {
    tabs.push({
      id: 'licences',
      label: 'Licences',
      content: <LicenseView report={evidence.licenses} />,
    });
  }
  if (evidence?.provenance !== undefined) {
    const { origins, credits, sbom } = evidence.provenance;
    tabs.push({
      id: 'origins',
      label: 'Origins',
      content: <ProvenanceView map={mapOrigins(origins)} credits={credits} sbom={sbom} />,
    });
  }
  if (state !== undefined) {
    tabs.push({
      id: 'steps',
      label: 'Steps',
      content: (
        <div className="grid items-start gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <StageLedger stages={state.stages} />
          <ActivityLog activity={state.activity} />
        </div>
      ),
    });
  }
  return tabs.length === 0 ? (
    <p className="text-muted">
      No details were saved for this run. Runs started from the command line keep only this summary.
    </p>
  ) : (
    <Tabs label="Run details" tabs={tabs} />
  );
}
