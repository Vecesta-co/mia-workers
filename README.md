# MIA — Model Intelligence Arbitrage

MIA is a local routing proxy (`127.0.0.1:8787`) that sits between AI coding CLIs and LLM providers to score incoming tasks with free triage models and route execution to size-matched paid models.

## Status

MIA `v1.0.0` is **closed and measured** on **Groq** (`openai/gpt-oss-120b` and `openai/gpt-oss-20b`). Default mode is **`shadow`** (routing unchanged, zero risk); **`enforce`** is experimental.

`SOURCE: live | provider: Groq | model: gpt-oss-120b | context: baseline=full, mia=tier | max_tokens: 16384 | triage: openai/gpt-oss-120b (conservative) | 6 tasks | 1 repos | lever: reasoning_effort + context (single-model)`

- **Measured headline (`n=6`, `1` repo, Groq `openai/gpt-oss-120b`, single-model `reasoning_effort` + context lever, equal `strict_pass=5/6`):** **No savings.** At equal strict pass rate (`5/6 = 83.3%` on both arms), MIA's `cost_to_completion` was **`$0.03604` vs baseline `$0.03098` (`+$0.00506`, `+16.3%` more expensive)** and **`42.5s` vs `35.1s` (`+7.4s`, `+21.0%` slower excluding throttle; `345.9s` vs `216.5s` wall clock)**. Initial execution was cheaper (`$0.00917` vs `$0.03098`), and triage on `120b` was `$0.00105` (`2.9%` share, inflating cost conservatively vs `20b`), but **5 escalations (`$0.02582`, `71.6%` of MIA cost)** outweighed the initial savings.
- **Live calibration (`n=88/94` checkpointed, Groq `openai/gpt-oss-20b`):** Model-judged exact agreement **`60.0%` (`n=50`, below the `80%` gate)**, overall within-one `90.9%`, `0` `big`/`biggest`→`smallest`, `88/88` I5 outbound clean, fallback rate `21.6%` (above `5%`), `p50=510ms` / `p95=9887ms`.
- **Works today (live-verified on Groq):** Byte-faithful OpenAI-compatible passthrough (`/v1/chat/completions`, `/v1/models`, 6 turns, 4-leg binary-safe, `triage_calls=1`, I9 `6/6`, exact token reconciliation `951/951` in and `104/104` out), Stage 1 redaction & I5 live outbound guard, SQLite cost ledger, and `mia report`.
- **Verified locally (fixtures/mocks):** Anthropic passthrough, session identity (10k LRU), pure policy engine (22 golden cases + I7 zero-I/O gate), watchdog escalation & 1,000-turn chaos suite, hard budgets (I6), context cap & prompt-injection defense, `GraphifyContextProvider` fallback contract, `mia init`, and `mia doctor`.

See [CLOSE_EVIDENCE.md](CLOSE_EVIDENCE.md) for all raw outputs and per-task breakdowns.

## Quickstart

Requirements: Node.js 20+ and `pnpm`.

**Windows (PowerShell):**
```powershell
pnpm install
pnpm build
pnpm mia init
$env:GROQ_API_KEY="your-groq-key"
pnpm mia doctor --config mia.config.groq.example.yaml
pnpm mia start --config mia.config.groq.example.yaml
```

**macOS / Linux:**
```bash
pnpm install
pnpm build
pnpm mia init
export GROQ_API_KEY="your-groq-key"
pnpm mia doctor --config mia.config.groq.example.yaml
pnpm mia start --config mia.config.groq.example.yaml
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

Copy `mia.config.example.yaml` (or `mia.config.groq.example.yaml`) to `mia.config.yaml`, or run `mia init`. See `schema/mia.config.schema.json` for the full schema.

```yaml
config_version: 1
mode: shadow            # shadow (default) | advise | enforce (experimental)

triage:
  providers:
    - id: groq-gpt-oss-20b
      model: openai/gpt-oss-20b
      api_key_env: GROQ_API_KEY
  rotation: round_robin
  timeout_ms: 1500
  fallback_tier: medium

