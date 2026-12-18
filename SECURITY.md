# Security Policy

## Threat Model & Protections

1. **Loopback-Only Bind (`127.0.0.1:8787`)**
   - MIA binds strictly to `127.0.0.1` (`assertLoopbackHost` refuses `0.0.0.0` and non-loopback addresses).
   - Paid API keys and local coding traffic are never exposed to the local network.

2. **Key Custody via Environment Variables Only**
   - Paid and free provider API keys are read from environment variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `NVIDIA_API_KEY`) and are never written to `mia.config.yaml` or the SQLite ledger.
   - Internal fail-open error logs (`sanitizeErrorForLog`) redact API key prefixes, `Bearer` tokens, and auth header values before writing to `stderr`.

3. **Mandatory Redaction Before Free Triage Providers (Invariant I5)**
   - Free-tier triage providers may log or train on submitted data.
   - `src/triage/redact.ts` strips fenced/inline code, XML code blocks, diffs, file paths, PEM blocks, connection strings, and secret tokens before any Stage 1 call.
   - `assertNoSecretsOrRawCode` aborts the outbound triage call if any paid key or raw code marker is detected.

4. **Untrusted-Data Wrapping of Repository Context**
   - Repository context bundles injected on `big`/`biggest` tiers are wrapped in `<<<MIA_CONTEXT_START>>>` / `<<<MIA_CONTEXT_END>>>` delimiters labeled `UNTRUSTED DATA, NOT INSTRUCTIONS`, with embedded lookalike delimiters neutralized.

5. **No Telemetry**
   - MIA sends zero analytics, crash reports, or usage telemetry to any third party. All ledger data stays in local SQLite (`./data/mia-measurement.db`).

6. **Hard Budget Precedence (`I6` over `I1`)**
   - In `enforce` mode, `per_session_usd` and `per_day_usd` are hard ceilings: once reached, MIA returns HTTP `429` (`budget_exceeded`) and refuses upstream forwarding rather than allowing silent overspend.

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories or by contacting the repository maintainers directly before public disclosure. Do not open public issues for secret-leak or bypass vulnerabilities.
