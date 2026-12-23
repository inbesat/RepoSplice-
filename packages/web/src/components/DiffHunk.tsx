// P-217: one file of the proposal, as a diff or as the whole new file.

import ReactDiffViewer, {
  type ReactDiffViewerStylesOverride,
  type ReactDiffViewerStylesVariables,
} from 'react-diff-viewer-continued';
import { useState, type JSX } from 'react';
import type { ProposedFile } from '../api/merge.js';
import { CodeView } from './CodeView.js';
import { CopyButton } from './kit.js';

export const KIND_LABEL: Readonly<Record<ProposedFile['kind'], string>> = {
  add: 'new',
  modify: 'changed',
  delete: 'deleted',
};

/** CRLF to LF always; when ignoring whitespace, collapse runs and trim lines. */
export function normalizeText(text: string, ignoreWs: boolean): string {
  const lines = text.split(/\r?\n/);
  if (!ignoreWs) return lines.join('\n');
  return lines.map(line => line.replace(/[\t ]+/g, ' ').trim()).join('\n');
}

/** The final newline ends the last line. It does not start another one. */
function linesOf(text: string): string[] {
  if (text === '') return [];
  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
}

/** LCS change counts (2000-line cap; symmetric-difference fallback above). */
export function countChanges(oldText: string, newText: string): { added: number; deleted: number } {
  const a = linesOf(oldText);
  const b = linesOf(newText);
  const CAP = 2000;
  if (a.length > CAP || b.length > CAP) {
    const setA = new Set(a);
    const setB = new Set(b);
    let added = 0;
    let deleted = 0;
    for (const line of b) if (!setA.has(line)) added += 1;
    for (const line of a) if (!setB.has(line)) deleted += 1;
    return { added, deleted };
  }
  const m = a.length;
  const n = b.length;
  let prev = new Uint32Array(n + 1);
  let curr = new Uint32Array(n + 1);
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      const diag = prev[j + 1] ?? 0;
      const down = prev[j] ?? 0;
      const right = curr[j + 1] ?? 0;
      curr[j] = a[i] === b[j] ? diag + 1 : Math.max(down, right);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  const lcs = prev[0] ?? 0;
  return { added: n - lcs, deleted: m - lcs };
}

const tint = (role: string, amount: number): string =>
  `color-mix(in srgb, var(--${role}) ${amount}%, var(--surface))`;

/** The library's own light and dark palettes are replaced by our tokens, which switch themselves. */
const VARIABLES: ReactDiffViewerStylesVariables = {
  diffViewerBackground: 'var(--surface)',
  diffViewerColor: 'var(--text)',
  addedBackground: tint('success', 12),
  addedColor: 'var(--text)',
  removedBackground: tint('danger', 12),
  removedColor: 'var(--text)',
  changedBackground: tint('warning', 12),
  wordAddedBackground: tint('success', 28),
  wordRemovedBackground: tint('danger', 28),
  addedGutterBackground: tint('success', 20),
  removedGutterBackground: tint('danger', 20),
  gutterBackground: 'var(--bg)',
  gutterBackgroundDark: 'var(--bg)',
  highlightBackground: 'var(--bg)',
  highlightGutterBackground: 'var(--bg)',
  codeFoldGutterBackground: 'var(--bg)',
  codeFoldBackground: 'var(--bg)',
  emptyLineBackground: 'var(--bg)',
  gutterColor: 'var(--text)',
  addedGutterColor: 'var(--text)',
  removedGutterColor: 'var(--text)',
  codeFoldContentColor: 'var(--text)',
};

const mono = { fontFamily: 'var(--font-mono-stack)', fontSize: '0.8125rem' };

function stylesFor(splitView: boolean): ReactDiffViewerStylesOverride {
  return {
    variables: { light: VARIABLES, dark: VARIABLES },
    diffContainer: { minWidth: splitView ? '46rem' : '20rem' },
    contentText: mono,
    lineNumber: { ...mono, opacity: 1 },
  };
}

export function DiffHunk({
  file,
  splitView,
  ignoreWs,
}: {
  readonly file: ProposedFile;
  readonly splitView: boolean;
  readonly ignoreWs: boolean;
}): JSX.Element {
  const [whole, setWhole] = useState(false);
  const oldText = normalizeText(file.oldText ?? '', ignoreWs);
  const newText = normalizeText(file.newText ?? '', ignoreWs);
  const { added, deleted } = countChanges(oldText, newText);
  const readable = file.omitted !== true;

  return (
    <article data-testid={`diff-${file.path}`} className="pane">
      <header className="border-border flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
        <h2 className="path font-semibold">{file.path}</h2>
        <span className="hint">{KIND_LABEL[file.kind]}</span>
        {readable && (
          <span className="hint">
            {added} added, {deleted} removed
          </span>
        )}
        {readable && file.newText !== undefined && (
          <div className="ms-auto flex flex-wrap items-center gap-2">
            {file.kind === 'modify' && (
              <button
                type="button"
                className="btn btn-quiet"
                aria-pressed={whole}
                onClick={() => setWhole(value => !value)}
              >
                Whole file
              </button>
            )}
            <CopyButton text={file.newText} label="Copy file" />
          </div>
        )}
      </header>
      {!readable ? (
        <p className="pane-body text-muted">
          This file is too large to show, or it is not text. It is still part of the proposal.
        </p>
      ) : whole ? (
        <div className="pane-body">
          <CodeView path={file.path} text={file.newText ?? ''} />
        </div>
      ) : added + deleted === 0 ? (
        <p className="pane-body text-muted">
          {ignoreWs ? 'Only spaces and tabs changed in this file.' : 'This file is empty.'}
        </p>
      ) : (
        <div
          className="stitch-scroll max-h-[70dvh] overflow-auto"
          role="region"
          aria-label={`Changes in ${file.path}`}
          tabIndex={0}
        >
          <ReactDiffViewer
            oldValue={oldText}
            newValue={newText}
            splitView={splitView}
            hideSummary
            styles={stylesFor(splitView)}
          />
        </div>
      )}
    </article>
  );
}
