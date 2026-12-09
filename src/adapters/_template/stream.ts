import type { MiaUsage } from '../../canonical/types.js';
import { emptyTemplateUsage } from './decode.js';

export interface ObservedTemplateResponse {
  usage: MiaUsage;
  stopReason: string | null;
  chunks: number;
}

export async function observeTemplateSseStream(
  observerStream: ReadableStream<Uint8Array>,
): Promise<ObservedTemplateResponse> {
  const result: ObservedTemplateResponse = {
    usage: emptyTemplateUsage(),
    stopReason: null,
    chunks: 0,
  };

  const reader = observerStream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('data:')) {
          result.chunks += 1;
        }
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore
    }
  }

  return result;
}
