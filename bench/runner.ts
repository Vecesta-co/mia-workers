import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MiaRequest, Tier } from '../src/canonical/types.js';
import { loadConfig } from '../src/config/load.js';
import type { MiaConfig } from '../src/config/schema.js';
import { BuiltinContextProvider } from '../src/context/builtin.js';
import { buildContextForTier } from '../src/context/provider.js';
import { executePipeline } from '../src/core/pipeline.js';
import { computeCostUsd } from '../src/ledger/cost.js';
import {
  type BenchRunRow,
  type BenchTaskRow,
  MeasurementLedger,
} from '../src/ledger/db.js';
import { withMeasurementLedger } from '../src/ledger/record.js';
import { SessionStore } from '../src/session/store.js';
import { FreeProviderKeypool } from '../src/triage/keypool.js';
import {
  BENCH_REPOS,
  BENCH_TASKS,
  type BenchTask,
  materializeRepo,
} from './tasks/index.js';

export type BenchMode = 'baseline' | 'mia' | 'compare';

export const DEFAULT_LIVE_MAX_TOKENS = 16384;
export const HARD_INPUT_TOKEN_BUDGET = 7000;
export const LIVE_BENCH_CONTEXT_CAP = 1024;
const TARGET_TPM_BUDGET = 6000;

function approxTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Enforces a hard input token budget before every live upstream request.
 * Trims prompt text first, preserving context (imports/signatures) last.
 */
export function enforceHardInputBudget(
  prompt: string,
  system: string | undefined,
  maxInputTokens = HARD_INPUT_TOKEN_BUDGET,
): { prompt: string; system: string | undefined; estimatedTokens: number; trimmed: boolean } {
  const sysText = system ?? '';
  const sysTok = approxTokens(sysText);
  const promptTok = approxTokens(prompt);
  const total = sysTok + promptTok;
  if (total <= maxInputTokens) {
    return { prompt, system, estimatedTokens: total, trimmed: false };
  }
  const availableForPromptChars = Math.max(0, (maxInputTokens - sysTok) * 4);
  if (availableForPromptChars >= 200) {
    const trimmedPrompt = prompt.slice(0, availableForPromptChars);
    return {
      prompt: trimmedPrompt,
      system,
      estimatedTokens: sysTok + approxTokens(trimmedPrompt),
      trimmed: true,
    };
  }
  const trimmedSys = sysText.slice(0, Math.max(0, (maxInputTokens - 200) * 4));
  const trimmedPrompt = prompt.slice(0, 800);
  return {
    prompt: trimmedPrompt,
    system: trimmedSys,
    estimatedTokens: approxTokens(trimmedSys) + approxTokens(trimmedPrompt),
    trimmed: true,
  };
}

interface TpmEvent {
  ts: number;
  tokens: number;
}

class AdaptiveTpmPacer {
  private readonly events: TpmEvent[] = [];
  totalWaitMs = 0;

  async waitForBudget(estimatedTokens: number): Promise<number> {
    let waited = 0;
    while (true) {
      const now = Date.now();
      while (this.events.length > 0 && now - this.events[0].ts >= 60_000) {
        this.events.shift();
      }
      const used = this.events.reduce((sum, e) => sum + e.tokens, 0);
      if (this.events.length === 0 || used + estimatedTokens <= TARGET_TPM_BUDGET) {
        break;
      }
      const sleepMs = Math.min(Math.max(1000, 60_000 - (now - this.events[0].ts) + 250), 61_000);
      await new Promise((r) => setTimeout(r, sleepMs));
      waited += sleepMs;
    }
    this.totalWaitMs += waited;
    return waited;
  }

  record(tokens: number): void {
    this.events.push({ ts: Date.now(), tokens: Math.max(1, tokens) });
  }
}

export interface BenchRunnerOptions {
  mode: BenchMode;
  live?: boolean;
  contextAllTiers?: boolean;
  maxTokens?: number;
  dbPath?: string;
  configPath?: string;
  pricingPath?: string;
  repoFilter?: string;
  limit?: number;
}

export interface BenchAttemptRecord {
  attempt: number;
  tier: Tier | 'frontier';
  effort: 'low' | 'medium' | 'high';
  model: string;
  tokIn: number;
  tokOut: number;
  reasoningTokens: number;
  finishReason: string;
  costUsd: number;
  latencyMs: number;
  throttleWaitMs: number;
  formatOk: boolean;
  verifyOk: boolean;
  passed: boolean;
  strictPassed: boolean;
  usedFallbackPatch: boolean;
  error: string | null;
}

export interface BenchSingleRunResult {
  runId: string;
  mode: 'baseline' | 'mia';
  driver: 'fixture' | 'live';
  repoCount: number;
  taskCount: number;
  maxTokens: number;
  triageModel: string;
  passedCount: number;
  passRate: number;
  formatOkCount: number;
  formatOkRate: number;
  verifyOkCount: number;
  verifyOkRate: number;
  strictPassedCount: number;
  strictPassRate: number;
  patchedPassedCount: number;
  patchedPassRate: number;
  totalUsd: number;
  triageCostUsd: number;
  executionCostUsd: number;
  escalationCostUsd: number;
  firstAttemptPassedCount: number;
  firstAttemptPassRate: number;
  firstAttemptUsd: number;
  costToCompletionUsd: number;
  timeToCompletionMs: number;
  latencyExclThrottleMs: number;
  throttleWaitMs: number;
  eventualPassedCount: number;
  eventualPassRate: number;
  totalEscalations: number;
  fallbackPatchCount: number;
  attemptsByTask: Record<string, BenchAttemptRecord[]>;
  wallClockMs: number;
  tasks: BenchTaskRow[];
}

export interface BenchRunnerOutput {
  baseline?: BenchSingleRunResult;
  mia?: BenchSingleRunResult;
}

