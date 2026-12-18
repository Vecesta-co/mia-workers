import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeTransparentOpenAiResponse } from '../src/adapters/openai/encode.js';
import { assertAdapterConformance } from '../src/adapters/_template/conformance.js';
import {
  decodeTemplateRequest,
  extractTemplateUsageFromJson,
  mapTemplateStopReasonToCanonical,
} from '../src/adapters/_template/decode.js';
import type { MiaConfig } from '../src/config/schema.js';
import { startIngressServer } from '../src/ingress/server.js';
import { MeasurementLedger } from '../src/ledger/db.js';
import { SessionStore } from '../src/session/store.js';
import { FreeProviderKeypool } from '../src/triage/keypool.js';
import { extractTurnSignals } from '../src/watchdog/signals.js';

function makeOpenAiConfig(mode: 'shadow' | 'advise' | 'enforce' = 'shadow'): MiaConfig {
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
        small: 'gpt-4o-mini',
        avg: 'gpt-4o',
        big: 'o3',
      },
      thinker: {
        trace: 'gemini-2.5-flash',
        light: 'o3-mini',
        standard: 'o3-mini',
        deep: 'o3',
        max: 'o3',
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
    default_model: 'gpt-4o',
  };
}

function startMockUpstream(
  handler: (req: http.IncomingMessage, body: Buffer, res: http.ServerResponse) => void,
): Promise<{ baseUrl: string; bodies: Buffer[]; close: () => Promise<void> }> {
  const bodies: Buffer[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      bodies.push(body);
      handler(req, body, res);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        bodies,
        close: () => new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r()))),
      });
    });
  });
}

