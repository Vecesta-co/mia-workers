export const TIERS = [
  'smallest',
  'small',
  'medium',
  'big',
  'biggest',
] as const;

export type Tier = (typeof TIERS)[number];

export const CODER_SLOTS = ['small', 'avg', 'big'] as const;

export type CoderSlot = (typeof CODER_SLOTS)[number];

export const THINKER_SLOTS = [
  'trace',
  'light',
  'standard',
  'deep',
  'max',
] as const;

export type ThinkerSlot = (typeof THINKER_SLOTS)[number];

export type MiaFormat = 'anthropic' | 'openai';

export interface MiaThinking {
  budget: number;
}

export interface MiaToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface MiaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: unknown;
  name?: string;
  toolCallId?: string;
}

export interface MiaRequestMeta {
  requestId?: string;
  sessionId?: string;
  turnId?: string;
  [key: string]: unknown;
}

export interface MiaRequest {
  format: MiaFormat;
  model: string;
  system?: string | unknown[];
  messages: MiaMessage[];
  tools: MiaToolDefinition[];
  stream: boolean;
  thinking: MiaThinking;
  maxTokens?: number;
  meta: MiaRequestMeta;
}

export interface MiaUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  thinking: number;
}
