import crypto from 'node:crypto';
import { serve, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import type { MiaRequest, MiaUsage, Tier } from '../canonical/types.js';
import {
  decodeAnthropicRequest,
  type ObservedAnthropicResponse,
} from '../adapters/anthropic/decode.js';
import { encodeTransparentResponse } from '../adapters/anthropic/encode.js';
import { decodeOpenAiRequest } from '../adapters/openai/decode.js';
import { encodeTransparentOpenAiResponse } from '../adapters/openai/encode.js';
import type { ObservedOpenAiResponse } from '../adapters/openai/stream.js';
import type { MiaConfig } from '../config/schema.js';
import { checkBudgets, type SpendTracking } from '../core/budgets.js';
import { resolveActiveMode, type MiaMode } from '../core/modes.js';
import { sanitizeErrorForLog } from '../core/pipeline.js';
import { computeCostUsd } from '../ledger/cost.js';
import type { MeasurementLedger } from '../ledger/db.js';
import { mapTier, resolve } from '../policy/resolve.js';
import {
  deriveSessionAndTurnKeys,
  type TurnClassification,
} from '../session/keys.js';
import { createInitialSessionState, SessionStore } from '../session/store.js';
import { FreeProviderKeypool } from '../triage/keypool.js';
import { scoreTriage } from '../triage/score.js';
import { forwardToAnthropic } from '../upstream/anthropic.js';
import { forwardToOpenAi } from '../upstream/openai.js';
import { evaluateEscalation } from '../watchdog/escalate.js';
import { extractTurnSignals } from '../watchdog/signals.js';
import { swapTopLevelModelInJsonBytes } from './model-swap.js';
import { resolveRecordDir, writeRecordedExchange } from './record.js';

export const INGRESS_HOST = '127.0.0.1';
export const INGRESS_PORT = 8787;

export interface RoutingDecisionInfo {
  requestId: string;
  mode: MiaMode;
  classification: TurnClassification;
  tier: Tier;
  suggestedTier: Tier;
  executedModel: string;
  overheadMs: number;
  shadowTriagePromise?: Promise<void>;
}

export interface AnthropicProxyOptions {
  upstreamBaseUrl?: string;
  apiKey?: string;
  openaiUpstreamBaseUrl?: string;
  openaiApiKey?: string;
  fetchFn?: typeof fetch;
  recordDir?: string;
  ledger?: MeasurementLedger;
  /** P6: Optional pipeline wiring (config + sessionStore + keypool) */
  config?: MiaConfig;
  sessionStore?: SessionStore;
  keypool?: FreeProviderKeypool;
  triageFetchFn?: typeof fetch;
  pricingPath?: string;
  spend?: SpendTracking;
  beforePolicyHook?: () => void;
  onRoutingDecision?: (decision: RoutingDecisionInfo) => void;
  /** P8: OpenAI routes can be disabled to isolate the P1 Anthropic surface. */
  enableOpenAi?: boolean;
  onRequestMetadata?: (meta: MiaRequest | null) => void;
  onResponseMetadata?: (meta: ObservedAnthropicResponse | null) => void;
  onOpenAiResponseMetadata?: (meta: ObservedOpenAiResponse | null) => void;
}

function shouldRouteModelsToOpenAi(
  headers: Headers,
  options: AnthropicProxyOptions,
): boolean {
  if (headers.has('x-api-key') || headers.has('anthropic-version')) {
    return false;
  }
  const auth = headers.get('authorization');
  if (auth && auth.trim().toLowerCase().startsWith('bearer ')) {
    return true;
  }
  if (
    (options.openaiUpstreamBaseUrl || options.openaiApiKey) &&
    !options.upstreamBaseUrl
  ) {
    return true;
  }
  return false;
}

export function createAnthropicProxyApp(
  options: AnthropicProxyOptions = {},
): Hono {
  const app = new Hono();
  const recordDir = resolveRecordDir(options.recordDir);
  const enableOpenAi = options.enableOpenAi ?? true;
  const sessionStore = options.config
    ? (options.sessionStore ?? new SessionStore())
    : undefined;
  const keypool = options.config
    ? (options.keypool ?? new FreeProviderKeypool([]))
    : undefined;

  function recordLedgerEvent(params: {
    requestId: string;
    startMs: number;
    sessionKey?: string | null;
    turnKey?: string | null;
    client?: string | null;
    mode?: string | null;
    tier?: string | null;
    escalations?: number;
    thinkerModel?: string | null;
    coderModel: string | null;
    costUsd?: number | null;
    wouldHaveCost?: number | null;
    triageConfidence?: number | null;
    meta: { model: string | null; usage: MiaUsage } | null;
    outcome: 'success' | 'failure';
    error: string | null;
  }): void {
    if (!options.ledger) return;
    try {
      options.ledger.recordEvent({
        request_id: params.requestId,
        ts: new Date().toISOString(),
        session_key: params.sessionKey ?? null,
        turn_key: params.turnKey ?? null,
        client: params.client ?? 'anthropic-passthrough',
        mode: params.mode ?? 'passthrough',
        tier: params.tier ?? null,
        escalations: params.escalations ?? 0,
        thinker_model: params.thinkerModel ?? null,
        coder_model: params.coderModel ?? params.meta?.model ?? null,
        tok_in: params.meta?.usage.input ?? 0,
        tok_out: params.meta?.usage.output ?? 0,
        tok_cache_read: params.meta?.usage.cacheRead ?? 0,
        tok_cache_write: params.meta?.usage.cacheWrite ?? 0,
        tok_thinking: params.meta?.usage.thinking ?? 0,
        cost_usd: params.costUsd ?? null,
        would_have_cost: params.wouldHaveCost ?? null,
        latency_ms: Math.max(0, Date.now() - params.startMs),
        triage_confidence: params.triageConfidence ?? null,
        outcome: params.outcome,
        error: params.error,
      });
    } catch {
      // I10: ledger write error must never break passthrough
    }
  }

  // Zero middleware on /v1/* — compression, body-parser, or logging middleware would buffer/reserialize and violate I2.
  async function proxyTransparent(
    request: Request,
    protocol: 'anthropic' | 'openai',
  ): Promise<Response> {
    const requestId = crypto.randomUUID();
    const startMs = Date.now();
    const upstreamAbort = new AbortController();
    const clientSignal = request.signal;
    let clientAborted = false;

    const abortUpstream = () => {
      clientAborted = true;
      if (!upstreamAbort.signal.aborted) {
        upstreamAbort.abort();
      }
    };

    if (clientSignal.aborted) {
      abortUpstream();
      recordLedgerEvent({
        requestId,
        startMs,
        coderModel: null,
        meta: null,
        outcome: 'failure',
        error: 'Client aborted request',
      });
      return new Response(
        JSON.stringify({
          type: 'error',
          error: { type: 'client_aborted', message: 'Client aborted request' },
        }),
        { status: 499, headers: { 'content-type': 'application/json' } },
      );
    }

    clientSignal.addEventListener('abort', abortUpstream, { once: true });

    let rawBodyBytes: Uint8Array<ArrayBuffer> | null = null;
    let decodedRequest: MiaRequest | null = null;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const rawBuffer = await request.arrayBuffer();
      rawBodyBytes = new Uint8Array(rawBuffer);

      if (options.onRequestMetadata || options.ledger || options.config) {
        // I2: parse a copy strictly for metadata observation; original bytes remain untouched.
        decodedRequest =
          protocol === 'openai'
            ? decodeOpenAiRequest(rawBodyBytes)
            : decodeAnthropicRequest(rawBodyBytes);
        options.onRequestMetadata?.(decodedRequest);
      }
    }

    // P6/P8: Pipeline routing (shadow / advise / enforce) for POST /v1/messages and POST /v1/chat/completions
    const url = new URL(request.url);
    const pathWithQuery = `${url.pathname}${url.search}`;
    const isMessagesRoute =
      request.method === 'POST' &&
      ((protocol === 'anthropic' && url.pathname === '/v1/messages') ||
        (protocol === 'openai' && url.pathname === '/v1/chat/completions'));

    let forwardedBodyBytes = rawBodyBytes;
    let activeMode: MiaMode | null = null;
    let sessionKey: string | undefined;
    let turnKey: string | undefined;
    let clientId = 'anthropic-client';
    let classification: TurnClassification = 'NEW_TURN';
    let effectiveTier: Tier | undefined;
    let suggestedTier: Tier | undefined;
    let triageConfidence = 1.0;
    let escalationCount = 0;
    let budgetRejectionError: string | null = null;
    let executedModel: string | null = decodedRequest?.model ?? null;
    let shadowTriagePromise: Promise<void> | undefined;
    let failOpenTriggered = false;

    if (isMessagesRoute && options.config && sessionStore && keypool && decodedRequest) {
      const cfg = options.config;
      activeMode = resolveActiveMode(cfg);
      clientId = decodedRequest.meta?.clientId
        ? String(decodedRequest.meta.clientId)
        : decodedRequest.meta?.client
          ? String(decodedRequest.meta.client)
          : request.headers.get('x-mia-client') ?? 'anthropic-client';

      const policyStart = performance.now();
      suggestedTier = cfg.triage.fallback_tier;
      effectiveTier = cfg.triage.fallback_tier;

      try {
        options.beforePolicyHook?.();

        const keys = deriveSessionAndTurnKeys(clientId, decodedRequest);
        sessionKey = keys.session_key;
        turnKey = keys.turn_key;
        classification = keys.classification;

        let session = sessionStore.getSession(sessionKey);
        if (session) {
          effectiveTier = session.tier;
          suggestedTier = session.tier;
        }

        if (classification === 'NEW_TURN') {
          const cachedTriage = sessionStore.getTriage(turnKey);
          if (cachedTriage) {
            suggestedTier = cachedTriage.tier;
            triageConfidence = cachedTriage.confidence;
            if (activeMode === 'enforce' || !session) {
              effectiveTier = suggestedTier;
            }
          } else if (activeMode === 'shadow' || activeMode === 'advise') {
            // Control plane: fire triage ASYNC on NEW_TURN; never block response path (I2).
            const capturedReq = decodedRequest;
            const capturedSessionKey = sessionKey;
            const capturedTurnKey = turnKey;
            shadowTriagePromise = (async () => {
              try {
                const triageRes = await scoreTriage(capturedReq, {
                  keypool,
                  fallbackTier: cfg.triage.fallback_tier,
                  timeoutMs: cfg.triage.timeout_ms,
                  fetchFn: options.triageFetchFn ?? options.fetchFn,
                });
                const resolvedTier = triageRes.dimensions
                  ? resolve(
                      triageRes.dimensions.scores,
                      triageRes.dimensions.risk_flags,
                      triageRes.dimensions.confidence,
                      triageRes.dimensions.needs_repo_context,
                    )
                  : (triageRes.tier ?? cfg.triage.fallback_tier);
                const resolvedConf = triageRes.dimensions?.confidence ?? 1.0;

                sessionStore.setTriage(capturedTurnKey, {
                  tier: resolvedTier,
                  confidence: resolvedConf,
                  reason: triageRes.reason,
                  cachedAt: Date.now(),
                });
                const curSession =
                  sessionStore.getSession(capturedSessionKey) ??
                  createInitialSessionState(resolvedTier);
                curSession.tier = resolvedTier;
                sessionStore.setSession(capturedSessionKey, curSession);
                suggestedTier = resolvedTier;
                triageConfidence = resolvedConf;
              } catch (asyncErr) {
                console.error(
                  `[MIA] Async shadow triage error (fail-open): ${sanitizeErrorForLog(asyncErr)}`,
                );
              }
            })();
          } else {
            // Enforce mode NEW_TURN: score -> pure resolve -> cache -> mapTier
            const triageRes = await scoreTriage(decodedRequest, {
              keypool,
              fallbackTier: cfg.triage.fallback_tier,
              timeoutMs: cfg.triage.timeout_ms,
              fetchFn: options.triageFetchFn ?? options.fetchFn,
            });
            if (triageRes.dimensions) {
              triageConfidence = triageRes.dimensions.confidence;
              suggestedTier = resolve(
                triageRes.dimensions.scores,
                triageRes.dimensions.risk_flags,
                triageRes.dimensions.confidence,
                triageRes.dimensions.needs_repo_context,
              );
            } else {
              suggestedTier = triageRes.tier ?? cfg.triage.fallback_tier;
            }
            sessionStore.setTriage(turnKey, {
              tier: suggestedTier,
              confidence: triageConfidence,
              reason: triageRes.reason,
              cachedAt: Date.now(),
            });
            effectiveTier = suggestedTier;
          }

          if (!session) {
            session = createInitialSessionState(effectiveTier);
          } else {
            session.escalation_count = 0;
            session.fired_triggers = [];
            if (activeMode === 'enforce' || !cfg.policy.sticky_tier) {
              session.tier = effectiveTier;
            }
          }

          // P7: De-escalation allowed ONLY at NEW_TURN boundary when plan_complete && mechanical
          if (activeMode === 'enforce') {
            const newTurnSignals = extractTurnSignals(decodedRequest.messages);
            const deesc = evaluateEscalation(effectiveTier, newTurnSignals, 0, {
              isMidTurn: false,
            });
            if (deesc.deescalated) {
              effectiveTier = deesc.tier;
              session.tier = deesc.tier;
            }
          }

          sessionStore.setSession(sessionKey, session);
        } else {
          // CONTINUATION: skip triage entirely; read sticky tier & run watchdog (I3/I4/I8).
          const cachedTurn = sessionStore.getTriage(turnKey);
          const signals = extractTurnSignals(decodedRequest.messages);
          if (session) {
            effectiveTier = session.tier;
            suggestedTier = cachedTurn?.tier ?? session.tier;
            escalationCount = session.escalation_count;

            if (activeMode === 'enforce') {
              const fired = new Set(session.fired_triggers ?? []);
              const esc = evaluateEscalation(
                effectiveTier,
                signals,
                session.escalation_count,
                { isMidTurn: true, firedTriggers: fired },
              );
              if (esc.escalated) {
                effectiveTier = esc.tier;
                suggestedTier = esc.tier;
                session.tier = esc.tier;
                session.escalation_count = esc.bumps;
                session.fired_triggers = [...fired];
                escalationCount = esc.bumps;
                sessionStore.setSession(sessionKey, session);
              }
            }
          } else if (cachedTurn) {
            effectiveTier = cachedTurn.tier;
            suggestedTier = cachedTurn.tier;
          }
        }
      } catch (err) {
        failOpenTriggered = true;
        console.error(
          `[MIA] I10 Fail-Open activated due to policy/pipeline error: ${sanitizeErrorForLog(err)}`,
        );
        suggestedTier = cfg.triage.fallback_tier;
        effectiveTier = cfg.triage.fallback_tier;
      }

      // P7: Hard Budget Ceilings (I6) — never silent overspend in enforce mode
      if (!failOpenTriggered && activeMode === 'enforce' && effectiveTier) {
        const currentSpend =
          options.spend ??
          (options.ledger ? options.ledger.getSpendTotals(sessionKey, turnKey) : undefined);
        if (currentSpend) {
          const budgetCheck = checkBudgets(currentSpend, cfg.budgets, effectiveTier);
          if (!budgetCheck.allowed) {
            budgetRejectionError = budgetCheck.error ?? 'Budget ceiling exceeded (I6).';
            console.warn(`[MIA Budget I6] ${budgetRejectionError}`);
          } else if (budgetCheck.action === 'downgrade' && budgetCheck.targetTier) {
            console.warn(`[MIA Budget I6] ${budgetCheck.error}`);
            effectiveTier = budgetCheck.targetTier;
          }
        }
      }

      if (budgetRejectionError) {
        recordLedgerEvent({
          requestId,
          startMs,
          sessionKey,
          turnKey,
          client: clientId,
          mode: activeMode,
          tier: effectiveTier,
          escalations: escalationCount,
          coderModel: executedModel,
          meta: null,
          outcome: 'failure',
          error: budgetRejectionError,
        });
        return new Response(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'budget_exceeded',
              message: budgetRejectionError,
            },
          }),
          { status: 429, headers: { 'content-type': 'application/json' } },
        );
      }

      if (!failOpenTriggered && activeMode === 'enforce' && effectiveTier) {
        const mapped = mapTier(effectiveTier, cfg);
        executedModel = mapped.coder;
        if (rawBodyBytes && executedModel !== decodedRequest.model) {
          // Enforce mode only: swap top-level "model" value in raw bytes without JSON.parse->stringify (I2).
          forwardedBodyBytes = swapTopLevelModelInJsonBytes(rawBodyBytes, executedModel);
        }
      } else {
        // Shadow, advise, or I10 fail-open: forward ORIGINAL rawBodyBytes untouched (I2).
        forwardedBodyBytes = rawBodyBytes;
        executedModel = failOpenTriggered
          ? cfg.default_model
          : (decodedRequest.model || cfg.default_model);
      }

      const overheadMs = performance.now() - policyStart;
      options.onRoutingDecision?.({
        requestId,
        mode: activeMode,
        classification,
        tier: effectiveTier,
        suggestedTier,
        executedModel: executedModel ?? cfg.default_model,
        overheadMs,
        shadowTriagePromise,
      });
    }

    let leg2Headers = new Headers();
    let leg2Body: Uint8Array | null = null;

    let upstreamRes: Response;
    try {
      upstreamRes =
        protocol === 'openai'
          ? await forwardToOpenAi({
              method: request.method,
              pathWithQuery,
              headers: request.headers,
              bodyBytes: forwardedBodyBytes,
              signal: upstreamAbort.signal,
              baseUrl: options.openaiUpstreamBaseUrl ?? options.upstreamBaseUrl,
              apiKey: options.openaiApiKey,
              fetchFn: options.fetchFn,
              onUpstreamRequest: recordDir
                ? ({ headers, bodyBytes }) => {
                    leg2Headers = headers;
                    leg2Body = bodyBytes ? new Uint8Array(bodyBytes) : null;
                  }
                : undefined,
            })
          : await forwardToAnthropic({
              method: request.method,
              pathWithQuery,
              headers: request.headers,
              bodyBytes: forwardedBodyBytes,
              signal: upstreamAbort.signal,
              baseUrl: options.upstreamBaseUrl,
              apiKey: options.apiKey,
              fetchFn: options.fetchFn,
              onUpstreamRequest: recordDir
                ? ({ headers, bodyBytes }) => {
                    leg2Headers = headers;
                    leg2Body = bodyBytes ? new Uint8Array(bodyBytes) : null;
                  }
                : undefined,
            });
    } catch (err) {
      clientSignal.removeEventListener('abort', abortUpstream);
      const errMsg = err instanceof Error ? err.message : `Upstream ${protocol} request failed`;
      recordLedgerEvent({
        requestId,
        startMs,
        sessionKey,
        turnKey,
        client: clientId,
        mode: activeMode,
        tier: suggestedTier,
        coderModel: executedModel,
        meta: null,
        outcome: 'failure',
        error: upstreamAbort.signal.aborted ? 'Client aborted request' : errMsg,
      });
      if (upstreamAbort.signal.aborted) {
        return new Response(null, { status: 499 });
      }
      return new Response(
        JSON.stringify({
          type: 'error',
          error: {
            type: 'api_error',
            message: errMsg,
          },
        }),
        { status: 502, headers: { 'content-type': 'application/json' } },
      );
    }

    const leg3Chunks: Uint8Array[] = [];
    const leg4Chunks: Uint8Array[] = [];
    const teeHooks = recordDir
      ? {
          onUpstreamChunk: (chunk: Uint8Array) => leg3Chunks.push(chunk),
          onClientChunk: (chunk: Uint8Array) => leg4Chunks.push(chunk),
        }
      : undefined;

    if (protocol === 'openai') {
      const { response, observedPromise } = encodeTransparentOpenAiResponse(
        upstreamRes,
        abortUpstream,
        teeHooks,
      );

      void observedPromise
        .then((meta) => {
          options.onOpenAiResponseMetadata?.(meta);
          let actualCost: number | null = null;
          let wouldHaveCost: number | null = null;
          let finalTier: Tier | undefined = suggestedTier;
          let finalConfidence = triageConfidence;
          let thinkerModel: string | null = null;
          const modelForCost = executedModel ?? meta?.model ?? decodedRequest?.model ?? null;

          if (options.config && sessionStore) {
            const cachedAfter = turnKey ? sessionStore.getTriage(turnKey) : undefined;
            const sessionAfter = sessionKey ? sessionStore.getSession(sessionKey) : undefined;
            finalTier = cachedAfter?.tier ?? sessionAfter?.tier ?? suggestedTier;
            finalConfidence = cachedAfter?.confidence ?? triageConfidence;

            if (finalTier) {
              const mapped = mapTier(finalTier, options.config);
              thinkerModel = mapped.thinker;
              const tokCounts = {
                tok_in: meta?.usage.input ?? 0,
                tok_out: meta?.usage.output ?? 0,
                tok_cache_read: meta?.usage.cacheRead ?? 0,
                tok_cache_write: meta?.usage.cacheWrite ?? 0,
                tok_thinking: meta?.usage.thinking ?? 0,
              };
              actualCost = computeCostUsd(modelForCost, tokCounts, options.pricingPath);
              wouldHaveCost = computeCostUsd(mapped.coder, tokCounts, options.pricingPath);
            }
          }

          recordLedgerEvent({
            requestId,
            startMs,
            sessionKey,
            turnKey,
            client: clientId,
            mode: activeMode,
            tier: finalTier ?? null,
            escalations: escalationCount,
            thinkerModel,
            coderModel: modelForCost,
            costUsd: actualCost,
            wouldHaveCost,
            triageConfidence: finalConfidence,
            meta,
            outcome: clientAborted || upstreamRes.status >= 400 ? 'failure' : 'success',
            error: clientAborted
              ? 'Client aborted mid-stream'
              : upstreamRes.status >= 400
                ? `HTTP ${upstreamRes.status}`
                : null,
          });
        })
        .catch((err) => {
          recordLedgerEvent({
            requestId,
            startMs,
            sessionKey,
            turnKey,
            client: clientId,
            mode: activeMode,
            tier: suggestedTier,
            coderModel: executedModel,
            meta: null,
            outcome: 'failure',
            error: err instanceof Error ? err.message : 'Stream observation error',
          });
        })
        .finally(() => {
          clientSignal.removeEventListener('abort', abortUpstream);
          if (recordDir) {
            try {
              writeRecordedExchange(recordDir, {
                method: request.method,
                path: pathWithQuery,
                status: upstreamRes.status,
                leg1RequestHeaders: request.headers,
                leg1RequestBody: rawBodyBytes,
                leg2UpstreamHeaders: leg2Headers,
                leg2UpstreamBody: leg2Body,
                leg3UpstreamResponseHeaders: upstreamRes.headers,
                leg3UpstreamChunks: leg3Chunks,
                leg4ClientResponseHeaders: response.headers,
                leg4ClientChunks: leg4Chunks,
              });
            } catch {
              // I10: recording error must never break passthrough
            }
          }
        });

      if (activeMode === 'advise' && suggestedTier && effectiveTier) {
        const advHeaders = new Headers(response.headers);
        advHeaders.set('X-Mia-Mode', 'advise');
        advHeaders.set('X-Mia-Tier', effectiveTier);
        advHeaders.set('X-Mia-Suggested-Tier', suggestedTier);
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: advHeaders,
        });
      }

      return response;
    }

    const { response, observedPromise } = encodeTransparentResponse(
      upstreamRes,
      abortUpstream,
      teeHooks,
    );

    void observedPromise
      .then((meta) => {
        options.onResponseMetadata?.(meta);

        let actualCost: number | null = null;
        let wouldHaveCost: number | null = null;
        let finalTier: Tier | undefined = suggestedTier;
        let finalConfidence = triageConfidence;
        let thinkerModel: string | null = null;
        const modelForCost = executedModel ?? meta?.model ?? decodedRequest?.model ?? null;

        if (options.config && sessionStore) {
          const cachedAfter = turnKey ? sessionStore.getTriage(turnKey) : undefined;
          const sessionAfter = sessionKey ? sessionStore.getSession(sessionKey) : undefined;
          finalTier = cachedAfter?.tier ?? sessionAfter?.tier ?? suggestedTier;
          finalConfidence = cachedAfter?.confidence ?? triageConfidence;

          if (finalTier) {
            const mapped = mapTier(finalTier, options.config);
            thinkerModel = mapped.thinker;
            const tokCounts = {
              tok_in: meta?.usage.input ?? 0,
              tok_out: meta?.usage.output ?? 0,
              tok_cache_read: meta?.usage.cacheRead ?? 0,
              tok_cache_write: meta?.usage.cacheWrite ?? 0,
              tok_thinking: meta?.usage.thinking ?? 0,
            };
            actualCost = computeCostUsd(modelForCost, tokCounts, options.pricingPath);
            wouldHaveCost = computeCostUsd(mapped.coder, tokCounts, options.pricingPath);
          }
        }

        recordLedgerEvent({
          requestId,
          startMs,
          sessionKey,
          turnKey,
          client: clientId,
          mode: activeMode,
          tier: finalTier ?? null,
          escalations: escalationCount,
          thinkerModel,
          coderModel: modelForCost,
          costUsd: actualCost,
          wouldHaveCost,
          triageConfidence: finalConfidence,
          meta,
          outcome: clientAborted || upstreamRes.status >= 400 ? 'failure' : 'success',
          error: clientAborted
            ? 'Client aborted mid-stream'
            : upstreamRes.status >= 400
              ? `HTTP ${upstreamRes.status}`
              : null,
        });

        // If async shadow triage finished after response, backfill ledger row
        if (shadowTriagePromise && options.ledger && options.config && sessionStore) {
          const cfg = options.config;
          const ledgerRef = options.ledger;
          const tokCounts = {
            tok_in: meta?.usage.input ?? 0,
            tok_out: meta?.usage.output ?? 0,
            tok_cache_read: meta?.usage.cacheRead ?? 0,
            tok_cache_write: meta?.usage.cacheWrite ?? 0,
            tok_thinking: meta?.usage.thinking ?? 0,
          };
          void shadowTriagePromise.then(() => {
            const finalTurn = turnKey ? sessionStore.getTriage(turnKey) : undefined;
            if (!finalTurn) return;
            const finalMapped = mapTier(finalTurn.tier, cfg);
            const finalWouldHaveCost = computeCostUsd(
              finalMapped.coder,
              tokCounts,
              options.pricingPath,
            );
            ledgerRef.updateShadowTriage(
              requestId,
              finalTurn.tier,
              finalMapped.thinker,
              finalWouldHaveCost,
              finalTurn.confidence,
            );
          });
        }
      })
      .catch((err) => {
        recordLedgerEvent({
          requestId,
          startMs,
          sessionKey,
          turnKey,
          client: clientId,
          mode: activeMode,
          tier: suggestedTier,
          coderModel: executedModel,
          meta: null,
          outcome: 'failure',
          error: err instanceof Error ? err.message : 'Stream observation error',
        });
      })
      .finally(() => {
        clientSignal.removeEventListener('abort', abortUpstream);
        if (recordDir) {
          try {
            writeRecordedExchange(recordDir, {
              method: request.method,
              path: pathWithQuery,
              status: upstreamRes.status,
              leg1RequestHeaders: request.headers,
              leg1RequestBody: rawBodyBytes,
              leg2UpstreamHeaders: leg2Headers,
              leg2UpstreamBody: leg2Body,
              leg3UpstreamResponseHeaders: upstreamRes.headers,
              leg3UpstreamChunks: leg3Chunks,
              leg4ClientResponseHeaders: response.headers,
              leg4ClientChunks: leg4Chunks,
            });
          } catch {
            // I10: recording error must never break passthrough
          }
        }
      });

    if (activeMode === 'advise' && suggestedTier && effectiveTier) {
      const advHeaders = new Headers(response.headers);
      advHeaders.set('X-Mia-Mode', 'advise');
      advHeaders.set('X-Mia-Tier', effectiveTier);
      advHeaders.set('X-Mia-Suggested-Tier', suggestedTier);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: advHeaders,
      });
    }

    return response;
  }

  // P1: Anthropic passthrough surface
  app.post('/v1/messages', (c) => proxyTransparent(c.req.raw, 'anthropic'));
  app.post('/v1/messages/count_tokens', (c) =>
    proxyTransparent(c.req.raw, 'anthropic'),
  );

  // P8: OpenAI routes (deferred to P8 — isolated from P1 Anthropic surface)
  if (enableOpenAi) {
    app.post('/v1/chat/completions', (c) => proxyTransparent(c.req.raw, 'openai'));
  }
  app.get('/v1/models', (c) => {
    const protocol =
      enableOpenAi && shouldRouteModelsToOpenAi(c.req.raw.headers, options)
        ? 'openai'
        : 'anthropic';
    return proxyTransparent(c.req.raw, protocol);
  });

  return app;
}

