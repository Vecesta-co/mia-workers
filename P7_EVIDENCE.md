# P7 Gate Evidence — Watchdog & Hard Budgets

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`

## Verdict

P7: PASS

> **Note:** Live `enforce` + escalation against a real provider depends on the deferred free triage key (`P4.E` / `P6.H`). All local watchdog, budget, model-swap, and 1000-turn chaos gates pass.

## Signal Detection Reliability (Honest Assessment)

| Signal | Detection Method | Reliability |
|---|---|---|
| Malformed tool call | **Exact** on `tool_use` (`name` missing or `input` unparseable JSON/non-object) + **Heuristic** on `tool_result` (`syntaxerror`, `invalid json`, `tool_use_error`) | Exact for `tool_use`; heuristic for error strings |
| Same file edited x3 | **Heuristic** matching tool names containing `edit`/`write`/`patch`/`replace` and reading `path`, `file_path`, `target_file`, `TargetFile`, `filename` (Claude Code / coding CLI tool semantics) | Heuristic (depends on tool naming & path arg) |
| Consecutive test failures x2 | **Heuristic** matching `tool_result` / `user` text (`test failed`, `vitest failed`, `jest failed`, `exited with code 1`, `assertionerror`; reset on `tests passed`, `0 failed`, `exited with code 0`) | Heuristic (string-matched against test runner output) |
| Plan completion / mechanical | **Heuristic** matching `plan_complete` / `plan complete` and `mechanical` / `routine edit` | Heuristic |

## Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| G.1 `pnpm build / test / gate:p05` | PASS | `22/22` test files, `167/167` active tests passed (`1` skipped live P4.E); `14/14` P0.5 checks passed |
| G.2 Step 0 enforce model-swap byte-fidelity | PASS | `tests/p6-enforce-model-swap.test.ts` (1/1 passed: `swapTopLevelModelInJsonBytes` preserves `tool_use` ids/names/args, key order, and whitespace byte-for-byte) |
| G.3 Signal detectors | PASS | `tests/p7-watchdog-integration.test.ts` + `tests/chaos.test.ts` |
| G.4 Monotonicity + de-escalation + hard budgets | PASS | `tests/chaos.test.ts` + `tests/p7-watchdog-integration.test.ts` (SQLite-seeded `per_turn`, `per_session`, `per_day` downgrade/429 rejection) |
| G.5 1000-turn chaos suite | PASS | `tests/chaos.test.ts` (`7/7` passed in `91ms` wall-clock: 100% catch, 0 oscillation, 0 >2-bump violations, 0 silent budget breaches) |
| G.6 Zero regressions on prior 162 tests | PASS | All 162 prior tests + 5 new P7 tests green |

## Raw Command Outputs

### 1. `pnpm build` (exit code `0`)

```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  254.5kb

Done in 20ms
```

### 2. `pnpm test` (exit code `0`)

```text
$ vitest run

 RUN  v5.1.2 C:/Users/pc/OneDrive/Desktop/Mia/mia-(model-intelligence-arbitrage)

 ✓ tests/session.test.ts (13 tests) 22ms
 ✓ tests/cost.test.ts (7 tests) 130ms
 ✓ conformance/i9-reconciliation.test.ts (1 test) 493ms
 ✓ tests/e2e.test.ts (7 tests) 692ms
 ✓ conformance/openai.test.ts (7 tests) 458ms
 ✓ conformance/replay.test.ts (6 tests) 693ms
 ✓ tests/p6-wiring.test.ts (5 tests) 974ms
 ✓ conformance/anthropic-matrix.test.ts (14 tests) 1075ms
 ✓ tests/session-stress.test.ts (1 test) 1809ms
 ✓ tests/chaos.test.ts (7 tests) 91ms
 ✓ tests/policy.test.ts (27 tests) 18ms
 ✓ tests/policy-purity.test.ts (1 test) 18ms
 ✓ tests/triage.test.ts (10 tests | 1 skipped) 109ms
 ✓ tests/policy-golden.test.ts (26 tests) 65ms
 ✓ tests/redactor-stress.test.ts (4 tests) 14ms
 ✓ tests/security.test.ts (6 tests) 40ms
 ✓ conformance/session-cross-format.test.ts (1 test) 6ms
 ✓ tests/p6-enforce-model-swap.test.ts (1 test) 95ms
 ✓ tests/p7-watchdog-integration.test.ts (3 tests) 168ms
 ✓ tests/context.test.ts (6 tests) 3594ms
 ✓ tests/config.test.ts (12 tests) 2636ms
 ✓ tests/bench.test.ts (3 tests) 3419ms

 Test Files  22 passed (22)
      Tests  167 passed | 1 skipped (168)
   Start at  09:31:40
   Duration  5.45s (tests 56%, import 38%, transform 5%, worker 1%)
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
[PASS] #11 No unsanitized error/header/body logging in src/ — 40 src files clean
[PASS] #12 Zero percentage-savings claims in docs — 12 root markdown files clean
[PASS] #13 tests/security.test.ts present with A4 assertions — tests/security.test.ts verified
[PASS] #14 pnpm-workspace.yaml allowBuilds includes better-sqlite3 and esbuild — allowBuilds covers better-sqlite3 and esbuild

Summary: 14/14 checks passed.
```
