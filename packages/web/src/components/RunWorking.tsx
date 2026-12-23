// P-216: the view while a run is working. Run and Review both show it, because a revision
// is started from Review and takes as long as a run.

import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { useNavigate } from 'react-router';
import { cancelMerge, type MergeState } from '../api/merge.js';
import { messageOf } from '../hooks/useRemote.js';
import { isWorking, useRunStore } from '../store/run.js';
import { ActivityLog, Elapsed, StageLedger } from './RunProgress.js';
import { Notice, PageHead } from './kit.js';

const WORK_TITLE: Partial<Record<MergeState['phase'], string>> = {
  running: 'Running the merge',
  revising: 'Changing the proposal',
  publishing: 'Creating the repository',
};

/** Go to the page that has the outcome, but only when the wait ends while watching. */
export function useFollowRun(): void {
  const phase = useRunStore(state => state.run.phase);
  const navigate = useNavigate();
  const before = useRef(phase);
  useEffect(() => {
    const ended = isWorking(before.current) && !isWorking(phase);
    before.current = phase;
    if (!ended) return;
    if (phase === 'review') void navigate('/review');
    else if (phase === 'published') void navigate('/results');
    else void navigate('/stitch');
  }, [phase, navigate]);
}

export function RunDetails({ run }: { readonly run: MergeState }): JSX.Element {
  return (
    <details className="border-border mt-8 border-t pt-2">
      <summary className="min-h-11 content-center font-semibold">What the last run did</summary>
      <Progress run={run} />
    </details>
  );
}

function Progress({ run }: { readonly run: MergeState }): JSX.Element {
  return (
    <div className="mt-2 grid items-start gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <StageLedger stages={run.stages} />
      <section aria-labelledby="activity-title">
        <h2 id="activity-title" className="mb-2 font-semibold">
          Activity
        </h2>
        <ActivityLog activity={run.activity} />
      </section>
    </div>
  );
}

export function Working({ run }: { readonly run: MergeState }): JSX.Element {
  const [cancelling, setCancelling] = useState(false);
  const [failure, setFailure] = useState('');
  const cancel = async (): Promise<void> => {
    setCancelling(true);
    setFailure('');
    try {
      await cancelMerge();
    } catch (cause) {
      setFailure(messageOf(cause));
      setCancelling(false);
    }
  };
  const prompt = run.request?.prompt;
  return (
    <>
      <PageHead
        title={WORK_TITLE[run.phase] ?? 'Working'}
        actions={
          <>
            {run.startedAt !== undefined && <Elapsed from={run.startedAt} />}
            <button
              type="button"
              className="btn btn-danger"
              disabled={cancelling}
              onClick={() => void cancel()}
            >
              {cancelling ? 'Stopping…' : 'Cancel this run'}
            </button>
          </>
        }
      >
        {prompt === undefined ? 'Combining the files as they are.' : `Request: ${prompt}`}
      </PageHead>
      {failure !== '' && <Notice tone="danger">The run was not cancelled. {failure}</Notice>}
      <Progress run={run} />
      <p className="hint mt-6">You can leave this page. The run continues on this computer.</p>
    </>
  );
}
