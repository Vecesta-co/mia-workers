import crypto from 'node:crypto';
import { serve, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import type { MiaRequest } from '../canonical/types.js';
import {
  decodeAnthropicRequest,
  type ObservedAnthropicResponse,
} from '../adapters/anthropic/decode.js';
import { encodeTransparentResponse } from '../adapters/anthropic/encode.js';
import { decodeOpenAiRequest } from '../adapters/openai/decode.js';
import { encodeTransparentOpenAiResponse } from '../adapters/openai/encode.js';
import type { ObservedOpenAiResponse } from '../adapters/openai/stream.js';
import type { MeasurementLedger } from '../ledger/db.js';
import { forwardToAnthropic } from '../upstream/anthropic.js';
import { forwardToOpenAi } from '../upstream/openai.js';
import { resolveRecordDir, writeRecordedExchange } from './record.js';

export const INGRESS_HOST = '127.0.0.1';
export const INGRESS_PORT = 8787;

export interface AnthropicProxyOptions {
  upstreamBaseUrl?: string;
  apiKey?: string;
  openaiUpstreamBaseUrl?: string;
  openaiApiKey?: string;
  fetchFn?: typeof fetch;
  recordDir?: string;
  ledger?: MeasurementLedger;
  /** P8: OpenAI routes can be disabled to isolate the P1 Anthropic surface. */
  enableOpenAi?: boolean;
  onRequestMetadata?: (meta: MiaRequest | null) => void;
  onResponseMetadata?: (meta: ObservedAnthropicResponse | null) => void;
  onOpenAiResponseMetadata?: (meta: ObservedOpenAiResponse | null) => void;
}

function shouldRouteModelsToOpenAi(
  headers: Headers,
  options: AnthropicProxyOptions,
): boolean {
  if (headers.has('x-api-key') || headers.has('anthropic-version')) {
    return false;
  }
  const auth = headers.get('authorization');
  if (auth && auth.trim().toLowerCase().startsWith('bearer ')) {
    return true;
  }
  if (
    (options.openaiUpstreamBaseUrl || options.openaiApiKey) &&
    !options.upstreamBaseUrl
  ) {
    return true;
  }
  return false;
}

export function createAnthropicProxyApp(
  options: AnthropicProxyOptions = {},
): Hono {
  const app = new Hono();
  const recordDir = resolveRecordDir(options.recordDir);
  const enableOpenAi = options.enableOpenAi ?? true;

  function recordLedgerEvent(params: {
    requestId: string;
    startMs: number;
    model: string | null;
    meta: ObservedAnthropicResponse | null;
    outcome: 'success' | 'failure';
    error: string | null;
  }): void {
    if (!options.ledger) return;
    try {
      options.ledger.recordEvent({
        request_id: params.requestId,
        ts: new Date().toISOString(),
        session_key: null,
        turn_key: null,
        client: 'anthropic-passthrough',
        mode: 'passthrough',
        tier: null,
        escalations: 0,
        thinker_model: null,
        coder_model: params.meta?.model ?? params.model,
        tok_in: params.meta?.usage.input ?? 0,
        tok_out: params.meta?.usage.output ?? 0,
        tok_cache_read: params.meta?.usage.cacheRead ?? 0,
        tok_cache_write: params.meta?.usage.cacheWrite ?? 0,
        tok_thinking: params.meta?.usage.thinking ?? 0,
        cost_usd: null,
        would_have_cost: null,
        latency_ms: Math.max(0, Date.now() - params.startMs),
        triage_confidence: null,
        outcome: params.outcome,
        error: params.error,
      });
    } catch {
      // I10: ledger write error must never break passthrough
    }
  }

  // Zero middleware on /v1/* — compression, body-parser, or logging middleware would buffer/reserialize and violate I2.
  async function proxyTransparent(
    request: Request,
    protocol: 'anthropic' | 'openai',
  ): Promise<Response> {
    const requestId = crypto.randomUUID();
    const startMs = Date.now();
    const upstreamAbort = new AbortController();
    const clientSignal = request.signal;
    let clientAborted = false;

    const abortUpstream = () => {
      clientAborted = true;
      if (!upstreamAbort.signal.aborted) {
        upstreamAbort.abort();
      }
    };

    if (clientSignal.aborted) {
      abortUpstream();
      recordLedgerEvent({
        requestId,
        startMs,
        model: null,
        meta: null,
        outcome: 'failure',
        error: 'Client aborted request',
      });
      return new Response(
        JSON.stringify({
          type: 'error',
          error: { type: 'client_aborted', message: 'Client aborted request' },
        }),
        { status: 499, headers: { 'content-type': 'application/json' } },
      );
    }

    clientSignal.addEventListener('abort', abortUpstream, { once: true });

    let rawBodyBytes: Uint8Array<ArrayBuffer> | null = null;
    let decodedRequest: MiaRequest | null = null;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const rawBuffer = await request.arrayBuffer();
      rawBodyBytes = new Uint8Array(rawBuffer);

      if (options.onRequestMetadata || options.ledger) {
        // I2: parse a copy strictly for metadata observation; original bytes remain untouched.
        decodedRequest =
          protocol === 'openai'
            ? decodeOpenAiRequest(rawBodyBytes)
            : decodeAnthropicRequest(rawBodyBytes);
        options.onRequestMetadata?.(decodedRequest);
      }
    }

    const url = new URL(request.url);
    const pathWithQuery = `${url.pathname}${url.search}`;

    let leg2Headers = new Headers();
    let leg2Body: Uint8Array | null = null;

    let upstreamRes: Response;
    try {
      upstreamRes =
        protocol === 'openai'
          ? await forwardToOpenAi({
              method: request.method,
              pathWithQuery,
              headers: request.headers,
              bodyBytes: rawBodyBytes,
              signal: upstreamAbort.signal,
              baseUrl: options.openaiUpstreamBaseUrl ?? options.upstreamBaseUrl,
              apiKey: options.openaiApiKey,
              fetchFn: options.fetchFn,
            })
          : await forwardToAnthropic({
              method: request.method,
              pathWithQuery,
              headers: request.headers,
              bodyBytes: rawBodyBytes,
              signal: upstreamAbort.signal,
              baseUrl: options.upstreamBaseUrl,
              apiKey: options.apiKey,
              fetchFn: options.fetchFn,
              onUpstreamRequest: recordDir
                ? ({ headers, bodyBytes }) => {
                    leg2Headers = headers;
                    leg2Body = bodyBytes ? new Uint8Array(bodyBytes) : null;
                  }
                : undefined,
            });
    } catch (err) {
      clientSignal.removeEventListener('abort', abortUpstream);
      const errMsg = err instanceof Error ? err.message : `Upstream ${protocol} request failed`;
      recordLedgerEvent({
        requestId,
        startMs,
        model: decodedRequest?.model ?? null,
        meta: null,
        outcome: 'failure',
        error: upstreamAbort.signal.aborted ? 'Client aborted request' : errMsg,
      });
      if (upstreamAbort.signal.aborted) {
        return new Response(null, { status: 499 });
      }
      return new Response(
        JSON.stringify({
          type: 'error',
          error: {
            type: 'api_error',
            message: errMsg,
          },
        }),
        { status: 502, headers: { 'content-type': 'application/json' } },
      );
    }

    if (protocol === 'openai') {
      const { response, observedPromise } = encodeTransparentOpenAiResponse(
        upstreamRes,
        abortUpstream,
      );

      void observedPromise
        .then((meta) => {
          options.onOpenAiResponseMetadata?.(meta);
        })
        .finally(() => {
          clientSignal.removeEventListener('abort', abortUpstream);
        });

      return response;
    }

    const leg3Chunks: Uint8Array[] = [];
    const leg4Chunks: Uint8Array[] = [];

    const { response, observedPromise } = encodeTransparentResponse(
      upstreamRes,
      abortUpstream,
      recordDir
        ? {
            onUpstreamChunk: (chunk) => leg3Chunks.push(chunk),
            onClientChunk: (chunk) => leg4Chunks.push(chunk),
          }
        : undefined,
    );

    void observedPromise
      .then((meta) => {
        options.onResponseMetadata?.(meta);
        recordLedgerEvent({
          requestId,
          startMs,
          model: decodedRequest?.model ?? null,
          meta,
          outcome: clientAborted || upstreamRes.status >= 400 ? 'failure' : 'success',
          error: clientAborted
            ? 'Client aborted mid-stream'
            : upstreamRes.status >= 400
              ? `HTTP ${upstreamRes.status}`
              : null,
        });
      })
      .catch((err) => {
        recordLedgerEvent({
          requestId,
          startMs,
          model: decodedRequest?.model ?? null,
          meta: null,
          outcome: 'failure',
          error: err instanceof Error ? err.message : 'Stream observation error',
        });
      })
      .finally(() => {
        clientSignal.removeEventListener('abort', abortUpstream);
        if (recordDir) {
          try {
            writeRecordedExchange(recordDir, {
              method: request.method,
              path: pathWithQuery,
              status: upstreamRes.status,
              leg1RequestHeaders: request.headers,
              leg1RequestBody: rawBodyBytes,
              leg2UpstreamHeaders: leg2Headers,
              leg2UpstreamBody: leg2Body,
              leg3UpstreamResponseHeaders: upstreamRes.headers,
              leg3UpstreamChunks: leg3Chunks,
              leg4ClientResponseHeaders: response.headers,
              leg4ClientChunks: leg4Chunks,
            });
          } catch {
            // I10: recording error must never break passthrough
          }
        }
      });

    return response;
  }

  // P1: Anthropic passthrough surface
  app.post('/v1/messages', (c) => proxyTransparent(c.req.raw, 'anthropic'));
  app.post('/v1/messages/count_tokens', (c) =>
    proxyTransparent(c.req.raw, 'anthropic'),
  );

  // P8: OpenAI routes (deferred to P8 — isolated from P1 Anthropic surface)
  if (enableOpenAi) {
    app.post('/v1/chat/completions', (c) => proxyTransparent(c.req.raw, 'openai'));
  }
  app.get('/v1/models', (c) => {
    const protocol =
      enableOpenAi && shouldRouteModelsToOpenAi(c.req.raw.headers, options)
        ? 'openai'
        : 'anthropic';
    return proxyTransparent(c.req.raw, protocol);
  });

  return app;
}

