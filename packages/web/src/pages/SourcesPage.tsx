// P-211/P-212: which two repositories? A is the base and B the donor. The order decides the
// folder each goes into and how the credits read.

import { useEffect, useRef } from 'react';
import type { JSX } from 'react';
import { Link, useNavigate } from 'react-router';
import { listSources } from '../api/repos.js';
import { RepoPicker } from '../components/RepoPicker.js';
import { SessionBar } from '../components/SessionBar.js';
import { PageHead } from '../components/kit.js';
import { useRemote } from '../hooks/useRemote.js';
import { useT } from '../i18n/index.js';
import { canProceedSourceSelection, useSourcesStore } from '../store/selection.js';
import { useTourStore } from '../store/tour.js';

export function SourcesPage(): JSX.Element {
  const navigate = useNavigate();
  const { t } = useT();
  const ready = useSourcesStore(canProceedSourceSelection);
  const wasReady = useRef(ready);
  const swapAB = useSourcesStore(state => state.swapAB);
  const startTour = useTourStore(state => state.start);
  // Earlier repositories are a shortcut. Without them the form still works.
  const [known] = useRemote(listSources);

  // Move on once, when the second repository is chosen. Coming back to edit stays here.
  useEffect(() => {
    if (ready && !wasReady.current) void navigate('/select');
    wasReady.current = ready;
  }, [ready, navigate]);

  return (
    <>
      <PageHead
        title="Choose two repositories"
        actions={
          <>
            <button type="button" className="btn btn-quiet" onClick={startTour}>
              {t('tour.open')}
            </button>
            <SessionBar />
          </>
        }
      >
        RepoSplice builds a new repository from files you pick in each. The originals are never
        changed.
      </PageHead>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        {(['A', 'B'] as const).map(slot => (
          <RepoPicker key={slot} slot={slot} known={known.status === 'ready' ? known.data : []} />
        ))}
      </div>
      {ready && (
        <div className="action-bar">
          <Link to="/select" className="btn btn-primary">
            Choose files
          </Link>
          <button type="button" className="btn" onClick={swapAB}>
            Swap A and B
          </button>
          <p className="hint">Swapping or changing a repository clears the files you picked.</p>
        </div>
      )}
    </>
  );
}
