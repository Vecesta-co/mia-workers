# Phase L4 Evidence — Benchmark Repair, Strict Grading & Paced Run

Date: 2026-12-28
Provider: Groq (`openai/gpt-oss-120b`)
API keys redacted / excluded from repository.

## 1. Step A — One-Call Diagnostic (`H1` Confirmed)

Ran one call for `auth-01` at `reasoning_effort: high`, `max_tokens: 16384`:
- `STATUS: 200`
- `FINISH: stop`
- `USAGE: prompt_tokens=99, completion_tokens=3999 (reasoning_tokens=3439), total_tokens=4098`
- `HAS FILE BLOCK: true` — emitted a clean `=== FILE: src/auth.ts ===` block.
- Remaining quota after diagnostic: `x-ratelimit-remaining-requests: 16` (`resets in 20h9m36s`).

**Conclusion:** **H1 (token exhaustion)**, not H2. At `max_tokens: 1536` in L3, `reasoning_tokens` consumed the entire budget before the model emitted any `=== FILE: ... ===` block.

## 2. Changes Made (Steps B–E)

- **B. Completion budget (`bench/runner.ts`):** Raised `DEFAULT_LIVE_MAX_TOKENS` to `8192`, applied equally to both arms, and recorded in the provenance banner.
- **C. Strict grading (`bench/runner.ts`, `src/cli/bench.ts`):** Fallback patches never count as strict passes. Headline is `strict_pass_rate` (unpatched, format-valid, verification-passed); `patched_pass_rate` is diagnostic only.
- **D. Cost split (`bench/runner.ts`, `src/cli/bench.ts`):** Reports `triage_cost`, `exec_cost`, `esc_cost`, `execution_only_savings`, `triage_overhead_share`, and the `1:1` vs `~1:40` ratio note.
- **E. Adaptive TPM pacing (`bench/runner.ts`):** `AdaptiveTpmPacer` tracks trailing 60s tokens and sleeps to stay under `6,000 TPM`, reporting `latency_excl_throttle` separately from `wall_clock`.

## 3. L4 Live Paced Benchmark Output (`task-1017`, exit 0, quota-capped at 4 tasks)

Quota forced `4` tasks (`16 RPD` remaining on `openai/gpt-oss-120b`; `baseline=4`, `mia=4 triage + 4 exec + 2 escalations = 10`, total `14` calls).

```text
SOURCE: live | provider: Groq | model: gpt-oss-120b | max_tokens: 8192 | triage: openai/gpt-oss-120b | 4 tasks | 1 repos | lever: reasoning_effort + context (single-model)
[MIA bench:baseline] | driver=live | repos=1 | strict_pass=0/4 (0.0%) | patched_pass=2/4 (50.0%) | cost_to_completion=$0.00527 | triage=$0.00000 | exec=$0.00527 | esc=$0.00000 | latency_excl_throttle=12015ms | wall_clock=144965ms | throttle_wait=120346ms | escalations=0 | fallback_patches=2
[MIA bench:mia] | driver=live | repos=1 | strict_pass=1/4 (25.0%) | patched_pass=4/4 (100.0%) | cost_to_completion=$0.00487 | triage=$0.00105 | exec=$0.00293 | esc=$0.00089 | latency_excl_throttle=11649ms | wall_clock=126532ms | throttle_wait=114284ms | escalations=2 | fallback_patches=3

| mode | strict_pass | patched_pass (diag) | cost_to_completion | triage_cost | exec_cost | esc_cost | latency_excl_throttle | wall_clock | escalations | fallback_patches |
|---|---|---|---|---|---|---|---|---|---|---|
| baseline | 0/4 (0.0%) | 2/4 (50.0%) | $0.00527 | $0.00000 | $0.00527 | $0.00000 | 12.0s | 145.0s | 0 | 2 |
| mia | 1/4 (25.0%) | 4/4 (100.0%) | $0.00487 | $0.00105 | $0.00293 | $0.00089 | 11.6s | 126.5s | 2 | 3 |
[MIA bench:delta] cost_to_completion_delta=$0.00040 (7.6%) | execution_only_savings=$0.00146 (27.6%) | triage_overhead_share=21.6% (triage_model=openai/gpt-oss-120b)
[MIA bench:ratio-note] Bench triage:execution ratio is ~1:1; real agent usage is ~1:40 (evidenced by triage_calls=1 over 6 live turns). The bench therefore over-weights triage overhead.

### Per-Task Latency & Tokens (excl. throttle wait)
auth-01 | base=4942ms 98/2702 $0.00195 | mia=1287ms 105/220 $0.00041 esc=0 [smallest:medium(105/220,818ms,wait=0ms,PATCH_FB)]
auth-02 | base=5372ms 96/3494 $0.00000 | mia=2024ms 691/724 $0.00106 esc=0 [big:medium(691/724,1904ms,wait=0ms,STRICT_OK)]
auth-03 | base=66879ms 97/4338 $0.00000 | mia=60709ms 676/292 $0.00071 esc=0 [big:medium(676/292,1194ms,wait=56764ms,PATCH_FB)]
auth-04 | base=67717ms 104/4630 $0.00332 | mia=62391ms 375/3281 $0.00270 esc=2 [smallest:medium(111/2153,3617ms,wait=0ms,FAIL) -> small:low(132/392,700ms,wait=56520ms,FAIL) -> medium:medium(132/736,1338ms,wait=0ms,PATCH_FB)]
```

## 4. Honest Notes & Findings

1. **Strict pass rates differ (`1/4` vs `0/4`), so no savings headline is claimed.** `auth-02` (`big` tier, with repo context) was the only `STRICT_OK` unpatched pass in the entire run.
2. **Baseline cost understatement bug spotted:** On `auth-02` and `auth-03`, `task.verify()` threw before `costUsd = computeCostUsd(...)` executed in `baseline`, recording `$0.00000` for `3494` and `4338` output tokens. Baseline's actual cost was higher than `$0.00527`.
3. **Latency finding:** Excluding adaptive throttle wait, `mia` was slightly faster (`11.6s` vs `12.0s`); including Groq free-tier pacing, both runs spent ~2 minutes waiting on the `6,000 TPM` budget (`126.5s` vs `145.0s`).
4. **Effort-label observation:** When `execReq.meta?.tier` was unset on attempt 1 in `executePipeline`, `effortForTier` defaulted to `'medium'`, which showed `smallest:medium` on `auth-01`/`auth-04`.
5. **Triage ratio:** Bench `triage:execution` ratio is `~1:1` (`21.6%` triage overhead share on `openai/gpt-oss-120b`); real agent usage is `~1:40` (evidenced by `triage_calls=1` over 6 live turns).

## 5. Gate Summary

- `pnpm build` -> exit `0` (`dist/cli/index.js 293.1kb`)
- `pnpm test` -> exit `0` (`27 passed | 1 skipped (28)`, `183 passed | 2 skipped (185)`)
- `pnpm gate:p05` -> exit `0` (`14/14 checks passed`)
- `pnpm pack` -> exit `0` (`mia-router-1.0.0.tgz`)
- Stranger test (`init` + `doctor` + `bench --help`) -> exit `0`
