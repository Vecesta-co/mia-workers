# Changelog

All notable changes to this project will be documented in this file.

## [0.1.0-p0.5] — 2026-12-09

### Changed
- Rehabilitated repository scaffold: removed AI Studio React/Vite/Express template files and out-of-stack dependencies.
- Enforced strict loopback binding (`127.0.0.1:8787`) and refused `0.0.0.0` in `startIngressServer`.
- Removed duplicate `mapScoresToTier()` from `src/triage/score.ts` so `src/policy/resolve.ts` is the sole tier authority.
- Added error log sanitization (`sanitizeErrorForLog`) on fail-open paths in `src/core/pipeline.ts`.
- Extended `mia doctor` to verify required env keys, `pricing.yaml` coverage, and slot capability guards.
- Added `gemini-2.5-flash`, `o3-mini`, and `claude-3-7-sonnet-latest` to `pricing.yaml`.
- Added `STATUS.md`, `AGENTS.md`, `LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, and rewrote `README.md` without unverified claims.
- Fixed cross-platform Windows `tsx` invocation in `tests/config.test.ts` and replaced POSIX-only shell commands in `package.json`.
