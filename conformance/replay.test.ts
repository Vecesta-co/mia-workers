import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { MiaRequest } from '../src/canonical/types.js';
import type { ObservedAnthropicResponse } from '../src/adapters/anthropic/decode.js';
import { encodeTransparentResponse } from '../src/adapters/anthropic/encode.js';
import {
  INGRESS_HOST,
  INGRESS_PORT,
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

// Recorded Claude Code multi-block SSE session fixture (intentionally unsorted JSON keys & fragmented input_json_delta)
const CLAUDE_CODE_SSE_CHUNKS: string[] = [
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_01ReplayCC","type":"message","role":"assistant","model":"claude-sonnet-4-20250514","content":[],"stop_reason":null,"usage":{"input_tokens":340,"cache_creation_input_tokens":120,"cache_read_input_tokens":900,"output_tokens":1}}}\n\n',
  'event: ping\ndata: {"type": "ping"}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Plan edits across files"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Updating file now."}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"id":"toolu_01EditFile","name":"edit_file","type":"tool_use","input":{}}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"pa"}}\n\n',
  'event: ping\ndata: {"type":"ping"}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"th\\":\\"src/a.ts\\","}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"\\"old\\":\\"a\\",\\"new\\":\\"b\\"}"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":88,"thinking_tokens":19}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
];

describe('Transparent Anthropic Proxy Replay Conformance (Tee, Do Not Reserialize)', () => {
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

  it('defaults ingress binding strictly to 127.0.0.1:8787', () => {
    expect(INGRESS_HOST).toBe('127.0.0.1');
    expect(INGRESS_PORT).toBe(8787);
  });

  it('replays a recorded Claude Code SSE session with IDENTICAL request & response bytes', async () => {
    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
      });
      let i = 0;
      const timer = setInterval(() => {
        if (i >= CLAUDE_CODE_SSE_CHUNKS.length) {
          clearInterval(timer);
          res.end();
          return;
        }
        res.write(CLAUDE_CODE_SSE_CHUNKS[i]);
        i += 1;
      }, 2);
    });
    upstreams.push(upstream);

    let capturedReqMeta = null as MiaRequest | null;
    let resolveRespMeta!: (meta: ObservedAnthropicResponse | null) => void;
    const respMetaPromise = new Promise<ObservedAnthropicResponse | null>(
      (resolve) => {
        resolveRespMeta = resolve;
      },
    );

    const proxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      apiKey: 'sk-ant-env-test',
      onRequestMetadata: (meta) => {
        capturedReqMeta = meta;
      },
      onResponseMetadata: (meta) => {
        resolveRespMeta(meta);
      },
    });
    proxies.push(proxy);

    // Intentionally non-alphabetical keys & uneven spacing to detect any reserialization
    const rawRequestBytes = Buffer.from(
      '{"stream":true, "max_tokens": 4096,"model":"claude-sonnet-4-20250514","thinking":{"type":"enabled","budget_tokens":2048},"tools":[{"input_schema":{"type":"object"},"name":"edit_file"}],"messages":[{"content":"Edit src/a.ts","role":"user"}]}\n',
      'utf8',
    );
    const reqHeaders = {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'interleaved-thinking-2025-05-14',
    };

    const directRes = await rawHttpRequest({
      url: `${upstream.baseUrl}/v1/messages`,
      method: 'POST',
      headers: reqHeaders,
      body: rawRequestBytes,
    });

    const miaRes = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/messages`,
      method: 'POST',
      headers: reqHeaders,
      body: rawRequestBytes,
    });

    expect(miaRes.status).toBe(200);
    expect(directRes.status).toBe(200);
    expect(Buffer.compare(miaRes.body, directRes.body)).toBe(0);

    expect(upstream.calls).toHaveLength(2);
    expect(Buffer.compare(upstream.calls[1].body, rawRequestBytes)).toBe(0);

    expect(capturedReqMeta?.format).toBe('anthropic');
    expect(capturedReqMeta?.thinking.budget).toBe(2048);
    expect(capturedReqMeta?.tools[0]?.name).toBe('edit_file');

    const observed = await respMetaPromise;
    expect(observed).not.toBeNull();
    expect(observed?.stopReason).toBe('tool_use');
    expect(observed?.toolInputJsonChunks).toBe(3);
    expect(observed?.usage).toEqual({
      input: 340,
      output: 88,
      cacheRead: 900,
      cacheWrite: 120,
      thinking: 19,
    });
    expect(observed?.events.map((e) => e.event)).toEqual([
      'message_start',
      'ping',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'content_block_start',
      'content_block_delta',
      'ping',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ]);
  });

  it('forwards non-streaming JSON, GET /v1/models, and POST /v1/messages/count_tokens byte-faithfully', async () => {
    const rawNonStreamJson = Buffer.from(
      '{"usage":{"output_tokens":12,"input_tokens":50},"stop_reason":"tool_use","content":[{"input":{"b":2,"a":1},"name":"read_file","id":"toolu_raw","type":"tool_use"}],"id":  "msg_non_stream"}',
      'utf8',
    );
    const rawModelsJson = Buffer.from(
      '{"data":[{"id":"claude-sonnet-4-20250514","display_name":"Claude Sonnet 4"}],"has_more":false}',
      'utf8',
    );
    const rawCountJson = Buffer.from('{"input_tokens": 42}', 'utf8');

    const upstream = await startMockUpstream((req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url?.startsWith('/v1/models')) {
        res.end(rawModelsJson);
      } else if (req.url === '/v1/messages/count_tokens') {
        res.end(rawCountJson);
      } else {
        res.end(rawNonStreamJson);
      }
    });
    upstreams.push(upstream);

    const proxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      apiKey: 'sk-ant-env-test',
    });
    proxies.push(proxy);

    const directMsg = await rawHttpRequest({
      url: `${upstream.baseUrl}/v1/messages`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: Buffer.from('{"z":1,"a":2}', 'utf8'),
    });
    const miaMsg = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/messages`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: Buffer.from('{"z":1,"a":2}', 'utf8'),
    });
    expect(Buffer.compare(miaMsg.body, directMsg.body)).toBe(0);

    const directModels = await rawHttpRequest({
      url: `${upstream.baseUrl}/v1/models?limit=5`,
      method: 'GET',
    });
    const miaModels = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/models?limit=5`,
      method: 'GET',
    });
    expect(Buffer.compare(miaModels.body, directModels.body)).toBe(0);
    expect(upstream.calls[3].url).toBe('/v1/models?limit=5');

    const countBody = Buffer.from(
      '{"messages":[{"role":"user","content":"hi"}],"model":"claude-sonnet-4-20250514"}',
      'utf8',
    );
    const directCount = await rawHttpRequest({
      url: `${upstream.baseUrl}/v1/messages/count_tokens`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: countBody,
    });
    const miaCount = await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/messages/count_tokens`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: countBody,
    });
    expect(Buffer.compare(miaCount.body, directCount.body)).toBe(0);
  });

  it('strips hop-by-hop headers while forwarding Anthropic protocol headers', async () => {
    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);

    const proxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      apiKey: 'sk-ant-env-test',
    });
    proxies.push(proxy);

    await rawHttpRequest({
      url: `http://${proxy.host}:${proxy.port}/v1/models`,
      method: 'GET',
      headers: {
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'prompt-caching-2024-07-31',
        'x-custom-trace': 'trace-abc',
        'proxy-authorization': 'Basic secret',
        te: 'trailers',
        'keep-alive': 'timeout=5',
      },
    });

    const forwarded = upstream.calls[0].headers;
    expect(forwarded['anthropic-version']).toBe('2023-06-01');
    expect(forwarded['anthropic-beta']).toBe('prompt-caching-2024-07-31');
    expect(forwarded['x-custom-trace']).toBe('trace-abc');
    expect(forwarded['x-api-key']).toBe('sk-ant-env-test');
    expect(forwarded['proxy-authorization']).toBeUndefined();
    expect(forwarded.te).toBeUndefined();
    expect(forwarded['keep-alive']).toBeUndefined();
  });

  it('aborts upstream immediately when client disconnects mid-stream (no dangling sockets)', async () => {
    let resolveUpstreamClosed!: () => void;
    const upstreamClosed = new Promise<void>((resolve) => {
      resolveUpstreamClosed = resolve;
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: ping\ndata: {"type":"ping"}\n\n');
      const interval = setInterval(() => {
        if (!res.writableEnded) {
          res.write('event: ping\ndata: {"type":"ping"}\n\n');
        }
      }, 25);

      res.on('close', () => {
        clearInterval(interval);
        resolveUpstreamClosed();
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const addr = server.address() as AddressInfo;
    const upstreamUrl = `http://127.0.0.1:${addr.port}`;

    const proxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstreamUrl,
      apiKey: 'sk-ant-env-test',
    });
    proxies.push(proxy);

    await new Promise<void>((resolve, reject) => {
      const clientReq = http.request(
        {
          hostname: proxy.host,
          port: proxy.port,
          path: '/v1/messages',
          method: 'POST',
          headers: { 'content-type': 'application/json' },
        },
        (res) => {
          res.once('data', () => {
            // Destroy client socket immediately after receiving first SSE frame
            clientReq.destroy();
            resolve();
          });
        },
      );
      clientReq.on('error', () => {
        // Expected on destroy
      });
      clientReq.write('{"stream":true,"messages":[{"role":"user","content":"hi"}]}');
      clientReq.end();
      setTimeout(() => reject(new Error('Client did not receive first chunk')), 3000);
    });

    // Upstream socket must close promptly without dangling
    await Promise.race([
      upstreamClosed,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error('Upstream socket was not aborted after client disconnect')),
          1500,
        ),
      ),
    ]);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('respects downstream pull backpressure without eager unbounded buffering', async () => {
    let pullsFromUpstream = 0;
    const upstreamStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pullsFromUpstream += 1;
          if (pullsFromUpstream <= 10) {
            controller.enqueue(
              new TextEncoder().encode(
                `event: ping\ndata: {"seq":${pullsFromUpstream}}\n\n`,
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

    const { response, observedPromise } = encodeTransparentResponse(
      upstreamRes,
      () => {},
    );

    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    // Strict pull-driven backpressure: downstream reading 1 chunk must not drain all 10 upstream chunks
    expect(pullsFromUpstream).toBeLessThanOrEqual(2);

    while (!(await reader.read()).done) {
      // Drain remaining chunks
    }
    const meta = await observedPromise;
    expect(meta?.events).toHaveLength(10);
  });
});
