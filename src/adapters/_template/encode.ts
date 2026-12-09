import { filterResponseHeaders } from '../anthropic/encode.js';
import { extractTemplateUsageFromJson } from './decode.js';
import {
  observeTemplateSseStream,
  type ObservedTemplateResponse,
} from './stream.js';

export function encodeTransparentTemplateResponse(
  upstreamResponse: Response,
  onClientCancel: () => void,
): {
  response: Response;
  observedPromise: Promise<ObservedTemplateResponse | null>;
} {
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
        // Ignore
      }
    }
  };

  const clientStream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { value, done } = await upstreamReader.read();
        if (done) {
          closeObserver();
          controller.close();
          return;
        }
        if (value) {
          if (!observerClosed) observerController.enqueue(value);
          controller.enqueue(value);
        }
      },
      async cancel(reason) {
        onClientCancel();
        closeObserver();
        await upstreamReader.cancel(reason).catch(() => {});
      },
    },
    { highWaterMark: 1 },
  );

  const isSse = (upstreamResponse.headers.get('content-type') ?? '')
    .toLowerCase()
    .includes('text/event-stream');

  const observedPromise = isSse
    ? observeTemplateSseStream(observerStream)
    : new Response(observerStream).arrayBuffer().then((buf) =>
        extractTemplateUsageFromJson(new Uint8Array(buf)),
      );

  return {
    response: new Response(clientStream, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers,
    }),
    observedPromise,
  };
}
