// P-213: one row of the file tree. react-arborist owns open state and indent; FileTree
// owns which files are checked.

import { useEffect, useRef } from 'react';
import type { JSX, MouseEvent } from 'react';
import type { NodeRendererProps } from 'react-arborist';
import { ChevronDown, ChevronRight } from 'lucide-react';

/** A node in the derived hierarchy FileTree builds from the flat entry list. */
export interface TreeNodeData {
  /** Unique id — the repo-relative path. */
  readonly id: string;
  /** Display name (last segment) — react-arborist's typeahead reads it. */
  readonly name: string;
  /** Repo-relative path (== id). */
  readonly path: string;
  readonly type: 'file' | 'dir';
  /** Files: bytes. Directories: 0. */
  readonly size: number;
  readonly children?: readonly TreeNodeData[];
}

/** `512` → `"512 B"`, `2048` → `"2 KB"`, `1.5e6` → `"1.5 MB"`. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

interface CheckState {
  kind: 'file';
  checked: boolean;
  onToggle: (path: string) => void;
}
interface CheckDirState {
  kind: 'dir';
  /** all / some / none — rendered as checked / indeterminate / unchecked. */
  state: 'all' | 'some' | 'none';
  onToggle: (path: string) => void;
}

export type TreeNodeProps = NodeRendererProps<TreeNodeData> & {
  check: CheckState | CheckDirState;
  /** File present in BOTH sources (P-214). */
  cross?: boolean;
};

/** Tri-state native checkbox: `indeterminate` is a DOM property, not an attr. */
function Check({
  state,
  onCheck,
  label,
}: {
  state: 'all' | 'some' | 'none';
  onCheck: () => void;
  label: string;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={state === 'all'}
      onChange={onCheck}
    />
  );
}

export function TreeNode({ style, node, check, cross = false }: TreeNodeProps): JSX.Element {
  const data = node.data;
  const toggleOpen = (event: MouseEvent): void => {
    event.stopPropagation();
    node.toggle();
  };
  return (
    <div style={style} data-cross={cross || undefined} className="tree-row">
      {node.isLeaf ? (
        <>
          {/* Lines file names up with folder names, which have a toggle. */}
          <span className="w-8 shrink-0" />
          <label className="flex h-full min-w-0 flex-1 items-center gap-2">
            <Check
              state={check.kind === 'file' && check.checked ? 'all' : 'none'}
              onCheck={() => check.kind === 'file' && check.onToggle(data.path)}
              label={data.path}
            />
            <span className="path truncate" title={data.path}>
              {data.name}
            </span>
          </label>
          {cross && <span className="text-caption text-muted">in both</span>}
          <span className="text-caption text-muted">{formatSize(data.size)}</span>
        </>
      ) : (
        <>
          <button
            type="button"
            className="tree-toggle"
            aria-label={`Toggle ${data.name}`}
            aria-expanded={node.isOpen}
            onClick={toggleOpen}
          >
            {node.isOpen ? (
              <ChevronDown size={16} aria-hidden="true" />
            ) : (
              <ChevronRight size={16} aria-hidden="true" />
            )}
          </button>
          <Check
            state={check.kind === 'dir' ? check.state : 'none'}
            onCheck={() => check.kind === 'dir' && check.onToggle(data.path)}
            label={data.path}
          />
          {/* The toggle button is the keyboard path; clicking the name is a shortcut. */}
          <span
            className="path flex h-full min-w-0 flex-1 cursor-pointer items-center truncate font-semibold"
            title={data.path}
            onClick={toggleOpen}
          >
            {data.name}/
          </span>
        </>
      )}
    </div>
  );
}
