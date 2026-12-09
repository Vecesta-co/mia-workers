import { filterRequestHeaders } from '../adapters/anthropic/encode.js';

export const DEFAULT_ANTHROPIC_UPSTREAM_URL = 'https://api.anthropic.com';

export interface AnthropicForwardOptions {
  method: string;
  pathWithQuery: string;
  headers: Headers;
  bodyBytes: Uint8Array<ArrayBuffer> | null;
  signal: AbortSignal;
  baseUrl?: string;
  apiKey?: string;
  fetchFn?: typeof fetch;
  onUpstreamRequest?: (info: { headers: Headers; bodyBytes: Uint8Array | null }) => void;
}

export async function forwardToAnthropic(
  options: AnthropicForwardOptions,
): Promise<Response> {
  const baseUrl = (
    options.baseUrl ??
    process.env.ANTHROPIC_UPSTREAM_URL ??
    DEFAULT_ANTHROPIC_UPSTREAM_URL
  ).replace(/\/+$/, '');

  const outboundHeaders = filterRequestHeaders(options.headers);
  const envApiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY?.trim();
  if (envApiKey) {
    outboundHeaders.set('x-api-key', envApiKey);
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const targetUrl = `${baseUrl}${options.pathWithQuery}`;

  options.onUpstreamRequest?.({
    headers: outboundHeaders,
    bodyBytes: options.bodyBytes,
  });

  return fetchImpl(targetUrl, {
    method: options.method,
    headers: outboundHeaders,
    body: options.bodyBytes ?? undefined,
    signal: options.signal,
  });
}
