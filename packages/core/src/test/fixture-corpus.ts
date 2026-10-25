// P-254 — the integration corpus' machine-readable index.
//
// The fixtures themselves are DATA under `packages/core/test-fixtures/`; this
// module is the one place the suites (and the regeneration script) agree on
// where they are, what they mean, and which version they are. `FIXTURE_VERSION`
// is bumped only when a fixture's INTENT changes, and the corpus carries the
// same string in `version.txt`, so the code and the data cannot drift apart.

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LicenseCategory } from '../license/types.js';

/** The corpus version (P-254 step 6). Bump it when a fixture's intent changes. */
export const FIXTURE_VERSION = '1.0.0';

const HERE = dirname(fileURLToPath(import.meta.url));

/** `<repo>/packages/core/test-fixtures/integration` */
export const FIXTURE_CORPUS_ROOT = join(HERE, '..', '..', 'test-fixtures', 'integration');

/** The two mini-repos whose declared history the corpus replays. */
export const FIXTURE_REPOS = ['a', 'b'] as const;

/** The dependency the two repos disagree about (P-109/P-111). */
export const FIXTURE_CONFLICT = {
  package: 'lodash',
  rangeA: '^4.17.21',
  rangeB: '^3.10.1',
} as const;

/** One license fixture and the outcome its README entry promises. */
export interface LicenseFixtureCase {
  /** Directory name under `<corpus>/licenses/`. */
  readonly name: string;
  /** The package's own `license` field, normalised; `[]` when it is absent. */
  readonly declared: readonly string[];
  /** The dependency whose license the fixture pins in `licenses.json`. */
  readonly dependency: string;
  /** That dependency's license, exactly as pinned. */
  readonly dependencyLicense: string;
  /**
   * The category the pinned license must normalise to, or `null` when it is a
   * compound expression (asserted as a disjunction instead).
   */
  readonly dependencyCategory: LicenseCategory | null;
  /** Whether the GPL check must flag this declaration (P-120). */
  readonly flagged: boolean;
}

/** The five license scenarios: normal, GPL, BSD-2-Clause, dual SPDX, unknown. */
export const FIXTURE_LICENSE_CASES: readonly LicenseFixtureCase[] = [
  {
    name: 'mit',
    declared: ['MIT'],
    dependency: 'lodash',
    dependencyLicense: 'MIT',
    dependencyCategory: 'permissive',
    flagged: false,
  },
  {
    name: 'gpl',
    declared: ['GPL-3.0-only'],
    dependency: 'gpl-lib',
    dependencyLicense: 'GPL-3.0-only',
    dependencyCategory: 'strong-copyleft',
    flagged: true,
  },
  {
    name: 'bsd2',
    declared: ['BSD-2-Clause'],
    dependency: 'bsd-lib',
    dependencyLicense: 'BSD-2-Clause',
    dependencyCategory: 'permissive',
    flagged: false,
  },
  {
    name: 'dual',
    declared: ['MIT', 'Apache-2.0'],
    dependency: 'dual-lib',
    dependencyLicense: 'MIT OR Apache-2.0',
    dependencyCategory: null,
    flagged: false,
  },
  {
    name: 'unknown',
    declared: [],
    dependency: 'mystery-lib',
    dependencyLicense: 'UNKNOWN',
    dependencyCategory: 'unknown',
    flagged: false,
  },
];