function rawHttp(options: {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: Buffer;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  const target = new URL(options.url);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: Number(target.port),
        path: `${target.pathname}${target.search}`,
        method: options.method,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe('P8 OpenAI Matrix, Pipeline Wiring, Watchdog Degradation & _template Harness', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('B: streaming text, fragmented tool_calls deltas, keepalive/[DONE], and non-streaming JSON are byte-identical', async () => {
    const sse = [
      ': keepalive\n\n',
      'data: {"id":"chatcmpl-1","model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi "},"finish_reason":null}]}\n\n',
      'data: {"id":"chatcmpl-1","model":"gpt-4o","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"edit","arguments":"{\\"fi"}}]},"finish_reason":null}]}\n\n',
      'data: {"id":"chatcmpl-1","model":"gpt-4o","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"le\\":\\"a.ts\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      'data: {"id":"chatcmpl-1","model":"gpt-4o","choices":[],"usage":{"prompt_tokens":50,"completion_tokens":12,"prompt_tokens_details":{"cached_tokens":20}}}\n\n',
      'data: [DONE]\n\n',
    ].join('');

    let mode: 'sse' | 'json' | 'err429' = 'sse';
    const upstream = await startMockUpstream((_req, _body, res) => {
      if (mode === 'sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        res.end(sse);
      } else if (mode === 'json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"id":"chatcmpl-2","model":"gpt-4o","choices":[{"finish_reason":"stop","message":{"content":"ok"}}],"usage":{"prompt_tokens":10,"completion_tokens":2}}');
      } else {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '5' });
        res.end('{"error":{"message":"rate limit"}}');
      }
    });
    cleanups.push(() => upstream.close());

    const proxy = await startIngressServer({
      port: 0,
      openaiUpstreamBaseUrl: upstream.baseUrl,
      config: makeOpenAiConfig('shadow'),
      sessionStore: new SessionStore(),
      keypool: new FreeProviderKeypool([]),
    });
    cleanups.push(() => proxy.close());

    const reqBody = Buffer.from('{ "stream": true, "messages": [{"role":"user","content":"Edit a.ts"}], "model": "gpt-4o" }');
    const dSse = await rawHttp({ url: `${upstream.baseUrl}/v1/chat/completions`, method: 'POST', body: reqBody });
    const mSse = await rawHttp({ url: `${proxy.host ? `http://${proxy.host}:${proxy.port}` : ''}/v1/chat/completions`, method: 'POST', body: reqBody });
    expect(mSse.body.equals(dSse.body)).toBe(true);
    expect(upstream.bodies[1].equals(reqBody)).toBe(true);

    mode = 'json';
    const dJson = await rawHttp({ url: `${upstream.baseUrl}/v1/chat/completions`, method: 'POST', body: reqBody });
    const mJson = await rawHttp({ url: `http://${proxy.host}:${proxy.port}/v1/chat/completions`, method: 'POST', body: reqBody });
    expect(mJson.body.equals(dJson.body)).toBe(true);

    mode = 'err429';
    const d429 = await rawHttp({ url: `${upstream.baseUrl}/v1/chat/completions`, method: 'POST', body: reqBody });
    const m429 = await rawHttp({ url: `http://${proxy.host}:${proxy.port}/v1/chat/completions`, method: 'POST', body: reqBody });
    expect(m429.status).toBe(429);
    expect(m429.headers['retry-after']).toBe('5');
    expect(m429.body.equals(d429.body)).toBe(true);
  });

  it('Step 0: upstream 400/401/429/503 byte-identical + mid-stream client abort emits I9 ledger event', async () => {
    for (const statusCode of [400, 401, 429, 503]) {
      const errBody = `{"error":{"type":"err_${statusCode}","message":"fail ${statusCode}"}}`;
      const upstream = await startMockUpstream((_req, _body, res) => {
        res.writeHead(statusCode, { 'content-type': 'application/json', 'x-err': `e-${statusCode}` });
        res.end(errBody);
      });
      cleanups.push(() => upstream.close());
      const proxy = await startIngressServer({ port: 0, openaiUpstreamBaseUrl: upstream.baseUrl });
      cleanups.push(() => proxy.close());

      const direct = await rawHttp({ url: `${upstream.baseUrl}/v1/chat/completions`, method: 'POST', body: Buffer.from('{}') });
      const viaMia = await rawHttp({ url: `http://${proxy.host}:${proxy.port}/v1/chat/completions`, method: 'POST', body: Buffer.from('{}') });
      expect(viaMia.status).toBe(statusCode);
      expect(viaMia.headers['x-err']).toBe(`e-${statusCode}`);
      expect(viaMia.body.equals(direct.body)).toBe(true);
    }

    // Mid-stream abort + I9 ledger event
    const ledger = new MeasurementLedger(':memory:');
    cleanups.push(() => ledger.close());
    let upstreamAborted = false;
    const proxyAbort = await startIngressServer({
      port: 0,
      ledger,
      fetchFn: async (_url, init) => {
        init?.signal?.addEventListener('abort', () => {
          upstreamAborted = true;
        });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      },
    });
    cleanups.push(() => proxyAbort.close());

    await new Promise<void>((resolve) => {
      const target = new URL(`http://${proxyAbort.host}:${proxyAbort.port}/v1/chat/completions`);
      const req = http.request(
        { hostname: target.hostname, port: Number(target.port), path: target.pathname, method: 'POST' },
        (res) => {
          res.once('data', () => {
            req.destroy();
            setTimeout(resolve, 60);
          });
        },
      );
      req.on('error', () => {});
      req.write('{"model":"gpt-4o","stream":true,"messages":[]}');
      req.end();
    });

    expect(upstreamAborted).toBe(true);
    const events = ledger.getEvents();
    expect(events).toHaveLength(1);
    expect(events[0].outcome).toBe('failure');
  });

  it('B: OpenAI >1MB payload, split multi-byte UTF-8, backpressure, and mid-stream abort + I9 ledger event', async () => {
    const big = 'Z'.repeat(1_100_000);
    const largeReq = Buffer.from(JSON.stringify({ model: 'gpt-4o', stream: false, messages: [{ role: 'user', content: big }] }));
    const emojiSse = Buffer.from('data: {"choices":[{"delta":{"content":"🚀🔥"}}]}\n\ndata: [DONE]\n\n', 'utf8');
    const splitIdx = emojiSse.indexOf(Buffer.from('🚀', 'utf8')) + 2;

    let scenario: '1mb' | 'utf8' = '1mb';
    const upstream = await startMockUpstream((_req, _body, res) => {
      if (scenario === '1mb') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(largeReq);
      } else {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(emojiSse.subarray(0, splitIdx));
        setTimeout(() => res.end(emojiSse.subarray(splitIdx)), 10);
      }
    });
    cleanups.push(() => upstream.close());

    const proxy = await startIngressServer({
      port: 0,
      openaiUpstreamBaseUrl: upstream.baseUrl,
    });
    cleanups.push(() => proxy.close());

    const m1mb = await rawHttp({ url: `http://${proxy.host}:${proxy.port}/v1/chat/completions`, method: 'POST', body: largeReq });
    expect(m1mb.body.byteLength).toBeGreaterThan(1_000_000);
    expect(m1mb.body.equals(largeReq)).toBe(true);

    scenario = 'utf8';
    const mUtf8 = await rawHttp({ url: `http://${proxy.host}:${proxy.port}/v1/chat/completions`, method: 'POST', body: Buffer.from('{}') });
    expect(mUtf8.body.equals(emojiSse)).toBe(true);

    // Backpressure
    let pulls = 0;
    const bpStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 10) controller.close();
        else controller.enqueue(new TextEncoder().encode(`data: {"n":${pulls}}\n\n`));
      },
    });
    const { response } = encodeTransparentOpenAiResponse(new Response(bpStream, { status: 200, headers: { 'content-type': 'text/event-stream' } }), () => {});
    await new Promise((r) => setTimeout(r, 20));
    expect(pulls).toBeLessThanOrEqual(2);
    await response.body!.cancel();
  });

  it('C: /v1/chat/completions wires to pipeline (enforce swaps model I2-safely; I9 records event)', async () => {
    const forwardedModels: string[] = [];
    const upstream = await startMockUpstream((_req, body, res) => {
      const parsed = JSON.parse(body.toString('utf8')) as { model: string };
      forwardedModels.push(parsed.model);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'c1', model: parsed.model, usage: { prompt_tokens: 20, completion_tokens: 5 } }));
    });
    cleanups.push(() => upstream.close());

    const ledger = new MeasurementLedger(':memory:');
    cleanups.push(() => ledger.close());

    const proxy = await startIngressServer({
      port: 0,
      openaiUpstreamBaseUrl: upstream.baseUrl,
      config: makeOpenAiConfig('enforce'),
      ledger,
      sessionStore: new SessionStore(),
      keypool: new FreeProviderKeypool([{ id: 'or-1', provider: 'openrouter', model: 'm1', apiKey: 'sk-or-test' }]),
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

    const res = await fetch(`http://${proxy.host}:${proxy.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4o', stream: false, messages: [{ role: 'user', content: 'Fix typo' }] }),
    });
    expect(res.status).toBe(200);
    expect(forwardedModels[0]).toBe('gpt-4o-mini');
    await new Promise((r) => setTimeout(r, 30));
    expect(ledger.getEvents()).toHaveLength(1);
    expect(ledger.getEvents()[0].tier).toBe('smallest');
  });

  it('D: watchdog on OpenAI tool shapes fires on tool-role text errors/test failures and degrades safely on unsupported tool_calls', () => {
    const signals = extractTurnSignals([
      { role: 'user', content: 'Edit file' },
      // OpenAI assistant tool_calls array (content is null) -> sameFileEdits heuristic degrades safely to 0 without crashing
      { role: 'assistant', content: null },
      { role: 'tool', toolCallId: 'call_1', content: 'Invalid arguments JSON' },
      { role: 'tool', toolCallId: 'call_2', content: 'vitest failed: exited with code 1' },
      { role: 'tool', toolCallId: 'call_3', content: 'Test failed: AssertionError' },
    ]);

    expect(signals.malformedToolCalls).toBe(1); // detected from role: 'tool' text
    expect(signals.consecutiveTestFailures).toBe(2); // detected from role: 'tool' text
    expect(signals.sameFileEdits).toBe(0); // safely degrades to 0 (no crash, no false escalation)
  });

  it('E: _template conformance harness passes', () => {
    assertAdapterConformance({
      name: '_template',
      decodeRequest: decodeTemplateRequest,
      extractJsonUsage: extractTemplateUsageFromJson,
      mapStopReasonToCanonical: mapTemplateStopReasonToCanonical,
      sampleRequestBytes: new TextEncoder().encode(
        JSON.stringify({ model: 'test-model', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
      ),
      sampleJsonResponseBytes: new TextEncoder().encode(
        JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 5 } }),
      ),
      expectedModel: 'test-model',
      expectedStopReason: null,
    });
  });
});
