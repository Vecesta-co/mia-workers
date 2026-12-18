import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MiaRequest } from '../src/canonical/types.js';
import { resolve } from '../src/policy/resolve.js';
import { FreeProviderKeypool } from '../src/triage/keypool.js';
import {
  assertNoSecretsOrRawCode,
  RedactionGuardError,
  redactRequestToShape,
} from '../src/triage/redact.js';
import { DEFAULT_TRIAGE_TIMEOUT_MS, scoreTriage } from '../src/triage/score.js';

function makeDirtyRequest(paidKeyA: string, paidKeyB: string): MiaRequest {
  return {
    format: 'anthropic',
    model: 'claude-sonnet-4-20250514',
    system: `System secret ${paidKeyA} and postgres://admin:pass@db.internal:5432/prod`,
    tools: [{ name: 'edit_file', description: 'Edit' }],
    stream: true,
    thinking: { budget: 1024 },
    maxTokens: 4096,
    meta: { sessionId: 's1' },
    messages: [
      {
        role: 'user',
        content: [
          'Refactor auth handler in /Users/dev/repo/src/auth/jwt.ts and C:\\repo\\secrets.env.',
          '```ts',
          'export function secretSign(payload: string) {',
          `  const token = "${paidKeyB}";`,
          '  return payload + token;',
          '}',
          '```',
          '-----BEGIN RSA PRIVATE KEY-----',
          'MIIEpAIBAAKCAQEA1234567890secretkeydata',
          '-----END RSA PRIVATE KEY-----',
          'Also connect to mongodb+srv://user:pw@cluster.example.com/db and strip `inlineSecretFn()`.',
        ].join('\n'),
      },
    ],
  };
}

