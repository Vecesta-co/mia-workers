<p align="center">
  <img src="assets/brand/banner.svg" alt="Mia Workers — Model Intelligence Arbitrage" width="100%" />
</p>

<h1 align="center">Mia Workers</h1>
<h3 align="center">Model Intelligence Arbitrage</h3>
<p align="center">
  <strong>A local routing proxy for AI coding CLIs — measured honestly, scoped truthfully, built for rigor.</strong><br/>
  <em>By Vansh Dhawan · Founder, Vecesta.co · 2026</em>
</p>

<p align="center">
  🌐 <strong>Live site &amp; documentation:</strong> <a href="https://Vecesta-co.github.io/mia-workers/">https://Vecesta-co.github.io/mia-workers/</a><br/>
  <a href="https://github.com/Vecesta-co/mia-workers/releases/latest">Latest Release</a> · <a href="https://github.com/Vecesta-co/mia-workers/issues">Issues</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-v1.0.0--measured-orange" alt="Version v1.0.0-measured" />
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" />
  <img src="https://img.shields.io/badge/tests-186%20passing-brightgreen" alt="Tests 186 passing" />
  <img src="https://img.shields.io/badge/CI-passing-brightgreen" alt="CI Status" />
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Platform support" />
  <img src="https://img.shields.io/badge/built%20with-Hono-blue" alt="Built with Hono" />
  <img src="https://img.shields.io/badge/privacy-no%20telemetry-brightgreen" alt="No telemetry" />
  <img src="https://img.shields.io/badge/status-measured-yellow" alt="Status measured" />
</p>

## What is Mia Workers?

Mia Workers (Model Intelligence Arbitrage) is a local routing proxy (`127.0.0.1:8787`) that sits between AI coding CLIs and LLM providers. It sends a redacted task summary to a free triage model to score complexity, runs a pure deterministic policy engine to pick a size-matched execution tier, and logs every token and dollar in local SQLite—so routing decisions are proven by measurement, not guesswork.

## The Honest Result

`SOURCE: live | provider: Groq | model: gpt-oss-120b | context: baseline=full, mia=tier | max_tokens: 16384 | triage: openai/gpt-oss-120b (conservative) | 6 tasks | 1 repos | lever: reasoning_effort + context (single-model)`

On Groq `gpt-oss-120b`, `n=6`, `1` repo (`v1.0.0-measured`, context on `big`/`biggest` only): **Mia Workers was 16.3% more expensive and 21.0% slower at equal strict pass rate (`5/6 = 83.3%`).** Routing cut initial execution cost **70.4%** (`$0.00917` vs `$0.03098`), but escalation costs (`$0.02582`, 5 escalations) exceeded the upfront reduction. Triage calibration: **60.0%** model-judged exact agreement (`n=50`), **21.6%** fallback, **90.9%** within-one, **88/88** I5 clean. **Enforce mode is experimental; `shadow` is default — an evidence-based decision, not a guess.**

> Withholding `$0.00034` of repo context (~1,024 tokens) cost `$0.00516` per escalation — a **15× bad trade**. Context is cheap. Failure is expensive.

| Arm (`n=6`, `auth-api`, equal `strict_pass=5/6`) | `strict_pass` | `cost_to_completion` | `triage` | `exec` | `esc` | Escalations | Latency (excl. throttle) | Wall clock |
|---|---|---|---|---|---|---|---|---|
| `baseline` (`high` + full context) | 5/6 (83.3%) | `$0.03098` | `$0.00000` | `$0.03098` | `$0.00000` | 0 | `35.1s` | `216.5s` |
| `mia` (`v1.0.0-measured`, context `big`/`biggest` only) | 5/6 (83.3%) | `$0.03604` | `$0.00105` | `$0.00917` | `$0.02582` | 5 | `42.5s` | `345.9s` |
| `mia` follow-up (context on **all tiers**, `FINAL_EVIDENCE.md`) | 5/6 (83.3%) | `$0.01379` | `$0.00161` | `$0.00548` | `$0.00670` | 2 | `18.2s` | `190.8s` |

