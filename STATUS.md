# MIA Implementation & Verification Status

P0.5 repo gate: PASS — see GATE_EVIDENCE.md

This file tracks the honest engineering state of each module in MIA.
"Implemented" means code exists in `src/`. "Verified" means audited and tested against real edge cases. "Gate passed" means the phase gate in the Phase Plan has been executed and signed off.

| Module | Path | Implemented | Verified | Gate Passed | Notes |
|---|---|---|---|---|---|
| Config & Doctor | `src/config/`, `src/cli/index.ts` | Yes | Partial | — | Schema + `mia doctor` env/pricing/capability checks run; not yet tested against live providers. | 
| Canonical Types | `src/canonical/types.ts` | Yes | Partial | — | `MiaRequest`, `MiaResponse`, and `MiaUsage` implemented (P1); full cross-adapter round-trip pending P8. |
| Anthropic Ingress & Tee | `src/ingress/server.ts`, `src/adapters/anthropic/`, `src/upstream/anthropic.ts` | Yes | No | — | Loopback bind (`127.0.0.1:8787`) enforced; live Claude Code replay pending P1. |
| Ledger & Cost | `src/ledger/`, `pricing.yaml`, `src/cli/report.ts` | Yes | Partial | — | 6 hand-computed cost tests + I9 1:1 reconciliation pass; live ±2% dashboard check OPEN (see `P2_EVIDENCE.md`). |
| Session Identity | `src/session/` | Yes | Yes | P3 | Edge cases (7/7), turn detection, 10k-session stress (`p95 < 5ms`), and cross-format consistency verified (see `P3_EVIDENCE.md`). |
| Stage 1 Free Triage | `src/triage/` | Yes | Yes (A–E) | P4 / L1 | Redactor stress, I5 fail-safe guard, keypool & scorer verified; live round-trip (P4.E) PASS on Groq `openai/gpt-oss-20b` (`641.7ms`, I5 live payload verified; see `L1_EVIDENCE.md`). |
| Pure Policy Engine | `src/policy/` | Yes | Yes | P5 | 22 golden cases, 1000x determinism, `mapTier` (monotonic ladder), `translateThinking`, capability guards, and I7 zero-I/O static gate verified (see `P5_EVIDENCE.md`). |
| Pipeline & Shadow Mode | `src/core/pipeline.ts`, `src/core/modes.ts`, `src/ingress/server.ts` | Yes | Yes | P6 | Wired into ingress (`shadow`/`advise`/`enforce`), byte-fidelity preserved, `CONTINUATION p95=0.193ms`, `NEW_TURN p95=0.774ms`; live savings DEFERRED (see `P6_EVIDENCE.md`). |
| Watchdog & Budgets | `src/watchdog/`, `src/core/budgets.ts` | Yes | Yes | P7 | I8 monotonicity, de-escalation, SQLite-seeded hard budgets (I6), ingress wiring, and 1000-turn chaos (`91ms`, 0 oscillation) verified; live enforce+escalation depends on deferred free triage key (see `P7_EVIDENCE.md`). |
| OpenAI & `_template` | `src/adapters/openai/`, `src/adapters/_template/`, `src/upstream/openai.ts` | Yes | Yes | P8 | `/v1/chat/completions` wired to pipeline + tee + I9; `_template` conformance harness added; live Aider/OpenCode DEFERRED (see `P8_EVIDENCE.md`). |
| Context Providers | `src/context/` | Yes | Yes | P9 | Builtin (regex/BM25-like heuristic), hard cap recount, injection defense (`UNTRUSTED DATA`), 500-file `p95 < 200ms`, and Graphify plugin fallback verified; live Graphify DEFERRED (see `P9_EVIDENCE.md`). |
| Benchmark & Release | `src/cli/bench.ts`, `src/cli/init.ts`, `bench/`, `.github/workflows/ci.yml` | Yes | Yes | P10 | Fixture bench (`SOURCE: fixture`), `mia init`/`doctor`, `pnpm` CI, `npm pack` (`mia-router@0.2.0-rc.1`), and `README.md` verified; live `mia bench --mode live` DEFERRED (see `P10_EVIDENCE.md`). |
