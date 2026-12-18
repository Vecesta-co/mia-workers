# P9 Gate Evidence — Context Providers & Injection Defense

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`

## Verdict

- **Automated P9 Gates (Step 0, A–F, G.1–G.7):** PASS
- **Live Graphify Integration:** **DEFERRED** — no live Graphify package/binary is installed in this environment; plugin loader contract, artifact parsing, timeout fallback, and cap re-enforcement are verified via `tests/context-cap.test.ts` and `tests/context.test.ts`.

## P8 Step 0 Close-Out Tests Confirmed (`conformance/openai-matrix.test.ts`)

- `B: streaming text, fragmented tool_calls deltas, keepalive/[DONE], and non-streaming JSON are byte-identical` (exact `[DONE]` & `: keepalive` passthrough)
- `Step 0: upstream 400/401/429/503 byte-identical + mid-stream client abort emits I9 ledger event`

## Builtin Context Provider Honesty

`src/context/builtin.ts` is a **regex + BM25-like inverted-index heuristic** (`extractSymbolsAndEdges` + `tokenizeSearchTerms`), not native `tree-sitter` or `ripgrep` binaries. Unsupported file extensions (e.g. `.zig`) are skipped safely without crashing.

## Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| G.1 `pnpm build / test / gate:p05` | PASS | `26/26` test files, `180/180` active tests passed (`1` skipped live P4.E); `14/14` P0.5 checks passed |
| G.2 OpenAI Step 0 close-out | PASS | `conformance/openai-matrix.test.ts` (6/6 passed) |
| G.3 Context cap tests (incl. liar provider) | PASS | `tests/context-cap.test.ts` (4/4 passed) |
| G.4 500-file repo (`p95 < 200ms`, cap never exceeded) | PASS | `tests/context.test.ts` (`6/6` passed; 500-file repo gate `3626ms` total incl. indexing) |
| G.5 Injection defense + routing isolation | PASS | `tests/context-injection.test.ts` + `conformance/context-route.test.ts` |
| G.6 Graphify plugin fallback / Live Graphify | PASS / **DEFERRED** | Malformed artifact, timeout fallback, oversized bundle cap, `GRAPHIFY_MODULE` unset pass; live Graphify **DEFERRED** |
| G.7 Zero regressions on prior 173 tests | PASS | All 173 prior tests + 7 new P9 tests green |

## Raw Command Outputs

### 1. `pnpm build` (exit code `0`)

```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  258.5kb

Done in 20ms
```

### 2. `pnpm test` (exit code `0`)

```text
$ vitest run

 RUN  v5.1.2 C:/Users/pc/OneDrive/Desktop/Mia/mia-(model-intelligence-arbitrage)

 ✓ tests/context-cap.test.ts (4 tests) 100ms
 ✓ tests/e2e.test.ts (7 tests) 703ms
 ✓ conformance/openai.test.ts (7 tests) 461ms
 ✓ conformance/replay.test.ts (6 tests) 689ms
 ✓ conformance/openai-matrix.test.ts (6 tests) 662ms
 ✓ tests/p6-wiring.test.ts (5 tests) 1009ms
 ✓ conformance/anthropic-matrix.test.ts (14 tests) 1087ms
 ✓ tests/session-stress.test.ts (1 test) 1822ms
 ✓ tests/cost.test.ts (7 tests) 109ms
 ✓ conformance/i9-reconciliation.test.ts (1 test) 406ms
 ✓ tests/chaos.test.ts (7 tests) 96ms
 ✓ tests/triage.test.ts (10 tests | 1 skipped) 116ms
 ✓ conformance/context-route.test.ts (1 test) 177ms
 ✓ tests/session.test.ts (13 tests) 19ms
 ✓ tests/context-injection.test.ts (1 test) 123ms
 ✓ tests/p7-watchdog-integration.test.ts (3 tests) 289ms
 ✓ tests/policy.test.ts (27 tests) 16ms
 ✓ tests/policy-golden.test.ts (26 tests) 55ms
 ✓ tests/p6-enforce-model-swap.test.ts (2 tests) 135ms
 ✓ tests/security.test.ts (6 tests) 45ms
 ✓ tests/policy-purity.test.ts (1 test) 11ms
 ✓ tests/redactor-stress.test.ts (4 tests) 10ms
 ✓ conformance/session-cross-format.test.ts (1 test) 5ms
 ✓ tests/context.test.ts (6 tests) 3849ms
 ✓ tests/config.test.ts (12 tests) 3215ms
 ✓ tests/bench.test.ts (3 tests) 3915ms

 Test Files  26 passed (26)
      Tests  180 passed | 1 skipped (181)
   Start at  09:46:01
   Duration  5.81s (tests 54%, import 40%, transform 5%, worker 1%)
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
[PASS] #12 Zero percentage-savings claims in docs — 14 root markdown files clean
[PASS] #13 tests/security.test.ts present with A4 assertions — tests/security.test.ts verified
[PASS] #14 pnpm-workspace.yaml allowBuilds includes better-sqlite3 and esbuild — allowBuilds covers better-sqlite3 and esbuild

Summary: 14/14 checks passed.
```
