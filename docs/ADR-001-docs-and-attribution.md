# ADR-001: Documentation, Attribution, and Versioning Conventions

*Architecture Decision Record establishing authorship, licensing, versioning, and honesty standards for public release. Part of Mia Workers — by Vansh Dhawan.*

- **Status:** Accepted
- **Date:** 2026-12-28
- **Author:** Vansh Dhawan (Founder, Vecesta.co)

## Context

Mia Workers is transitioning from local development and live Groq benchmarking to a public MIT open-source repository. Public readers need unambiguous attribution, license terms, and clear provenance for every performance claim.

## Decision

1. **Author attribution:** Vansh Dhawan (Founder, Vecesta.co) is credited across `AUTHORS.md`, `NOTICE`, `package.json`, `CITATION.cff`, `README.md`, `docs/`, and `site/`.
2. **License posture:** MIT license (`LICENSE`), inbound = outbound with no CLA required.
3. **Version scheme:** Package version remains `1.0.0` (semver). Git release tags carry measurement provenance (`v1.0.0-measured` for the initial valid equal-pass negative comparison + calibration checkpoint, `v1.0.0-final` for the follow-up context-all-tiers run).
4. **Honesty rule:** No unverified percentage-savings claims appear in documentation. Every published metric includes sample size (`n`), provider, model, and lever, with raw outputs committed in `*_EVIDENCE.md`.

## Consequences

- Contributors know exactly what standards apply before opening a PR.
- External reviewers can trace every claim in `README.md` and `site/` directly back to evidence files and git tags.

---
*Mia Workers (Model Intelligence Arbitrage) · v1.0.0-measured · MIT · By Vansh Dhawan (Vecesta.co) · 2026*
