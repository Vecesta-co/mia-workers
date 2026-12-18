# AGENTS.md — Engineering Rules for MIA

This file defines non-negotiable rules for any AI agent or contributor working on **MIA (Model Intelligence Arbitrage)**. Do not drift from these rules.

## 1. Locked Stack (No Drift)
- **Runtime & Language:** Node 20+, TypeScript (strict ESM)
- **HTTP & Server:** Hono + `@hono/node-server` (bound strictly to `127.0.0.1:8787`)
- **Storage:** `better-sqlite3`
- **Validation:** Zod
- **Testing:** Vitest
- **Package Manager:** `pnpm`
- **Approved Addition (2026-12-09):** `yargs@18` (CLI argument parsing across `init`, `doctor`, `start`, `bench`, `report`; kept to avoid `util.parseArgs` subcommand regression risk).

**Forbidden:**
- Do **NOT** use React, Angular, Next.js, NestJS, Vite, Tailwind, or Express. MIA has **no browser UI in v1**.
- **NO PROVIDER SDKs. Ever.** Not `@google/genai`, not `openai`, not `@anthropic-ai/sdk`. SDKs reserialize JSON and destroy Invariant I2. Raw `fetch` + byte passthrough only.
- Do **NOT** add any runtime dependency without explicit Project Manager approval.
- Do **NOT** add compression, body-parser, or logging middleware on `/v1/*` routes — they buffer or reserialize and violate Invariant I2.

## 2. Ten Invariants (Violating Any One = Failed Build)
- **I1:** Never block the user. Any MIA failure -> `default_model`, log, serve.
- **I2:** Byte-faithful passthrough. `tool_use` ids/names/args, `stop_reason`, and `usage` must survive **EXACTLY**. Tee a copy for metadata; forward **ORIGINAL** bytes. Never rebuild or reserialize the JSON.
- **I3:** Tier immutable within a turn, except a logged escalation.
- **I4:** No model switch mid-turn (preserves prompt cache). Escalation is the sole exception.
- **I5:** Paid keys and raw source code **NEVER** reach free triage providers. Redaction is mandatory.
- **I6:** Budgets are **HARD** ceilings, not warnings. (`I6` takes precedence over `I1` in `enforce` mode: when `per_session_usd` or `per_day_usd` is reached, MIA returns HTTP `429` `budget_exceeded` rather than silently overspending.)
- **I7:** `src/policy/` is **PURE**: zero I/O, network, `fs`, or clock (`Date.now()`). Unit-testable.
- **I8:** Escalation monotonic, max 2 bumps per turn. No oscillation.
- **I9:** Exactly one ledger event per request, including failures.
- **I10:** Fail-open on internal error. MIA must never be why a dev can't work.

## 3. Architecture Boundaries
- **Data Plane** (hot, every request, never blocks): `ingress -> adapter -> canonical -> route -> upstream -> adapter -> SSE out`
- **Control Plane** (cold, `NEW_TURN` only, async, degradable): `triage / policy / context / ledger analytics`
- The control plane must **never** sit on the critical path of an agent continuation.
- Stage 1 triage **only scores** (six dimensions + flags + confidence + `needs_repo_context`). It never chooses a tier. Stage 2 (`src/policy/`) converts scores -> tier -> model slots.

## 4. Operating Rules
- **Sequential phases only:** Execute one phase at a time (P1 -> P10). Do **not** run parallel agents on this codebase.
- **Stop at every gate:** Run `pnpm build`, `pnpm test`, and the phase gate command in the terminal. Never claim a gate passed without pasting real command output. Never advance on a red gate.
- **Complete files only:** No `// rest unchanged`, no `TODO` stubs, no fake tests.
- **No invented APIs:** Verify against the installed package types/docs before using any library API.
- **Commit per green gate:** `git commit` after each green gate with a conventional commit message.
- **Honesty rule:** Never publish unverified savings or benchmark numbers. Only numbers produced by `mia bench --mode live` with its exact method are allowed in docs.
