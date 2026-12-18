import {
  filterResponseHeaders,
  type TransparentTeeHooks,
} from '../anthropic/encode.js';
import { extractOpenAiUsageFromJson } from './decode.js';
import {
  observeOpenAiSseStream,
  type ObservedOpenAiResponse,
} from './stream.js';

export interface TeedOpenAiResponse {
  response: Response;
  observedPromise: Promise<ObservedOpenAiResponse | null>;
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
    // Stream aborted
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
 * Pull-driven transparent tee for OpenAI Chat Completions responses:
 * streams bytes to the client untouched under strict downstream backpressure,
 * while feeding the metadata observer branch in parallel without reserializing.
 */
export function encodeTransparentOpenAiResponse(
  upstreamResponse: Response,
  onClientCancel: () => void,
  hooks?: TransparentTeeHooks,
): TeedOpenAiResponse {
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
        // Ignore already-closed observer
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
              hooks.onUpstreamChunk(new Uint8Array(value));
            }
            if (!observerClosed) {
              observerController.enqueue(value);
            }
            controller.enqueue(value);
            if (hooks?.onClientChunk) {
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
          // Ignore cancel error on closed upstream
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
    ? observeOpenAiSseStream(observerStream)
    : collectObserverBytes(observerStream).then((bytes) =>
        extractOpenAiUsageFromJson(bytes),
      );

  const response = new Response(backpressureClientStream, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers,
  });

  return { response, observedPromise };
}
