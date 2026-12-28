# MIA v1.0.0-final — Definitive Evidence

Date: 2026-12-28
Provider: Groq (`openai/gpt-oss-120b` for Part 1, `openai/gpt-oss-20b` for calibration)
API keys: read/passed in-session only; never written to any file, log, or commit.

## 0. Quota Probe

```text
openai/gpt-oss-20b  status=200 limit_req=100 rem_req=0  reset_req=24h0m0s limit_tok=8000 rem_tok=7920 reset_tok=600ms
openai/gpt-oss-120b status=200 limit_req=100 rem_req=79 reset_req=5h2m24s limit_tok=8000 rem_tok=7920 reset_tok=600ms
```

## 1. Part 1 — Definitive Context-on-All-Tiers Experiment (`task-1343`, exit 0)

Raw output (`--mode mia --live --context-all-tiers --limit 6`):
```text
SOURCE: live | provider: Groq | model: gpt-oss-120b | context: baseline=full, mia=tier | max_tokens: 16384 | triage: openai/gpt-oss-120b (note: triage on 120b INFLATES mia cost vs 20b — savings estimate is conservative) | 6 tasks | 1 repos | lever: reasoning_effort + context (single-model)
[MIA bench:mia] | driver=live | repos=1 | format_ok=6/6 (100.0%) | verify_ok=5/6 (83.3%) | strict_pass=5/6 (83.3%) | patched_pass=5/6 (83.3%) | cost_to_completion=$0.01379 | triage=$0.00161 | exec=$0.00548 | esc=$0.00670 | latency_excl_throttle=18201ms | wall_clock=190829ms | throttle_wait=171804ms | escalations=2 | fallback_patches=0
```

Side-by-side comparison (equal `strict_pass=5/6 (83.3%)`, `0` 413s, `0` truncations, `0` fallback patches, `max_tokens=16384`, `LIVE_BENCH_CONTEXT_CAP=1024`):

| arm | strict_pass | cost_to_completion | triage | exec | esc | escalations | latency_excl_throttle | wall_clock |
|---|---|---|---|---|---|---|---|---|
| `baseline` (`high` + full context) | 5/6 (83.3%) | `$0.03098` | `$0.00000` | `$0.03098` | `$0.00000` | 0 | `35.1s` | `216.5s` |
| `mia` prior (context `big`/`biggest` only) | 5/6 (83.3%) | `$0.03604` | `$0.00105` | `$0.00917` | `$0.02582` | 5 | `42.5s` | `345.9s` |
| **`mia` Part 1 (context ALL tiers)** | **5/6 (83.3%)** | **`$0.01379`** | `$0.00161` | `$0.00548` | `$0.00670` | **2** | **`18.2s`** | **`190.8s`** |

Per-task SQLite breakdown (`bench-part1-allctx.db`):
```text
auth-01 | smallest | passed=1 | 498/202  | $0.00065 | esc=0 | 1404ms
auth-02 | big      | passed=1 | 713/613  | $0.00125 | esc=0 | 1692ms
auth-03 | big      | passed=1 | 698/690  | $0.00126 | esc=0 | 59265ms
auth-04 | big      | passed=1 | 441/774  | $0.00140 | esc=0 | 2810ms
auth-05 | biggest  | passed=0 | 2046/5210| $0.00789 | esc=2 | 122332ms ([] vs ['read'])
auth-06 | big      | passed=1 | 480/822  | $0.00135 | esc=0 | 3251ms
```

**Interpretation:** Attaching context on all tiers at execution time (never sent to Stage 1 triage, preserving I5) dropped escalations from `5` → `2` (all 5 passing tasks succeeded on Attempt 1), dropped `cost_to_completion` from `$0.03604` → **`$0.01379`** (`-55.5%` vs baseline `$0.03098`), and dropped upstream latency from `42.5s` → **`18.2s`** (`-48.2%` vs baseline `35.1s`, `190.8s` vs `216.5s` wall clock).

## 2. Part 2 — Calibration Hardening

**calibration timeout fix identified, not re-run (quota)** — `openai/gpt-oss-20b` probed at `0/100 RPD` remaining (`reset=24h0m0s`). Prior checkpointed result (`calibration/results.jsonl`, `n=88/94`): model-judged exact `60.0%` (`n=50`), within-one `90.9%`, `0` `big`/`biggest`→`smallest`, `88/88` I5 clean, fallback `21.6%`, `p50=510ms` / `p95=9887ms`.
