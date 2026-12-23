// P-211: the repository calls. They throw with the server's own message, which the picker
// shows as it is.

import type { SourceRecord } from '@repo-stitcher/shared';

export type { SourceRecord };

/** GET /api/repos/sources — every source the CLI knows about. */
export async function listSources(): Promise<SourceRecord[]> {
  const response = await fetch('/api/repos/sources');
  if (!response.ok) throw new Error(`listSources failed: ${response.status}`);
  const body = (await response.json()) as { sources?: SourceRecord[] };
  return body.sources ?? [];
}

/** POST /api/repos/from-url — add a GitHub source (owner/repo + ref). */
export async function addSourceUrl(input: {
  ownerRepo: string;
  ref?: string;
}): Promise<SourceRecord> {
  const response = await fetch('/api/repos/from-url', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(await describeFailure(response));
  return (await response.json()) as SourceRecord;
}

/** POST /api/repos/local — add a local filesystem source. */
export async function addSourcePath(input: { path: string }): Promise<SourceRecord> {
  const response = await fetch('/api/repos/local', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(await describeFailure(response));
  return (await response.json()) as SourceRecord;
}

/** The server's `message` when it speaks JSON, else the status line. */
export async function describeFailure(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string };
    if (body.message !== undefined) return body.message;
  } catch {
    // Non-JSON body — fall through to the status text.
  }
  return `${response.status} ${response.statusText}`;
}

/** The last segment is enough to recognise a repository in a narrow cell. */
export function shortName(source: SourceRecord): string {
  return lastPart(source.repo ?? source.path ?? source.id);
}

/** The last part of a path or an "owner/name". */
export function lastPart(name: string): string {
  return (
    name
      .split(/[\\/]/)
      .filter(part => part !== '')
      .at(-1) ?? name
  );
}