slots:
  coder:
    small: openai/gpt-oss-20b
    avg: openai/gpt-oss-120b
    big: openai/gpt-oss-120b
  thinker:
    trace: openai/gpt-oss-20b
    light: openai/gpt-oss-20b
    standard: openai/gpt-oss-20b
    deep: openai/gpt-oss-120b
    max: openai/gpt-oss-120b

budgets:
  per_turn_usd: 0.50
  per_session_usd: 3.00
  per_day_usd: 15.00

default_model: openai/gpt-oss-120b
```

## Commands

- `mia doctor` — Validate config, required env keys, `pricing.yaml` coverage, and slot capability guards.
- `mia start` — Start the proxy strictly on `127.0.0.1:8787`.
- `mia init` — Generate `mia.config.yaml`, `.claude/settings.json`, `.aider.conf.yml`, and `opencode.json`.
- `mia report` — Print a Markdown cost and latency summary from the SQLite ledger.
- `mia calibrate` — Run Stage 1 triage calibration against a human-reviewed dataset (`--input`, `--output`, `--model`, `--split`, `--delay-ms`, `--live`, `--resume`).
- `mia bench` — Run the 30-task, 3-repo benchmark suite:
  - `--mode` — `baseline | mia | compare | live | fixture` (default: `mia`)
  - `--live` — Use live upstream provider APIs instead of fixture replay (default: `false`)
  - `--config` — Path to MIA YAML configuration file (default: `mia.config.yaml`)
  - `--db` — Path to SQLite measurement ledger database (default: `./data/mia-measurement.db`)
  - `--repo` — Filter tasks to a single repo (`auth-api | billing-ledger | cli-parser`)
  - `--limit` — Limit number of tasks executed
  - `-h, --help` — Show help

## Modes

- `shadow` (default): Triage runs asynchronously off the critical path; routing is unchanged (`default_model`); ledger records `actual_cost` vs `would_have_cost`.
- `advise`: Same as `shadow`, plus response headers `X-Mia-Mode`, `X-Mia-Tier`, and `X-Mia-Suggested-Tier`.
- `enforce` (experimental): Routes `NEW_TURN` requests to tier-selected models, holds sticky tier across continuations, enables mid-turn watchdog escalation (max 2 bumps/turn), and enforces hard USD budgets.

## Limitations

- **Anthropic path is fixture-verified only:** No live Anthropic traffic has been recorded or replayed yet.
- **Graphify plugin contract verified against fixtures:** The real Graphify module is unconnected live.
- **Builtin context provider is regex/BM25-like:** It is not native `tree-sitter` or `ripgrep`.
- **Watchdog signal coverage varies by client:** Same-file-edit detection targets Anthropic/Claude Code tool-use shapes; OpenAI `tool_calls` degrade safely without false escalation.
- **Cross-protocol translation is out of scope:** Same-protocol passthrough only (Anthropic-to-Anthropic and OpenAI-to-OpenAI).
- **Single-model Groq lever & sample sizes:** Live comparison used `openai/gpt-oss-120b` only (`n=6`, `1` repo); calibration completed `n=88/94` (`n=50` model-judged) on `openai/gpt-oss-20b`.
- **Triage amortization ratio:** Bench `triage:execution` ratio is `~1:1` vs `~1:40` in real agent loops (evidenced by `triage_calls=1` over 6 live turns).
- **No browser UI:** CLI and YAML config only.

## Security

- **Loopback-only bind:** `assertLoopbackHost` refuses `0.0.0.0` and all non-loopback hosts (`127.0.0.1:8787` only).
- **Mandatory Stage 1 redaction (Invariant I5):** `src/triage/redact.ts` and `assertNoSecretsOrRawCode` strip code, paths, PEM blocks, connection strings, and API keys before any free triage call.
- **Hard budgets (Invariant I6 over I1):** In `enforce` mode, reaching `per_session_usd` or `per_day_usd` returns HTTP `429` (`budget_exceeded`) rather than allowing silent overspend.
- **No telemetry:** All ledger data stays in local SQLite. See [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
