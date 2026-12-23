import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  cloneRepo,
  type sourceRecordSchema,
  type StitchError,
  type treeEntrySchema,
} from '@repo-stitcher/core';
import { err, ok, type Result } from 'neverthrow';
import { isFullCommit, looksRemote } from '../commands/add.js';
import { type StitchStore } from '../config.js';

const exec = promisify(execFile);
const MAX_SOURCES = 64;
const PAGE_SIZE = 500;

type SourceLocation =
  { kind: 'local'; path: string } | { kind: 'github'; repo: string; ref: string };
type CatalogSource = SourceLocation & { id: string; status: 'ready'; commit: string };
type TreeEntry = (typeof treeEntrySchema)['_output'];
type SourceRecord = (typeof sourceRecordSchema)['_output'];

function sourceError(message: string): StitchError {
  return { code: 'CONFIG_ERROR', field: 'source', message };
}

function isCatalogSource(value: unknown): value is CatalogSource {
  if (value === null || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row['id'] === 'string' &&
    row['status'] === 'ready' &&
    typeof row['commit'] === 'string' &&
    /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(row['commit']) &&
    ((row['kind'] === 'local' && typeof row['path'] === 'string') ||
      (row['kind'] === 'github' &&
        typeof row['repo'] === 'string' &&
        typeof row['ref'] === 'string'))
  );
}

function publicRecord({ commit: _commit, ...record }: CatalogSource): SourceRecord {
  return record;
}

async function git(path: string, args: string[]): Promise<string> {
  const result = await exec('git', ['-C', path, ...args], {
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1' },
  });
  return result.stdout;
}

function parseTree(listing: string): TreeEntry[] {
  return listing.split('\0').flatMap<TreeEntry>(line => {
    const tab = line.indexOf('\t');
    if (tab < 0) return [];
    const match = /^(100644|100755|040000) (blob|tree) ([a-f0-9]+) +([0-9]+|-)$/u.exec(
      line.slice(0, tab)
    );
    if (!match) return [];
    const path = line.slice(tab + 1);
    if (match[2] === 'tree') return [{ path, type: 'dir', size: 0 } satisfies TreeEntry];
    return [
      { path, type: 'file', size: Number(match[4]), blobSha: match[3] ?? '' } satisfies TreeEntry,
    ];
  });
}

async function snapshot(path: string, commit?: string) {
  const revision = commit ?? 'HEAD';
  const pinned = (await git(path, ['rev-parse', '--verify', `${revision}^{commit}`])).trim();
  const listing = await git(path, ['ls-tree', '-r', '-t', '-l', '-z', '--full-tree', pinned]);
  return { commit: pinned, entries: parseTree(listing) };
}

function treePage(entries: TreeEntry[], dir?: string, cursor?: string) {
  if (dir === undefined) return ok({ entries });
  if (cursor !== undefined && !/^\d{1,7}$/.test(cursor)) {
    return err(sourceError('Invalid tree cursor.'));
  }
  const prefix = dir === '' ? '' : `${dir}/`;
  const children = entries.filter(
    entry => entry.path.startsWith(prefix) && !entry.path.slice(prefix.length).includes('/')
  );
  const start = Number(cursor ?? 0);
  const next = start + PAGE_SIZE;
  return ok({
    entries: children.slice(start, next),
    ...(next < children.length ? { nextCursor: String(next) } : {}),
  });
}

export function createSourceCatalog(opts: {
  cwd: string;
  store: StitchStore;
  offline: boolean;
  token?: string;
}) {
  const key = `browserSources.${createHash('sha256').update(opts.cwd).digest('hex')}`;

  function list(): Result<CatalogSource[], StitchError> {
    return opts.store
      .get(key)
      .map(value => (Array.isArray(value) ? value.filter(isCatalogSource) : []));
  }

  async function read(
    source: SourceLocation,
    commit?: string
  ): Promise<Result<Awaited<ReturnType<typeof snapshot>>, StitchError>> {
    if (source.kind === 'local') {
      const path = await realpath(source.path);
      if (path !== source.path || (await git(path, ['rev-parse', '--show-prefix'])).trim() !== '') {
        return err(sourceError('Select the root of a local Git repository.'));
      }
      return ok(await snapshot(path, commit));
    }
    if (opts.offline || !looksRemote(source.repo)) {
      return err(sourceError('A valid GitHub repository and online mode are required.'));
    }
    const commitRef = commit ?? (isFullCommit(source.ref) ? source.ref : undefined);
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,249}$/.test(source.ref)) {
      return err(sourceError('Enter a Git branch, tag, or full commit SHA.'));
    }
    const scratch = await mkdtemp(join(tmpdir(), 'stitch-source-'));
    try {
      const cloned = await cloneRepo({
        url: `https://github.com/${source.repo}.git`,
        targetDir: join(scratch, 'repo'),
        shallow: commitRef === undefined,
        ...(source.ref === 'HEAD' || commitRef !== undefined ? {} : { branch: source.ref }),
        ...(opts.token
          ? { credentials: { username: 'x-access-token', password: opts.token } }
          : {}),
      });
      if (cloned.isErr()) return err(cloned.error);
      return ok(await snapshot(cloned.value, commitRef));
    } finally {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    }
  }

  async function add(location: SourceLocation): Promise<Result<SourceRecord, StitchError>> {
    try {
      const source: SourceLocation =
        location.kind === 'github'
          ? location
          : {
              kind: 'local',
              path: await realpath(resolve(opts.cwd, location.path)),
            };
      const result = await read(source);
      if (result.isErr()) return err(result.error);
      const id = createHash('sha256')
        .update(JSON.stringify([source, result.value.commit]))
        .digest('hex');
      const record: CatalogSource = { ...source, id, status: 'ready', commit: result.value.commit };
      const current = list();
      if (current.isErr()) return err(current.error);
      return opts.store
        .set(key, [record, ...current.value.filter(item => item.id !== id)].slice(0, MAX_SOURCES))
        .map(() => publicRecord(record));
    } catch {
      return err(sourceError('Could not read a committed Git tree at that source.'));
    }
  }

  function find(id: string): Result<CatalogSource, StitchError> {
    return list().andThen(rows => {
      const source = rows.find(row => row.id === id);
      return source ? ok(source) : err(sourceError('Source not found. Add it again to continue.'));
    });
  }

  return {
    add,
    find,
    list: () => list().map(rows => rows.map(publicRecord)),
    async tree(id: string, query: { ref?: string; dir?: string; cursor?: string }) {
      const source = find(id);
      if (source.isErr()) return err(source.error);
      if (
        query.ref !== undefined &&
        (source.value.kind !== 'github' || query.ref !== source.value.ref)
      ) {
        return err(sourceError('The selected ref does not match the source.'));
      }
      try {
        const result = await read(source.value, source.value.commit);
        return result.andThen(tree => treePage(tree.entries, query.dir, query.cursor));
      } catch {
        return err(sourceError('The committed Git tree is unavailable. Add the source again.'));
      }
    },
  };
}
