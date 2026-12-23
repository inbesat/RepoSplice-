// The end of the flow: the repository that was created, and the record of how.

import type { JSX } from 'react';
import { Link } from 'react-router';
import { JobLoader, OutputLocation, RunRecordView } from '../components/RunRecord.js';
import { PageHead } from '../components/kit.js';
import { useRunStore } from '../store/run.js';

export function ResultsPage(): JSX.Element {
  const run = useRunStore(state => state.run);
  const loaded = useRunStore(state => state.loaded);
  if (!loaded) return <p className="text-muted">Loading…</p>;
  if (run.phase !== 'published') {
    return (
      <>
        <PageHead title="No repository yet">
          {run.phase === 'review'
            ? 'A proposal is waiting. The repository is created when you approve it.'
            : 'The repository you create appears here, with where it is and how it was checked.'}
        </PageHead>
        <div className="flex flex-wrap gap-2">
          <Link to={run.phase === 'review' ? '/review' : '/stitch'} className="btn btn-primary">
            {run.phase === 'review' ? 'Review the proposal' : 'Go to Run'}
          </Link>
          <Link to="/history" className="btn">
            Earlier runs
          </Link>
        </div>
      </>
    );
  }
  const path = run.summary?.outputPath;
  return (
    <>
      <PageHead
        title="The repository is ready"
        actions={
          <Link to="/sources" className="btn">
            Start another
          </Link>
        }
      >
        It holds the Git history of both repositories and a CREDITS file that says where each file
        came from.
      </PageHead>
      {run.jobId === undefined ? (
        path !== undefined && <OutputLocation path={path} record={undefined} />
      ) : (
        <JobLoader id={run.jobId}>
          {({ extras }) => (
            <>
              {path !== undefined && <OutputLocation path={path} record={extras} />}
              <RunRecordView record={extras} />
            </>
          )}
        </JobLoader>
      )}
    </>
  );
}
