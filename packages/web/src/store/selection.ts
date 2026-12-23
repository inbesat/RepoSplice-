// P-212 — the selection slice of the P-215 store: the sources for BOTH slots
// plus the A/B symmetry the merge flow needs. This is the phase's own file
// name; P-211's `sources.ts` (the A-only seed) is re-exported through it.
//
// THE 'CHOSEN REF' RECONCILIATION: the spec's `canProceedSourceSelection =
// sourcesA.some(chosen ref) && sourcesB.some(...)` is read as "each slot holds
// a RESOLVED source" — `status === 'ready'`. A local source carries a `path`,
// not a `ref`, so counting refs alone would deadlock the local-path flow.
//
// Files belong to a repository, so changing a source clears what was picked from it.

import { create } from 'zustand';
import { createJSONStorage, devtools, persist } from 'zustand/middleware';
import type { SourceRecord } from '../api/repos.js';

// P-214 SELECTIONS: `selectionA`/`selectionB` hold the repo-relative FILE
// paths the user checked per slot (sorted) — the path-keyed, slot-keyed
// contract finalized HERE per the handoff ("keep the store keys stable for
// merge P-192/provenance P-181"). Core's P-148 `FileSelection`
// (`files: SelectedFile[]` with a `SourceRepo` each) is built at MERGE time by
// P-192/P-216; the store carries the stable raw shape. Clearing a slot's
// source also clears its selection (a selection without a source is
// meaningless).

export type SourceSlot = 'A' | 'B';

export interface SourcesState {
  readonly sourcesA: readonly SourceRecord[];
  readonly sourcesB: readonly SourceRecord[];
  /** Repo-relative checked file paths per slot (sorted). */
  readonly selectionA: readonly string[];
  readonly selectionB: readonly string[];
  /** Append a resolved source to the slot's list (first call per record wins). */
  addSource: (slot: SourceSlot, record: SourceRecord) => void;
  /** Choose a ready source as the first record in its slot. */
  chooseSource: (slot: SourceSlot, record: SourceRecord) => void;
  /** Exchange the two slots (used when the sources were entered in the wrong order). */
  swapAB: () => void;
  /** P-215's `reset` seed. */
  reset: () => void;
  /** Replace the slot's checked file paths (sorted). */
  setSelection: (slot: SourceSlot, paths: readonly string[]) => void;
  /** Add/remove one repo-relative path from the slot's selection (sorted). */
  togglePath: (slot: SourceSlot, path: string) => void;
}

/** A slot is usable when it holds at least one RESOLVED source. */
export function hasResolvedSource(list: readonly SourceRecord[]): boolean {
  return list.some(record => record.status === 'ready');
}

/** The Select step opens only when BOTH slots hold a resolved source. */
export function canProceedSourceSelection(state: {
  readonly sourcesA: readonly SourceRecord[];
  readonly sourcesB: readonly SourceRecord[];
}): boolean {
  return hasResolvedSource(state.sourcesA) && hasResolvedSource(state.sourcesB);
}

export const useSourcesStore = create<SourcesState>()(
  devtools(
    persist(
      set => ({
        sourcesA: [],
        sourcesB: [],
        selectionA: [],
        selectionB: [],
        addSource: (slot, record) =>
          set(state => {
            const list = slot === 'A' ? state.sourcesA : state.sourcesB;
            if (list.some(existing => existing.id === record.id)) return state;
            const cleared = { selectionA: [], selectionB: [] }; // source changed — selections are stale
            return slot === 'A'
              ? { sourcesA: [...state.sourcesA, record], ...cleared }
              : { sourcesB: [...state.sourcesB, record], ...cleared };
          }),
        chooseSource: (slot, record) =>
          set(state => {
            const key = slot === 'A' ? 'sourcesA' : 'sourcesB';
            const list = state[key];
            if (record.status !== 'ready' || list[0]?.id === record.id) return state;
            return {
              [key]: [record, ...list.filter(existing => existing.id !== record.id)],
              selectionA: [],
              selectionB: [],
            };
          }),
        swapAB: () =>
          set(state => ({
            sourcesA: state.sourcesB,
            sourcesB: state.sourcesA,
            selectionA: [],
            selectionB: [],
          })),
        reset: () => set({ sourcesA: [], sourcesB: [], selectionA: [], selectionB: [] }),
        setSelection: (slot, paths) =>
          set(state => {
            const next = [...paths].sort();
            const current = slot === 'A' ? state.selectionA : state.selectionB;
            if (
              current.length === next.length &&
              current.every((path, index) => path === next[index])
            ) {
              return state; // identical content — skip the re-render loop
            }
            return slot === 'A' ? { selectionA: next } : { selectionB: next };
          }),
        togglePath: (slot, path) =>
          set(state => {
            const current = slot === 'A' ? state.selectionA : state.selectionB;
            const next = current.includes(path)
              ? current.filter(existing => existing !== path)
              : [...current, path].sort();
            return slot === 'A' ? { selectionA: next } : { selectionB: next };
          }),
      }),
      {
        name: 'stitch-source-selection',
        storage: createJSONStorage(() => sessionStorage),
        partialize: ({ sourcesA, sourcesB, selectionA, selectionB }) => ({
          sourcesA,
          sourcesB,
          selectionA,
          selectionB,
        }),
      }
    ),
    { name: 'stitch-sources' }
  )
);
