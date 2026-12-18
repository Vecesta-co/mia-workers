/**
 * Replaces ONLY the top-level `"model": "..."` string literal in raw JSON bytes
 * without parsing or reserializing the payload (Invariant I2).
 * All other keys, whitespace, formatting, and tool_use arguments survive byte-for-byte.
 */
export function swapTopLevelModelInJsonBytes(
  rawBytes: Uint8Array<ArrayBuffer>,
  newModel: string,
): Uint8Array<ArrayBuffer> {
  const raw = new TextDecoder().decode(rawBytes);
  const len = raw.length;
  let i = 0;

  while (i < len && /\s/.test(raw[i])) i += 1;
  if (raw[i] !== '{') {
    return rawBytes;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  let expectingKeyAtDepth1 = false;
  let foundModelKeyAtDepth1 = false;
  let expectingColon = false;
  let expectingModelValue = false;

  for (; i < len; i += 1) {
    const ch = raw[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
        const literalEnd = i + 1;
        if (depth === 1) {
          if (expectingModelValue) {
            const replacement = JSON.stringify(newModel);
            const patched = raw.slice(0, stringStart) + replacement + raw.slice(literalEnd);
            return new TextEncoder().encode(patched);
          }
          if (expectingKeyAtDepth1) {
            const keyVal = JSON.parse(raw.slice(stringStart, literalEnd)) as string;
            expectingKeyAtDepth1 = false;
            if (keyVal === 'model') {
              foundModelKeyAtDepth1 = true;
              expectingColon = true;
            }
          }
        }
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      stringStart = i;
      continue;
    }

    if (ch === '{' || ch === '[') {
      depth += 1;
      if (depth === 1 && ch === '{') {
        expectingKeyAtDepth1 = true;
      }
      if (expectingModelValue) {
        // model was not a string; abort without mutating
        return rawBytes;
      }
      continue;
    }

    if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth <= 0) {
        return rawBytes;
      }
      continue;
    }

    if (depth === 1) {
      if (expectingColon && ch === ':') {
        expectingColon = false;
        expectingModelValue = foundModelKeyAtDepth1;
        foundModelKeyAtDepth1 = false;
      } else if (ch === ',') {
        expectingKeyAtDepth1 = true;
        expectingColon = false;
        expectingModelValue = false;
        foundModelKeyAtDepth1 = false;
      }
    }
  }

  return rawBytes;
}