See [CLOSE_EVIDENCE.md](CLOSE_EVIDENCE.md) for the `v1.0.0-measured` raw output and [FINAL_EVIDENCE.md](FINAL_EVIDENCE.md) for the follow-up `--context-all-tiers` run (all 5 passing tasks finished on Attempt 1 with `0` escalations; `auth-05` failed identically in all 3 arms).

## How It Works

System boundary showing AI coding CLIs connecting over loopback (`127.0.0.1:8787`) to Mia Workers, separating free redacted triage, paid byte-faithful execution, and local SQLite analytics.

```mermaid
flowchart LR
  User["Developer"] --> CLI["Coding CLI (Claude Code / Aider / OpenCode)"]
  subgraph Local["Local Machine — Loopback Only (127.0.0.1:8787)"]
    CLI --> MIA["Mia Workers Proxy (Hono + Node 20+)"]
    MIA --> Ledger["SQLite Ledger (WAL mode)"]
  end
  MIA -->|"Redacted shape (I5)"| Triage["Triage Providers (Groq / OpenRouter / NVIDIA NIM)"]
  MIA -->|"Original bytes (I2)"| Exec["Execution Providers (Anthropic / OpenAI / Gemini)"]
```

- **Two-stage routing:** Stage 1 (free keys) scores six complexity dimensions (`0–5`); it never picks a tier. Stage 2 (`src/policy/resolve.ts`) converts scores deterministically to a tier, model slot, and reasoning budget.
- **Session identity:** Hashes `session_key` and `turn_key` so continuations keep a sticky tier (Invariants I3/I4) without re-running triage.
- **Pure policy engine:** Zero I/O, network, `fs`, or clock calls (`Date.now()`); statically enforced by `tests/policy-purity.test.ts` (Invariant I7).
- **Watchdog escalation:** Detects malformed tool calls (×2), repeated same-file edits (×3), and consecutive test failures (×2); bumps tier monotonically, max 2 per turn (Invariant I8).
- **Context providers & ledger:** Builtin regex/BM25 indexer (plus optional Graphify plugin contract) with MIA-owned token recounting, `UNTRUSTED DATA` wrapping, and one SQLite event per request including failures (Invariant I9).

## Features

- **Transparent proxy:** Anthropic (`/v1/messages`, `/v1/messages/count_tokens`, `/v1/models`) and OpenAI (`/v1/chat/completions`, `/v1/models`) with byte-faithful tee passthrough (Invariant I2).
- **Two-stage routing:** Free triage providers (Groq, OpenRouter, NVIDIA NIM) with round-robin rotation, 429 cooldowns, circuit breaker, and fallback tier.
- **Session identity:** Sticky tier per turn, 30-minute TTL, 10,000-session LRU store.
- **Policy engine:** Pure, mutation- and golden-tested (26 golden cases), zero I/O, thinking-budget translation for Anthropic/OpenAI/Gemini.
- **Watchdog:** Monotonic mid-turn escalation (max 2 bumps/turn), turn-boundary de-escalation, and hard USD budgets (`I6` over `I1`).
- **Context providers:** Builtin regex/BM25-like indexer, Graphify plugin contract, hard cap enforcement, prompt-injection escaping.
- **Ledger:** SQLite WAL mode with `actual_cost`, `would_have_cost`, cache/thinking token rates, and cost-on-throw `finally` accounting.
- **Modes:** `shadow` (default), `advise`, and `enforce` (experimental).
- **Bench harness:** `mia bench` comparing baseline vs Mia Workers with strict grading, cost splits, and adaptive TPM pacing.
- **Calibration:** `mia calibrate` against a 94-item human-reviewed dataset with JSONL checkpointing and `--resume`.
- **Privacy:** Loopback-only binding (`127.0.0.1:8787`), no telemetry, and mandatory Stage 1 redaction (live-verified on 88 Groq calls, zero leakage).

## What Works & What Doesn't

