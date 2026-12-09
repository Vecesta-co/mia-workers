import type {
  MiaMessage,
  MiaRequest,
  MiaToolDefinition,
  MiaUsage,
} from '../../canonical/types.js';
import type { ObservedOpenAiResponse } from './stream.js';

export function emptyOpenAiUsage(): MiaUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    thinking: 0,
  };
}

/**
 * Lossless mapping from OpenAI `finish_reason` to canonical Anthropic-aligned `stop_reason`.
 */
export function mapOpenAiFinishReasonToCanonical(
  finishReason: string | null | undefined,
): string | null {
  if (!finishReason) {
    return null;
  }
  switch (finishReason) {
    case 'stop':
      return 'end_turn';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'length':
      return 'max_tokens';
    case 'content_filter':
      return 'refusal';
    default:
      return finishReason;
  }
}

/**
 * Lossless inverse mapping from canonical `stop_reason` to OpenAI `finish_reason`.
 */
export function mapCanonicalStopReasonToOpenAi(
  stopReason: string | null | undefined,
): string | null {
  if (!stopReason) {
    return null;
  }
  switch (stopReason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'tool_use':
      return 'tool_calls';
    case 'max_tokens':
      return 'length';
    case 'refusal':
      return 'content_filter';
    default:
      return stopReason;
  }
}

export function applyOpenAiUsageFields(
  target: MiaUsage,
  usageObj: Record<string, unknown>,
): void {
  if (typeof usageObj.prompt_tokens === 'number') {
    target.input = usageObj.prompt_tokens;
  } else if (typeof usageObj.input_tokens === 'number') {
    target.input = usageObj.input_tokens;
  }

  if (typeof usageObj.completion_tokens === 'number') {
    target.output = usageObj.completion_tokens;
  } else if (typeof usageObj.output_tokens === 'number') {
    target.output = usageObj.output_tokens;
  }

  const promptDetails =
    usageObj.prompt_tokens_details && typeof usageObj.prompt_tokens_details === 'object'
      ? (usageObj.prompt_tokens_details as Record<string, unknown>)
      : null;

  if (promptDetails && typeof promptDetails.cached_tokens === 'number') {
    target.cacheRead = promptDetails.cached_tokens;
  } else if (typeof usageObj.cached_tokens === 'number') {
    target.cacheRead = usageObj.cached_tokens;
  } else if (typeof usageObj.cache_read_input_tokens === 'number') {
    target.cacheRead = usageObj.cache_read_input_tokens;
  }

  if (promptDetails && typeof promptDetails.cache_write_tokens === 'number') {
    target.cacheWrite = promptDetails.cache_write_tokens;
  } else if (typeof usageObj.cache_creation_input_tokens === 'number') {
    target.cacheWrite = usageObj.cache_creation_input_tokens;
  }

  const completionDetails =
    usageObj.completion_tokens_details &&
    typeof usageObj.completion_tokens_details === 'object'
      ? (usageObj.completion_tokens_details as Record<string, unknown>)
      : null;

  if (completionDetails && typeof completionDetails.reasoning_tokens === 'number') {
    target.thinking = completionDetails.reasoning_tokens;
  } else if (typeof usageObj.reasoning_tokens === 'number') {
    target.thinking = usageObj.reasoning_tokens;
  } else if (typeof usageObj.thinking_tokens === 'number') {
    target.thinking = usageObj.thinking_tokens;
  }
}

function mapReasoningEffortToBudget(effort: unknown): number {
  if (typeof effort !== 'string') {
    return 0;
  }
  switch (effort.toLowerCase()) {
    case 'low':
      return 1024;
    case 'medium':
      return 4096;
    case 'high':
      return 16384;
    default:
      return 0;
  }
}

/**
 * Parses a COPY of raw OpenAI /v1/chat/completions request bytes solely to extract
 * canonical MiaRequest metadata. Original bytes sent upstream are untouched.
 */
