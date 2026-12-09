import crypto from 'node:crypto';
import type { MiaRequest, MiaUsage, Tier } from '../canonical/types.js';
import type { MiaConfig } from '../config/schema.js';
import {
  buildContextForTier,
  type ContextBundle,
  type ContextProvider,
} from '../context/provider.js';
import { computeCostUsd } from '../ledger/cost.js';
import type { MeasurementLedger } from '../ledger/db.js';
import { withMeasurementLedger } from '../ledger/record.js';
import { getProviderForModel } from '../policy/capabilities.js';
import {
  mapTier,
  resolve,
  translateThinking,
  type ThinkingPayload,
} from '../policy/resolve.js';
import {
  deriveSessionAndTurnKeys,
  type TurnClassification,
} from '../session/keys.js';
import { createInitialSessionState, SessionStore } from '../session/store.js';
import type { FreeProviderKeypool } from '../triage/keypool.js';
import { scoreTriage } from '../triage/score.js';
import {
  applyAdviseHeaders,
  formatWouldHaveSavedReport,
  resolveActiveMode,
  type MiaMode,
} from './modes.js';
import { checkBudgets, type SpendTracking } from './budgets.js';
import { evaluateEscalation } from '../watchdog/escalate.js';
import { extractTurnSignals } from '../watchdog/signals.js';

export interface PipelineOptions {
  config: MiaConfig;
  ledger: MeasurementLedger;
  sessionStore: SessionStore;
  keypool: FreeProviderKeypool;
  clientId?: string;
  pricingPath?: string;
  fetchFn?: typeof fetch;
  /** Optional USD spend tracking for I6 hard budget enforcement */
  spend?: SpendTracking;
  /** Optional repository context provider (fires ONLY on big/biggest tiers) */
  contextProvider?: ContextProvider;
  /** Optional explicit elaboration override for context querying */
  contextElaboration?: string;
  /** Optional internal hook for deterministic testing of I10 fail-open behavior */
  beforePolicyHook?: () => void;
}

export interface UpstreamForwardResult {
  body: unknown;
  headers?: Record<string, string>;
  usage: MiaUsage;
  latencyMs?: number;
}

export interface PipelineResult {
  requestId: string;
  mode: MiaMode;
  responseBody: unknown;
  headers: Record<string, string>;
  actualCost: number | null;
  wouldHaveCost: number | null;
  tier: Tier;
  suggestedTier: Tier;
  executedModel: string;
  classification: TurnClassification;
  overheadMs: number;
  reportLine?: string;
  contextBundle?: ContextBundle;
  wrappedContext?: string;
  shadowTriagePromise?: Promise<void>;
}

const SECRET_LOG_RE =
  /\b(?:sk-ant-[A-Za-z0-9_-]+|sk-proj-[A-Za-z0-9_-]+|sk-or-[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,}|ghp_[A-Za-z0-9]{10,}|gsk_[A-Za-z0-9_-]{8,}|nvapi-[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]+)\b/g;
const AUTH_LOG_RE =
  /(?:Bearer\s+[A-Za-z0-9._-]+|(?:x-api-key|authorization|api[_-]?key|secret|password|token)\s*[:=]\s*[^\s,;]+)/gi;

