// P-255 — the CLI end-to-end suite: the REAL built binary (`dist/index.js`),
// spawned through its real entry guard, against the P-254 integration fixtures.
//
// Nothing here imports the CLI's command internals. Every assertion is an exit
// code, a line a command printed, a byte in the store, or a file on disk — which
// is what the phase asks for ("asserted via exit codes + emitted files + audit
// logs, not internals"). The suite is deterministic with no Docker, no API key
// and no network: `helpers.ts` builds once, redirects the store to a throwaway
// HOME, and always passes `--offline`.
//
// ON THE EXIT CODES: the reachable ones are asserted against the real binary
// (0, 1, 2, 3, 50). The codes the available command surface cannot produce today
// (10 HIL, 20 LICENSE, 30 SANDBOX, 40 AI, 70 INTERNAL) are asserted against
// `exitFor`, the CLI's own StitchErrorCode → exit mapping (P-203), because
// inventing a command to reach them would test the invention, not the CLI.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { validateApiResponse } from '@repo-stitcher/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { ExitCode, exitFor } from '../src/errors.js';
import { E2E_CONFIG_DIR, buildCli, withProject, type CliRun } from './helpers.js';

/**
 * The `--json` contract: stdout is the document and nothing else.
 *
 * `JSON.parse` throwing on log noise IS the assertion — the P-194/P-247
 * stability property is that a caller can pipe stdout straight into a parser.
 * A non-zero code is allowed: `deps --json` reports a real conflict with exit 50
 * while still printing its document.
 */
function parseJson(run: CliRun): Record<string, unknown> {
  if (run.stdout.trim() === '') {
    throw new Error(
      `expected a JSON document on stdout, got nothing (exit ${run.code}): ${run.output}`
    );
  }
  return JSON.parse(run.stdout) as Record<string, unknown>;
}

/** The store the harness redirects to (`<home>/.stitch/config.json`). */
function readStore(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, '.stitch', 'config.json'), 'utf8')) as Record<
    string,
    unknown
  >;
}