| ✅ Verified | ⏳ Deferred / Open | 🚫 Out of Scope |
|---|---|---|
| `186` local tests passing (`28` files passed, `1` live file skipped by default) | Live Anthropic / Claude Code traffic | Cross-protocol translation (e.g. OpenAI client → Anthropic upstream) |
| `14/14` automated checks in `pnpm gate:p05` | Live Aider / OpenCode UI runs | Model hosting or inference runtime |
| Live Groq 6-turn OpenAI passthrough (4-leg byte fidelity, `triage_calls=1`, I9 `6/6`) | Live Graphify plugin execution | Browser dashboard / web UI in v1 |
| Exact token reconciliation (`951/951` in, `104/104` out) | Dollar-level provider dashboard check (`N/A` on Groq free tier) | RAG / vector-database product |
| Cost-on-throw fix (`finally` accounting) & strict truncation grading | Remaining 6 override-expected calibration items (`bg12,13,14,16,17,18`) | Paid support or SLA |
| Stage 1 redactor live-verified on `88/88` Groq calls with zero leakage | Multi-family frontier-vs-mini live benchmark | |

## Quick Start

Requirements: Node.js 20+ and `pnpm`.

### A. Install from npm (recommended for users)

```bash
npx mia-router init
mia doctor
mia start
```

### B. Run from source (for developers)

```bash
pnpm install
pnpm build
pnpm start
```

## How to Use It

Point your coding CLI at `http://127.0.0.1:8787` after running `mia start`.

**Windows (PowerShell):**
```powershell
$env:GROQ_API_KEY="your-groq-key"
pnpm mia doctor --config mia.config.groq.example.yaml
pnpm mia start --config mia.config.groq.example.yaml

# In a second terminal:
$env:ANTHROPIC_BASE_URL="http://127.0.0.1:8787"          # Claude Code
aider --openai-api-base http://127.0.0.1:8787/v1         # Aider
```

**macOS / Linux (bash):**
```bash
export GROQ_API_KEY="your-groq-key"
pnpm mia doctor --config mia.config.groq.example.yaml
pnpm mia start --config mia.config.groq.example.yaml

# In a second terminal:
export ANTHROPIC_BASE_URL="http://127.0.0.1:8787"          # Claude Code
aider --openai-api-base http://127.0.0.1:8787/v1         # Aider
```

For OpenCode, `mia init` writes a ready-to-use `opencode.json` pointing at `http://127.0.0.1:8787/v1`.

## Commands

| Command | Description |
|---|---|
| `mia doctor` | Validate `mia.config.yaml`, required env keys, `pricing.yaml` coverage, and slot capability guards. |
| `mia start` | Start the local routing proxy strictly on `127.0.0.1:8787`. |
| `mia init` | Generate `mia.config.yaml`, `.claude/settings.json`, `.aider.conf.yml`, and `opencode.json`. |
| `mia report` | Print a Markdown cost, latency, and tier summary from the SQLite ledger. |
| `mia bench` | Run the 30-task, 3-repo benchmark suite (`--mode baseline \| mia \| compare \| live \| fixture`, `--live`, `--context-all-tiers`, `--limit`). |
| `mia calibrate` | Run Stage 1 triage calibration against `calibration/labels.reviewed.json` (`--split`, `--delay-ms`, `--live`, `--resume`). |

## Modes

Comparison of Mia Workers's three operating modes. `shadow` is the default because the measured data supports observing before enforcing.

```mermaid
flowchart LR
  Req["Incoming Request"] --> Shadow["shadow (default): async triage, routing UNCHANGED, logs would_have_cost, zero risk"]
  Req --> Advise["advise: shadow + X-Mia-Suggested-Tier response header"]
  Req --> Enforce["enforce (experimental): full tier routing, watchdog escalation, hard budgets (I6)"]
```

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the complete set of diagrams (D1–D5, D7–D9).

### Two-Stage Routing Data Flow (D2)

