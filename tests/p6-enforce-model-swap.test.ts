import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { MiaConfig } from '../src/config/schema.js';
import { startIngressServer } from '../src/ingress/server.js';
import { SessionStore } from '../src/session/store.js';
import { FreeProviderKeypool } from '../src/triage/keypool.js';

function makeEnforceConfig(): MiaConfig {
  return {
    config_version: 1,
    mode: 'enforce',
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

describe('P7 Step 0: Enforce Mode I2-Safe Model Swap', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('swaps ONLY top-level "model" while preserving tool_use ids/names/args, key order, and whitespace byte-for-byte', async () => {
    const receivedBodies: Buffer[] = [];
    const upstreamServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        receivedBodies.push(Buffer.concat(chunks));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"id":"msg_1","usage":{"input_tokens":10,"output_tokens":5}}');
      });
    });

    await new Promise<void>((r) => upstreamServer.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => upstreamServer.close(() => r())));
    const addr = upstreamServer.address() as AddressInfo;

    const proxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: `http://127.0.0.1:${addr.port}`,
      enableOpenAi: false,
      config: makeEnforceConfig(),
      sessionStore: new SessionStore(),
      keypool: new FreeProviderKeypool([
        { id: 'or-1', provider: 'openrouter', model: 'm1', apiKey: 'sk-or-test' },
      ]),
      triageFetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    elaboration: 'Trivial fix',
                    scores: { scope: 0, novelty: 0, reasoning_depth: 1, risk: 0, ambiguity: 0, context_dependency: 0 },
                    risk_flags: [],
                    confidence: 0.95,
                    needs_repo_context: false,
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        ),
    });
    cleanups.push(() => proxy.close());

    // Deliberately unsorted keys, custom whitespace, nested "model" string inside tool_use args, and unicode escape
    const prefix = '{\n  "stream" :  false,\n  "messages" : [\n    { "role": "user", "content": "Fix \\u0061" },\n    { "role": "assistant", "content": [ { "type": "tool_use", "id": "toolu_EXACT_ID_99", "name": "edit_file", "input": { "model": "keep-nested-model", "z_last": 1, "a_first": 2 } } ] },\n    { "role": "user", "content": "Go" }\n  ],\n  "model" :   ';
    const oldModel = '"claude-sonnet-4-20250514"';
    const suffix = '  ,\n  "max_tokens": 1024\n}\n';

    const rawReq = Buffer.from(prefix + oldModel + suffix, 'utf8');
    const expectedForwarded = Buffer.from(prefix + '"claude-3-5-haiku-latest"' + suffix, 'utf8');

    const res = await fetch(`http://${proxy.host}:${proxy.port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawReq,
    });
    expect(res.status).toBe(200);
    expect(receivedBodies).toHaveLength(1);
    expect(receivedBodies[0].equals(expectedForwarded)).toBe(true);
  });

  it('handles nested "model" decoys, escaped quotes, and both shorter->longer and longer->shorter length deltas', async () => {
    const { swapTopLevelModelInJsonBytes } = await import('../src/ingress/model-swap.js');

    // 1. Nested "model" decoy inside tools & messages + escaped quote in content
    const decoyJson =
      '{\n  "tools": [{"name": "fn", "parameters": {"model": "decoy-1"}}],\n  "messages": [{"role": "user", "content": "Say \\"model\\": \\"decoy-2\\""}],\n  "model": "gpt-4o-mini"\n}';
    const swappedLonger = swapTopLevelModelInJsonBytes(
      Buffer.from(decoyJson, 'utf8'),
      'claude-opus-4-20250514',
    );
    const expectedLonger =
      '{\n  "tools": [{"name": "fn", "parameters": {"model": "decoy-1"}}],\n  "messages": [{"role": "user", "content": "Say \\"model\\": \\"decoy-2\\""}],\n  "model": "claude-opus-4-20250514"\n}';
    expect(Buffer.from(swappedLonger).equals(Buffer.from(expectedLonger, 'utf8'))).toBe(true);

    // 2. Longer -> shorter model name
    const swappedShorter = swapTopLevelModelInJsonBytes(
      Buffer.from(expectedLonger, 'utf8'),
      'o3',
    );
    const expectedShorter =
      '{\n  "tools": [{"name": "fn", "parameters": {"model": "decoy-1"}}],\n  "messages": [{"role": "user", "content": "Say \\"model\\": \\"decoy-2\\""}],\n  "model": "o3"\n}';
    expect(Buffer.from(swappedShorter).equals(Buffer.from(expectedShorter, 'utf8'))).toBe(true);
  });
});
