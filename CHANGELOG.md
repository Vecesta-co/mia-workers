# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and release tags follow SemVer with measurement provenance.

## [1.0.0-measured] — 2026-12-28

### Added
- Two-stage local routing proxy (`127.0.0.1:8787`) supporting Anthropic (`/v1/messages`, `/v1/messages/count_tokens`, `/v1/models`) and OpenAI (`/v1/chat/completions`, `/v1/models`) with byte-faithful passthrough (Invariant I2).
- Stage 1 free triage (`src/triage/`) with keypool rotation, 429 cooldowns, circuit breaking, mandatory redaction, and `assertNoSecretsOrRawCode` guard (Invariant I5).
- Pure zero-I/O policy engine (`src/policy/`) with 6-dimension weighted scoring, ordered overrides, thinking-budget translation, and static purity gate (Invariant I7).
- Session identity (`src/session/`) with SHA-256 `session_key`/`turn_key`, 10k LRU + 30-min TTL store, and `NEW_TURN` vs `CONTINUATION` stickiness (Invariants I3/I4).
- Watchdog escalation (`src/watchdog/`) with monotonic +1 bumps (max 2/turn, Invariant I8), turn-boundary de-escalation, and SQLite-backed hard budgets (Invariant I6 over I1).
- Context providers (`src/context/`) with builtin regex/BM25-like indexer, Graphify plugin fallback contract, MIA-owned token recounting, hard cap enforcement, and `UNTRUSTED DATA` delimiter wrapping.
- SQLite ledger (`src/ledger/`, WAL mode), `mia report`, `mia bench` (baseline vs mia, strict grading, cost splits, adaptive TPM pacing), `mia calibrate` (94-task dataset, JSONL checkpointing, `--resume`), `mia init`, and `mia doctor`.
- Open-source packaging: `AGENTS.md`, `AUTHORS.md`, `NOTICE`, `CODE_OF_CONDUCT.md`, `SUPPORT.md`, `CITATION.cff`, `docs/` with Mermaid diagrams D1–D10, brand SVGs (`assets/brand/`), GitHub templates, and static `site/` landing page.

### Changed
- Raised live benchmark `max_tokens` to `16384`, enforced context parity (`baseline=full`), tightened `FORMAT_INSTRUCTION` identically across arms, and enforced `HARD_INPUT_TOKEN_BUDGET = 7000`.
- Added `--context-all-tiers` flag to `mia bench` for the follow-up context experiment (`FINAL_EVIDENCE.md`).
- Updated `.github/workflows/ci.yml` to `pnpm` across `ubuntu-latest` and `windows-latest` (Node 20 & 22) with `pnpm gate:p05`.

### Fixed
- Cost accounting moved into `finally` (`executeWithCostAccounting()`) so verification throws still record non-zero cost (Invariant I9).
- Truncated responses (`finish_reason='length'`) now grade strictly as `format_ok=false` and never as patched passes.
- `mia calibrate` now checkpoints per item to `calibration/results.jsonl` inside `finally` and supports `--resume`.
- Removed AI Studio template files, unused web dependencies, and `dotenv` (replaced with native `process.loadEnvFile`).

### Security
- Enforced strict loopback binding (`127.0.0.1:8787`, refusing `0.0.0.0`).
- Live-verified Invariant I5 Stage 1 redactor on 88 Groq calls with zero secret or raw-code leakage (`88/88` clean).
- Documented `I6`-over-`I1` hard budget precedence and sanitized fail-open error logging (`sanitizeErrorForLog`).

### Verified
- `186` local tests passing (`28` test files passed, `1` live file skipped by default).
- `14/14` checks passing in `pnpm gate:p05`.
- Live Groq 6-turn OpenAI passthrough (4-leg byte fidelity, `triage_calls=1`, I9 `6/6`, exact token reconciliation `951/951` in / `104/104` out).
- Honest `v1.0.0-measured` equal-pass comparison on Groq `openai/gpt-oss-120b` (`n=6`, `1` repo): `+16.3%` cost and `+21.0%` latency with context on `big`/`biggest` only (`5` escalations = `$0.02582`); follow-up Part 1 run with context on all tiers (`v1.0.0-final`) cut escalations to `2` and `cost_to_completion` to `$0.01379` vs baseline `$0.03098`.

### Known limitations
- See [STATUS.md](STATUS.md), [CLOSE_EVIDENCE.md](CLOSE_EVIDENCE.md), and [FINAL_EVIDENCE.md](FINAL_EVIDENCE.md) for the complete list (Anthropic path fixture-only, live Graphify unconnected, builtin context is regex/BM25 not tree-sitter, watchdog coverage varies by client, cross-protocol out of scope, single-model Groq sample `n=6`, calibration `60.0%` model-judged exact on `n=50`).

---
*Part of Mia Workers — by Vansh Dhawan (Vecesta.co)*
