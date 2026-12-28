# Phase L5 Evidence — Control-Arm Prep, Cost-on-Throw Fix & Split Grading

Date: 2026-12-28
Provider: Groq (`openai/gpt-oss-20b`, `openai/gpt-oss-120b`)
API keys redacted / excluded from repository.

## 1. Pre-Run RPD Quota Check (Step E)

```text
openai/gpt-oss-20b  status=200 rem_req=9 lim_req=100 reset=21h50m24s
openai/gpt-oss-120b status=429 rem_req=0 lim_req=100 reset=24h0m0s
```

**Status of Step D (baseline-only live run on `openai/gpt-oss-120b`):** **BLOCKED (0/100 RPD remaining, resets in 24h).** Per L5 rules, no comparison run was executed and `openai/gpt-oss-20b`'s remaining 9 RPD were preserved.

When quota resets, run:
```powershell
$env:GROQ_API_KEY="your-groq-key"
node dist/cli/index.js bench --mode baseline --live --limit 6 --config mia.config.groq.example.yaml --db ./data/bench-l5-baseline.db
```

## 2. Code Fixes Verified (Steps A, B, C, E)

- **A. Cost accounting in `finally` (`bench/runner.ts`):** Extracted `executeWithCostAccounting()` mirroring `withMeasurementLedger()` (Invariant I9). When `verify()` throws, cost is still computed from actual tokens and recorded as `outcome='failure'` with non-zero `cost_usd`.
  - Unit test: `tests/bench-cost-on-throw.test.ts` (PASS — `tok_in=96`, `tok_out=3494`, `outcome='failure'`, non-zero `cost_usd` matches `computeCostUsd()`).
- **B. Completion budget (`bench/runner.ts`):** Raised `DEFAULT_LIVE_MAX_TOKENS` from `8192` to `16384` (empirically proven by the L4 diagnostic where `auth-01` emitted `=== FILE: src/auth.ts ===` cleanly at `completion_tokens=3999`, `reasoning_tokens=3439`).
- **C. Split strict grading (`bench/runner.ts`, `src/cli/bench.ts`):** Reports `format_ok`, `verify_ok`, and `strict = format_ok && verify_ok` separately on every run and per attempt.
- **E. Observability (`bench/runner.ts`, `src/cli/bench.ts`):** Captures and prints `finish_reason` and `reasoning_tokens` on every live OpenAI-compatible call so truncation (`finish_reason == 'length'`) is never invisible.

## 3. Gate Summary

- `pnpm build` -> exit `0`
- `pnpm test` -> exit `0` (`28 passed | 1 skipped (29)`, `184 passed | 2 skipped (186)`) including `tests/bench-cost-on-throw.test.ts`
- `pnpm gate:p05` -> exit `0` (`14/14 checks passed`)
- `pnpm pack` -> exit `0` (`mia-router-1.0.0.tgz`)
- Stranger test (`init` + `doctor` + `bench --help`) -> exit `0`
- Baseline-only live validation (`D`): **BLOCKED** by Groq `openai/gpt-oss-120b` daily quota (`0/100 RPD remaining`)