describe('Stage 1 Free Triage: Keypool, Mandatory Redaction & Strict Dimension Scoring', () => {
  it('GATE: outbound triage payload contains ZERO paid keys and ZERO raw source code', async () => {
    const paidAnthropic = 'sk-ant-api03-paid-secret-never-leak-001';
    const paidOpenAi = 'sk-proj-paid-secret-never-leak-002';

    const keypool = new FreeProviderKeypool([
      {
        id: 'groq-1',
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'gsk_free_key_1',
      },
    ]);

    let capturedUrl = '';
    let capturedAuth = '';
    let capturedBody = '';

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedAuth = new Headers(init?.headers).get('authorization') ?? '';
      capturedBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  elaboration: 'Multi-file auth refactoring with security impact.',
                  scores: {
                    scope: 3,
                    novelty: 2,
                    reasoning_depth: 4,
                    risk: 4,
                    ambiguity: 1,
                    context_dependency: 3,
                  },
                  risk_flags: ['auth_change'],
                  confidence: 0.91,
                  needs_repo_context: true,
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const req = makeDirtyRequest(paidAnthropic, paidOpenAi);
    const result = await scoreTriage(req, {
      keypool,
      fallbackTier: 'medium',
      paidSecretsForGuard: [paidAnthropic, paidOpenAi],
      fetchFn: mockFetch,
    });

    expect(result.usedFallback).toBe(false);
    expect(result.provider).toBe('groq');
    expect(result.dimensions?.scores.reasoning_depth).toBe(4);
    expect(result.tier).toBeNull();
    expect(
      resolve(
        result.dimensions!.scores,
        result.dimensions!.risk_flags,
        result.dimensions!.confidence,
        result.dimensions!.needs_repo_context,
      ),
    ).toBe('big');

    expect(capturedUrl).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(capturedAuth).toBe('Bearer gsk_free_key_1');
    expect(capturedBody).not.toContain(paidAnthropic);
    expect(capturedBody).not.toContain(paidOpenAi);
    expect(capturedBody).not.toContain('secretSign');
    expect(capturedBody).not.toContain('BEGIN RSA PRIVATE KEY');
    expect(capturedBody).not.toContain('postgres://');
    expect(capturedBody).not.toContain('mongodb+srv://');
    expect(capturedBody).not.toContain('/Users/dev/repo/src/auth/jwt.ts');
    expect(capturedBody).not.toContain('inlineSecretFn');
    expect(capturedBody).toContain('<path>');

    const shape = redactRequestToShape(req);
    expect(shape.code_blocks_stripped).toBeGreaterThan(0);
    expect(shape.secrets_redacted).toBeGreaterThan(0);
    expect(shape.paths_redacted).toBeGreaterThan(0);

    expect(() =>
      assertNoSecretsOrRawCode('leak sk-ant-secret', [paidAnthropic]),
    ).toThrow(RedactionGuardError);
  });

  it('GATE: kill all keys -> returns fallback_tier immediately without throwing or calling network', async () => {
    let now = 1_700_000_000_000;
    const keypool = new FreeProviderKeypool(
      [
        {
          id: 'groq-1',
          provider: 'groq',
          model: 'llama-free',
          apiKey: 'gsk_1',
        },
        {
          id: 'or-1',
          provider: 'openrouter',
          model: 'llama-free',
          apiKey: 'sk-or-1',
        },
        {
          id: 'nim-1',
          provider: 'nvidia',
          model: 'llama-free',
          apiKey: 'nvapi-1',
        },
      ],
      { nowFn: () => now },
    );

    // Put all 3 keys into 429 cooldown / 5xx circuit break
    keypool.recordFailure('groq-1', 429);
    keypool.recordFailure('or-1', 503);
    keypool.recordFailure('or-1', 503);
    keypool.recordFailure('or-1', 503);
    keypool.recordFailure('nim-1', 429);

    let networkCalled = false;
    const result = await scoreTriage(
      {
        format: 'openai',
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'Simple question' }],
        tools: [],
        stream: false,
        thinking: { budget: 0 },
        meta: {},
      },
      {
        keypool,
        fallbackTier: 'medium',
        fetchFn: async () => {
          networkCalled = true;
          return new Response('{}', { status: 200 });
        },
      },
    );

    expect(networkCalled).toBe(false);
    expect(result.usedFallback).toBe(true);
    expect(result.tier).toBe('medium');
    expect(result.reason).toBe('all_keys_down');
    expect(result.attempts).toBe(0);
  });

  it('rotates round-robin across Groq, OpenRouter, NVIDIA NIM and enforces 60s 429 cooldown + daily budget', () => {
    let now = 1_700_000_000_000;
    const keypool = new FreeProviderKeypool(
      [
        {
          id: 'k-groq',
          provider: 'groq',
          model: 'm1',
          apiKey: 'gsk_1',
          dailyBudgetLimit: 2,
        },
        {
          id: 'k-or',
          provider: 'openrouter',
          model: 'm2',
          apiKey: 'sk-or-1',
          dailyBudgetLimit: 2,
        },
        {
          id: 'k-nim',
          provider: 'nvidia',
          model: 'm3',
          apiKey: 'nvapi-1',
          dailyBudgetLimit: 2,
        },
      ],
      { nowFn: () => now, cooldown429Ms: 60_000 },
    );

    expect(keypool.acquire()?.id).toBe('k-groq');
    expect(keypool.acquire()?.id).toBe('k-or');
    expect(keypool.acquire()?.id).toBe('k-nim');

    // Cooldown k-groq for 60s
    keypool.recordFailure('k-groq', 429);
    expect(keypool.acquire()?.id).toBe('k-or'); // skips k-groq
    expect(keypool.acquire()?.id).toBe('k-nim');

    // Advance 61s -> k-groq cooldown expires, still has 1 budget left
    now += 61_000;
    expect(keypool.acquire()?.id).toBe('k-groq');
    // Now all 3 keys hit dailyBudgetLimit=2
    expect(keypool.acquire()).toBeNull();

    // Next UTC day -> daily budget resets and round-robin continues cleanly from cursor
    now += 24 * 60 * 60 * 1000;
    expect(keypool.acquire()?.id).toBe('k-or');
    expect(keypool.acquire()?.id).toBe('k-nim');
    expect(keypool.acquire()?.id).toBe('k-groq');
  });

  it('circuit-breaks a key after 3 consecutive 5xx failures and resets on success', () => {
    let now = 1_700_000_000_000;
    const keypool = new FreeProviderKeypool(
      [
        { id: 'k1', provider: 'groq', model: 'm1', apiKey: 'gsk_1' },
        { id: 'k2', provider: 'openrouter', model: 'm2', apiKey: 'sk-or-2' },
      ],
      { nowFn: () => now, circuitBreakThreshold5xx: 3, circuitBreakDurationMs: 120_000 },
    );

    keypool.recordFailure('k1', 500);
    keypool.recordFailure('k1', 502);
    expect(keypool.getStats()[0].circuitOpen).toBe(false);

    // 3rd consecutive 5xx trips circuit breaker
    keypool.recordFailure('k1', 503);
    expect(keypool.getStats()[0].circuitOpen).toBe(true);
    expect(keypool.acquire()?.id).toBe('k2');
    expect(keypool.acquire()?.id).toBe('k2');

    // After circuit break duration elapses, k1 recovers and success resets counter
    now += 120_001;
    expect(keypool.acquire()?.id).toBe('k1');
    keypool.recordSuccess('k1');
    expect(keypool.getStats()[0].consecutive5xx).toBe(0);
  });

  it('retries once on malformed JSON and falls back to fallback_tier if retry also fails', async () => {
    const keypool = new FreeProviderKeypool([
      { id: 'k1', provider: 'groq', model: 'm1', apiKey: 'gsk_1' },
      { id: 'k2', provider: 'openrouter', model: 'm2', apiKey: 'sk-or-2' },
    ]);

    let calls = 0;
    const recovered = await scoreTriage(
      {
        format: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        messages: [{ role: 'user', content: 'Fix typo' }],
        tools: [],
        stream: false,
        thinking: { budget: 0 },
        meta: {},
      },
      {
        keypool,
        fallbackTier: 'medium',
        fetchFn: async () => {
          calls += 1;
          if (calls === 1) {
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: '{not-valid-json' } }],
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      elaboration: 'Trivial typo fix',
                      scores: {
                        scope: 0,
                        novelty: 0,
                        reasoning_depth: 1,
                        risk: 0,
                        ambiguity: 0,
                        context_dependency: 0,
                      },
                      risk_flags: [],
                      confidence: 0.98,
                      needs_repo_context: false,
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          );
        },
      },
    );

    expect(calls).toBe(2);
    expect(recovered.usedFallback).toBe(false);
    expect(recovered.tier).toBeNull();
    expect(recovered.dimensions).not.toBeNull();
    expect(recovered.attempts).toBe(2);

    // Two consecutive invalid responses (e.g. model outputs forbidden "tier" field) -> fallback_tier
    const fallbackResult = await scoreTriage(
      {
        format: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        messages: [{ role: 'user', content: 'Another task' }],
        tools: [],
        stream: false,
        thinking: { budget: 0 },
        meta: {},
      },
      {
        keypool,
        fallbackTier: 'medium',
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: '{"tier":"biggest"}' } }],
            }),
            { status: 200 },
          ),
      },
    );

    expect(fallbackResult.usedFallback).toBe(true);
    expect(fallbackResult.tier).toBe('medium');
    expect(fallbackResult.reason).toBe('malformed_json_fallback');
    expect(fallbackResult.attempts).toBe(2);
  });

  it('enforces 1500ms hard timeout and fails open to fallback_tier', async () => {
    expect(DEFAULT_TRIAGE_TIMEOUT_MS).toBe(1500);
    const keypool = new FreeProviderKeypool([
      { id: 'k1', provider: 'nvidia', model: 'm1', apiKey: 'nvapi-1' },
    ]);

    const result = await scoreTriage(
      {
        format: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        messages: [{ role: 'user', content: 'Slow endpoint test' }],
        tools: [],
        stream: false,
        thinking: { budget: 0 },
        meta: {},
      },
      {
        keypool,
        fallbackTier: 'medium',
        timeoutMs: 30,
        fetchFn: async (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('The operation timed out.');
              err.name = 'TimeoutError';
              reject(err);
            });
          }),
      },
    );

    expect(result.usedFallback).toBe(true);
    expect(result.tier).toBe('medium');
    expect(result.reason).toBe('triage_timeout');
  });

  it('P4.B (I5 Fail-Safe): planted paid key in outbound payload throws RedactionGuardError and falls back to fallback_tier with zero network call', async () => {
    const plantedKey = 'sk-ant-PLANTED_LEAK_GUARD_TEST';
    const keypool = new FreeProviderKeypool([
      { id: 'k1', provider: 'openrouter', model: 'm1', apiKey: 'sk-or-1' },
    ]);

    let fetchCalled = false;
    const result = await scoreTriage(
      {
        format: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        messages: [{ role: 'user', content: 'Simple harmless task description' }],
        tools: [],
        stream: false,
        thinking: { budget: 0 },
        meta: {},
      },
      {
        keypool,
        fallbackTier: 'medium',
        // Simulate a key whose value equals a substring present in the serialized payload ("Simple")
        paidSecretsForGuard: ['Simple', plantedKey],
        fetchFn: async () => {
          fetchCalled = true;
          return new Response('{}', { status: 200 });
        },
      },
    );

    expect(fetchCalled).toBe(false);
    expect(result.usedFallback).toBe(true);
    expect(result.tier).toBe('medium');
    expect(result.reason).toBe('redaction_guard_blocked');
  });

  it('P4.D: rejects missing score dimension and out-of-range scores (0-5) and falls back to fallback_tier', async () => {
    const keypool = new FreeProviderKeypool([
      { id: 'k1', provider: 'groq', model: 'm1', apiKey: 'gsk_1' },
      { id: 'k2', provider: 'openrouter', model: 'm2', apiKey: 'sk-or-2' },
    ]);

    // Attempt 1: missing context_dependency; Attempt 2: score out of 0-5 range (6)
    let callIdx = 0;
    const res = await scoreTriage(
      {
        format: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        messages: [{ role: 'user', content: 'Validate schema' }],
        tools: [],
        stream: false,
        thinking: { budget: 0 },
        meta: {},
      },
      {
        keypool,
        fallbackTier: 'medium',
        fetchFn: async () => {
          callIdx += 1;
          const body =
            callIdx === 1
              ? {
                  elaboration: 'Missing one dimension',
                  scores: { scope: 1, novelty: 1, reasoning_depth: 1, risk: 1, ambiguity: 1 },
                  risk_flags: [],
                  confidence: 0.9,
                  needs_repo_context: false,
                }
              : {
                  elaboration: 'Out of range score',
                  scores: { scope: 6, novelty: 1, reasoning_depth: 1, risk: 1, ambiguity: 1, context_dependency: 1 },
                  risk_flags: [],
                  confidence: 0.9,
                  needs_repo_context: false,
                };
          return new Response(
            JSON.stringify({ choices: [{ message: { content: JSON.stringify(body) } }] }),
            { status: 200 },
          );
        },
      },
    );

    expect(callIdx).toBe(2);
    expect(res.usedFallback).toBe(true);
    expect(res.tier).toBe('medium');
    expect(res.reason).toBe('malformed_json_fallback');
  });

  const liveFreeProviders = [
    process.env.GROQ_API_KEY?.trim()
      ? {
          id: 'live-groq',
          provider: 'groq' as const,
          model: 'openai/gpt-oss-20b',
          apiKey: process.env.GROQ_API_KEY.trim(),
        }
      : null,
    process.env.OPENROUTER_API_KEY?.trim()
      ? {
          id: 'live-or',
          provider: 'openrouter' as const,
          model: 'meta-llama/llama-3.3-70b-instruct:free',
          apiKey: process.env.OPENROUTER_API_KEY.trim(),
        }
      : null,
    process.env.NVIDIA_API_KEY?.trim()
      ? {
          id: 'live-nim',
          provider: 'nvidia' as const,
          model: 'meta/llama-3.1-70b-instruct',
          apiKey: process.env.NVIDIA_API_KEY.trim(),
        }
      : null,
  ].filter((p): p is NonNullable<typeof p> => p !== null);

  it.skipIf(process.env.MIA_LIVE_TRIAGE !== '1' || liveFreeProviders.length === 0)(
    'P4.E / L1.E: live free-triage round-trip (provider-agnostic) returns 6 numeric scores, no tier, <1500ms, and zero leaked secrets/code',
    async () => {
      const active = liveFreeProviders[0];
      const keypool = new FreeProviderKeypool([active]);
      const fakePaidAnthropic = 'sk-ant-api03-live-i5-canary-never-leak-999';
      const fakePaidOpenAi = 'sk-proj-live-i5-canary-never-leak-888';

      let capturedOutboundUrl = '';
      let capturedOutboundBody = '';
      let capturedStatus = 0;
      let capturedResponseText = '';
      const capturingFetch: typeof fetch = async (input, init) => {
        capturedOutboundUrl = String(input);
        capturedOutboundBody = String(init?.body ?? '');
        const r = await globalThis.fetch(input, init);
        capturedStatus = r.status;
        const cloned = r.clone();
        capturedResponseText = await cloned.text();
        return r;
      };

      const dirtyReq = makeDirtyRequest(fakePaidAnthropic, fakePaidOpenAi);
      const t0 = performance.now();
      const res = await scoreTriage(dirtyReq, {
        keypool,
        fallbackTier: 'medium',
        timeoutMs: 1500,
        paidSecretsForGuard: [fakePaidAnthropic, fakePaidOpenAi],
        fetchFn: capturingFetch,
      });
      const elapsedMs = performance.now() - t0;

      console.info(
        `[L1 Live Triage] provider=${res.provider} model=${active.model} status=${capturedStatus} reason=${res.reason} latency=${elapsedMs.toFixed(1)}ms url=${capturedOutboundUrl}`,
      );
      if (res.usedFallback) {
        console.info(`[L1 Live Triage Debug] response=${capturedResponseText.slice(0, 400)}`);
      }

      // L1.D assertions
      expect(res.usedFallback).toBe(false);
      expect(res.provider).toBe(active.provider);
      expect(res.tier).toBeNull();
      expect(res.dimensions).not.toBeNull();
      const s = res.dimensions!.scores;
      for (const dim of [s.scope, s.novelty, s.reasoning_depth, s.risk, s.ambiguity, s.context_dependency]) {
        expect(typeof dim).toBe('number');
        expect(dim).toBeGreaterThanOrEqual(0);
        expect(dim).toBeLessThanOrEqual(5);
      }
      expect(res.dimensions!.elaboration.trim().length).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(1500);

      // L1.E I5 live outbound payload assertions
      expect(capturedOutboundBody.length).toBeGreaterThan(0);
      expect(capturedOutboundBody).not.toContain(fakePaidAnthropic);
      expect(capturedOutboundBody).not.toContain(fakePaidOpenAi);
      expect(capturedOutboundBody).not.toContain('secretSign');
      expect(capturedOutboundBody).not.toContain('BEGIN RSA PRIVATE KEY');
      expect(capturedOutboundBody).not.toContain('postgres://');
      expect(capturedOutboundBody).not.toContain('mongodb+srv://');
      expect(capturedOutboundBody).not.toContain('/Users/dev/repo/src/auth/jwt.ts');
      expect(() =>
        assertNoSecretsOrRawCode(capturedOutboundBody, [fakePaidAnthropic, fakePaidOpenAi]),
      ).not.toThrow();
    },
  );

  it('GATE (Single Source of Truth): src/triage/ contains zero tier-band constants or mapScoresToTier', () => {
    const triageDir = path.resolve(process.cwd(), 'src/triage');
    const files = fs.readdirSync(triageDir).filter((f) => f.endsWith('.ts'));
    for (const file of files) {
      const content = fs.readFileSync(path.join(triageDir, file), 'utf8');
      expect(content).not.toMatch(/mapScoresToTier/);
      expect(content).not.toMatch(/weighted\s*<\s*[0-9.]+/);
      expect(content).not.toMatch(/'smallest'|'biggest'/);
    }
  });
});
