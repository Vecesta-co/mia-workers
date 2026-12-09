import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MiaRequest } from '../src/canonical/types.js';
import type { MiaConfig } from '../src/config/schema.js';
import { executePipeline, sanitizeErrorForLog } from '../src/core/pipeline.js';
import { MeasurementLedger } from '../src/ledger/db.js';
import { SessionStore } from '../src/session/store.js';
import { FreeProviderKeypool } from '../src/triage/keypool.js';

function makeConfig(): MiaConfig {
  return {
    config_version: 1,
    mode: 'enforce',
    triage: {
      providers: [
        {
          id: 'or-free',
          model: 'meta-llama/llama-3.3-70b-instruct:free',
          api_key_env: 'OPENROUTER_API_KEY',
        },
      ],
      rotation: 'round_robin',
      timeout_ms: 1500,
      fallback_tier: 'medium',
    },
    slots: {
      coder: {
        small: 'claude-3-5-haiku-latest',
        avg: 'claude-sonnet-4-20250514',
        big: 'claude-opus-4-20250514',
      },
      thinker: {
        trace: 'gemini-2.5-flash',
        light: 'claude-3-7-sonnet-latest',
        standard: 'claude-sonnet-4-20250514',
        deep: 'o3-mini',
        max: 'claude-opus-4-20250514',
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
      escalate_on: ['tool_error'],
      deescalate_after_plan: true,
    },
    budgets: {
      per_turn_usd: 1.0,
      per_session_usd: 10.0,
      per_day_usd: 50.0,
    },
    default_model: 'claude-sonnet-4-20250514',
  };
}

describe('Security: I10 Fail-Open Error Log Sanitization (A4)', () => {
  const ledgers: MeasurementLedger[] = [];

  afterEach(() => {
    while (ledgers.length > 0) {
      ledgers.pop()?.close();
    }
    vi.restoreAllMocks();
  });

  it('redacts fake API keys and omits attached authorization headers from stderr on fail-open', async () => {
    const ledger = new MeasurementLedger(':memory:');
    ledgers.push(ledger);
    const sessionStore = new SessionStore();
    const keypool = new FreeProviderKeypool([]);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const fakeKey = 'sk-ant-FAKE123';
    const fakeHeaderSecret = 'Bearer sk-proj-HEADER_SECRET_XYZ_987';

    const req: MiaRequest = {
      format: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      messages: [{ role: 'user', content: 'Run security check' }],
      tools: [],
      stream: false,
      thinking: { budget: 0 },
      meta: { clientId: 'sec-test' },
    };

    // Case 1: Error message contains fake key "sk-ant-FAKE123"
    await executePipeline(
      req,
      {
        config: makeConfig(),
        ledger,
        sessionStore,
        keypool,
        beforePolicyHook: () => {
          const err = new TypeError(`Upstream rejected key ${fakeKey}`);
          throw err;
        },
      },
      async () => ({
        body: { ok: true },
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, thinking: 0 },
        latencyMs: 1,
      }),
    );

    // Case 2: Error carries a headers object with authorization
    await executePipeline(
      req,
      {
        config: makeConfig(),
        ledger,
        sessionStore,
        keypool,
        beforePolicyHook: () => {
          const err = Object.assign(new RangeError('Bad upstream response'), {
            headers: {
              authorization: fakeHeaderSecret,
              'x-api-key': 'sk-ant-ANOTHER_HDR_KEY',
            },
          });
          throw err;
        },
      },
      async () => ({
        body: { ok: true },
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, thinking: 0 },
        latencyMs: 1,
      }),
    );

    const captured = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');

    expect(captured).not.toContain(fakeKey);
    expect(captured).not.toContain(fakeHeaderSecret);
    expect(captured).not.toContain('HEADER_SECRET_XYZ_987');
    expect(captured).not.toContain('ANOTHER_HDR_KEY');

    expect(captured).toContain('TypeError');
    expect(captured).toContain('RangeError');
    expect(captured).toContain('[REDACTED_SECRET]');
    expect(captured).toContain('Bad upstream response');

    // Direct unit check on sanitizeErrorForLog
    const sanitized = sanitizeErrorForLog(
      Object.assign(new Error(`Leak ${fakeKey}`), {
        headers: { authorization: fakeHeaderSecret },
      }),
    );
    expect(sanitized).toContain('Error:');
    expect(sanitized).toContain('[REDACTED_SECRET]');
    expect(sanitized).not.toContain(fakeKey);
    expect(sanitized).not.toContain(fakeHeaderSecret);
  });
});
