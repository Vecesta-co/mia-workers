# MIA — Model Intelligence Arbitrage

MIA is a local routing proxy (`127.0.0.1:8787`) that sits between AI coding CLIs and LLM providers to score incoming tasks with free triage models and route execution to size-matched paid models.

## Status

MIA `v1.0.0` (Phase L3) is live-verified on **Groq** (`openai/gpt-oss-20b` and `openai/gpt-oss-120b`). Default mode is **`shadow`** (routing unchanged, zero risk); **`enforce`** is experimental pending full 94-item calibration and a non-fallback `baseline` run with higher `max_tokens`.

- **Works today (live-verified on Groq):**
  - OpenAI-compatible passthrough (`/v1/chat/completions`, `/v1/models`) with 4-leg binary-safe byte fidelity (6-turn live task with `tool_calls`, `triage_calls=1`, I9 `6/6`, exact token reconciliation `tok_in=951/951`, `tok_out=104/104`).
  - Stage 1 free triage on Groq `openai/gpt-oss-20b` (`641.7ms`, I5 live outbound payload verified clean).
  - Real `shadow` savings calculation (`actual_usd` vs `would_have_cost`).
  - Escalation-aware live 15-task Groq benchmark (`mia bench --mode live`, see below).
- **Verified locally (fixtures/mocks):**
  - Anthropic passthrough (`/v1/messages`, `/v1/messages/count_tokens`, `/v1/models`), 12-case conformance matrix, 4-leg recording.
  - Session identity (10k LRU stress), pure policy engine (22 golden cases + I7 static zero-I/O gate), watchdog escalation & 1,000-turn chaos suite, hard budgets (I6), context cap & prompt-injection defense, `GraphifyContextProvider` fallback contract, `mia init`, and `mia doctor`.
- **Deferred / Open:**
  - Full 94-item live calibration hit Groq's free-tier daily cap (`100 RPD` on `openai/gpt-oss-20b`; 10 scored in initial run, 8/10 exact on `smallest`, 0 malformed JSON, 0 `big/biggest -> smallest`, 94/94 I5 clean).
  - Live Anthropic / Claude Code traffic and live Aider / OpenCode UI runs.
  - Live Graphify plugin execution.

## Measured Live Benchmark (Groq Only — L4 Strict & Paced)

`SOURCE: live | provider: Groq | model: gpt-oss-120b | max_tokens: 8192 | triage: openai/gpt-oss-120b | 4 tasks | 1 repos | lever: reasoning_effort + context (single-model)`

| mode | strict_pass | patched_pass (diag) | cost_to_completion | triage_cost | exec_cost | esc_cost | latency_excl_throttle | wall_clock | escalations | fallback_patches |
|---|---|---|---|---|---|---|---|---|---|---|
| `baseline` | 0/4 (0.0%) | 2/4 (50.0%) | `$0.00527` | `$0.00000` | `$0.00527` | `$0.00000` | `12.0s` | `145.0s` | 0 | 2 |
| `mia` | 1/4 (25.0%) | 4/4 (100.0%) | `$0.00487` | `$0.00105` | `$0.00293` | `$0.00089` | `11.6s` | `126.5s` | 2 | 3 |

**No savings headline is claimed:** strict pass rates differ (`1/4` vs `0/4`), and quota capped this run at 4 tasks (`16 RPD` remaining on `openai/gpt-oss-120b`).
- **Diagnostic (L4 Step A):** Confirmed **H1** (token exhaustion in L3 at `max_tokens: 1536`, not prompt format). At `max_tokens: 16384`, `gpt-oss-120b` emitted a clean `=== FILE: src/auth.ts ===` block (`completion_tokens=3999`, `reasoning_tokens=3439`).
- **Strict vs patched:** Only unpatched, format-valid, verified outputs count toward `strict_pass`. `auth-02` (`big` tier with repo context) was the sole strict pass.
- **Cost split & ratio note:** On this run `triage_overhead_share` was `21.6%` (`triage_model=openai/gpt-oss-120b`) because the bench `triage:execution` ratio is `~1:1`. Real agent usage is `~1:40` (evidenced by `triage_calls=1` over 6 live turns).
- **Latency finding:** Per-task upstream latency excluding throttle wait was slightly faster for `mia` (`11.6s` vs `12.0s`); under Groq free-tier TPM pacing (`6,000 TPM`), both arms spent ~2 minutes waiting on the rate limit (`126.5s` vs `145.0s`).
- **Known L4 harness caveat:** Two failed baseline tasks (`auth-02`, `auth-03`) recorded `$0.00000` because `verify()` threw before cost accounting ran, so baseline's actual cost was higher than `$0.00527`.

See [L4_EVIDENCE.md](L4_EVIDENCE.md) for full raw output and per-task breakdowns.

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
- `mia calibrate` — Run Stage 1 triage calibration against a human-reviewed dataset (`--input`, `--output`, `--model`, `--split`, `--delay-ms`, `--live`).
- `mia bench` — Run the 30-task, 3-repo benchmark suite:
  - `--mode` — `baseline | mia | compare | live` (default: `mia`; `--mode live` is an alias for `--mode compare --live`)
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
- **Single-model Groq lever & sample size:** Live benchmark runs used `openai/gpt-oss-120b` only (`reasoning_effort` + context, not a multi-family coder ladder) with sample size `n=4` (`1` repo) in L4 under Groq's `100 RPD` / `8,000 TPM` free-tier cap.
- **No browser UI:** CLI and YAML config only.

## Security

- **Loopback-only bind:** `assertLoopbackHost` refuses `0.0.0.0` and all non-loopback hosts (`127.0.0.1:8787` only).
- **Mandatory Stage 1 redaction (Invariant I5):** `src/triage/redact.ts` and `assertNoSecretsOrRawCode` strip code, paths, PEM blocks, connection strings, and API keys before any free triage call.
- **Hard budgets (Invariant I6 over I1):** In `enforce` mode, reaching `per_session_usd` or `per_day_usd` returns HTTP `429` (`budget_exceeded`) rather than allowing silent overspend.
- **No telemetry:** All ledger data stays in local SQLite. See [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
