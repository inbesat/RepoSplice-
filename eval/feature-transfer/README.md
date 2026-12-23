# Public feature transfer acceptance task

This is the reference task for RF-00 through RF-02 in the [prompt-to-feature roadmap](../../project-plans/PROMPT_TO_FEATURE_ROADMAP.md).

## Inputs

| Role | Public Git repository | Pinned tag | Commit | Declared license |
| --- | --- | --- | --- | --- |
| Base | `https://github.com/chalk/ansi-regex.git` | After `v6.0.1` | `a28b8e7ee67aa9996ba44bf123f0436eea62d285` | MIT |
| Donor | `https://github.com/chalk/strip-ansi.git` | `v7.0.0` | `316ff53b074b4b1465e18a35e5d792b27ecc2865` | MIT |

> Keep the base's default ANSI regex factory and its onlyFirst option. Bring over strip-ansi's behavior as a named `stripAnsi` export on the base package, including string validation. Use the selected base implementation for matching, keep the JavaScript and type exports in sync, and cover styled text, ANSI hyperlinks, and plain text.

Both parents declare the same ranges for their development dependencies and can use the same Node sandbox. The donor depends on the base package. The base pin is an upstream formatting fix after `v6.0.1`. The tag itself fails its own lint gate on mixed indentation. Run tests with Node 22 and the repository's Node sandbox image from [TESTING.md](../../TESTING.md). Budget three minutes for each dependency install, ninety seconds per upstream test command, and at most two automated repair attempts in RF-02. Save failures with the exact stage and exit code.

## Replay

Run these commands from a checkout of RepoSplice. Use a disposable directory outside the project for both public repositories.

```powershell
$fixtureDir = Join-Path $env:TEMP ('reposplice-feature-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixtureDir | Out-Null
git clone https://github.com/chalk/ansi-regex.git (Join-Path $fixtureDir 'base')
git -C (Join-Path $fixtureDir 'base') checkout --detach a28b8e7ee67aa9996ba44bf123f0436eea62d285
git clone --branch v7.0.0 https://github.com/chalk/strip-ansi.git (Join-Path $fixtureDir 'donor')
git -C (Join-Path $fixtureDir 'base') rev-parse HEAD
git -C (Join-Path $fixtureDir 'donor') rev-parse HEAD
node eval/feature-transfer/ansi-strip.oracle.mjs (Join-Path $fixtureDir 'base/index.js')
```

Compare both HEADs with the listed commits before recording results. The oracle must exit 1 on the unmodified base with “Expose the donor feature as a named stripAnsi export.” The earlier assertions must pass. Run both upstream suites in a disposable container with the pinned sources mounted read-only.

```powershell
docker run --rm --mount "type=bind,source=$fixtureDir,target=/inputs,readonly" --entrypoint sh reposplice-sandbox-node:local -c 'set -eu; for source in base donor; do mkdir -p /tmp/$source; cp -r /inputs/$source/. /tmp/$source/; cd /tmp/$source; timeout 180 npm install --ignore-scripts --no-audit --no-fund --fetch-retries=1; timeout 90 npm test; done'
```

For RF-02, run the same oracle against the child’s base entry point. Require exit 0, the base regression suite, both sources' history, and attribution for the donor code and new integration edits. Check the named TypeScript export separately with the base's existing type test runner. A scratch positive control confirmed the oracle can pass using the two selected implementations. It is independent of the future prompt-driven CLI and does not count as an RF-02 result.
