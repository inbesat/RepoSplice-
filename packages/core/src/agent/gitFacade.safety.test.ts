import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createGitFacade, type GitFacade } from './gitFacade.js';

const run = promisify(execFile);
let root: string;
let stage: string;
let outside: string;
let facade: GitFacade;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'stitch-facade-safety-'));
  stage = join(root, 'stage');
  outside = join(root, 'outside');
  await mkdir(stage);
  await mkdir(outside);
  await run('git', ['-C', stage, 'init', '-q']);
  facade = createGitFacade({ repoA: stage, repoB: stage, repoC: stage });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('GitFacade filesystem boundaries', () => {
  it('refuses source and stage reads through a directory junction', async () => {
    await writeFile(join(outside, 'secret.txt'), 'outside secret');
    await symlink(outside, join(stage, 'linked'), 'junction');

    const source = await facade.readFile(stage, 'A', 'linked/secret.txt');
    const staged = await facade.readStagedFile('linked/secret.txt');
    expect(source.isErr() && source.error.code).toBe('CONFIG_ERROR');
    expect(staged.isErr() && staged.error.code).toBe('CONFIG_ERROR');
  });

  it('refuses writes through a junction even when target ancestors are missing', async () => {
    await symlink(outside, join(stage, 'linked'), 'junction');
    const result = await facade.writeFile(stage, 'A', 'linked/missing/note.txt', 'leak');

    expect(result.isErr() && result.error.code).toBe('CONFIG_ERROR');
    await expect(readFile(join(outside, 'missing/note.txt'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('refuses move sources and destinations through a junction', async () => {
    await writeFile(join(outside, 'secret.txt'), 'outside secret');
    await writeFile(join(stage, 'local.txt'), 'local');
    await symlink(outside, join(stage, 'linked'), 'junction');

    const source = await facade.move(stage, 'A', 'linked/secret.txt', 'stolen.txt');
    const target = await facade.move(stage, 'A', 'local.txt', 'linked/secret.txt');
    expect(source.isErr() && source.error.code).toBe('CONFIG_ERROR');
    expect(target.isErr() && target.error.code).toBe('CONFIG_ERROR');
    expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('outside secret');
    expect(await readFile(join(stage, 'local.txt'), 'utf8')).toBe('local');
  });

  it('refuses deletes through a junction', async () => {
    await writeFile(join(outside, 'secret.txt'), 'outside secret');
    await symlink(outside, join(stage, 'linked'), 'junction');
    const result = await facade.deleteFile(stage, 'A', 'linked/secret.txt');

    expect(result.isErr() && result.error.code).toBe('CONFIG_ERROR');
    expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('outside secret');
  });

  it('refuses a link at the final path, including links within the repo', async () => {
    await mkdir(join(stage, 'directory'));
    await symlink(join(stage, 'directory'), join(stage, 'linked'), 'junction');
    const result = await facade.deleteFile(stage, 'A', 'linked');
    expect(result.isErr() && result.error.code).toBe('CONFIG_ERROR');
  });

  it('allows a configured repo root junction and ordinary missing write targets', async () => {
    const alias = join(root, 'alias');
    await symlink(stage, alias, 'junction');
    const linkedRoot = createGitFacade({ repoA: alias, repoB: alias, repoC: alias });

    const result = await linkedRoot.writeFile(alias, 'A', 'new/deep/file.txt', 'safe');
    expect(result.isOk()).toBe(true);
    const read = await linkedRoot.readFile(alias, 'A', 'new/deep/file.txt');
    expect(read.isOk() && read.value).toBe('safe');
  });

  it('rejects direct git metadata access and mutation', async () => {
    const config = await readFile(join(stage, '.git/config'));
    const source = await facade.readFile(stage, 'A', '.git/config');
    const staged = await facade.readStagedFile('.git/config');
    const write = await facade.writeFile(stage, 'A', '.git/config', 'corrupt');
    const move = await facade.move(stage, 'A', '.git/config', 'config.txt');
    const deletion = await facade.deleteFile(stage, 'A', '.git/config');

    for (const result of [source, staged, write, move, deletion]) {
      expect(result.isErr() && result.error.code).toBe('CONFIG_ERROR');
    }
    expect(await readFile(join(stage, '.git/config'))).toEqual(config);
  });

  it('rejects Windows git metadata aliases before filesystem access', async () => {
    for (const path of ['.GIT/config', '.git./config', '.git::$INDEX_ALLOCATION/config']) {
      const result = await facade.readFile(stage, 'A', path);
      expect(result.isErr() && result.error.code, path).toBe('CONFIG_ERROR');
    }
  });
});

describe('GitFacade failure rollback', () => {
  const sourceBytes = Buffer.from([0, 255, 254, 128, 13, 10]);
  const targetBytes = Buffer.from([255, 0, 129, 65]);

  async function lockIndex(): Promise<Buffer> {
    await writeFile(join(stage, 'user-wip.txt'), 'unrelated staged work');
    await run('git', ['-C', stage, 'add', '--', '.']);
    const index = await readFile(join(stage, '.git/index'));
    await writeFile(join(stage, '.git/index.lock'), 'external lock');
    return index;
  }

  it('restores both binary files and preserves unrelated index state on a failed move', async () => {
    await writeFile(join(stage, 'source.bin'), sourceBytes);
    await writeFile(join(stage, 'target.bin'), targetBytes);
    const index = await lockIndex();

    const result = await facade.move(stage, 'A', 'source.bin', 'target.bin');
    expect(result.isErr() && result.error.code).toBe('GIT_ERROR');
    expect(await readFile(join(stage, 'source.bin'))).toEqual(sourceBytes);
    expect(await readFile(join(stage, 'target.bin'))).toEqual(targetBytes);
    expect(await readFile(join(stage, '.git/index'))).toEqual(index);
    expect(await readFile(join(stage, '.git/index.lock'), 'utf8')).toBe('external lock');
  });

  it('removes a new destination and restores the source after a failed move', async () => {
    await writeFile(join(stage, 'source.bin'), sourceBytes);
    await lockIndex();

    const result = await facade.move(stage, 'A', 'source.bin', 'new/target.bin');
    expect(result.isErr() && result.error.code).toBe('GIT_ERROR');
    expect(await readFile(join(stage, 'source.bin'))).toEqual(sourceBytes);
    await expect(readFile(join(stage, 'new/target.bin'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('restores deleted binary bytes when staging fails', async () => {
    await writeFile(join(stage, 'source.bin'), sourceBytes);
    const index = await lockIndex();

    const result = await facade.deleteFile(stage, 'A', 'source.bin');
    expect(result.isErr() && result.error.code).toBe('GIT_ERROR');
    expect(await readFile(join(stage, 'source.bin'))).toEqual(sourceBytes);
    expect(await readFile(join(stage, '.git/index'))).toEqual(index);
  });

  it('restores non-UTF8 prior contents when a text write cannot be staged', async () => {
    await writeFile(join(stage, 'data.txt'), sourceBytes);
    const index = await lockIndex();

    const result = await facade.writeFile(stage, 'A', 'data.txt', 'replacement text');
    expect(result.isErr() && result.error.code).toBe('GIT_ERROR');
    expect(await readFile(join(stage, 'data.txt'))).toEqual(sourceBytes);
    expect(await readFile(join(stage, '.git/index'))).toEqual(index);
  });

  it('restores non-UTF8 prior contents when the binary policy refuses a write', async () => {
    await writeFile(join(stage, 'data.dat'), sourceBytes);
    await writeFile(join(stage, '.gitattributes'), '*.dat binary\n');

    const result = await facade.writeFile(stage, 'A', 'data.dat', 'replacement text');
    expect(result.isErr() && result.error.code).toBe('CONFIG_ERROR');
    expect(await readFile(join(stage, 'data.dat'))).toEqual(sourceBytes);
  });

  it('reports rollback failure alongside the original staging failure', async () => {
    await writeFile(join(stage, 'source.txt'), 'source bytes');
    await writeFile(join(stage, 'target.txt'), 'target bytes');
    await run('git', ['-C', stage, 'add', '--', 'source.txt']);
    await writeFile(join(stage, '.gitattributes'), 'target.txt filter=fail-rollback\n');
    await writeFile(
      join(stage, 'fail-filter.cjs'),
      "require('node:fs').mkdirSync('source.txt'); process.exit(1);"
    );
    const command = `"${process.execPath.replace(/\\/g, '/')}" fail-filter.cjs`;
    await run('git', ['-C', stage, 'config', 'filter.fail-rollback.clean', command]);
    await run('git', ['-C', stage, 'config', 'filter.fail-rollback.required', 'true']);

    const result = await facade.move(stage, 'A', 'source.txt', 'target.txt');
    expect(result.isErr() && result.error.code).toBe('GIT_ERROR');
    if (result.isErr() && 'message' in result.error) {
      expect(result.error.message).toMatch(/git add failed/);
      expect(result.error.message).toMatch(/rollback failed/i);
    }
    expect(await readFile(join(stage, 'target.txt'), 'utf8')).toBe('target bytes');
  });

  it('rechecks rollback paths when a failing git filter replaces an ancestor with a junction', async () => {
    await mkdir(join(stage, 'nested'));
    await writeFile(join(stage, 'nested/source.txt'), 'source bytes');
    await writeFile(join(stage, 'target.txt'), 'target bytes');
    await writeFile(join(outside, 'source.txt'), 'outside secret');
    await run('git', ['-C', stage, 'add', '--', 'nested/source.txt']);
    await writeFile(join(stage, '.gitattributes'), 'target.txt filter=fail-rollback\n');
    await writeFile(
      join(stage, 'fail-filter.cjs'),
      `const fs = require('node:fs'); fs.rmdirSync('nested'); fs.symlinkSync(${JSON.stringify(outside)}, 'nested', 'junction'); process.exit(1);`
    );
    const command = `"${process.execPath.replace(/\\/g, '/')}" fail-filter.cjs`;
    await run('git', ['-C', stage, 'config', 'filter.fail-rollback.clean', command]);
    await run('git', ['-C', stage, 'config', 'filter.fail-rollback.required', 'true']);

    const result = await facade.move(stage, 'A', 'nested/source.txt', 'target.txt');
    expect(result.isErr() && result.error.code).toBe('GIT_ERROR');
    expect(await readFile(join(outside, 'source.txt'), 'utf8')).toBe('outside secret');
    expect(await readFile(join(stage, 'target.txt'), 'utf8')).toBe('target bytes');
    if (result.isErr() && 'message' in result.error) {
      expect(result.error.message).toMatch(/rollback failed/i);
    }
  });
});
