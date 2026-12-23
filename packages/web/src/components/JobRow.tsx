// P-224: how a saved run is described, and the control that starts it again.

import { useState } from 'react';
import type { JSX } from 'react';
import { Link, useNavigate } from 'react-router';
import { CircleCheck, CircleSlash, CircleX, LoaderCircle, Unplug } from 'lucide-react';
import { rerunJob, type JobStatus, type JobSummary } from '../api/jobs.js';
import { lastPart } from '../api/repos.js';
import { messageOf } from '../hooks/useRemote.js';
import { formatDuration } from './kit.js';

const STATUS = {
  running: { label: 'Not finished', Icon: LoaderCircle, tone: 'text-text' },
  succeeded: { label: 'Succeeded', Icon: CircleCheck, tone: 'text-success' },
  failed: { label: 'Failed', Icon: CircleX, tone: 'text-danger' },
  cancelled: { label: 'Cancelled', Icon: CircleSlash, tone: 'text-muted' },
  interrupted: { label: 'Interrupted', Icon: Unplug, tone: 'text-warning' },
} as const satisfies Record<JobStatus, unknown>;

export const STATUSES = Object.keys(STATUS) as readonly JobStatus[];

export function statusLabel(status: JobStatus): string {
  return STATUS[status].label;
}

export function JobStatusText({ status }: { readonly status: JobStatus }): JSX.Element {
  const { label, Icon, tone } = STATUS[status];
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap ${tone}`}>
      <Icon size={16} aria-hidden="true" />
      {label}
    </span>
  );
}

export function jobTitle(job: JobSummary): string {
  if (job.prompt !== undefined) return job.prompt;
  return job.kind === 'verify'
    ? 'Checked an existing repository'
    : 'Combined the files as they are';
}

export function formatStarted(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Starts the same run again and moves to it. The server refuses while a run is open. */
export function RerunButton({ job }: { readonly job: JobSummary }): JSX.Element | null {
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState('');
  if (job.kind !== 'merge' || job.status === 'running') return null;
  const rerun = async (): Promise<void> => {
    setStarting(true);
    setFailure('');
    try {
      await rerunJob(job.id);
      void navigate('/stitch');
    } catch (cause) {
      setFailure(messageOf(cause));
      setStarting(false);
    }
  };
  return (
    <div className="max-w-xs">
      <button
        type="button"
        className="btn whitespace-nowrap"
        disabled={starting}
        aria-label={`Run again: ${jobTitle(job)}, ${formatStarted(job.started)}`}
        onClick={() => void rerun()}
      >
        {starting ? 'Starting…' : 'Run again'}
      </button>
      {failure !== '' && (
        <p role="alert" className="text-danger mt-1">
          {failure}
        </p>
      )}
    </div>
  );
}

export function JobRow({ job }: { readonly job: JobSummary }): JSX.Element {
  return (
    <tr data-testid={`job-${job.id}`} data-status={job.status}>
      <td>
        <JobStatusText status={job.status} />
      </td>
      <td className="min-w-52">
        <Link to={`/history/${encodeURIComponent(job.id)}`} className="link line-clamp-2">
          {jobTitle(job)}
        </Link>
        {job.sources !== undefined && (
          <span className="hint block" title={job.sources.join(' + ')}>
            {job.sources.map(lastPart).join(' + ')}
          </span>
        )}
      </td>
      <td className="whitespace-nowrap">
        <time dateTime={job.started}>{formatStarted(job.started)}</time>
      </td>
      <td className="whitespace-nowrap">
        {job.durationMs === undefined ? '' : formatDuration(job.durationMs)}
      </td>
      <td>
        <RerunButton job={job} />
      </td>
    </tr>
  );
}
