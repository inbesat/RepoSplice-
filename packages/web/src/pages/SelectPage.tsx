// P-214: which files from each? The choice lives in the store, so it survives moving
// between pages.

import type { JSX } from 'react';
import { Link } from 'react-router';
import { SplitTreeView } from '../components/SplitTreeView.js';
import { Origin, PageHead } from '../components/kit.js';
import { canProceedSelection } from '../store/selectors.js';
import { useSourcesStore } from '../store/selection.js';

/** The server refuses more than this in one merge. */
export const MAX_FILES = 20_000;

export function SelectPage(): JSX.Element {
  const sourceA = useSourcesStore(state => state.sourcesA[0]);
  const sourceB = useSourcesStore(state => state.sourcesB[0]);
  const selectionA = useSourcesStore(state => state.selectionA);
  const selectionB = useSourcesStore(state => state.selectionB);
  const setSelection = useSourcesStore(state => state.setSelection);

  if (sourceA === undefined || sourceB === undefined) {
    return (
      <>
        <PageHead title="Choose files">
          {sourceA === undefined && sourceB === undefined
            ? 'Choose both repositories first.'
            : `Repository ${sourceA === undefined ? 'A' : 'B'} is still missing.`}
        </PageHead>
        <Link to="/sources" className="btn btn-primary">
          Choose repositories
        </Link>
      </>
    );
  }

  const total = selectionA.length + selectionB.length;
  const tooMany = total > MAX_FILES;
  const ready = canProceedSelection({ selectionA, selectionB }) && !tooMany;
  const missing = [
    ...(selectionA.length === 0 ? ['A'] : []),
    ...(selectionB.length === 0 ? ['B'] : []),
  ].join(' and ');

  return (
    <>
      <PageHead title="Choose files">
        Files from A go into <code className="path">repo-a/</code> and files from B into{' '}
        <code className="path">repo-b/</code>, so equal paths never overwrite each other. Each{' '}
        <code className="path">package.json</code> comes along even if you leave it out.
      </PageHead>
      <SplitTreeView
        sourceA={sourceA}
        sourceB={sourceB}
        selectionA={selectionA}
        selectionB={selectionB}
        onSelection={setSelection}
      />
      <div className="action-bar">
        {ready ? (
          <Link to="/stitch" className="btn btn-primary">
            Continue to Run
          </Link>
        ) : (
          <button type="button" className="btn" disabled>
            Continue to Run
          </button>
        )}
        <p className="flex items-center gap-2" data-testid="slot-counts">
          <Origin of="A" /> {selectionA.length}
          <Origin of="B" /> {selectionB.length}
        </p>
        {!ready && (
          <p className="text-muted" role="status">
            {tooMany
              ? `One merge can take ${MAX_FILES} files. ${total} are chosen.`
              : `Choose at least one file from ${missing}.`}
          </p>
        )}
      </div>
    </>
  );
}
