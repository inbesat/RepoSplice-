// P-217: the files a run wrote, grouped by who wrote them, beside the one being read. It
// only shows files; Review decides what happens to them.

import { useMemo, useState, type JSX } from 'react';
import type { ProposedFile } from '../api/merge.js';
import type { ConfidenceView } from '../api/confidence.js';
import { ConfidenceBadge } from './ConfidenceBadge.js';
import { DiffHunk, KIND_LABEL } from './DiffHunk.js';
import { PathText } from './kit.js';

/** A run may attach a confidence score to a file (P-352). */
export type ViewedFile = ProposedFile & { readonly confidence?: ConfidenceView };

const GROUPS: readonly { origin: ProposedFile['origin']; label: string }[] = [
  { origin: 'agent', label: 'Written by the agent' },
  { origin: 'generated', label: 'Made by RepoSplice' },
];

export function DiffViewer({
  files,
  excluded,
  onToggle,
}: {
  readonly files: readonly ViewedFile[];
  readonly excluded?: ReadonlySet<string>;
  /** Given while a proposal can still change. Only the agent's files can be left out. */
  readonly onToggle?: (path: string) => void;
}): JSX.Element {
  const [activePath, setActivePath] = useState<string | undefined>();
  const [splitView, setSplitView] = useState(false);
  const [ignoreWs, setIgnoreWs] = useState(false);
  const groups = useMemo(
    () =>
      GROUPS.map(group => ({
        ...group,
        files: files.filter(file => file.origin === group.origin),
      })).filter(group => group.files.length > 0),
    [files]
  );
  const active = files.find(file => file.path === activePath) ?? groups[0]?.files[0];

  if (active === undefined) {
    return (
      <p className="text-muted">No files were written. The chosen files were only combined.</p>
    );
  }
  return (
    <section aria-label="Changes" data-view={splitView ? 'split' : 'unified'}>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1">
        <div className="segmented" role="group" aria-label="Layout">
          <button type="button" aria-pressed={!splitView} onClick={() => setSplitView(false)}>
            One column
          </button>
          <button type="button" aria-pressed={splitView} onClick={() => setSplitView(true)}>
            Side by side
          </button>
        </div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={ignoreWs}
            onChange={event => setIgnoreWs(event.target.checked)}
          />
          Ignore spaces and tabs
        </label>
      </div>
      <div className="diff-layout">
        <nav aria-label="Written files" className="stitch-scroll max-h-[70dvh] overflow-y-auto">
          {groups.map(group => (
            <div key={group.origin} className="mb-4">
              <h2 className="mb-1 font-semibold">
                {group.label} ({group.files.length})
              </h2>
              <ul>
                {group.files.map(file => {
                  const out = excluded?.has(file.path) === true;
                  return (
                    <li key={file.path} className="flex items-center gap-1">
                      {onToggle !== undefined && file.origin === 'agent' && (
                        <label className="grid min-h-11 min-w-11 place-items-center">
                          <input
                            type="checkbox"
                            className="h-[1.125rem] w-[1.125rem]"
                            checked={!out}
                            onChange={() => onToggle(file.path)}
                            aria-label={`Keep ${file.path}`}
                          />
                        </label>
                      )}
                      <button
                        type="button"
                        className="file-button"
                        data-testid={`rail-${file.path}`}
                        aria-current={file === active}
                        onClick={() => setActivePath(file.path)}
                      >
                        <span className={`path min-w-0 flex-1 ${out ? 'line-through' : ''}`}>
                          <PathText path={file.path} />
                        </span>
                        {file.confidence !== undefined && (
                          <ConfidenceBadge confidence={file.confidence} />
                        )}
                        <span className="hint">{out ? 'left out' : KIND_LABEL[file.kind]}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <DiffHunk key={active.path} file={active} splitView={splitView} ignoreWs={ignoreWs} />
      </div>
    </section>
  );
}
