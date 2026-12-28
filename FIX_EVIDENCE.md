# Fix Phase Evidence — Context Parity, Calibration Checkpointing & `fmt=FAIL` Diagnosis

Date: 2026-12-28
Provider: Groq (`openai/gpt-oss-120b`)
API keys: read/passed in-session only; never written to any file, log, or commit.

## A. Context Parity (`bench/runner.ts`, `src/cli/bench.ts`)

- Both `baseline` and `mia` now materialize and index repo context via `BuiltinContextProvider` and `buildContextForTier()` (cap `min(config.tiers.biggest.context_cap, 2048)` on `baseline` and `big`/`biggest` on `mia`).
- Provenance banner now records `context: baseline=full, mia=tier` (and flags when triage runs on `120b` as a conservative cost estimate).

## B. Calibration Checkpointing & `--resume` (`src/cli/calibrate.ts`, `src/cli/index.ts`, `tests/calibrate.test.ts`)

- `task-1159.log` was inspected first: **empty**, nothing to salvage.
- Added per-item JSONL checkpointing in `finally` (`results.jsonl`, mirroring `withMeasurementLedger()`).
- Added `--resume` CLI flag to skip item IDs already present in JSONL.
- Added unit test `persists JSONL checkpoints per item in finally and --resume skips completed items` in `tests/calibrate.test.ts` (PASS — `4/4` tests).

## C. `fmt=FAIL` Diagnosis (`auth-04` and `auth-06` on `120b`)

- Ran both prompts directly on `openai/gpt-oss-120b` (`max_tokens: 16384`, `reasoning_effort: high`):
  - `auth-04`: `status=200 finish=stop` — emitted `=== FILE: src/auth.ts ===` with fenced TS code.
  - `auth-06`: `status=200 finish=stop` — emitted `=== FILE: src/auth.ts ===` with fenced TS code.
- Tightened `FORMAT_INSTRUCTION` in `bench/runner.ts` (applied identically to both arms) to demand **only** `=== FILE: relative/path.ts ===` + fenced code block, no prose.

## D. Baseline Validation Re-Run (`task-1228`, 6 tasks, `120b`, full context, `max_tokens: 16384`)

```text
SOURCE: live | provider: Groq | model: gpt-oss-120b | context: baseline=full, mia=tier | max_tokens: 16384 | triage: openai/gpt-oss-20b | 6 tasks | 1 repos | lever: reasoning_effort + context (single-model)
[MIA bench:baseline] | driver=live | repos=1 | format_ok=4/6 (66.7%) | verify_ok=3/6 (50.0%) | strict_pass=3/6 (50.0%) | patched_pass=3/6 (50.0%) | cost_to_completion=$0.01182 | triage=$0.00000 | exec=$0.01182 | esc=$0.00000 | latency_excl_throttle=12789ms | wall_clock=131132ms | throttle_wait=117484ms | escalations=0 | fallback_patches=0

### Per-Task Baseline Validation (excl. throttle wait)
auth-01 | base=117ms 0/0 $0.00000 []
auth-02 | base=4909ms 713/2923 $0.00410 [frontier:high(713/2923,reason=2515,finish=stop,4719ms,wait=0ms,fmt=OK,ver=OK,STRICT_OK)]
auth-03 | base=60191ms 0/0 $0.00000 []
auth-04 | base=3644ms 441/2313 $0.00334 [frontier:high(441/2313,reason=2180,finish=stop,3530ms,wait=0ms,fmt=OK,ver=OK,STRICT_OK)]
auth-05 | base=2701ms 736/1718 $0.00256 [frontier:high(736/1718,reason=1539,finish=stop,2590ms,wait=0ms,fmt=OK,ver=FAIL,FAIL)]
auth-06 | base=59480ms 480/1326 $0.00183 [frontier:high(480/1326,reason=1026,finish=stop,1950ms,wait=57418ms,fmt=OK,ver=OK,STRICT_OK)]
```

### Split & Root Cause Analysis
- **Format instruction fix worked 100%:** Every call that received an API response (`auth-02`, `auth-04`, `auth-05`, `auth-06`) returned `fmt=OK` (`4/4`, `100%`), `finish=stop`, and `fallback_patches=0`.
- **Context parity fixed `auth-02`:** Previously `ver=FAIL` without context; with full context, `STRICT_OK`.
- **Why `auth-01` and `auth-03` failed (`0/0`):** Groq returned `HTTP 413` (`rate_limit_exceeded`: `Limit 8000, Requested 8270 / 8470` on free-tier TPM admission control).
- **Why `auth-05` failed (`fmt=OK, ver=FAIL`):** Returned `[]` instead of `['read']` on `deepStrictEqual` assertion.
- **Effective API-answered baseline strict pass:** `3/4 (75.0%)` (raw `3/6 = 50.0% < 80%`).
- **Step E (Comparison):** **NOT RUN** per Step D gate (`strict >= 80%`).

## F. Gate Summary

- `pnpm build` -> exit `0` (`dist/cli/index.js 300.4kb`)
- `pnpm test` -> exit `0` (`28 passed | 1 skipped (29)`, `186 passed | 2 skipped (188)`)
- `pnpm gate:p05` -> exit `0` (`14/14 checks passed`)
- Key material check: zero `gsk_` strings in `git diff`.
