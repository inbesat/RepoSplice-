// P-213: the file tree for one repository. react-arborist owns which folders are open;
// this component owns only the checked file paths.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { HTMLAttributes, JSX, KeyboardEvent, ReactNode } from 'react';
import { Tree } from 'react-arborist';
import type { NodeApi, NodeRendererProps, TreeApi } from 'react-arborist';
import type { SourceRecord } from '../api/repos.js';
import { getTree, getTreePage } from '../api/tree.js';
import type { TreeEntry } from '../api/tree.js';
import { useVirtualTree } from '../hooks/useVirtualTree.js';
import { useViewport } from '../hooks/useViewport.js';
import { Notice, plural } from './kit.js';
import { TreeNode, formatSize } from './TreeNode.js';
import type { TreeNodeData } from './TreeNode.js';

/** Folders are opened for this many search results. */
const MAX_REVEALED = 200;

export interface FileTreeProps {
  readonly source: SourceRecord;
  readonly selection?: readonly string[];
  /** Called with the sorted list of checked FILE paths after every change. */
  readonly onSelectionChange?: (paths: readonly string[]) => void;
  /** Called once per successful load with the flat entry list (P-214 cross-highlight). */
  readonly onLoaded?: (entries: readonly TreeEntry[]) => void;
  /** FILE paths to spotlight (present in both sources — P-214 cross-highlight). */
  readonly highlightPaths?: readonly string[];
  /** Viewport height in px (virtualization) — default 400. */
  readonly height?: number;
  /**
   * P-232: receives the arborist TreeApi instance (programmatic control —
   * filter scroll today, general use later).
   */
  readonly apiRef?: { current: TreeApi<TreeNodeData> | null };
}

/** Derive the hierarchy from the flat list. Folders come first, then names in order. */
export function buildTree(entries: readonly TreeEntry[]): TreeNodeData[] {
  type Draft = Omit<TreeNodeData, 'children'> & { children?: Draft[] };
  const roots: Draft[] = [];
  const folders = new Map<string, Draft>();
  const siblingsOf = (path: string): Draft[] => {
    const cut = path.lastIndexOf('/');
    return cut < 0 ? roots : (folder(path.slice(0, cut)).children ??= []);
  };
  const folder = (path: string): Draft => {
    const known = folders.get(path);
    if (known !== undefined) return known;
    const made: Draft = {
      id: path,
      name: lastSegment(path),
      path,
      type: 'dir',
      size: 0,
      children: [],
    };
    folders.set(path, made);
    siblingsOf(path).push(made);
    return made;
  };
  for (const { path, type, size } of entries) {
    if (type === 'dir') folder(path);
    else siblingsOf(path).push({ id: path, name: lastSegment(path), path, type, size });
  }
  for (const made of folders.values()) made.children?.sort(dirsFirst);
  return roots.sort(dirsFirst);
}

function lastSegment(path: string): string {
  return path.split('/').at(-1) ?? path;
}

function dirsFirst(
  a: Pick<TreeNodeData, 'type' | 'name'>,
  b: Pick<TreeNodeData, 'type' | 'name'>
): number {
  if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
  return a.name.localeCompare(b.name);
}

