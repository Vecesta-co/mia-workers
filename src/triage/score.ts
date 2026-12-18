import { z } from 'zod';
import type { MiaRequest, Tier } from '../canonical/types.js';
import type { FreeProviderKeypool, FreeProviderKind } from './keypool.js';
import { buildTriageMessages } from './prompt.js';
import {
  assertNoSecretsOrRawCode,
  redactRequestToShape,
  type TriageWorkShape,
} from './redact.js';

export const DEFAULT_TRIAGE_TIMEOUT_MS = 1500;

export const TriageDimensionsSchema = z
  .object({
    elaboration: z.string().min(1).max(400),
    scores: z
      .object({
        scope: z.number().min(0).max(5),
        novelty: z.number().min(0).max(5),
        reasoning_depth: z.number().min(0).max(5),
        risk: z.number().min(0).max(5),
        ambiguity: z.number().min(0).max(5),
        context_dependency: z.number().min(0).max(5),
      })
      .strict(),
    risk_flags: z.array(z.string()),
    confidence: z.number().min(0).max(1),
    needs_repo_context: z.boolean(),
  })
  .strict();

export type TriageDimensions = z.infer<typeof TriageDimensionsSchema>;

export interface TriageScoreResult {
  tier: Tier | null;
  usedFallback: boolean;
  reason: string;
  provider?: FreeProviderKind;
  keyId?: string;
  dimensions: TriageDimensions | null;
  shape: TriageWorkShape;
  attempts: number;
}

export interface ScoreTriageOptions {
  keypool: FreeProviderKeypool;
  fallbackTier?: Tier;
  timeoutMs?: number;
  paidSecretsForGuard?: Array<string | undefined>;
  fetchFn?: typeof fetch;
}

function stripOptionalFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }
  return trimmed;
}

async function callFreeProviderOnce(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ReturnType<typeof buildTriageMessages>;
  timeoutMs: number;
  paidSecrets: Array<string | undefined>;
  fetchImpl: typeof fetch;
}): Promise<
  | { ok: true; dimensions: TriageDimensions }
  | { ok: false; kind: 'http' | 'malformed' | 'timeout' | 'guard'; status?: number }
> {
  const payload: Record<string, unknown> = {
    model: params.model,
    temperature: 0,
    max_tokens: 1024,
    response_format: { type: 'json_object' },
    messages: params.messages,
  };
  if (params.model.toLowerCase().includes('gpt-oss')) {
    payload.reasoning_effort = 'low';
  }

  const bodyText = JSON.stringify(payload);
  try {
    // MANDATORY Invariant I5 guard before any outbound network call
    assertNoSecretsOrRawCode(bodyText, params.paidSecrets);
  } catch {
    return { ok: false, kind: 'guard' };
  }

  let res: Response;
  try {
    res = await params.fetchImpl(`${params.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: bodyText,
      signal: AbortSignal.timeout(params.timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      return { ok: false, kind: 'timeout' };
    }
    return { ok: false, kind: 'http' };
  }

  if (!res.ok) {
    return { ok: false, kind: 'http', status: res.status };
  }

  try {
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim() === '') {
      return { ok: false, kind: 'malformed' };
    }
    const parsed: unknown = JSON.parse(stripOptionalFences(content));
    const validated = TriageDimensionsSchema.safeParse(parsed);
    if (!validated.success) {
      return { ok: false, kind: 'malformed' };
    }
    return { ok: true, dimensions: validated.data };
  } catch {
    return { ok: false, kind: 'malformed' };
  }
}

/**
 * Runs Stage 1 free-provider triage.
 * Never throws (Invariant I1): falls back immediately to fallbackTier on key exhaustion,
 * timeout (1500ms), or after one retry on malformed JSON.
 */
export async function scoreTriage(
  req: MiaRequest,
  options: ScoreTriageOptions,
): Promise<TriageScoreResult> {
  const fallbackTier: Tier = options.fallbackTier ?? 'medium';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TRIAGE_TIMEOUT_MS;
  const fetchImpl = options.fetchFn ?? fetch;
  const paidSecrets = options.paidSecretsForGuard ?? [];

  let shape: TriageWorkShape;
  try {
    shape = redactRequestToShape(req);
  } catch {
    return {
      tier: fallbackTier,
      usedFallback: true,
      reason: 'redaction_error_fallback',
      dimensions: null,
      shape: {
        format: req.format,
        message_count: req.messages.length,
        user_turns: 0,
        assistant_turns: 0,
        tool_count: req.tools.length,
        has_tools: req.tools.length > 0,
        thinking_budget: req.thinking.budget,
        estimated_chars: 0,
        code_blocks_stripped: 0,
        secrets_redacted: 0,
        paths_redacted: 0,
        intent_summary: '',
      },
      attempts: 0,
    };
  }

  const messages = buildTriageMessages(shape);
  let attempts = 0;

  // Up to 2 attempts total: initial attempt + 1 retry on malformed JSON or key rotation
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const key = options.keypool.acquire();
    if (!key) {
      return {
        tier: fallbackTier,
        usedFallback: true,
        reason: attempts === 0 ? 'all_keys_down' : 'retry_keys_exhausted',
        dimensions: null,
        shape,
        attempts,
      };
    }

    attempts += 1;
    const outcome = await callFreeProviderOnce({
      baseUrl: key.baseUrl,
      apiKey: key.apiKey,
      model: key.model,
      messages,
      timeoutMs,
      paidSecrets,
      fetchImpl,
    });

    if (outcome.ok) {
      options.keypool.recordSuccess(key.id);
      return {
        tier: null,
        usedFallback: false,
        reason: 'scored',
        provider: key.provider,
        keyId: key.id,
        dimensions: outcome.dimensions,
        shape,
        attempts,
      };
    }

    if (outcome.kind === 'guard') {
      return {
        tier: fallbackTier,
        usedFallback: true,
        reason: 'redaction_guard_blocked',
        dimensions: null,
        shape,
        attempts,
      };
    }

    if (outcome.kind === 'http' || outcome.kind === 'timeout') {
      options.keypool.recordFailure(key.id, outcome.status);
      if (outcome.kind === 'timeout') {
        return {
          tier: fallbackTier,
          usedFallback: true,
          reason: 'triage_timeout',
          dimensions: null,
          shape,
          attempts,
        };
      }
      continue;
    }

    // Malformed JSON / invalid schema -> allow exactly one retry
    if (outcome.kind === 'malformed') {
      if (attempt === 0) {
        continue;
      }
      return {
        tier: fallbackTier,
        usedFallback: true,
        reason: 'malformed_json_fallback',
        dimensions: null,
        shape,
        attempts,
      };
    }
  }

  return {
    tier: fallbackTier,
    usedFallback: true,
    reason: 'triage_exhausted_fallback',
    dimensions: null,
    shape,
    attempts,
  };
}
