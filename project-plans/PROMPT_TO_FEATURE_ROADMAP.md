# RepoSplice prompt-to-feature roadmap

Updated 2026-11-29 · Implementation handoff

## Product outcome

A user supplies two existing Git repositories, chooses which one to use as the base, and describes the features to keep or bring over. RepoSplice resolves both sources to commits, finds the relevant code and its dependencies, proposes edits, and builds and tests a new Git repository. The user can inspect the diff and verification evidence before approving publication to a local directory or a new GitHub repository.

Example prompt — “Keep the dashboard from A, bring over CSV export from B, and add a test that checks the exported column order.”

The intake accepts any pair of accessible Git repositories. The product publishes a result when it can verify the requested behavior with a supported runtime. For unsupported combinations, it reports the specific missing runtime, integration, fixture, or input and retains the findings for review. A copied file, a passing install, or an agent's success message alone does not establish that a feature works.

## Start here

1. Read [AGENTS.md](AGENTS.md), [PROGRESS.md](PROGRESS.md), [PRD.md](PRD.md), [ARCHITECTURE.md](ARCHITECTURE.md), [INTEGRATIONS.md](INTEGRATIONS.md), and [DECISIONS.md](DECISIONS.md). Inspect the current working tree before editing and preserve existing work.
2. Use this roadmap to sequence the expanded product. Use [MASTER_PLAN.md](MASTER_PLAN.md) and [PHASES_DETAILED.md](PHASES_DETAILED.md) for existing interfaces and phase requirements. Record changes to frozen contracts and additions to product scope in `DECISIONS.md`. These milestones do not replace the P-numbered phases.
3. Start with **RF-00**. Complete phases in order. On a resumed session, read the latest evidence and resume the first unchecked phase. Keep changes small enough to verify through the CLI or dashboard before moving on.
4. For every phase, record the changes, exact validation commands, outcomes, evidence locations, and remaining gaps in `PROGRESS.md`. Mark a phase complete only after every exit check passes. Report skipped checks and missing credentials, infrastructure, or human ratings explicitly.
5. Keep automated tests deterministic where possible. Run separately labeled live provider, Docker, GitHub, and browser checks when a phase requires them. Use disposable workspaces and accounts for publication tests. Maintain existing CLI behavior and check contract compatibility with `bun run check:contracts`.

### Baseline to preserve

- Two local Node repositories have merged through the built CLI and Chromium with Docker. The child preserved each parent's Git history and included credits, checksums, an SBOM, and a provenance note. The dashboard showed live progress and restored selections and results on reload.
- Public repository trials have yet to publish a child. They exposed conflicting dependency ranges, missing build scripts, duplicate workspace names, and sandbox runtime or timeout issues. Consult the phase tracker before relying on an earlier diagnosis.
- The production merge route still needs prompt-driven editing, review before publication, broader runtime coverage, durable restart recovery, and live artifact delivery. Inspect the existing AI, sandbox, and orchestration modules for reusable components before introducing new abstractions.

| Milestone | Exit point | Planning estimate for one full-time engineer |
| --- | --- | --- |
| Prompt-driven demo | RF-02 | 3–5 weeks from the current baseline |
| Private beta | RF-06 | 2–4 months total |
| Public release | RF-08 | 6–12+ months total |

Estimates assume normal access to Docker, pinned repositories, an AI provider, and review time. Re-estimate after the first real feature transfer. All phases start open.

## Phases

### RF-00 · [ ] Establish the baseline and select a real task

**Work.** Run the current build, typecheck, tests, contract freeze, and Docker-backed CLI verification using [TESTING.md](../TESTING.md). Check the served dashboard. Inventory code and missing wiring for agent tools, providers, orchestration, approvals, GitHub publishing, provenance, and runtime adapters. Pick one compatible public Node pair with pinned commits and a small user-visible feature such as CSV export. Record the base behavior to preserve, the donor behavior to transfer, and a test that fails on the base and passes when the feature is integrated. Capture the input license information and test budget.

**Exit.** The local baseline is reproduced or every divergence is recorded. The public pair, prompt, source commits, test oracle, and replay commands are documented. The baseline fails the feature test for the expected reason and passes its existing baseline checks.

### RF-01 · [ ] Turn a prompt into a reviewable integration plan

**Work.** Add structured input for base, donor, pinned commits, prompt, and limits. Detect runtimes and entry points. Index relevant code, tests, manifests, and documentation with file and symbol references. Reuse `packages/core/src/ai` and `packages/core/src/agent` where their contracts fit. Return a typed plan with the requested behavior, code references in both sources, proposed changes, dependencies, test plan, unsupported items, and unresolved questions. Treat repository content as input data and enforce tool permissions in code. Surface an actionable error when the request is too ambiguous to plan.

**Exit.** The built CLI accepts the RF-00 prompt and produces a source-grounded plan against both pinned commits. A deterministic provider fixture gives reproducible output. A live provider run identifies the donor feature and the correct base integration points. An ambiguous request produces a question or typed refusal without editing sources.

### RF-02 · [ ] Execute and prove the first prompt-driven transfer

