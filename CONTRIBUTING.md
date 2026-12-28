# Contributing to Mia Workers

Thank you for contributing to **Mia Workers (Model Intelligence Arbitrage)**. Please read [AGENTS.md](AGENTS.md), [STATUS.md](STATUS.md), and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.

## Development Setup

```bash
pnpm install
pnpm build
pnpm test
pnpm gate:p05
```

On Windows PowerShell, the exact same four `pnpm` commands work unchanged.

## Non-Negotiable Rules

1. **No Provider SDKs:** Never add `@anthropic-ai/sdk`, `openai`, `@google/genai`, or similar SDKs. All upstream calls use raw `fetch` with byte-faithful passthrough (Invariant I2).
2. **No Middleware on `/v1/*`:** Never add compression, body-parser, or logging middleware that buffers or reserializes `/v1/*` payloads.
3. **Pure Policy (`src/policy/`):** Keep `src/policy/` free of I/O, network, `fs`, and `Date.now()` (Invariant I7).
4. **Honesty Rule:** Never add unverified benchmark or savings numbers to documentation.

## Writing Tests & Commits

- **Tests:** Add focused Vitest unit or conformance tests under `tests/` or `conformance/`. Keep live tests gated behind opt-in env vars (`MIA_LIVE_*`) so `pnpm test` runs offline.
- **Commit style:** Imperative conventional commits with scope prefix (`feat(scope): ...`, `fix(scope): ...`, `docs(scope): ...`, `chore(scope): ...`).
- **PR flow:** Fork, branch from `main`, keep changes minimal, ensure `pnpm build`, `pnpm test`, and `pnpm gate:p05` exit `0`, and fill out the PR checklist.
- **License / CLA:** No CLA is required. Contributions are MIT inbound = outbound under [LICENSE](LICENSE).

## Adding a Wire-Format Adapter

Start from `src/adapters/_template/`:
1. Copy `src/adapters/_template/` to `src/adapters/<name>/`.
2. Implement `decode.ts` (read-only copy for metadata), `stream.ts` (zero-buffer SSE/chunk observer), and `encode.ts` (pull-driven tee).
3. Add a byte-diff conformance test in `conformance/<name>.test.ts` calling `assertAdapterConformance()` from `src/adapters/_template/conformance.ts` and verifying `Buffer.compare(miaBytes, directBytes) === 0`.
4. Run `pnpm build && pnpm test`.

Need help? See [SUPPORT.md](SUPPORT.md). Security reports go privately via [SECURITY.md](SECURITY.md).

---
*Part of Mia Workers — by Vansh Dhawan (Vecesta.co)*
