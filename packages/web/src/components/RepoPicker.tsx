// P-211/P-212: one side of the Source page. It shows the chosen repository, or the ways to
// choose one. The page owns navigation.

import { useState } from 'react';
import type { JSX } from 'react';
import { shortName, type SourceRecord } from '../api/repos.js';
import { useSourcesStore, type SourceSlot } from '../store/sources.js';
import { Origin } from './kit.js';
import { RepoSourceForm } from './RepoSourceForm.js';

const ROLE: Readonly<Record<SourceSlot, { title: string; hint: string }>> = {
  A: { title: 'Base repository', hint: 'The project you are building on.' },
  B: { title: 'Donor repository', hint: 'The project you are taking from.' },
};

/** At most this many earlier repositories are offered, newest first. */
const MAX_RECENT = 6;

export function sourceName(record: SourceRecord): string {
  return record.repo ?? record.path ?? record.id;
}

export interface RepoPickerProps {
  readonly slot: SourceSlot;
  /** Repositories this server already has. */
  readonly known: readonly SourceRecord[];
}

export function RepoPicker({ slot, known }: RepoPickerProps): JSX.Element {
  const records = useSourcesStore(state => (slot === 'A' ? state.sourcesA : state.sourcesB));
  const other = useSourcesStore(state => (slot === 'A' ? state.sourcesB : state.sourcesA))[0];
  const chooseSource = useSourcesStore(state => state.chooseSource);
  const [changing, setChanging] = useState(false);
  const chosen = records[0];

  const choose = (record: SourceRecord): void => {
    chooseSource(slot, record);
    setChanging(false);
  };

  const recent = [...records, ...known]
    .filter(
      (record, index, all) =>
        record.status === 'ready' &&
        record.id !== chosen?.id &&
        record.id !== other?.id &&
        all.findIndex(entry => entry.id === record.id) === index
    )
    .slice(0, MAX_RECENT);

  return (
    <section aria-label={`Repository ${slot}`} className="pane pane-body flex flex-col gap-5">
      <header>
        <h2 className="text-title flex items-center gap-2 font-semibold">
          <Origin of={slot} />
          {ROLE[slot].title}
        </h2>
        <p className="text-muted">{ROLE[slot].hint}</p>
      </header>

      {chosen !== undefined && (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1" data-testid={`chosen-${slot}`}>
            <p className="text-title font-semibold">{shortName(chosen)}</p>
            <p className="path hint">{sourceName(chosen)}</p>
            <p className="hint">
              {chosen.kind === 'github' ? 'GitHub' : 'On this computer'}
              {chosen.ref === undefined ? '' : `, at ${chosen.ref}`}
            </p>
          </div>
          <button type="button" className="btn" onClick={() => setChanging(value => !value)}>
            {changing ? 'Keep this one' : 'Change'}
          </button>
        </div>
      )}

      {(chosen === undefined || changing) && (
        <>
          <RepoSourceForm slot={slot} onSuccess={choose} />
          {recent.length > 0 && (
            <div>
              <h3 className="label">Used before</h3>
              <ul
                className="divide-border divide-y"
                aria-label={`Earlier repositories for ${slot}`}
              >
                {recent.map(record => (
                  <li key={record.id} className="flex items-center justify-between gap-3 py-1.5">
                    <span className="path min-w-0">
                      {sourceName(record)}
                      {record.ref === undefined ? '' : ` at ${record.ref}`}
                    </span>
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Use ${sourceName(record)} as repository ${slot}`}
                      onClick={() => choose(record)}
                    >
                      Use
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
