# Mia Workers Implementation & Verification Status

**Live verification headline (`v1.0.0-measured`):** `186` local tests passing, `14/14` gate checks, live Groq OpenAI 6-turn byte fidelity (`triage_calls=1`, I9 `6/6`, exact token reconciliation), `88/88` I5 redactor calls with zero leakage, and an honest equal-pass negative result (`+16.3%` cost, `+21.0%` latency with context on `big`/`biggest` only; see `CLOSE_EVIDENCE.md`). Follow-up Part 1 `--context-all-tiers` run recorded in `FINAL_EVIDENCE.md`.

P0.5 repo gate: PASS — see `GATE_EVIDENCE.md`
Release: `v1.0.0-measured` / `v1.0.0-final` — packaged with brand assets, Mermaid docs, OSS templates, and GitHub Pages site.

| Module | Path | Implemented | Verified | Gate Passed | Notes |
|---|---|---|---|---|---|
| Config & Doctor | `src/config/`, `src/cli/index.ts` | Yes | Yes | P0.5 / L1 / L2 | Schema + `mia doctor` verified on Groq config (`openai/gpt-oss-20b`/`120b`) and `mia bench --help` aligned with `README.md`. |
| Canonical Types | `src/canonical/types.ts` | Yes | Yes | P1 / P8 | `MiaRequest`, `MiaResponse`, `MiaUsage` verified across Anthropic (fixture) and OpenAI (live Groq). |
| Anthropic Ingress & Tee | `src/ingress/server.ts`, `src/adapters/anthropic/`, `src/upstream/anthropic.ts` | Yes | Fixture only | P1 (local) | 12-case matrix + 4-leg recording verified locally; live Anthropic traffic OPEN. |
| Ledger & Cost | `src/ledger/`, `pricing.yaml`, `src/cli/report.ts` | Yes | Yes (tokens) | P2 / L2 | Audited Groq pricing (`source`/`retrieved_at`), 6 known-answer tests, I9 1:1 reconciliation, live Groq token reconciliation exact (`951/951` in, `104/104` out). Dollar ±2% dashboard check N/A on free tier. |
| Session Identity | `src/session/` | Yes | Yes | P3 | 7 edge cases, system-only turns, 10k-session stress (`p95 < 5ms`), cross-format consistency. |
| Stage 1 Free Triage | `src/triage/` | Yes | Yes (A–E) | P4 / L1 | Redactor stress, I5 fail-safe guard, live Groq round-trip (`641.7ms`, I5 outbound clean). |
| Triage Calibration | `src/cli/calibrate.ts`, `calibration/` | Yes | Yes (n=88/94) | Closed (FAIL) | Checkpointed `88/94` (`50/50` model-judged): model-judged exact `60.0%` (`<80%`), overall within-one `90.9%`, `0` `big`/`biggest`→`smallest`, `88/88` I5 clean, fallback `21.6%`, `p50=510ms`/`p95=9887ms`. Remaining override-expected IDs: `bg12,13,14,16,17,18`. Default stays `shadow` (see `CLOSE_EVIDENCE.md`). |
| Pure Policy Engine | `src/policy/` | Yes | Yes | P5 | 22 golden cases, 1,000x determinism, `mapTier`, `translateThinking`, capability guards, I7 static zero-I/O gate. |
| Pipeline & Shadow Mode | `src/core/pipeline.ts`, `src/core/modes.ts`, `src/ingress/server.ts` | Yes | Yes | P6 / Final | Byte-fidelity preserved, `CONTINUATION p95=0.193ms`; live Groq shadow session measured (`actual_usd=$0.000404`, `would_have_usd=$0.000237`). |
| Watchdog & Budgets | `src/watchdog/`, `src/core/budgets.ts` | Yes | Yes | P7 | I8 monotonicity, de-escalation, SQLite hard budgets (I6), 1,000-turn chaos (`0` oscillation). OpenAI `tool_calls` degrade safely. |
| OpenAI & `_template` | `src/adapters/openai/`, `src/adapters/_template/`, `src/upstream/openai.ts` | Yes | Yes (scripted) | P8 / Final | Live 6-turn scripted OpenAI task via Mia Workers -> Groq passed (4-leg byte fidelity, `triage_calls=1`, I9 `6/6`). Aider/OpenCode UI runs remain untested. |
| Context Providers | `src/context/` | Yes | Partial | P9 (local) | Builtin is regex/BM25-like (not `tree-sitter`/`ripgrep`); cap recount, injection defense, 500-file `p95 < 200ms`, and Graphify fallback verified. Real Graphify module unconnected. |
| Benchmark & Release | `src/cli/bench.ts`, `src/cli/init.ts`, `bench/`, `.github/workflows/ci.yml` | Yes | Yes | Closed (`v1.0.0-final`) | Part 1 context-all-tiers (`n=6`, `1` repo, Groq `120b`, equal `strict_pass=5/6`): `$0.01379` / `18.2s` / `2` esc vs baseline `$0.03098` / `35.1s` (`-55.5%` cost, `-48.2%` upstream latency) vs prior `big`-only `$0.03604` / `42.5s` / `5` esc. See `FINAL_EVIDENCE.md`. |
