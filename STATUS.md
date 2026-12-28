# MIA Implementation & Verification Status

P0.5 repo gate: PASS — see `GATE_EVIDENCE.md`
Release: `v1.0.0-final` (closed; live-verified on Groq within free-tier quota) — see `FINAL_EVIDENCE.md`

| Module | Path | Implemented | Verified | Gate Passed | Notes |
|---|---|---|---|---|---|
| Config & Doctor | `src/config/`, `src/cli/index.ts` | Yes | Yes | P0.5 / L1 / L2 | Schema + `mia doctor` verified on Groq config (`openai/gpt-oss-20b`/`120b`) and `mia bench --help` aligned with `README.md`. |
| Canonical Types | `src/canonical/types.ts` | Yes | Yes | P1 / P8 | `MiaRequest`, `MiaResponse`, `MiaUsage` verified across Anthropic (fixture) and OpenAI (live Groq). |
| Anthropic Ingress & Tee | `src/ingress/server.ts`, `src/adapters/anthropic/`, `src/upstream/anthropic.ts` | Yes | Fixture only | P1 (local) | 12-case matrix + 4-leg recording verified locally; live Anthropic traffic OPEN. |
| Ledger & Cost | `src/ledger/`, `pricing.yaml`, `src/cli/report.ts` | Yes | Yes (tokens) | P2 / L2 | Audited Groq pricing (`source`/`retrieved_at`), 6 known-answer tests, I9 1:1 reconciliation, live Groq token reconciliation exact (`951/951` in, `104/104` out). Dollar ±2% dashboard check N/A on free tier. |
| Session Identity | `src/session/` | Yes | Yes | P3 | 7 edge cases, system-only turns, 10k-session stress (`p95 < 5ms`), cross-format consistency. |
| Stage 1 Free Triage | `src/triage/` | Yes | Yes (A–E) | P4 / L1 | Redactor stress, I5 fail-safe guard, live Groq round-trip (`641.7ms`, I5 outbound clean). |
| Triage Calibration | `src/cli/calibrate.ts`, `calibration/` | Yes | Partial | L2 OPEN | Harness + reviewed 94-item dataset ready; hit Groq free-tier `100 RPD` cap (10 scored in initial run: 8/10 exact on `smallest`, 0 malformed JSON, 0 `big/biggest -> smallest`, 94/94 I5 clean). Full 94-item run deferred until daily quota resets; `mode: shadow` stays default. |
| Pure Policy Engine | `src/policy/` | Yes | Yes | P5 | 22 golden cases, 1,000x determinism, `mapTier`, `translateThinking`, capability guards, I7 static zero-I/O gate. |
| Pipeline & Shadow Mode | `src/core/pipeline.ts`, `src/core/modes.ts`, `src/ingress/server.ts` | Yes | Yes | P6 / Final | Byte-fidelity preserved, `CONTINUATION p95=0.193ms`; live Groq shadow session measured (`actual_usd=$0.000404`, `would_have_usd=$0.000237`). |
| Watchdog & Budgets | `src/watchdog/`, `src/core/budgets.ts` | Yes | Yes | P7 | I8 monotonicity, de-escalation, SQLite hard budgets (I6), 1,000-turn chaos (`0` oscillation). OpenAI `tool_calls` degrade safely. |
| OpenAI & `_template` | `src/adapters/openai/`, `src/adapters/_template/`, `src/upstream/openai.ts` | Yes | Yes (scripted) | P8 / Final | Live 6-turn scripted OpenAI task via MIA -> Groq passed (4-leg byte fidelity, `triage_calls=1`, I9 `6/6`). Aider/OpenCode UI runs remain untested. |
| Context Providers | `src/context/` | Yes | Partial | P9 (local) | Builtin is regex/BM25-like (not `tree-sitter`/`ripgrep`); cap recount, injection defense, 500-file `p95 < 200ms`, and Graphify fallback verified. Real Graphify module unconnected. |
| Benchmark & Release | `src/cli/bench.ts`, `src/cli/init.ts`, `bench/`, `.github/workflows/ci.yml` | Yes | Yes | P10 / Fix | Context parity (`baseline=full, mia=tier`), tightened `FORMAT_INSTRUCTION` (`4/4` `fmt=OK`), and calibration JSONL checkpointing + `--resume` (`tests/calibrate.test.ts` 4/4) verified. Baseline re-run hit `3/6` strict (`auth-01`/`auth-03` Groq `413` TPM >8k admission; `3/4` API-answered); Step E halted per gate (see `FIX_EVIDENCE.md`). |
