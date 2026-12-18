# P10 Gate Evidence — Benchmark, Repo Polish & Release Candidate

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`
- **Release Tag:** `v0.2.0-rc.1`

## Verdict

- **Automated P10 Gates (G.1, G.2, G.4–G.8):** PASS
- **Live Benchmark (`mia bench --mode live`, G.3):** **DEFERRED** — no paid/free API keys set in environment; fixture data is explicitly labeled `SOURCE: fixture` and never substituted for live savings.

## Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| G.1 `pnpm build / test / gate:p05` | PASS | `26/26` test files, `180/180` active tests passed (`1` skipped live P4.E); `14/14` P0.5 checks passed |
| G.2 Fixture bench + `SOURCE: fixture` banner | PASS | `pnpm bench` completed 30/30 baseline & 30/30 mia; report prints `**SOURCE: fixture**` |
| G.3 Live bench (`mia bench --mode live`) | **DEFERRED** | No paid/free keys in environment |
| G.4 `mia init` + `mia doctor` | PASS | Created all 4 client/project configs in scratch dir; `mia doctor` exited `1` with actionable missing-env-key instructions |
| G.5 CI workflow (`.github/workflows/ci.yml`) | PASS | `pnpm` on `ubuntu-latest` & `windows-latest`, Node 20 & 22, runs `pnpm lint && pnpm build && pnpm test && pnpm gate:p05` |
| G.6 `pnpm pack` tarball & contents | PASS | Packed `mia-router@0.2.0-rc.1` (`dist/cli/index.js`, `LICENSE`, `mia.config.example.yaml`, `package.json`, `pricing.yaml`, `README.md`, `schema/mia.config.schema.json`); excludes `src/`, `tests/`, `conformance/`, `bench/` |
| G.7 `README.md` zero unverified % claims | PASS | Verified by `pnpm gate:p05` check #12 |
| G.8 Zero regressions on prior 180 tests | PASS | All 180 active tests green |

## Raw Command Outputs

### 1. `pnpm build && pnpm test && pnpm gate:p05` (exit code `0`)

```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  258.7kb

Done in 27ms

$ vitest run
 Test Files  26 passed (26)
      Tests  180 passed | 1 skipped (181)
   Start at  09:51:40
   Duration  7.22s

$ node scripts/gate-p05.mjs
Summary: 14/14 checks passed.
```

### 2. `pnpm bench` (`SOURCE: fixture`, exit code `0`)

```text
[MIA bench:baseline] | driver=fixture | repos=3 | tasks=30/30 (100.0%) | total_usd=$15.0582 | wall_clock=962ms
[MIA Safety Net Invariant I4] Mid-turn model escalation triggered: tier "medium" -> "big" due to "malformed_tool_calls_x4" (bump 1/2).
[MIA bench:mia] | driver=fixture | repos=3 | tasks=30/30 (100.0%) | total_usd=$6.5659 | wall_clock=989ms
# MIA Measurement Report

## Summary
- **Total Requests**: 61
- **Total Cost**: $21.6241
- **Escalation Rate**: 1.6% (1 total bumps)
- **Latency p50**: 7 ms
- **Latency p95**: 43 ms

## Benchmark Comparison (Baseline vs MIA)
**SOURCE: fixture** (synthetic deterministic harness — not measured live savings)
```

### 3. `mia init` + `mia doctor` in Scratch Directory

```text
MIA client & project initialization complete:
  [created] C:\Users\pc\AppData\Local\Temp\mia-p10-init-1468339909\mia.config.yaml
  [created] C:\Users\pc\AppData\Local\Temp\mia-p10-init-1468339909\.claude\settings.json
  [created] C:\Users\pc\AppData\Local\Temp\mia-p10-init-1468339909\.aider.conf.yml
  [created] C:\Users\pc\AppData\Local\Temp\mia-p10-init-1468339909\opencode.json
Next steps: run `mia doctor` then `mia start`.
MIA doctor FAILED for C:\Users\pc\AppData\Local\Temp\mia-p10-init-1468339909\mia.config.yaml
  - [env] Triage provider "openrouter-llama-free" requires OPENROUTER_API_KEY, which is unset. Export OPENROUTER_API_KEY in your shell or .env file.
  - [env] default_model ("claude-sonnet-4-20250514") requires ANTHROPIC_API_KEY for provider "anthropic", which is unset. Export ANTHROPIC_API_KEY before starting MIA.
  - [env] slots.thinker.trace ("gemini-2.5-flash") requires GEMINI_API_KEY for provider "gemini", which is unset. Export GEMINI_API_KEY before starting MIA.
  - [env] slots.thinker.deep ("o3-mini") requires OPENAI_API_KEY for provider "openai", which is unset. Export OPENAI_API_KEY before starting MIA.
DOCTOR_EXIT=1
```

### 4. `pnpm clean && pnpm build && pnpm pack` & Tarball Contents

```text
package: mia-router@0.2.0-rc.1
Tarball Contents
dist/cli/index.js
LICENSE
mia.config.example.yaml
package.json
pricing.yaml
README.md
schema/mia.config.schema.json
```
