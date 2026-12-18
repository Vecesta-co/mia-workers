# MIA — Model Intelligence Arbitrage

MIA is a local routing proxy (`127.0.0.1:8787`) that sits between AI coding CLIs and LLM providers to score incoming tasks with free triage models and route execution to size-matched paid models.

## Status

MIA is **experimental**.
- **Works today:** `mia doctor` (validates `mia.config.yaml`, required env keys, `pricing.yaml` coverage, and slot capability guards), `mia init` (writes starter configs for MIA, Claude Code, Aider, and OpenCode), `mia start` (transparent passthrough proxy on `127.0.0.1:8787`), and offline unit/conformance tests.
- **Does not work yet / unverified:** `src/ingress/server.ts` is not yet wired to the routing pipeline (`shadow`/`enforce` routing is scheduled for P6), and live provider benchmarks have not been run.
- **Cost savings:** not yet measured. Run `mia bench --mode live` to produce real numbers.

## Quickstart

Requirements: Node.js 20+ and `pnpm`.

```text
pnpm install
pnpm build
pnpm mia init
pnpm mia doctor
pnpm mia start
```

Point your coding CLI at `http://127.0.0.1:8787` (for example, `ANTHROPIC_BASE_URL=http://127.0.0.1:8787` for Claude Code, or `http://127.0.0.1:8787/v1` for OpenAI-compatible clients).

## How It Works

```text
CLI Client -> MIA Ingress (127.0.0.1:8787)
                |
                +--> [Data Plane] Byte-faithful tee & passthrough -> Paid Upstream
                |
                +--> [Control Plane, NEW_TURN only]
                       Stage 1: Redact code/secrets -> Free triage (scores only)
                       Stage 2: Pure policy engine -> Tier -> Coder/Thinker slots
```

1. **Stage 1 (Free Keys — Groq / OpenRouter / NVIDIA NIM):** Receives a redacted structural summary of the task and outputs six complexity scores, risk flags, confidence, and `needs_repo_context`. It never chooses a tier and never sees paid keys or raw source code.
2. **Stage 2 (User's Paid Keys):** A pure deterministic policy engine (`src/policy/resolve.ts`) converts the scores into a tier (`smallest` through `biggest`), selects coder/thinker model slots, and enforces hard USD budgets.

## Configuration

Copy `mia.config.example.yaml` to `mia.config.yaml` (or run `pnpm mia init`). See `schema/mia.config.schema.json` for the full schema.

```yaml
config_version: 1
mode: shadow            # shadow (default) | advise | enforce

triage:
  providers:
    - id: openrouter-llama-free
      model: meta-llama/llama-3.3-70b-instruct:free
      api_key_env: OPENROUTER_API_KEY
  rotation: round_robin
  timeout_ms: 1500
  fallback_tier: medium

slots:
  coder:
    small: claude-3-5-haiku-latest
    avg: claude-sonnet-4-20250514
    big: claude-opus-4-20250514
  thinker:
    trace: gemini-2.5-flash
    light: claude-3-7-sonnet-latest
    standard: claude-sonnet-4-20250514
    deep: o3-mini
    max: claude-opus-4-20250514

budgets:
  per_turn_usd: 0.50
  per_session_usd: 3.00
  per_day_usd: 15.00

default_model: claude-sonnet-4-20250514
```

## Commands

- `mia doctor` — Validate `mia.config.yaml`, required provider env keys, `pricing.yaml` coverage, and model capability guards.
- `mia start` — Start the local proxy strictly on `127.0.0.1:8787`.
- `mia init` — Generate `mia.config.yaml` and client configurations (`.claude/settings.json`, `.aider.conf.yml`, `opencode.json`).
- `mia report` — Print a Markdown cost and latency summary from the SQLite ledger.
- `mia bench` — Run the 30-task, 3-repo benchmark suite (`--mode baseline | mia | compare`, add `--live` for real upstream APIs).

## Limitations

- Routing pipeline is wired for same-protocol passthrough (Anthropic-to-Anthropic and OpenAI-to-OpenAI). Cross-protocol translation (e.g. OpenAI client -> Anthropic upstream) is out of scope for v0.1.
- No live benchmark measurements exist yet; fixture benchmarks are synthetic and not evidence of real-world savings.
- No browser UI in v1; all interaction is via CLI and YAML config.
- Built-in context indexing uses regex-based symbol extraction rather than native `tree-sitter` binaries.

## License

MIT. See [LICENSE](LICENSE).
