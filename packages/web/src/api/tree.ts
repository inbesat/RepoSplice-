// P-213: client for /api/repos/:id/tree. Functions throw when the server refuses.

import type { TreeEntry, TreePage } from '@repo-stitcher/shared';

export type { TreeEntry, TreePage };

/** GET /api/repos/:id/tree?ref= — the FLAT entry list of one source. */
export async function getTree(repoId: string, ref?: string): Promise<TreeEntry[]> {
  const params = new URLSearchParams();
  if (ref !== undefined) params.set('ref', ref);
  const qs = params.toString();
  const response = await fetch(
    `/api/repos/${encodeURIComponent(repoId)}/tree${qs ? `?${qs}` : ''}`
  );
  if (!response.ok) throw new Error(await describeFailure(response));
  const body = (await response.json()) as { entries?: TreeEntry[] };
  return body.entries ?? [];
}

// P-232: one directory page, so a large folder loads only when it is opened.
/** GET /api/repos/:id/tree?dir=&cursor= — the children of one directory. */
export async function getTreePage(repoId: string, dir: string, cursor?: string): Promise<TreePage> {
  const params = new URLSearchParams({ dir });
  if (cursor !== undefined) params.set('cursor', cursor);
  const response = await fetch(
    `/api/repos/${encodeURIComponent(repoId)}/tree?${params.toString()}`
  );
  if (!response.ok) throw new Error(await describeFailure(response));
  const body = (await response.json()) as {
    entries?: TreeEntry[];
    nextCursor?: string;
  };
  return {
    entries: body.entries ?? [],
    ...(body.nextCursor !== undefined ? { nextCursor: body.nextCursor } : {}),
  };
}

/** The server's `message` when it speaks JSON, else the status line. */
async function describeFailure(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string };
    if (body.message !== undefined) return body.message;
  } catch {
    // Non-JSON body — fall through to the status text.
  }
  return `${response.status} ${response.statusText}`;
}
