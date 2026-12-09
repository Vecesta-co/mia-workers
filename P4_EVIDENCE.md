# P4 Gate Evidence — Stage 1 Free Triage Verification

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`

## Verdict

- **Automated P4 Gates (A, B, C, D):** PASS
- **Live Round-Trip (E):** **DEFERRED** — `MIA_LIVE_TRIAGE=1` and `OPENROUTER_API_KEY` are not set in this environment; test skipped gracefully without failing the phase.

## Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| F.1 `pnpm build / test / gate:p05` | PASS | `17/17` test files, `130/130` active tests passed (`1` skipped live test); `14/14` P0.5 checks passed |
| F.2 Redactor stress test (zero leakage) | PASS | `tests/redactor-stress.test.ts` (4/4 passed) |
| F.3 I5 fail-safe test (planted key -> fallback) | PASS | `tests/triage.test.ts` (`P4.B` passed, zero network call) |
| F.4 Keypool + scorer mock tests | PASS | `tests/triage.test.ts` (9/9 non-live passed: round-robin, 429 cooldown, 5xx circuit break, UTC daily cap, malformed retry, missing/out-of-range dimensions, `"tier"` rejection, 1500ms timeout) |
| F.5 Live round-trip (`MIA_LIVE_TRIAGE=1`) | **DEFERRED** | No live free triage key set in environment |
| F.6 Zero regressions on prior 124 tests | PASS | All 124 prior tests + 6 new tests green |

## Raw Command Outputs

### 1. `pnpm build` (exit code `0`)

```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  238.1kb

Done in 21ms
```

### 2. `pnpm test` (exit code `0`)

```text
$ vitest run

 RUN  v5.1.2 C:/Users/pc/OneDrive/Desktop/Mia/mia-(model-intelligence-arbitrage)

 ✓ tests/cost.test.ts (7 tests) 216ms
 ✓ conformance/i9-reconciliation.test.ts (1 test) 480ms
 ✓ tests/triage.test.ts (10 tests | 1 skipped) 140ms
 ✓ conformance/openai.test.ts (7 tests) 567ms
 ✓ conformance/replay.test.ts (6 tests) 931ms
 ✓ tests/chaos.test.ts (6 tests) 124ms
 ✓ tests/e2e.test.ts (7 tests) 877ms
 ✓ conformance/anthropic-matrix.test.ts (14 tests) 1321ms
 ✓ tests/session-stress.test.ts (1 test) 1760ms
 ✓ tests/policy.test.ts (27 tests) 17ms
 ✓ tests/session.test.ts (13 tests) 18ms
 ✓ tests/redactor-stress.test.ts (4 tests) 14ms
 ✓ conformance/session-cross-format.test.ts (1 test) 5ms
 ✓ tests/security.test.ts (6 tests) 34ms
 ✓ tests/config.test.ts (12 tests) 2399ms
 ✓ tests/context.test.ts (6 tests) 3019ms
 ✓ tests/bench.test.ts (3 tests) 3216ms

 Test Files  17 passed (17)
      Tests  130 passed | 1 skipped (131)
   Start at  08:18:23
   Duration  5.32s (tests 63%, import 26%, transform 10%, worker 1%)
```

### 3. `pnpm gate:p05` (exit code `0`)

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
[PASS] #11 No unsanitized error/header/body logging in src/ — 39 src files clean
[PASS] #12 Zero percentage-savings claims in docs — 9 root markdown files clean
[PASS] #13 tests/security.test.ts present with A4 assertions — tests/security.test.ts verified
[PASS] #14 pnpm-workspace.yaml allowBuilds includes better-sqlite3 and esbuild — allowBuilds covers better-sqlite3 and esbuild

Summary: 14/14 checks passed.
```
