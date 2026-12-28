# L2 Gate Evidence — Triage Calibration & Pricing Truth Audit

- **OS:** `win32 x64`
- **Node:** `v26.12.1`
- **pnpm:** `12.18.0`
- **Status:** **CHECKPOINT C — STOPPED, AWAITING HUMAN REVIEW** of `calibration/prompts.draft.json` before running live calibration.

## Step 0 — Authoritative Groq Model Catalog (`GET https://api.groq.com/openai/v1/models`, 2026-12-18)

| Model ID | Owned By | Active | Context Window | Pricing Audit Status |
|---|---|---|---|---|
| `allam-2-7b` | SDAIA | True | 4096 | Not used in MIA config |
| `canopylabs/orpheus-arabic-saudi` | Canopy Labs | True | 4000 | Audio/TTS — not a coding model |
| `canopylabs/orpheus-v1-english` | Canopy Labs | True | 4000 | Audio/TTS — not a coding model |
| `meta-llama/llama-prompt-guard-2-22m` | Meta | True | 512 | Guard model |
| `meta-llama/llama-prompt-guard-2-86m` | Meta | True | 512 | Guard model |
| `openai/gpt-oss-120b` | OpenAI | True | 131072 | **Priced** (`source: https://groq.com/pricing`, `retrieved_at: 2026-12-18`) |
| `openai/gpt-oss-20b` | OpenAI | True | 131072 | **Priced** (`source: https://groq.com/pricing`, `retrieved_at: 2026-12-18`) |
| `openai/gpt-oss-safeguard-20b` | OpenAI | True | 131072 | Safeguard model — not used in default slots |
| `qwen/qwen3.8-27b` | Alibaba Cloud | True | 131072 | **Preview-only** (`preview_only: true`); excluded from default config slots |
| `whisper-large-v3` | OpenAI | True | 448 | Audio/STT — not a coding model |
| `whisper-large-v3-turbo` | OpenAI | True | 448 | Audio/STT — not a coding model |

### Pricing Truth Audit Actions
- **`llama-3.1-8b-instant` & `llama-3.3-70b-versatile`:** Removed from `pricing.yaml` (`UNPRICED` / "Contact Sales" — no public per-token rate; `cost_usd` evaluates to `NULL` with loud warning if used).
- **`qwen/qwen3-32b`:** Removed from `pricing.yaml` (absent from live Groq catalog).
- **`qwen/qwen3.8-27b`:** Marked `preview_only: true` and removed from `mia.config.groq.example.yaml` default slots.
- **`mia.config.groq.example.yaml`:** Rebuilt around `openai/gpt-oss-20b` (`small`) and `openai/gpt-oss-120b` (`avg`/`big`). Documented that Groq currently offers only two priced GA coder rungs and that savings come primarily from thinking-budget reduction.

## Human Review Checkpoint (C)

- Draft dataset created: `calibration/prompts.draft.json` (**90 items**, 18 per tier, 60% `dev` / 40% `holdout`).
- Live calibration command (`mia calibrate`) enforces the presence of `calibration/labels.reviewed.json` with non-empty `reviewed_by` and `reviewed_at` fields and exits `1` otherwise.
- Live calibration (`L2.D` / `L2.E`) has **NOT** been run yet.
