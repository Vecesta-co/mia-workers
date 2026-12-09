import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runReport } from '../src/cli/report.js';
import { startIngressServer } from '../src/ingress/server.js';
import { MeasurementLedger } from '../src/ledger/db.js';

function startMockUpstream(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => handler(req, res));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}

function sendHttp(url: string, body: string): Promise<number> {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: Number(target.port),
        path: target.pathname,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

describe('P2 Invariant I9 Reconciliation: Recordings vs Ledger Events & Report', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('reconciles .exchange.json count === SQLite events count 1:1 across 200, 4xx, 5xx, and mid-stream abort', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-i9-rec-'));
    const recDir = path.join(tmpDir, 'recordings');
    const dbPath = path.join(tmpDir, 'ledger.db');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    let mode: 'sse_200' | 'json_200' | 'err_400' | 'err_429' | 'err_529' | 'hang_sse' = 'sse_200';

    const upstream = await startMockUpstream((_req, res) => {
      if (mode === 'sse_200') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","model":"claude-sonnet-4-20250514","usage":{"input_tokens":100,"output_tokens":1}}}\n\n' +
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":20}}\n\n' +
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        );
      } else if (mode === 'json_200') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"id":"m2","model":"claude-sonnet-4-20250514","stop_reason":"end_turn","usage":{"input_tokens":50,"output_tokens":10}}');
      } else if (mode === 'err_400' || mode === 'err_429' || mode === 'err_529') {
        const code = Number(mode.slice(4));
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(`{"type":"error","error":{"type":"http_${code}"}}`);
      } else {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('event: ping\ndata: {"type":"ping"}\n\n');
      }
    });
    cleanups.push(() => upstream.close());

    const ledger = new MeasurementLedger(dbPath);
    const proxy = await startIngressServer({
      port: 0,
      upstreamBaseUrl: upstream.baseUrl,
      recordDir: recDir,
      ledger,
      enableOpenAi: false,
    });
    cleanups.push(async () => {
      await proxy.close();
      ledger.close();
    });

    const url = `http://${proxy.host}:${proxy.port}/v1/messages`;
    const payload = '{"model":"claude-sonnet-4-20250514","messages":[]}';

    mode = 'sse_200';
    expect(await sendHttp(url, payload)).toBe(200);

    mode = 'json_200';
    expect(await sendHttp(url, payload)).toBe(200);

    mode = 'err_400';
    expect(await sendHttp(url, payload)).toBe(400);

    mode = 'err_429';
    expect(await sendHttp(url, payload)).toBe(429);

    mode = 'err_529';
    expect(await sendHttp(url, payload)).toBe(529);

    // Mid-stream client abort
    mode = 'hang_sse';
    await new Promise<void>((resolve) => {
      const target = new URL(url);
      const req = http.request(
        {
          hostname: target.hostname,
          port: Number(target.port),
          path: target.pathname,
          method: 'POST',
          headers: { 'content-type': 'application/json' },
        },
        (res) => {
          res.once('data', () => {
            req.destroy();
            setTimeout(resolve, 60);
          });
        },
      );
      req.on('error', () => {});
      req.write(payload);
      req.end();
    });

    await new Promise((r) => setTimeout(r, 80));

    const exchangeFiles = fs.readdirSync(recDir).filter((f) => f.endsWith('.exchange.json'));
    const events = ledger.getEvents();

    expect(exchangeFiles).toHaveLength(6);
    expect(events).toHaveLength(6);
    expect(events.filter((e) => e.outcome === 'success')).toHaveLength(2);
    expect(events.filter((e) => e.outcome === 'failure')).toHaveLength(4);

    const reportMd = runReport(dbPath, 'markdown');
    expect(reportMd).toContain('- **Total Requests**: 6');
    expect(reportMd).toContain('## Per-Tier Breakdown');
    expect(reportMd).toContain('## Per-Model Breakdown');
    expect(reportMd).toContain('Latency p50');
    expect(reportMd).toContain('Latency p95');
    expect(reportMd).toContain('Escalation Rate');
  });
});
