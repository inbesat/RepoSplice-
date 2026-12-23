// P-215: the run slice. The server owns the run; this is a copy of its MergeState kept
// current by the socket, so a reload or a second tab shows the same thing.

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type {
  ActivityEvent,
  MergePhase,
  MergeState,
  MergeStreamEvent,
} from '@repo-stitcher/shared';

/** Matches the server's own cap, so a long run cannot grow the page without bound. */
export const MAX_ACTIVITY = 1_000;

export const IDLE_RUN: MergeState = { phase: 'idle', stages: {}, activity: [] };

/** Phases in which the server refuses to start another run. */
const OPEN: ReadonlySet<MergePhase> = new Set(['running', 'review', 'revising', 'publishing']);

/** Phases in which the pipeline is doing work. */
const WORKING: ReadonlySet<MergePhase> = new Set(['running', 'revising', 'publishing']);

export function isOpen(phase: MergePhase): boolean {
  return OPEN.has(phase);
}

export function isWorking(phase: MergePhase): boolean {
  return WORKING.has(phase);
}

/** A tool call is sent again when it settles, so an entry with a known id replaces it. */
function record(activity: readonly ActivityEvent[], event: ActivityEvent): ActivityEvent[] {
  const at = activity.findIndex(entry => entry.id === event.id);
  if (at >= 0) return activity.map((entry, index) => (index === at ? event : entry));
  return [...activity, event].slice(-MAX_ACTIVITY);
}

/** Apply one socket event. Replaying an event that is already applied is harmless. */
export function applyEvent(run: MergeState, event: MergeStreamEvent): MergeState {
  switch (event.type) {
    case 'phase':
      return { ...run, phase: event.phase };
    case 'progress':
      return { ...run, stages: { ...run.stages, [event.step]: event.status } };
    case 'reasoning':
    case 'tool':
    case 'note':
      return { ...run, activity: record(run.activity, event) };
    default:
      return run;
  }
}

export interface RunState {
  readonly run: MergeState;
  /** False until the server has answered once. */
  readonly loaded: boolean;
  /** Why the last read failed, while it is failing. */
  readonly error: string | undefined;
  setRun: (run: MergeState) => void;
  apply: (event: MergeStreamEvent) => void;
  setError: (message: string) => void;
  reset: () => void;
}

export const useRunStore = create<RunState>()(
  devtools(
    set => ({
      run: IDLE_RUN,
      loaded: false,
      error: undefined,
      setRun: run => set({ run, loaded: true, error: undefined }),
      apply: event => set(state => ({ run: applyEvent(state.run, event) })),
      setError: message => set({ error: message }),
      reset: () => set({ run: IDLE_RUN, loaded: false, error: undefined }),
    }),
    { name: 'stitch-run' }
  )
);
