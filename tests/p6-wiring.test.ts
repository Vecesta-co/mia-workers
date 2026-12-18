import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { calculatePercentile, runReport } from '../src/cli/report.js';
import type { MiaConfig } from '../src/config/schema.js';
import {
  type RoutingDecisionInfo,
  startIngressServer,
} from '../src/ingress/server.js';
import { MeasurementLedger } from '../src/ledger/db.js';
import { withMeasurementLedger } from '../src/ledger/record.js';
import { SessionStore } from '../src/session/store.js';
import { FreeProviderKeypool } from '../src/triage/keypool.js';

function makeConfig(mode: 'shadow' | 'advise' | 'enforce' = 'shadow'): MiaConfig {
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

function startMockUpstream(
  handler: (req: http.IncomingMessage, body: Buffer, res: http.ServerResponse) => void,
): Promise<{
  baseUrl: string;
  bodies: Buffer[];
  close: () => Promise<void>;
}> {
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

describe('P6 Pipeline Wiring, Shadow/Advise/Enforce Modes, Overhead & Savings Report', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('E: wired mode=shadow produces IDENTICAL request/response bytes to unwired passthrough with zero reserialization', async () => {
    const ssePayload = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_p6","model":"claude-sonnet-4-20250514","usage":{"input_tokens":120,"output_tokens":1}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"edit_file","input":{}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.ts\\"}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":22}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join('');

    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.end(ssePayload);
    });
    cleanups.push(() => upstream.close());

    // Intentionally unsorted JSON keys & irregular whitespace to prove zero reserialization
    const rawReqBytes = Buffer.from(
      '{  "stream": true,  "messages": [ {"content": "Fix typo", "role": "user"} ], "model" : "claude-sonnet-4-20250514" }',
      'utf8',
    );

    const unwired = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      enableOpenAi: false,
    });
    cleanups.push(() => unwired.close());

    const ledger = new MeasurementLedger(':memory:');
    cleanups.push(() => ledger.close());
    const keypool = new FreeProviderKeypool([
      { id: 'or-1', provider: 'openrouter', model: 'm1', apiKey: 'sk-or-test' },
    ]);
    let lastDecision: RoutingDecisionInfo | undefined;

    const wired = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      enableOpenAi: false,
      config: makeConfig('shadow'),
      ledger,
      sessionStore: new SessionStore(),
      keypool,
      onRoutingDecision: (d) => {
        lastDecision = d;
      },
      triageFetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    elaboration: 'Trivial typo fix',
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
    cleanups.push(() => wired.close());

    const resUnwired = await rawHttp({
      url: `http://${unwired.host}:${unwired.port}/v1/messages`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawReqBytes,
    });
    const resWired = await rawHttp({
      url: `http://${wired.host}:${wired.port}/v1/messages`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawReqBytes,
    });

    expect(resWired.status).toBe(200);
    expect(resWired.body.equals(resUnwired.body)).toBe(true);
    expect(upstream.bodies[0].equals(rawReqBytes)).toBe(true);
    expect(upstream.bodies[1].equals(rawReqBytes)).toBe(true);

    await lastDecision?.shadowTriagePromise;
    await new Promise((r) => setTimeout(r, 30));
    const events = ledger.getEvents();
    expect(events).toHaveLength(1);
    expect(events[0].mode).toBe('shadow');
    expect(events[0].tier).toBe('smallest');
    expect(events[0].would_have_cost).not.toBeNull();
  });

  it('C & D: advise adds X-Mia-Suggested-Tier without changing bytes; enforce routes NEW_TURN and holds sticky tier on CONTINUATION', async () => {
    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"id":"m1","model":"claude-3-5-haiku-latest","stop_reason":"end_turn","usage":{"input_tokens":100,"output_tokens":20}}');
    });
    cleanups.push(() => upstream.close());

    const ledger = new MeasurementLedger(':memory:');
    cleanups.push(() => ledger.close());
    const sessionStore = new SessionStore();
    const keypool = new FreeProviderKeypool([
      { id: 'or-1', provider: 'openrouter', model: 'm1', apiKey: 'sk-or-test' },
    ]);

    let triageCalls = 0;
    const triageFetchFn: typeof fetch = async () => {
      triageCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  elaboration: 'Simple rename',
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
    };

    // 1. Advise mode check
    const adviseProxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      enableOpenAi: false,
      config: makeConfig('advise'),
      sessionStore: new SessionStore(),
      keypool,
      triageFetchFn,
    });
    cleanups.push(() => adviseProxy.close());

    const advRes = await rawHttp({
      url: `http://${adviseProxy.host}:${adviseProxy.port}/v1/messages`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: Buffer.from('{"model":"claude-sonnet-4-20250514","stream":false,"messages":[{"role":"user","content":"Rename var"}]}'),
    });
    expect(advRes.headers['x-mia-mode']).toBe('advise');
    expect(advRes.headers['x-mia-suggested-tier']).toBeDefined();
    expect(JSON.parse(upstream.bodies[0].toString('utf8')).model).toBe('claude-sonnet-4-20250514');

    // 2. Enforce mode: NEW_TURN routes to small coder (haiku); CONTINUATION skips triage and holds sticky tier
    const enforceProxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      enableOpenAi: false,
      config: makeConfig('enforce'),
      ledger,
      sessionStore,
      keypool,
      triageFetchFn,
    });
    cleanups.push(() => enforceProxy.close());

    triageCalls = 0;
    await rawHttp({
      url: `http://${enforceProxy.host}:${enforceProxy.port}/v1/messages`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(
        JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          stream: false,
          messages: [{ role: 'user', content: 'Rename var' }],
        }),
      ),
    });
    expect(triageCalls).toBe(1);
    expect(JSON.parse(upstream.bodies[1].toString('utf8')).model).toBe('claude-3-5-haiku-latest');

    // Continuation with tool_result -> skips triage completely, holds haiku
    await rawHttp({
      url: `http://${enforceProxy.host}:${enforceProxy.port}/v1/messages`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(
        JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          stream: false,
          messages: [
            { role: 'user', content: 'Rename var' },
            { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'edit', input: {} }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] },
          ],
        }),
      ),
    });
    expect(triageCalls).toBe(1);
    expect(JSON.parse(upstream.bodies[2].toString('utf8')).model).toBe('claude-3-5-haiku-latest');
  });

  it('F: continuation overhead p95 < 10ms and NEW_TURN async shadow triage does not block response path', async () => {
    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"id":"m_perf","usage":{"input_tokens":10,"output_tokens":5}}');
    });
    cleanups.push(() => upstream.close());

    const sessionStore = new SessionStore();
    const keypool = new FreeProviderKeypool([
      { id: 'or-1', provider: 'openrouter', model: 'm1', apiKey: 'sk-or-test' },
    ]);
    const decisions: RoutingDecisionInfo[] = [];

    const proxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      enableOpenAi: false,
      config: makeConfig('shadow'),
      sessionStore,
      keypool,
      onRoutingDecision: (d) => decisions.push(d),
      // Simulate slow 120ms free triage provider — must NOT block NEW_TURN response
      triageFetchFn: async () => {
        await new Promise((r) => setTimeout(r, 120));
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    elaboration: 'Task',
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
      },
    });
    cleanups.push(() => proxy.close());

    const newTurnOverheads: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const body = Buffer.from(
        JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          stream: false,
          messages: [{ role: 'user', content: `New task ${i}` }],
        }),
      );
      await rawHttp({
        url: `http://${proxy.host}:${proxy.port}/v1/messages`,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      newTurnOverheads.push(decisions[decisions.length - 1].overheadMs);
    }

    const contOverheads: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const body = Buffer.from(
        JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          stream: false,
          messages: [
            { role: 'user', content: 'New task 0' },
            { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'read', input: {} }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'ok' }] },
          ],
        }),
      );
      await rawHttp({
        url: `http://${proxy.host}:${proxy.port}/v1/messages`,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      contOverheads.push(decisions[decisions.length - 1].overheadMs);
    }

    newTurnOverheads.sort((a, b) => a - b);
    contOverheads.sort((a, b) => a - b);
    const contP95 = calculatePercentile(contOverheads, 95);
    const newTurnP95 = calculatePercentile(newTurnOverheads, 95);

    console.info(
      `[P6 Overhead] CONTINUATION p95=${contP95.toFixed(3)}ms | NEW_TURN (async triage) p95=${newTurnP95.toFixed(3)}ms`,
    );
    expect(contP95).toBeLessThan(10);
    expect(newTurnP95).toBeLessThan(20);
  });

  it('G: I9 reconciliation with pipeline wired records exact 1:1 events with tier and would_have_cost', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-p6-i9-'));
    const recDir = path.join(tmpDir, 'recordings');
    const dbPath = path.join(tmpDir, 'ledger.db');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    let step = 0;
    const upstream = await startMockUpstream((_req, _body, res) => {
      step += 1;
      if (step === 1) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"id":"m1","model":"claude-sonnet-4-20250514","usage":{"input_tokens":500,"output_tokens":100}}');
      } else {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end('{"type":"error","error":{"type":"rate_limit_error"}}');
      }
    });
    cleanups.push(() => upstream.close());

    const ledger = new MeasurementLedger(dbPath);
    const proxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      enableOpenAi: false,
      recordDir: recDir,
      ledger,
      config: makeConfig('shadow'),
      sessionStore: new SessionStore(),
      keypool: new FreeProviderKeypool([]),
    });
    cleanups.push(async () => {
      await proxy.close();
      ledger.close();
    });

    await rawHttp({
      url: `http://${proxy.host}:${proxy.port}/v1/messages`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: Buffer.from('{"model":"claude-sonnet-4-20250514","messages":[{"role":"user","content":"Hello"}]}'),
    });
    await rawHttp({
      url: `http://${proxy.host}:${proxy.port}/v1/messages`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: Buffer.from('{"model":"claude-sonnet-4-20250514","messages":[{"role":"user","content":"Retry"}]}'),
    });

    await new Promise((r) => setTimeout(r, 60));
    const files = fs.readdirSync(recDir).filter((f) => f.endsWith('.exchange.json'));
    const events = ledger.getEvents();

    expect(files).toHaveLength(2);
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.tier !== null && e.would_have_cost !== null)).toBe(true);
  });

  it('H: synthetic shadow savings report computes and prints "would have saved" correctly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-p6-rep-'));
    const dbPath = path.join(tmpDir, 'savings.db');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const ledger = new MeasurementLedger(dbPath);
    await withMeasurementLedger(
      {
        ledger,
        mode: 'shadow',
        tier: 'small',
        coderModel: 'claude-opus-4-20250514', // actual: 100k*15/1e6 + 10k*75/1e6 = $2.25
        tokIn: 100_000,
        tokOut: 10_000,
        wouldHaveCost: 0.12, // haiku: 100k*0.80/1e6 + 10k*4/1e6 = $0.12
        latencyMs: 150,
      },
      async () => {},
    );
    ledger.close();

    const md = runReport(dbPath, 'markdown');
    expect(md).toContain('**Shadow Savings**: would have saved $2.1300 (94.7%)');
  });
});
