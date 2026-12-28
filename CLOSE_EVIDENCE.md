# MIA v1.0 — Close Evidence (Valid Negative Result)

Date: 2026-12-28
Provider: Groq (`openai/gpt-oss-120b` for Track A, `openai/gpt-oss-20b` for Track B)
API keys: read/passed in-session only; never written to any file, log, or commit.

## 1. Track 0 — Pre-Flight (Zero API Calls)

- **`auth-01` & `auth-03` 413 diagnosis:** Task prompts are ~15–20 tokens with zero duplication. Added `enforceHardInputBudget()` (`HARD_INPUT_TOKEN_BUDGET = 7000`, trims prompt first, context last) and set `LIVE_BENCH_CONTEXT_CAP = 1024` equally for both arms.
- **`auth-05` diagnosis (`[]` vs `['read']`):** Not a grader regex bug — `auth-05` emitted a valid `=== FILE: src/rbac.ts ===` block (`fmt=OK`) and its `listPermissions('guest')` genuinely returned `[]`. Verifier remains strict.
- **TPM pacer:** Updated both `bench/runner.ts` and `src/cli/calibrate.ts` to count `input + max(output, reasoning_tokens)` in a trailing 60s window (`6,000 TPM`).
- **Track B1 ordering:** `calibrate.ts` runs model-judged items first and persists every item immediately to `calibration/results.jsonl` inside `finally`.
- **Fixture pre-flight (`bench --mode fixture --limit 3`):** exit `0`, verified `context: baseline=full, mia=tier`, `max_tokens: 16384`, strict grading, cost split, `finish_reason`, `reasoning_tokens`.

## 2. Track A1 — Baseline Validation (`task-1270`, exit 0)

```text
SOURCE: live | provider: Groq | model: gpt-oss-120b | context: baseline=full, mia=tier | max_tokens: 16384 | triage: openai/gpt-oss-20b | 6 tasks | 1 repos | lever: reasoning_effort + context (single-model)
[MIA bench:baseline] | driver=live | repos=1 | format_ok=6/6 (100.0%) | verify_ok=5/6 (83.3%) | strict_pass=5/6 (83.3%) | patched_pass=5/6 (83.3%) | cost_to_completion=$0.03098 | triage=$0.00000 | exec=$0.03098 | esc=$0.00000 | latency_excl_throttle=35115ms | wall_clock=216487ms | throttle_wait=180512ms | escalations=0 | fallback_patches=0

### Per-Task Baseline Validation (excl. throttle wait)
auth-01 | base=1053ms 498/282 $0.00052 [frontier:high(498/282,reason=221,finish=stop,921ms,wait=0ms,fmt=OK,ver=OK,STRICT_OK)]
auth-02 | base=6583ms 676/4215 $0.00589 [frontier:high(676/4215,reason=3772,finish=stop,6478ms,wait=0ms,fmt=OK,ver=OK,STRICT_OK)]
auth-03 | base=71667ms 661/6931 $0.00964 [frontier:high(661/6931,reason=6338,finish=stop,11361ms,wait=60159ms,fmt=OK,ver=OK,STRICT_OK)]
auth-04 | base=64893ms 441/3083 $0.00443 [frontier:high(441/3083,reason=2955,finish=stop,4624ms,wait=60171ms,fmt=OK,ver=OK,STRICT_OK)]
auth-05 | base=63883ms 619/2116 $0.00308 [frontier:high(619/2116,reason=1934,finish=stop,3529ms,wait=60182ms,fmt=OK,ver=FAIL,FAIL)]
auth-06 | base=8327ms 480/5685 $0.00741 [frontier:high(480/5685,reason=4527,finish=stop,8202ms,wait=0ms,fmt=OK,ver=OK,STRICT_OK)]
```
**Gate A1: PASS** (`strict_pass = 5/6 = 83.3%`, `0` 413s, `0` truncations, `0` fallback patches).

## 3. Track A2 — Valid Equal-Pass Comparison (`task-1277`, exit 0)