**Work.** Wire the plan into the shared merge driver in `packages/cli/src/commands/merge-driver.ts` and the existing agent loop. Apply bounded edits to a staged child. Support the integration edits the reference task actually requires, including imports, entry-point wiring, dependency changes, and a behavioral test. Preserve selected Git history and provenance. Verify with Docker through `merge-verification.ts`. Bound repair attempts, runtime, and provider spend. Save the proposed diff, verification logs, and failure reason. Provide a CLI approval step before publication.

**Exit.** The built CLI transfers the feature between the two pinned public repos from the prompt. The feature test passes on the child and the base regression tests still pass. The donor source remains unchanged. The child includes both source histories and provenance for copied and generated changes. Rejection or a deliberately failing behavioral test leaves the destination absent. Demonstrate a repeat run from the recorded inputs.

### RF-03 · [ ] Complete the browser workflow and artifact delivery

**Work.** Wire source selection, prompt, generated plan, diff, progress, approval, results, and History through the same driver. Reuse `packages/cli/src/server/browser-workspace.ts`, the web routes, and the P-252 API schemas. Bind approval to the exact staged diff and verification result. Serve authorized artifact metadata and downloads for the diff, test report, credits, checksums, SBOM, and repository. Show useful empty, loading, failed, unsupported, and rejected states. Preserve the active job link across reloads.

**Exit.** Chromium drives the built server from two sources and a prompt through verification, review, approval, and results. A separate Chromium run rejects the result and proves publication did not happen. Live progress, refresh, history, artifact access, and response schemas pass the real browser CI gate. Reconcile with P-160, P-185, P-218, P-252, and P-256.

### RF-04 · [ ] Make jobs and publication safe to retry

**Work.** Extend the P-239/P-240 job implementation to persist the inputs and artifacts needed to resume. Use leased stage ownership and durable checkpoints. Support cancellation and recovery after a worker or server restart. Make publication idempotent and retain a receipt tying the published commit to the approval. Add GitHub publishing with least-privilege credentials and an explicit destination for a new repository.

**Exit.** Kill a worker during verification and during publication in integration tests. Restarting recovers or cleanly retries the job with the same inputs. An expired worker cannot overwrite the recovered result. A repeated approval or publish request creates one output. Cancellation and rejection leave no publication. Validate GitHub publication separately with a disposable repository and authorized credentials.

### RF-05 · [ ] Expand runtime and repository support

**Work.** Define an adapter contract for detection, dependency planning, install, build, test, and artifact collection. Grow Node coverage first, including existing package manager differences, test-only packages, incompatible development dependencies, and duplicate package names. Integrate the existing Python pieces as the next complete adapter. Pin sandbox toolchains and capture per-source commands and versions. Support a mixed-runtime composition only when there is a verified integration boundary such as HTTP or a CLI with a documented contract. Base the next adapter on measured demand.

**Exit.** Pinned public examples cover at least two distinct Node transfers, one Python transfer, and one mixed-runtime integration with an end-to-end behavioral test. Unsupported or incompatible pairs return a typed result with a specific explanation. The support matrix lists exact stacks, versions, constraints, and verified examples.

### RF-06 · [ ] Qualify the private beta with real tasks

**Work.** Extend `eval/corpus` with pinned, prompt-driven tasks and a held-out set. Include compatible and incompatible dependencies, multiple files and integration points, unsupported inputs, and deliberate failures. Track behavioral success, base regressions, false success claims, human correction, latency, and provider cost. Compare with a documented manual baseline or human review. Integrate relevant P-327/P-333 work and record thresholds before evaluating the held-out cases.

**Exit.** Publish an internal report with the corpus, thresholds, exact commands, results, costs, and known limitations. No false publication occurs on mandatory failure cases. Independent users complete the prompt, review, and publish flow without an engineer driving it. Every advertised runtime has a passing live case and a supported failure path.

### RF-07 · [ ] Prepare the hosted service

**Work.** Add authenticated accounts and workspace authorization, an isolated worker pool for executing repository code, scoped secrets, tenant-aware artifacts, quotas, and rate limits. Keep the UI, job queue, and workers operationally separate. Define dependency-fetch policy, runtime and network limits, logs and metrics, retention and deletion, and operational alerts. Threat-model untrusted repositories and prompts. Document deployment, rollback, backup, and restore.

**Exit.** Review and exercise isolation, access restrictions, budget enforcement, restart recovery, backup restore, and rollback in staging. A repository's code cannot access other jobs' files, credentials, or the worker control plane. The hosted service survives the recorded concurrency and load targets. Review observed performance and cost before raising limits.

### RF-08 · [ ] Release and operate the public product

**Work.** Publish onboarding, supported combinations, limitations, pricing or quotas as applicable, support channels, and the current demo. Add opt-in feedback and monitor success, verification failures, and cost. Ship through a staged rollout with a rollback path. Maintain CI across supported stacks and run scheduled live checks on pinned tasks.

**Exit.** A new user signs in, submits two repos and a prompt, reviews the verified result, and publishes a child using the production entry point. An unsupported task returns a useful diagnosis with no publication. Operations owners have rehearsed a rollback and can diagnose a failed job from its recorded evidence. Record the release and the support matrix in the phase tracker.
