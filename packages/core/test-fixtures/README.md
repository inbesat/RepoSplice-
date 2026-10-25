# The fixture corpus

Integration fixtures are **shared truth**: unit, integration and end-to-end
suites all read them, so a fixture that drifts silently breaks tests that are
nowhere near the edit. This directory is therefore content-addressed and
immutable per version — change a fixture through the verify-and-regenerate
workflow below, never in place.

## Versioning and the integrity check

| Thing | Where | Rule |
|---|---|---|
| `FIXTURE_VERSION` | `packages/core/src/test/fixture-corpus.ts` | The corpus version. Bump it only when a fixture's **intent** changes. |
| the same string | `integration/version.txt` | Carries the version next to the data, so code and data cannot drift apart. |
| the manifest | `integration/checksums.json` | Every file under `integration/` with its sha256, built by the P-186 module. |
| a human view | `integration/checksums.sha256` | The same digests as `sha256sum -c` lines. |
| the check | `packages/core/src/test/fixtures.verify.test.ts` | Refuses a fixture that no longer matches the manifest. |

**The regeneration loop** — edit a fixture, then:

```
bun run packages/core/scripts/regenerate-fixture-manifest.ts
```

It rewrites both manifest files. Commit them **together with the fixture edit**
in the same change. `generatedAt` is pinned to the freeze timestamp rather than
read from the clock, so re-running the script with no fixture change is a no-op
and `git diff` stays empty. Bump `FIXTURE_VERSION`, `integration/version.txt` and
the pinned timestamp together when the *meaning* of a fixture changes.

`integration/.gitattributes` sets `* -text` so git never line-ending-converts a
hashed file on checkout — without it, a Windows checkout would hand a fixture
CRLF bytes and every verification would drift.

## `integration/repos/` — the A/B pair

Extends the P-188 A/B fixtures with the content the integration suites need.
Following the P-188 decision, the **content** is committed as real files and the
**git history** is declared in `fixtures/history.json` and replayed at test time
with a fixed identity per commit — a committed `.git` directory would not be
tracked as content anyway, and a baked-in object database would fix
machine-authored commit SHAs.

| Fixture | What it is for | Expected outcome |
|---|---|---|
| `repos/a/` | The upstream side. `license: MIT`; deps `lodash@^4.17.21`, `left-pad@^1.3.0`; `package-lock.json`; `src/deep/nested/marker.js` four levels deep. | Merges cleanly on its own. Its MIT declaration is permissive, so no flag. |
| `repos/b/` | The fork. `license: GPL-3.0-only`; deps `lodash@^3.10.1`, `left-pad@^1.3.0`; `bun.lock`; the same nested depth. | **Conflicting versions → review verdict** (`lodash` ranges do not intersect, P-109/P-111). **GPL → warn** (P-120). |
| `repos/*/fixtures/history.json` | Three commits each, newest first, **distinct authors** (`Ada Author`, `Bo Builder`, `Dana Docs`/`Cara Coder`) — the provenance input for P-181/P-182. | A replay yields exactly those authors in that order, and the union of the declared files equals the replayed tree. |

`left-pad@^1.3.0` is declared by **both** sides on purpose: it is the shared
dependency, so a conflict detector that reports it is reporting a false
positive. `fixtures/history.json` is deliberately **not** declared as one of its
own commits — the replay would have to contain itself.

## `integration/licenses/` — the SPDX scenarios

Small synthetic packages with a declared `license` and a pinned dependency
licence map (`licenses.json`), mirroring the shape of the existing
`packages/core/src/license/__tests__/fixtures/` set. `BSD-2-Clause` is added
here because that set does not cover it.

| Fixture | Declared | Pinned dependency | Expected outcome |
|---|---|---|---|
| `licenses/mit/` | `MIT` | `lodash: MIT` | **allow** — permissive. |
| `licenses/gpl/` | `GPL-3.0-only` | `gpl-lib: GPL-3.0-only` | **warn** — strong copyleft, severity `warning` for a JS/TS project (P-120). |
| `licenses/bsd2/` | `BSD-2-Clause` | `bsd-lib: BSD-2-Clause` | **allow** — permissive. |
| `licenses/dual/` | `["MIT", "Apache-2.0"]` | `dual-lib: MIT OR Apache-2.0` | **allow via the dual** — a compound `OR` expression, so no single category and no single-licence lookup (P-122). |
| `licenses/unknown/` | *(no `license` field)* | `mystery-lib: UNKNOWN` | **review** — an absent declaration and an `UNKNOWN` dependency are never silently allowed (P-123). |

## `packages/cli/test-fixtures/` — CLI configs and sessions

| Fixture | What it is |
|---|---|
| `config/stitch.toml` | A per-project config exercising the sections this repo's schema actually defines: `github.authType`, `sandbox.backend`, `sandbox.limits`, `paths`, `licensePolicy`. |
| `config/config.json` | The user-level store the CLI reads for provider keys. Both keys are the literal `SET_ME` — a fixture placeholder, never a credential. |
| `sessions/eval-config.json` | A valid `evalConfigSchema` document (P-323): corpus, output dir, parallelism, timeout. |
| `sessions/run-summary.json` | A valid `evalRunSummarySchema` document with one failed pair, so an eval report test has a real summary to read. |

The web-side committed repos at `packages/web/e2e/fixtures/repos/{a,b}` are a
separate copy owned by the P-233 browser tests and are **not** touched by this
corpus.

## Provenance of the fixtures

- The A/B pair extends the P-188 fixtures (`packages/core/src/provenance/__tests__/fixtures/index.ts`), which stay as they are so their consumers keep passing.
- The package shapes follow the P-112 ecosystem manifests; the licence shapes follow P-119–P-123 and reuse the naming of the existing licence fixtures.
- The lockfiles record the **resolved version graph** a resolver reads (`lodash@4.17.21` in `a`, `lodash@3.10.1` in `b`). Registry integrity digests are deliberately absent: these fixtures are never installed, so recording a hash would be recording something nothing checks.
- The corpus under `integration/` is hashed. The four `*-resolver-repo/` directories beside it belong to the P-334–P-345 accuracy work and keep their own `ground-truth.json`; they are out of scope here.