describe('stitch CLI end to end (P-255)', () => {
  beforeAll(async () => {
    await buildCli();
  });

  it('full flow', async () => {
    const project = await withProject();
    try {
      // P-190 — `init` scaffolds the project before anything else is recorded.
      const init = await project.run(['init', '--no-key-prompt']);
      expect(init.code).toBe(ExitCode.OK);
      expect(init.output).toContain('Scaffolded stitch.toml, .env.example, .gitignore');
      for (const file of ['stitch.toml', '.env.example', '.gitignore']) {
        expect(existsSync(join(project.dir, file)), `${file} was not scaffolded`).toBe(true);
      }

      // P-191 — both fixture repos are recorded, with their paths expanded.
      const [repoA, repoB] = project.repos;
      const addA = await project.run(['add', repoA, 'src/**']);
      expect(addA.code).toBe(ExitCode.OK);
      expect(addA.output).toContain('Added ');
      const addB = await project.run(['add', repoB, 'src/**']);
      expect(addB.code).toBe(ExitCode.OK);

      const store = readStore(project.home);
      const sources = store['sources'] as readonly { source: string; paths: readonly string[] }[];
      expect(sources).toHaveLength(2);
      expect(
        sources
          .map(entry => entry.paths)
          .flat()
          .sort()
      ).toEqual(
        [
          'src/deep/nested/marker.js',
          'src/deep/nested/marker.js',
          'src/index.js',
          'src/main.js',
          'src/util.js',
          'src/util.js',
        ].sort()
      );

      // The recorded state is what `status --json` reports.
      const status = await project.run(['status', '--json']);
      expect(status.code).toBe(ExitCode.OK);
      const report = parseJson(status);
      expect(report['sources']).toHaveLength(2);

      // P-196 — the licence pass runs and reports its verdict.
      const license = await project.run(['license', '--yes']);
      expect(license.code).toBe(ExitCode.OK);
      expect(license.output).toContain('verdict: allow');

      // P-197 + P-254 — the fixture's documented outcome, observed end to end:
      // repo A pins lodash ^4.17.21 while repo B pins ^3.10.1, so the real
      // resolver reports a version conflict and the command exits DEPS (50).
      const deps = await project.run(['deps', '--json']);
      expect(deps.code).toBe(ExitCode.DEPS);
      const conflicts = (parseJson(deps)['conflicts'] ?? []) as readonly {
        package: string;
        type: string;
        status: string;
      }[];
      const lodash = conflicts.find(conflict => conflict.package === 'lodash');
      expect(lodash?.type).toBe('version');
      expect(lodash?.status).toBe('needs-attention');

      // The production driver must refuse those same incompatible constraints.
      const out = join(project.root, 'out');
      const merge = await project.run(['merge', '--yes', '--out', out]);
      expect(merge.code, merge.output).toBe(ExitCode.DEPS);
      expect(merge.output).toContain('DEPENDENCY_CONFLICT');
      expect(merge.output).toContain('lodash');
      expect(merge.output).toContain('^4.17.21');
      expect(merge.output).toContain('^3.10.1');
      expect(existsSync(out)).toBe(false);
    } finally {
      await project.dispose();
    }
  });

  it.runIf(process.env['STITCH_TEST_DOCKER'] === '1')(
    'idempotent re merge in Docker with a real dry run and a failing build',
    { timeout: 360_000 },
    async () => {
      const project = await withProject();
      try {
        const mitLicense = readFileSync(join(project.repos[0], 'LICENSE'), 'utf8');
        for (const [index, repo] of project.repos.entries()) {
          writeFileSync(
            join(repo, 'package.json'),
            JSON.stringify({
              name: `parent-${index}`,
              version: '1.0.0',
              license: 'MIT',
              scripts: { test: 'bun src/merge-proof-check.js' },
            })
          );
          writeFileSync(join(repo, 'src', 'merge-proof.js'), `export const value = ${index};\n`);
          writeFileSync(join(repo, 'LICENSE'), mitLicense);
          writeFileSync(
            join(repo, 'src', 'merge-proof-check.js'),
            [
              "import { strictEqual } from 'node:assert/strict';",
              "import { value } from './merge-proof.js';",
              `strictEqual(value, ${index});`,
            ].join('\n')
          );
          execFileSync('git', ['-C', repo, 'add', '--', 'package.json', 'LICENSE', 'src']);
          execFileSync('git', [
            '-C',
            repo,
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=fixture@example.test',
            'commit',
            '-qm',
            `proof parent ${index}`,
          ]);
          const added = await project.run(['add', repo, 'src/merge-proof*']);
          expect(added.code, added.output).toBe(ExitCode.OK);
        }
        const out = join(project.root, 'verified-child');
        const database = join(project.dir, 'stitch.db');
        const dry = await project.run(['merge', '--out', out, '--dry-run', '--yes']);
        expect(dry.code, dry.output).toBe(ExitCode.OK);
        expect(dry.output).toContain('sandbox: passed');
        expect(existsSync(out)).toBe(false);
        expect(existsSync(database)).toBe(false);

        const run = await project.run(['merge', '--out', out, '--yes']);
        expect(run.code, run.output).toBe(ExitCode.OK);
        expect(run.output).toContain('sandbox: passed');
        expect(run.output).toContain('finalize: passed');
        const rootPackage = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'));
        expect(rootPackage.scripts).toEqual({
          test: '(cd repo-a && bun run test) && (cd repo-b && bun run test)',
        });
        for (const path of [
          'CREDITS.md',
          'sbom.cyclonedx.json',
          'checksums.sha256',
          'repo-a/src/merge-proof.js',
          'repo-b/src/merge-proof.js',
        ]) {
          expect(existsSync(join(out, path)), path).toBe(true);
        }
        const history = execFileSync('git', ['-C', out, 'log', '--format=%s'], {
          encoding: 'utf8',
        });
        expect(history).toContain('proof parent 0');
        expect(history).toContain('proof parent 1');
        expect(
          execFileSync('git', ['-C', out, 'status', '--porcelain'], { encoding: 'utf8' })
        ).toBe('');
        const credits = readFileSync(join(out, 'CREDITS.md'), 'utf8');
        expect(credits).toContain('repo-a');
        expect(credits).toContain('repo-b');
        expect(JSON.parse(readFileSync(join(out, 'sbom.cyclonedx.json'), 'utf8'))).toMatchObject({
          bomFormat: 'CycloneDX',
        });
        const sums = readFileSync(join(out, 'checksums.sha256'), 'utf8').trim().split(/\r?\n/);
        for (const line of sums) {
          const [expected, path] = line.split('  ', 2);
          expect(path).toBeTruthy();
          const actual = createHash('sha256')
            .update(readFileSync(join(out, path ?? '')))
            .digest('hex');
          expect(actual, path).toBe(expected);
        }
        const repeated = await project.run(['merge', '--out', out, '--yes']);
        expect(repeated.code, repeated.output).toBe(ExitCode.OK);
        expect(repeated.output).toContain('Verified existing output');
        expect(execFileSync('git', ['-C', out, 'log', '--format=%s'], { encoding: 'utf8' })).toBe(
          history
        );

        const [first] = project.repos;
        writeFileSync(
          join(first, 'package.json'),
          JSON.stringify({
            name: 'parent-0',
            version: '1.0.0',
            license: 'MIT',
            scripts: {
              build: 'bun build src/merge-proof.js --outdir dist',
              test: 'bun src/merge-proof-check.js',
            },
          })
        );
        writeFileSync(join(first, 'src', 'merge-proof.js'), 'invalid javascript @@@');
        execFileSync('git', ['-C', first, 'add', '--', 'package.json', 'src/merge-proof.js']);
        execFileSync('git', [
          '-C',
          first,
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.test',
          'commit',
          '-qm',
          'broken build',
        ]);
        const rejectedOut = join(project.root, 'should-not-exist');
        const rejected = await project.run(['merge', '--out', rejectedOut, '--yes']);
        // P-203 reserves exit 30 for an unavailable sandbox. Here Docker ran
        // the build and returned a failure, which is the general error exit.
        expect(rejected.code, rejected.output).toBe(ExitCode.ERROR);
        expect(rejected.output).toContain('sandbox: failed');
        expect(rejected.output).toContain('SANDBOX_FAILED');
        expect(existsSync(rejectedOut)).toBe(false);
        const { DatabaseSync } = await import('node:sqlite');
        const historyDb = new DatabaseSync(database, { readOnly: true });
        try {
          const jobs = historyDb
            .prepare(
              'SELECT status, stage_status, lease_token FROM pipeline_jobs WHERE kind = ? ORDER BY rowid'
            )
            .all('merge');
          expect(jobs.map(job => job['status'])).toEqual(['succeeded', 'succeeded', 'failed']);
          expect(jobs.every(job => job['lease_token'] === null)).toBe(true);
          const finalStages = JSON.parse(String(jobs[0]?.['stage_status'])).records;
          expect(finalStages).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ stage: 'sandbox', status: 'passed' }),
              expect.objectContaining({ stage: 'finalize', status: 'passed' }),
            ])
          );
        } finally {
          historyDb.close();
        }
      } finally {
        await project.dispose();
      }
    }
  );

  it('exit codes', async () => {
    const project = await withProject();
    try {
      // 0 — success, for every command the flow drives.
      expect((await project.run(['init', '--no-key-prompt'])).code).toBe(ExitCode.OK);
      const [repoA, repoB] = project.repos;
      expect((await project.run(['add', repoA, 'src/**'])).code).toBe(ExitCode.OK);
      expect((await project.run(['add', repoB, 'src/**'])).code).toBe(ExitCode.OK);
      expect((await project.run(['status', '--json'])).code).toBe(ExitCode.OK);
      expect((await project.run(['license', '--yes'])).code).toBe(ExitCode.OK);

      // 1 — an unknown command. This is also how `merge` reports today.
      const unknown = await project.run(['frobnicate']);
      expect(unknown.code).toBe(ExitCode.ERROR);
      expect(unknown.output).toContain("unknown command 'frobnicate'");

      // 2 — a usage fault: an option the command does not declare.
      const usage = await project.run(['status', '--bogus']);
      expect(usage.code).toBe(ExitCode.USAGE);
      expect(usage.output).toContain("unknown option '--bogus'");

      // 3 — a selection problem: `add` with no path and with an unmatched path.
      const noPath = await project.run(['add', repoA]);
      expect(noPath.code).toBe(ExitCode.CONFIG);
      expect(noPath.output).toContain('at least one path or glob is required');
      const noMatch = await project.run(['add', repoA, 'does-not-exist']);
      expect(noMatch.code).toBe(ExitCode.CONFIG);

      // 50 — a genuine dependency conflict between the two fixtures.
      expect((await project.run(['deps', '--json'])).code).toBe(ExitCode.DEPS);

      // 3 — and an invalid project config is refused as a CONFIG_INVALID.
      writeFileSync(
        join(project.dir, 'stitch.toml'),
        readFileSync(join(E2E_CONFIG_DIR, 'invalid.toml'), 'utf8'),
        'utf8'
      );
      const invalid = await project.run(['config']);
      expect(invalid.code).toBe(ExitCode.CONFIG);
      expect(invalid.output).toContain('CONFIG_INVALID');
    } finally {
      await project.dispose();
    }
  });

  it('exit codes: the StitchErrorCode map the binary cannot reach', () => {
    // The P-203 contract itself. Every StitchErrorCode class the CLI maps is
    // pinned here, including the four the available command surface cannot
    // produce (HIL/LICENSE/SANDBOX/AI) and INTERNAL.
    const cases: readonly [unknown, number][] = [
      [{ code: 'CONFIG_ERROR', field: 'x', message: 'no' }, ExitCode.CONFIG],
      [{ code: 'CONFIG_INVALID', issues: [], message: 'no' }, ExitCode.CONFIG],
      [{ code: 'FILE_NOT_FOUND', path: 'p', message: 'no' }, ExitCode.PATH],
      [{ code: 'SELECT_PATH_NOT_FOUND', path: 'p', message: 'no' }, ExitCode.PATH],
      [{ code: 'ABORTED', message: 'no' }, ExitCode.HIL],
      [{ code: 'USER_CANCELLED', reason: 'x' }, ExitCode.HIL],
      [{ code: 'SANDBOX_ABORTED', message: 'no' }, ExitCode.HIL],
      [{ code: 'LICENSE_VIOLATION', license: 'GPL-3.0-only', policy: 'deny' }, ExitCode.LICENSE],
      // A WARN verdict is a note, not a denial.
      [{ code: 'LICENSE_VIOLATION', license: 'GPL-3.0-only', policy: 'warn' }, ExitCode.ERROR],
      [{ code: 'COMPLIANCE_VIOLATION', rule: 'no', message: 'no' }, ExitCode.LICENSE],
      [{ code: 'SANDBOX_UNAVAILABLE', message: 'no' }, ExitCode.SANDBOX],
      [{ code: 'AI_PROVIDER_ERROR', message: 'no' }, ExitCode.AI],
      [{ code: 'DEPENDENCY_CONFLICT', details: 'no' }, ExitCode.DEPS],
      [{ code: 'INTERNAL', message: 'no' }, ExitCode.INTERNAL],
      // Not a StitchError at all.
      ['a bare string', ExitCode.INTERNAL],
    ];
    for (const [error, expected] of cases) {
      expect(exitFor(error), JSON.stringify(error)).toBe(expected);
    }
  });

  it('json conform', async () => {
    const project = await withProject();
    try {
      await project.run(['init', '--no-key-prompt']);
      const [repoA, repoB] = project.repos;
      await project.run(['add', repoA, 'src/**']);
      await project.run(['add', repoB, 'src/**']);

      // `status --json` has no P-252 route (the contract covers the REST API,
      // not the CLI), so its shape is pinned to what the command documents.
      const status = parseJson(await project.run(['status', '--json']));
      expect(Object.keys(status).sort()).toEqual([
        'checksums',
        'confidence',
        'config',
        'hil',
        'jobs',
        'sandbox',
        'sources',
      ]);

      // The two commands that DO have a route are validated against it. Both
      // responses are `jsonValueSchema` today (the contract marks them
      // `placeholderResponse: true`, the real shape owned by P-217/P-220), so
      // this proves the payload is a JSON value the contract accepts.
      const license = parseJson(await project.run(['license', '--json']));
      expect(validateApiResponse('licenses.report', license).isOk()).toBe(true);
      expect(license['reportVersion']).toBe(1);

      const deps = parseJson(await project.run(['deps', '--json']));
      expect(validateApiResponse('deps.report', deps).isOk()).toBe(true);
      expect(Array.isArray(deps['conflicts'])).toBe(true);

      // An unknown route is a CONFIG_ERROR, never a silent pass — the validator
      // is the contract, so a typo in this spec cannot fake conformance.
      const bogus = validateApiResponse('nope.route', {});
      expect(bogus.isErr()).toBe(true);
    } finally {
      await project.dispose();
    }
  });
});
