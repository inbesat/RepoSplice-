// P-254 — regenerate the integration corpus manifest.
//
// Run this after ANY change under `test-fixtures/integration/**`:
//
//   bun run packages/core/scripts/regenerate-fixture-manifest.ts
//
// It rewrites `checksums.json` (the P-186 manifest object the verify spec hands
// to `verifyChecksums`) and `checksums.sha256` (the sha256sum-compatible view a
// human reads). `checksums.json` is passed as an extra ignore — a file cannot
// contain its own hash — and `checksums.sha256` is already in
// `DEFAULT_CHECKSUM_IGNORES`, so neither one hashes itself.
//
// `generatedAt` is PINNED rather than read from the clock: the manifest records
// when this fixture version was frozen, so re-running the script with no fixture
// change is a no-op instead of a diff.
//
// `checksums.json` is written through Prettier with the repo config, because the
// pre-commit hook formats staged files: writing raw `JSON.stringify` output would
// make the hook rewrite the very bytes the manifest records.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'prettier';
import {
  CHECKSUM_MANIFEST_FILENAME,
  buildChecksumManifest,
  renderChecksumFile,
} from '../src/provenance/checksums.js';
import { FIXTURE_CORPUS_ROOT, FIXTURE_VERSION } from '../src/test/fixture-corpus.js';

/** The manifest object the verify spec reads. Never walked by the hash. */
const MANIFEST_JSON = 'checksums.json';

/** When fixture version 1.0.0 was frozen. Bump together with FIXTURE_VERSION. */
const FROZEN_AT = '2026-10-24T00:00:00.000Z';

const built = await buildChecksumManifest(FIXTURE_CORPUS_ROOT, {
  ignore: [MANIFEST_JSON],
  now: () => FROZEN_AT,
});

if (built.isErr()) {
  console.error(`regenerate-fixture-manifest: ${built.error.message}`);
  process.exit(1);
}

const manifest = built.value;
const manifestPath = join(FIXTURE_CORPUS_ROOT, MANIFEST_JSON);
// `filepath` lets Prettier resolve the repo's own config, so the bytes written
// here are the bytes the pre-commit hook would leave behind (it formats staged
// files). The trailing newline comes from Prettier.
const manifestJson = await format(JSON.stringify(manifest), { filepath: manifestPath });
writeFileSync(manifestPath, manifestJson, 'utf8');
writeFileSync(
  join(FIXTURE_CORPUS_ROOT, CHECKSUM_MANIFEST_FILENAME),
  renderChecksumFile(manifest.entries),
  'utf8'
);

console.log(
  `regenerate-fixture-manifest: fixture ${FIXTURE_VERSION}, ` +
    `${String(manifest.entries.length)} files, ` +
    `manifestSha256 ${manifest.manifestSha256.slice(0, 12)}…`
);
