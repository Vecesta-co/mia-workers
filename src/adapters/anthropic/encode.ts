import {
  extractAnthropicUsageFromJson,
  observeAnthropicSseStream,
  type ObservedAnthropicResponse,
} from './decode.js';

export const HOP_BY_HOP_HEADERS = new Set([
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
]);

export function filterRequestHeaders(incoming: Headers): Headers {
  const out = new Headers();
  incoming.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) {
      return;
    }
    // Avoid upstream gzip compression so fetch never alters body framing vs headers
    if (lower === 'accept-encoding') {
      return;
    }
    out.set(key, value);
  });
  out.set('accept-encoding', 'identity');
  return out;
}

export function filterResponseHeaders(upstream: Headers): Headers {
  const out = new Headers();
  const hadContentEncoding = upstream.has('content-encoding');

  upstream.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (
      lower === 'connection' ||
      lower === 'keep-alive' ||
      lower === 'proxy-authenticate' ||
      lower === 'proxy-authorization' ||
      lower === 'te' ||
      lower === 'trailers' ||
      lower === 'transfer-encoding' ||
      lower === 'upgrade'
    ) {
      return;
    }
    // If fetch transparently decoded a compressed upstream body, drop stale encoding/length
    if (
      hadContentEncoding &&
      (lower === 'content-encoding' || lower === 'content-length')
    ) {
      return;
    }
    out.set(key, value);
  });

  return out;
}

export interface TeedAnthropicResponse {
  response: Response;
  observedPromise: Promise<ObservedAnthropicResponse | null>;
}

async function collectObserverBytes(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } catch {
    // Aborted stream
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Pull-driven transparent tee: upstream chunks are pulled strictly at the
 * downstream client's pace (true TCP/Web-Stream backpressure), passed to the
 * client byte-for-byte untouched, and tapped into an observer stream for
 * metadata extraction without ever reserializing or buffering partial tool JSON.
 */
export interface TransparentTeeHooks {
  onUpstreamChunk?: (chunk: Uint8Array) => void;
  onClientChunk?: (chunk: Uint8Array) => void;
}

export function encodeTransparentResponse(
  upstreamResponse: Response,
  onClientCancel: () => void,
  hooks?: TransparentTeeHooks,
): TeedAnthropicResponse {
  const headers = filterResponseHeaders(upstreamResponse.headers);

  if (upstreamResponse.body === null) {
    return {
      response: new Response(null, {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        headers,
      }),
      observedPromise: Promise.resolve(null),
    };
  }

  const upstreamReader = upstreamResponse.body.getReader();
  let observerController!: ReadableStreamDefaultController<Uint8Array>;
  let observerClosed = false;

  const observerStream = new ReadableStream<Uint8Array>({
    start(controller) {
      observerController = controller;
    },
  });

  const closeObserver = () => {
    if (!observerClosed) {
      observerClosed = true;
      try {
        observerController.close();
      } catch {
        // Ignore already-closed observer stream
      }
    }
  };

  const backpressureClientStream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { value, done } = await upstreamReader.read();
          if (done) {
            closeObserver();
            controller.close();
            return;
          }
          if (value) {
            if (hooks?.onUpstreamChunk) {
              // Leg 3 (upstream -> MIA): copy raw bytes at upstream boundary without buffering.
              hooks.onUpstreamChunk(new Uint8Array(value));
            }
            if (!observerClosed) {
              observerController.enqueue(value);
            }
            controller.enqueue(value);
            if (hooks?.onClientChunk) {
              // Leg 4 (MIA -> client): copy raw bytes as sent downstream without reserializing (I2).
              hooks.onClientChunk(new Uint8Array(value));
            }
          }
        } catch (err) {
          closeObserver();
          controller.error(err);
        }
      },
      async cancel(reason) {
        onClientCancel();
        closeObserver();
        try {
          await upstreamReader.cancel(reason);
        } catch {
          // Ignore cancellation errors on closed upstream
        }
      },
    },
    { highWaterMark: 1 },
  );

  const contentType = (
    upstreamResponse.headers.get('content-type') ?? ''
  ).toLowerCase();
  const isSse = contentType.includes('text/event-stream');

  const observedPromise = isSse
    ? observeAnthropicSseStream(observerStream)
    : collectObserverBytes(observerStream).then((bytes) =>
        extractAnthropicUsageFromJson(bytes),
      );

  const response = new Response(backpressureClientStream, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers,
  });

  return { response, observedPromise };
}