export function sanitizeErrorForLog(err: unknown): string {
  const name = err instanceof Error ? err.name : 'Error';
  const rawMessage = err instanceof Error ? err.message : String(err);
  const redact = (s: string) =>
    s
      .replace(SECRET_LOG_RE, '[REDACTED_SECRET]')
      .replace(AUTH_LOG_RE, '[REDACTED_AUTH]');
  const message = redact(rawMessage).slice(0, 300);

  if (err instanceof Error && err.stack) {
    const frames = err.stack
      .split(/\r?\n/)
      .slice(1, 4)
      .map((line) =>
        redact(line)
          .replace(/[A-Za-z]:\\(?:[^\\/:*?"<>|\s]+\\)*/g, '')
          .replace(/\/(?:[^/\s]+\/)+/g, '')
          .trim(),
      )
      .filter(Boolean);
    if (frames.length > 0) {
      return `${name}: ${message} (${frames.join(' <- ')})`;
    }
  }
  return `${name}: ${message}`;
}

function extractElaborationFromRequest(req: MiaRequest): string {
  for (let i = req.messages.length - 1; i >= 0; i -= 1) {
    const msg = req.messages[i];
    if (msg.role !== 'user') {
      continue;
    }
    if (typeof msg.content === 'string') {
      return msg.content;
    }
    if (Array.isArray(msg.content)) {
      const textParts: string[] = [];
      for (const block of msg.content) {
        if (
          block &&
          typeof block === 'object' &&
          'text' in block &&
          typeof (block as { text?: unknown }).text === 'string'
        ) {
          textParts.push((block as { text: string }).text);
        }
      }
      if (textParts.length > 0) {
        return textParts.join('\n');
      }
    }
  }
  return '';
}

export async function executePipeline(
  req: MiaRequest,
  options: PipelineOptions,
  forwardFn: (
    executedReq: MiaRequest & { thinking_config?: ThinkingPayload },
  ) => Promise<UpstreamForwardResult>,
): Promise<PipelineResult> {
  const {
    config,
    ledger,
    sessionStore,
    keypool,
    clientId: optionClientId,
    pricingPath,
    fetchFn,
    beforePolicyHook,
  } = options;

  const requestId = req.meta?.requestId
    ? String(req.meta.requestId)
    : crypto.randomUUID();
  const clientId =
    optionClientId ??
    (req.meta?.clientId
      ? String(req.meta.clientId)
      : req.meta?.client
        ? String(req.meta.client)
        : 'default-client');
  const mode: MiaMode = resolveActiveMode(config);

  const policyStart = performance.now();

  let sessionKey: string | undefined;
  let turnKey: string | undefined;
  let classification: TurnClassification = 'NEW_TURN';
  let suggestedTier: Tier = config.triage.fallback_tier;
  let stickyTier: Tier = config.triage.fallback_tier;
  let triageConfidence = 1.0;
  let triageElaboration: string | undefined;
  let escalationCount = 0;
  let failOpenTriggered = false;
  let shadowTriagePromise: Promise<void> | undefined;

  // Invariant I10: Wrap policy/triage/session logic in try/catch -> default_model + loud log
  try {
    beforePolicyHook?.();

    const keys = deriveSessionAndTurnKeys(clientId, req);
    sessionKey = keys.session_key;
    turnKey = keys.turn_key;
    classification = keys.classification;

    let session = sessionStore.getSession(sessionKey);
    if (session) {
      stickyTier = session.tier;
      suggestedTier = session.tier;
      escalationCount = session.escalation_count;
    }

    if (classification === 'NEW_TURN') {
      const cachedTriage = sessionStore.getTriage(turnKey);
      if (cachedTriage) {
        suggestedTier = cachedTriage.tier;
        triageConfidence = cachedTriage.confidence;
        if (mode === 'enforce' || !session) {
          stickyTier = suggestedTier;
        }
      } else if (mode === 'shadow' || mode === 'advise') {
        // Off critical path: fire triage async, never blocking user response
        const capturedReq = req;
        const capturedSessionKey = sessionKey;
        const capturedTurnKey = turnKey;
        shadowTriagePromise = (async () => {
          try {
            const triageRes = await scoreTriage(capturedReq, {
              keypool,
              fallbackTier: config.triage.fallback_tier,
              timeoutMs: config.triage.timeout_ms,
              fetchFn,
            });
            const resolvedTier = triageRes.dimensions
              ? resolve(
                  triageRes.dimensions.scores,
                  triageRes.dimensions.risk_flags,
                  triageRes.dimensions.confidence,
                  triageRes.dimensions.needs_repo_context,
                )
              : (triageRes.tier ?? config.triage.fallback_tier);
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
        // Enforce mode NEW_TURN: triage -> pure policy resolve -> cache -> select slots
        const triageRes = await scoreTriage(req, {
          keypool,
          fallbackTier: config.triage.fallback_tier,
          timeoutMs: config.triage.timeout_ms,
          fetchFn,
        });
        if (triageRes.dimensions) {
          triageConfidence = triageRes.dimensions.confidence;
          triageElaboration = triageRes.dimensions.elaboration;
          suggestedTier = resolve(
            triageRes.dimensions.scores,
            triageRes.dimensions.risk_flags,
            triageRes.dimensions.confidence,
            triageRes.dimensions.needs_repo_context,
          );
        } else {
          suggestedTier = triageRes.tier ?? config.triage.fallback_tier;
        }
        sessionStore.setTriage(turnKey, {
          tier: suggestedTier,
          confidence: triageConfidence,
          reason: triageRes.reason,
          cachedAt: Date.now(),
        });
        stickyTier = suggestedTier;
      }

      if (!session) {
        session = createInitialSessionState(
          mode === 'enforce' ? stickyTier : suggestedTier,
        );
      } else if (mode === 'enforce' || !config.policy.sticky_tier) {
        session.tier = suggestedTier;
      }
      sessionStore.setSession(sessionKey, session);
    } else {
      // CONTINUATION: reuse sticky tier (or cached turn triage), skip triage entirely (~<5ms)
      const cachedTurn = sessionStore.getTriage(turnKey);
      if (session) {
        stickyTier = session.tier;
        suggestedTier = cachedTurn?.tier ?? session.tier;
        if (mode === 'enforce') {
          const signals = extractTurnSignals(req.messages);
          const esc = evaluateEscalation(stickyTier, signals, session.escalation_count, {
            isMidTurn: true,
          });
          if (esc.escalated) {
            stickyTier = esc.tier;
            suggestedTier = esc.tier;
            session.tier = esc.tier;
            session.escalation_count = esc.bumps;
            escalationCount = esc.bumps;
            sessionStore.setSession(sessionKey, session);
          }
        }
      } else if (cachedTurn) {
        stickyTier = cachedTurn.tier;
        suggestedTier = cachedTurn.tier;
      }
    }
  } catch (err) {
    failOpenTriggered = true;
    console.error(
      `[MIA] I10 Fail-Open activated due to policy/pipeline error: ${sanitizeErrorForLog(err)}`,
    );
    suggestedTier = config.triage.fallback_tier;
    stickyTier = config.triage.fallback_tier;
  }

  let effectiveTier: Tier =
    !failOpenTriggered && mode === 'enforce' ? stickyTier : suggestedTier;
  let budgetRejectionError: string | null = null;

  if (!failOpenTriggered && mode === 'enforce' && options.spend) {
    const budgetCheck = checkBudgets(options.spend, config.budgets, effectiveTier);
    if (!budgetCheck.allowed) {
      budgetRejectionError = budgetCheck.error ?? 'Budget ceiling exceeded (I6).';
    } else if (budgetCheck.action === 'downgrade' && budgetCheck.targetTier) {
      effectiveTier = budgetCheck.targetTier;
    }
  }

  const effectiveMapped = mapTier(effectiveTier, config);

  let contextBundle: ContextBundle | undefined;
  let wrappedContext: string | undefined;

  const executedReq: MiaRequest & { thinking_config?: ThinkingPayload } = {
    ...req,
  };
  if (!failOpenTriggered && mode === 'enforce') {
    executedReq.model = effectiveMapped.coder;
    const provider = getProviderForModel(effectiveMapped.coder);
    const thinkingBudget = effectiveMapped.thinking_budget;
    executedReq.thinking = { budget: thinkingBudget };
    if (provider !== 'unknown') {
      executedReq.thinking_config = translateThinking(provider, thinkingBudget);
    }

    if (options.contextProvider) {
      try {
        const elaboration =
          options.contextElaboration ??
          triageElaboration ??
          extractElaborationFromRequest(req);
        const contextResult = await buildContextForTier(
          effectiveTier,
          options.contextProvider,
          elaboration,
          effectiveMapped.context_cap,
        );
        if (contextResult) {
          contextBundle = contextResult.bundle;
          wrappedContext = contextResult.wrappedText;
          if (typeof executedReq.system === 'string' && executedReq.system.length > 0) {
            executedReq.system = `${executedReq.system}\n\n${contextResult.wrappedText}`;
          } else if (Array.isArray(executedReq.system)) {
            executedReq.system = [
              ...executedReq.system,
              { type: 'text', text: contextResult.wrappedText },
            ];
          } else {
            executedReq.system = contextResult.wrappedText;
          }
        }
      } catch (ctxErr) {
        console.error(
          `[MIA] Context provider error (continuing without repo context): ${sanitizeErrorForLog(ctxErr)}`,
        );
      }
    }
  } else {
    // Shadow, advise, or I10 fail-open -> route to default_model UNCHANGED
    executedReq.model = config.default_model;
  }

  const overheadMs = performance.now() - policyStart;

  let responseBody: unknown;
  let upstreamHeaders: Record<string, string> = {};
  let usage: MiaUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    thinking: 0,
  };
  let upstreamLatencyMs = 0;

  let actualCost: number | null = null;
  let wouldHaveCost: number | null = null;
  let reportLine: string | undefined;

  const ledgerStart = Date.now();
  let outcome: 'success' | 'failure' = 'success';
  let errorMsg: string | null = null;

  try {
    if (budgetRejectionError) {
      throw new Error(budgetRejectionError);
    }
    const upstream = await forwardFn(executedReq);
    responseBody = upstream.body;
    upstreamHeaders = upstream.headers ?? {};
    usage = upstream.usage;
    upstreamLatencyMs = upstream.latencyMs ?? Math.max(0, Date.now() - ledgerStart);
  } catch (err) {
    outcome = 'failure';
    errorMsg = err instanceof Error ? err.message : String(err);
    upstreamLatencyMs = Math.max(0, Date.now() - ledgerStart);
    throw err;
  } finally {
    const tokenCounts = {
      tok_in: usage.input,
      tok_out: usage.output,
      tok_cache_read: usage.cacheRead,
      tok_cache_write: usage.cacheWrite,
      tok_thinking: usage.thinking,
    };

    const cachedTurnAfterUpstream = turnKey ? sessionStore.getTriage(turnKey) : undefined;
    const sessionAfterUpstream = sessionKey
      ? sessionStore.getSession(sessionKey)
      : undefined;
    const resolvedSuggestedTier: Tier =
      cachedTurnAfterUpstream?.tier ??
      sessionAfterUpstream?.tier ??
      suggestedTier;
    const resolvedConfidence =
      cachedTurnAfterUpstream?.confidence ?? triageConfidence;

    suggestedTier = resolvedSuggestedTier;
    const suggestedMapped = mapTier(resolvedSuggestedTier, config);

    actualCost = computeCostUsd(executedReq.model, tokenCounts, pricingPath);
    wouldHaveCost = computeCostUsd(
      suggestedMapped.coder,
      tokenCounts,
      pricingPath,
    );

    if (
      (mode === 'shadow' || mode === 'advise') &&
      actualCost !== null &&
      wouldHaveCost !== null
    ) {
      reportLine = formatWouldHaveSavedReport(actualCost, wouldHaveCost);
    }

    await withMeasurementLedger(
      {
        ledger,
        requestId,
        sessionKey,
        turnKey,
        client: clientId,
        mode,
        tier: resolvedSuggestedTier,
        escalations: escalationCount,
        thinkerModel: suggestedMapped.thinker,
        coderModel: executedReq.model,
        tokIn: usage.input,
        tokOut: usage.output,
        tokCacheRead: usage.cacheRead,
        tokCacheWrite: usage.cacheWrite,
        tokThinking: usage.thinking,
        wouldHaveCost,
        latencyMs: upstreamLatencyMs,
        triageConfidence: resolvedConfidence,
        outcome,
        error: errorMsg,
        pricingPath,
      },
      async () => {},
    );

    // If async shadow triage is still in flight, backfill would_have_cost once it finishes
    if (shadowTriagePromise && !cachedTurnAfterUpstream) {
      shadowTriagePromise = shadowTriagePromise.then(() => {
        const finalTurn = turnKey ? sessionStore.getTriage(turnKey) : undefined;
        if (!finalTurn) {
          return;
        }
        const finalMapped = mapTier(finalTurn.tier, config);
        const finalWouldHaveCost = computeCostUsd(
          finalMapped.coder,
          tokenCounts,
          pricingPath,
        );
        ledger.updateShadowTriage(
          requestId,
          finalTurn.tier,
          finalMapped.thinker,
          finalWouldHaveCost,
          finalTurn.confidence,
        );
      });
    }
  }

  const responseHeaders = applyAdviseHeaders(
    upstreamHeaders,
    mode,
    effectiveTier,
    suggestedTier,
  );

  return {
    requestId,
    mode,
    responseBody,
    headers: responseHeaders,
    actualCost,
    wouldHaveCost,
    tier: mode === 'enforce' && !failOpenTriggered ? effectiveTier : suggestedTier,
    suggestedTier,
    executedModel: executedReq.model,
    classification,
    overheadMs,
    reportLine,
    contextBundle,
    wrappedContext,
    shadowTriagePromise,
  };
}
