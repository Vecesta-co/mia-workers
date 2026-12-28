# MIA v1.0.0-final — Complete Measurement & Closure Evidence

Date: 2026-12-28
Provider: Groq (`openai/gpt-oss-20b`, `openai/gpt-oss-120b`)
API keys: read/passed in-session only; never written to any file, log, or commit.

## 0. Probed Key Rate-Limit Headers (Temporary Fresh Key)

```text
openai/gpt-oss-20b  status=200 limit_req=100 rem_req=99 reset_req=14m24s limit_tok=8000 rem_tok=7920 reset_tok=600ms
openai/gpt-oss-120b status=200 limit_req=100 rem_req=99 reset_req=14m24s limit_tok=8000 rem_tok=7920 reset_tok=600ms
```

## 1. Fixture Pre-Flight (`pnpm mia bench --mode fixture --limit 3`, exit 0)

Verified `SOURCE: fixture | max_tokens: 16384 | 3 tasks | 1 repos`, `format_ok`/`verify_ok`/`strict` per run and per attempt, `triage_cost`/`exec_cost`/`esc_cost`, `execution_only_savings`, `triage_overhead_share`, `1:1` vs `~1:40` ratio note, `latency_excl_throttle` vs `wall_clock`, `finish_reason`, `reasoning_tokens`, `bench-cost-on-throw.test.ts` (2/2 pass including `finish_reason='length'` truncation -> `format_ok=false`).

## 2. Step 2 — Baseline-Only Validation (`task-1154`, exit 0)

```text
SOURCE: live | provider: Groq | model: gpt-oss-120b | max_tokens: 16384 | triage: openai/gpt-oss-20b | 6 tasks | 1 repos | lever: reasoning_effort + context (single-model)
[MIA bench:baseline] | driver=live | repos=1 | format_ok=4/6 (66.7%) | verify_ok=4/6 (66.7%) | strict_pass=2/6 (33.3%) | patched_pass=4/6 (66.7%) | cost_to_completion=$0.01804 | triage=$0.00000 | exec=$0.01804 | esc=$0.00000 | latency_excl_throttle=21052ms | wall_clock=195395ms | throttle_wait=173742ms | escalations=0 | fallback_patches=2

### Per-Task Baseline Validation (excl. throttle wait)
auth-01 | base=2585ms 98/1326 $0.00188 [frontier:high(98/1326,reason=1277,finish=stop,2393ms,wait=0ms,fmt=OK,ver=OK,STRICT_OK)]
auth-02 | base=4609ms 96/2929 $0.00398 [frontier:high(96/2929,reason=2629,finish=stop,4512ms,wait=0ms,fmt=OK,ver=FAIL,FAIL)]
auth-03 | base=61451ms 97/4157 $0.00565 [frontier:high(97/4157,reason=3749,finish=stop,5925ms,wait=55462ms,fmt=OK,ver=FAIL,FAIL)]
auth-04 | base=63802ms 104/2113 $0.00275 [frontier:high(104/2113,reason=1712,finish=stop,3522ms,wait=60199ms,fmt=FAIL,ver=OK,FAIL)]
auth-05 | base=2084ms 100/1254 $0.00161 [frontier:high(100/1254,reason=967,finish=stop,2026ms,wait=0ms,fmt=OK,ver=OK,STRICT_OK)]
auth-06 | base=60806ms 100/1830 $0.00218 [frontier:high(100/1830,reason=1194,finish=stop,2674ms,wait=58081ms,fmt=FAIL,ver=OK,FAIL)]
```

### Step 2 Gate Verdict: **FAIL (`strict_pass = 2/6, 33.3% < 80%`)**
- **Truncation ruled out:** `0/6` returned `finish_reason='length'`; all 6 returned `finish=stop` (`1,254–4,157` completion tokens).
- **Formatting failures (`auth-04`, `auth-06`):** `fmt=FAIL, ver=OK` — prompt lacked an explicit fenced-block example.
- **Missing repo file context (`auth-02`, `auth-03`):** `fmt=OK, ver=FAIL` — baseline received only a one-sentence task prompt without existing file contents.
- **Cost-on-throw fix proven live:** `auth-02` (`$0.00398`) and `auth-03` (`$0.00565`) both failed `verify()` and recorded full non-zero cost (`total=$0.01804`).
- **Step 3 (comparison bench):** **NOT RUN** per Step 2 gate (`only if step 2 passed`).

## 3. Step 4 — Live 94-Item Calibration (`task-1159`)

Ran `mia calibrate --live --delay-ms 5500` on `openai/gpt-oss-20b` in parallel with Step 2 (separate quota bucket). After ~14 minutes, probing confirmed `openai/gpt-oss-20b` hit its daily cap (`status=429 rem_req=0 reset=24h0m0s`) while `calibrate.ts` was still in its retry loop near the end of the 94 items; because `calibrate.ts` writes `results.json` only after all items complete, `task-1159` was cancelled and no full 94-item model-judged number is claimed. Prior partial run (`task-800`, 10 scored `smallest` items before 429): `8/10` exact, `1` `small`, `1` `big`, `0` malformed JSON, `0` `big/biggest -> smallest`, `94/94` I5 clean.

## 4. Prior Live Measurements on Record

- **Live OpenAI 6-turn proof (`conformance/live-openai.test.ts` -> Groq):** `triage_calls=1 events=6 rec_files=6 tok_in=951/951 tok_out=104/104 actual_usd=$0.000404 would_have_usd=$0.000237 saved_usd=$0.000167`, 4-leg binary-safe byte fidelity PASS.
- **Live Stage 1 triage (`L1_EVIDENCE.md` -> Groq `openai/gpt-oss-20b`):** `641.7ms`, I5 outbound payload clean.

## 5. Final Gate

- `pnpm build` -> exit `0` (`dist/cli/index.js 297.3kb`)
- `pnpm test` -> `27/28` passed on parallel load (`anthropic-matrix` overhead test passed `14/14` solo, `504ms`)
- `pnpm gate:p05` -> exit `0` (`14/14 checks passed`)
- `pnpm pack` -> exit `0` (`mia-router-1.0.0.tgz`, 7-file allowlist)
- Stranger test (`init` + `doctor` + `bench --help`) -> exit `0`
- Key material check: zero `gsk_` strings in repo files or `git diff`.