```mermaid
sequenceDiagram
    participant CLI as Coding CLI
    participant MIA as Mia Workers Proxy
    participant Triage as Free Triage (Stage 1)
    participant Policy as Policy Engine (Pure)
    participant Exec as Paid Execution (Stage 2)

    CLI->>MIA: POST /v1/messages or /v1/chat/completions

    alt NEW_TURN
        MIA->>Exec: Forward original bytes (shadow) or routed model (enforce)
        MIA-->>Triage: Async redacted shape (scores only, off critical path)
        Triage-->>Policy: 6 scores + risk_flags + confidence + needs_repo_context
        Policy-->>MIA: Tier + coder/thinker slots + context_cap
    else CONTINUATION (sticky tier)
        MIA->>Exec: Reuse session sticky tier (no triage call)
    end

    opt Watchdog Escalation (I8, max 2/turn)
        MIA->>MIA: Trigger detected -> bump tier +1
        MIA->>Exec: Retry/continue on escalated tier
    end

    Exec-->>MIA: Raw SSE/JSON bytes
    MIA-->>CLI: Tee copy for ledger#59; forward ORIGINAL bytes (I2)
```

### Session Identity (D3)

```mermaid
flowchart TD
  Req["Incoming Request (Data Plane)"] --> Copy["Decode COPY to MiaRequest (never mutates raw bytes)"]
  Copy --> Hash["Compute session_key + turn_key (SHA-256)"]
  Hash --> Classify{"NEW_TURN or CONTINUATION?"}
  Classify -->|"NEW_TURN"| Async["Async Control Plane: Stage 1 Triage -> Policy"]
  Classify -->|"CONTINUATION"| Store["LRU + TTL Store (30 min TTL, 10k max)"]
  Async --> Store
  Store --> Sticky["Sticky Tier (I3 / I4)"]
```

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System architecture and runtime flow diagrams (D1–D5, D7–D9).
- [docs/SECURITY.md](docs/SECURITY.md) — Policy purity and Invariant I5 redactor boundary diagrams (D5, D6).
- [docs/ADR-001-docs-and-attribution.md](docs/ADR-001-docs-and-attribution.md) — Attribution, licensing, and versioning conventions.
- [AGENTS.md](AGENTS.md) — Locked stack, Invariants I1–I10, and operating rules.
- [SECURITY.md](SECURITY.md) — Vulnerability disclosure policy and threat model.
- [STATUS.md](STATUS.md) — Honest module-by-module verification status.
- [CHANGELOG.md](CHANGELOG.md) — Release history in Keep-a-Changelog format.
- [CLOSE_EVIDENCE.md](CLOSE_EVIDENCE.md) — Raw `v1.0.0-measured` negative comparison & calibration output.
- [FINAL_EVIDENCE.md](FINAL_EVIDENCE.md) — Raw follow-up context-all-tiers experiment output.
- [CONTRIBUTING.md](CONTRIBUTING.md) — Development setup, adapter guide, and PR workflow.
- [PORTFOLIO.md](PORTFOLIO.md) — First-person investigation draft.

## Presentation

✅ Presenting it as "I investigated whether AI routing can save money. I built rigorous measurement tools to test it honestly. I found a surprising answer, diagnosed exactly why with quantified evidence, and published the negative result."

## Contributing

Contributions are welcome—no CLA required (MIT inbound = outbound). See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [SECURITY.md](SECURITY.md), and [SUPPORT.md](SUPPORT.md).

## License

MIT — full text in [LICENSE](LICENSE). Copyright (c) 2026 Vansh Dhawan.

## Credits & Attribution

Created and maintained by **Vansh Dhawan** (Founder, [Vecesta.co](https://github.com/Vecesta-co/mia-workers)). Built with Hono, better-sqlite3, Zod, Vitest, js-yaml, yargs, and the open-source community.

---
*Mia Workers · v1.0.0-measured · 2026-12-28 · [Live Site](https://Vecesta-co.github.io/mia-workers/) · [Releases](https://github.com/Vecesta-co/mia-workers/releases/latest)*
