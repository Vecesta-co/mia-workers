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
import { forwardToAnthropic } from '../upstream/anthropic.js';
import { forwardToOpenAi } from '../upstream/openai.js';

export const INGRESS_HOST = '127.0.0.1';
export const INGRESS_PORT = 8787;

export interface AnthropicProxyOptions {
  upstreamBaseUrl?: string;
  apiKey?: string;
  openaiUpstreamBaseUrl?: string;
  openaiApiKey?: string;
  fetchFn?: typeof fetch;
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

  async function proxyTransparent(
    request: Request,
    protocol: 'anthropic' | 'openai',
  ): Promise<Response> {
    const upstreamAbort = new AbortController();
    const clientSignal = request.signal;

    const abortUpstream = () => {
      if (!upstreamAbort.signal.aborted) {
        upstreamAbort.abort();
      }
    };

    if (clientSignal.aborted) {
      abortUpstream();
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
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const rawBuffer = await request.arrayBuffer();
      rawBodyBytes = new Uint8Array(rawBuffer);

      if (options.onRequestMetadata) {
        // Parse a copy strictly for metadata observation; original bytes remain untouched.
        const decoded =
          protocol === 'openai'
            ? decodeOpenAiRequest(rawBodyBytes)
            : decodeAnthropicRequest(rawBodyBytes);
        options.onRequestMetadata(decoded);
      }
    }

    const url = new URL(request.url);
    const pathWithQuery = `${url.pathname}${url.search}`;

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
            });
    } catch (err) {
      clientSignal.removeEventListener('abort', abortUpstream);
      if (upstreamAbort.signal.aborted) {
        return new Response(null, { status: 499 });
      }
      return new Response(
        JSON.stringify({
          type: 'error',
          error: {
            type: 'api_error',
            message:
              err instanceof Error
                ? err.message
                : `Upstream ${protocol} request failed`,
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

    const { response, observedPromise } = encodeTransparentResponse(
      upstreamRes,
      abortUpstream,
    );

    void observedPromise
      .then((meta) => {
        options.onResponseMetadata?.(meta);
      })
      .finally(() => {
        clientSignal.removeEventListener('abort', abortUpstream);
      });

    return response;
  }

  app.post('/v1/messages', (c) => proxyTransparent(c.req.raw, 'anthropic'));
  app.post('/v1/messages/count_tokens', (c) =>
    proxyTransparent(c.req.raw, 'anthropic'),
  );
  app.post('/v1/chat/completions', (c) => proxyTransparent(c.req.raw, 'openai'));
  app.get('/v1/models', (c) => {
    const protocol = shouldRouteModelsToOpenAi(c.req.raw.headers, options)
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
