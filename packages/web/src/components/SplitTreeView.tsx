// P-214: both file trees side by side, stacked on a narrow screen.

import { useCallback, useMemo, useState } from 'react';
import type { JSX } from 'react';
import { shortName, type SourceRecord } from '../api/repos.js';
import type { TreeEntry } from '../api/tree.js';
import type { SourceSlot } from '../store/sources.js';
import { FileTree } from './FileTree.js';
import { sourceName } from './RepoPicker.js';
import { Origin, plural } from './kit.js';

export interface SplitTreeViewProps {
  readonly sourceA: SourceRecord;
  readonly sourceB: SourceRecord;
  readonly selectionA: readonly string[];
  readonly selectionB: readonly string[];
  readonly onSelection: (slot: SourceSlot, paths: readonly string[]) => void;
}

export function SplitTreeView(props: SplitTreeViewProps): JSX.Element {
  const [entriesA, setEntriesA] = useState<readonly TreeEntry[]>([]);
  const [entriesB, setEntriesB] = useState<readonly TreeEntry[]>([]);
  const [mark, setMark] = useState(false);

  const shared = useMemo(() => {
    const inA = new Set(entriesA.filter(entry => entry.type === 'file').map(entry => entry.path));
    return entriesB
      .filter(entry => entry.type === 'file' && inA.has(entry.path))
      .map(entry => entry.path);
  }, [entriesA, entriesB]);

  const { onSelection } = props;
  const selectA = useCallback((paths: readonly string[]) => onSelection('A', paths), [onSelection]);
  const selectB = useCallback((paths: readonly string[]) => onSelection('B', paths), [onSelection]);

  const side = (
    slot: SourceSlot,
    source: SourceRecord,
    selection: readonly string[],
    onSelectionChange: (paths: readonly string[]) => void,
    onLoaded: (entries: readonly TreeEntry[]) => void
  ): JSX.Element => (
    <section aria-label={`Files from ${slot}`} className="pane pane-body">
      <h2 className="text-title mb-3 flex items-start gap-2 font-semibold">
        <span className="mt-0.5">
          <Origin of={slot} />
        </span>
        <span className="min-w-0">
          {shortName(source)}
          <span className="path hint block font-normal">{sourceName(source)}</span>
        </span>
      </h2>
      <FileTree
        key={source.id}
        source={source}
        selection={selection}
        onSelectionChange={onSelectionChange}
        onLoaded={onLoaded}
        height={440}
        {...(mark ? { highlightPaths: shared } : {})}
      />
    </section>
  );

  return (
    <>
      <div className="grid items-start gap-5 md:grid-cols-2">
        {side('A', props.sourceA, props.selectionA, selectA, setEntriesA)}
        {side('B', props.sourceB, props.selectionB, selectB, setEntriesB)}
      </div>
      {shared.length > 0 && (
        <label className="check-row mt-2 w-fit">
          <input type="checkbox" checked={mark} onChange={event => setMark(event.target.checked)} />
          Mark the {plural(shared.length, 'path')} that exist in both
        </label>
      )}
    </>
  );
}