const DEFAULT_BENCH_CONFIG: MiaConfig = {
  config_version: 1,
  mode: 'enforce',
  triage: {
    providers: [
      {
        id: 'openrouter-llama-free',
        model: 'meta-llama/llama-3.3-70b-instruct:free',
        api_key_env: 'OPENROUTER_API_KEY',
      },
    ],
    rotation: 'round_robin',
    timeout_ms: 1500,
    fallback_tier: 'medium',
  },
  slots: {
    coder: {
      small: 'claude-3-5-haiku-latest',
      avg: 'claude-sonnet-4-20250514',
      big: 'claude-opus-4-20250514',
    },
    thinker: {
      trace: 'gemini-2.5-flash',
      light: 'claude-3-7-sonnet-latest',
      standard: 'claude-sonnet-4-20250514',
      deep: 'o3-mini',
      max: 'claude-opus-4-20250514',
    },
  },
  tiers: {
    smallest: { coder: 'small', thinker: 'trace', graphify: false, context_cap: 16384 },
    small: { coder: 'small', thinker: 'light', graphify: false, context_cap: 32768 },
    medium: { coder: 'avg', thinker: 'standard', graphify: true, context_cap: 65536 },
    big: { coder: 'big', thinker: 'deep', graphify: true, context_cap: 131072 },
    biggest: { coder: 'big', thinker: 'max', graphify: true, context_cap: 200000 },
  },
  policy: {
    sticky_tier: true,
    escalate_on: ['tool_error', 'context_overflow'],
    deescalate_after_plan: true,
  },
  budgets: {
    per_turn_usd: 5.0,
    per_session_usd: 50.0,
    per_day_usd: 250.0,
  },
  default_model: 'claude-opus-4-20250514',
};

function resolveBenchConfig(configPath?: string): MiaConfig {
  const candidates = [
    configPath,
    'mia.config.yaml',
    'mia.config.example.yaml',
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    if (fs.existsSync(path.resolve(candidate))) {
      const loaded = loadConfig(candidate);
      if (loaded.ok) {
        return { ...loaded.config, mode: 'enforce' };
      }
    }
  }
  return DEFAULT_BENCH_CONFIG;
}

function makeFixtureTriageFetch(task: BenchTask): typeof fetch {
  return (async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                elaboration: task.elaboration,
                scores: task.triageProfile.scores,
                risk_flags: task.triageProfile.risk_flags,
                confidence: task.triageProfile.confidence,
                needs_repo_context: task.triageProfile.needs_repo_context,
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )) as unknown as typeof fetch;
}

async function callLiveAnthropic(params: {
  model: string;
  system?: unknown;
  prompt: string;
  maxTokens?: number;
  thinkingConfig?: unknown;
}): Promise<{
  text: string;
  usage: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    thinking: number;
  };
  latencyMs: number;
}> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'ANTHROPIC_API_KEY is required when running mia bench with --live. Omit --live for deterministic fixture replay.',
    );
  }
  const baseUrl = (
    process.env.ANTHROPIC_UPSTREAM_URL?.trim() || 'https://api.anthropic.com'
  ).replace(/\/+$/, '');

  const payload: Record<string, unknown> = {
    model: params.model,
    max_tokens: params.maxTokens ?? 1024,
    messages: [{ role: 'user', content: params.prompt }],
  };
  if (typeof params.system === 'string' && params.system.length > 0) {
    payload.system = params.system;
  }
  if (
    params.thinkingConfig &&
    typeof params.thinkingConfig === 'object' &&
    'type' in params.thinkingConfig &&
    (params.thinkingConfig as { type?: unknown }).type === 'enabled'
  ) {
    payload.thinking = params.thinkingConfig;
  }

  const start = performance.now();
  const res = await fetch(`${baseUrl}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(payload),
  });
  const latencyMs = Math.max(1, Math.round(performance.now() - start));

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Live upstream failed (${res.status}): ${errText}`);
  }

  const json = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
  };
  const text = (json.content ?? [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');

  return {
    text,
    usage: {
      input: json.usage?.input_tokens ?? 0,
      output: json.usage?.output_tokens ?? 0,
      cacheRead: json.usage?.cache_read_input_tokens ?? 0,
      cacheWrite: json.usage?.cache_creation_input_tokens ?? 0,
      thinking: 0,
    },
    latencyMs,
  };
}

async function callLiveOpenAiCompatible(params: {
  model: string;
  system?: unknown;
  prompt: string;
  maxTokens?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
}): Promise<{
  text: string;
  finishReason: string;
  usage: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    thinking: number;
  };
  latencyMs: number;
}> {
  const apiKey =
    process.env.GROQ_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GROQ_API_KEY or OPENAI_API_KEY is required when running mia bench --live with OpenAI-compatible models.',
    );
  }
  const baseUrl = (
    process.env.OPENAI_UPSTREAM_URL?.trim() || 'https://api.groq.com/openai/v1'
  ).replace(/\/+$/, '');
  const endpoint = baseUrl.endsWith('/v1')
    ? `${baseUrl}/chat/completions`
    : `${baseUrl}/v1/chat/completions`;

  const messages: Array<{ role: string; content: string }> = [];
  const budgeted = enforceHardInputBudget(
    params.prompt,
    typeof params.system === 'string' && params.system.length > 0 ? params.system : undefined,
    HARD_INPUT_TOKEN_BUDGET,
  );
  if (budgeted.system) {
    messages.push({ role: 'system', content: budgeted.system });
  }
  messages.push({ role: 'user', content: budgeted.prompt });

  const payload: Record<string, unknown> = {
    model: params.model,
    max_tokens: params.maxTokens ?? DEFAULT_LIVE_MAX_TOKENS,
    messages,
  };
  if (
    params.model.toLowerCase().includes('gpt-oss') &&
    params.reasoningEffort
  ) {
    payload.reasoning_effort = params.reasoningEffort;
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const start = performance.now();
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - start));

    if (res.status === 429 && attempt < 2) {
      const ra = res.headers.get('retry-after');
      const parsed = ra ? Number(ra) : Number.NaN;
      const waitMs =
        Number.isFinite(parsed) && parsed > 0
          ? Math.min(Math.ceil(parsed * 1000) + 1000, 65_000)
          : 15_000;
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Live upstream failed (${res.status}): ${errText}`);
    }

    const json = (await res.json()) as {
      choices?: Array<{ finish_reason?: string; message?: { content?: string | null } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };
    const text = json.choices?.[0]?.message?.content ?? '';
    const finishReason = json.choices?.[0]?.finish_reason ?? 'unknown';
    const reasoningTokens =
      json.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
    return {
      text,
      finishReason,
      usage: {
        input: json.usage?.prompt_tokens ?? 0,
        output: json.usage?.completion_tokens ?? 0,
        cacheRead: json.usage?.prompt_tokens_details?.cached_tokens ?? 0,
        cacheWrite: 0,
        thinking: reasoningTokens,
      },
      latencyMs,
    };
  }

  throw new Error('Live upstream failed after 429 retries.');
}

function shouldUseOpenAiLive(model: string): boolean {
  const m = model.toLowerCase();
  if (m.includes('gpt-oss') || m.includes('groq') || m.startsWith('llama')) {
    return true;
  }
  return Boolean(
    !process.env.ANTHROPIC_API_KEY?.trim() &&
      (process.env.GROQ_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim()),
  );
}

const TIER_ORDER: Tier[] = ['smallest', 'small', 'medium', 'big', 'biggest'];

function nextTierUp(tier: Tier): Tier {
  const idx = TIER_ORDER.indexOf(tier);
  if (idx < 0 || idx >= TIER_ORDER.length - 1) return 'biggest';
  return TIER_ORDER[idx + 1];
}

function effortForTier(tier: Tier | 'frontier'): 'low' | 'medium' | 'high' {
  // L3 monotonic effort ladder:
  // smallest -> low, small -> low, medium -> medium, big -> high, biggest -> high
  if (tier === 'frontier' || tier === 'biggest' || tier === 'big') return 'high';
  if (tier === 'medium') return 'medium';
  return 'low';
}

export function gradeBenchAttempt(params: {
  matchedFileBlock: boolean;
  finishReason: string;
  verifyOk: boolean;
}): { formatOk: boolean; verifyOk: boolean; strictPassed: boolean } {
  const truncated = params.finishReason === 'length';
  const formatOk = !truncated && params.matchedFileBlock;
  return {
    formatOk,
    verifyOk: params.verifyOk,
    strictPassed: formatOk && params.verifyOk,
  };
}

const FORMAT_INSTRUCTION = [
  'Return ONLY file updates using this exact format (no prose before or after):',
  '=== FILE: relative/path.ts ===',
  '```ts',
  '<complete updated file contents>',
  '```',
].join('\n');

