import type { MiaRequest, MiaUsage } from '../../canonical/types.js';
import type { ObservedTemplateResponse } from './stream.js';

export function emptyTemplateUsage(): MiaUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 };
}

export function mapTemplateStopReasonToCanonical(
  reason: string | null | undefined,
): string | null {
  if (!reason) return null;
  if (reason === 'stop') return 'end_turn';
  if (reason === 'tool_calls') return 'tool_use';
  if (reason === 'length') return 'max_tokens';
  return reason;
}

export function decodeTemplateRequest(
  rawBytes: Uint8Array,
): MiaRequest | null {
  try {
    const obj = JSON.parse(new TextDecoder().decode(rawBytes)) as Record<
      string,
      unknown
    >;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return null;
    }
    return {
      format: 'openai',
      model: typeof obj.model === 'string' ? obj.model : 'unknown',
      messages: Array.isArray(obj.messages) ? (obj.messages as MiaRequest['messages']) : [],
      tools: [],
      stream: obj.stream === true,
      thinking: { budget: 0 },
      maxTokens: typeof obj.max_tokens === 'number' ? obj.max_tokens : undefined,
      meta: {},
    };
  } catch {
    return null;
  }
}

export function extractTemplateUsageFromJson(
  rawBytes: Uint8Array,
): ObservedTemplateResponse | null {
  try {
    const obj = JSON.parse(new TextDecoder().decode(rawBytes)) as Record<
      string,
      unknown
    >;
    if (!obj || typeof obj !== 'object') return null;
    const usage = emptyTemplateUsage();
    if (obj.usage && typeof obj.usage === 'object') {
      const u = obj.usage as Record<string, unknown>;
      if (typeof u.prompt_tokens === 'number') usage.input = u.prompt_tokens;
      if (typeof u.completion_tokens === 'number') usage.output = u.completion_tokens;
    }
    return {
      usage,
      stopReason: null,
      chunks: 0,
    };
  } catch {
    return null;
  }
}
