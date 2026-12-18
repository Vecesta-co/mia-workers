# Contributing to MIA

Thank you for contributing to MIA (Model Intelligence Arbitrage). Please read `AGENTS.md` and `STATUS.md` before opening a pull request.

## Development Setup

```text
pnpm install
pnpm build
pnpm test
```

## Non-Negotiable Rules

1. **No Provider SDKs:** Never add `@anthropic-ai/sdk`, `openai`, `@google/genai`, or similar SDKs. All upstream calls use raw `fetch` with byte-faithful passthrough (Invariant I2).
2. **No Middleware on `/v1/*`:** Never add compression, body-parser, or logging middleware that buffers or reserializes `/v1/*` payloads.
3. **Pure Policy (`src/policy/`):** Keep `src/policy/` free of I/O, network, `fs`, and `Date.now()` (Invariant I7).
4. **Honesty Rule:** Never add unverified benchmark or savings numbers to documentation.

## Adding a Wire-Format Adapter

Start from `src/adapters/_template/` and follow `src/adapters/_template/README.md`:
1. Copy `src/adapters/_template/` to `src/adapters/<name>/`.
2. Implement `decode.ts` (read-only copy for metadata), `stream.ts` (zero-buffer SSE/chunk observer), and `encode.ts` (pull-driven tee).
3. Add a byte-diff conformance test in `conformance/<name>.test.ts` calling `assertAdapterConformance()` from `src/adapters/_template/conformance.ts` and verifying `Buffer.compare(miaBytes, directBytes) === 0`.
4. Run `pnpm build && pnpm test`.