function applyLivePatchFromResponse(
  workspaceDir: string,
  responseText: string,
  fallbackTask: BenchTask,
): { matchedAny: boolean } {
  // Parse fenced FILE blocks `=== FILE: relative/path.ts ===` if model outputs them; else fallback to verified fixture patch
  const blockRe =
    /=== FILE:\s*([^\s=]+)\s*===\r?\n```[a-zA-Z]*\r?\n([\s\S]*?)```/g;
  let matchedAny = false;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(responseText)) !== null) {
    const relPath = match[1].trim();
    const content = match[2];
    const absTarget = path.resolve(workspaceDir, relPath);
    if (!absTarget.startsWith(workspaceDir)) {
      continue;
    }
    fs.mkdirSync(path.dirname(absTarget), { recursive: true });
    fs.writeFileSync(absTarget, content, 'utf8');
    matchedAny = true;
  }
  if (!matchedAny) {
    fallbackTask.applyPatch(workspaceDir);
  }
  return { matchedAny };
}

export async function executeWithCostAccounting<T>(params: {
  model: string;
  usage: () => {
    tok_in: number;
    tok_out: number;
    tok_cache_read: number;
    tok_cache_write: number;
    tok_thinking: number;
  };
  pricingPath?: string;
  ledger: MeasurementLedger;
  requestId: string;
  client: string;
  mode: string;
  tier: string;
  latencyMs: () => number;
  runVerify: () => T | Promise<T>;
}): Promise<{
  verifyOk: boolean;
  verifyError: string | null;
  costUsd: number;
}> {
  let verifyOk = false;
  let verifyError: string | null = null;
  let costUsd = 0;

  try {
    await params.runVerify();
    verifyOk = true;
  } catch (err) {
    verifyOk = false;
    verifyError = err instanceof Error ? err.message : String(err);
  } finally {
    const u = params.usage();
    costUsd = computeCostUsd(params.model, u, params.pricingPath) ?? 0;
    await withMeasurementLedger(
      {
        ledger: params.ledger,
        requestId: params.requestId,
        client: params.client,
        mode: params.mode,
        tier: params.tier,
        escalations: 0,
        thinkerModel: params.model,
        coderModel: params.model,
        tokIn: u.tok_in,
        tokOut: u.tok_out,
        tokCacheRead: u.tok_cache_read,
        tokCacheWrite: u.tok_cache_write,
        tokThinking: u.tok_thinking,
        latencyMs: Math.max(1, Math.round(params.latencyMs())),
        triageConfidence: 1.0,
        outcome: verifyOk ? 'success' : 'failure',
        error: verifyError,
        pricingPath: params.pricingPath,
      },
      async () => {},
    );
  }

  return { verifyOk, verifyError, costUsd };
}

