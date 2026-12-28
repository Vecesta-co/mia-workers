import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MiaConfig } from '../src/config/schema.js';
import { startIngressServer } from '../src/ingress/server.js';
import { MeasurementLedger } from '../src/ledger/db.js';
import { SessionStore } from '../src/session/store.js';
import { FreeProviderKeypool } from '../src/triage/keypool.js';

function makeGroqShadowConfig(): MiaConfig {
  return {
    config_version: 1,
    mode: 'shadow',
    triage: {
      providers: [
        {
          id: 'groq-gpt-oss-20b',
          model: 'openai/gpt-oss-20b',
          api_key_env: 'GROQ_API_KEY',
        },
      ],
      rotation: 'round_robin',
      timeout_ms: 1500,
      fallback_tier: 'medium',
    },
    slots: {
      coder: {
        small: 'openai/gpt-oss-20b',
        avg: 'openai/gpt-oss-120b',
        big: 'openai/gpt-oss-120b',
      },
      thinker: {
        trace: 'openai/gpt-oss-20b',
        light: 'openai/gpt-oss-20b',
        standard: 'openai/gpt-oss-20b',
        deep: 'openai/gpt-oss-120b',
        max: 'openai/gpt-oss-120b',
      },
    },
    tiers: {
      smallest: { coder: 'small', thinker: 'trace', graphify: false, context_cap: 16384 },
      small: { coder: 'small', thinker: 'light', graphify: false, context_cap: 32768 },
      medium: { coder: 'avg', thinker: 'standard', graphify: true, context_cap: 65536 },
      big: { coder: 'big', thinker: 'deep', graphify: true, context_cap: 131072 },
      biggest: { coder: 'big', thinker: 'max', graphify: true, context_cap: 200000 },
    },
    policy: {
      sticky_tier: true,
      escalate_on: ['tool_error', 'context_overflow'],
      deescalate_after_plan: true,
    },
    budgets: {
      per_turn_usd: 0.50,
      per_session_usd: 3.00,
      per_day_usd: 15.00,
    },
    default_model: 'openai/gpt-oss-120b',
  };
}

