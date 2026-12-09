import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const STRIPPED_HEADERS = new Set([
  'authorization',
  'x-api-key',
  'proxy-authorization',
  'cookie',
  'set-cookie',
]);

export function resolveRecordDir(optionDir?: string): string | null {
  const dir = optionDir ?? process.env.MIA_RECORD_DIR?.trim();
  return dir && dir.length > 0 ? path.resolve(dir) : null;
}

export function redactHeadersForRecording(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    if (!STRIPPED_HEADERS.has(key.toLowerCase())) {
      out[key] = value;
    }
  });
  return out;
}

export interface RecordedLegPayload {
  headers: Record<string, string>;
  chunksBase64: string[];
  bodyBase64: string;
}

export interface RecordedExchangeInput {
  method: string;
  path: string;
  status: number;
  leg1RequestHeaders: Headers;
  leg1RequestBody: Uint8Array | null;
  leg2UpstreamHeaders: Headers;
  leg2UpstreamBody: Uint8Array | null;
  leg3UpstreamResponseHeaders: Headers;
  leg3UpstreamChunks: Uint8Array[];
  leg4ClientResponseHeaders: Headers;
  leg4ClientChunks: Uint8Array[];
}

function encodeChunks(chunks: Uint8Array[]): { chunksBase64: string[]; bodyBase64: string } {
  const buffers = chunks.map((c) =>
    Buffer.from(c.buffer, c.byteOffset, c.byteLength),
  );
  return {
    chunksBase64: buffers.map((b) => b.toString('base64')),
    bodyBase64: Buffer.concat(buffers).toString('base64'),
  };
}

export function writeRecordedExchange(
  recordDir: string,
  input: RecordedExchangeInput,
): string {
  fs.mkdirSync(recordDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const id = crypto.randomUUID().slice(0, 8);
  const filePath = path.join(recordDir, `${ts}-${id}.exchange.json`);

  const leg1Data = encodeChunks(input.leg1RequestBody ? [input.leg1RequestBody] : []);
  const leg2Data = encodeChunks(input.leg2UpstreamBody ? [input.leg2UpstreamBody] : []);
  const leg3Data = encodeChunks(input.leg3UpstreamChunks);
  const leg4Data = encodeChunks(input.leg4ClientChunks);

  const payload = {
    timestamp: new Date().toISOString(),
    method: input.method,
    path: input.path,
    status: input.status,
    legs: {
      leg1_client_to_mia: {
        headers: redactHeadersForRecording(input.leg1RequestHeaders),
        ...leg1Data,
      },
      leg2_mia_to_upstream: {
        headers: redactHeadersForRecording(input.leg2UpstreamHeaders),
        ...leg2Data,
      },
      leg3_upstream_to_mia: {
        headers: redactHeadersForRecording(input.leg3UpstreamResponseHeaders),
        ...leg3Data,
      },
      leg4_mia_to_client: {
        headers: redactHeadersForRecording(input.leg4ClientResponseHeaders),
        ...leg4Data,
      },
    },
  };

  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return filePath;
}
