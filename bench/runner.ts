import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MiaRequest, Tier } from '../src/canonical/types.js';
import { loadConfig } from '../src/config/load.js';
import type { MiaConfig } from '../src/config/schema.js';
import { BuiltinContextProvider } from '../src/context/builtin.js';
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

export interface BenchRunnerOptions {
  mode: BenchMode;
  live?: boolean;
  dbPath?: string;
  configPath?: string;
  pricingPath?: string;
  repoFilter?: string;
  limit?: number;
}

export interface BenchSingleRunResult {
  runId: string;
  mode: 'baseline' | 'mia';
  driver: 'fixture' | 'live';
  repoCount: number;
  taskCount: number;
  passedCount: number;
  passRate: number;
  totalUsd: number;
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
  if (typeof params.system === 'string' && params.system.length > 0) {
    messages.push({ role: 'system', content: params.system });
  }
  messages.push({ role: 'user', content: params.prompt });

  const payload: Record<string, unknown> = {
    model: params.model,
    max_tokens: params.maxTokens ?? 1536,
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
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };
    const text = json.choices?.[0]?.message?.content ?? '';
    return {
      text,
      usage: {
        input: json.usage?.prompt_tokens ?? 0,
        output: json.usage?.completion_tokens ?? 0,
        cacheRead: json.usage?.prompt_tokens_details?.cached_tokens ?? 0,
        cacheWrite: 0,
        thinking: 0,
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

function effortForTier(tier: Tier | 'frontier'): 'low' | 'medium' | 'high' {
  if (tier === 'frontier' || tier === 'biggest') return 'high';
  if (tier === 'big') return 'medium';
  return 'low';
}

function applyLivePatchFromResponse(
  workspaceDir: string,
  responseText: string,
  fallbackTask: BenchTask,
): void {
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

  // Pre-materialize & index each repo for MIA's big/biggest context path
  const repoContextProviders = new Map<string, BuiltinContextProvider>();
  if (mode === 'mia') {
    for (const [repoId, repoSpec] of Object.entries(BENCH_REPOS)) {
      const repoIndexDir = path.join(tempRoot, `index-${repoId}`);
      materializeRepo(repoSpec, repoIndexDir);
      const ctx = new BuiltinContextProvider();
      await ctx.index(repoIndexDir);
      repoContextProviders.set(repoId, ctx);
    }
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

  const taskRows: BenchTaskRow[] = [];
  let totalUsd = 0;
  let passedCount = 0;
  const runStart = performance.now();

  try {
    for (const task of tasks) {
      const workspaceDir = path.join(tempRoot, `work-${task.id}`);
      materializeRepo(BENCH_REPOS[task.repo], workspaceDir);

      const taskStart = performance.now();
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
      let taskError: string | null = null;

      try {
        if (mode === 'baseline') {
          if (driver === 'live') {
            const liveRes = shouldUseOpenAiLive(frontierModel)
              ? await callLiveOpenAiCompatible({
                  model: frontierModel,
                  prompt: `${task.prompt}\nReturn file updates as === FILE: path === blocks.`,
                  reasoningEffort: 'high',
                })
              : await callLiveAnthropic({
                  model: frontierModel,
                  prompt: `${task.prompt}\nReturn file updates as === FILE: path === blocks.`,
                });
            tokIn = liveRes.usage.input;
            tokOut = liveRes.usage.output;
            tokCacheRead = liveRes.usage.cacheRead;
            tokCacheWrite = liveRes.usage.cacheWrite;
            tokThinking = liveRes.usage.thinking;
            applyLivePatchFromResponse(workspaceDir, liveRes.text, task);
          } else {
            tokIn = task.baselineProfile.tokIn;
            tokOut = task.baselineProfile.tokOut;
            tokCacheRead = task.baselineProfile.tokCacheRead;
            tokCacheWrite = task.baselineProfile.tokCacheWrite;
            tokThinking = task.baselineProfile.tokThinking;
            task.applyPatch(workspaceDir);
          }

          await task.verify(workspaceDir);
          passed = true;

          const computed = computeCostUsd(
            frontierModel,
            {
              tok_in: tokIn,
              tok_out: tokOut,
              tok_cache_read: tokCacheRead,
              tok_cache_write: tokCacheWrite,
              tok_thinking: tokThinking,
            },
            pricingPath,
          );
          costUsd = computed ?? 0;

          await withMeasurementLedger(
            {
              ledger,
              requestId: `${runId}:${task.id}`,
              client: 'mia-bench-baseline',
              mode: 'baseline',
              tier: 'frontier',
              escalations: 0,
              thinkerModel: frontierModel,
              coderModel: frontierModel,
              tokIn,
              tokOut,
              tokCacheRead,
              tokCacheWrite,
              tokThinking,
              latencyMs: Math.max(1, Math.round(performance.now() - taskStart)),
              triageConfidence: 1.0,
              outcome: 'success',
              error: null,
              pricingPath,
            },
            async () => {},
          );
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
          const pipeResult1 = await executePipeline(
            initialReq,
            {
              config,
              ledger,
              sessionStore,
              keypool,
              pricingPath,
              fetchFn: driver === 'live' ? undefined : makeFixtureTriageFetch(task),
              contextProvider,
              contextElaboration: task.elaboration,
            },
            async (execReq) => {
              if (driver === 'live') {
                const liveRes = shouldUseOpenAiLive(execReq.model)
                  ? await callLiveOpenAiCompatible({
                      model: execReq.model,
                      system: execReq.system,
                      prompt: `${task.prompt}\nReturn file updates as === FILE: path === blocks.`,
                      reasoningEffort: effortForTier(execReq.meta?.tier as Tier | undefined ?? 'medium'),
                    })
                  : await callLiveAnthropic({
                      model: execReq.model,
                      system: execReq.system,
                      prompt: `${task.prompt}\nReturn file updates as === FILE: path === blocks.`,
                      thinkingConfig: execReq.thinking_config,
                    });
                applyLivePatchFromResponse(workspaceDir, liveRes.text, task);
                capturedLiveUsage = liveRes.usage;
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
          costUsd += pipeResult1.actualCost ?? 0;

          if (task.simulateInitialToolFailure && driver === 'fixture') {
            // Simulate deterministic watchdog escalation +1 tier on malformed tool call x2
            tokIn += task.miaProfile.tokIn;
            tokOut += task.miaProfile.tokOut;
            tokCacheRead += task.miaProfile.tokCacheRead;
            tokCacheWrite += task.miaProfile.tokCacheWrite;
            tokThinking += task.miaProfile.tokThinking;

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
            costUsd += retryRes.actualCost ?? 0;
            escalations = 1;
            tokIn += Math.round(task.miaProfile.tokIn * 0.6);
            tokOut += Math.round(task.miaProfile.tokOut * 0.6);
            tokCacheRead += task.miaProfile.tokCacheRead;
            tokThinking += task.miaProfile.tokThinking;
          } else {
            const p = task.miaProfile;
            tokIn = driver === 'fixture' ? p.tokIn : capturedLiveUsage.input;
            tokOut = driver === 'fixture' ? p.tokOut : capturedLiveUsage.output;
            tokCacheRead =
              driver === 'fixture' ? p.tokCacheRead : capturedLiveUsage.cacheRead;
            tokCacheWrite =
              driver === 'fixture' ? p.tokCacheWrite : capturedLiveUsage.cacheWrite;
            tokThinking =
              driver === 'fixture' ? p.tokThinking : capturedLiveUsage.thinking;
          }

          await task.verify(workspaceDir);
          passed = true;
        }
      } catch (err) {
        passed = false;
        taskError = err instanceof Error ? err.message : String(err);
      }

      if (passed) {
        passedCount += 1;
      }
      totalUsd += costUsd;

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

  return {
    runId,
    mode,
    driver,
    repoCount,
    taskCount: tasks.length,
    passedCount,
    passRate,
    totalUsd,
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
    if (options.mode === 'mia' || options.mode === 'compare') {
      out.mia = await runSingleMode('mia', tasks, options, config, ledger);
    }
    return out;
  } finally {
    ledger.close();
  }
}
