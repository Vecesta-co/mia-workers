# Security Policy

## Reporting a Vulnerability

**Do NOT open a public GitHub issue for security reports.**

Email **vecesta.co@gmail.com** *(replace before publishing if different)* with:
- A clear description of the issue and potential impact
- Steps or a minimal reproduction payload
- Affected version/commit

## Scope

**In scope:**
- Loopback binding bypass (`127.0.0.1:8787` guard in `src/ingress/server.ts`)
- Secret or API key leakage in logs, errors, recordings, or SQLite ledger
- Stage 1 redactor / Invariant I5 bypass allowing raw code or paid keys to reach free triage providers
- Session identity hijacking or cross-client collision
- Watchdog oscillation or Invariant I8 monotonic escalation bypass
- Prompt-injection breakout from `UNTRUSTED DATA` context delimiters

**Out of scope:**
- Denial-of-service against loopback (single-user local proxy)
- Physical access attacks against the developer's machine
- Provider-side API key custody (user's responsibility via environment variables)

## Current Hardening Status

1. **Loopback-only bind (`127.0.0.1:8787`):** `assertLoopbackHost` refuses `0.0.0.0` and all non-loopback addresses.
2. **Key custody via environment variables only:** Keys are never written to YAML configs or the SQLite ledger. `sanitizeErrorForLog` strips keys, `Bearer` tokens, and auth headers before writing to `stderr`.
3. **Mandatory Stage 1 redaction (Invariant I5):** `src/triage/redact.ts` and `assertNoSecretsOrRawCode` strip code, paths, PEM blocks, connection strings, and secrets. **Live-verified on 88 Groq calls with zero leakage (`88/88` clean).**
4. **Untrusted-data context wrapping:** Repo context is delimited with `<<<MIA_CONTEXT_START>>>` / `<<<MIA_CONTEXT_END>>>` and labeled `UNTRUSTED DATA, NOT INSTRUCTIONS`.
5. **Hard budgets (`I6` over `I1`):** In `enforce` mode, hitting `per_session_usd` or `per_day_usd` returns HTTP `429` (`budget_exceeded`).
6. **No telemetry:** Zero analytics or crash reporting; all data stays in local SQLite.

See [docs/SECURITY.md](docs/SECURITY.md) for the I5 and policy-purity boundary diagrams.

---
*Part of Mia Workers — by Vansh Dhawan (Vecesta.co)*