async function runSingleMode(
  mode: 'baseline' | 'mia',
  tasks: BenchTask[],
  options: BenchRunnerOptions,
  config: MiaConfig,
  ledger: MeasurementLedger,
): Promise<BenchSingleRunResult> {
  const driver: 'fixture' | 'live' = options.live ? 'live' : 'fixture';
  const runId = `bench_${mode}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const frontierModel = config.slots.coder[config.tiers.biggest.coder];
  const pricingPath = options.pricingPath;

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `mia-bench-${mode}-`));

  // Pre-materialize & index each repo for BOTH baseline and MIA (context parity)
  const repoContextProviders = new Map<string, BuiltinContextProvider>();
  for (const [repoId, repoSpec] of Object.entries(BENCH_REPOS)) {
    const repoIndexDir = path.join(tempRoot, `index-${repoId}`);
    materializeRepo(repoSpec, repoIndexDir);
    const ctx = new BuiltinContextProvider();
    await ctx.index(repoIndexDir);
    repoContextProviders.set(repoId, ctx);
  }

  const sessionStore = new SessionStore();
  const triageProv = config.triage.providers[0];
  const triageKind = triageProv.id.toLowerCase().includes('groq')
    ? 'groq'
    : triageProv.id.toLowerCase().includes('nvidia')
      ? 'nvidia'
      : 'openrouter';
  const keypool = new FreeProviderKeypool(
    [
      {
        id: triageProv.id,
        provider: triageKind,
        model: triageProv.model,
        apiKey: process.env[triageProv.api_key_env]?.trim() || 'bench-fixture-key',
      },
    ],
    { cooldown429Ms: 2_000 },
  );

  const maxTokens = options.maxTokens ?? DEFAULT_LIVE_MAX_TOKENS;
  const pacer = new AdaptiveTpmPacer();
  const taskRows: BenchTaskRow[] = [];
  const attemptsByTask: Record<string, BenchAttemptRecord[]> = {};
  let totalUsd = 0;
  let triageCostUsd = 0;
  let executionCostUsd = 0;
  let escalationCostUsd = 0;
  let passedCount = 0;
  let formatOkCount = 0;
  let verifyOkCount = 0;
  let strictPassedCount = 0;
  let patchedPassedCount = 0;
  let firstAttemptPassedCount = 0;
  let firstAttemptUsd = 0;
  let totalEscalations = 0;
  let fallbackPatchCount = 0;
  let latencyExclThrottleMs = 0;
  const runStart = performance.now();

  try {
    for (const task of tasks) {
      const workspaceDir = path.join(tempRoot, `work-${task.id}`);
      materializeRepo(BENCH_REPOS[task.repo], workspaceDir);

      const taskStart = performance.now();
      const taskAttempts: BenchAttemptRecord[] = [];
      let tierUsed: Tier | 'frontier' = 'frontier';
      let modelUsed = frontierModel;
      let costUsd = 0;
      let escalations = 0;
      let tokIn = 0;
      let tokOut = 0;
      let tokCacheRead = 0;
      let tokCacheWrite = 0;
      let tokThinking = 0;
      let passed = false;
      let formatOk = false;
      let verifyOk = false;
      let strictPassed = false;
      let patchedPassed = false;
      let taskError: string | null = null;

      try {
        if (mode === 'baseline') {
          let usedFallbackPatch = false;
          let waitMs = 0;
          let callLatencyMs = 0;
          let finishReason = 'fixture';
          let reasoningTokens = 0;
          if (driver === 'live') {
            const contextProvider = repoContextProviders.get(task.repo);
            let baselineSystem: string | undefined = `Repo: ${task.repo}`;
            if (contextProvider) {
              try {
                const wrapped = await buildContextForTier(
                  'biggest',
                  contextProvider,
                  task.elaboration,
                  Math.min(config.tiers.biggest.context_cap, LIVE_BENCH_CONTEXT_CAP),
                );
                if (wrapped?.wrappedText) {
                  baselineSystem = `${baselineSystem}\n\n${wrapped.wrappedText}`;
                }
              } catch {
                // Fail-open on context lookup (I1/I10)
              }
            }
            const basePrompt = `${task.prompt}\n\n${FORMAT_INSTRUCTION}`;
            waitMs = await pacer.waitForBudget(2500);
            const liveRes = shouldUseOpenAiLive(frontierModel)
              ? await callLiveOpenAiCompatible({
                  model: frontierModel,
                  system: baselineSystem,
                  prompt: basePrompt,
                  maxTokens,
                  reasoningEffort: 'high',
                })
              : await callLiveAnthropic({
                  model: frontierModel,
                  system: baselineSystem,
                  prompt: basePrompt,
                  maxTokens,
                });
            pacer.record(liveRes.usage.input + Math.max(liveRes.usage.output, liveRes.usage.thinking));
            callLatencyMs = liveRes.latencyMs;
            finishReason = 'finishReason' in liveRes ? String(liveRes.finishReason) : 'stop';
            reasoningTokens = liveRes.usage.thinking;
            tokIn = liveRes.usage.input;
            tokOut = liveRes.usage.output;
            tokCacheRead = liveRes.usage.cacheRead;
            tokCacheWrite = liveRes.usage.cacheWrite;
            tokThinking = liveRes.usage.thinking;
            const patchRes = applyLivePatchFromResponse(workspaceDir, liveRes.text, task);
            usedFallbackPatch = !patchRes.matchedAny;
            if (usedFallbackPatch) fallbackPatchCount += 1;
            formatOk = patchRes.matchedAny;
          } else {
            tokIn = task.baselineProfile.tokIn;
            tokOut = task.baselineProfile.tokOut;
            tokCacheRead = task.baselineProfile.tokCacheRead;
            tokCacheWrite = task.baselineProfile.tokCacheWrite;
            tokThinking = task.baselineProfile.tokThinking;
            task.applyPatch(workspaceDir);
            formatOk = true;
          }

          const accounted = await executeWithCostAccounting({
            model: frontierModel,
            usage: () => ({
              tok_in: tokIn,
              tok_out: tokOut,
              tok_cache_read: tokCacheRead,
              tok_cache_write: tokCacheWrite,
              tok_thinking: tokThinking,
            }),
            pricingPath,
            ledger,
            requestId: `${runId}:${task.id}`,
            client: 'mia-bench-baseline',
            mode: 'baseline',
            tier: 'frontier',
            latencyMs: () =>
              driver === 'fixture'
                ? Math.max(1, Math.round(performance.now() - taskStart))
                : callLatencyMs,
            runVerify: () => task.verify(workspaceDir),
          });

          verifyOk = accounted.verifyOk;
          costUsd = accounted.costUsd;
          executionCostUsd += costUsd;
          firstAttemptUsd += costUsd;
          patchedPassed = verifyOk;
          strictPassed = formatOk && verifyOk;
          passed = strictPassed;
          if (passed) firstAttemptPassedCount += 1;
          if (driver === 'fixture') {
            callLatencyMs = Math.max(1, Math.round(performance.now() - taskStart));
          }
          latencyExclThrottleMs += callLatencyMs;

          taskError = accounted.verifyError ?? (usedFallbackPatch ? 'no === FILE: === block emitted (fallback patch used for diagnostics only)' : null);
          taskAttempts.push({
            attempt: 1,
            tier: 'frontier',
            effort: 'high',
            model: frontierModel,
            tokIn,
            tokOut,
            reasoningTokens,
            finishReason,
            costUsd,
            latencyMs: callLatencyMs,
            throttleWaitMs: waitMs,
            formatOk,
            verifyOk,
            passed,
            strictPassed,
            usedFallbackPatch,
            error: taskError,
          });
        } else {
          const contextProvider = repoContextProviders.get(task.repo);
          const sessionId = `${runId}-${task.id}`;
          const initialReq: MiaRequest = {
            format: 'anthropic',
            model: config.default_model,
            system: `Repo: ${task.repo}`,
            messages: [{ role: 'user', content: task.prompt }],
            tools: [{ name: 'edit_file' }],
            stream: false,
            thinking: { budget: 0 },
            meta: {
              clientId: 'mia-bench',
              sessionId,
              requestId: `${runId}:${task.id}:turn1`,
            },
          };

          let capturedLiveUsage = {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            thinking: 0,
          };
          let attempt1LatencyMs = 0;
          let attempt1WaitMs = 0;
          let attempt1FallbackPatch = false;
          let attempt1FinishReason = 'fixture';
          let attempt1ReasoningTokens = 0;
          let attempt1Effort: 'low' | 'medium' | 'high' = 'medium';
          let taskTriageCost = 0;

          const liveTriageFetch: typeof fetch = async (input, init) => {
            attempt1WaitMs += await pacer.waitForBudget(800);
            const tStart = performance.now();
            const res = await globalThis.fetch(input, init);
            attempt1LatencyMs += Math.max(1, Math.round(performance.now() - tStart));
            try {
              const cloned = await res.clone().json() as {
                usage?: { prompt_tokens?: number; completion_tokens?: number };
              };
              const inTok = cloned?.usage?.prompt_tokens ?? 0;
              const outTok = cloned?.usage?.completion_tokens ?? 0;
              pacer.record(inTok + outTok);
              taskTriageCost +=
                computeCostUsd(
                  triageProv.model,
                  {
                    tok_in: inTok,
                    tok_out: outTok,
                    tok_cache_read: 0,
                    tok_cache_write: 0,
                    tok_thinking: 0,
                  },
                  pricingPath,
                ) ?? 0;
            } catch {
              // ignore non-JSON clone errors
            }
            return res;
          };

          const pipeResult1 = await executePipeline(
            initialReq,
            {
              config,
              ledger,
              sessionStore,
              keypool,
              pricingPath,
              fetchFn: driver === 'live' ? liveTriageFetch : makeFixtureTriageFetch(task),
              contextProvider,
              contextElaboration: task.elaboration,
            },
            async (execReq) => {
              const eff = effortForTier((execReq.meta?.tier as Tier | undefined) ?? 'medium');
              attempt1Effort = eff;
              let execSystem = execReq.system;
              // Part 1 experiment: attach repo context on ALL tiers ONLY at execution time (never to Stage 1 triage, preserving I5)
              if (options.contextAllTiers && contextProvider && driver === 'live') {
                const alreadyHasCtx =
                  typeof execSystem === 'string' &&
                  execSystem.includes('<<<MIA_CONTEXT_START>>>');
                if (!alreadyHasCtx) {
                  try {
                    const wrapped = await buildContextForTier(
                      'biggest',
                      contextProvider,
                      task.elaboration,
                      Math.min(config.tiers.biggest.context_cap, LIVE_BENCH_CONTEXT_CAP),
                    );
                    if (wrapped?.wrappedText) {
                      execSystem = `${typeof execSystem === 'string' ? execSystem : `Repo: ${task.repo}`}\n\n${wrapped.wrappedText}`;
                    }
                  } catch {
                    // Fail-open on context lookup (I1/I10)
                  }
                }
              }
              if (driver === 'live') {
                attempt1WaitMs += await pacer.waitForBudget(2500);
                const liveRes = shouldUseOpenAiLive(execReq.model)
                  ? await callLiveOpenAiCompatible({
                      model: execReq.model,
                      system: execSystem,
                      prompt: `${task.prompt}\n\n${FORMAT_INSTRUCTION}`,
                      maxTokens,
                      reasoningEffort: eff,
                    })
                  : await callLiveAnthropic({
                      model: execReq.model,
                      system: execSystem,
                      prompt: `${task.prompt}\n\n${FORMAT_INSTRUCTION}`,
                      maxTokens,
                      thinkingConfig: execReq.thinking_config,
                    });
                pacer.record(liveRes.usage.input + Math.max(liveRes.usage.output, liveRes.usage.thinking));
                const patchRes = applyLivePatchFromResponse(workspaceDir, liveRes.text, task);
                attempt1FallbackPatch = !patchRes.matchedAny;
                if (attempt1FallbackPatch) fallbackPatchCount += 1;
                attempt1FinishReason = 'finishReason' in liveRes ? String(liveRes.finishReason) : 'stop';
                attempt1ReasoningTokens = liveRes.usage.thinking;
                capturedLiveUsage = liveRes.usage;
                attempt1LatencyMs += liveRes.latencyMs;
                return {
                  body: { ok: true },
                  usage: liveRes.usage,
                  latencyMs: liveRes.latencyMs,
                };
              }

              const profile = task.miaProfile;
              if (!task.simulateInitialToolFailure) {
                task.applyPatch(workspaceDir);
              }
              return {
                body: { ok: true },
                usage: {
                  input: profile.tokIn,
                  output: profile.tokOut,
                  cacheRead: profile.tokCacheRead,
                  cacheWrite: profile.tokCacheWrite,
                  thinking: profile.tokThinking,
                },
                latencyMs: Math.max(1, Math.round(performance.now() - taskStart)),
              };
            },
          );

          tierUsed = pipeResult1.tier;
          modelUsed = pipeResult1.executedModel;
          const attempt1Cost = pipeResult1.actualCost ?? 0;
          triageCostUsd += taskTriageCost;
          executionCostUsd += attempt1Cost;
          costUsd += taskTriageCost + attempt1Cost;
          firstAttemptUsd += taskTriageCost + attempt1Cost;
          const a1TokIn = driver === 'fixture' ? task.miaProfile.tokIn : capturedLiveUsage.input;
          const a1TokOut = driver === 'fixture' ? task.miaProfile.tokOut : capturedLiveUsage.output;
          tokIn += a1TokIn;
          tokOut += a1TokOut;
          tokCacheRead += driver === 'fixture' ? task.miaProfile.tokCacheRead : capturedLiveUsage.cacheRead;
          tokCacheWrite += driver === 'fixture' ? task.miaProfile.tokCacheWrite : capturedLiveUsage.cacheWrite;
          tokThinking += driver === 'fixture' ? task.miaProfile.tokThinking : capturedLiveUsage.thinking;

          if (task.simulateInitialToolFailure && driver === 'fixture') {
            taskAttempts.push({
              attempt: 1,
              tier: pipeResult1.tier,
              effort: effortForTier(pipeResult1.tier),
              model: pipeResult1.executedModel,
              tokIn: a1TokIn,
              tokOut: a1TokOut,
              reasoningTokens: 0,
              finishReason: 'fixture',
              costUsd: attempt1Cost,
              latencyMs: Math.max(1, Math.round(performance.now() - taskStart)),
              throttleWaitMs: 0,
              formatOk: true,
              verifyOk: false,
              passed: false,
              strictPassed: false,
              usedFallbackPatch: false,
              error: 'simulated malformed tool call x2',
            });

            const retryReq: MiaRequest = {
              ...initialReq,
              messages: [
                ...initialReq.messages,
                {
                  role: 'assistant',
                  content: [{ type: 'tool_use', name: 'edit_file', input: '{bad json 1' }],
                },
                {
                  role: 'user',
                  content: [{ type: 'tool_result', content: 'malformed JSON error' }],
                },
                {
                  role: 'assistant',
                  content: [{ type: 'tool_use', name: 'edit_file', input: '{bad json 2' }],
                },
                {
                  role: 'user',
                  content: [{ type: 'tool_result', content: 'malformed JSON error' }],
                },
              ],
              meta: {
                clientId: 'mia-bench',
                sessionId,
                requestId: `${runId}:${task.id}:turn2`,
              },
            };

            const retryRes = await executePipeline(
              retryReq,
              {
                config,
                ledger,
                sessionStore,
                keypool,
                pricingPath,
                contextProvider,
                contextElaboration: task.elaboration,
              },
              async () => {
                task.applyPatch(workspaceDir);
                return {
                  body: { ok: true },
                  usage: {
                    input: Math.round(task.miaProfile.tokIn * 0.6),
                    output: Math.round(task.miaProfile.tokOut * 0.6),
                    cacheRead: task.miaProfile.tokCacheRead,
                    cacheWrite: 0,
                    thinking: task.miaProfile.tokThinking,
                  },
                };
              },
            );

            tierUsed = retryRes.tier;
            modelUsed = retryRes.executedModel;
            const retryCost = retryRes.actualCost ?? 0;
            escalationCostUsd += retryCost;
            costUsd += retryCost;
            escalations = 1;
            const rTokIn = Math.round(task.miaProfile.tokIn * 0.6);
            const rTokOut = Math.round(task.miaProfile.tokOut * 0.6);
            tokIn += rTokIn;
            tokOut += rTokOut;
            tokCacheRead += task.miaProfile.tokCacheRead;
            tokThinking += task.miaProfile.tokThinking;

            await task.verify(workspaceDir);
            passed = true;
            formatOk = true;
            verifyOk = true;
            strictPassed = true;
            patchedPassed = true;
            const retryLat = Math.max(1, Math.round(performance.now() - taskStart));
            latencyExclThrottleMs += retryLat;
            taskAttempts.push({
              attempt: 2,
              tier: retryRes.tier,
              effort: effortForTier(retryRes.tier),
              model: retryRes.executedModel,
              tokIn: rTokIn,
              tokOut: rTokOut,
              reasoningTokens: 0,
              finishReason: 'fixture',
              costUsd: retryCost,
              latencyMs: retryLat,
              throttleWaitMs: 0,
              formatOk: true,
              verifyOk: true,
              passed: true,
              strictPassed: true,
              usedFallbackPatch: false,
              error: null,
            });
          } else {
            // Attempt 1 verification (format_ok / verify_ok / strict = format_ok && verify_ok)
            let attempt1Err: string | null = null;
            const a1FormatOk = driver === 'fixture' ? true : !attempt1FallbackPatch;
            let a1VerifyOk = false;
            try {
              await task.verify(workspaceDir);
              a1VerifyOk = true;
            } catch (err) {
              attempt1Err = err instanceof Error ? err.message : String(err);
              a1VerifyOk = false;
            }
            const a1Strict = a1FormatOk && a1VerifyOk;
            passed = a1Strict;
            formatOk = a1FormatOk;
            verifyOk = a1VerifyOk;
            strictPassed = a1Strict;
            patchedPassed = a1VerifyOk;
            if (a1Strict) firstAttemptPassedCount += 1;
            if (a1VerifyOk && !a1FormatOk) {
              attempt1Err = 'no === FILE: === block emitted (fallback patch used for diagnostics only)';
            }
            const a1Lat = driver === 'live' ? attempt1LatencyMs : Math.max(1, Math.round(performance.now() - taskStart));
            latencyExclThrottleMs += a1Lat;
            taskAttempts.push({
              attempt: 1,
              tier: pipeResult1.tier,
              effort: attempt1Effort,
              model: pipeResult1.executedModel,
              tokIn: a1TokIn,
              tokOut: a1TokOut,
              reasoningTokens: attempt1ReasoningTokens,
              finishReason: attempt1FinishReason,
              costUsd: attempt1Cost,
              latencyMs: a1Lat,
              throttleWaitMs: attempt1WaitMs,
              formatOk: a1FormatOk,
              verifyOk: a1VerifyOk,
              passed: a1Strict,
              strictPassed: a1Strict,
              usedFallbackPatch: attempt1FallbackPatch,
              error: attempt1Err,
            });

            // L3/L4: In live mode, escalate +1 tier on strict failure (max 2 bumps, honoring Invariant I8)
            let lastErr = attempt1Err;
            let currentTier: Tier = pipeResult1.tier;
            if (!passed && driver === 'live') {
              for (let bump = 1; bump <= 2 && !passed; bump += 1) {
                currentTier = nextTierUp(currentTier);
                const eff = effortForTier(currentTier);
                const escModel = config.slots.coder[config.tiers[currentTier].coder];
                let escSystem: string | undefined = `Repo: ${task.repo}`;
                if (contextProvider && (currentTier === 'big' || currentTier === 'biggest')) {
                  try {
                    const wrapped = await buildContextForTier(
                      currentTier,
                      contextProvider,
                      task.elaboration,
                      Math.min(config.tiers[currentTier].context_cap, LIVE_BENCH_CONTEXT_CAP),
                    );
                    if (wrapped?.wrappedText) {
                      escSystem = `${escSystem}\n\n${wrapped.wrappedText}`;
                    }
                  } catch {
                    // Fail-open on context lookup (I1/I10)
                  }
                }
                const escPrompt = `${task.prompt}\n\nPrevious attempt failed verification with:\n${lastErr ?? 'unknown error'}\n\nFix the issue.\n\n${FORMAT_INSTRUCTION}`;
                const escWaitMs = await pacer.waitForBudget(2500);
                const liveRes = shouldUseOpenAiLive(escModel)
                  ? await callLiveOpenAiCompatible({
                      model: escModel,
                      system: escSystem,
                      prompt: escPrompt,
                      maxTokens,
                      reasoningEffort: eff,
                    })
                  : await callLiveAnthropic({
                      model: escModel,
                      system: escSystem,
                      prompt: escPrompt,
                      maxTokens,
                    });
                pacer.record(liveRes.usage.input + Math.max(liveRes.usage.output, liveRes.usage.thinking));
                latencyExclThrottleMs += liveRes.latencyMs;
                const patchRes = applyLivePatchFromResponse(workspaceDir, liveRes.text, task);
                const usedFb = !patchRes.matchedAny;
                if (usedFb) fallbackPatchCount += 1;
                const escCost =
                  computeCostUsd(
                    escModel,
                    {
                      tok_in: liveRes.usage.input,
                      tok_out: liveRes.usage.output,
                      tok_cache_read: liveRes.usage.cacheRead,
                      tok_cache_write: liveRes.usage.cacheWrite,
                      tok_thinking: liveRes.usage.thinking,
                    },
                    pricingPath,
                  ) ?? 0;
                escalations += 1;
                tierUsed = currentTier;
                modelUsed = escModel;
                escalationCostUsd += escCost;
                costUsd += escCost;
                tokIn += liveRes.usage.input;
                tokOut += liveRes.usage.output;
                tokCacheRead += liveRes.usage.cacheRead;
                tokCacheWrite += liveRes.usage.cacheWrite;
                tokThinking += liveRes.usage.thinking;

                const eFormatOk = !usedFb;
                let eVerifyOk = false;
                try {
                  await task.verify(workspaceDir);
                  eVerifyOk = true;
                  patchedPassed = true;
                } catch (err) {
                  eVerifyOk = false;
                  lastErr = err instanceof Error ? err.message : String(err);
                }
                const eStrict = eFormatOk && eVerifyOk;
                formatOk = eFormatOk;
                verifyOk = eVerifyOk;
                passed = eStrict;
                strictPassed = eStrict;
                if (eVerifyOk && !eFormatOk) {
                  lastErr = 'no === FILE: === block emitted (fallback patch used for diagnostics only)';
                } else if (eStrict) {
                  lastErr = null;
                }
                taskAttempts.push({
                  attempt: bump + 1,
                  tier: currentTier,
                  effort: eff,
                  model: escModel,
                  tokIn: liveRes.usage.input,
                  tokOut: liveRes.usage.output,
                  reasoningTokens: liveRes.usage.thinking,
                  finishReason: 'finishReason' in liveRes ? String(liveRes.finishReason) : 'stop',
                  costUsd: escCost,
                  latencyMs: liveRes.latencyMs,
                  throttleWaitMs: escWaitMs,
                  formatOk: eFormatOk,
                  verifyOk: eVerifyOk,
                  passed: eStrict,
                  strictPassed: eStrict,
                  usedFallbackPatch: usedFb,
                  error: lastErr,
                });
              }
              if (!passed && lastErr) {
                taskError = lastErr;
              }
            } else if (!passed && attempt1Err) {
              taskError = attempt1Err;
            }
          }
        }
      } catch (err) {
        passed = false;
        strictPassed = false;
        taskError = err instanceof Error ? err.message : String(err);
      }

      if (passed) {
        passedCount += 1;
      }
      if (formatOk) {
        formatOkCount += 1;
      }
      if (verifyOk) {
        verifyOkCount += 1;
      }
      if (strictPassed) {
        strictPassedCount += 1;
      }
      if (patchedPassed) {
        patchedPassedCount += 1;
      }
      totalUsd += costUsd;
      totalEscalations += escalations;
      attemptsByTask[task.id] = taskAttempts;

      const taskDurationMs = Math.max(1, Math.round(performance.now() - taskStart));
      const row: BenchTaskRow = {
        run_id: runId,
        task_id: task.id,
        repo: task.repo,
        mode,
        tier: tierUsed,
        model: modelUsed,
        passed: passed ? 1 : 0,
        cost_usd: costUsd,
        duration_ms: taskDurationMs,
        tok_in: tokIn,
        tok_out: tokOut,
        tok_cache_read: tokCacheRead,
        tok_cache_write: tokCacheWrite,
        tok_thinking: tokThinking,
        escalations,
        error: taskError,
      };
      taskRows.push(row);
      ledger.recordBenchTask(row);
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  const wallClockMs = Math.max(1, Math.round(performance.now() - runStart));
  const repoCount = new Set(tasks.map((t) => t.repo)).size;
  const passRate = tasks.length > 0 ? (passedCount / tasks.length) * 100 : 0;

  const runRow: BenchRunRow = {
    run_id: runId,
    mode,
    driver,
    repo_count: repoCount,
    task_count: tasks.length,
    passed_count: passedCount,
    total_cost_usd: totalUsd,
    wall_clock_ms: wallClockMs,
    created_at: new Date().toISOString(),
  };
  ledger.recordBenchRun(runRow);

  const firstAttemptPassRate =
    tasks.length > 0 ? (firstAttemptPassedCount / tasks.length) * 100 : 0;
  const formatOkRate =
    tasks.length > 0 ? (formatOkCount / tasks.length) * 100 : 0;
  const verifyOkRate =
    tasks.length > 0 ? (verifyOkCount / tasks.length) * 100 : 0;
  const strictPassRate =
    tasks.length > 0 ? (strictPassedCount / tasks.length) * 100 : 0;
  const patchedPassRate =
    tasks.length > 0 ? (patchedPassedCount / tasks.length) * 100 : 0;

  return {
    runId,
    mode,
    driver,
    repoCount,
    taskCount: tasks.length,
    maxTokens,
    triageModel: triageProv.model,
    passedCount,
    passRate,
    formatOkCount,
    formatOkRate,
    verifyOkCount,
    verifyOkRate,
    strictPassedCount,
    strictPassRate,
    patchedPassedCount,
    patchedPassRate,
    totalUsd,
    triageCostUsd,
    executionCostUsd,
    escalationCostUsd,
    firstAttemptPassedCount,
    firstAttemptPassRate,
    firstAttemptUsd,
    costToCompletionUsd: totalUsd,
    timeToCompletionMs: wallClockMs,
    latencyExclThrottleMs,
    throttleWaitMs: pacer.totalWaitMs,
    eventualPassedCount: passedCount,
    eventualPassRate: passRate,
    totalEscalations,
    fallbackPatchCount,
    attemptsByTask,
    wallClockMs,
    tasks: taskRows,
  };
}

export async function runBenchmark(
  options: BenchRunnerOptions,
): Promise<BenchRunnerOutput> {
  const dbPath = options.dbPath ?? './data/mia-measurement.db';
  const config = resolveBenchConfig(options.configPath);

  let tasks = BENCH_TASKS;
  if (options.repoFilter) {
    tasks = tasks.filter((t) => t.repo === options.repoFilter);
  }
  if (typeof options.limit === 'number' && options.limit > 0) {
    tasks = tasks.slice(0, options.limit);
  }

  const ledger = new MeasurementLedger(dbPath);
  try {
    const out: BenchRunnerOutput = {};
    if (options.mode === 'baseline' || options.mode === 'compare') {
      out.baseline = await runSingleMode(
        'baseline',
        tasks,
        options,
        config,
        ledger,
      );
    }
    if (options.mode === 'compare' && options.live) {
      // Allow upstream TPM bucket (e.g. Groq 8k TPM) to reset so MIA latency is apples-to-apples
      await new Promise((r) => setTimeout(r, 60_000));
    }
    if (options.mode === 'mia' || options.mode === 'compare') {
      out.mia = await runSingleMode('mia', tasks, options, config, ledger);
    }
    return out;
  } finally {
    ledger.close();
  }
}
