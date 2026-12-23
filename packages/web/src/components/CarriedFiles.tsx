// The files copied from A and B without a change. They are most of a merge, so they are
// listed and can be read, but they are kept apart from what was written.

import { useState } from 'react';
import type { JSX } from 'react';
import { getProposedFile, type ProposedDiff } from '../api/merge.js';
import { useRemote } from '../hooks/useRemote.js';
import { CodeView } from './CodeView.js';
import { Notice, Origin, PathText, plural } from './kit.js';

/** Enough to scan. The filter reaches the rest. */
const MAX_LISTED = 300;

export function CarriedFiles({ files }: { readonly files: ProposedDiff['carried'] }): JSX.Element {
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | undefined>();
  const wanted = filter.trim().toLowerCase();
  const found = files.filter(file => file.path.toLowerCase().includes(wanted));
  if (files.length === 0) return <p className="text-muted">No files were copied.</p>;
  return (
    <section aria-label="Copied files" className="diff-layout">
      <div>
        <label htmlFor="carried-filter" className="label">
          Find a copied file
        </label>
        <input
          id="carried-filter"
          type="search"
          className="field"
          value={filter}
          onChange={event => setFilter(event.target.value)}
        />
        <p className="hint my-2" role="status">
          {found.length > MAX_LISTED
            ? `The first ${MAX_LISTED} of ${found.length} files. Type part of a path to narrow it.`
            : found.length === 0
              ? 'No copied file has that in its path.'
              : plural(found.length, 'file')}
        </p>
        <ul className="stitch-scroll max-h-[60dvh] overflow-y-auto">
          {found.slice(0, MAX_LISTED).map(file => (
            <li key={file.path} className="flex">
              <button
                type="button"
                className="file-button"
                aria-current={file.path === open}
                onClick={() => setOpen(file.path)}
              >
                <Origin of={file.source} />
                <span className="path min-w-0 flex-1">
                  <PathText path={file.path} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {open === undefined ? (
        <p className="text-muted">Choose a file to read it.</p>
      ) : (
        <OpenFile path={open} />
      )}
    </section>
  );
}

function OpenFile({ path }: { readonly path: string }): JSX.Element {
  const [remote] = useRemote(() => getProposedFile(path), path);
  return (
    <article className="min-w-0">
      <h2 className="path mb-2 font-semibold">{path}</h2>
      {remote.status === 'loading' && <p className="text-muted">Loading the file…</p>}
      {remote.status === 'error' && <Notice tone="danger">{remote.message}</Notice>}
      {remote.status === 'ready' &&
        (remote.data.text === undefined ? (
          <p className="text-muted">This file is too large to show, or it is not text.</p>
        ) : (
          <CodeView path={path} text={remote.data.text} />
        ))}
    </article>
  );
}
