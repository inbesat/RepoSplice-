// P-254 — the integration-corpus integrity spec.
//
// The corpus under `packages/core/test-fixtures/integration/` is shared truth
// across the unit, integration and E2E suites, so it may only change through the
// verify-and-regenerate workflow: edit a fixture, re-run
// `bun run packages/core/scripts/regenerate-fixture-manifest.ts`, and the
// manifest diff shows exactly what moved. `hashes match manifest` is what makes
// that a rule rather than a convention.
//
// The spec lives here, inside core's vitest project, because that is the include
// that collects `src/**/*.test.ts` — a spec beside the fixtures would never run.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { intersects } from 'semver';
import { describe, expect, it } from 'vitest';
import { LICENSE_CATEGORIES } from '../license/categories.js';
import { collectLicenses, parseExpr } from '../license/expr.js';
import { checkGpl } from '../license/gpl.js';
import { verifyChecksums, type ChecksumManifest } from '../provenance/checksums.js';
import {
  disposeRepo,
  git,
  makeTempRepo,
  writeSeedFiles,
  type SeedFiles,
} from '../../test-utils/gitFixtures.js';
import {
  FIXTURE_CONFLICT,
  FIXTURE_CORPUS_ROOT,
  FIXTURE_LICENSE_CASES,
  FIXTURE_REPOS,
  FIXTURE_VERSION,
} from './fixture-corpus.js';

interface PackageManifest {
  readonly license?: string | readonly string[];
  readonly dependencies?: Readonly<Record<string, string>>;
}

interface RepoHistoryCommit {
  readonly message: string;
  readonly author: { readonly name: string; readonly email: string };
  readonly files: readonly string[];
}

interface RepoHistory {
  readonly commits: readonly RepoHistoryCommit[];
}

interface NpmLockfile {
  readonly packages?: Readonly<Record<string, { readonly version?: string }>>;
}

function readJson<T>(...segments: readonly string[]): T {
  return JSON.parse(readFileSync(join(...segments), 'utf8')) as T;
}

/** The `license` field normalised to a list; `[]` when the field is absent. */
function declaredLicenses(manifest: PackageManifest): readonly string[] {
  const declared = manifest.license;
  if (declared === undefined) return [];
  return typeof declared === 'string' ? [declared] : declared;
}

function repoDir(repo: string): string {
  return join(FIXTURE_CORPUS_ROOT, 'repos', repo);
}

/**
 * Replay a repo's declared history into a temp git repo and return its path.
 *
 * The corpus commits the CONTENT and declares the git metadata (the P-188
 * pattern): a committed object database would bake in machine-authored SHAs,
 * and a literal `.git` inside the package is walked by lint and dep-cruise.
 *
 * Each commit is authored by the identity it declares. The dates are NOT pinned:
 * three commits made inside one second have no defined `git log` order, so what
 * is asserted below is per-FILE attribution (which is the P-181/182 property),
 * never the order of the log.
 */
async function replayHistory(repo: string): Promise<string> {
  const root = repoDir(repo);
  const history = readJson<RepoHistory>(root, 'fixtures', 'history.json');
  const dir = await makeTempRepo(`fixture-${repo}-`);
  try {
    for (const commit of history.commits) {
      const files: SeedFiles = {};
      for (const relative of commit.files) {
        files[relative] = readFileSync(join(root, relative));
      }
      await writeSeedFiles(dir, files);
      await git(dir, ['add', '-A']);
      await git(dir, [
        '-c',
        `user.name=${commit.author.name}`,
        '-c',
        `user.email=${commit.author.email}`,
        'commit',
        '-q',
        '--no-gpg-sign',
        '-m',
        commit.message,
      ]);
    }
    return dir;
  } catch (cause) {
    await disposeRepo(dir);
    throw cause;
  }
}