describe('Final Phase Step 3: Live OpenAI Multi-Turn Proof via MIA -> Groq', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it.skipIf(process.env.MIA_LIVE_OPENAI !== '1' || !process.env.GROQ_API_KEY)(
    'runs a 6-turn OpenAI task through MIA -> Groq with tool_calls, 4-leg byte fidelity, stickiness, I9, and token reconciliation',
    async () => {
      const apiKey = process.env.GROQ_API_KEY!.trim();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-live-oai-'));
      const recDir = path.join(tmpDir, 'recordings');
      const dbPath = path.join(tmpDir, 'ledger.db');
      cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

      const ledger = new MeasurementLedger(dbPath);
      const sessionStore = new SessionStore();
      const keypool = new FreeProviderKeypool([
        {
          id: 'groq-triage',
          provider: 'groq',
          model: 'openai/gpt-oss-20b',
          apiKey,
          dailyBudgetLimit: 500,
        },
      ]);

      let triageCalls = 0;
      const triagePromises: Promise<void>[] = [];
      const proxyGroq = await startIngressServer({
        port: 0,
        openaiUpstreamBaseUrl: 'https://api.groq.com/openai',
        openaiApiKey: apiKey,
        recordDir: recDir,
        ledger,
        config: makeGroqShadowConfig(),
        sessionStore,
        keypool,
        onRoutingDecision: (d) => {
          if (d.shadowTriagePromise) {
            triagePromises.push(d.shadowTriagePromise);
          }
        },
        triageFetchFn: async (input, init) => {
          triageCalls += 1;
          return globalThis.fetch(input, init);
        },
      });
      cleanups.push(async () => {
        await proxyGroq.close();
        ledger.close();
      });

      const endpoint = `http://${proxyGroq.host}:${proxyGroq.port}/v1/chat/completions`;
      const messages: Array<Record<string, unknown>> = [
        { role: 'system', content: 'You are a terse coding assistant. Reply in one short sentence.' },
        { role: 'user', content: 'Fix the typo recieve -> receive in README.md.' },
      ];

      const upstreamPromptTokens: number[] = [];
      const upstreamCompletionTokens: number[] = [];

      const sendTurn = async (extraMsgs: Array<Record<string, unknown>>) => {
        messages.push(...extraMsgs);
        const rawReq = Buffer.from(
          JSON.stringify({
            model: 'openai/gpt-oss-120b',
            stream: false,
            max_tokens: 256,
            reasoning_effort: 'low',
            messages,
          }),
          'utf8',
        );
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: rawReq,
        });
        expect(res.status).toBe(200);
        const json = (await res.json()) as {
          choices: Array<{ message: { role: string; content: string | null } }>;
          usage: { prompt_tokens: number; completion_tokens: number };
        };
        upstreamPromptTokens.push(json.usage.prompt_tokens);
        upstreamCompletionTokens.push(json.usage.completion_tokens);
        return json;
      };

      // Turn 1 (NEW_TURN) -> triage fires once
      const t1 = await sendTurn([]);
      // Turn 2 (CONTINUATION: simulated tool_calls + tool result) -> triage skipped
      await sendTurn([
        {
          role: 'assistant',
          content: t1.choices[0].message.content,
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'edit_file', arguments: '{"path":"README.md"}' } }],
        },
        { role: 'tool', tool_call_id: 'call_1', content: 'Updated README.md successfully.' },
      ]);
      // Turn 3 (CONTINUATION: second tool result) -> triage skipped
      await sendTurn([
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }],
        },
        { role: 'tool', tool_call_id: 'call_2', content: 'receive' },
      ]);
      // Turn 4 (CONTINUATION: assistant follow-up) -> triage skipped
      await sendTurn([
        { role: 'assistant', content: 'Verified README.md says receive.' },
      ]);
      // Turn 5 (CONTINUATION: third tool result) -> triage skipped
      await sendTurn([
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_3', type: 'function', function: { name: 'run_cmd', arguments: '{"cmd":"git diff"}' } }],
        },
        { role: 'tool', tool_call_id: 'call_3', content: '1 line changed.' },
      ]);
      // Turn 6 (CONTINUATION: final check) -> triage skipped
      await sendTurn([
        { role: 'assistant', content: 'All checks passed.' },
      ]);

      await Promise.allSettled(triagePromises);
      await new Promise((r) => setTimeout(r, 150));

      // 1. Triage fired ONCE on NEW_TURN only
      expect(triageCalls).toBe(1);

      // 2. I9 ledger count === exchange file count === 6
      const recFiles = fs.readdirSync(recDir).filter((f) => f.endsWith('.exchange.json'));
      const events = ledger.getEvents();
      expect(recFiles).toHaveLength(6);
      expect(events).toHaveLength(6);

      // 3. Session stickiness: all 6 events share the exact same session_key
      const sessionKeys = new Set(events.map((e) => e.session_key));
      expect(sessionKeys.size).toBe(1);

      // 4. 4-leg byte fidelity across all 6 recorded exchanges
      interface RecLeg {
        bodyBase64: string;
      }
      for (const f of recFiles) {
        const parsed = JSON.parse(fs.readFileSync(path.join(recDir, f), 'utf8')) as {
          legs: {
            leg1_client_to_mia: RecLeg;
            leg2_mia_to_upstream: RecLeg;
            leg3_upstream_to_mia: RecLeg;
            leg4_mia_to_client: RecLeg;
          };
        };
        const b1 = Buffer.from(parsed.legs.leg1_client_to_mia.bodyBase64, 'base64');
        const b2 = Buffer.from(parsed.legs.leg2_mia_to_upstream.bodyBase64, 'base64');
        const b3 = Buffer.from(parsed.legs.leg3_upstream_to_mia.bodyBase64, 'base64');
        const b4 = Buffer.from(parsed.legs.leg4_mia_to_client.bodyBase64, 'base64');
        expect(b1.equals(b2)).toBe(true);
        expect(b3.equals(b4)).toBe(true);
      }

      // 5. Token reconciliation: total ledger tok_in / tok_out match Groq usage sum exactly
      const sumUpstreamIn = upstreamPromptTokens.reduce((a, b) => a + b, 0);
      const sumUpstreamOut = upstreamCompletionTokens.reduce((a, b) => a + b, 0);
      const sumLedgerIn = events.reduce((a, e) => a + e.tok_in, 0);
      const sumLedgerOut = events.reduce((a, e) => a + e.tok_out, 0);
      expect(sumLedgerIn).toBe(sumUpstreamIn);
      expect(sumLedgerOut).toBe(sumUpstreamOut);

      // 6. Shadow savings report summary
      const actualUsd = events.reduce((a, e) => a + (e.cost_usd ?? 0), 0);
      const wouldHaveUsd = events.reduce((a, e) => a + (e.would_have_cost ?? 0), 0);
      console.info(
        `[Live OpenAI 6-Turn] triage_calls=${triageCalls} events=${events.length} rec_files=${recFiles.length} tok_in=${sumLedgerIn}/${sumUpstreamIn} tok_out=${sumLedgerOut}/${sumUpstreamOut} actual_usd=$${actualUsd.toFixed(6)} would_have_usd=$${wouldHaveUsd.toFixed(6)} saved_usd=$${(actualUsd - wouldHaveUsd).toFixed(6)}`,
      );
    },
  );
});
