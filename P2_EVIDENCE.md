# P2 Gate Evidence — Ledger Verification

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`

## Verdict

- **Automated P2 Gates (A, B, C, E):** PASS
- **Live ±2% Dashboard Check (D):** **OPEN** — no live P1 session exists in `recordings/` (`RECORDINGS_DIR_EXISTS=False`). Fixture data was NOT substituted.

## Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| F.1 `pnpm build / test / gate:p05` | PASS | 14/14 test files, 115/115 tests passed; 14/14 P0.5 checks passed |
| F.2 6 hand-computed known-answer cost tests + unpriced warning | PASS | `tests/cost.test.ts` (7/7 passed) |
| F.3 Recordings count === Ledger event count (I9) | PASS | `conformance/i9-reconciliation.test.ts` (6 `.exchange.json` === 6 SQLite `events` across 200 SSE, 200 JSON, 400, 429, 529, mid-stream abort) |
| F.4 ±2% real-world dashboard check | **OPEN** | No live `recordings/` session captured yet |
| F.5 `mia report` verbatim output | PASS | Verified below against SQLite ledger |

## Raw Command Outputs

### 1. `pnpm build` (exit code `0`)

```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  237.6kb

Done in 20ms
```

### 2. `pnpm test` (exit code `0`)

```text
$ vitest run

 RUN  v5.1.2 C:/Users/pc/OneDrive/Desktop/Mia/mia-(model-intelligence-arbitrage)

 ✓ tests/chaos.test.ts (6 tests) 74ms
 ✓ tests/cost.test.ts (7 tests) 123ms
 ✓ tests/security.test.ts (6 tests) 44ms
 ✓ conformance/openai.test.ts (7 tests) 434ms
 ✓ tests/triage.test.ts (7 tests) 110ms
 ✓ conformance/replay.test.ts (6 tests) 620ms
   ✓ Transparent Anthropic Proxy Replay Conformance (Tee, Do Not Reserialize) (6)
     ✓ replays a recorded Claude Code SSE session with IDENTICAL request & response bytes 516ms
 ✓ tests/policy.test.ts (27 tests) 18ms
 ✓ tests/session.test.ts (6 tests) 12ms
 ✓ conformance/anthropic-matrix.test.ts (14 tests) 877ms
 ✓ tests/e2e.test.ts (7 tests) 564ms
 ✓ conformance/i9-reconciliation.test.ts (1 test) 368ms
   ✓ P2 Invariant I9 Reconciliation: Recordings vs Ledger Events & Report (1)
     ✓ reconciles .exchange.json count === SQLite events count 1:1 across 200, 4xx, 5xx, and mid-stream abort 366ms
 ✓ tests/config.test.ts (12 tests) 2231ms
   ✓ MIA Skeleton: Canonical Types, Config Schema & CLI Doctor Gate (12)
     ✓ executes real CLI process `mia doctor` with exit code 0 on valid config and 1 on invalid config 2129ms
 ✓ tests/context.test.ts (6 tests) 3011ms
   ✓ Big/Biggest Context Path (Builtin, Graphify, Hard Cap, Injection Defense) (6)
     ✓ GATE: never exceeds context_cap and stays under <200ms p95 query latency on a 500-file repository 2732ms
 ✓ tests/bench.test.ts (3 tests) 3693ms
   ✓ Benchmark Runner (30 Tasks / 3 Repos), Report Table & CLI Init/Doctor (3)
     ✓ executes baseline vs mia via CLI across all 30 tasks and generates the markdown comparison table 3666ms

 Test Files  14 passed (14)
      Tests  115 passed (115)
   Start at  07:49:07
   Duration  5.34s (tests 63%, import 28%, transform 8%, worker 1%)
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
[PASS] #12 Zero percentage-savings claims in docs — 7 root markdown files clean
[PASS] #13 tests/security.test.ts present with A4 assertions — tests/security.test.ts verified
[PASS] #14 pnpm-workspace.yaml allowBuilds includes better-sqlite3 and esbuild — allowBuilds covers better-sqlite3 and esbuild

Summary: 14/14 checks passed.
```

### 4. `mia report` Verbatim Output

```markdown
# MIA Measurement Report

## Summary
- **Total Requests**: 2
- **Total Cost**: $0.2560
- **Escalation Rate**: 0.0% (0 total bumps)
- **Latency p50**: 180 ms
- **Latency p95**: 234 ms

## Per-Tier Breakdown
| Tier | Requests | Total Cost (USD) |
|---|---|---|
| medium | 1 | $0.2400 |
| small | 1 | $0.0160 |

## Per-Model Breakdown
| Model | Requests | Total Tokens | Total Cost (USD) |
|---|---|---|---|
| claude-sonnet-4-20250514 | 1 | 149,000 | $0.2400 |
| claude-3-5-haiku-latest | 1 | 12,000 | $0.0160 |
```
