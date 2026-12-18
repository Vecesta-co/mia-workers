import { expect } from 'vitest';
import type { MiaRequest, MiaUsage } from '../../canonical/types.js';

export interface AdapterConformanceHooks {
  name: string;
  decodeRequest: (rawBytes: Uint8Array) => MiaRequest | null;
  extractJsonUsage: (rawBytes: Uint8Array) => { usage: MiaUsage; stopReason: string | null } | null;
  mapStopReasonToCanonical: (reason: string | null | undefined) => string | null;
  sampleRequestBytes: Uint8Array;
  sampleJsonResponseBytes: Uint8Array;
  expectedModel: string;
  expectedStopReason: string | null;
}

/**
 * Reusable conformance harness for community wire-format adapters built from `_template`.
 * Call inside a Vitest `describe()` block to verify decode copy, lossless stop_reason, and usage extraction.
 */
export function assertAdapterConformance(hooks: AdapterConformanceHooks): void {
  const originalCopy = new Uint8Array(hooks.sampleRequestBytes);
  const decoded = hooks.decodeRequest(hooks.sampleRequestBytes);
  expect(decoded, `${hooks.name}: decodeRequest returned null`).not.toBeNull();
  expect(decoded!.model).toBe(hooks.expectedModel);
  expect(Buffer.from(hooks.sampleRequestBytes).equals(Buffer.from(originalCopy))).toBe(true);

  const observed = hooks.extractJsonUsage(hooks.sampleJsonResponseBytes);
  expect(observed, `${hooks.name}: extractJsonUsage returned null`).not.toBeNull();
  expect(observed!.usage.input).toBeGreaterThanOrEqual(0);
  expect(observed!.usage.output).toBeGreaterThanOrEqual(0);
  expect(hooks.mapStopReasonToCanonical('stop')).toBe('end_turn');
  expect(hooks.mapStopReasonToCanonical('tool_calls')).toBe('tool_use');
  expect(hooks.mapStopReasonToCanonical('length')).toBe('max_tokens');
  expect(observed!.stopReason).toBe(hooks.expectedStopReason);
}
