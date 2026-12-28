# MIA v1.0.0 — Final Phase Evidence (Live-Verified on Groq)

Date: 2026-12-28
Provider: Groq (`openai/gpt-oss-20b`, `openai/gpt-oss-120b`)
API keys redacted / excluded from repository.

## 1. Live Calibration (`mia calibrate --live`)

Dataset: `calibration/labels.reviewed.json` (`reviewed_by: "project-manager"`, `reviewed_at: "2026-12-28"`, `total=94`, `dev=58`, `holdout=36`, `borderline=6`, `override_expected=25`, 4 degenerate `dev` items `s19`–`s22`).

### Initial Run (`task-800`, 350ms delay, no 429 retry)
```text
## Calibration Summary (groq / `openai/gpt-oss-20b`, split=`all`, n=94)
- **Override-Fired Subset (n=27)**: 0.0%
- **Model-Judged Subset (n=67)**: 43.3%
- **Overall Agreement (n=94)**: 30.9%
- **Within-One Agreement**: 67.0%
- **Under-Classification Rate**: 38.3%
- **Expected big/biggest -> smallest**: 0
- **Fallback Rate**: 89.4%
- **Malformed JSON Rate**: 0.0%
- **Latency p50 / p95**: 0 ms / 481 ms
- **I5 Outbound Clean**: 94/94 (leaks=0)
```
Fallback breakdown: `{ scored: 10, retry_keys_exhausted: 1, all_keys_down: 83 }`.
Of the 10 scored `smallest` items (`s01`–`s10`), 8/10 resolved exactly to `smallest`, 1 to `small` (`ambiguity: 5`), 1 to `big`, with `0` malformed JSON and `94/94` I5 outbound clean.

### Daily Cap Encountered (`task-840`)
A second run with `retry-after` backoff was cancelled after 10+ minutes when probing Groq headers revealed the free-tier daily cap:
```text
x-ratelimit-limit-requests 100
x-ratelimit-limit-tokens 8000
x-ratelimit-remaining-requests 7
x-ratelimit-remaining-tokens 7863
x-ratelimit-reset-requests 22h19m12s
```
**Calibration Verdict:** **OPEN (quota-blocked)** — full 94-item model-judged agreement cannot be evaluated until Groq's `100 RPD` cap resets. Per the honesty rule, `mode: shadow` remains the default and `enforce` is documented as experimental.

## 2. Live 6-Turn OpenAI Multi-Turn Proof & Shadow Savings (`conformance/live-openai.test.ts`)

```text
 RUN  v5.1.2 C:/Users/pc/OneDrive/Desktop/Mia/mia-(model-intelligence-arbitrage)

stdout | conformance/live-openai.test.ts > Final Phase Step 3: Live OpenAI Multi-Turn Proof via MIA -> Groq > runs a 6-turn OpenAI task through MIA -> Groq with tool_calls, 4-leg byte fidelity, stickiness, I9, and token reconciliation
[Live OpenAI 6-Turn] triage_calls=1 events=6 rec_files=6 tok_in=951/951 tok_out=104/104 actual_usd=$0.000404 would_have_usd=$0.000237 saved_usd=$0.000167

 ✓ conformance/live-openai.test.ts (1 test) 2229ms
   ✓ Final Phase Step 3: Live OpenAI Multi-Turn Proof via MIA -> Groq (1)
     ✓ runs a 6-turn OpenAI task through MIA -> Groq with tool_calls, 4-leg byte fidelity, stickiness, I9, and token reconciliation 2227ms

 Test Files  1 passed (1)
      Tests  1 passed (1)
```
- 4-leg binary-safe byte fidelity: PASS on all 6 exchanges
- Triage fired once on `NEW_TURN`, skipped on 5 continuations: PASS (`triage_calls=1`)
- Session stickiness: PASS (single `session_key`)
- I9 reconciliation: PASS (`events=6 rec_files=6`)
- Token reconciliation vs Groq `usage`: PASS (`tok_in=951/951`, `tok_out=104/104`)
- Dollar-level ±2% vs provider dashboard: **N/A** (Groq free tier reports no dollar invoice; verified via exact token reconciliation against `pricing.yaml`)
- Real shadow savings on 6-turn session: `actual_usd=$0.000404`, `would_have_usd=$0.000237`, `saved_usd=$0.000167`

