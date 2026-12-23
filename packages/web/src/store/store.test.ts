// P-215: the sources and run slices, and the gates derived from them.

import { beforeEach, describe, expect, it } from 'vitest';
import type { SourceRecord } from '../api/repos.js';
import type { ActivityEvent, MergeState } from '@repo-stitcher/shared';
import { applyEvent, IDLE_RUN, MAX_ACTIVITY, useRunStore } from './run.js';
import { hasResolvedSource, useSourcesStore } from './selection.js';
import {
  canProceedSelection,
  canProceedSources,
  canStartMerge,
  conflictPaths,
  fileCount,
} from './selectors.js';

const READY_A: SourceRecord = { id: 'r1', kind: 'local', path: '/tmp/rA', status: 'ready' };
const READY_B: SourceRecord = { id: 'r2', kind: 'local', path: '/tmp/rB', status: 'ready' };

describe('store', () => {
  beforeEach(() => {
    useSourcesStore.getState().reset();
    useRunStore.getState().reset();
  });

  it('sources slice', () => {
    const initial = useSourcesStore.getState();
    expect(initial.sourcesA).toEqual([]);
    expect(initial.sourcesB).toEqual([]);
    expect(hasResolvedSource(initial.sourcesA)).toBe(false);

    useSourcesStore.getState().addSource('A', READY_A);
    expect(useSourcesStore.getState().sourcesA).toEqual([READY_A]);
    useSourcesStore.getState().addSource('A', READY_A); // same id — deduped
    expect(useSourcesStore.getState().sourcesA).toHaveLength(1);
    expect(hasResolvedSource(useSourcesStore.getState().sourcesA)).toBe(true);

    useSourcesStore.getState().addSource('B', READY_B);
    expect(canProceedSources(useSourcesStore.getState())).toBe(true);
  });

  it('selection toggle', () => {
    useSourcesStore.getState().togglePath('A', 'src/b.ts');
    useSourcesStore.getState().togglePath('A', 'a.ts'); // sorts ahead of src/b.ts
    expect(useSourcesStore.getState().selectionA).toEqual(['a.ts', 'src/b.ts']);

    useSourcesStore.getState().togglePath('A', 'a.ts');
    expect(useSourcesStore.getState().selectionA).toEqual(['src/b.ts']);

    useSourcesStore.getState().togglePath('B', 'keep.md');
    expect(useSourcesStore.getState().selectionB).toEqual(['keep.md']); // other slot untouched
    expect(useSourcesStore.getState().selectionA).toEqual(['src/b.ts']);
  });

  it('run status', () => {
    const { apply, setRun, setError } = useRunStore.getState();
    const run = (): MergeState => useRunStore.getState().run;
    expect(run().phase).toBe('idle');
    expect(useRunStore.getState().loaded).toBe(false);

    apply({ type: 'phase', phase: 'running' });
    apply({ type: 'progress', step: 'agent', status: 'running' });
    apply({ type: 'progress', step: 'agent', status: 'passed' });
    expect(run()).toMatchObject({ phase: 'running', stages: { agent: 'passed' } });

    setError('connection refused');
    expect(run().phase).toBe('running');
    setRun({ ...IDLE_RUN, phase: 'review' });
    expect(useRunStore.getState()).toMatchObject({ loaded: true, error: undefined });
    expect(run().phase).toBe('review');
  });

  it('a settled tool call replaces its first report', () => {
    const call = (status: 'running' | 'done'): ActivityEvent => ({
      type: 'tool',
      id: 't1',
      toolName: 'read_file',
      args: { path: 'a.ts' },
      status,
    });
    const once = applyEvent(applyEvent(IDLE_RUN, call('running')), call('done'));
    expect(once.activity).toEqual([call('done')]);
    expect(applyEvent(once, call('done'))).toEqual(once);
  });

  it('keeps only the newest activity', () => {
    let run = IDLE_RUN;
    for (let index = 0; index < MAX_ACTIVITY + 5; index += 1) {
      run = applyEvent(run, { type: 'note', id: `n${index}`, text: `${index}` });
    }
    expect(run.activity).toHaveLength(MAX_ACTIVITY);
    expect(run.activity[0]?.id).toBe('n5');
  });

  it('selectors can proceed', () => {
    const empty = useSourcesStore.getState();
    expect(canProceedSources(empty)).toBe(false);
    expect(canProceedSelection(empty)).toBe(false);
    expect(canStartMerge(empty, useRunStore.getState())).toBe(false);

    useSourcesStore.getState().addSource('A', READY_A);
    useSourcesStore.getState().addSource('B', READY_B);
    const sources = useSourcesStore.getState();
    expect(canProceedSources(sources)).toBe(true);
    expect(canProceedSelection(sources)).toBe(false); // sources resolved, nothing checked yet

    useSourcesStore.getState().setSelection('A', ['a.ts']);
    useSourcesStore.getState().setSelection('B', ['b.ts']);
    const seeded = useSourcesStore.getState();
    expect(canProceedSelection(seeded)).toBe(true);
    expect(canStartMerge(seeded, useRunStore.getState())).toBe(true);

    for (const phase of ['running', 'review', 'revising', 'publishing'] as const) {
      useRunStore.getState().setRun({ ...IDLE_RUN, phase });
      expect(canStartMerge(seeded, useRunStore.getState())).toBe(false);
    }
    useRunStore.getState().setRun({ ...IDLE_RUN, phase: 'failed' });
    expect(canStartMerge(seeded, useRunStore.getState())).toBe(true);

    expect(fileCount('A')(seeded)).toBe(1);
    expect(fileCount('B')(seeded)).toBe(1);
  });

  it('conflict paths', () => {
    useSourcesStore.getState().setSelection('A', ['a.md', 'shared.md', 'zz.md']);
    useSourcesStore.getState().setSelection('B', ['b.md', 'shared.md', 'zz.md']);
    expect(conflictPaths(useSourcesStore.getState())).toEqual(['shared.md', 'zz.md']);

    useSourcesStore.getState().setSelection('B', ['only-b.md']);
    expect(conflictPaths(useSourcesStore.getState())).toEqual([]);
  });

  it('reset', () => {
    useSourcesStore.getState().addSource('A', READY_A);
    useSourcesStore.getState().setSelection('A', ['a.ts']);
    useRunStore.getState().setRun({ ...IDLE_RUN, phase: 'failed' });

    useSourcesStore.getState().reset();
    expect(useSourcesStore.getState()).toMatchObject({ sourcesA: [], selectionA: [] });
    useRunStore.getState().reset();
    expect(useRunStore.getState()).toMatchObject({ run: IDLE_RUN, loaded: false });
  });
});
