import type {
  MiaMessage,
  MiaRequest,
  MiaToolDefinition,
  MiaUsage,
} from '../../canonical/types.js';

export type AnthropicSseEventType =
  | 'message_start'
  | 'content_block_start'
  | 'content_block_delta'
  | 'content_block_stop'
  | 'message_delta'
  | 'message_stop'
  | 'ping';

export type AnthropicDeltaType =
  | 'text_delta'
  | 'input_json_delta'
  | 'thinking_delta';

export interface ObservedSseEvent {
  event: string;
  deltaType?: string;
  rawData: string;
}

export interface ObservedAnthropicResponse {
  usage: MiaUsage;
  stopReason: string | null;
  model: string | null;
  messageId: string | null;
  events: ObservedSseEvent[];
  blockTypes: Record<number, string>;
  thinkingChars: number;
  textChars: number;
  toolInputJsonChunks: number;
}

export function emptyMiaUsage(): MiaUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    thinking: 0,
  };
}

/**
 * Parses a COPY of raw request bytes solely to extract canonical MiaRequest metadata.
 * Never mutates or reserializes the original bytes sent upstream.
 */
export function decodeAnthropicRequest(rawBytes: Uint8Array): MiaRequest | null {
  try {
    const text = new TextDecoder().decode(rawBytes);
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    const obj = parsed as Record<string, unknown>;
    const model = typeof obj.model === 'string' ? obj.model : 'unknown';

    const rawMessages = Array.isArray(obj.messages) ? obj.messages : [];
    const messages: MiaMessage[] = [];
    for (const item of rawMessages) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const msg = item as Record<string, unknown>;
      const role =
        msg.role === 'user' ||
        msg.role === 'assistant' ||
        msg.role === 'system' ||
        msg.role === 'tool'
          ? msg.role
          : 'user';
      messages.push({
        role,
        content: msg.content,
      });
    }

    const rawTools = Array.isArray(obj.tools) ? obj.tools : [];
    const tools: MiaToolDefinition[] = [];
    for (const item of rawTools) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const tool = item as Record<string, unknown>;
      if (typeof tool.name === 'string') {
        tools.push({
          name: tool.name,
          description:
            typeof tool.description === 'string' ? tool.description : undefined,
          inputSchema:
            tool.input_schema && typeof tool.input_schema === 'object'
              ? (tool.input_schema as Record<string, unknown>)
              : undefined,
        });
      }
    }

    let thinkingBudget = 0;
    if (obj.thinking && typeof obj.thinking === 'object') {
      const thinkingObj = obj.thinking as Record<string, unknown>;
      if (typeof thinkingObj.budget_tokens === 'number') {
        thinkingBudget = thinkingObj.budget_tokens;
      } else if (typeof thinkingObj.budget === 'number') {
        thinkingBudget = thinkingObj.budget;
      }
    }

    const meta =
      obj.metadata && typeof obj.metadata === 'object'
        ? ({ ...(obj.metadata as Record<string, unknown>) } as MiaRequest['meta'])
        : {};

    return {
      format: 'anthropic',
      model,
      system:
        typeof obj.system === 'string' || Array.isArray(obj.system)
          ? obj.system
          : undefined,
      messages,
      tools,
      stream: obj.stream === true,
      thinking: { budget: thinkingBudget },
      maxTokens:
        typeof obj.max_tokens === 'number' ? obj.max_tokens : undefined,
      meta,
    };
  } catch {
    return null;
  }
}

function applyUsageFields(
  target: MiaUsage,
  usageObj: Record<string, unknown>,
): void {
  if (typeof usageObj.input_tokens === 'number') {
    target.input = usageObj.input_tokens;
  }
  if (typeof usageObj.output_tokens === 'number') {
    target.output = usageObj.output_tokens;
  }
  if (typeof usageObj.cache_read_input_tokens === 'number') {
    target.cacheRead = usageObj.cache_read_input_tokens;
  }
  if (typeof usageObj.cache_creation_input_tokens === 'number') {
    target.cacheWrite = usageObj.cache_creation_input_tokens;
  }
  if (typeof usageObj.thinking_tokens === 'number') {
    target.thinking = usageObj.thinking_tokens;
  }
}