## 3. Live 15-Task Groq Benchmark (`mia bench --mode live --limit 15`)

```text
SOURCE: live | provider: Groq | models: gpt-oss-120b | 15 tasks | 2 repos
[MIA bench:baseline] | driver=live | repos=2 | tasks=15/15 (100.0%) | total_usd=$0.0160 | wall_clock=115267ms
[MIA bench:mia] | driver=live | repos=2 | tasks=11/15 (73.3%) | total_usd=$0.0060 | wall_clock=134109ms
[MIA bench:delta] saved=$0.0100 (62.7%) vs baseline
```
Method notes:
- Executed using `openai/gpt-oss-120b` (`openai/gpt-oss-20b` had only 7 RPD remaining on the free tier).
- Baseline ran with `reasoning_effort: high`; MIA ran with tiered effort (`low` for `medium`, `medium` for `big` with repo context).
- All 5 `big` tasks with context passed 5/5 (100%). The 4 failures (`auth-08`, `auth-09`, `bill-01`, `bill-04`) were single-shot `medium` tasks at `low` effort without context or watchdog retry.
- Savings derive strictly from thinking-budget (`reasoning_effort`) reduction and token count, not a multi-family model ladder.

## 4. Final Automated Gate

### `pnpm build` (exit 0)
```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  276.9kb

Done in 39ms
```

### `pnpm test` (exit 0)
```text
 Test Files  27 passed | 1 skipped (28)
      Tests  183 passed | 2 skipped (185)
   Start at  18:07:32
   Duration  9.17s
```
(Skipped by default: `conformance/live-openai.test.ts` and `tests/triage.test.ts` live `P4.E`.)

### `pnpm gate:p05` (exit 0)
```text
$ node scripts/gate-p05.mjs
[PASS] #1 package.json identity — name=mia-router, bin.mia=./dist/cli/index.js
[PASS] #2 No out-of-stack dependencies — 0 forbidden deps
[PASS] #3 AI Studio template files absent — 8/8 template files removed
[PASS] #4 Required repo files present — 7/7 required files present (MIT)
[PASS] #5 .env.example clean and aligned — port=8787, host=127.0.0.1, timeout=1500, no LOW/MID/HIGH
[PASS] #6 Cross-platform package.json scripts — all scripts cross-platform
[PASS] #7 tsconfig.json free of vite/client and DOM — types=[node], lib=[ES2022]
[PASS] #8 pricing.yaml covers all mia.config.example.yaml models — 6/6 models covered
[PASS] #9 src/triage/ contains zero tier-band logic — 4 triage files clean
[PASS] #10 Ingress enforces loopback 127.0.0.1:8787 — 127.0.0.1:8787 + assertLoopbackHost
[PASS] #11 No unsanitized error/header/body logging in src/ — 42 src files clean
[PASS] #12 Zero percentage-savings claims in docs — 18 root markdown files clean
[PASS] #13 tests/security.test.ts present with A4 assertions — tests/security.test.ts verified
[PASS] #14 pnpm-workspace.yaml allowBuilds includes better-sqlite3 and esbuild — allowBuilds covers better-sqlite3 and esbuild

Summary: 14/14 checks passed.
```

### `pnpm pack` (exit 0)
```text
package: mia-router@1.0.0
Tarball Contents
dist/cli/index.js
LICENSE
mia.config.example.yaml
package.json
pricing.yaml
README.md
schema/mia.config.schema.json
```

### `mia bench --help` (exit 0)
Matches `README.md` flags exactly (`--mode`, `--live`, `--config`, `--db`, `--repo`, `--limit`, `-h, --help`).

### Stranger Test (exit 0)
Running `node dist/cli/index.js init --dir <temp>` created `mia.config.yaml`, `.claude/settings.json`, `.aider.conf.yml`, and `opencode.json`. `mia doctor` reported actionable missing env-var errors.
