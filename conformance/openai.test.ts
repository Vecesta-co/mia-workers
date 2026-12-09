import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { MiaRequest } from '../src/canonical/types.js';
import {
  decodeOpenAiRequest,
  extractOpenAiUsageFromJson,
  mapCanonicalStopReasonToOpenAi,
  mapOpenAiFinishReasonToCanonical,
} from '../src/adapters/openai/decode.js';
import { encodeTransparentOpenAiResponse } from '../src/adapters/openai/encode.js';
import type { ObservedOpenAiResponse } from '../src/adapters/openai/stream.js';
import {
  decodeTemplateRequest,
  mapTemplateStopReasonToCanonical,
} from '../src/adapters/_template/decode.js';
import { encodeTransparentTemplateResponse } from '../src/adapters/_template/encode.js';
import {
  type RunningIngressServer,
  startIngressServer,
} from '../src/ingress/server.js';

interface RecordedUpstreamCall {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

interface MockUpstreamServer {
  baseUrl: string;
  calls: RecordedUpstreamCall[];
  close: () => Promise<void>;
}

function startMockUpstream(
  handler: (
    req: http.IncomingMessage,
    body: Buffer,
    res: http.ServerResponse,
  ) => void,
): Promise<MockUpstreamServer> {
  const calls: RecordedUpstreamCall[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      calls.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: { ...req.headers },
        body,
      });
      handler(req, body, res);
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        calls,
        close: () =>
          new Promise<void>((closeResolve, closeReject) => {
            server.close((err) => (err ? closeReject(err) : closeResolve()));
          }),
      });
    });
  });
}

