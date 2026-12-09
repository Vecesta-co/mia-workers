# MIA Wire-Format Conformance & Traffic Recording

This directory contains byte-level conformance tests verifying Invariant I2 (byte-faithful passthrough).

## Recording Your Own Real Session (`MIA_RECORD_DIR`)

You can capture real Anthropic API exchanges locally without exposing API keys:

1. Start MIA with `MIA_RECORD_DIR` set to a local directory (already gitignored under `recordings/`):

   **PowerShell (Windows):**
   ```powershell
   $env:MIA_RECORD_DIR = "./recordings"
   pnpm mia start
   ```

   **bash / zsh (macOS / Linux):**
   ```bash
   MIA_RECORD_DIR=./recordings pnpm mia start
   ```

2. Point Claude Code (or any Anthropic client) at MIA in another terminal:

   ```bash
   ANTHROPIC_BASE_URL=http://127.0.0.1:8787 claude
   ```

3. Run a multi-file edit or tool-call task. MIA writes one `.exchange.json` file per HTTP exchange in `MIA_RECORD_DIR`, containing:
   - `requestHeaders` and `responseHeaders` with `authorization`, `x-api-key`, `proxy-authorization`, `cookie`, and `set-cookie` stripped.
   - `requestBodyBase64` and `responseBodyBase64` containing the exact, untouched raw wire bytes.

4. Replay or inspect the recorded bytes against `conformance/replay.test.ts` to verify `Buffer.compare(miaBytes, directBytes) === 0`.

> **Note:** Only record against scratch or public repositories if you intend to share or commit recordings. Never commit API keys or private source code.
