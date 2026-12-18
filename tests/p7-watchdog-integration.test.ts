import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MiaConfig } from '../src/config/schema.js';
import { startIngressServer } from '../src/ingress/server.js';
import { MeasurementLedger } from '../src/ledger/db.js';
import { withMeasurementLedger } from '../src/ledger/record.js';
import { deriveSessionAndTurnKeys } from '../src/session/keys.js';
import { SessionStore } from '../src/session/store.js';
import { FreeProviderKeypool } from '../src/triage/keypool.js';
import { extractTurnSignals } from '../src/watchdog/signals.js';

function makeConfig(mode: 'shadow' | 'enforce'): MiaConfig {
  return {
    config_version: 1,
    mode,
    triage: {
      providers: [
        {
          id: 'or-free',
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
      per_turn_usd: 0.50,
      per_session_usd: 3.00,
      per_day_usd: 15.00,
    },
    default_model: 'claude-sonnet-4-20250514',
  };
}

describe('P7 Watchdog Signals, Hard Budgets (SQLite), and Ingress Integration (Shadow vs Enforce)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  it('A: extracts signals from realistic Claude Code tool_use / tool_result fixtures', () => {
    // Exact: malformed tool_use input JSON
    // Heuristic: Claude Code Edit/Write tool input path keys + Bash tool_result test failure strings
    const signals = extractTurnSignals([
      { role: 'user', content: 'Fix auth bug and run tests' },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'toolu_01', name: 'Edit', input: { file_path: 'src/auth.ts', old_string: 'a', new_string: 'b' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_01', content: 'File edited successfully.' },
        ],
      },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'toolu_02', name: 'Bash', input: { command: 'pnpm test' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_02', content: 'Test failed: AssertionError: expected 401 to be 200' },
        ],
      },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'toolu_03', name: 'Write', input: '{"file_path": "src/auth.ts"' }, // malformed JSON
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_03', content: 'tool_use_error: Invalid JSON arguments' },
        ],
      },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'toolu_04', name: 'Edit', input: { file_path: 'src/auth.ts' } },
          { type: 'tool_use', id: 'toolu_05', name: 'Bash', input: { command: 'pnpm test' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_05', content: 'vitest failed: exited with code 1' },
        ],
      },
    ]);

    expect(signals.malformedToolCalls).toBe(2);
    expect(signals.consecutiveTestFailures).toBe(2);
    expect(signals.sameFileEdits).toBe(2);
  });

  it('E: enforce mode escalates mid-turn on CONTINUATION despite I4 stickiness; shadow mode observes without switching', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const forwardedModels: string[] = [];

    const upstream = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string };
        forwardedModels.push(parsed.model);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg_1', model: parsed.model, usage: { input_tokens: 50, output_tokens: 10 } }));
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => upstream.close(() => r())));
    const addr = upstream.address() as AddressInfo;

    const triageSmallFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  elaboration: 'Simple edit',
                  scores: { scope: 1, novelty: 1, reasoning_depth: 1, risk: 1, ambiguity: 1, context_dependency: 1 },
                  risk_flags: [],
                  confidence: 0.9,
                  needs_repo_context: false,
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );

    // 1. Enforce mode: NEW_TURN -> small (haiku); CONTINUATION w/ 2 malformed tool calls -> escalates to medium (sonnet)
    const enforceLedger = new MeasurementLedger(':memory:');
    cleanups.push(() => enforceLedger.close());

    const enforceProxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: `http://127.0.0.1:${addr.port}`,
      enableOpenAi: false,
      config: makeConfig('enforce'),
      ledger: enforceLedger,
      sessionStore: new SessionStore(),
      keypool: new FreeProviderKeypool([{ id: 'or-1', provider: 'openrouter', model: 'm1', apiKey: 'sk-or-test' }]),
      triageFetchFn: triageSmallFetch,
    });
    cleanups.push(() => enforceProxy.close());

    const turn1 = {
      model: 'claude-opus-4-20250514',
      stream: false,
      messages: [{ role: 'user', content: 'Edit file' }],
    };
    const r1 = await fetch(`http://${enforceProxy.host}:${enforceProxy.port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(turn1),
    });
    expect(r1.status).toBe(200);
    expect(forwardedModels[0]).toBe('claude-3-5-haiku-latest'); // small tier

    const turn1Continuation = {
      model: 'claude-opus-4-20250514',
      stream: false,
      messages: [
        { role: 'user', content: 'Edit file' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: '{bad' }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'tool_use_error: invalid json' }] },
      ],
    };
    const r2 = await fetch(`http://${enforceProxy.host}:${enforceProxy.port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(turn1Continuation),
    });
    expect(r2.status).toBe(200);
    expect(forwardedModels[1]).toBe('claude-sonnet-4-20250514'); // escalated small -> medium!
    expect(infoSpy.mock.calls.some((c) => String(c[0]).includes('Mid-turn model escalation triggered'))).toBe(true);

    const events = enforceLedger.getEvents();
    expect(events[0].escalations).toBe(1);

    // 2. Shadow mode: never switches models on identical continuation
    const shadowProxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: `http://127.0.0.1:${addr.port}`,
      enableOpenAi: false,
      config: makeConfig('shadow'),
      sessionStore: new SessionStore(),
      keypool: new FreeProviderKeypool([]),
    });
    cleanups.push(() => shadowProxy.close());

    await fetch(`http://${shadowProxy.host}:${shadowProxy.port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(turn1),
    });
    await fetch(`http://${shadowProxy.host}:${shadowProxy.port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(turn1Continuation),
    });
    expect(forwardedModels[2]).toBe('claude-opus-4-20250514');
    expect(forwardedModels[3]).toBe('claude-opus-4-20250514');
  });

  it('D: SQLite-seeded hard budgets (per_turn, per_session, per_day) enforce downgrade or explicit 429 error (I6)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const forwardedModels: string[] = [];

    const upstream = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string };
        forwardedModels.push(parsed.model);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"id":"msg_b","usage":{"input_tokens":1,"output_tokens":1}}');
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => upstream.close(() => r())));
    const addr = upstream.address() as AddressInfo;

    const reqBody = {
      model: 'claude-sonnet-4-20250514',
      stream: false,
      messages: [{ role: 'user', content: 'Budget test turn' }],
    };
    const keys = deriveSessionAndTurnKeys('anthropic-client', {
      messages: [{ role: 'user', content: 'Budget test turn' }],
    });

    // Case 1: Seed per_turn_usd ($0.50) via claude-opus-4-20250514 (20k in * $15/1M + 4k out * $75/1M = $0.60 > $0.50) -> downgrades to smallest (haiku)
    const ledgerTurn = new MeasurementLedger(':memory:');
    cleanups.push(() => ledgerTurn.close());
    await withMeasurementLedger(
      {
        ledger: ledgerTurn,
        sessionKey: keys.session_key,
        turnKey: keys.turn_key,
        coderModel: 'claude-opus-4-20250514',
        tokIn: 20_000,
        tokOut: 4_000,
      },
      async () => {},
    );

    const proxyTurn = await startIngressServer({
      port: 0,
      upstreamBaseUrl: `http://127.0.0.1:${addr.port}`,
      enableOpenAi: false,
      config: makeConfig('enforce'),
      ledger: ledgerTurn,
      sessionStore: new SessionStore(),
      keypool: new FreeProviderKeypool([]),
    });
    cleanups.push(() => proxyTurn.close());

    const resTurn = await fetch(`http://${proxyTurn.host}:${proxyTurn.port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(reqBody),
    });
    expect(resTurn.status).toBe(200);
    expect(forwardedModels[0]).toBe('claude-3-5-haiku-latest'); // downgraded from medium fallback -> smallest

    // Case 2: Seed per_session_usd ($3.00) -> explicit 429 budget_exceeded error, upstream NOT called
    const ledgerSess = new MeasurementLedger(':memory:');
    cleanups.push(() => ledgerSess.close());
    await withMeasurementLedger(
      {
        ledger: ledgerSess,
        sessionKey: keys.session_key,
        turnKey: 'other-turn',
        coderModel: 'claude-opus-4-20250514',
        tokIn: 200_000,
        tokOut: 0, // $3.00
      },
      async () => {},
    );

    const proxySess = await startIngressServer({
      port: 0,
      upstreamBaseUrl: `http://127.0.0.1:${addr.port}`,
      enableOpenAi: false,
      config: makeConfig('enforce'),
      ledger: ledgerSess,
      sessionStore: new SessionStore(),
      keypool: new FreeProviderKeypool([]),
    });
    cleanups.push(() => proxySess.close());

    const resSess = await fetch(`http://${proxySess.host}:${proxySess.port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(reqBody),
    });
    expect(resSess.status).toBe(429);
    const errSess = (await resSess.json()) as { error: { type: string; message: string } };
    expect(errSess.error.type).toBe('budget_exceeded');
    expect(errSess.error.message).toContain('per_session');
    expect(forwardedModels).toHaveLength(1); // upstream was NOT called

    // Case 3: Seed per_day_usd ($15.00) -> explicit 429 budget_exceeded error
    const ledgerDay = new MeasurementLedger(':memory:');
    cleanups.push(() => ledgerDay.close());
    await withMeasurementLedger(
      {
        ledger: ledgerDay,
        sessionKey: 'other-session',
        turnKey: 'other-turn',
        coderModel: 'claude-opus-4-20250514',
        tokIn: 1_000_000,
        tokOut: 0, // $15.00
      },
      async () => {},
    );

    const proxyDay = await startIngressServer({
      port: 0,
      upstreamBaseUrl: `http://127.0.0.1:${addr.port}`,
      enableOpenAi: false,
      config: makeConfig('enforce'),
      ledger: ledgerDay,
      sessionStore: new SessionStore(),
      keypool: new FreeProviderKeypool([]),
    });
    cleanups.push(() => proxyDay.close());

    const resDay = await fetch(`http://${proxyDay.host}:${proxyDay.port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(reqBody),
    });
    expect(resDay.status).toBe(429);
    const errDay = (await resDay.json()) as { error: { type: string; message: string } };
    expect(errDay.error.type).toBe('budget_exceeded');
    expect(errDay.error.message).toContain('per_day');
    expect(forwardedModels).toHaveLength(1);
  });
});
