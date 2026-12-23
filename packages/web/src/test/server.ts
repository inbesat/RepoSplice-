// A stand-in for the RepoSplice server. Tests give each endpoint an answer and read back
// what the page sent, so no test needs to know how a call is made.

import { vi } from 'vitest';

export interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

/** Answer with an error status and the message shape the server uses. */
export class Refusal {
  constructor(
    readonly status: number,
    readonly message: string
  ) {}
}

type Answer = unknown | ((call: Call) => unknown);

/**
 * Stub `fetch`. A key is `/api/path` or `POST /api/path`; the query string is ignored.
 * An endpoint without an answer is refused with a 404, as the real server does.
 */
export function serve(answers: Record<string, Answer>): {
  readonly calls: Call[];
  sent: (path: string) => unknown[];
} {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
      const call: Call = {
        method: init?.method ?? 'GET',
        path: `${url.pathname}${url.search}`,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const found = answers[`${call.method} ${url.pathname}`] ?? answers[url.pathname];
      const answer =
        found === undefined
          ? new Refusal(404, `No answer for ${url.pathname}`)
          : typeof found === 'function'
            ? await (found as (call: Call) => unknown)(call)
            : found;
      return answer instanceof Refusal
        ? Response.json({ message: answer.message }, { status: answer.status })
        : Response.json(answer);
    })
  );
  return {
    calls,
    sent: path =>
      calls
        .filter(call => call.path.split('?')[0] === path && call.method !== 'GET')
        .map(call => call.body),
  };
}
