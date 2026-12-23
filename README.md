<div align="center">

# 🧬 RepoSplice

**Multi-Repo Composition Engine with AI-Augmented Stitching**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6+-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-1.1+-fbf0df?logo=bun&logoColor=000)](https://bun.sh)
[![Status](https://img.shields.io/badge/Status-In%20Development-orange)]()
[![MCP server](https://img.shields.io/badge/MCP-repo--stitcher%20(entry%20prepared%2C%20not%20published)-lightgrey)](MCP_COMPAT.md)

*Take two (or more) Git repositories and produce a **new, runnable, history-preserving** child repository — intelligently, not by naive file copying.*

</div>

---

## 🤔 The Problem

You need to combine code from multiple repositories into one. Today, that means:

- Manual `git subtree` or `git filter-repo` gymnastics
- Dependency hell when merging `package.json` / `pyproject.toml` / `Cargo.toml`
- Broken imports, missing configs, conflicting entrypoints
- Zero license visibility — shipping GPL code into an MIT project
- `git blame` and history lost forever
- Hours (or days) of manual glue work

## ✅ The Solution

**RepoSplice** automates the entire multi-repo merge workflow:

```bash
stitch add ./repo-a 'src/**'
stitch add ./repo-b 'src/**'
stitch merge --out C
```

Docker builds and tests the result, then you review the changes and approve them. Nothing is written to `--out` before that. The local Node workflow preserves the selected Git history and writes `CREDITS.md`, a CycloneDX SBOM, and `checksums.sha256`.

---

## ✨ Key Features

| Feature | Description |
|---------|-------------|
| 🎯 **Smart File Selection** | Select exactly the files you need — RepoSplice automatically resolves the full dependency closure (transitive imports). |
| 🔀 **History-Preserving Merge** | Uses `git filter-repo` + subtree merge so `git log` and `git blame` work perfectly in the output repo. |
| 📦 **Manifest Merge** | Parses and unions `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod` — flags semver collisions and suggests resolutions. |
| ⚖️ **License Compliance** | Reads the license each repository declares, normalizes it to SPDX, checks compatibility (permissive vs copyleft), and stops risky combinations. The packages they depend on are not checked. |
| 🤖 **AI Agent Loop** | An AI loop auto-fixes mechanical issues (deps, configs, file moves) and proposes new bridging code for human approval. |
| 🐳 **Sandbox Verification** | Spins up Docker containers to `install → build → test` the merged repo — green means it works. |
| 📜 **Full Provenance** | Generates `CREDITS.md`, CycloneDX SBOM, and git notes — every file in C is traceable to its origin. |
| 🖥️ **CLI + Web UI** | Full-featured CLI with interactive TUI *and* a browser dashboard with real-time streaming, diff viewer, and approval gates. |
| 🔌 **Multi-Provider AI** | Pluggable LLM support: OpenRouter (default), OpenAI, Anthropic, Ollama — switch via config. |

---

## 🏗️ Architecture

```
┌──────────────────────────────────────────────────────────┐
│                    USER INTERFACES                       │
│  ┌──────────────┐          ┌──────────────────────────┐  │
│  │  CLI (Ink)   │          │  Web UI (React + Vite)   │  │
│  └──────┬───────┘          └────────────┬─────────────┘  │
│         └──────────┬───────────────────-┘                │
│                    ▼                                     │
│        ┌─────────────────────┐                           │
│        │  Elysia HTTP/WS     │                           │
│        └──────────┬──────────┘                           │
└───────────────────│──────────────────────────────────────┘
                    ▼
┌──────────────────────────────────────────────────────────┐
│                 CORE LIBRARY                              │
│  Git Ops │ GitHub API │ Deps Merge │ License Scan        │
│  AI Agent│ Sandbox    │ Provenance │ Orchestration       │
│                                                          │
│  SQLite Job Queue  ·  Event Bus  ·  Result<T,E>          │
└──────────────────────────────────────────────────────────┘
                    │
     ┌──────────────┼──────────────┐
     ▼              ▼              ▼
  GitHub API    Docker Engine   LLM Providers
  (Octokit)     (dockerode)    (OpenRouter, Anthropic, Ollama)
```

### Monorepo Structure

```
RepoSplice/
├── packages/
│   ├── core/          # All business logic — zero UI deps
│   ├── cli/           # Terminal interface + Elysia server
│   ├── mcp/           # MCP server for AI clients
│   ├── shared/        # Types the server and the dashboard share
│   └── web/           # React dashboard (Vite + Tailwind)
├── docker/            # Sandbox Dockerfiles
├── docs/              # Generated documentation
└── project-plans/     # PRD, Architecture, Roadmap, ADRs
```

---

## 🚀 Quick Start

### Prerequisites

| Tool | Version | Check |
|------|---------|-------|
| **Git** | ≥ 2.40 | `git --version` |
| **Bun** | ≥ 1.1 | `bun --version` |
| **Docker** | ≥ 24.0 | `docker --version` |
| **git-filter-repo** | latest | `git filter-repo --version` |

### Installation

```bash
# Clone the repository
git clone https://github.com/inbesat/RepoSplice-.git
cd RepoSplice-

# Install dependencies
bun install

# Build the CLI and the dashboard, then verify your environment
bun run build:all
bun packages/cli/dist/index.js doctor
```

### Usage

#### CLI — Merge Two Repos

```bash
# Initialize a new stitch project
stitch init

# Add source repos with path selection
stitch add ./repo-a 'src/**'
stitch add ./repo-b 'src/**'

# Run the merge
stitch merge --out stitch-out

# Check status
stitch status
```

The local merge driver expects two Git repositories with root `package.json` files. Include build inputs and tests in the selected paths. `--dry-run` performs sandbox verification without publishing the output. Use `--offline` with a locally available sandbox image and a selection that can build without installing packages from a registry.

#### Web UI — Visual Merge Wizard

```bash
# Start the web dashboard
stitch serve

# Opens at http://localhost:3434
```

The dashboard follows one run from start to finish:

1. **Source**: choose a base repository (A) and a donor (B), from GitHub or this computer.
2. **Files**: pick the files to take from each.
3. **Run**: describe the feature you want, or leave it empty to only combine the files. Progress is live.
4. **Review**: read the diff, the test results and the licenses. Leave a file out, ask for a change, discard, or approve.
5. **Result**: find the new repository, its CREDITS, SBOM and checksums.

A feature request needs an AI provider and a model, set in Settings. Set its key in the environment where the server runs. The dashboard never asks for it.

The container has no network access by default. If the merged project has npm dependencies, turn on "Let the container download packages" in Settings. Only the install step gets network access.

---

## 🛠️ Tech Stack

| Layer | Technology |
|-------|-----------|
| **Runtime** | Bun (TypeScript) |
| **CLI** | Commander.js + Ink (React TUI) |
| **HTTP/WS** | Elysia |
| **Frontend** | React 19 + Vite + Tailwind CSS |
| **State** | Zustand |
| **Database** | SQLite (bun:sqlite) |
| **Git** | simple-git + git-filter-repo |
| **GitHub** | Octokit |
| **AI** | OpenRouter / OpenAI / Anthropic / Ollama |
| **Containers** | dockerode |
| **Validation** | Zod |
| **Error Handling** | neverthrow (Result\<T, E\>) |
| **Logging** | Pino |

> See [TECH_STACK.md](project-plans/TECH_STACK.md) for the complete, frozen technology blueprint.

---

## 📋 CLI Commands

| Command | Description |
|---------|-------------|
| `stitch init` | Initialize a new stitch project |
| `stitch add` | Add a source repository with path selection |
| `stitch merge` | Run the full merge pipeline |
| `stitch serve` | Start the web UI server |
| `stitch doctor` | Check system dependencies and configuration |
| `stitch status` | Show job history and current state |
| `stitch license` | Run standalone license scan |
| `stitch deps` | Analyze dependency graph |

---

## 🗺️ Roadmap

RepoSplice is built across **4 waves** with **366 phases** grouped into **19 epics**:

| Wave | Focus | Status |
|------|-------|--------|
| **Wave 0** | Foundation, dependencies, contract freeze | 🔧 In Progress |
| **Wave 1** | Core logic + CLI + Web UI (parallel tracks) | 📋 Planned |
| **Wave 1.5** | Eval framework, cross-lang support, confidence scoring, MCP | 📋 Planned |
| **Wave 2** | Integration, quality, documentation | 📋 Planned |
| **Wave 3** | Plugins, multi-user, enterprise features | 📋 Future |

> See [MASTER_PLAN.md](project-plans/MASTER_PLAN.md) for the full phased roadmap.

---

## 🔒 Security

- **No secrets in code** — `.env` files and environment variables only
- **Sandbox isolation** — Docker containers run with no network, read-only rootfs, memory/CPU limits
- **GitHub App auth** — fine-grained permissions preferred over PATs
- **AI provider keys** — never logged, redacted in audit output
- **Path traversal protection** — all file operations resolved against worktree root

> See [SECURITY.md](project-plans/SECURITY.md) for the full security policy.

---

## 📖 Documentation

| Document | Description |
|----------|-------------|
| [PRD.md](project-plans/PRD.md) | Product Requirements — scope, personas, features |
| [ARCHITECTURE.md](project-plans/ARCHITECTURE.md) | System architecture, data flow, DB schema |
| [TECH_STACK.md](project-plans/TECH_STACK.md) | Canonical technology choices (frozen) |
| [MASTER_PLAN.md](project-plans/MASTER_PLAN.md) | 366-phase roadmap across 4 waves |
| [DECISIONS.md](project-plans/DECISIONS.md) | Architecture Decision Records (ADRs) |
| [SECURITY.md](project-plans/SECURITY.md) | Security boundaries and policies |
| [INTEGRATIONS.md](project-plans/INTEGRATIONS.md) | Third-party API interface docs |
| [CONTEXT.md](project-plans/CONTEXT.md) | Documentation navigation index |
| [BRANCHING.md](BRANCHING.md) | Git branching model (`dev`/`main`), PR rules, ownership lanes |
| [CONTRACTS.md](CONTRACTS.md) | Frozen core/web wire contracts and how to change them |
| [EVAL.md](EVAL.md) | Evaluation methodology, the baseline numbers and how to reproduce them |
| [CONFIDENCE.md](CONFIDENCE.md) | What the confidence score means, the factors and weights, the threshold policy and its limits |
| [MCP_QUICKSTART.md](MCP_QUICKSTART.md) | Zero-to-merge quickstart for the MCP server: install, shared config, example session, progress streaming, troubleshooting |

---

## 🤝 Contributing

We welcome contributions! Here's how to get started:

1. **Fork** the repository
2. **Clone** your fork and run `bun install`
3. **Read** the [CONTEXT.md](project-plans/CONTEXT.md) navigation index
4. **Check** [MASTER_PLAN.md](project-plans/MASTER_PLAN.md) for available phases
5. **Follow** the tech stack — see [TECH_STACK.md](project-plans/TECH_STACK.md)
6. **Submit** a PR with conventional commit messages (`feat:`, `fix:`, `chore:`)

### Quality Gates

All PRs must pass:

```bash
bun run lint        # Zero ESLint errors
bun run typecheck   # Zero TypeScript errors
bun run test        # All tests pass, coverage thresholds met
bun run build       # All packages build successfully
```

---

## 📊 Success Metrics (MVP Targets)

| Metric | Target |
|--------|--------|
| Time to green (from init to passing sandbox) | < 5 minutes |
| Merge success rate (first try) | > 80% |
| License false-negative rate | 0% |
| Provenance completeness | 100% |
| CLI cold-start time | < 2 seconds |
| Web UI time to interactive | < 3 seconds |

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).

---

<div align="center">

**Built with 🧬 by [inbesat](https://github.com/inbesat)**

*Splice your repos. Ship faster.*

</div>
