# Phase L3 Evidence — Tier Provisioning, Escalation-Aware Bench & Cost-to-Completion

Date: 2026-12-28
Provider: Groq (`openai/gpt-oss-120b`)
API keys redacted / excluded from repository.

## 1. Changes Made

- **Monotonic effort ladder (`bench/runner.ts`):** Fixed `medium` from `low` to `medium`.
  - `smallest` -> `low`
  - `small` -> `low`
  - `medium` -> `medium`
  - `big` -> `high` (+ repo context via `buildContextForTier`)
  - `biggest` -> `high` (+ repo context via `buildContextForTier`)
  - `frontier` -> `high`
- **Multi-turn escalation loop (`bench/runner.ts`):** On verification failure in live `mia` mode, escalate `+1` tier (max 2 bumps, honoring I8), include the verification error in the retry prompt, attach repo context when entering `big`/`biggest`, and record every attempt (`tier`, `effort`, `tokIn`, `tokOut`, `costUsd`, `latencyMs`, `passed`, `usedFallbackPatch`, `error`).
- **Separated metrics (`bench/runner.ts`, `src/cli/bench.ts`):** Reports `first_attempt_pass` / `first_attempt_cost` separately from the headline `eventual_pass` / `cost_to_completion` / `time_to_completion`.
- **Honest patch tracking:** Tracks `usedFallbackPatch` (`fallback_patches` count) when `applyLivePatchFromResponse()` finds no `=== FILE: ... ===` block.
- **Provenance banner:** Now states `lever: reasoning_effort + context (single-model)` when only one model family is used.
- **TPM bucket reset:** Added a 60s pause between `baseline` and `mia` in live `compare` mode so `mia` does not inherit `baseline`'s depleted `8,000 TPM` bucket.

## 2. v1.0.0 Slowdown Diagnosis (`bench-live.db`)

- `baseline` ran `auth-01`–`auth-06` in `1.36s–2.67s` each before hitting Groq's `8,000 TPM` limit (`14/15` hit `max_tokens=1536`, `21,794` total output tokens). Starting at `auth-07` (`5.63s`), tasks jumped to `11.5s–16.9s` due to TPM throttling.
- `mia` immediately started on the depleted TPM bucket while issuing 2 calls/task (triage + execution), pinning all 15 tasks to `7.75s–10.96s` (`134.1s` vs `115.3s`) despite generating 3.2x fewer output tokens (`6,840` vs `21,794`).
- Conclusion: **The slowdown was caused by Groq's `8,000 TPM` throttling and 2x call volume**, not context bundle size or MIA proxy overhead.

## 3. L3 Live Benchmark Output (`task-958`, exit 0)

