// P-216: keeps the run store in step with the server.
//
// The socket carries small events; the server's own state is re-read on every phase
// change and every reconnect, because a summary or an error is only in that state and
// events sent while the socket was down are gone.

import { useEffect } from 'react';
import type { MergeStreamEvent } from '@repo-stitcher/shared';
import { getMergeState } from '../api/merge.js';
import { wsClient } from '../lib/ws.js';
import { useRunStore } from '../store/run.js';

export const MERGE_TOPIC = 'merge';

export interface RunFeed {
  subscribe: (handler: (event: MergeStreamEvent) => void) => () => void;
  /** Called each time the connection opens. */
  onOpen: (handler: () => void) => () => void;
}

export const socketFeed: RunFeed = {
  subscribe: handler => {
    if (typeof WebSocket === 'undefined') return () => undefined;
    const off = wsClient.subscribe<MergeStreamEvent>(MERGE_TOPIC, handler);
    wsClient.connect();
    return off;
  },
  onOpen: handler =>
    wsClient.onStatus(status => {
      if (status === 'open') handler();
    }),
};

/** Follow the server's run until the returned function is called. */
export function followRun(feed: RunFeed): () => void {
  const { apply, setRun, setError } = useRunStore.getState();
  let stopped = false;
  let reading = false;
  let again = false;
  // Events that arrive during a read are newer than the answer, so they go on top of it.
  let during: MergeStreamEvent[] = [];

  const read = (): void => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    during = [];
    getMergeState()
      .then(run => {
        if (stopped) return;
        setRun(run);
        for (const event of during) apply(event);
      })
      .catch((cause: unknown) => {
        if (!stopped) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        reading = false;
        if (again && !stopped) {
          again = false;
          read();
        }
      });
  };

  const off = feed.subscribe(event => {
    if (reading) during.push(event);
    apply(event);
    if (event.type === 'phase') read();
  });
  const offOpen = feed.onOpen(read);
  read();
  return () => {
    stopped = true;
    off();
    offOpen();
  };
}

/** Mounted once, by the shell. */
export function useRunSync(feed: RunFeed = socketFeed): void {
  useEffect(() => followRun(feed), [feed]);
}