function rawHttpRequest(options: {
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
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

// Recorded Aider SSE session fixture (whole-file / diff edit stream with reasoning + cached usage chunk)
const AIDER_SSE_CHUNKS: string[] = [
  'data: {"id":"chatcmpl-aider-01","object":"chat.completion.chunk","created":1740000001,"model":"gpt-4.1","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
  'data: {"id":"chatcmpl-aider-01","object":"chat.completion.chunk","created":1740000001,"model":"gpt-4.1","choices":[{"index":0,"delta":{"content":"src/math.ts\\n```typescript\\n"},"finish_reason":null}]}\n\n',
  'data: {"id":"chatcmpl-aider-01","object":"chat.completion.chunk","created":1740000001,"model":"gpt-4.1","choices":[{"index":0,"delta":{"content":"export function add(a: number, b: number) { return a + b; }\\n```\\n"},"finish_reason":null}]}\n\n',
  'data: {"id":"chatcmpl-aider-01","object":"chat.completion.chunk","created":1740000001,"model":"gpt-4.1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
  'data: {"id":"chatcmpl-aider-01","object":"chat.completion.chunk","created":1740000001,"model":"gpt-4.1","choices":[],"usage":{"prompt_tokens":1450,"completion_tokens":48,"total_tokens":1498,"prompt_tokens_details":{"cached_tokens":1024},"completion_tokens_details":{"reasoning_tokens":12}}}\n\n',
  'data: [DONE]\n\n',
];

// Recorded OpenCode multi-tool SSE session fixture (fragmented tool_calls across two indices)
const OPENCODE_TOOL_SSE_CHUNKS: string[] = [
  'data: {"id":"chatcmpl-opencode-01","object":"chat.completion.chunk","model":"o4-mini","choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":0,"id":"call_oc_edit_1","type":"function","function":{"name":"edit_file","arguments":""}}]},"finish_reason":null}]}\n\n',
  'data: {"id":"chatcmpl-opencode-01","object":"chat.completion.chunk","model":"o4-mini","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"filePath\\":\\"src/"}}]},"finish_reason":null}]}\n\n',
  'data: {"id":"chatcmpl-opencode-01","object":"chat.completion.chunk","model":"o4-mini","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"app.ts\\",\\"old\\":1,\\"new\\":2}"}},{"index":1,"id":"call_oc_test_2","type":"function","function":{"name":"bash","arguments":"{\\"cmd\\":"}}]},"finish_reason":null}]}\n\n',
  'data: {"id":"chatcmpl-opencode-01","object":"chat.completion.chunk","model":"o4-mini","choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"function":{"arguments":"\\"npm test\\"}"}}]},"finish_reason":null}]}\n\n',
  'data: {"id":"chatcmpl-opencode-01","object":"chat.completion.chunk","model":"o4-mini","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
  'data: {"id":"chatcmpl-opencode-01","object":"chat.completion.chunk","model":"o4-mini","choices":[],"usage":{"prompt_tokens":920,"completion_tokens":135,"total_tokens":1055,"prompt_tokens_details":{"cached_tokens":512},"completion_tokens_details":{"reasoning_tokens":64}}}\n\n',
  'data: [DONE]\n\n',
];

describe('Transparent OpenAI Wire Format Conformance (Aider, OpenCode, Template)', () => {
  const upstreams: MockUpstreamServer[] = [];
  const proxies: RunningIngressServer[] = [];

  afterEach(async () => {
    while (proxies.length > 0) {
      await proxies.pop()?.close();
    }
    while (upstreams.length > 0) {
      await upstreams.pop()?.close();
    }
  });

  it('replays a recorded Aider streaming coding session with IDENTICAL request & response bytes', async () => {
    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
      });
      let i = 0;
      const timer = setInterval(() => {
        if (i >= AIDER_SSE_CHUNKS.length) {
          clearInterval(timer);
          res.end();
          return;
        }
        res.write(AIDER_SSE_CHUNKS[i]);
        i += 1;
      }, 2);
    });
    upstreams.push(upstream);

    let capturedReqMeta = null as MiaRequest | null;
    let resolveRespMeta!: (meta: ObservedOpenAiResponse | null) => void;
    const respMetaPromise = new Promise<ObservedOpenAiResponse | null>(
      (resolve) => {
        resolveRespMeta = resolve;
      },
    );

    const proxy = await startIngressServer({
      port: 0,
      openaiUpstreamBaseUrl: upstream.baseUrl,
      openaiApiKey: 'sk-openai-aider-test',
      onRequestMetadata: (meta) => {
        capturedReqMeta = meta;
      },
      onOpenAiResponseMetadata: (meta) => {
        resolveRespMeta(meta);
      },
    });
    proxies.push(proxy);

    // Intentionally unsorted keys + custom spacing to verify zero reserialization
    const aiderRequestBytes = Buffer.from(
      '{"stream": true,"stream_options":{"include_usage":true}, "model":"gpt-4.1","user":"aider-cli-01","messages":[{"content":"Add function add(a,b)","role":"user"},{"content":"Act as an expert developer.","role":"system"}]}\n',
      'utf8',
    );
    const reqHeaders = {
      'content-type': 'application/json',
      authorization: 'Bearer client-placeholder',
    };

    const directRes = await rawHttpRequest({
      url: `${upstream.baseUrl}/v1/chat/completions`,
      method: 'POST',
      headers: reqHeaders,
      body: aiderRequestBytes,
    });
    const miaRes = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/chat/completions`,
      method: 'POST',
      headers: reqHeaders,
      body: aiderRequestBytes,
    });

    expect(directRes.status).toBe(200);
    expect(miaRes.status).toBe(200);
    expect(Buffer.compare(miaRes.body, directRes.body)).toBe(0);
    expect(Buffer.compare(upstream.calls[1].body, aiderRequestBytes)).toBe(0);

    expect(capturedReqMeta?.format).toBe('openai');
    expect(capturedReqMeta?.model).toBe('gpt-4.1');
    expect(capturedReqMeta?.meta?.clientId).toBe('aider-cli-01');
    expect(capturedReqMeta?.system).toBe('Act as an expert developer.');

    const observed = await respMetaPromise;
    expect(observed).not.toBeNull();
    expect(observed?.doneReceived).toBe(true);
    expect(observed?.finishReason).toBe('stop');
    expect(observed?.stopReason).toBe('end_turn');
    expect(observed?.usage).toEqual({
      input: 1450,
      output: 48,
      cacheRead: 1024,
      cacheWrite: 0,
      thinking: 12,
    });
  });

  it('replays a multi-step OpenCode tool_calls session preserving exact delta fragments & non-stream JSON continuation', async () => {
    const nonStreamReplyBytes = Buffer.from(
      '{"usage":{"completion_tokens_details":{"reasoning_tokens":8},"prompt_tokens_details":{"cached_tokens":300},"completion_tokens":24,"prompt_tokens":1100},"choices":[{"finish_reason":"stop","message":{"content":"All edits and tests passed.","role":"assistant"},"index":0}],"model":"o4-mini","id":"chatcmpl-opencode-02"}',
      'utf8',
    );

    const upstream = await startMockUpstream((_req, body, res) => {
      const parsed = JSON.parse(body.toString('utf8')) as { stream?: boolean };
      if (parsed.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const chunk of OPENCODE_TOOL_SSE_CHUNKS) {
          res.write(chunk);
        }
        res.end();
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(nonStreamReplyBytes);
      }
    });
    upstreams.push(upstream);

    const observedResponses: Array<ObservedOpenAiResponse | null> = [];
    const reqMetas: Array<MiaRequest | null> = [];
    let resolveBothObserved!: () => void;
    const bothObserved = new Promise<void>((resolve) => {
      resolveBothObserved = resolve;
    });

    const proxy = await startIngressServer({
      port: 0,
      openaiUpstreamBaseUrl: upstream.baseUrl,
      openaiApiKey: 'sk-openai-opencode-test',
      onRequestMetadata: (meta) => {
        reqMetas.push(meta);
      },
      onOpenAiResponseMetadata: (meta) => {
        observedResponses.push(meta);
        if (observedResponses.length >= 2) {
          resolveBothObserved();
        }
      },
    });
    proxies.push(proxy);

    // Step 1: Streaming request with tools + reasoning_effort
    const step1ReqBytes = Buffer.from(
      '{"reasoning_effort":"high","stream":true,"tools":[{"function":{"parameters":{"type":"object"},"name":"edit_file"},"type":"function"},{"function":{"parameters":{"type":"object"},"name":"bash"},"type":"function"}],"model":"o4-mini","messages":[{"content":"Fix app.ts and run tests","role":"user"}]}',
      'utf8',
    );

    const directStep1 = await rawHttpRequest({
      url: `${upstream.baseUrl}/v1/chat/completions`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: step1ReqBytes,
    });
    const miaStep1 = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/chat/completions`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: step1ReqBytes,
    });

    expect(Buffer.compare(miaStep1.body, directStep1.body)).toBe(0);
    expect(Buffer.compare(upstream.calls[1].body, step1ReqBytes)).toBe(0);

    // Step 2: Non-streaming continuation with role='tool' + tool_call_id
    const step2ReqBytes = Buffer.from(
      '{"stream":false,"model":"o4-mini","messages":[{"role":"user","content":"Fix app.ts"},{"role":"assistant","tool_calls":[{"id":"call_oc_edit_1","type":"function","function":{"name":"edit_file","arguments":"{\\"filePath\\":\\"src/app.ts\\",\\"old\\":1,\\"new\\":2}"}}]},{"role":"tool","tool_call_id":"call_oc_edit_1","content":"ok"}]}',
      'utf8',
    );

    const directStep2 = await rawHttpRequest({
      url: `${upstream.baseUrl}/v1/chat/completions`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: step2ReqBytes,
    });
    const miaStep2 = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/chat/completions`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: step2ReqBytes,
    });

    expect(Buffer.compare(miaStep2.body, directStep2.body)).toBe(0);
    expect(Buffer.compare(upstream.calls[3].body, step2ReqBytes)).toBe(0);

    await bothObserved;

    expect(reqMetas[0]?.thinking.budget).toBe(16384);
    expect(reqMetas[0]?.tools.map((t) => t.name)).toEqual(['edit_file', 'bash']);
    expect(reqMetas[1]?.messages[2]?.role).toBe('tool');
    expect(reqMetas[1]?.messages[2]?.toolCallId).toBe('call_oc_edit_1');

    const step1Obs = observedResponses[0]!;
    expect(step1Obs.finishReason).toBe('tool_calls');
    expect(step1Obs.stopReason).toBe('tool_use');
    expect(step1Obs.toolCallDeltas).toEqual([
      {
        index: 0,
        id: 'call_oc_edit_1',
        type: 'function',
        functionName: 'edit_file',
        argumentsFragment: '',
      },
      {
        index: 0,
        argumentsFragment: '{"filePath":"src/',
      },
      {
        index: 0,
        argumentsFragment: 'app.ts","old":1,"new":2}',
      },
      {
        index: 1,
        id: 'call_oc_test_2',
        type: 'function',
        functionName: 'bash',
        argumentsFragment: '{"cmd":',
      },
      {
        index: 1,
        argumentsFragment: '"npm test"}',
      },
    ]);
    expect(step1Obs.usage).toEqual({
      input: 920,
      output: 135,
      cacheRead: 512,
      cacheWrite: 0,
      thinking: 64,
    });

    const step2Obs = observedResponses[1]!;
    expect(step2Obs.finishReason).toBe('stop');
    expect(step2Obs.stopReason).toBe('end_turn');
    expect(step2Obs.usage).toEqual({
      input: 1100,
      output: 24,
      cacheRead: 300,
      cacheWrite: 0,
      thinking: 8,
    });
  });

  it('keeps passthrough bytes strictly untouched when stream_options.include_usage is omitted', async () => {
    const noUsageSse = [
      'data: {"id":"chatcmpl-no-usage","object":"chat.completion.chunk","model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":null}]}\n\n',
      'data: {"id":"chatcmpl-no-usage","object":"chat.completion.chunk","model":"gpt-4o-mini","choices":[{"index":0,"delta":{},"finish_reason":"length"}]}\n\n',
      'data: [DONE]\n\n',
    ];

    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const chunk of noUsageSse) {
        res.write(chunk);
      }
      res.end();
    });
    upstreams.push(upstream);

    let resolveObs!: (meta: ObservedOpenAiResponse | null) => void;
    const obsPromise = new Promise<ObservedOpenAiResponse | null>((resolve) => {
      resolveObs = resolve;
    });

    const proxy = await startIngressServer({
      port: 0,
      openaiUpstreamBaseUrl: upstream.baseUrl,
      onOpenAiResponseMetadata: (meta) => resolveObs(meta),
    });
    proxies.push(proxy);

    const rawReq = Buffer.from(
      '{"model":"gpt-4o-mini","stream":true,"messages":[{"role":"user","content":"say hi"}]}',
      'utf8',
    );
    const miaRes = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/chat/completions`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawReq,
    });

    expect(miaRes.status).toBe(200);
    // Must not inject stream_options.include_usage into passthrough request bytes
    expect(Buffer.compare(upstream.calls[0].body, rawReq)).toBe(0);

    const obs = await obsPromise;
    expect(obs?.finishReason).toBe('length');
    expect(obs?.stopReason).toBe('max_tokens');
    expect(obs?.usage).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      thinking: 0,
    });
  });

  it('maps finish_reason <-> stop_reason losslessly across all standard values', () => {
    const pairs: Array<[string, string]> = [
      ['stop', 'end_turn'],
      ['tool_calls', 'tool_use'],
      ['length', 'max_tokens'],
      ['content_filter', 'refusal'],
    ];

    for (const [openaiReason, canonicalReason] of pairs) {
      expect(mapOpenAiFinishReasonToCanonical(openaiReason)).toBe(canonicalReason);
      expect(mapCanonicalStopReasonToOpenAi(canonicalReason)).toBe(openaiReason);
    }

    expect(mapOpenAiFinishReasonToCanonical('function_call')).toBe('tool_use');
    expect(mapCanonicalStopReasonToOpenAi('stop_sequence')).toBe('stop');
    expect(mapOpenAiFinishReasonToCanonical('custom_provider_reason')).toBe(
      'custom_provider_reason',
    );
    expect(mapCanonicalStopReasonToOpenAi('custom_provider_reason')).toBe(
      'custom_provider_reason',
    );
    expect(mapOpenAiFinishReasonToCanonical(null)).toBeNull();
    expect(mapCanonicalStopReasonToOpenAi(undefined)).toBeNull();
  });

  it('routes GET /v1/models by auth header without breaking Anthropic messages or models', async () => {
    const openaiModelsPayload = Buffer.from(
      '{"object":"list","data":[{"id":"gpt-4.1","owned_by":"openai"}]}',
      'utf8',
    );
    const anthropicModelsPayload = Buffer.from(
      '{"data":[{"id":"claude-sonnet-4-20250514"}]}',
      'utf8',
    );
    const anthropicMessagesPayload = Buffer.from(
      '{"id":"msg_dual","type":"message","role":"assistant","model":"claude-sonnet-4-20250514","content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":5,"output_tokens":2}}',
      'utf8',
    );

    const openaiUpstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(openaiModelsPayload);
    });
    const anthropicUpstream = await startMockUpstream((req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url?.startsWith('/v1/models')) {
        res.end(anthropicModelsPayload);
      } else {
        res.end(anthropicMessagesPayload);
      }
    });
    upstreams.push(openaiUpstream, anthropicUpstream);

    const proxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: anthropicUpstream.baseUrl,
      apiKey: 'sk-ant-dual-test',
      openaiUpstreamBaseUrl: openaiUpstream.baseUrl,
      openaiApiKey: 'sk-openai-dual-test',
    });
    proxies.push(proxy);

    // Bearer header routes GET /v1/models -> OpenAI upstream with hop-by-hop headers stripped
    const oaModelsRes = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/models`,
      method: 'GET',
      headers: {
        authorization: 'Bearer client-token',
        'proxy-authorization': 'Basic secret',
        te: 'trailers',
        'keep-alive': 'timeout=5',
      },
    });
    expect(oaModelsRes.status).toBe(200);
    expect(Buffer.compare(oaModelsRes.body, openaiModelsPayload)).toBe(0);
    expect(openaiUpstream.calls).toHaveLength(1);
    expect(openaiUpstream.calls[0].headers.authorization).toBe(
      'Bearer sk-openai-dual-test',
    );
    expect(openaiUpstream.calls[0].headers['proxy-authorization']).toBeUndefined();
    expect(openaiUpstream.calls[0].headers.te).toBeUndefined();
    expect(openaiUpstream.calls[0].headers['keep-alive']).toBeUndefined();

    // Anthropic headers route GET /v1/models -> Anthropic upstream
    const antModelsRes = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/models`,
      method: 'GET',
      headers: {
        'x-api-key': 'client-ant-key',
        'anthropic-version': '2023-06-01',
      },
    });
    expect(antModelsRes.status).toBe(200);
    expect(Buffer.compare(antModelsRes.body, anthropicModelsPayload)).toBe(0);

    // Anthropic POST /v1/messages remains completely unaffected
    const antMsgRes = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/messages`,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
      },
      body: Buffer.from(
        '{"model":"claude-sonnet-4-20250514","max_tokens":64,"messages":[{"role":"user","content":"hi"}]}',
        'utf8',
      ),
    });
    expect(antMsgRes.status).toBe(200);
    expect(Buffer.compare(antMsgRes.body, anthropicMessagesPayload)).toBe(0);
    expect(anthropicUpstream.calls).toHaveLength(2);
  });

  it('aborts OpenAI upstream immediately on client disconnect and enforces pull backpressure', async () => {
    let resolveUpstreamClosed!: () => void;
    const upstreamClosed = new Promise<void>((resolve) => {
      resolveUpstreamClosed = resolve;
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        'data: {"id":"1","choices":[{"index":0,"delta":{"content":"chunk"},"finish_reason":null}]}\n\n',
      );
      const interval = setInterval(() => {
        if (!res.writableEnded) {
          res.write(
            'data: {"id":"1","choices":[{"index":0,"delta":{"content":"more"},"finish_reason":null}]}\n\n',
          );
        }
      }, 25);
      res.on('close', () => {
        clearInterval(interval);
        resolveUpstreamClosed();
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;

    const proxy = await startIngressServer({
      port: 0,
      openaiUpstreamBaseUrl: `http://127.0.0.1:${addr.port}`,
    });
    proxies.push(proxy);

    await new Promise<void>((resolve, reject) => {
      const clientReq = http.request(
        {
          hostname: proxy.host,
          port: proxy.port,
          path: '/v1/chat/completions',
          method: 'POST',
          headers: { 'content-type': 'application/json' },
        },
        (res) => {
          res.once('data', () => {
            clientReq.destroy();
            resolve();
          });
        },
      );
      clientReq.on('error', () => {});
      clientReq.write('{"model":"gpt-4.1","stream":true,"messages":[{"role":"user","content":"hi"}]}');
      clientReq.end();
      setTimeout(() => reject(new Error('Client did not receive OpenAI chunk')), 3000);
    });

    await Promise.race([
      upstreamClosed,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('OpenAI upstream was not aborted')), 1500),
      ),
    ]);
    await new Promise<void>((resolve) => server.close(() => resolve()));

    // Backpressure test on encodeTransparentOpenAiResponse
    let pullsFromUpstream = 0;
    const upstreamStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pullsFromUpstream += 1;
          if (pullsFromUpstream <= 10) {
            controller.enqueue(
              new TextEncoder().encode(
                `data: {"id":"bp","choices":[{"index":0,"delta":{"content":"${pullsFromUpstream}"},"finish_reason":null}]}\n\n`,
              ),
            );
          } else {
            controller.close();
          }
        },
      },
      { highWaterMark: 1 },
    );

    const upstreamRes = new Response(upstreamStream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });

    const { response, observedPromise } = encodeTransparentOpenAiResponse(
      upstreamRes,
      () => {},
    );
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(pullsFromUpstream).toBeLessThanOrEqual(2);

    while (!(await reader.read()).done) {
      // Drain stream
    }
    const meta = await observedPromise;
    expect(meta?.chunks).toHaveLength(10);
  });

  it('validates the _template contributor adapter contract (zero byte mutation + usage extraction)', async () => {
    const reqBytes = Buffer.from(
      '{"model":"hermes-3","stream":false,"messages":[{"role":"user","content":"hi"}]}',
      'utf8',
    );
    const decodedReq = decodeTemplateRequest(reqBytes);
    expect(decodedReq?.model).toBe('hermes-3');
    expect(mapTemplateStopReasonToCanonical('tool_calls')).toBe('tool_use');

    const jsonBytes = new TextEncoder().encode(
      '{"id":"1","usage":{"prompt_tokens":40,"completion_tokens":12}}',
    );
    const upstreamRes = new Response(jsonBytes, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const { response, observedPromise } = encodeTransparentTemplateResponse(
      upstreamRes,
      () => {},
    );
    const outBytes = new Uint8Array(await response.arrayBuffer());
    expect(Buffer.compare(Buffer.from(outBytes), Buffer.from(jsonBytes))).toBe(0);

    const obs = await observedPromise;
    expect(obs?.usage.input).toBe(40);
    expect(obs?.usage.output).toBe(12);

    // Sanity check OpenAI JSON extractor handles empty/invalid JSON gracefully
    expect(extractOpenAiUsageFromJson(new TextEncoder().encode('not-json'))).toBeNull();
    expect(decodeOpenAiRequest(new TextEncoder().encode('[]'))).toBeNull();
  });
});
