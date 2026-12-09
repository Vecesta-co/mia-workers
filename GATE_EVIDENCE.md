# P0.5 Gate Evidence

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`

## Verdict

P0.5: PASS

## 13-Check Verification Table (`scripts/gate-p05.mjs`)

| # | Check | Status | Detail |
|---|---|---|---|
| 1 | `package.json` identity | PASS | `name=mia-router, bin.mia=./dist/cli/index.js` |
| 2 | No out-of-stack dependencies | PASS | `0 forbidden deps` |
| 3 | AI Studio template files absent | PASS | `8/8 template files removed` |
| 4 | Required repo files present | PASS | `7/7 required files present (MIT)` |
| 5 | `.env.example` clean and aligned | PASS | `port=8787, host=127.0.0.1, timeout=1500, no LOW/MID/HIGH` |
| 6 | Cross-platform `package.json` scripts | PASS | `all scripts cross-platform` |
| 7 | `tsconfig.json` free of `vite/client` and DOM | PASS | `types=[node], lib=[ES2022]` |
| 8 | `pricing.yaml` covers all `mia.config.example.yaml` models | PASS | `6/6 models covered` |
| 9 | `src/triage/` contains zero tier-band logic | PASS | `4 triage files clean` |
| 10 | Ingress enforces loopback `127.0.0.1:8787` | PASS | `127.0.0.1:8787 + assertLoopbackHost` |
| 11 | No unsanitized error/header/body logging in `src/` | PASS | `38 src files clean` |
| 12 | Zero percentage-savings claims in docs | PASS | `6 root markdown files clean` |
| 13 | `tests/security.test.ts` present with A4 assertions | PASS | `tests/security.test.ts verified` |

## Raw Command Outputs

### 1. `pnpm install` (exit code `0`)

```text
[WARN] The "pnpm" field in package.json is no longer read by pnpm. The following keys were ignored: "pnpm.onlyBuiltDependencies". See https://pnpm.io/settings for the new home of each setting.
Already up to date
Done in 35ms using pnpm v12.18.0
EXIT=0
```

### 2. `pnpm build` (exit code `0`)

```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  231.5kb

Done in 23ms
BUILD_EXIT=0
```

### 3. `pnpm test` (exit code `0`)

```text
$ vitest run

 RUN  v5.1.2 C:/Users/pc/OneDrive/Desktop/Mia/mia-(model-intelligence-arbitrage)

 ✓ tests/policy.test.ts (27 tests) 17ms
 ✓ tests/session.test.ts (6 tests) 11ms
 ✓ tests/chaos.test.ts (6 tests) 69ms
 ✓ tests/cost.test.ts (5 tests) 227ms
 ✓ tests/triage.test.ts (7 tests) 108ms
 ✓ conformance/openai.test.ts (7 tests) 359ms
 ✓ conformance/replay.test.ts (6 tests) 532ms
   ✓ Transparent Anthropic Proxy Replay Conformance (Tee, Do Not Reserialize) (6)
     ✓ replays a recorded Claude Code SSE session with IDENTICAL request & response bytes 477ms
 ✓ tests/security.test.ts (1 test) 39ms
 ✓ tests/e2e.test.ts (7 tests) 521ms
 ✓ tests/context.test.ts (6 tests) 2486ms
   ✓ Big/Biggest Context Path (Builtin, Graphify, Hard Cap, Injection Defense) (6)
     ✓ GATE: never exceeds context_cap and stays under <200ms p95 query latency on a 500-file repository 2321ms
stdout | tests/bench.test.ts > Benchmark Runner (30 Tasks / 3 Repos), Report Table & CLI Init/Doctor > executes baseline vs mia via CLI across all 30 tasks and generates the markdown comparison table
[MIA Safety Net Invariant I4] Mid-turn model escalation triggered: tier "medium" -> "big" due to "malformed_tool_calls_x4" (bump 1/2).

 ✓ tests/config.test.ts (12 tests) 2552ms
   ✓ MIA Skeleton: Canonical Types, Config Schema & CLI Doctor Gate (12)
     ✓ executes real CLI process `mia doctor` with exit code 0 on valid config and 1 on invalid config 2443ms
 ✓ tests/bench.test.ts (3 tests) 3077ms
   ✓ Benchmark Runner (30 Tasks / 3 Repos), Report Table & CLI Init/Doctor (3)
     ✓ executes baseline vs mia via CLI across all 30 tasks and generates the markdown comparison table 3051ms

 Test Files  12 passed (12)
      Tests  93 passed (93)
   Start at  07:04:13
   Duration  4.59s (tests 62%, import 27%, transform 9%, worker 1%)

TEST_EXIT=0
```

### 4. `pnpm gate:p05` (exit code `0`)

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
[PASS] #11 No unsanitized error/header/body logging in src/ — 38 src files clean
[PASS] #12 Zero percentage-savings claims in docs — 6 root markdown files clean
[PASS] #13 tests/security.test.ts present with A4 assertions — tests/security.test.ts verified

Summary: 13/13 checks passed.
GATE_EXIT=0
```