export function decodeOpenAiRequest(rawBytes: Uint8Array): MiaRequest | null {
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
    const systemParts: string[] = [];

    for (const item of rawMessages) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const msg = item as Record<string, unknown>;
      const rawRole = typeof msg.role === 'string' ? msg.role : 'user';
      const role: MiaMessage['role'] =
        rawRole === 'developer' || rawRole === 'system'
          ? 'system'
          : rawRole === 'assistant' || rawRole === 'tool' || rawRole === 'user'
            ? rawRole
            : 'user';

      if (role === 'system') {
        if (typeof msg.content === 'string') {
          systemParts.push(msg.content);
        } else if (msg.content !== undefined) {
          systemParts.push(JSON.stringify(msg.content));
        }
      }

      const canonicalMsg: MiaMessage = {
        role,
        content: msg.content ?? (Array.isArray(msg.tool_calls) ? msg.tool_calls : ''),
      };
      if (typeof msg.name === 'string') {
        canonicalMsg.name = msg.name;
      }
      if (typeof msg.tool_call_id === 'string') {
        canonicalMsg.toolCallId = msg.tool_call_id;
      }
      messages.push(canonicalMsg);
    }

    const rawTools = Array.isArray(obj.tools) ? obj.tools : [];
    const tools: MiaToolDefinition[] = [];
    for (const item of rawTools) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const tool = item as Record<string, unknown>;
      if (tool.type === 'function' && tool.function && typeof tool.function === 'object') {
        const fn = tool.function as Record<string, unknown>;
        if (typeof fn.name === 'string') {
          tools.push({
            name: fn.name,
            description:
              typeof fn.description === 'string' ? fn.description : undefined,
            inputSchema:
              fn.parameters && typeof fn.parameters === 'object'
                ? (fn.parameters as Record<string, unknown>)
                : undefined,
          });
        }
      } else if (typeof tool.name === 'string') {
        tools.push({
          name: tool.name,
          description:
            typeof tool.description === 'string' ? tool.description : undefined,
          inputSchema:
            tool.parameters && typeof tool.parameters === 'object'
              ? (tool.parameters as Record<string, unknown>)
              : undefined,
        });
      }
    }

    let thinkingBudget = mapReasoningEffortToBudget(obj.reasoning_effort);
    if (thinkingBudget === 0 && obj.thinking && typeof obj.thinking === 'object') {
      const thinkingObj = obj.thinking as Record<string, unknown>;
      if (typeof thinkingObj.budget_tokens === 'number') {
        thinkingBudget = thinkingObj.budget_tokens;
      } else if (typeof thinkingObj.budget === 'number') {
        thinkingBudget = thinkingObj.budget;
      }
    }

    const maxTokens =
      typeof obj.max_completion_tokens === 'number'
        ? obj.max_completion_tokens
        : typeof obj.max_tokens === 'number'
          ? obj.max_tokens
          : undefined;

    const meta: MiaRequest['meta'] =
      obj.metadata && typeof obj.metadata === 'object'
        ? ({ ...(obj.metadata as Record<string, unknown>) } as MiaRequest['meta'])
        : {};
    if (typeof obj.user === 'string' && !meta.clientId) {
      meta.clientId = obj.user;
    }

    return {
      format: 'openai',
      model,
      system: systemParts.length > 0 ? systemParts.join('\n') : undefined,
      messages,
      tools,
      stream: obj.stream === true,
      thinking: { budget: thinkingBudget },
      maxTokens,
      meta,
    };
  } catch {
    return null;
  }
}

export function extractOpenAiUsageFromJson(
  rawBytes: Uint8Array,
): ObservedOpenAiResponse | null {
  try {
    const text = new TextDecoder().decode(rawBytes);
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const usage = emptyOpenAiUsage();
    if (obj.usage && typeof obj.usage === 'object') {
      applyOpenAiUsageFields(usage, obj.usage as Record<string, unknown>);
    }

    let finishReason: string | null = null;
    const choices = Array.isArray(obj.choices) ? obj.choices : [];
    if (choices.length > 0 && choices[0] && typeof choices[0] === 'object') {
      const firstChoice = choices[0] as Record<string, unknown>;
      if (typeof firstChoice.finish_reason === 'string') {
        finishReason = firstChoice.finish_reason;
      }
    }

    return {
      usage,
      finishReason,
      stopReason: mapOpenAiFinishReasonToCanonical(finishReason),
      model: typeof obj.model === 'string' ? obj.model : null,
      id: typeof obj.id === 'string' ? obj.id : null,
      chunks: [],
      toolCallDeltas: [],
      textChars: 0,
      doneReceived: false,
    };
  } catch {
    return null;
  }
}