export function FileTree({
  source,
  selection,
  onSelectionChange,
  onLoaded,
  highlightPaths,
  height = 400,
  apiRef,
}: FileTreeProps): JSX.Element {
  const [entries, setEntries] = useState<readonly TreeEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localChecked, setLocalChecked] = useState<ReadonlySet<string>>(new Set());
  const checked = useMemo(
    () => (selection === undefined ? localChecked : new Set(selection)),
    [selection, localChecked]
  );
  // P-232: debounced 'find file' filter + the arborist ref for programmatic
  // open/scroll (filter auto-navigation and tests).
  const [rawFilter, setRawFilter] = useState('');
  const [query, setQuery] = useState('');
  const [round, setRound] = useState(0);
  const searchId = useId();
  // A row is a tap target on a touch screen.
  const rowHeight = useViewport() === 'wide' ? 32 : 44;
  const treeRef = useRef<TreeApi<TreeNodeData> | null>(null);

  useEffect(() => {
    let cancelled = false;
    setEntries(null);
    setError(null);
    getTree(source.id, source.ref)
      .then(result => {
        if (cancelled) return;
        setEntries(result);
        onLoaded?.(result);
      })
      .catch(cause => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
    // onLoaded is omitted from deps on purpose: the parent's handler is
    // stable and a re-call on its identity change would double-fire the
    // load report.
  }, [source.id, source.ref, round]);

  // P-232: 200 ms debounce between typing and filtering.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(rawFilter.trim().toLowerCase()), 200);
    return () => window.clearTimeout(timer);
  }, [rawFilter]);

  // P-232: lazy dir hydration — the paginated contract fetches one dir and
  // the fetched entries MERGE into the flat list; the hook's handleToggled
  // only fires this when the dir had no recorded children.
  const vtree = useVirtualTree(entries ?? [], {
    onDemand: dir =>
      getTreePage(source.id, dir).then(page => {
        setEntries(prev => {
          const known = new Set((prev ?? []).map(entry => entry.path));
          const fresh = page.entries.filter(entry => !known.has(entry.path));
          return [...(prev ?? []), ...fresh];
        });
        return page.entries;
      }),
  });

  // P-232: when a filter is active, the tree contains only matching files
  // plus their ancestor dirs; ancestors auto-open and the first match is
  // scrolled into the fixed-size window.
  const filteredEntries = useMemo(() => {
    if (query === '') return entries ?? [];
    const list = entries ?? [];
    const matches = list.filter(
      entry => entry.type === 'file' && entry.path.toLowerCase().includes(query)
    );
    const keep = new Set<string>();
    for (const entry of matches) {
      keep.add(entry.path);
      const segments = entry.path.split('/');
      for (let index = 1; index < segments.length; index += 1) {
        keep.add(segments.slice(0, index).join('/'));
      }
    }
    return list.filter(entry => keep.has(entry.path));
  }, [entries, query]);

  // Open the folders around what was found and bring the first one into view.
  useEffect(() => {
    const api = treeRef.current;
    if (api === null || query === '') return;
    const found = filteredEntries.filter(entry => entry.type === 'file').slice(0, MAX_REVEALED);
    for (const { path } of found) {
      const segments = path.split('/');
      for (let index = 1; index < segments.length; index += 1) {
        api.open(segments.slice(0, index).join('/'));
      }
    }
    if (found[0] !== undefined) {
      // Nothing to scroll without a layout, as in the unit tests.
      void Promise.resolve(api.scrollTo(found[0].path)).catch(() => undefined);
    }
  }, [filteredEntries, query]);

  // Publish the api instance for the caller (tests use it to force scrolls).
  useEffect(() => {
    if (apiRef !== undefined) apiRef.current = treeRef.current;
  });

  const treeData = useMemo(() => buildTree(filteredEntries), [filteredEntries]);
  const fileEntries = useMemo(
    () => filteredEntries.filter(entry => entry.type === 'file'),
    [filteredEntries]
  );

  const applyChecked = (next: ReadonlySet<string>): void => {
    if (selection === undefined) setLocalChecked(next);
    onSelectionChange?.([...next].sort());
  };

  const toggleFile = (path: string): void => {
    const next = new Set(checked);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    applyChecked(next);
  };

  const descendantsOf = (dirPath: string): string[] =>
    fileEntries.filter(entry => entry.path.startsWith(`${dirPath}/`)).map(entry => entry.path);

  const toggleDir = (dirPath: string): void => {
    const descendants = descendantsOf(dirPath);
    const allChecked = descendants.every(path => checked.has(path));
    const next = new Set(checked);
    for (const path of descendants) {
      if (allChecked) next.delete(path);
      else next.add(path);
    }
    applyChecked(next);
  };

  const filePaths = fileEntries.map(entry => entry.path);
  const highlightSet = useMemo(() => new Set(highlightPaths ?? []), [highlightPaths]);
  const allSelected = filePaths.length > 0 && filePaths.every(path => checked.has(path));
  // With a search active this only touches the files found, so earlier picks survive.
  const toggleAll = (): void => {
    const next = new Set(checked);
    for (const path of filePaths) {
      if (allSelected) next.delete(path);
      else next.add(path);
    }
    applyChecked(next);
  };

  if (error !== null) {
    return (
      <div className="space-y-3">
        <Notice tone="danger">The files could not be listed. {error}</Notice>
        <button type="button" className="btn" onClick={() => setRound(value => value + 1)}>
          Try again
        </button>
      </div>
    );
  }
  if (entries === null) {
    return <p className="text-muted">Reading the files…</p>;
  }
  if (entries.length === 0) {
    return <p>This repository has no committed files. Choose another one on the Source page.</p>;
  }

  const allFiles = entries.filter(entry => entry.type === 'file');
  const selectedBytes = allFiles
    .filter(entry => checked.has(entry.path))
    .reduce((sum, entry) => sum + entry.size, 0);
  const header = (
    <div className="mb-3 space-y-3">
      <div>
        <label className="label" htmlFor={searchId}>
          Find a file
        </label>
        <input
          id={searchId}
          type="search"
          value={rawFilter}
          onChange={event => setRawFilter(event.target.value)}
          className="field"
          spellCheck={false}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <label className="check-row">
          <input
            type="checkbox"
            checked={allSelected}
            disabled={filePaths.length === 0}
            onChange={toggleAll}
          />
          {query === '' ? 'Select all' : `Select the ${filePaths.length} found`}
        </label>
        <span className="text-muted" data-testid="tree-counts" role="status">
          {checked.size} of {plural(allFiles.length, 'file')} selected, {formatSize(selectedBytes)}
        </span>
      </div>
    </div>
  );

  const rowRenderer = (rowProps: NodeRendererProps<TreeNodeData>): JSX.Element => {
    const { node } = rowProps;
    if (node.isLeaf) {
      return (
        <TreeNode
          {...rowProps}
          check={{ kind: 'file', checked: checked.has(node.data.path), onToggle: toggleFile }}
          cross={highlightSet.has(node.data.path)}
        />
      );
    }
    const descendants = descendantsOf(node.data.path);
    const state =
      descendants.length > 0 && descendants.every(path => checked.has(path))
        ? 'all'
        : descendants.some(path => checked.has(path))
          ? 'some'
          : 'none';
    return <TreeNode {...rowProps} check={{ kind: 'dir', state, onToggle: toggleDir }} />;
  };

  // P-231: the row wrapper owns the treeitem semantics (arborist's attrs)
  // plus native tree keyboard nav — Up/Down move focus between rows,
  // Right/Left expand/collapse a directory.
  const handleRowKeys = (
    event: KeyboardEvent<HTMLDivElement>,
    node: NodeApi<TreeNodeData>
  ): void => {
    const tree = event.currentTarget.closest<HTMLElement>('[role="tree"]');
    if (tree === null) return;
    const rows = [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    const index = rows.indexOf(event.currentTarget);
    if (event.key === 'ArrowDown' && index >= 0) {
      event.preventDefault();
      rows[index + 1]?.focus();
    } else if (event.key === 'ArrowUp' && index > 0) {
      event.preventDefault();
      rows[index - 1]?.focus();
    } else if (event.key === ' ' && event.target === event.currentTarget) {
      event.preventDefault();
      if (node.isLeaf) toggleFile(node.data.path);
      else toggleDir(node.data.path);
    } else if (event.key === 'ArrowRight' && !node.isLeaf && !node.isOpen) {
      event.preventDefault();
      node.toggle();
    } else if (event.key === 'ArrowLeft' && !node.isLeaf && node.isOpen) {
      event.preventDefault();
      node.toggle();
    }
  };

  const rowWrapper = ({
    node,
    attrs,
    innerRef,
    children,
  }: {
    node: NodeApi<TreeNodeData>;
    attrs: HTMLAttributes<HTMLDivElement>;
    innerRef: (n: HTMLDivElement | null) => void;
    children: ReactNode;
  }): JSX.Element => {
    // P-232: aria-posinset/aria-setsize from the hook's sibling map (keeps
    // SR navigation honest under virtualization).
    const info = vtree.siblingInfo(node.id);
    return (
      <div
        {...attrs}
        {...(info !== undefined ? { 'aria-posinset': info.pos, 'aria-setsize': info.size } : {})}
        ref={innerRef}
        onKeyDown={event => handleRowKeys(event, node)}
        onFocus={event => event.stopPropagation()}
        onClick={event => node.handleClick(event)}
      >
        {children}
      </div>
    );
  };

  return (
    <div>
      {header}
      {filePaths.length === 0 && query !== '' && <p>No file matches “{rawFilter.trim()}”.</p>}
      <Tree
        ref={treeRef}
        data={treeData}
        openByDefault={false}
        onToggle={id => {
          if (id !== null) vtree.handleToggled(id);
        }}
        rowHeight={rowHeight}
        indent={16}
        height={height}
        width="100%"
        disableDrag
        disableDrop
        disableEdit
        disableMultiSelection
        aria-label={`Files in ${source.repo ?? source.path ?? source.id}`}
        renderRow={rowWrapper}
      >
        {rowRenderer}
      </Tree>
    </div>
  );
}
