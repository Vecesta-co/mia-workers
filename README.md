# MIA — Model Intelligence Arbitrage

MIA is a local routing proxy (`127.0.0.1:8787`) that sits between AI coding CLIs and LLM providers to score incoming tasks with free triage models and route execution to size-matched paid models.

## Measured Result

`SOURCE: live | provider: Groq | model: gpt-oss-120b | context: baseline=full, mia=all-tiers | max_tokens: 16384 | triage: openai/gpt-oss-120b (conservative) | 6 tasks | 1 repos | lever: reasoning_effort + context (single-model)`

Measured on Groq `openai/gpt-oss-120b`, `n=6`, `1` repo. **Withholding repo context on lower tiers caused a 15× escalation penalty (`+16.3%` more expensive, `+21.0%` slower); attaching context on ALL tiers flipped the result to `55.5%` lower `cost_to_completion` (`$0.01379` vs `$0.03098`) and `48.2%` lower upstream latency (`18.2s` vs `35.1s`, `190.8s` vs `216.5s` wall clock) at equal `strict_pass=5/6 (83.3%)`.** Routing cut initial execution cost `70.4%` (`$0.00917` vs `$0.03098`) even in the prior run, and `82.3%` (`$0.00548` vs `$0.03098`) with context on all tiers. Triage calibration: `60.0%` model-judged exact (`n=50`), `21.6%` fallback (`calibration timeout fix identified, not re-run (quota)`). **Enforce mode is experimental; `shadow` is the default — an evidence-based decision, not a guess.**

| arm | strict_pass | cost_to_completion | triage | exec | esc | escalations | latency_excl_throttle | wall_clock | fallback_patches |
|---|---|---|---|---|---|---|---|---|---|
| `baseline` (`high` + full context) | 5/6 (83.3%) | `$0.03098` | `$0.00000` | `$0.03098` | `$0.00000` | 0 | `35.1s` | `216.5s` | 0 |
| `mia` prior (context `big`/`biggest` only) | 5/6 (83.3%) | `$0.03604` | `$0.00105` | `$0.00917` | `$0.02582` | 5 | `42.5s` | `345.9s` | 0 |
| **`mia` Part 1 (context ALL tiers)** | **5/6 (83.3%)** | **`$0.01379`** | `$0.00161` | `$0.00548` | `$0.00670` | **2** | **`18.2s`** | **`190.8s`** | 0 |

Note on conservative bias: Triage ran on `openai/gpt-oss-120b` (preserving `20b` quota for calibration) at a `~1:1` bench ratio rather than `~1:40` real-agent amortization (evidenced by `triage_calls=1` over 6 live turns). All 5 passing tasks in Part 1 succeeded on Attempt 1 with `0` escalations; `auth-05` failed identically in all 3 arms (`[]` vs `['read']`).

## What I Learned

- **The 15× context trade-off:** Withholding ~1,024 tokens of repo context (`$0.00034`) on lower tiers saved pennies upfront and triggered retries costing `~$0.00516` each. Giving the model the right files immediately on every tier cut escalations from `5` → `2` and total cost from `$0.03604` → `$0.01379`.
- **Why measurement rigor matters:** Early benchmark runs hid real failures behind fallback patches, `max_tokens` reasoning exhaustion, skipped cost accounting on throws, and unequal context. Fixing the instruments first was the only reason the real discovery surfaced.
- **What surprised me:** Triage overhead was negligible (`$0.00161`, `11.7%` at `1:1` on `120b`). The real swing factor was never the triage model's bill—it was whether the first execution attempt had enough context to avoid escalating.

See [FINAL_EVIDENCE.md](FINAL_EVIDENCE.md) for all raw outputs and [PORTFOLIO.md](PORTFOLIO.md) for the narrative draft.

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
- `mia bench` — Run the 30-task, 3-repo benchmark suite (`--mode`, `--live`, `--context-all-tiers`, `--config`, `--db`, `--repo`, `--limit`, `-h, --help`).

## Modes

- `shadow` (default): Triage runs asynchronously off the critical path; routing is unchanged (`default_model`); ledger records `actual_cost` vs `would_have_cost`.
- `advise`: Same as `shadow`, plus response headers `X-Mia-Mode`, `X-Mia-Tier`, and `X-Mia-Suggested-Tier`.
- `enforce` (experimental): Routes `NEW_TURN` requests to tier-selected models, holds sticky tier across continuations, enables mid-turn watchdog escalation (max 2 bumps/turn), and enforces hard USD budgets.

## Limitations

- **Small single-model live sample:** `n=6`, `1` repo (`auth-api`), Groq `openai/gpt-oss-120b` only (`reasoning_effort` + context, not a multi-family frontier-vs-mini ladder).
- **Anthropic path is fixture-verified only:** No live Anthropic traffic has been recorded or replayed yet.
- **Graphify plugin contract verified against fixtures:** The real Graphify module is unconnected live.
- **Builtin context provider is regex/BM25-like:** It is not native `tree-sitter` or `ripgrep`.
- **Watchdog signal coverage varies by client:** Same-file-edit detection targets Anthropic/Claude Code tool-use shapes; OpenAI `tool_calls` degrade safely without false escalation.
- **Cross-protocol translation is out of scope:** Same-protocol passthrough only (Anthropic-to-Anthropic and OpenAI-to-OpenAI).
- **Calibration timeout fix not re-run:** `openai/gpt-oss-20b` hit `0/100 RPD` (`n=88/94` checkpointed).
- **No browser UI:** CLI and YAML config only.

## Security

- **Loopback-only bind:** `assertLoopbackHost` refuses `0.0.0.0` and all non-loopback hosts (`127.0.0.1:8787` only).
- **Mandatory Stage 1 redaction (Invariant I5):** `src/triage/redact.ts` and `assertNoSecretsOrRawCode` strip code, paths, PEM blocks, connection strings, and API keys before any free triage call.
- **Hard budgets (Invariant I6 over I1):** In `enforce` mode, reaching `per_session_usd` or `per_day_usd` returns HTTP `429` (`budget_exceeded`) rather than allowing silent overspend.
- **No telemetry:** All ledger data stays in local SQLite. See [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
