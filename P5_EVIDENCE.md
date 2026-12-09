# P5 Gate Evidence — Pure Policy Engine Verification

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`

## Verdict

P5: PASS

## Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| G.1 `pnpm build / test / gate:p05` | PASS | `19/19` test files, `157/157` active tests passed (`1` skipped live P4.E); `14/14` P0.5 checks passed |
| G.2 Golden table (22 cases, all overrides + boundaries) | PASS | `tests/policy-golden.test.ts` (22/22 golden cases passed) |
| G.3 Zero-I/O static gate + negative proof | PASS | `tests/policy-purity.test.ts` failed on injected `Date.now()` at `src\policy\resolve.ts:30`, then passed after removal |
| G.4 Determinism (1,000 identical calls) | PASS | `tests/policy-golden.test.ts` (`resolve()` 1000x identical) |
| G.5 `mapTier` + `translateThinking` + capability guards | PASS | `tests/policy-golden.test.ts` + `tests/policy.test.ts` (DR-2: monotonic ladder confirmed) |
| G.6 Zero regressions on prior 130 tests | PASS | All 130 prior tests + 27 new tests green |

## Negative Proof of Zero-I/O Static Gate (G.3)

Injecting `const _injectedViolation = Date.now();` into `src/policy/resolve.ts` caused `npx vitest run tests/policy-purity.test.ts` to exit `1`:

```text
 FAIL  tests/policy-purity.test.ts > P5.B Invariant I7 Zero-I/O Static Gate (src/policy/) > fails with file path and offending line if any file under src/policy/ uses I/O, network, clock, randomness, or process.env
AssertionError: src\policy\resolve.ts:30 uses forbidden "Date.now": const _injectedViolation = Date.now();: expected [ Array(1) ] to deeply equal []
```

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

 ✓ tests/policy.test.ts (27 tests) 28ms
 ✓ tests/cost.test.ts (7 tests) 160ms
 ✓ conformance/i9-reconciliation.test.ts (1 test) 502ms
 ✓ conformance/openai.test.ts (7 tests) 494ms
 ✓ conformance/replay.test.ts (6 tests) 695ms
 ✓ tests/chaos.test.ts (6 tests) 109ms
 ✓ conformance/anthropic-matrix.test.ts (14 tests) 1028ms
 ✓ tests/session.test.ts (13 tests) 33ms
 ✓ tests/session-stress.test.ts (1 test) 1818ms
 ✓ tests/e2e.test.ts (7 tests) 794ms
 ✓ tests/triage.test.ts (10 tests | 1 skipped) 177ms
 ✓ tests/policy-purity.test.ts (1 test) 17ms
 ✓ tests/redactor-stress.test.ts (4 tests) 13ms
 ✓ tests/policy-golden.test.ts (26 tests) 54ms
 ✓ conformance/session-cross-format.test.ts (1 test) 9ms
 ✓ tests/security.test.ts (6 tests) 38ms
 ✓ tests/config.test.ts (12 tests) 3195ms
 ✓ tests/context.test.ts (6 tests) 4120ms
 ✓ tests/bench.test.ts (3 tests) 4431ms

 Test Files  19 passed (19)
      Tests  157 passed | 1 skipped (158)
   Start at  08:38:44
   Duration  7.27s (tests 57%, import 36%, transform 6%, worker 1%)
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
[PASS] #12 Zero percentage-savings claims in docs — 10 root markdown files clean
[PASS] #13 tests/security.test.ts present with A4 assertions — tests/security.test.ts verified
[PASS] #14 pnpm-workspace.yaml allowBuilds includes better-sqlite3 and esbuild — allowBuilds covers better-sqlite3 and esbuild

Summary: 14/14 checks passed.
```