export function extractAnthropicUsageFromJson(
  rawBytes: Uint8Array,
): ObservedAnthropicResponse | null {
  try {
    const text = new TextDecoder().decode(rawBytes);
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const usage = emptyMiaUsage();
    if (obj.usage && typeof obj.usage === 'object') {
      applyUsageFields(usage, obj.usage as Record<string, unknown>);
    }
    return {
      usage,
      stopReason:
        typeof obj.stop_reason === 'string' ? obj.stop_reason : null,
      model: typeof obj.model === 'string' ? obj.model : null,
      messageId: typeof obj.id === 'string' ? obj.id : null,
      events: [],
      blockTypes: {},
      thinkingChars: 0,
      textChars: 0,
      toolInputJsonChunks: 0,
    };
  } catch {
    return null;
  }
}

export async function observeAnthropicSseStream(
  observerStream: ReadableStream<Uint8Array>,
): Promise<ObservedAnthropicResponse> {
  const result: ObservedAnthropicResponse = {
    usage: emptyMiaUsage(),
    stopReason: null,
    model: null,
    messageId: null,
    events: [],
    blockTypes: {},
    thinkingChars: 0,
    textChars: 0,
    toolInputJsonChunks: 0,
  };

  const reader = observerStream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEventName = '';
  let currentDataLines: string[] = [];

  const flushFrame = () => {
    if (currentDataLines.length === 0 && currentEventName === '') {
      return;
    }
    const rawData = currentDataLines.join('\n');
    const eventName = currentEventName || 'message';
    currentEventName = '';
    currentDataLines = [];

    if (!rawData) {
      return;
    }

    let deltaType: string | undefined;
    try {
      const parsed: unknown = JSON.parse(rawData);
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        const effectiveType =
          typeof obj.type === 'string' ? obj.type : eventName;

        if (effectiveType === 'message_start') {
          const msg = obj.message as Record<string, unknown> | undefined;
          if (msg && typeof msg === 'object') {
            if (typeof msg.id === 'string') {
              result.messageId = msg.id;
            }
            if (typeof msg.model === 'string') {
              result.model = msg.model;
            }
            if (msg.usage && typeof msg.usage === 'object') {
              applyUsageFields(
                result.usage,
                msg.usage as Record<string, unknown>,
              );
            }
          }
        } else if (effectiveType === 'content_block_start') {
          const idx = typeof obj.index === 'number' ? obj.index : -1;
          const block = obj.content_block as Record<string, unknown> | undefined;
          if (idx >= 0 && block && typeof block.type === 'string') {
            result.blockTypes[idx] = block.type;
          }
        } else if (effectiveType === 'content_block_delta') {
          const delta = obj.delta as Record<string, unknown> | undefined;
          if (delta && typeof delta.type === 'string') {
            deltaType = delta.type;
            if (
              delta.type === 'text_delta' &&
              typeof delta.text === 'string'
            ) {
              result.textChars += delta.text.length;
            } else if (
              delta.type === 'thinking_delta' &&
              typeof delta.thinking === 'string'
            ) {
              result.thinkingChars += delta.thinking.length;
            } else if (delta.type === 'input_json_delta') {
              // Never buffer or reparse partial tool JSON — count chunks only.
              result.toolInputJsonChunks += 1;
            }
          }
        } else if (effectiveType === 'message_delta') {
          const delta = obj.delta as Record<string, unknown> | undefined;
          if (delta && typeof delta.stop_reason === 'string') {
            result.stopReason = delta.stop_reason;
          }
          if (obj.usage && typeof obj.usage === 'object') {
            applyUsageFields(
              result.usage,
              obj.usage as Record<string, unknown>,
            );
          }
        }
      }
    } catch {
      // Non-JSON SSE payload; keep event record without failing stream observation
    }

    result.events.push({
      event: eventName,
      deltaType,
      rawData,
    });
  };

  const processChunk = (text: string) => {
    buffer += text;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (line === '') {
        flushFrame();
      } else if (line.startsWith('event:')) {
        currentEventName = line.slice(6).trim();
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
    if (buffer.length > 0) {
      if (buffer.startsWith('event:')) {
        currentEventName = buffer.slice(6).trim();
      } else if (buffer.startsWith('data:')) {
        currentDataLines.push(buffer.slice(5).trimStart());
      }
    }
    flushFrame();
  } catch {
    // Upstream or client aborted; return observed metadata collected so far
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release failures
    }
  }

  return result;
}
