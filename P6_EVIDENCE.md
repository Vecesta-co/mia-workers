# P6 Gate Evidence — Pipeline Wiring & Shadow Mode

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`

## Verdict

- **Automated P6 Gates (A–G, Synthetic H):** PASS
- **Live Savings Report (H sub-gate):** **DEFERRED** — `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY` are not set in this environment.

## Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| I.1 `pnpm build / test / gate:p05` | PASS | `20/20` test files, `162/162` active tests passed (`1` skipped live P4.E); `14/14` P0.5 checks passed |
| I.2 Byte-fidelity regression (`mode=shadow` wired) | PASS | `tests/p6-wiring.test.ts` + `conformance/anthropic-matrix.test.ts` + `conformance/replay.test.ts`: request & response bytes identical (`Buffer.equals`), zero reserialization |
| I.3 Overhead (`CONTINUATION p95 < 10ms`) | PASS | `CONTINUATION p95 = 0.193ms`; `NEW_TURN (async triage) p95 = 0.774ms` |
| I.4 `shadow` + `advise` + `enforce` tests | PASS | `tests/p6-wiring.test.ts` + `tests/e2e.test.ts` |
| I.5 I9 reconciliation with tier fields | PASS | `tests/p6-wiring.test.ts` (`2` `.exchange.json` === `2` SQLite `events` with `tier` and `would_have_cost`) |
| I.6 Synthetic savings report / Live savings | PASS / **DEFERRED** | Synthetic `mia report` verified in `tests/p6-wiring.test.ts`; live savings **DEFERRED** (no paid + free keys in env) |
| I.7 Zero regressions on prior 157 tests | PASS | All 157 prior tests + 5 new P6 tests green |

## Raw Command Outputs

### 1. `pnpm build` (exit code `0`)

```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  248.9kb

Done in 22ms
```

### 2. `pnpm test` (exit code `0`)

```text
$ vitest run

 RUN  v5.1.2 C:/Users/pc/OneDrive/Desktop/Mia/mia-(model-intelligence-arbitrage)

 ✓ tests/triage.test.ts (10 tests | 1 skipped) 126ms
 ✓ conformance/openai.test.ts (7 tests) 392ms
 ✓ conformance/i9-reconciliation.test.ts (1 test) 467ms
 ✓ tests/e2e.test.ts (7 tests) 845ms
stdout | tests/p6-wiring.test.ts > P6 Pipeline Wiring, Shadow/Advise/Enforce Modes, Overhead & Savings Report > F: continuation overhead p95 < 10ms and NEW_TURN async shadow triage does not block response path
[P6 Overhead] CONTINUATION p95=0.193ms | NEW_TURN (async triage) p95=0.774ms

 ✓ conformance/replay.test.ts (6 tests) 645ms
 ✓ tests/cost.test.ts (7 tests) 138ms
 ✓ tests/p6-wiring.test.ts (5 tests) 891ms
 ✓ tests/session-stress.test.ts (1 test) 1789ms
 ✓ conformance/anthropic-matrix.test.ts (14 tests) 1038ms
 ✓ tests/chaos.test.ts (6 tests) 68ms
 ✓ tests/session.test.ts (13 tests) 18ms
 ✓ tests/policy.test.ts (27 tests) 19ms
 ✓ tests/policy-purity.test.ts (1 test) 11ms
 ✓ tests/redactor-stress.test.ts (4 tests) 10ms
 ✓ conformance/session-cross-format.test.ts (1 test) 4ms
 ✓ tests/policy-golden.test.ts (26 tests) 31ms
 ✓ tests/security.test.ts (6 tests) 28ms
 ✓ tests/context.test.ts (6 tests) 3498ms
 ✓ tests/config.test.ts (12 tests) 2783ms
 ✓ tests/bench.test.ts (3 tests) 3523ms

 Test Files  20 passed (20)
      Tests  162 passed | 1 skipped (163)
   Start at  08:17:09
   Duration  6.50s (tests 53%, import 37%, transform 8%, worker 1%)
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
[PASS] #12 Zero percentage-savings claims in docs — 11 root markdown files clean
[PASS] #13 tests/security.test.ts present with A4 assertions — tests/security.test.ts verified
[PASS] #14 pnpm-workspace.yaml allowBuilds includes better-sqlite3 and esbuild — allowBuilds covers better-sqlite3 and esbuild

Summary: 14/14 checks passed.
```
