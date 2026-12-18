# P8 Gate Evidence — OpenAI Wire Format & Community Adapter Template

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`

## Verdict

- **Automated P8 Gates (Step 0, A–E, F.1–F.5):** PASS
- **Live Aider & OpenCode Round-Trip (F.6):** **DEFERRED** — `OPENROUTER_API_KEY` and `OPENAI_API_KEY` are not set in this environment.

## Watchdog Signal Matrix (Anthropic vs OpenAI)

| Signal | Anthropic | OpenAI | Classification & Behavior |
|---|---|---|---|
| Malformed tool call | `tool_use` + `tool_result` error text | `role: 'tool'` error text | **Exact** on Anthropic `tool_use`; **Heuristic** on `role: 'tool'` text |
| Same file edited x3 | `Edit`/`Write`/`Patch` tool `input` path | `content: null` (`tool_calls`) | **Heuristic** on Anthropic; **Unsupported** on OpenAI `tool_calls` (degrades safely to `0`, no false escalation, no crash) |
| Consecutive test failures x2 | `tool_result` / `user` text | `role: 'tool'` / `user` text | **Heuristic** (works identically on both via `role: 'tool'` text) |
| Plan completion / mechanical | `user` / `assistant` text | `user` / `assistant` text | **Heuristic** (works identically on both) |

## Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| F.1 `pnpm build / test / gate:p05` | PASS | `23/23` test files, `173/173` active tests passed (`1` skipped live P4.E); `14/14` P0.5 checks passed |
| F.2 Step 0 model-swap decoy + escaped-quote + length-delta | PASS | `tests/p6-enforce-model-swap.test.ts` (2/2 passed) + `AGENTS.md`/`SECURITY.md` I6-over-I1 documented |
| F.3 `openai-matrix` + `openai` conformance | PASS | `conformance/openai-matrix.test.ts` (5/5) + `conformance/openai.test.ts` (7/7) |
| F.4 Zero Anthropic regression | PASS | All P1 (`anthropic-matrix`, `replay`), P6 (`p6-wiring`), and P7 (`p7-watchdog-integration`, `chaos`) tests green |
| F.5 Watchdog signal matrix & safe degradation | PASS | Documented above; tested in `conformance/openai-matrix.test.ts` |
| F.6 Live Aider & OpenCode tasks | **DEFERRED** | No live `OPENROUTER_API_KEY` / `OPENAI_API_KEY` set in environment |

## Raw Command Outputs

### 1. `pnpm build` (exit code `0`)

```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  258.5kb

Done in 25ms
```

### 2. `pnpm test` (exit code `0`)

```text
$ vitest run

 RUN  v5.1.2 C:/Users/pc/OneDrive/Desktop/Mia/mia-(model-intelligence-arbitrage)

 ✓ tests/chaos.test.ts (7 tests) 90ms
 ✓ tests/p7-watchdog-integration.test.ts (3 tests) 353ms
 ✓ conformance/replay.test.ts (6 tests) 711ms
 ✓ conformance/openai.test.ts (7 tests) 702ms
 ✓ tests/session-stress.test.ts (1 test) 1008ms
 ✓ conformance/openai-matrix.test.ts (5 tests) 1182ms
 ✓ conformance/anthropic-matrix.test.ts (14 tests) 1662ms
 ✓ tests/p6-wiring.test.ts (5 tests) 1849ms
 ✓ tests/e2e.test.ts (7 tests) 2171ms
 ✓ tests/cost.test.ts (7 tests) 290ms
 ✓ tests/session.test.ts (13 tests) 17ms
 ✓ tests/policy-purity.test.ts (1 test) 17ms
 ✓ tests/triage.test.ts (10 tests | 1 skipped) 136ms
 ✓ tests/policy-golden.test.ts (26 tests) 99ms
 ✓ tests/security.test.ts (6 tests) 71ms
 ✓ tests/p6-enforce-model-swap.test.ts (2 tests) 128ms
 ✓ tests/policy.test.ts (27 tests) 18ms
 ✓ tests/redactor-stress.test.ts (4 tests) 15ms
 ✓ conformance/session-cross-format.test.ts (1 test) 4ms
 ✓ conformance/i9-reconciliation.test.ts (1 test) 542ms
 ✓ tests/context.test.ts (6 tests) 5550ms
 ✓ tests/config.test.ts (12 tests) 3912ms
 ✓ tests/bench.test.ts (3 tests) 5675ms

 Test Files  23 passed (23)
      Tests  173 passed | 1 skipped (174)
   Start at  09:39:40
   Duration  8.98s (tests 59%, import 35%, transform 6%, worker 1%)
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
[PASS] #11 No unsanitized error/header/body logging in src/ — 41 src files clean
[PASS] #12 Zero percentage-savings claims in docs — 13 root markdown files clean
[PASS] #13 tests/security.test.ts present with A4 assertions — tests/security.test.ts verified
[PASS] #14 pnpm-workspace.yaml allowBuilds includes better-sqlite3 and esbuild — allowBuilds covers better-sqlite3 and esbuild

Summary: 14/14 checks passed.
```
