import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MiaRequest } from '../src/canonical/types.js';
import type { MiaConfig } from '../src/config/schema.js';
import { BuiltinContextProvider } from '../src/context/builtin.js';
import { countTokens } from '../src/context/provider.js';
import { executePipeline } from '../src/core/pipeline.js';
import { startIngressServer } from '../src/ingress/server.js';
import { MeasurementLedger } from '../src/ledger/db.js';
import { SessionStore } from '../src/session/store.js';
import { FreeProviderKeypool } from '../src/triage/keypool.js';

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
      big: { coder: 'big', thinker: 'deep', graphify: true, context_cap: 2048 },
      biggest: { coder: 'big', thinker: 'max', graphify: true, context_cap: 4096 },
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

describe('P9.F Context Routing & Privacy Boundaries', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('shadow mode preserves byte-identical request/response even when repo context exists; medium skips context; big enforces cap and isolates triage', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-ctx-route-'));
    cleanups.push(() => fs.rmSync(repo, { recursive: true, force: true }));
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'src', 'billing.ts'),
      'export function chargeInvoice(amount: number) { return amount * 100; }\n',
      'utf8',
    );

    const provider = new BuiltinContextProvider();
    await provider.index(repo);

    // 1. Shadow mode via HTTP ingress: bytes identical
    const receivedReqBodies: Buffer[] = [];
    const upstream = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        receivedReqBodies.push(Buffer.concat(chunks));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"id":"m1","usage":{"input_tokens":10,"output_tokens":5}}');
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => upstream.close(() => r())));
    const addr = upstream.address() as AddressInfo;

    const shadowProxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: `http://127.0.0.1:${addr.port}`,
      enableOpenAi: false,
      config: makeConfig('shadow'),
      sessionStore: new SessionStore(),
      keypool: new FreeProviderKeypool([]),
    });
    cleanups.push(() => shadowProxy.close());

    const rawBody = Buffer.from(
      '{\n  "model": "claude-sonnet-4-20250514",\n  "stream": false,\n  "messages": [{"role": "user", "content": "Refactor chargeInvoice"}]\n}',
    );
    const shadowRes = await fetch(`http://${shadowProxy.host}:${shadowProxy.port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawBody,
    });
    expect(shadowRes.status).toBe(200);
    expect(receivedReqBodies[0].equals(rawBody)).toBe(true);

    // 2. Medium tier does NOT query or receive context; big tier enforces cap and never sends context to triage
    const ledger = new MeasurementLedger(':memory:');
    cleanups.push(() => ledger.close());
    const keypool = new FreeProviderKeypool([
      { id: 'or-1', provider: 'openrouter', model: 'm1', apiKey: 'sk-or-test' },
    ]);

    let triageOutbound = '';
    const mediumReq: MiaRequest = {
      format: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      messages: [{ role: 'user', content: 'Update chargeInvoice' }],
      tools: [],
      stream: false,
      thinking: { budget: 0 },
      meta: { clientId: 'ctx-route-med' },
    };

    const medRes = await executePipeline(
      mediumReq,
      {
        config: makeConfig('enforce'),
        ledger,
        sessionStore: new SessionStore(),
        keypool,
        contextProvider: provider,
        fetchFn: async (_url, init) => {
          triageOutbound = String(init?.body ?? '');
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      elaboration: 'Update chargeInvoice',
                      scores: { scope: 2, novelty: 2, reasoning_depth: 2, risk: 2, ambiguity: 2, context_dependency: 2 },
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
        },
      },
      async () => ({
        body: { ok: true },
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, thinking: 0 },
      }),
    );

    expect(medRes.tier).toBe('medium');
    expect(medRes.contextBundle).toBeUndefined();
    expect(triageOutbound).not.toContain('amount * 100');

    const bigReq: MiaRequest = {
      ...mediumReq,
      meta: { clientId: 'ctx-route-big' },
    };
    const bigRes = await executePipeline(
      bigReq,
      {
        config: makeConfig('enforce'),
        ledger,
        sessionStore: new SessionStore(),
        keypool,
        contextProvider: provider,
        contextElaboration: 'chargeInvoice',
        fetchFn: async (_url, init) => {
          triageOutbound = String(init?.body ?? '');
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      elaboration: 'Refactor chargeInvoice across repo',
                      scores: { scope: 3, novelty: 3, reasoning_depth: 3, risk: 3, ambiguity: 3, context_dependency: 3 },
                      risk_flags: [],
                      confidence: 0.9,
                      needs_repo_context: true,
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          );
        },
      },
      async () => ({
        body: { ok: true },
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, thinking: 0 },
      }),
    );

    expect(bigRes.tier).toBe('big');
    expect(bigRes.wrappedContext).toBeDefined();
    expect(countTokens(bigRes.wrappedContext!)).toBeLessThanOrEqual(2048);
    expect(triageOutbound).not.toContain('amount * 100');
  });
});
