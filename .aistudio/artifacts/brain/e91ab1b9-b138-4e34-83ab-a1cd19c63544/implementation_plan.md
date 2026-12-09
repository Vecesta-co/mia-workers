# MIA Benchmark Suite, CLI Init & Reproducible CI Evidence

End-to-end verification milestone turning MIA's routing efficiency claims into reproducible empirical evidence across 30 real coding tasks in 3 repositories, paired with one-command onboarding (`npx mia init`), Markdown comparison reporting (`mia report --format markdown`), honest published metrics, and automated PR verification.

## User Review & Critical Decisions

> [!IMPORTANT]
> All Phase 1 design choices have been confirmed and lock in the reproduction, onboarding, and CI architecture below.

- **Confirmed Decision 1 (Benchmark Execution Mode)**: Default to **deterministic fixture replay** across 30 real multi-file repository tasks so any contributor or CI runner without paid API keys reproduces exact results in seconds, with an optional live upstream mode (`--live`) when real provider API keys are present.
- **Confirmed Decision 2 (`mia init` Configuration Scope)**: Automatically generate all four targets—the project MIA configuration starter, Claude Code local proxy base URL settings, Aider configuration, and OpenCode configuration—using safe non-destructive writes.
- **Confirmed Decision 3 (One-Command Reproduction Entrypoint)**: Expose a single `npm run bench` script that executes both `baseline` and `mia` runs back-to-back and renders the final Markdown comparison table for both developers and GitHub Actions.

## 1. Overview & Core Concept

- **What It Does**: Replaces unverified routing claims with an executable 30-task coding benchmark across 3 distinct repositories, recording real SQLite ledger events (`cost_usd`, wall-clock latency, token breakdown, pass rate) under both frontier-only `baseline` execution and routed `mia` execution.
- **Target Audience / Persona**: Engineers cloning the repository to evaluate cost/latency savings, contributors opening PRs, and CLI users onboarding Claude Code, Aider, or OpenCode in one command.
- **Key Value**: Anyone cloning the repo can run `npm run bench` (or `mia bench` + `mia report --format markdown`) and see the exact baseline-vs-routed USD, wall-clock duration, and pass rate reproduced locally, matching the verified numbers published in the README and enforced on every PR in CI.

## 2. Developer Experience & CLI Output Design

- **Key User Flows**:
  1. **Zero-Friction Onboarding (`npx mia init` -> `mia doctor` -> `mia start`)**: Running `npx mia init` scaffolds the project routing config plus Claude Code, Aider, and OpenCode client configs pointing to `http://127.0.0.1:8787`, prints clear next steps, and passes `mia doctor` validation immediately.
  2. **One-Command Benchmark Reproduction (`npm run bench`)**: Runs `baseline` (frontier model on every call) and `mia` (full Stage 1 triage -> policy -> model slot -> `big`/`biggest` repo context -> watchdog pipeline) across all 30 tasks, writes results into the SQLite ledger, and outputs the Markdown comparison table via `mia report --format markdown`.
  3. **Targeted Runs (`mia bench --mode baseline` / `mia bench --mode mia`)**: Supports running either benchmark mode independently against the shared ledger DB or overriding with `--live` for real upstream API evaluation.
- **CLI Formatting & Output Hierarchy**:
  - Crisp, plain tabular Markdown output designed for terminal readability, GitHub PR summaries, and direct pasting into documentation (`Mode | Tasks | Passed | Pass Rate | Total Cost (USD) | Wall-Clock (ms)` plus per-repo and per-tier breakdowns).
  - Non-destructive `init` diagnostics distinguishing newly created files, skipped existing files (unless forced), and exact config paths written.

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Self-Contained Deterministic Fixture Corpus + Real Workspace Validation (Default) with `--live` Opt-In**
  - *Chosen Approach*: Bundle 3 real codebases (authentication API, financial ledger, and CLI parser—10 realistic tasks each) evaluated against actual task validators in isolated temp directories, paired with deterministic frontier vs. routed execution traces in default mode and real HTTP dispatch in `--live` mode.
  - *Why*: Guarantees deterministic, zero-secret PR verification in GitHub Actions and immediate reproducibility for strangers cloning the repo without requiring paid API credits, while still proving real MIA policy, context capping, escalation, and pricing ledger math end to end.
  - *Alternatives Considered*: Requiring live Anthropic/OpenRouter keys for all benchmarks (rejected because CI PRs from forks and first-time evaluators cannot run it out of the box).