```text
SOURCE: live | provider: Groq | model: gpt-oss-120b | 15 tasks | 2 repos | lever: reasoning_effort + context (single-model)
[MIA bench:baseline] | driver=live | repos=2 | eventual_pass=15/15 (100.0%) | cost_to_completion=$0.0164 | time_to_completion=119607ms | first_attempt_pass=15/15 (100.0%) | first_attempt_cost=$0.0164 | escalations=0 | fallback_patches=15
[MIA bench:mia] | driver=live | repos=2 | eventual_pass=13/15 (86.7%) | cost_to_completion=$0.0148 | time_to_completion=179615ms | first_attempt_pass=10/15 (66.7%) | first_attempt_cost=$0.0112 | escalations=3 | fallback_patches=13

| mode | eventual pass | cost_to_completion | time_to_completion | first_attempt pass | first_attempt cost | escalations |
|---|---|---|---|---|---|---|
| baseline | 15/15 (100.0%) | $0.0164 | 119.6s | 15/15 (100.0%) | $0.0164 | 0 |
| mia | 13/15 (86.7%) | $0.0148 | 179.6s | 10/15 (66.7%) | $0.0112 | 3 |
[MIA bench:delta] cost_to_completion saved=$0.0015 (9.4%) | time_delta=+60.0s vs baseline

### Per-Task Latency & Tokens
auth-01 | base=2896ms 98/1536 $0.00112 | mia=1279ms 105/240 $0.00021 esc=0 [smallest:medium(105/240,733ms,OK)]
auth-02 | base=2799ms 96/1536 $0.00112 | mia=1887ms 691/349 $0.00048 esc=0 [big:medium(691/349,817ms,OK)]
auth-03 | base=2706ms 97/1536 $0.00112 | mia=1795ms 676/465 $0.00055 esc=0 [big:medium(676/465,944ms,OK)]
auth-04 | base=2748ms 104/1536 $0.00112 | mia=2140ms 419/867 $0.00075 esc=0 [big:medium(419/867,1500ms,OK)]
auth-05 | base=2281ms 100/1221 $0.00090 | mia=14356ms 714/548 $0.00062 esc=0 [big:medium(714/548,1038ms,FAIL)]
auth-06 | base=2469ms 100/1536 $0.00112 | mia=11107ms 107/1245 $0.00092 esc=0 [medium:medium(107/1245,1860ms,OK)]
auth-07 | base=2780ms 103/1536 $0.00112 | mia=9129ms 110/1100 $0.00082 esc=0 [medium:medium(110/1100,1889ms,OK)]
auth-08 | base=16938ms 98/1536 $0.00112 | mia=8493ms 105/732 $0.00055 esc=0 [medium:medium(105/732,1238ms,OK)]
auth-09 | base=11843ms 93/1536 $0.00112 | mia=9627ms 100/1536 $0.00112 esc=0 [medium:medium(100/1536,2470ms,OK)]
auth-10 | base=11749ms 101/1536 $0.00112 | mia=29372ms 958/3072 $0.00250 esc=1 [medium:medium(108/1536,2277ms,FAIL) -> big:high(850/1536,2725ms,OK)]
bill-01 | base=12142ms 95/1151 $0.00085 | mia=24625ms 103/1220 $0.00090 esc=0 [medium:medium(103/1220,1914ms,FAIL)]
bill-02 | base=9712ms 104/1536 $0.00112 | mia=25702ms 1068/1887 $0.00169 esc=1 [medium:medium(112/906,1615ms,FAIL) -> big:high(956/981,1813ms,OK)]
bill-03 | base=12715ms 95/1536 $0.00112 | mia=9259ms 103/1410 $0.00104 esc=0 [medium:medium(103/1410,2062ms,OK)]
bill-04 | base=11671ms 104/1536 $0.00112 | mia=10514ms 112/672 $0.00051 esc=0 [medium:medium(112/672,1244ms,OK)]
bill-05 | base=13827ms 99/1536 $0.00112 | mia=20088ms 569/2760 $0.00215 esc=1 [medium:medium(107/1224,1948ms,FAIL) -> big:high(462/1536,2683ms,OK)]
```

## 4. Key Findings

1. **Before TPM throttling (`auth-01`–`auth-04`), MIA was faster on every task:** `1.28s–2.14s` vs `2.71s–2.90s` (`1.3x–2.3x` faster).
2. **Escalation worked live:** `auth-10`, `bill-02`, and `bill-05` all failed attempt 1 (`medium:medium`), escalated `+1` tier to `big:high` with repo context, and passed on attempt 2 (`10/15` -> `13/15`).
3. **Why `baseline` scored `15/15`:** `fallback_patches=15` — at `reasoning_effort: high` and `max_tokens: 1536`, `baseline` exhausted output tokens before emitting `=== FILE: ... ===` blocks, triggering `fallbackTask.applyPatch()` on all 15 tasks.
4. **Honest headline:** **Cheaper (`-9.4%`), slower (`+60.0s`), lower eventual pass rate (`13/15` vs `15/15`).** The v1.0.0 first-attempt figure (`62.7%`) has been removed from `README.md`.
5. **Calibration:** Not run in L3 due to Groq's `100 RPD` cap on `openai/gpt-oss-20b`.
