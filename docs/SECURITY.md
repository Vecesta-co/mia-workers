# Mia Workers Security Architecture & Boundary Diagrams

*Visual reference for Mia Workers's privacy and purity boundaries. See root [SECURITY.md](../SECURITY.md) for the full disclosure policy and threat model. Part of Mia Workers — by Vansh Dhawan.*

## D5. Policy Engine Purity (Invariant I7)

Pure deterministic conversion from Stage 1 scores to tier and model slots, statically verified to contain zero `fs`, network, `process.env`, or clock calls.

```mermaid
flowchart LR
  Scores["6 Scores (0-5): scope, novelty, reasoning_depth, risk, ambiguity, context_dependency"] --> Sum["Weighted Sum: .20/.15/.25/.20/.10/.10"]
  Sum --> Overrides["Overrides: risk_flags -> confidence<0.65 -> needs_repo_context"]
  Overrides --> Tier["Tier (pure, zero I/O, mutation-tested)"]
  Tier --> Slots["Slots: coder, thinker, thinking_budget, context_cap"]
```

## D6. Redactor & Invariant I5 Boundary

Mandatory redaction boundary before any Stage 1 free triage call. Live-verified on **88 Groq calls** with **zero leakage** (`88/88` clean).

```mermaid
flowchart LR
  Input["User Prompt + Raw Code + Env Keys"] --> Redact["redactRequestToShape() (strips code, PEMs, keys, paths, conn strings)"]
  Redact --> Guard["assertNoSecretsOrRawCode() (throws & falls back on match)"]
  Guard -->|"Clean structural shape only"| Free["Free Triage Provider (Groq / OpenRouter / NVIDIA NIM)"]
  Input -. "NEVER crosses boundary (I5)" .-x Free
```

---
*Mia Workers (Model Intelligence Arbitrage) · v1.0.0-measured · MIT · By Vansh Dhawan (Vecesta.co) · 2026*
