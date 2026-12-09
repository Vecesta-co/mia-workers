import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeTransparentResponse } from '../src/adapters/anthropic/encode.js';
import { calculatePercentile } from '../src/cli/report.js';
import {
  type RunningIngressServer,
  startIngressServer,
} from '../src/ingress/server.js';
import { MeasurementLedger } from '../src/ledger/db.js';

interface RecordedUpstreamCall {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

interface MockUpstream {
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
): Promise<MockUpstream> {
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
          new Promise<void>((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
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

describe('P1 Anthropic Byte-Fidelity Matrix (12 Cases + Recording + Overhead)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function setupProxy(
    handler: (req: http.IncomingMessage, body: Buffer, res: http.ServerResponse) => void,
    extraOptions: Parameters<typeof startIngressServer>[0] = {},
  ): Promise<{ upstream: MockUpstream; proxy: RunningIngressServer; proxyUrl: string }> {
    const upstream = await startMockUpstream(handler);
    cleanups.push(() => upstream.close());
    const proxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      enableOpenAi: false,
      ...extraOptions,
    });
    cleanups.push(() => proxy.close());
    return { upstream, proxy, proxyUrl: `http://${proxy.host}:${proxy.port}` };
  }

  it('Case 1: streaming plain text is byte-identical', async () => {
    const sse = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-sonnet-4-20250514","usage":{"input_tokens":10,"output_tokens":1}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello world"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join('');

    const { upstream, proxyUrl } = await setupProxy((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.end(sse);
    });

    const reqBody = Buffer.from('{"model":"claude-sonnet-4-20250514","stream":true,"messages":[{"role":"user","content":"hi"}]}');
    const direct = await rawHttp({ url: `${upstream.baseUrl}/v1/messages`, method: 'POST', headers: { 'content-type': 'application/json' }, body: reqBody });
    const viaMia = await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', headers: { 'content-type': 'application/json' }, body: reqBody });

    expect(viaMia.status).toBe(200);
    expect(Buffer.compare(viaMia.body, direct.body)).toBe(0);
    expect(Buffer.compare(upstream.calls[1].body, reqBody)).toBe(0);
  });

  it('Case 2: tool_use with fragmented input_json_delta across many chunks is byte-identical', async () => {
    const chunks = [
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_123","name":"write_file","input":{}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"pa"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"th\\":\\"a.ts\\","}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"content\\":\\"x\\"}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":20}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ];

    const { upstream, proxyUrl } = await setupProxy((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const c of chunks) res.write(c);
      res.end();
    });

    const reqBody = Buffer.from('{"model":"claude-sonnet-4-20250514","stream":true,"messages":[]}');
    const direct = await rawHttp({ url: `${upstream.baseUrl}/v1/messages`, method: 'POST', body: reqBody });
    const viaMia = await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', body: reqBody });

    expect(Buffer.compare(viaMia.body, direct.body)).toBe(0);
  });

  it('Case 3: thinking / thinking_delta blocks pass through byte-identically', async () => {
    const sse = [
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Step 1..."}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":15,"thinking_tokens":12}}\n\n',
    ].join('');

    const { upstream, proxyUrl } = await setupProxy((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(sse);
    });

    const reqBody = Buffer.from('{"model":"claude-3-7-sonnet-latest","thinking":{"type":"enabled","budget_tokens":1024},"stream":true,"messages":[]}');
    const direct = await rawHttp({ url: `${upstream.baseUrl}/v1/messages`, method: 'POST', body: reqBody });
    const viaMia = await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', body: reqBody });

    expect(Buffer.compare(viaMia.body, direct.body)).toBe(0);
  });

  it('Case 4: multi-turn with tool_result preserves exact request and response bytes', async () => {
    const reqBody = Buffer.from(JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      stream: false,
      messages: [
        { role: 'user', content: 'Edit file' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'const x = 1;' }] },
      ],
    }));
    const resJson = '{"id":"msg_mt","type":"message","role":"assistant","content":[{"type":"text","text":"Done"}],"stop_reason":"end_turn","usage":{"input_tokens":50,"output_tokens":4}}';

    const { upstream, proxyUrl } = await setupProxy((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(resJson);
    });

    const direct = await rawHttp({ url: `${upstream.baseUrl}/v1/messages`, method: 'POST', body: reqBody });
    const viaMia = await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', body: reqBody });

    expect(Buffer.compare(viaMia.body, direct.body)).toBe(0);
    expect(Buffer.compare(upstream.calls[1].body, reqBody)).toBe(0);
  });

  it('Case 5: non-streaming (stream:false) JSON response is byte-identical', async () => {
    const rawJson = '{\n  "id": "msg_ns",\n  "stop_reason": "end_turn",\n  "usage": {"input_tokens": 11, "output_tokens": 7, "cache_read_input_tokens": 5}\n}';
    const { upstream, proxyUrl } = await setupProxy((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(rawJson);
    });

    const reqBody = Buffer.from('{"model":"claude-sonnet-4-20250514","stream":false,"messages":[{"role":"user","content":"hi"}]}');
    const direct = await rawHttp({ url: `${upstream.baseUrl}/v1/messages`, method: 'POST', body: reqBody });
    const viaMia = await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', body: reqBody });

    expect(Buffer.compare(viaMia.body, direct.body)).toBe(0);
  });

  it('Case 6: upstream 400 / 401 / 429 / 529 status, headers, and body are byte-identical', async () => {
    const statuses = [400, 401, 429, 529];
    for (const statusCode of statuses) {
      const errBody = `{"type":"error","error":{"type":"err_${statusCode}","message":"upstream ${statusCode}"}}`;
      const { upstream, proxyUrl } = await setupProxy((_req, _body, res) => {
        res.writeHead(statusCode, {
          'content-type': 'application/json',
          'retry-after': '17',
          'x-upstream-err': `code-${statusCode}`,
        });
        res.end(errBody);
      });

      const direct = await rawHttp({ url: `${upstream.baseUrl}/v1/messages`, method: 'POST', body: Buffer.from('{}') });
      const viaMia = await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', body: Buffer.from('{}') });

      expect(viaMia.status).toBe(direct.status);
      expect(viaMia.headers['retry-after']).toBe('17');
      expect(viaMia.headers['x-upstream-err']).toBe(`code-${statusCode}`);
      expect(Buffer.compare(viaMia.body, direct.body)).toBe(0);
    }
  });

  it('Case 7: client abort mid-stream aborts upstream fetch and still writes a ledger event (I9)', async () => {
    const ledger = new MeasurementLedger(':memory:');
    cleanups.push(() => ledger.close());

    let upstreamAborted = false;
    let upstreamResolve!: () => void;
    const upstreamStarted = new Promise<void>((r) => {
      upstreamResolve = r;
    });

    const { proxyUrl } = await setupProxy((_req, _body, _res) => {}, {
      ledger,
      fetchFn: async (_url, init) => {
        init?.signal?.addEventListener('abort', () => {
          upstreamAborted = true;
        });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: ping\ndata: {"type":"ping"}\n\n'));
            upstreamResolve();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    await new Promise<void>((resolve) => {
      const target = new URL(`${proxyUrl}/v1/messages`);
      const req = http.request(
        {
          hostname: target.hostname,
          port: Number(target.port),
          path: target.pathname,
          method: 'POST',
          headers: { 'content-type': 'application/json' },
        },
        (res) => {
          res.once('data', async () => {
            await upstreamStarted;
            req.destroy();
            setTimeout(resolve, 60);
          });
        },
      );
      req.on('error', () => {});
      req.write('{"model":"claude-sonnet-4-20250514","stream":true,"messages":[]}');
      req.end();
    });

    expect(upstreamAborted).toBe(true);
    const events = ledger.getEvents();
    expect(events).toHaveLength(1);
    expect(events[0].outcome).toBe('failure');
  });

  it('Case 8: slow client backpressure holds without unbounded buffering', async () => {
    let pulls = 0;
    const upstreamStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 20) {
          controller.close();
          return;
        }
        controller.enqueue(new TextEncoder().encode(`data: {"n":${pulls}}\n\n`));
      },
    });

    const { response } = encodeTransparentResponse(
      new Response(upstreamStream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
      () => {},
    );

    await new Promise((r) => setTimeout(r, 25));
    expect(pulls).toBeLessThanOrEqual(2);

    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    await reader.cancel();
  });

  it('Case 9: payload >1MB passes through byte-identically', async () => {
    const largeText = 'A'.repeat(1_200_000);
    const reqBody = Buffer.from(JSON.stringify({ model: 'claude-sonnet-4-20250514', stream: false, content: largeText }));
    const resBody = Buffer.from(JSON.stringify({ id: 'msg_1mb', content: [{ type: 'text', text: largeText }] }));

    const { upstream, proxyUrl } = await setupProxy((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(resBody);
    });

    const viaMia = await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', body: reqBody });
    expect(viaMia.body.byteLength).toBeGreaterThan(1_000_000);
    expect(Buffer.compare(viaMia.body, resBody)).toBe(0);
    expect(Buffer.compare(upstream.calls[0].body, reqBody)).toBe(0);
  });

  it('Case 10: unicode / emoji multi-byte UTF-8 split across chunk boundaries survives verbatim', async () => {
    const fullSse = 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello 🚀🔥 世界"}}\n\n';
    const rawBuf = Buffer.from(fullSse, 'utf8');
    // Split directly inside the 4-byte 🚀 UTF-8 sequence
    const rocketIdx = rawBuf.indexOf(Buffer.from('🚀', 'utf8'));
    const part1 = rawBuf.subarray(0, rocketIdx + 2);
    const part2 = rawBuf.subarray(rocketIdx + 2);

    const { upstream, proxyUrl } = await setupProxy((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.write(part1);
      setTimeout(() => res.end(part2), 10);
    });

    const direct = await rawHttp({ url: `${upstream.baseUrl}/v1/messages`, method: 'POST', body: Buffer.from('{}') });
    const viaMia = await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', body: Buffer.from('{}') });

    expect(Buffer.compare(viaMia.body, direct.body)).toBe(0);
    expect(viaMia.body.toString('utf8')).toContain('🚀🔥 世界');
  });

  it('Case 11: SSE ping / keepalive frames pass through verbatim', async () => {
    const sse = 'event: ping\ndata: {"type": "ping"}\n\n: keepalive\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';
    const { upstream, proxyUrl } = await setupProxy((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(sse);
    });

    const direct = await rawHttp({ url: `${upstream.baseUrl}/v1/messages`, method: 'POST', body: Buffer.from('{}') });
    const viaMia = await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', body: Buffer.from('{}') });

    expect(Buffer.compare(viaMia.body, direct.body)).toBe(0);
  });

  it('Case 12: GET /v1/models and POST /v1/messages/count_tokens pass through byte-identically', async () => {
    const { upstream, proxyUrl } = await setupProxy((req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url?.startsWith('/v1/models')) {
        res.end('{"data":[{"id":"claude-sonnet-4-20250514"}]}');
      } else {
        res.end('{"input_tokens":42}');
      }
    });

    const dModels = await rawHttp({ url: `${upstream.baseUrl}/v1/models`, method: 'GET' });
    const mModels = await rawHttp({ url: `${proxyUrl}/v1/models`, method: 'GET' });
    expect(Buffer.compare(mModels.body, dModels.body)).toBe(0);

    const countReq = Buffer.from('{"model":"claude-sonnet-4-20250514","messages":[{"role":"user","content":"hi"}]}');
    const dCount = await rawHttp({ url: `${upstream.baseUrl}/v1/messages/count_tokens`, method: 'POST', body: countReq });
    const mCount = await rawHttp({ url: `${proxyUrl}/v1/messages/count_tokens`, method: 'POST', body: countReq });
    expect(Buffer.compare(mCount.body, dCount.body)).toBe(0);
  });

  it('Record mode (MIA_RECORD_DIR): captures all 4 legs binary-safely, splits 4-byte emoji without mangling, and enforces Buffer.equals + header delta allowlist', async () => {
    const recDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-rec-4leg-'));
    cleanups.push(() => fs.rmSync(recDir, { recursive: true, force: true }));

    const sseText = 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Split emoji: 🚀🔥"}} \n\n';
    const sseBuf = Buffer.from(sseText, 'utf8');
    const rocketIdx = sseBuf.indexOf(Buffer.from('🚀', 'utf8'));
    // Deliberately split the 4-byte UTF-8 sequence for 🚀 across two chunks
    const chunkA = sseBuf.subarray(0, rocketIdx + 2);
    const chunkB = sseBuf.subarray(rocketIdx + 2);

    // Prove per-chunk UTF-8 string decoding would corrupt the split emoji
    const mangled = Buffer.from(
      new TextDecoder().decode(chunkA) + new TextDecoder().decode(chunkB),
      'utf8',
    );
    expect(mangled.equals(sseBuf)).toBe(false);

    const { proxyUrl } = await setupProxy(
      (_req, _body, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'set-cookie': 'secret=1' });
        res.write(chunkA);
        setTimeout(() => res.end(chunkB), 10);
      },
      { recordDir: recDir },
    );

    const reqBody = Buffer.from('{"model":"claude-sonnet-4-20250514","stream":true,"messages":[{"role":"user","content":"🚀"}]}');
    const res = await rawHttp({
      url: `${proxyUrl}/v1/messages`,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'sk-ant-SHOULD_NOT_BE_RECORDED',
        authorization: 'Bearer SHOULD_NOT_BE_RECORDED',
        'anthropic-version': '2023-06-01',
        'x-custom-trace': 'keep-me-123',
      },
      body: reqBody,
    });
    expect(res.status).toBe(200);
    expect(res.body.equals(sseBuf)).toBe(true);

    // Wait briefly for .finally() disk flush
    await new Promise((r) => setTimeout(r, 50));
    const files = fs.readdirSync(recDir).filter((f) => f.endsWith('.exchange.json'));
    expect(files).toHaveLength(1);

    interface RecordedLeg {
      headers: Record<string, string>;
      chunksBase64: string[];
      bodyBase64: string;
    }
    const recorded = JSON.parse(fs.readFileSync(path.join(recDir, files[0]), 'utf8')) as {
      legs: {
        leg1_client_to_mia: RecordedLeg;
        leg2_mia_to_upstream: RecordedLeg;
        leg3_upstream_to_mia: RecordedLeg;
        leg4_mia_to_client: RecordedLeg;
      };
    };

    expect(recorded.legs).toBeDefined();
    const { leg1_client_to_mia: leg1, leg2_mia_to_upstream: leg2, leg3_upstream_to_mia: leg3, leg4_mia_to_client: leg4 } = recorded.legs;

    // R3: Buffer.equals across request legs (1 vs 2) and response legs (3 vs 4)
    const b1 = Buffer.from(leg1.bodyBase64, 'base64');
    const b2 = Buffer.from(leg2.bodyBase64, 'base64');
    const b3 = Buffer.from(leg3.bodyBase64, 'base64');
    const b4 = Buffer.from(leg4.bodyBase64, 'base64');

    expect(b1.equals(reqBody)).toBe(true);
    expect(b1.equals(b2)).toBe(true);
    expect(b3.equals(sseBuf)).toBe(true);
    expect(b3.equals(b4)).toBe(true);

    // Per-chunk base64 reassembly also equals the full Buffer
    const reassembled3 = Buffer.concat(leg3.chunksBase64.map((c) => Buffer.from(c, 'base64')));
    const reassembled4 = Buffer.concat(leg4.chunksBase64.map((c) => Buffer.from(c, 'base64')));
    expect(reassembled3.equals(sseBuf)).toBe(true);
    expect(reassembled4.equals(sseBuf)).toBe(true);

    // Auth headers stripped on all legs
    expect(leg1.headers['x-api-key']).toBeUndefined();
    expect(leg1.headers['authorization']).toBeUndefined();
    expect(leg2.headers['x-api-key']).toBeUndefined();
    expect(leg2.headers['authorization']).toBeUndefined();
    expect(leg3.headers['set-cookie']).toBeUndefined();
    expect(leg4.headers['set-cookie']).toBeUndefined();

    // R3: Allowed request header deltas between leg1 and leg2 (hop-by-hop, auth, and accept-encoding: identity only)
    const allowedReqDeltas = new Set([
      'connection',
      'keep-alive',
      'proxy-authenticate',
      'proxy-authorization',
      'te',
      'trailers',
      'transfer-encoding',
      'upgrade',
      'host',
      'content-length',
      'authorization',
      'x-api-key',
      'accept-encoding',
    ]);
    const allReqKeys = new Set([...Object.keys(leg1.headers), ...Object.keys(leg2.headers)]);
    for (const key of allReqKeys) {
      if (allowedReqDeltas.has(key.toLowerCase())) continue;
      expect(leg2.headers[key], `Unexpected request header delta for "${key}"`).toBe(leg1.headers[key]);
    }
    expect(leg2.headers['x-custom-trace']).toBe('keep-me-123');
    expect(leg2.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('GATE (F.4): measured proxy passthrough overhead p95 < 15ms', async () => {
    const { upstream, proxyUrl } = await setupProxy((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"id":"msg_perf","usage":{"input_tokens":5,"output_tokens":5}}');
    });

    const reqBody = Buffer.from('{"model":"claude-sonnet-4-20250514","stream":false,"messages":[]}');
    // Warm up
    await rawHttp({ url: `${upstream.baseUrl}/v1/messages`, method: 'POST', body: reqBody });
    await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', body: reqBody });

    const overheads: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      await rawHttp({ url: `${upstream.baseUrl}/v1/messages`, method: 'POST', body: reqBody });
      const directMs = performance.now() - t0;

      const t1 = performance.now();
      await rawHttp({ url: `${proxyUrl}/v1/messages`, method: 'POST', body: reqBody });
      const miaMs = performance.now() - t1;

      overheads.push(Math.max(0, miaMs - directMs));
    }

    overheads.sort((a, b) => a - b);
    const p95 = calculatePercentile(overheads, 95);
    expect(p95).toBeLessThan(15);
  });
});
