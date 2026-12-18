import { filterRequestHeaders } from '../adapters/anthropic/encode.js';

export const DEFAULT_OPENAI_UPSTREAM_URL = 'https://api.openai.com';

export interface OpenAiForwardOptions {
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

export async function forwardToOpenAi(
  options: OpenAiForwardOptions,
): Promise<Response> {
  const baseUrl = (
    options.baseUrl ??
    process.env.OPENAI_UPSTREAM_URL ??
    DEFAULT_OPENAI_UPSTREAM_URL
  ).replace(/\/+$/, '');

  const outboundHeaders = filterRequestHeaders(options.headers);
  const envApiKey = options.apiKey ?? process.env.OPENAI_API_KEY?.trim();
  if (envApiKey) {
    outboundHeaders.set('authorization', `Bearer ${envApiKey}`);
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
