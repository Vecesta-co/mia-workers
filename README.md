# MIA — Model Intelligence Arbitrage

MIA is a local routing proxy (`127.0.0.1:8787`) that sits between AI coding CLIs and LLM providers to score incoming tasks with free triage models and route execution to size-matched paid models.

## Status

MIA `v0.2.0-rc.1` is a **release candidate** with all core modules verified locally.
- **Works today:** Byte-faithful Anthropic (`/v1/messages`, `/v1/messages/count_tokens`, `/v1/models`) and OpenAI (`/v1/chat/completions`, `/v1/models`) passthrough, `shadow` / `advise` / `enforce` pipeline routing, SQLite cost ledger + `mia report`, session stickiness (`NEW_TURN` vs `CONTINUATION`), mandatory Stage 1 redaction, pure policy engine, watchdog escalation + hard budgets, builtin/Graphify context cap & injection defense, `mia init`, and `mia doctor`.
- **Deferred (requires external keys/tools):** Live upstream benchmark numbers (`mia bench --mode live`), live Claude Code / Aider / OpenCode / free-triage provider sessions, and live Graphify plugin execution.
- **Cost savings:** not yet measured. Run `mia bench --mode live` to produce real numbers.

## Quickstart

Requirements: Node.js 20+ and `pnpm`.

**Windows (PowerShell):**
```powershell
pnpm install
pnpm build
pnpm mia init
pnpm mia doctor
pnpm mia start
```

**macOS / Linux:**
```bash
pnpm install
pnpm build
pnpm mia init
pnpm mia doctor
pnpm mia start
```

Point your coding CLI at `http://127.0.0.1:8787` (e.g. `ANTHROPIC_BASE_URL=http://127.0.0.1:8787` for Claude Code, or `http://127.0.0.1:8787/v1` for Aider / OpenCode).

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

1. **Stage 1 (Free Keys — Groq / OpenRouter / NVIDIA NIM):** Receives a redacted structural summary of the task and returns six complexity scores (`0–5`), `risk_flags`, `confidence`, and `needs_repo_context`. It never chooses a tier and never sees paid keys or raw source code.
2. **Stage 2 (User's Paid Keys):** A pure deterministic policy engine (`src/policy/resolve.ts`) converts scores into a tier (`smallest` -> `biggest`), selects coder/thinker model slots, and enforces hard USD budgets.

## Configuration

Copy `mia.config.example.yaml` to `mia.config.yaml` (or run `mia init`). See `schema/mia.config.schema.json` for the full schema.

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

- `mia doctor` — Validate `mia.config.yaml`, required env keys, `pricing.yaml` coverage, and slot capability guards.
- `mia start` — Start the proxy strictly on `127.0.0.1:8787`.
- `mia init` — Generate `mia.config.yaml`, `.claude/settings.json`, `.aider.conf.yml`, and `opencode.json`.
- `mia report` — Print a Markdown cost and latency summary from the SQLite ledger.
- `mia bench` — Run the 30-task, 3-repo benchmark harness (`--mode baseline | mia | compare`; pass `--live` for real upstream APIs).

## Modes

- `shadow` (default): Triage runs asynchronously off the critical path; routing is unchanged (`default_model`); ledger records `actual_cost` vs `would_have_cost`.
- `advise`: Same as `shadow`, plus response headers `X-Mia-Mode`, `X-Mia-Tier`, and `X-Mia-Suggested-Tier`.
- `enforce`: Routes `NEW_TURN` requests to tier-selected models, holds sticky tier across continuations, enables mid-turn watchdog escalation (max 2 bumps/turn), and enforces hard USD budgets.

## Limitations

- **Builtin context provider:** Uses a regex + BM25-like heuristic (`src/context/builtin.ts`), not native `tree-sitter` or `ripgrep` binaries.
- **Same-protocol passthrough only:** Routes Anthropic-to-Anthropic and OpenAI-to-OpenAI. Cross-protocol translation (e.g. OpenAI client -> Anthropic upstream) is out of scope for v0.1/v0.2.
- **Watchdog signal coverage:** Same-file-edit detection targets Anthropic/Claude Code tool-use shapes; OpenAI `tool_calls` degrade safely without false escalation.
- **No browser UI:** CLI and YAML config only.

## Security

- **Loopback-only bind:** `assertLoopbackHost` refuses `0.0.0.0` and all non-loopback hosts (`127.0.0.1:8787` only).
- **Mandatory Stage 1 redaction (Invariant I5):** `src/triage/redact.ts` and `assertNoSecretsOrRawCode` strip code, paths, PEM blocks, connection strings, and API keys before any free triage call.
- **Hard budgets (Invariant I6 over I1):** In `enforce` mode, reaching `per_session_usd` or `per_day_usd` returns HTTP `429` (`budget_exceeded`) rather than allowing silent overspend.
- **No telemetry:** All ledger data stays in local SQLite. See [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