export interface RunningIngressServer {
  app: Hono;
  server: ServerType;
  host: '127.0.0.1';
  port: number;
  close: () => Promise<void>;
}

export function assertLoopbackHost(host: string): '127.0.0.1' | '::1' {
  const normalized = host.trim();
  if (normalized === '127.0.0.1' || normalized === '::1') {
    return normalized;
  }
  throw new Error(
    `Refusing to bind MIA ingress to non-loopback host "${host}". ` +
      'MIA must bind strictly to loopback (127.0.0.1) so paid API keys are never exposed to the local network. ' +
      'Remove any non-loopback host override and use 127.0.0.1:8787.',
  );
}

export async function startIngressServer(
  options: AnthropicProxyOptions & { host?: string; port?: number } = {},
): Promise<RunningIngressServer> {
  const bindHost = assertLoopbackHost(options.host ?? INGRESS_HOST);
  const app = createAnthropicProxyApp(options);
  const defaultPort = process.env.PORT
    ? Number(process.env.PORT)
    : process.env.MIA_PORT
      ? Number(process.env.MIA_PORT)
      : INGRESS_PORT;
  const port = options.port ?? defaultPort;

  return new Promise((resolve) => {
    const server = serve(
      {
        fetch: app.fetch,
        hostname: bindHost,
        port,
      },
      (info) => {
        resolve({
          app,
          server,
          host: INGRESS_HOST,
          port: info.port,
          close: () =>
            new Promise<void>((closeResolve, closeReject) => {
              server.close((err) => {
                if (err) {
                  closeReject(err);
                } else {
                  closeResolve();
                }
              });
            }),
        });
      },
    );
  });
}
