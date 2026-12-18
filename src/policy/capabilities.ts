export type ProviderName = 'anthropic' | 'openai' | 'gemini' | 'unknown';

export interface ModelCapabilities {
  provider: ProviderName;
  toolCalling: boolean;
  reasoningKnob: boolean;
}

export function getProviderForModel(model: string): ProviderName {
  const lower = model.trim().toLowerCase();
  if (lower.includes('claude') || lower.includes('anthropic')) {
    return 'anthropic';
  }
  if (
    lower.includes('gpt') ||
    /^o[134](?:$|-)/.test(lower) ||
    lower.includes('openai') ||
    lower.includes('text-davinci')
  ) {
    return 'openai';
  }
  if (lower.includes('gemini') || lower.includes('google')) {
    return 'gemini';
  }
  return 'unknown';
}

export function supportsToolCalling(model: string): boolean {
  const lower = model.trim().toLowerCase();
  if (!lower) {
    return false;
  }

  // Explicit non-tool-calling models: legacy completions, early o1 variants, embeddings, audio, base reasoning
  if (
    lower.includes('text-davinci') ||
    lower.includes('davinci') ||
    lower.includes('babbage') ||
    lower.includes('curie') ||
    lower.includes('ada') ||
    lower.includes('gpt-3.5-turbo-instruct') ||
    lower.startsWith('o1-mini') ||
    lower.startsWith('o1-preview') ||
    lower.includes('text-embedding') ||
    lower.includes('whisper') ||
    lower.includes('tts')
  ) {
    return false;
  }

  // Known tool-calling model families
  return (
    lower.includes('claude-3') ||
    lower.includes('claude-4') ||
    lower.includes('claude-sonnet-4') ||
    lower.includes('claude-opus-4') ||
    lower.includes('claude-haiku-4') ||
    lower.includes('gpt-4') ||
    lower.includes('gpt-5') ||
    lower.includes('gpt-oss') ||
    lower.includes('gpt-3.5-turbo') ||
    lower === 'o1' ||
    /^o[34](?:$|-)/.test(lower) ||
    lower.includes('gemini-1.5') ||
    lower.includes('gemini-2') ||
    lower.includes('gemini-3') ||
    lower.includes('llama-3') ||
    lower.includes('qwen') ||
    lower.includes('mistral') ||
    lower.includes('deepseek-chat') ||
    lower.includes('deepseek-v3') ||
    lower.includes('command-r')
  );
}

export function supportsReasoningKnob(model: string): boolean {
  const lower = model.trim().toLowerCase();
  if (!lower) {
    return false;
  }

  // Anthropic extended thinking models (3.7+ and 4+)
  if (
    lower.includes('claude-3-7') ||
    lower.includes('claude-4') ||
    lower.includes('claude-sonnet-4') ||
    lower.includes('claude-opus-4') ||
    lower.includes('claude-haiku-4')
  ) {
    return true;
  }

  // OpenAI reasoning models (o1, o3, o4, gpt-5, gpt-oss) — gpt-4o / gpt-4o-mini do NOT expose a reasoning knob
  if (/^o[134](?:$|-)/.test(lower) || lower.includes('gpt-5') || lower.includes('gpt-oss')) {
    return true;
  }

  // Gemini thinking models (2.5+, 3+, or explicit thinking builds)
  if (
    lower.includes('gemini-2.5') ||
    lower.includes('gemini-3') ||
    lower.includes('gemini-2.0-flash-thinking')
  ) {
    return true;
  }

  // Dedicated reasoning families / tags
  if (
    lower.includes('deepseek-r1') ||
    lower.includes('deepseek-reasoner') ||
    lower.includes('qwq') ||
    lower.includes('qwen3') ||
    lower.includes('thinking') ||
    lower.includes('reasoning')
  ) {
    return true;
  }

  return false;
}

export function getModelCapabilities(model: string): ModelCapabilities {
  return {
    provider: getProviderForModel(model),
    toolCalling: supportsToolCalling(model),
    reasoningKnob: supportsReasoningKnob(model),
  };
}