export interface RunningIngressServer {
  app: Hono;
  server: ServerType;
  host: '127.0.0.1';
  port: number;
  close: () => Promise<void>;
}

export function assertLoopbackHost(host: string): '127.0.0.1' | '::1' {
  const normalized = host.trim();
  if (normalized === '127.0.0.1' || normalized === '::1') {
    return normalized;
  }
  throw new Error(
    `Refusing to bind MIA ingress to non-loopback host "${host}". ` +
      'MIA must bind strictly to loopback (127.0.0.1) so paid API keys are never exposed to the local network. ' +
      'Remove any non-loopback host override and use 127.0.0.1:8787.',
  );
}

export async function startIngressServer(
  options: AnthropicProxyOptions & { host?: string; port?: number } = {},
): Promise<RunningIngressServer> {
  const bindHost = assertLoopbackHost(options.host ?? INGRESS_HOST);
  const app = createAnthropicProxyApp(options);
  const defaultPort = process.env.PORT
    ? Number(process.env.PORT)
    : process.env.MIA_PORT
      ? Number(process.env.MIA_PORT)
      : INGRESS_PORT;
  const port = options.port ?? defaultPort;

  return new Promise((resolve) => {
    const server = serve(
      {
        fetch: app.fetch,
        hostname: bindHost,
        port,
      },
      (info) => {
        resolve({
          app,
          server,
          host: INGRESS_HOST,
          port: info.port,
          close: () =>
            new Promise<void>((closeResolve, closeReject) => {
              server.close((err) => {
                if (err) {
                  closeReject(err);
                } else {
                  closeResolve();
                }
              });
            }),
        });
      },
    );
  });
}
