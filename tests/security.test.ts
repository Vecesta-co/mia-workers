import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MiaRequest } from '../src/canonical/types.js';
import type { MiaConfig } from '../src/config/schema.js';
import { executePipeline, sanitizeErrorForLog } from '../src/core/pipeline.js';
import { MeasurementLedger } from '../src/ledger/db.js';
import { withMeasurementLedger } from '../src/ledger/record.js';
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

function makeReq(): MiaRequest {
  return {
    format: 'anthropic',
    model: 'claude-sonnet-4-20250514',
    messages: [{ role: 'user', content: 'Run security check' }],
    tools: [],
    stream: false,
    thinking: { budget: 0 },
    meta: { clientId: 'sec-test' },
  };
}

describe('Security: I10 Fail-Open & Ledger Error Log Sanitization (A4 / P1.E)', () => {
  const ledgers: MeasurementLedger[] = [];

  afterEach(() => {
    while (ledgers.length > 0) {
      ledgers.pop()?.close();
    }
    vi.restoreAllMocks();
  });

  async function runFailOpenWithError(thrown: unknown): Promise<string> {
    const ledger = new MeasurementLedger(':memory:');
    ledgers.push(ledger);
    const sessionStore = new SessionStore();
    const keypool = new FreeProviderKeypool([]);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executePipeline(
      makeReq(),
      {
        config: makeConfig(),
        ledger,
        sessionStore,
        keypool,
        beforePolicyHook: () => {
          throw thrown;
        },
      },
      async () => ({
        body: { ok: true },
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, thinking: 0 },
        latencyMs: 1,
      }),
    );

    return errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
  }

  it('redacts fake API key "sk-ant-FAKE123" from err.message', async () => {
    const captured = await runFailOpenWithError(
      new TypeError('Upstream rejected key sk-ant-FAKE123'),
    );
    expect(captured).not.toContain('sk-ant-FAKE123');
    expect(captured).toContain('TypeError');
    expect(captured).toContain('[REDACTED_SECRET]');
  });

  it('omits err.headers authorization and x-api-key values from stderr', async () => {
    const headerSecret = 'Bearer sk-proj-HEADER_SECRET_XYZ_987';
    const apiKeyHeader = 'sk-ant-HDR_SECRET_456';
    const err = Object.assign(new RangeError('Bad upstream response'), {
      headers: {
        authorization: headerSecret,
        'x-api-key': apiKeyHeader,
      },
    });

    const captured = await runFailOpenWithError(err);
    expect(captured).not.toContain(headerSecret);
    expect(captured).not.toContain('HEADER_SECRET_XYZ_987');
    expect(captured).not.toContain(apiKeyHeader);
    expect(captured).toContain('RangeError');
    expect(captured).toContain('Bad upstream response');
  });

  it('redacts secrets embedded in err.stack and trims directory paths', async () => {
    const stackKey = 'sk-ant-STACK_LEAK_777';
    const err = new Error('Stack leak test');
    err.stack = [
      'Error: Stack leak test',
      `    at callUpstream (C:\\Users\\dev\\secret-repo\\src\\client.ts:42:10) ${stackKey}`,
      '    at async run (/home/dev/private/runner.ts:12:3)',
    ].join('\n');

    const captured = await runFailOpenWithError(err);
    expect(captured).not.toContain(stackKey);
    expect(captured).not.toContain('C:\\Users\\dev\\secret-repo\\src\\');
    expect(captured).not.toContain('/home/dev/private/');
    expect(captured).toContain('Error: Stack leak test');
    expect(captured).toContain('[REDACTED_SECRET]');
  });

  it('omits secrets attached to err.cause from stderr', async () => {
    const causeKey = 'sk-ant-CAUSE_SECRET_888';
    const err = new Error('Outer policy failure', {
      cause: new Error(`Inner auth failure with ${causeKey}`),
    });

    const captured = await runFailOpenWithError(err);
    expect(captured).not.toContain(causeKey);
    expect(captured).toContain('Error: Outer policy failure');
  });

  it('redacts secrets in src/ledger/record.ts ledgerErr catch path', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ledgerKey = 'sk-ant-LEDGER_ERR_999';
    const ledgerBearer = 'Bearer tok_ledger_secret_111';

    const fakeLedger = {
      recordEvent: () => {
        throw new Error(`SQLite write failed with ${ledgerKey} and ${ledgerBearer}`);
      },
    } as unknown as MeasurementLedger;

    await withMeasurementLedger(
      {
        ledger: fakeLedger,
        coderModel: 'claude-sonnet-4-20250514',
      },
      async () => 'ok',
    );

    const captured = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(captured).not.toContain(ledgerKey);
    expect(captured).not.toContain('tok_ledger_secret_111');
    expect(captured).toContain('[MIA Ledger Error]');
    expect(captured).toContain('[REDACTED_SECRET]');
    expect(captured).toContain('[REDACTED_AUTH]');
  });

  it('sanitizeErrorForLog unit check preserves err.name and redacts message', () => {
    const sanitized = sanitizeErrorForLog(
      Object.assign(new SyntaxError('Invalid token sk-ant-FAKE123'), {
        headers: { authorization: 'Bearer sk-proj-SHOULD_NOT_APPEAR' },
      }),
    );
    expect(sanitized).toContain('SyntaxError:');
    expect(sanitized).toContain('[REDACTED_SECRET]');
    expect(sanitized).not.toContain('sk-ant-FAKE123');
    expect(sanitized).not.toContain('SHOULD_NOT_APPEAR');
  });
});
