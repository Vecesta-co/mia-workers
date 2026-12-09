import crypto from 'node:crypto';
import { computeCostUsd } from './cost.js';
import { MeasurementLedger, type EventRow } from './db.js';

export interface RecordEventOptions {
  ledger: MeasurementLedger;
  requestId?: string;
  sessionKey?: string;
  turnKey?: string;
  client?: string;
  mode?: string;
  tier?: string;
  escalations?: number;
  thinkerModel?: string | null;
  coderModel?: string | null;
  tokIn?: number;
  tokOut?: number;
  tokCacheRead?: number;
  tokCacheWrite?: number;
  tokThinking?: number;
  wouldHaveCost?: number | null;
  latencyMs?: number;
  triageConfidence?: number | null;
  outcome?: 'success' | 'failure';
  error?: string | null;
  pricingPath?: string;
}

/**
 * Guarantees Invariant I9: exactly one event per request, written in a finally block,
 * including successes and failures.
 */
export async function withMeasurementLedger<T>(
  options: RecordEventOptions,
  fn: () => Promise<T>,
): Promise<T> {
  const requestId = options.requestId ?? crypto.randomUUID();
  const ts = new Date().toISOString();
  const startMs = Date.now();

  let outcome: string = options.outcome ?? 'success';
  let errorMsg: string | null = options.error ?? null;

  try {
    const result = await fn();
    return result;
  } catch (err) {
    outcome = 'failure';
    errorMsg = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    const latencyMs = Math.max(0, Date.now() - startMs);
    const tokIn = options.tokIn ?? 0;
    const tokOut = options.tokOut ?? 0;
    const tokCacheRead = options.tokCacheRead ?? 0;
    const tokCacheWrite = options.tokCacheWrite ?? 0;
    const tokThinking = options.tokThinking ?? 0;

    // Compute cost using coder model or thinker model (prioritizing coder model rate if present)
    const primaryModel = options.coderModel ?? options.thinkerModel;
    const costUsd = computeCostUsd(
      primaryModel,
      {
        tok_in: tokIn,
        tok_out: tokOut,
        tok_cache_read: tokCacheRead,
        tok_cache_write: tokCacheWrite,
        tok_thinking: tokThinking,
      },
      options.pricingPath,
    );

    const eventRow: EventRow = {
      request_id: requestId,
      ts,
      session_key: options.sessionKey ?? null,
      turn_key: options.turnKey ?? null,
      client: options.client ?? null,
      mode: options.mode ?? null,
      tier: options.tier ?? null,
      escalations: options.escalations ?? 0,
      thinker_model: options.thinkerModel ?? null,
      coder_model: options.coderModel ?? null,
      tok_in: tokIn,
      tok_out: tokOut,
      tok_cache_read: tokCacheRead,
      tok_cache_write: tokCacheWrite,
      tok_thinking: tokThinking,
      cost_usd: costUsd,
      would_have_cost: options.wouldHaveCost ?? null,
      latency_ms: options.latencyMs ?? latencyMs,
      triage_confidence: options.triageConfidence ?? null,
      outcome,
      error: errorMsg,
    };

    try {
      options.ledger.recordEvent(eventRow);
    } catch (ledgerErr) {
      const errName = ledgerErr instanceof Error ? ledgerErr.name : 'Error';
      const errMsg = (ledgerErr instanceof Error ? ledgerErr.message : String(ledgerErr))
        .replace(/\b(?:sk-ant-[A-Za-z0-9_-]+|sk-proj-[A-Za-z0-9_-]+|sk-or-[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{8,})\b/g, '[REDACTED_SECRET]')
        .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, '[REDACTED_AUTH]')
        .slice(0, 200);
      console.error(`[MIA Ledger Error] Failed to record event in finally block: ${errName}: ${errMsg}`);
    }
  }
}
