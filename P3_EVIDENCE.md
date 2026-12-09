# P3 Gate Evidence — Session Identity Verification

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`

## Verdict

P3: PASS

## Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| E.1 `pnpm build / test / gate:p05` | PASS | `16/16` test files, `124/124` tests passed; `14/14` P0.5 checks passed |
| E.2 All 7 edge cases + turn detection robustness | PASS | `tests/session.test.ts` (13/13 passed) |
| E.3 10,000-session LRU+TTL stress test (`p95 < 5ms`) | PASS | `tests/session-stress.test.ts` (1/1 passed) |
| E.4 Cross-format Anthropic vs OpenAI consistency | PASS | `conformance/session-cross-format.test.ts` (1/1 passed) |
| E.5 Zero regressions on prior 115 tests | PASS | All 124 tests green |

## Raw Command Outputs

### 1. `pnpm build` (exit code `0`)

```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  237.6kb

Done in 35ms
```

### 2. `pnpm test` (exit code `0`)

```text
$ vitest run

 RUN  v5.1.2 C:/Users/pc/OneDrive/Desktop/Mia/mia-(model-intelligence-arbitrage)

 ✓ tests/chaos.test.ts (6 tests) 86ms
 ✓ tests/cost.test.ts (7 tests) 272ms
 ✓ conformance/openai.test.ts (7 tests) 388ms
 ✓ tests/triage.test.ts (7 tests) 114ms
 ✓ conformance/replay.test.ts (6 tests) 576ms
 ✓ conformance/i9-reconciliation.test.ts (1 test) 579ms
 ✓ tests/policy.test.ts (27 tests) 28ms
 ✓ tests/session.test.ts (13 tests) 18ms
 ✓ conformance/session-cross-format.test.ts (1 test) 10ms
 ✓ tests/security.test.ts (6 tests) 46ms
 ✓ conformance/anthropic-matrix.test.ts (14 tests) 1053ms
 ✓ tests/e2e.test.ts (7 tests) 668ms
 ✓ tests/session-stress.test.ts (1 test) 1045ms
 ✓ tests/context.test.ts (6 tests) 3425ms
 ✓ tests/config.test.ts (12 tests) 3216ms
 ✓ tests/bench.test.ts (3 tests) 4560ms

 Test Files  16 passed (16)
      Tests  124 passed (124)
   Start at  08:02:10
   Duration  6.95s (tests 61%, import 23%, transform 16%, worker 1%)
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
[PASS] #12 Zero percentage-savings claims in docs — 8 root markdown files clean
[PASS] #13 tests/security.test.ts present with A4 assertions — tests/security.test.ts verified
[PASS] #14 pnpm-workspace.yaml allowBuilds includes better-sqlite3 and esbuild — allowBuilds covers better-sqlite3 and esbuild

Summary: 14/14 checks passed.
```
