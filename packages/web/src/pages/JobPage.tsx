// P-224: one earlier run.

import type { JSX } from 'react';
import { Link, useParams } from 'react-router';
import { formatStarted, JobStatusText, jobTitle, RerunButton } from '../components/JobRow.js';
import { RunProblem } from '../components/RunProblem.js';
import { JobLoader, OutputLocation, RunRecordView } from '../components/RunRecord.js';
import { formatDuration, Notice, PageHead } from '../components/kit.js';
import type { JobDetail } from '../api/jobs.js';
import { toUiError } from '../lib/errors.js';
import { useRunStore } from '../store/run.js';

export function JobPage(): JSX.Element {
  const { jobId = '' } = useParams();
  // A live run is saved when it ends, so its record is read again then.
  const live = useRunStore(state => (state.run.jobId === jobId ? state.run.phase : ''));
  return (
    <>
      <p className="mb-4">
        <Link to="/history" className="link">
          All runs
        </Link>
      </p>
      <JobLoader key={live} id={jobId}>
        {detail => <Job detail={detail} live={live !== ''} />}
      </JobLoader>
    </>
  );
}

function Job({
  detail,
  live,
}: {
  readonly detail: JobDetail;
  readonly live: boolean;
}): JSX.Element {
  const { summary, extras } = detail;
  const state = extras?.state;
  const problem =
    state?.error === undefined ? undefined : toUiError(state.error.code, state.error.message);
  const path = state?.summary?.outputPath;
  return (
    <>
      <PageHead
        title={`Run from ${formatStarted(summary.started)}`}
        actions={<RerunButton job={summary} />}
      >
        {jobTitle(summary)}
      </PageHead>
      <p className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-1">
        <JobStatusText status={summary.status} />
        {summary.durationMs !== undefined && <span>{formatDuration(summary.durationMs)}</span>}
        {summary.sources !== undefined && (
          <span className="path text-muted">{summary.sources.join(' + ')}</span>
        )}
      </p>
      {summary.status === 'running' && live && (
        <div className="mb-6">
          <Notice tone="info">
            This run is still open.{' '}
            <Link to="/stitch" className="link">
              Go to it
            </Link>
          </Notice>
        </div>
      )}
      {problem !== undefined && (
        <div className="mb-6">
          <RunProblem problem={problem} />
        </div>
      )}
      {state?.reason !== undefined && state.reason !== '' && (
        <div className="mb-6">
          <Notice tone="info">Discarded: {state.reason}</Notice>
        </div>
      )}
      {summary.status === 'succeeded' && path !== undefined && (
        <OutputLocation path={path} record={extras} />
      )}
      <RunRecordView record={extras} />
    </>
  );
}