describe('integration fixture corpus (P-254)', () => {
  it('hashes match manifest', async () => {
    const manifestPath = join(FIXTURE_CORPUS_ROOT, 'checksums.json');
    expect(existsSync(manifestPath), `${manifestPath} is missing`).toBe(true);

    const manifest = readJson<ChecksumManifest>(manifestPath);
    const verified = await verifyChecksums(FIXTURE_CORPUS_ROOT, manifest);

    expect(verified.isOk()).toBe(true);
    if (verified.isErr()) return;
    expect(verified.value.mismatches).toEqual([]);
    expect(verified.value.valid).toBe(true);

    // The version is committed WITH the corpus, so a const bump without a
    // fixture change (or the reverse) is caught here rather than by a reader.
    expect(readFileSync(join(FIXTURE_CORPUS_ROOT, 'version.txt'), 'utf8').trim()).toBe(
      FIXTURE_VERSION
    );

    // A manifest that stopped listing the pinned files would still verify, so
    // the paths this spec and its downstream suites depend on are asserted.
    const recorded = manifest.entries.map(entry => entry.path);
    for (const path of [
      'version.txt',
      'repos/a/package.json',
      'repos/a/package-lock.json',
      'repos/b/package.json',
      'repos/b/bun.lock',
      'repos/b/fixtures/history.json',
      'licenses/gpl/package.json',
      'licenses/dual/licenses.json',
    ]) {
      expect(recorded, `${path} is not pinned`).toContain(path);
    }
  });

  it('licenses parse as intended', () => {
    for (const fixture of FIXTURE_LICENSE_CASES) {
      const dir = join(FIXTURE_CORPUS_ROOT, 'licenses', fixture.name);
      const manifest = readJson<PackageManifest>(dir, 'package.json');
      const pinned = readJson<Readonly<Record<string, string>>>(dir, 'licenses.json');

      // The declaration is what a resolver reads: same licenses, same order.
      expect(declaredLicenses(manifest), `${fixture.name} declaration`).toEqual(fixture.declared);
      expect(pinned[fixture.dependency], `${fixture.name} dependency`).toBe(
        fixture.dependencyLicense
      );

      for (const license of fixture.declared) {
        expect(LICENSE_CATEGORIES[license], `${license} has no category`).toBeDefined();
      }

      if (fixture.dependencyCategory === null) {
        // A compound expression has no single category: assert the disjunction.
        expect(LICENSE_CATEGORIES[fixture.dependencyLicense]).toBeUndefined();
        const parsed = parseExpr(fixture.dependencyLicense);
        expect(parsed.isOk(), `${fixture.name}: ${fixture.dependencyLicense}`).toBe(true);
        if (parsed.isOk()) {
          expect(collectLicenses(parsed.value)).toEqual([...fixture.declared]);
        }
      } else {
        expect(LICENSE_CATEGORIES[fixture.dependencyLicense] ?? 'unknown').toBe(
          fixture.dependencyCategory
        );
      }

      const warnings = checkGpl(
        [{ package: fixture.dependency, version: '2.0.0', licenses: fixture.dependencyLicense }],
        true
      );
      expect(warnings.length, `${fixture.name} GPL warnings`).toBe(fixture.flagged ? 1 : 0);
      if (fixture.flagged) {
        expect(warnings[0]?.severity).toBe('warning');
        expect(warnings[0]?.category).toBe('strong-copyleft');
      }
    }
  });

  it('conflict present', () => {
    const name = FIXTURE_CONFLICT.package;
    const a = readJson<PackageManifest>(repoDir('a'), 'package.json');
    const b = readJson<PackageManifest>(repoDir('b'), 'package.json');

    expect(a.dependencies?.[name]).toBe(FIXTURE_CONFLICT.rangeA);
    expect(b.dependencies?.[name]).toBe(FIXTURE_CONFLICT.rangeB);
    // A conflict is two ranges that cannot both be satisfied (P-109/P-111).
    expect(intersects(FIXTURE_CONFLICT.rangeA, FIXTURE_CONFLICT.rangeB)).toBe(false);

    // The lockfiles pin the incompatible resolutions a resolver must report.
    const lockA = readJson<NpmLockfile>(repoDir('a'), 'package-lock.json');
    expect(lockA.packages?.[`node_modules/${name}`]?.version).toBe('4.17.21');
    expect(readFileSync(join(repoDir('b'), 'bun.lock'), 'utf8')).toContain(`${name}@3.10.1`);
  });

  it('replays the declared history with distinct authors', async () => {
    const authors = new Set<string>();
    for (const repo of FIXTURE_REPOS) {
      const history = readJson<RepoHistory>(repoDir(repo), 'fixtures', 'history.json');
      // Every declared file belongs to exactly one commit, so its last touch IS
      // its declaring commit — an assertion that does not depend on log order.
      const expected = new Map<string, string>();
      for (const commit of history.commits) {
        for (const file of commit.files) {
          expected.set(file, `${commit.author.name} <${commit.author.email}>`);
        }
      }
      const dir = await replayHistory(repo);
      try {
        for (const [file, author] of expected) {
          const actual = await git(dir, ['log', '-1', '--format=%an <%ae>', '--', file]);
          expect(actual, file).toBe(author);
          authors.add(author);
        }
      } finally {
        await disposeRepo(dir);
      }
    }
    expect(authors.size).toBeGreaterThan(1); // provenance needs variety
  });

  it('replays the declared tree including its nested directories', async () => {
    for (const repo of FIXTURE_REPOS) {
      const history = readJson<RepoHistory>(repoDir(repo), 'fixtures', 'history.json');
      const declared = history.commits.flatMap(commit => commit.files);
      const dir = await replayHistory(repo);
      try {
        const tracked = (await git(dir, ['ls-tree', '-r', '--name-only', 'HEAD'])).split('\n');
        expect([...tracked].sort()).toEqual([...declared].sort());
        // Every repo carries a path at least three directories deep (P-213).
        expect(declared.some(path => path.split('/').length >= 4)).toBe(true);
      } finally {
        await disposeRepo(dir);
      }
    }
  });
});
