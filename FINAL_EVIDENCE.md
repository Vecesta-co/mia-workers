# MIA v1.0.0-final — Complete Measurement & Closure Evidence

Date: 2026-12-28
Provider: Groq (`openai/gpt-oss-20b`, `openai/gpt-oss-120b`)
API keys: read from env only, never written to any file, log, or commit.

## 0. Probed Key Rate-Limit Headers (Actual Limits)

```text
openai/gpt-oss-20b  status=200 limit_req=100 rem_req=9 reset_req=21h50m24s limit_tok=8000 rem_tok=7920 reset_tok=600ms
openai/gpt-oss-120b status=200 limit_req=100 rem_req=0 reset_req=24h0m0s   limit_tok=8000 rem_tok=7920 reset_tok=600ms
```

Because `openai/gpt-oss-120b` had `0/100 RPD` remaining and `openai/gpt-oss-20b` had `9/100 RPD` remaining:
- **Step 2 (baseline-only 6-task validation on `gpt-oss-120b`):** **OPEN / quota-blocked** (`0 RPD` remaining).
- **Step 3 (comparison bench):** **NOT RUN** (gated on Step 2 passing `>= 80%`).
- **Step 4 (94-item live calibration on `gpt-oss-20b`):** **OPEN / quota-blocked** (`9 RPD` remaining; initial `task-800` run scored 10 `smallest` items before 429: 8/10 exact, 1 `small`, 1 `big`, 0 malformed JSON, 0 `big/biggest -> smallest`, 94/94 I5 clean).

## 1. Fixture Pre-Flight (`pnpm mia bench --mode fixture --limit 3`, exit 0)

```text
SOURCE: fixture | max_tokens: 16384 | 3 tasks | 1 repos
[MIA bench:baseline] | driver=fixture | repos=1 | format_ok=3/3 (100.0%) | verify_ok=3/3 (100.0%) | strict_pass=3/3 (100.0%) | patched_pass=3/3 (100.0%) | cost_to_completion=$1.00335 | triage=$0.00000 | exec=$1.00335 | esc=$0.00000 | latency_excl_throttle=1066ms | wall_clock=1131ms | throttle_wait=0ms | escalations=0 | fallback_patches=0
[MIA bench:mia] | driver=fixture | repos=1 | format_ok=3/3 (100.0%) | verify_ok=3/3 (100.0%) | strict_pass=3/3 (100.0%) | patched_pass=3/3 (100.0%) | cost_to_completion=$0.00938 | triage=$0.00000 | exec=$0.00938 | esc=$0.00000 | latency_excl_throttle=714ms | wall_clock=751ms | throttle_wait=0ms | escalations=0 | fallback_patches=0

| mode | strict_pass | patched_pass (diag) | cost_to_completion | triage_cost | exec_cost | esc_cost | latency_excl_throttle | wall_clock | escalations | fallback_patches |
|---|---|---|---|---|---|---|---|---|---|---|
| baseline | 3/3 (100.0%) | 3/3 (100.0%) | $1.00335 | $0.00000 | $1.00335 | $0.00000 | 1.1s | 1.1s | 0 | 0 |
| mia | 3/3 (100.0%) | 3/3 (100.0%) | $0.00938 | $0.00000 | $0.00938 | $0.00000 | 0.7s | 0.8s | 0 | 0 |
[MIA bench:delta] cost_to_completion_delta=$0.99397 (99.1%) | execution_only_savings=$0.99397 (99.1%) | triage_overhead_share=0.0% (triage_model=meta-llama/llama-3.3-70b-instruct:free)
[MIA bench:ratio-note] Bench triage:execution ratio is ~1:1; real agent usage is ~1:40 (evidenced by triage_calls=1 over 6 live turns). The bench therefore over-weights triage overhead.

### Per-Task Latency & Tokens (excl. throttle wait)
auth-01 | base=818ms 14200/320 $0.30000 | mia=269ms 2100/140 $0.00230 esc=0 [smallest:medium(2100/140,reason=0,finish=fixture,269ms,wait=0ms,fmt=OK,ver=OK,STRICT_OK)]
auth-02 | base=129ms 15800/410 $0.34260 | mia=252ms 2400/180 $0.00273 esc=0 [smallest:medium(2400/180,reason=0,finish=fixture,252ms,wait=0ms,fmt=OK,ver=OK,STRICT_OK)]
auth-03 | base=119ms 16400/380 $0.36075 | mia=193ms 3100/190 $0.00435 esc=0 [small:medium(3100/190,reason=0,finish=fixture,193ms,wait=0ms,fmt=OK,ver=OK,STRICT_OK)]
```

## 2. Prior Live Measurements on Record

- **Live OpenAI 6-turn proof (`conformance/live-openai.test.ts` -> Groq):** `triage_calls=1 events=6 rec_files=6 tok_in=951/951 tok_out=104/104 actual_usd=$0.000404 would_have_usd=$0.000237 saved_usd=$0.000167`, 4-leg binary-safe byte fidelity PASS.
- **Live Stage 1 triage (`L1_EVIDENCE.md` -> Groq `openai/gpt-oss-20b`):** `641.7ms`, I5 outbound payload clean.
- **L4 diagnostic (`L4_EVIDENCE.md`):** Confirmed H1 (token exhaustion at `max_tokens: 1536`); at `16384`, `gpt-oss-120b` emitted valid `=== FILE: src/auth.ts ===` (`completion_tokens=3999`, `reasoning_tokens=3439`).
- **L4 paced 4-task run (`L4_EVIDENCE.md`):** `baseline` strict `0/4` vs `mia` strict `1/4` (`auth-02` with context); no savings headline claimed.

## 3. Final Gate

- `pnpm build` -> exit `0` (`dist/cli/index.js 296.6kb`)
- `pnpm test` -> exit `0` (`28 passed | 1 skipped (29)`, `185 passed | 2 skipped (187)`)
- `pnpm gate:p05` -> exit `0` (`14/14 checks passed`)
- `pnpm pack` -> exit `0` (`mia-router-1.0.0.tgz`, 7-file allowlist)
- Stranger test (`init` + `doctor` + `bench --help`) -> exit `0`
- Key material check: zero `gsk_` strings in repo files or `git diff`.