```text
SOURCE: live | provider: Groq | model: gpt-oss-120b | context: baseline=full, mia=tier | max_tokens: 16384 | triage: openai/gpt-oss-120b (note: triage on 120b INFLATES mia cost vs 20b — savings estimate is conservative) | 6 tasks | 1 repos | lever: reasoning_effort + context (single-model)
[MIA bench:mia] | driver=live | repos=1 | format_ok=6/6 (100.0%) | verify_ok=5/6 (83.3%) | strict_pass=5/6 (83.3%) | patched_pass=5/6 (83.3%) | cost_to_completion=$0.03604 | triage=$0.00105 | exec=$0.00917 | esc=$0.02582 | latency_excl_throttle=42484ms | wall_clock=345944ms | throttle_wait=259065ms | escalations=5 | fallback_patches=0
```

| mode | strict_pass | format_ok | verify_ok | cost_to_completion | triage | exec | esc | latency_excl_throttle | wall_clock | escalations | fallback_patches |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `baseline` (`high` + full context) | 5/6 (83.3%) | 6/6 (100.0%) | 5/6 (83.3%) | `$0.03098` | `$0.00000` | `$0.03098` | `$0.00000` | `35.1s` | `216.5s` | 0 | 0 |
| `mia` (effort + esc + tier context) | 5/6 (83.3%) | 6/6 (100.0%) | 5/6 (83.3%) | `$0.03604` | `$0.00105` | `$0.00917` | `$0.02582` | `42.5s` | `345.9s` | 5 | 0 |

Per-task MIA SQLite breakdown:
- `auth-01` (`smallest`, `esc=0`): `$0.00168` vs baseline `$0.00052`
- `auth-02` (`big` + context, `esc=0`): `$0.00171` vs baseline `$0.00589`
- `auth-03` (`big` + context, `esc=0`): `$0.00138` vs baseline `$0.00964`
- `auth-04` (`big`, `esc=2`): `$0.00796` vs baseline `$0.00443`
- `auth-05` (`biggest`, `esc=2`, FAIL `[]` vs `['read']`): `$0.01552` vs baseline `$0.00308`
- `auth-06` (`big`, `esc=1`): `$0.00777` vs baseline `$0.00741`

**Verdict (Valid Negative):** At equal `strict_pass` (`5/6`), MIA cost **`+$0.00506 (+16.3%)` more** and was **`+7.4s (+21.0%)` slower** (`+129.5s` wall clock). Initial `exec` was cheaper (`$0.00917` vs `$0.03098`) and triage was small (`$0.00105`, `2.9%` share, even on `120b`), but **5 escalations (`$0.02582`, `71.6%` of MIA cost)** outweighed the initial savings. Note: bench `triage:execution` ratio is `~1:1` vs `~1:40` in real agent loops.

## 4. Track B — Live Calibration (`calibration/results.jsonl`, `n=88/94`)

Completed `88/94` items (including all `50` model-judged items). Remaining override-expected IDs: `bg12, bg13, bg14, bg16, bg17, bg18`.

```json
{
  "completed": 88,
  "total": 94,
  "override_total": 38,
  "override_pct": "39.5",
  "model_judged_total": 50,
  "model_judged_pct": "60.0",
  "overall_pct": "51.1",
  "within_one_pct": "90.9",
  "under_pct": "35.2",
  "big_as_smallest": 0,
  "fallback_pct": "21.6",
  "malformed_pct": "4.5",
  "p50_ms": 510,
  "p95_ms": 9887,
  "i5_clean": 88,
  "i5_leaks": 0,
  "confusion": {
    "smallest": { "smallest": 18, "small": 2, "medium": 1, "big": 1, "biggest": 0 },
    "small": { "smallest": 12, "small": 2, "medium": 3, "big": 1, "biggest": 0 },
    "medium": { "smallest": 1, "small": 3, "medium": 7, "big": 7, "biggest": 0 },
    "big": { "smallest": 0, "small": 0, "medium": 7, "big": 11, "biggest": 0 },
    "biggest": { "smallest": 0, "small": 0, "medium": 4, "big": 4, "biggest": 4 }
  }
}
```
- **Model-judged exact agreement (`n=50`): `60.0%`** (**FAIL** `< 80%`)
- **Zero expected `big`/`biggest` → `smallest`: `0`** (PASS)
- **I5 outbound clean: `88/88 (0 leaks)`** (PASS)
- **Fallback rate: `21.6%`** (**FAIL** `<= 5%`; `malformed_json=4.5%`)
- **Latency p50 / p95: `510ms` / `9887ms`** (p95 inflated by TPM wait/retry; **FAIL** `< 1500ms`)
- **Overall within-one agreement: `90.9%`**
