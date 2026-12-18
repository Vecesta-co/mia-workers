# L1 Gate Evidence — Live Enablement with Groq

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`
- **Live Provider:** `groq` (`https://api.groq.com/openai/v1/chat/completions`)
- **Live Model:** `openai/gpt-oss-20b` (`reasoning_effort: "low"`, `max_tokens: 1024`)

## Verdict

L1: PASS (P4.E **DEFERRED -> PASS** with live Groq traffic)

> **Security Note:** API key values were supplied only via process environment (`GROQ_API_KEY`) and are never recorded in this file or committed to the repository.

## Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| F.1 `pnpm build / test / gate:p05` | PASS | `26/26` test files, `180/180` active tests passed (`1` skipped when `MIA_LIVE_TRIAGE!=1`); `14/14` P0.5 checks passed |
| F.2 P4.E live round-trip (`provider=groq`) | PASS | `status=200`, `reason=scored`, `latency=641.7ms` (`< 1500ms`), 6 numeric scores in `0..5`, `tier=null`, non-empty `elaboration` |
| F.3 `mia doctor` on `mia.config.groq.example.yaml` | PASS | `env_keys_verified=1 | pricing_models_verified=9` |
| F.4 Live I5 outbound payload verification | PASS | Captured actual outbound HTTP request body sent to Groq and asserted zero planted paid keys (`sk-ant-...`, `sk-proj-...`), zero raw code (`secretSign`), zero PEM markers, zero DB connection strings, zero unredacted paths |
| F.5 Zero regressions on prior 180 tests | PASS | All 180 active tests green |

## Notes on Model Selection & Findings

1. `llama-3.1-8b-instant` returned HTTP `404` (`model_not_found`) on the live Groq account. Listing `GET https://api.groq.com/openai/v1/models` returned: `openai/gpt-oss-20b`, `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-safeguard-20b`, `allam-2-7b`, and prompt-guard/whisper/orpheus models.
2. Added `gpt-oss` capability matching in `src/policy/capabilities.ts` (tool calling + reasoning knob).
3. On `openai/gpt-oss-20b`, `max_tokens: 256` caused Groq's `json_validate_failed` because reasoning tokens consumed the budget; `max_tokens: 512` truncated JSON at `1630.5ms`. Setting `max_tokens: 1024` and `reasoning_effort: "low"` for `gpt-oss` models in `src/triage/score.ts` resolved both, yielding valid strict JSON in `641.7ms`.
4. Added Groq pricing (`llama-3.1-8b-instant`, `llama-3.3-70b-versatile`, `qwen/qwen3-32b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b`, `openai/gpt-oss-120b`) to `pricing.yaml` and created `mia.config.groq.example.yaml` (existing `mia.config.example.yaml` untouched).

## Raw Command Outputs

### 1. `mia doctor --config mia.config.groq.example.yaml` (exit code `0`)

```text
MIA doctor OK: C:\Users\pc\OneDrive\Desktop\Mia\mia-(model-intelligence-arbitrage)\mia.config.groq.example.yaml
  mode=shadow | triage_providers=2 | fallback_tier=medium
  ladder: smallest(coder=small,thinker=trace,cap=16384) -> small(coder=small,thinker=light,cap=32768) -> medium(coder=avg,thinker=standard,cap=65536) -> big(coder=big,thinker=deep,cap=131072) -> biggest(coder=big,thinker=max,cap=200000)
  budgets(usd): turn=0.5, session=3, day=15
  default_model(I10 fail-open)=llama-3.3-70b-versatile
  env_keys_verified=1 | pricing_models_verified=9
```

### 2. Live P4.E / L1.E (`MIA_LIVE_TRIAGE=1`, `GROQ_API_KEY` set, exit code `0`)

```text
stdout | tests/triage.test.ts > Stage 1 Free Triage: Keypool, Mandatory Redaction & Strict Dimension Scoring > P4.E / L1.E: live free-triage round-trip (provider-agnostic) returns 6 numeric scores, no tier, <1500ms, and zero leaked secrets/code
[L1 Live Triage] provider=groq model=openai/gpt-oss-20b status=200 reason=scored latency=641.7ms url=https://api.groq.com/openai/v1/chat/completions

 ✓ tests/triage.test.ts (10 tests) 736ms
   ✓ Stage 1 Free Triage: Keypool, Mandatory Redaction & Strict Dimension Scoring (10)
     ✓ P4.E / L1.E: live free-triage round-trip (provider-agnostic) returns 6 numeric scores, no tier, <1500ms, and zero leaked secrets/code 643ms

 Test Files  1 passed (1)
      Tests  10 passed (10)
   Start at  10:12:09
   Duration  1.09s (tests 81%, import 13%, transform 6%, worker 1%)
```

### 3. `pnpm build`, `pnpm test`, and `pnpm gate:p05` (exit code `0`)

```text
$ tsc --noEmit && esbuild src/cli/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/cli/index.js

  dist\cli\index.js  258.9kb

Done in 24ms

$ vitest run
 Test Files  26 passed (26)
      Tests  180 passed | 1 skipped (181)
   Start at  10:14:22
   Duration  8.10s

$ node scripts/gate-p05.mjs
Summary: 14/14 checks passed.
```
