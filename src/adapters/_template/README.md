# MIA Wire-Format Adapter Template

Use this starter template to add a new CLI agent wire format or provider protocol (e.g., **Pi**, **Hermes**, **openclaw**, **deepseek-harness**) in ~100 lines while guaranteeing every MIA invariant.

## Architecture Contract (Tee, Do Not Reserialize)

1. **`decode.ts` (Read-Only Request Copy + JSON Usage)**:
   - Decode a *copy* of raw incoming request bytes into `MiaRequest` (`format`, `model`, `messages`, `tools`, `stream`, `thinking`, `meta`).
   - **Invariant I2**: Never mutate, re-order JSON keys, or reserialize the original `Uint8Array` sent upstream during passthrough.
   - Export lossless `mapProviderStopReasonToCanonical` and `mapCanonicalStopReasonToProvider` helpers.
   - Extract `MiaUsage` (`input`, `output`, `cacheRead`, `cacheWrite`, `thinking`) from non-streaming JSON responses.

2. **`stream.ts` (Zero-Buffer SSE/Chunk Observer)**:
   - Read from the observer branch (`ReadableStream<Uint8Array>`) line-by-line or frame-by-frame.
   - **Never accumulate/parse partial tool-call JSON fragments**. Track chunk metadata (`index`, `id`, `name`, fragment string) directly as emitted by upstream.
   - Capture final `usage` (including cached & reasoning tokens) and stop reason.

3. **`encode.ts` (Pull-Driven Transparent Tee)**:
   - Wrap `upstreamResponse.body` using a single upstream reader driven strictly by downstream `pull()` (`highWaterMark: 1`).
   - Enqueue identical `Uint8Array` chunks to the downstream client and the observer stream in lockstep (respecting TCP/HTTP backpressure and propagating `cancel()` immediately to `AbortController`).

## Adding a New Harness in ~100 Lines

1. Copy `src/adapters/_template/` to `src/adapters/<your-adapter>/`:
   - `decode.ts` — parse your request shape and map finish/stop reasons & token fields (~40 lines).
   - `stream.ts` — observe your SSE/NDJSON frame structure without buffering tool payloads (~40 lines).
   - `encode.ts` — reuse `encodeTransparentTemplateResponse` / header filters (~20 lines).
2. Add an upstream helper in `src/upstream/<your-adapter>.ts` and mount the route in `src/ingress/server.ts`.
3. Add a byte-diff test in `conformance/<your-adapter>.test.ts`:
   - Record one real streaming session with fragmented tool calls and one non-streaming JSON turn.
   - Assert `Buffer.compare(miaResponseBytes, directUpstreamBytes) === 0`.
   - Assert `Buffer.compare(upstreamReceivedBytes, rawClientRequestBytes) === 0`.
   - Assert exact usage extraction, lossless stop-reason roundtrip, backpressure (`pulls <= 2`), and abort propagation.
4. Verify:
   ```bash
   npx vitest run conformance/
   npm run lint
   npm run build
   ```
