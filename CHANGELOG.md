# Changelog

All notable changes to this project will be documented in this file.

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
