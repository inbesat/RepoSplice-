// P-212 — the selection store (A/B symmetry) tests.
//
// The four required scenarios from the phase spec:
//
//   it('tracks a and b')   it('canProceed gate')   it('swap a b')

import { describe, it, expect, beforeEach } from 'vitest';
import { canProceedSourceSelection, useSourcesStore } from './selection.js';
import type { SourceRecord } from '../api/repos.js';

const GITHUB: Omit<SourceRecord, 'id'> = {
  kind: 'github',
  repo: 'vercel/ai',
  ref: 'main',
  status: 'ready',
};
const LOCAL: Omit<SourceRecord, 'id'> = {
  kind: 'local',
  path: 'repos/a',
  status: 'ready',
};

describe('P-212 selection store', () => {
  beforeEach(() => {
    useSourcesStore.getState().reset();
  });

  it('tracks a and b', () => {
    useSourcesStore.getState().addSource('A', { ...GITHUB, id: 'a-1' });
    useSourcesStore.getState().addSource('B', { ...LOCAL, id: 'b-1' });
    const state = useSourcesStore.getState();
    expect(state.sourcesA.map(record => record.id)).toEqual(['a-1']);
    expect(state.sourcesB.map(record => record.id)).toEqual(['b-1']);

    // The dedupe is PER SLOT: re-adding the same id to A changes nothing,…
    useSourcesStore.getState().addSource('A', { ...GITHUB, id: 'a-1' });
    expect(useSourcesStore.getState().sourcesA).toHaveLength(1);
    // …while the same id in B is a distinct slot's entry.
    useSourcesStore.getState().addSource('B', { ...LOCAL, id: 'a-1' });
    expect(useSourcesStore.getState().sourcesB.map(record => record.id)).toEqual(['b-1', 'a-1']);
  });

  it('canProceed gate', () => {
    // Neither slot: no.
    expect(canProceedSourceSelection(useSourcesStore.getState())).toBe(false);
    // A only: no — the merge needs both.
    useSourcesStore.getState().addSource('A', { ...GITHUB, id: 'a-1' });
    expect(canProceedSourceSelection(useSourcesStore.getState())).toBe(false);
    // B resolved: gate opens.
    useSourcesStore.getState().addSource('B', { ...LOCAL, id: 'b-1' });
    expect(canProceedSourceSelection(useSourcesStore.getState())).toBe(true);
    // A slot holding only UNRESOLVED records does not count ('chosen ref' =
    // a resolved source; local sources carry a path, not a ref).
    useSourcesStore.getState().reset();
    useSourcesStore.getState().addSource('A', { ...GITHUB, id: 'a-p', status: 'pending' });
    useSourcesStore.getState().addSource('B', { ...LOCAL, id: 'b-1' });
    expect(canProceedSourceSelection(useSourcesStore.getState())).toBe(false);
  });

  it('swap a b', () => {
    useSourcesStore.getState().addSource('A', { ...GITHUB, id: 'a-1' });
    useSourcesStore.getState().addSource('B', { ...LOCAL, id: 'b-1' });
    useSourcesStore.getState().swapAB();
    const state = useSourcesStore.getState();
    expect(state.sourcesA.map(record => record.id)).toEqual(['b-1']);
    expect(state.sourcesB.map(record => record.id)).toEqual(['a-1']);
  });

  it('drops the chosen files when a source changes', () => {
    const { addSource, setSelection, chooseSource, swapAB } = useSourcesStore.getState();
    const files = (): readonly (readonly string[])[] => {
      const { selectionA, selectionB } = useSourcesStore.getState();
      return [selectionA, selectionB];
    };
    addSource('A', { ...GITHUB, id: 'a-1' });
    addSource('B', { ...LOCAL, id: 'b-1' });
    setSelection('A', ['one.ts']);
    setSelection('B', ['two.ts']);
    swapAB();
    expect(files()).toEqual([[], []]);

    setSelection('A', ['one.ts']);
    chooseSource('A', { ...GITHUB, id: 'a-2', repo: 'acme/other' });
    expect(useSourcesStore.getState().sourcesA[0]?.id).toBe('a-2');
    expect(files()).toEqual([[], []]);
  });

  it('keeps the chosen files when the same source is chosen again', () => {
    const { addSource, setSelection, chooseSource } = useSourcesStore.getState();
    addSource('A', { ...GITHUB, id: 'a-1' });
    setSelection('A', ['one.ts']);
    chooseSource('A', { ...GITHUB, id: 'a-1' });
    chooseSource('A', { ...GITHUB, id: 'a-3', status: 'pending' });
    expect(useSourcesStore.getState().selectionA).toEqual(['one.ts']);
  });
});
