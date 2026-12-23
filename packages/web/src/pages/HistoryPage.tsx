// P-224: every run this project's database knows, newest first. The list is read again
// when the live run changes phase, which is the only thing here that changes it.

import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { Link } from 'react-router';
import { getJobs, type JobStatus, type JobSummary } from '../api/jobs.js';
import { JobRow, STATUSES, statusLabel } from '../components/JobRow.js';
import { Notice, PageHead } from '../components/kit.js';
import { messageOf } from '../hooks/useRemote.js';
import { useRunStore } from '../store/run.js';

export function HistoryPage(): JSX.Element {
  const phase = useRunStore(state => state.run.phase);
  const [jobs, setJobs] = useState<readonly JobSummary[] | undefined>();
  const [failure, setFailure] = useState('');
  const [round, setRound] = useState(0);
  const [status, setStatus] = useState<'all' | JobStatus>('all');

  useEffect(() => {
    let live = true;
    getJobs()
      .then(found => {
        if (!live) return;
        setJobs(found);
        setFailure('');
      })
      .catch((cause: unknown) => {
        if (live) setFailure(messageOf(cause));
      });
    return () => {
      live = false;
    };
  }, [phase, round]);

  const shown = jobs?.filter(job => status === 'all' || job.status === status) ?? [];
  return (
    <>
      <PageHead title="History">
        Runs from this dashboard and from the command line, newest first.
      </PageHead>
      {failure !== '' && (
        <Notice tone="danger">
          The history could not be read. {failure}{' '}
          <button type="button" className="link" onClick={() => setRound(value => value + 1)}>
            Try again
          </button>
        </Notice>
      )}
      {jobs === undefined && failure === '' && <p className="text-muted">Loading the history…</p>}
      {jobs?.length === 0 && (
        <p>
          Nothing has been run yet.{' '}
          <Link to="/sources" className="link">
            Choose two repositories
          </Link>
        </p>
      )}
      {jobs !== undefined && jobs.length > 0 && (
        <>
          <div className="mb-4 max-w-56">
            <label htmlFor="history-status" className="label">
              Show
            </label>
            <select
              id="history-status"
              className="field"
              value={status}
              onChange={event => setStatus(event.target.value as 'all' | JobStatus)}
            >
              <option value="all">All runs</option>
              {STATUSES.map(entry => (
                <option key={entry} value={entry}>
                  {statusLabel(entry)}
                </option>
              ))}
            </select>
          </div>
          {shown.length === 0 ? (
            <p className="text-muted" role="status">
              No run has this status.
            </p>
          ) : (
            <div
              className="stitch-scroll overflow-x-auto"
              tabIndex={0}
              role="region"
              aria-label="Runs"
            >
              <table className="data-table min-w-[44rem]">
                <thead>
                  <tr>
                    <th scope="col">Status</th>
                    <th scope="col">Request</th>
                    <th scope="col">Started</th>
                    <th scope="col">Took</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(job => (
                    <JobRow key={job.id} job={job} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}