- **Decision 2: Persist Benchmark Comparison Metrics Directly in the SQLite Ledger**
  - *Chosen Approach*: Store benchmark run summaries and per-task execution rows in dedicated SQLite ledger tables alongside existing request events so `mia report --format markdown` dynamically builds the baseline-vs-MIA comparison table from real recorded runs.
  - *Why*: Eliminates separate fragile JSON report parsing and keeps all measurement reporting backed by a single SQLite source of truth.
  - *Alternatives Considered*: Standalone ephemeral stdout formatting in the runner only (rejected because running `mia bench --mode baseline`, then `mia bench --mode mia`, then `mia report --format markdown` as separate commands requires durable state between invocations).
- **Decision 3: Strictly Measured Numbers in README**
  - *Chosen Approach*: Execute `npm run bench` before writing the documentation and transcribe the exact observed dollar cost, wall-clock runtime, and pass rate along with explicit methodology, task distribution, and caveats (fixture replay vs. `--live` usage).
  - *Why*: Zero unverified percentages or speculative marketing claims.

## 4. Technical Architecture & Data Strategy

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                         Single Entrypoint: npm run bench                     │
└───────────────┬──────────────────────────────────────┬───────────────────────┘
                │                                      │
                ▼                                      ▼
┌───────────────────────────────┐      ┌───────────────────────────────────────┐
│  mia bench --mode baseline    │      │  mia bench --mode mia                 │
│  (Frontier model every call)  │      │  (Triage -> Policy -> Context -> Guard)│
└───────────────┬───────────────┘      └───────────────┬───────────────────────┘
                │                                      │
                └──────────────────┬───────────────────┘
                                   ▼
                 ┌──────────────────────────────────┐
                 │  30 Tasks Across 3 Fixture Repos │
                 │  (10 auth, 10 billing, 10 cli)   │
                 │  Isolated temp copy + real check │
                 └─────────────────┬────────────────┘
                                   ▼
                 ┌──────────────────────────────────┐
                 │  SQLite Measurement Ledger       │
                 │  • request events & pricing math │
                 │  • benchmark run summaries       │
                 └─────────────────┬────────────────┘
                                   ▼
                 ┌──────────────────────────────────┐
                 │  mia report --format markdown    │
                 │  Comparison Table + Tier Metrics │
                 └──────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────────────────┐
│  Onboarding & CI                                                             │
│  • npx mia init  ──▶ Project YAML + Claude Code + Aider + OpenCode configs   │
│  • mia doctor    ──▶ Schema + model capability guards check                  │
│  • GitHub Actions PR Gate ──▶ conformance + policy + chaos + npm run bench   │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Data Model & State**:
  - Extend the SQLite ledger schema idempotently with benchmark run metadata (`run_id`, `mode`, `repo_count`, `task_count`, `passed_count`, `total_cost_usd`, `wall_clock_ms`, `driver`, `created_at`) and per-task outcomes (`task_id`, `repo`, `tier`, `model`, `passed`, `cost_usd`, `duration_ms`, `tokens`) keyed cleanly without breaking existing event rows or ledger queries.
  - Task corpus definitions hold isolated repo file trees, task prompts/elaborations, expected complexity/triage profiles, realistic token footprints, and real programmatic assertion verifiers run against temporary workspaces.
- **Interactive CLI & Execution Flow**:
  - Client `init` checks existing files before writing, creates parent directories safely, supports `--force` and custom `--port`/`--dir` flags, and verifies generated project config with the same validator used by `mia doctor`.
  - GitHub Actions runs build, typecheck, conformance, policy, chaos, context, doctor, and full benchmark comparison on every pull request and main push.
