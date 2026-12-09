import type { MiaUsage } from '../../canonical/types.js';
import {
  applyOpenAiUsageFields,
  emptyOpenAiUsage,
  mapOpenAiFinishReasonToCanonical,
} from './decode.js';

export interface ObservedOpenAiToolCallDelta {
  index: number;
  id?: string;
  type?: string;
  functionName?: string;
  argumentsFragment?: string;
}

export interface ObservedOpenAiChunk {
  rawData: string;
  model?: string;
  finishReason: string | null;
  stopReason: string | null;
  toolCallDeltas: ObservedOpenAiToolCallDelta[];
  hasUsage: boolean;
}

export interface ObservedOpenAiResponse {
  usage: MiaUsage;
  finishReason: string | null;
  stopReason: string | null;
  model: string | null;
  id: string | null;
  chunks: ObservedOpenAiChunk[];
  toolCallDeltas: ObservedOpenAiToolCallDelta[];
  textChars: number;
  doneReceived: boolean;
}

/**
 * Observes a teed OpenAI Chat Completions SSE stream without buffering or
 * reserializing tool call argument fragments. Preserves index, id, function.name,
 * and function.arguments fragments verbatim as emitted by upstream.
 */
export async function observeOpenAiSseStream(
  observerStream: ReadableStream<Uint8Array>,
): Promise<ObservedOpenAiResponse> {
  const result: ObservedOpenAiResponse = {
    usage: emptyOpenAiUsage(),
    finishReason: null,
    stopReason: null,
    model: null,
    id: null,
    chunks: [],
    toolCallDeltas: [],
    textChars: 0,
    doneReceived: false,
  };

  const reader = observerStream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentDataLines: string[] = [];

  const flushFrame = () => {
    if (currentDataLines.length === 0) {
      return;
    }
    const rawData = currentDataLines.join('\n');
    currentDataLines = [];

    if (!rawData) {
      return;
    }
    if (rawData.trim() === '[DONE]') {
      result.doneReceived = true;
      return;
    }

    const chunkToolDeltas: ObservedOpenAiToolCallDelta[] = [];
    let chunkFinishReason: string | null = null;
    let chunkModel: string | undefined;
    let hasUsage = false;

    try {
      const parsed: unknown = JSON.parse(rawData);
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;

        if (typeof obj.id === 'string') {
          result.id = obj.id;
        }
        if (typeof obj.model === 'string') {
          result.model = obj.model;
          chunkModel = obj.model;
        }

        if (obj.usage && typeof obj.usage === 'object') {
          hasUsage = true;
          applyOpenAiUsageFields(
            result.usage,
            obj.usage as Record<string, unknown>,
          );
        }

        const choices = Array.isArray(obj.choices) ? obj.choices : [];
        for (const choice of choices) {
          if (!choice || typeof choice !== 'object') {
            continue;
          }
          const c = choice as Record<string, unknown>;
          if (typeof c.finish_reason === 'string') {
            chunkFinishReason = c.finish_reason;
            result.finishReason = c.finish_reason;
            result.stopReason = mapOpenAiFinishReasonToCanonical(
              c.finish_reason,
            );
          }

          const delta =
            c.delta && typeof c.delta === 'object'
              ? (c.delta as Record<string, unknown>)
              : null;
          if (!delta) {
            continue;
          }

          if (typeof delta.content === 'string') {
            result.textChars += delta.content.length;
          }

          if (Array.isArray(delta.tool_calls)) {
            for (const rawTc of delta.tool_calls) {
              if (!rawTc || typeof rawTc !== 'object') {
                continue;
              }
              const tc = rawTc as Record<string, unknown>;
              const fn =
                tc.function && typeof tc.function === 'object'
                  ? (tc.function as Record<string, unknown>)
                  : null;

              const deltaEntry: ObservedOpenAiToolCallDelta = {
                index: typeof tc.index === 'number' ? tc.index : 0,
                ...(typeof tc.id === 'string' ? { id: tc.id } : {}),
                ...(typeof tc.type === 'string' ? { type: tc.type } : {}),
                ...(fn && typeof fn.name === 'string'
                  ? { functionName: fn.name }
                  : {}),
                ...(fn && typeof fn.arguments === 'string'
                  ? { argumentsFragment: fn.arguments }
                  : {}),
              };
              chunkToolDeltas.push(deltaEntry);
              result.toolCallDeltas.push(deltaEntry);
            }
          }
        }
      }
    } catch {
      // Ignore malformed/partial non-JSON lines without interrupting passthrough
    }

    result.chunks.push({
      rawData,
      model: chunkModel,
      finishReason: chunkFinishReason,
      stopReason: mapOpenAiFinishReasonToCanonical(chunkFinishReason),
      toolCallDeltas: chunkToolDeltas,
      hasUsage,
    });
  };

  const processChunk = (text: string) => {
    buffer += text;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (line === '') {
        flushFrame();
      } else if (line.startsWith('data:')) {
        currentDataLines.push(line.slice(5).trimStart());
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        processChunk(decoder.decode(value, { stream: true }));
      }
    }
    const remaining = decoder.decode();
    if (remaining.length > 0) {
      processChunk(remaining);
    }
    if (buffer.startsWith('data:')) {
      currentDataLines.push(buffer.slice(5).trimStart());
    }
    flushFrame();
  } catch {
    // Aborted upstream/client stream; return metadata collected so far
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore
    }
  }

  return result;
}
