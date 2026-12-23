import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MergeState, MergeStreamEvent } from '@repo-stitcher/shared';
import { followRun, type RunFeed } from './useRunSync.js';
import { IDLE_RUN, useRunStore } from '../store/run.js';
import { Refusal, serve } from '../test/server.js';

/** A feed the test speaks through. */
function feed(): RunFeed & { send: (event: MergeStreamEvent) => void; open: () => void } {
  let handler: (event: MergeStreamEvent) => void = () => undefined;
  let opened: () => void = () => undefined;
  return {
    subscribe: next => {
      handler = next;
      return () => (handler = () => undefined);
    },
    onOpen: next => {
      opened = next;
      return () => (opened = () => undefined);
    },
    send: event => handler(event),
    open: () => opened(),
  };
}

const phase = (): string => useRunStore.getState().run.phase;

beforeEach(() => useRunStore.getState().reset());
afterEach(() => vi.unstubAllGlobals());

describe('followRun', () => {
  it('reads the run, then again on each phase change and each reconnect', async () => {
    let current: MergeState = { ...IDLE_RUN, phase: 'running' };
    const server = serve({ '/api/merge/current': () => current });
    const live = feed();
    const stop = followRun(live);
    await vi.waitFor(() => expect(phase()).toBe('running'));

    current = { ...IDLE_RUN, phase: 'published', summary: { outputPath: '/out' } as never };
    live.send({ type: 'phase', phase: 'published' });
    await vi.waitFor(() => expect(useRunStore.getState().run.summary).toBeDefined());

    const reads = server.calls.length;
    live.open();
    await vi.waitFor(() => expect(server.calls.length).toBe(reads + 1));
    stop();
  });

  it('puts events that arrive during a read on top of its answer', async () => {
    let answer: (run: MergeState) => void = () => undefined;
    serve({ '/api/merge/current': () => new Promise(resolve => (answer = resolve)) });
    const live = feed();
    const stop = followRun(live);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    live.send({ type: 'progress', step: 'agent', status: 'running' });
    answer({ ...IDLE_RUN, phase: 'running', stages: { config: 'passed' } });
    await vi.waitFor(() => expect(useRunStore.getState().loaded).toBe(true));
    expect(useRunStore.getState().run.stages).toEqual({ config: 'passed', agent: 'running' });
    stop();
  });

  it('reports a failed read, and recovers on reconnect', async () => {
    let down = true;
    serve({ '/api/merge/current': () => (down ? new Refusal(503, 'starting') : IDLE_RUN) });
    const live = feed();
    const stop = followRun(live);
    await vi.waitFor(() => expect(useRunStore.getState().error).toBeDefined());
    down = false;
    await vi.waitFor(() => {
      live.open();
      expect(useRunStore.getState().error).toBeUndefined();
    });
    stop();
  });

  it('ignores everything once stopped', async () => {
    serve({ '/api/merge/current': { ...IDLE_RUN, phase: 'running' } });
    const live = feed();
    followRun(live)();
    live.send({ type: 'phase', phase: 'failed' });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(phase()).toBe('idle');
  });
});
