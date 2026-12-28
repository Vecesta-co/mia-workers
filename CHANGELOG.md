# Changelog

All notable changes to this project will be documented in this file.

## [1.0.0-final] — 2026-12-28

### Definitive Context Experiment & Honest Close
- Added `--context-all-tiers` flag to `mia bench` (attaching repo context inside the execution callback so Stage 1 triage remains redacted per Invariant I5).
- Completed Track A1/A2 valid equal-pass comparison (`5/6` strict both arms, `0` 413s, `0` truncations, `0` fallback patches) and Part 1 context-on-all-tiers experiment on Groq `openai/gpt-oss-120b`.
- Completed `n=88/94` checkpointed live calibration on Groq `openai/gpt-oss-20b` (`calibration/results.jsonl`, `50/50` model-judged items, `88/88` I5 clean); Part 2 timeout re-run skipped due to `0/100 RPD` on `20b`.
- Added [PORTFOLIO.md](PORTFOLIO.md) draft and rewrote [README.md](README.md) with measured truth and "What I learned" section.

## [1.0.0] — 2026-12-28

### Final Phase — Live Verification on Groq
- Verified live 6-turn OpenAI-compatible multi-turn task (`conformance/live-openai.test.ts`) through MIA -> Groq with 4-leg binary-safe byte fidelity, `triage_calls=1`, I9 `6/6`, exact token reconciliation (`951/951` in, `104/104` out), and real shadow savings (`actual_usd=$0.000404`, `would_have_usd=$0.000237`).
- Added Groq/OpenAI-compatible `--live` support and provenance banner to `bench/runner.ts` and `src/cli/bench.ts`.
- Ran live 15-task Groq benchmark (`openai/gpt-oss-120b`, 2 repos): baseline `15/15` (`$0.0160`) vs MIA `11/15` (`$0.0060`, `62.7%` lower cost / `-26.7pp` pass rate). Kept `mode: shadow` as default.
- Audited `pricing.yaml` against live Groq catalog (`GET /openai/v1/models`), removed unpriced/deprecated models, added `source` and `retrieved_at`.
- Built `mia calibrate` (`src/cli/calibrate.ts`) and human-reviewed 94-item dataset (`calibration/labels.reviewed.json`) with 3-subset reporting (`override-fired`, `model-judged`, `overall`). Documented Groq free-tier `100 RPD` cap blocking full 94-item live completion.
- Fixed `mia bench --help` (enabled clean subcommand help and added `--mode live` alias for `--mode compare --live`).
- Finalized `README.md`, `STATUS.md`, and `FINAL_EVIDENCE.md` with honest limitations and zero unverified claims.

## [0.2.0-rc.1] — 2026-12-18

### P10 — Benchmark, Repo Polish & Release Candidate
- Added `SOURCE: fixture` / `SOURCE: live` provenance banner to `mia report` benchmark comparison tables.
- Updated `.github/workflows/ci.yml` to `pnpm` across `ubuntu-latest` and `windows-latest` (Node 20 & 22) with `pnpm gate:p05`.
- Configured `package.json` (`mia-router`, `0.2.0-rc.1`, `files` allowlist, `bin` for `mia` & `mia-router`) for clean `npm pack` distribution.
- Rewrote `README.md`, `STATUS.md`, and `CHANGELOG.md` with verified claims only.

### P9 — Context Providers & Injection Defense
- Closed P8 Step 0 (`400/401/429/503` + mid-stream abort I9 on OpenAI).
- Verified `context_cap` enforcement (including liar-provider recount & wrapper overhead), builtin regex/BM25-like accuracy, 500-file `p95 < 200ms`, prompt-injection delimiter escaping, and `GraphifyContextProvider` fallback contract.

### P8 — OpenAI Wire Format & Community Adapter Template
- Wired `POST /v1/chat/completions` to the routing pipeline with tee, 4-leg recording, and I9 ledger events.
- Added `conformance/openai-matrix.test.ts` and reusable `assertAdapterConformance()` in `src/adapters/_template/conformance.ts`.
- Documented `I6`-over-`I1` hard budget precedence in `AGENTS.md` and `SECURITY.md`.

### P7 — Watchdog & Hard Budgets
- Added byte-preserving `swapTopLevelModelInJsonBytes()` (`src/ingress/model-swap.ts`) so `enforce` model swaps never reserialize `tool_use` args or key order.
- Wired mid-turn watchdog escalation (max 2 bumps/turn, I8), turn-boundary de-escalation, and SQLite-backed hard budgets (I6).
- Expanded 1,000-turn randomized burst chaos suite (`tests/chaos.test.ts`).

### P6 — Pipeline Wiring & Shadow Mode
- Wired `POST /v1/messages` to session keys, async `NEW_TURN` triage, sticky `CONTINUATION`, `shadow`/`advise`/`enforce` modes, and ledger `would_have_cost`.

### P5 — Pure Policy Engine
- Added 22-case golden table, 1,000x determinism test, `graphify` in `mapTier()`, and `tests/policy-purity.test.ts` static zero-I/O gate (I7).

### P4 — Stage 1 Free Triage
- Hardened `src/triage/redact.ts` for `key-`, AWS `AKIA`/`aws_secret_access_key`, `OPENSSH` PEMs, nested fences, and JSON-embedded code; added `tests/redactor-stress.test.ts`.

### P3 — Session Identity
- Verified 7 edge cases, system-only turn classification, 10,000-session LRU+TTL stress (`p95 < 5ms`), and Anthropic/OpenAI cross-format key consistency.

### P2 — Ledger Verification
- Added 6 hand-computed known-answer cost tests, configured-but-unpriced loud warning test, and 1:1 I9 recording-to-SQLite reconciliation.

### P1 — Anthropic Byte-Fidelity Proxy
- Added `MiaResponse` canonical type, binary-safe 4-leg `MIA_RECORD_DIR` recording, 12-case Anthropic conformance matrix, and expanded `tests/security.test.ts`.

### P0.5 — Repository Rehabilitation
- Removed AI Studio React/Vite/Express/GenAI template files and dependencies; removed `dotenv` in favor of native `process.loadEnvFile`.
- Enforced strict loopback binding (`127.0.0.1:8787`), removed `mapScoresToTier()` from `src/triage/`, added `sanitizeErrorForLog()`, and added `scripts/gate-p05.mjs`.
