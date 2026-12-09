import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MiaRequest, MiaUsage } from '../src/canonical/types.js';
import { calculatePercentile, generateReportMarkdown } from '../src/cli/report.js';
import { MiaConfigSchema, type MiaConfig } from '../src/config/schema.js';
import { DEFAULT_MODE, resolveActiveMode } from '../src/core/modes.js';
import { executePipeline } from '../src/core/pipeline.js';
import { resetPricingCache } from '../src/ledger/cost.js';
import { MeasurementLedger } from '../src/ledger/db.js';
import { SessionStore } from '../src/session/store.js';
import { FreeProviderKeypool } from '../src/triage/keypool.js';

describe('MIA Pipeline E2E Integration & Mode Gates', () => {
  const tempDirs: string[] = [];
  let ledger: MeasurementLedger;
  let sessionStore: SessionStore;
  let keypool: FreeProviderKeypool;
  let pricingPath: string;

  function createTempPricing(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-e2e-pricing-'));
    tempDirs.push(dir);
    const p = path.join(dir, 'pricing.yaml');
    fs.writeFileSync(
      p,
      `
models:
  claude-sonnet-4-20250514:
    input_per_1m: 3.00
    output_per_1m: 15.00
    cache_read_per_1m: 0.30
    cache_write_per_1m: 3.75
    thinking_per_1m: 15.00
  claude-opus-4-20250514:
    input_per_1m: 15.00
    output_per_1m: 75.00
    cache_read_per_1m: 1.50
    cache_write_per_1m: 18.75
    thinking_per_1m: 75.00
  claude-3-5-haiku-latest:
    input_per_1m: 0.80
    output_per_1m: 4.00
    cache_read_per_1m: 0.08
    cache_write_per_1m: 1.00
    thinking_per_1m: 4.00
`,
      'utf8',
    );
    return p;
  }

  function getTestConfig(mode: 'shadow' | 'advise' | 'enforce' = 'shadow'): MiaConfig {
    return {
      config_version: 1,
      mode,
      triage: {
        providers: [
          {
            id: 'p1',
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
        escalate_on: ['tool_error'],
        deescalate_after_plan: true,
      },
      budgets: {
        per_turn_usd: 1.0,
        per_session_usd: 10.0,
        per_day_usd: 50.0,
      },
      default_model: 'claude-sonnet-4-20250514',
    };
  }

  function makeTriageFetchMock(
    scores: {
      scope: number;
      novelty: number;
      reasoning_depth: number;
      risk: number;
      ambiguity: number;
      context_dependency: number;
    },
    riskFlags: string[] = [],
    confidence = 0.92,
    needsRepoContext = false,
  ): typeof fetch {
    return (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  elaboration: 'Task complexity triage',
                  scores,
                  risk_flags: riskFlags,
                  confidence,
                  needs_repo_context: needsRepoContext,
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch;
  }

  beforeEach(() => {
    resetPricingCache();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-e2e-db-'));
    tempDirs.push(dbDir);
    ledger = new MeasurementLedger(path.join(dbDir, 'test.db'));
    sessionStore = new SessionStore();
    keypool = new FreeProviderKeypool([
      { id: 'p1', provider: 'openrouter', model: 'llama-3.3', apiKey: 'test-key' },
    ]);
    pricingPath = createTempPricing();
  });

  afterEach(() => {
    ledger.close();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('defaults mode to shadow in schema and mode resolver', () => {
    const cfg = getTestConfig();
    const { mode: _omitted, ...withoutMode } = cfg;
    const parsed = MiaConfigSchema.parse(withoutMode);
    expect(parsed.mode).toBe('shadow');
    expect(DEFAULT_MODE).toBe('shadow');
    expect(resolveActiveMode(parsed)).toBe('shadow');
  });

  it('shadow mode: real Claude Code session routes to default_model unchanged, runs triage async, records actual & would_have_cost, and generates "would have saved $X (Y%)" report line', async () => {
    const config = getTestConfig('shadow');
    const clientModelsSeen: string[] = [];

    // Delayed triage mock (100ms) proving shadow mode does NOT wait on triage on critical path
    let triageCalls = 0;
    const slowTriageFetch = (async () => {
      triageCalls += 1;
      await new Promise((r) => setTimeout(r, 80));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  elaboration: 'Simple README typo edit',
                  scores: {
                    scope: 1,
                    novelty: 0,
                    reasoning_depth: 1,
                    risk: 0,
                    ambiguity: 0,
                    context_dependency: 0,
                  },
                  risk_flags: [],
                  confidence: 0.95,
                  needs_repo_context: false,
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const systemPrompt = 'You are Claude Code.';
    const turn1Req: MiaRequest = {
      format: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      system: systemPrompt,
      messages: [{ role: 'user', content: 'Fix typo in README.md line 4' }],
      tools: [{ name: 'edit_file' }],
      stream: false,
      thinking: { budget: 0 },
      meta: { client: 'claude-code', clientId: 'cc-session-1' },
    };

    const forwardFn = async (executedReq: MiaRequest) => {
      clientModelsSeen.push(executedReq.model);
      const usage: MiaUsage = {
        input: 40_000,
        output: 3_000,
        cacheRead: 120_000,
        cacheWrite: 10_000,
        thinking: 0,
      };
      return {
        body: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_1', name: 'edit_file', input: {} }],
        },
        usage,
        latencyMs: 5,
      };
    };

    const startTurn1 = performance.now();
    const res1 = await executePipeline(
      turn1Req,
      { config, ledger, sessionStore, keypool, pricingPath, fetchFn: slowTriageFetch },
      forwardFn,
    );
    const turn1Elapsed = performance.now() - startTurn1;

    // Must return WITHOUT waiting 80ms for async triage
    expect(turn1Elapsed).toBeLessThan(65);
    expect(res1.classification).toBe('NEW_TURN');
    expect(res1.executedModel).toBe('claude-sonnet-4-20250514');

    // Wait for async shadow triage backfill to complete
    await res1.shadowTriagePromise;
    expect(triageCalls).toBe(1);

    // Continuation (tool_result) reuses sticky tier and skips triage completely
    const contReq: MiaRequest = {
      format: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      system: systemPrompt,
      messages: [
        { role: 'user', content: 'Fix typo in README.md line 4' },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_1', name: 'edit_file', input: {} }],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'Updated README.md' }],
        },
      ],
      tools: [{ name: 'edit_file' }],
      stream: false,
      thinking: { budget: 0 },
      meta: { client: 'claude-code', clientId: 'cc-session-1' },
    };

    const res2 = await executePipeline(
      contReq,
      { config, ledger, sessionStore, keypool, pricingPath, fetchFn: slowTriageFetch },
      forwardFn,
    );
    expect(res2.classification).toBe('CONTINUATION');
    expect(triageCalls).toBe(1); // Triage skipped on continuation!
    expect(clientModelsSeen).toEqual([
      'claude-sonnet-4-20250514',
      'claude-sonnet-4-20250514',
    ]);

    const events = ledger.getEvents();
    expect(events).toHaveLength(2);
    for (const ev of events) {
      expect(ev.cost_usd).not.toBeNull();
      expect(ev.would_have_cost).not.toBeNull();
      expect(ev.would_have_cost!).toBeLessThan(ev.cost_usd!);
    }

    const reportMd = generateReportMarkdown(events);
    expect(reportMd).toMatch(/would have saved \$\d+\.\d{4} \(\d+\.\d%\)/);
  });

  it('GATE: shadow mode adds <10ms p95 overhead to continuations', async () => {
    const config = getTestConfig('shadow');
    const systemPrompt = 'You are Claude Code.';
    const overheads: number[] = [];

    // Seed session via NEW_TURN
    const initReq: MiaRequest = {
      format: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      system: systemPrompt,
      messages: [{ role: 'user', content: 'Rename variable x to userCount' }],
      tools: [],
      stream: false,
      thinking: { budget: 0 },
      meta: { clientId: 'bench-sess' },
    };
    const resInit = await executePipeline(
      initReq,
      {
        config,
        ledger,
        sessionStore,
        keypool,
        pricingPath,
        fetchFn: makeTriageFetchMock({
          scope: 1,
          novelty: 0,
          reasoning_depth: 1,
          risk: 0,
          ambiguity: 0,
          context_dependency: 0,
        }),
      },
      async () => ({
        body: { ok: true },
        usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, thinking: 0 },
        latencyMs: 1,
      }),
    );
    await resInit.shadowTriagePromise;

    // Run 25 continuation calls and check p95 overheadMs < 10ms
    for (let i = 0; i < 25; i += 1) {
      const contReq: MiaRequest = {
        format: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        system: systemPrompt,
        messages: [
          { role: 'user', content: 'Rename variable x to userCount' },
          { role: 'assistant', content: `Step ${i}` },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: `t_${i}`, content: 'ok' }],
          },
        ],
        tools: [],
        stream: false,
        thinking: { budget: 0 },
        meta: { clientId: 'bench-sess' },
      };

      const res = await executePipeline(
        contReq,
        { config, ledger, sessionStore, keypool, pricingPath },
        async () => ({
          body: { ok: true },
          usage: { input: 500, output: 50, cacheRead: 0, cacheWrite: 0, thinking: 0 },
          latencyMs: 1,
        }),
      );
      expect(res.classification).toBe('CONTINUATION');
      overheads.push(res.overheadMs);
    }

    const sorted = [...overheads].sort((a, b) => a - b);
    const p95 = calculatePercentile(sorted, 95);
    expect(p95).toBeLessThan(10);
  });

  it('advise mode: routes to default_model unchanged and emits suggested tier in response headers', async () => {
    const config = getTestConfig('advise');
    const req: MiaRequest = {
      format: 'anthropic',
      model: 'client-requested-model',
      messages: [{ role: 'user', content: 'Refactor auth middleware' }],
      tools: [],
      stream: false,
      thinking: { budget: 0 },
      meta: { clientId: 'advise-client' },
    };

    let executedModel = '';
    const res = await executePipeline(
      req,
      {
        config,
        ledger,
        sessionStore,
        keypool,
        pricingPath,
        fetchFn: makeTriageFetchMock(
          { scope: 2, novelty: 1, reasoning_depth: 2, risk: 2, ambiguity: 1, context_dependency: 1 },
          ['auth'],
        ),
      },
      async (executedReq) => {
        executedModel = executedReq.model;
        await new Promise((r) => setTimeout(r, 15));
        return {
          body: { ok: true },
          usage: { input: 2000, output: 500, cacheRead: 0, cacheWrite: 0, thinking: 0 },
          latencyMs: 15,
        };
      },
    );
    await res.shadowTriagePromise;

    expect(executedModel).toBe('claude-sonnet-4-20250514');
    expect(res.headers['X-Mia-Mode']).toBe('advise');
    expect(res.headers['X-Mia-Suggested-Tier']).toBe('big');
  });

  it('enforce mode: NEW_TURN routes triage -> policy -> slot model switch in ledger; CONTINUATION skips triage and preserves sticky tier', async () => {
    const config = getTestConfig('enforce');
    const systemPrompt = 'You are an agent.';
    let triageInvocations = 0;

    const countingFetch = (async (...args: Parameters<typeof fetch>) => {
      triageInvocations += 1;
      return makeTriageFetchMock(
        {
          scope: 4,
          novelty: 3,
          reasoning_depth: 4,
          risk: 5,
          ambiguity: 3,
          context_dependency: 3,
        },
        ['payments'],
        0.9,
        true,
      )(...args);
    }) as unknown as typeof fetch;

    const req1: MiaRequest = {
      format: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      system: systemPrompt,
      messages: [{ role: 'user', content: 'Refactor Stripe billing webhook verification' }],
      tools: [{ name: 'edit_file' }],
      stream: false,
      thinking: { budget: 0 },
      meta: { clientId: 'enforce-client' },
    };

    const modelsExecuted: string[] = [];
    const forwardFn = async (executedReq: MiaRequest) => {
      modelsExecuted.push(executedReq.model);
      return {
        body: { ok: true },
        usage: { input: 5000, output: 1000, cacheRead: 0, cacheWrite: 0, thinking: 0 },
        latencyMs: 80,
      };
    };

    const res1 = await executePipeline(
      req1,
      { config, ledger, sessionStore, keypool, pricingPath, fetchFn: countingFetch },
      forwardFn,
    );

    expect(res1.classification).toBe('NEW_TURN');
    expect(triageInvocations).toBe(1);
    expect(res1.tier).toBe('big');
    expect(modelsExecuted[0]).toBe('claude-opus-4-20250514');

    // Continuation reuses sticky tier 'big' WITHOUT calling triage
    const req2: MiaRequest = {
      format: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      system: systemPrompt,
      messages: [
        { role: 'user', content: 'Refactor Stripe billing webhook verification' },
        { role: 'assistant', content: 'Applying patch...' },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', content: 'patch applied' }],
        },
      ],
      tools: [{ name: 'edit_file' }],
      stream: false,
      thinking: { budget: 0 },
      meta: { clientId: 'enforce-client' },
    };

    const res2 = await executePipeline(
      req2,
      { config, ledger, sessionStore, keypool, pricingPath, fetchFn: countingFetch },
      forwardFn,
    );

    expect(res2.classification).toBe('CONTINUATION');
    expect(triageInvocations).toBe(1); // Skipped triage completely
    expect(modelsExecuted[1]).toBe('claude-opus-4-20250514');

    const events = ledger.getEvents();
    expect(events).toHaveLength(2);
    expect(events[0].coder_model).toBe('claude-opus-4-20250514');
    expect(events[1].coder_model).toBe('claude-opus-4-20250514');
    expect(events[0].coder_model).not.toBe(config.default_model);
  });

  it('Invariant I10 & I9: internal policy error fails open to default_model loudly and upstream error still emits a failure ledger row', async () => {
    const config = getTestConfig('enforce');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const req: MiaRequest = {
      format: 'anthropic',
      model: 'custom-model',
      messages: [{ role: 'user', content: 'Test fail open' }],
      tools: [],
      stream: false,
      thinking: { budget: 0 },
      meta: { clientId: 'i10-client' },
    };

    let executedModel = '';
    const res = await executePipeline(
      req,
      {
        config,
        ledger,
        sessionStore,
        keypool,
        pricingPath,
        beforePolicyHook: () => {
          throw new Error('Simulated policy crash');
        },
      },
      async (executedReq) => {
        executedModel = executedReq.model;
        return {
          body: { ok: true },
          usage: { input: 500, output: 100, cacheRead: 0, cacheWrite: 0, thinking: 0 },
          latencyMs: 15,
        };
      },
    );

    expect(executedModel).toBe(config.default_model);
    expect(res.executedModel).toBe(config.default_model);
    expect(errorSpy).toHaveBeenCalled();
    expect(errorSpy.mock.calls.some((args) => String(args[0]).includes('I10 Fail-Open'))).toBe(true);
    errorSpy.mockRestore();

    // Verify I9 failure recording when upstream throws
    await expect(
      executePipeline(
        req,
        { config, ledger, sessionStore, keypool, pricingPath },
        async () => {
          throw new Error('upstream 503');
        },
      ),
    ).rejects.toThrow('upstream 503');

    const events = ledger.getEvents();
    expect(events).toHaveLength(2);
    expect(events[0].outcome).toBe('failure');
    expect(events[0].error).toBe('upstream 503');
    expect(events[1].outcome).toBe('success');
  });

  it('GATE (A4): fail-open error logger redacts API keys, Bearer tokens, and auth headers', async () => {
    const config = getTestConfig('enforce');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakeAnthropicKey = 'sk-ant-api03-super-secret-leak-test-9999';
    const fakeBearer = 'Bearer tok_live_should_never_appear_in_logs';

    const req: MiaRequest = {
      format: 'anthropic',
      model: 'custom-model',
      messages: [{ role: 'user', content: 'Test key redaction on fail-open' }],
      tools: [],
      stream: false,
      thinking: { budget: 0 },
      meta: { clientId: 'a4-client' },
    };

    try {
      await executePipeline(
        req,
        {
          config,
          ledger,
          sessionStore,
          keypool,
          pricingPath,
          beforePolicyHook: () => {
            throw new Error(
              `Upstream error with x-api-key=${fakeAnthropicKey} and ${fakeBearer}`,
            );
          },
        },
        async () => ({
          body: { ok: true },
          usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, thinking: 0 },
          latencyMs: 5,
        }),
      );

      const logged = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(logged).toContain('I10 Fail-Open');
      expect(logged).not.toContain(fakeAnthropicKey);
      expect(logged).not.toContain('tok_live_should_never_appear_in_logs');
      expect(logged).toContain('[REDACTED_');
    } finally {
      errorSpy.mockRestore();
    }
  });
});
