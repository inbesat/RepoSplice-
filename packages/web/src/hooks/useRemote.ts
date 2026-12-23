import { useCallback, useEffect, useState } from 'react';

export type Remote<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: T };

export function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Load once per `key`, and again on `reload`. An answer to an old key is dropped. */
export function useRemote<T>(load: () => Promise<T>, key = ''): [Remote<T>, () => void] {
  const [state, setState] = useState<Remote<T>>({ status: 'loading' });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    load()
      .then(data => {
        if (live) setState({ status: 'ready', data });
      })
      .catch((cause: unknown) => {
        if (live) setState({ status: 'error', message: messageOf(cause) });
      });
    return () => {
      live = false;
    };
    // `load` is usually written inline; `key` is what decides when to ask again.
  }, [key, round]);
  return [state, useCallback(() => setRound(value => value + 1), [])];
}
