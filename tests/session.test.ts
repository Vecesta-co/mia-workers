import { describe, expect, it } from 'vitest';
import type { MiaMessage } from '../src/canonical/types.js';
import {
  classifyTurn,
  computeSessionKey,
  computeTurnKey,
  deriveSessionAndTurnKeys,
} from '../src/session/keys.js';
import {
  createInitialSessionState,
  DEFAULT_SESSION_TTL_MS,
  LruTtlStore,
  SessionStore,
} from '../src/session/store.js';

describe('Stateless HTTP Session Stickiness & Turn Classification', () => {
  it('produces identical session_key across a growing conversation and changes when client/system/first message differs', () => {
    const baseSystem = 'You are a coding assistant.';
    const turn1Messages: MiaMessage[] = [
      { role: 'user', content: 'Refactor auth module' },
    ];
    const turn2Messages: MiaMessage[] = [
      ...turn1Messages,
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 't1', name: 'read_file', input: {} }],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: 'code' }],
      },
      { role: 'assistant', content: 'Done refactoring.' },
      { role: 'user', content: 'Now write tests for auth' },
    ];

    const sk1 = computeSessionKey({
      clientId: 'claude-code',
      system: baseSystem,
      messages: turn1Messages,
    });
    const sk2 = computeSessionKey({
      clientId: 'claude-code',
      system: baseSystem,
      messages: turn2Messages,
    });

    expect(sk1).toMatch(/^[0-9a-f]{64}$/);
    expect(sk2).toBe(sk1);

    const diffClient = computeSessionKey({
      clientId: 'opencode',
      system: baseSystem,
      messages: turn1Messages,
    });
    const diffSystem = computeSessionKey({
      clientId: 'claude-code',
      system: 'Different system prompt',
      messages: turn1Messages,
    });
    const diffFirstMsg = computeSessionKey({
      clientId: 'claude-code',
      system: baseSystem,
      messages: [{ role: 'user', content: 'Different initial prompt' }],
    });

    expect(diffClient).not.toBe(sk1);
    expect(diffSystem).not.toBe(sk1);
    expect(diffFirstMsg).not.toBe(sk1);
  });

  it('classifies tool_result and assistant continuations as CONTINUATION with identical turn_key', () => {
    const system = 'System';
    const initial: MiaMessage[] = [{ role: 'user', content: 'Fix bug in server.ts' }];
    const start = deriveSessionAndTurnKeys('claude-code', {
      system,
      messages: initial,
    });
    expect(start.classification).toBe('NEW_TURN');

    // Anthropic tool_result continuation
    const anthropicContinuation: MiaMessage[] = [
      ...initial,
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'tu_1', name: 'read_file', input: {} }],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'ok' }],
      },
    ];
    const cont1 = deriveSessionAndTurnKeys('claude-code', {
      system,
      messages: anthropicContinuation,
    });
    expect(cont1.classification).toBe('CONTINUATION');
    expect(cont1.session_key).toBe(start.session_key);
    expect(cont1.turn_key).toBe(start.turn_key);

    // OpenAI tool-role continuation
    const openaiContinuation: MiaMessage[] = [
      ...initial,
      { role: 'assistant', content: null },
      { role: 'tool', toolCallId: 'call_1', content: '{"ok":true}' },
    ];
    expect(classifyTurn(openaiContinuation)).toBe('CONTINUATION');
    expect(computeTurnKey(start.session_key, openaiContinuation)).toBe(
      start.turn_key,
    );

    // Assistant tail continuation
    const assistantTail: MiaMessage[] = [
      ...initial,
      { role: 'assistant', content: 'Working on it...' },
    ];
    expect(classifyTurn(assistantTail)).toBe('CONTINUATION');
    expect(computeTurnKey(start.session_key, assistantTail)).toBe(start.turn_key);
  });

  it('classifies a genuinely new user message as NEW_TURN with a new turn_key and same session_key', () => {
    const system = 'System';
    const turn1: MiaMessage[] = [{ role: 'user', content: 'Step 1: build parser' }];
    const k1 = deriveSessionAndTurnKeys('claude-code', { system, messages: turn1 });

    const turn2: MiaMessage[] = [
      ...turn1,
      { role: 'assistant', content: 'Parser built.' },
      { role: 'user', content: 'Step 2: add CLI flags' },
    ];
    const k2 = deriveSessionAndTurnKeys('claude-code', { system, messages: turn2 });

    expect(k2.classification).toBe('NEW_TURN');
    expect(k2.session_key).toBe(k1.session_key);
    expect(k2.turn_key).not.toBe(k1.turn_key);
  });

  it('stores session state and separates triage cache keyed by turn_key', () => {
    let now = 1_700_000_000_000;
    const store = new SessionStore({ nowFn: () => now });

    const sk = 'session-abc';
    const tk1 = 'turn-1';
    const tk2 = 'turn-2';

    const state = createInitialSessionState('small');
    state.escalation_count = 1;
    state.plan_complete = true;
    state.token_burn = 4200;
    state.file_edit_counts['src/app.ts'] = 2;
    state.tool_errors = 1;

    store.setSession(sk, state);
    store.setTriage(tk1, {
      tier: 'small',
      confidence: 0.92,
      reason: 'simple_edit',
      cachedAt: now,
    });
    store.setTriage(tk2, {
      tier: 'big',
      confidence: 0.87,
      reason: 'multi_file_arch',
      cachedAt: now,
    });

    expect(store.getSession(sk)).toEqual({
      tier: 'small',
      escalation_count: 1,
      plan_complete: true,
      token_burn: 4200,
      file_edit_counts: { 'src/app.ts': 2 },
      tool_errors: 1,
    });
    expect(store.getTriage(tk1)?.tier).toBe('small');
    expect(store.getTriage(tk2)?.tier).toBe('big');
  });

  it('enforces 30-minute TTL expiry on both session store and triage cache', () => {
    let now = 1_700_000_000_000;
    const store = new SessionStore({
      ttlMs: DEFAULT_SESSION_TTL_MS,
      nowFn: () => now,
    });

    store.setSession('sk-ttl', createInitialSessionState('medium'));
    store.setTriage('tk-ttl', {
      tier: 'medium',
      confidence: 0.85,
      cachedAt: now,
    });

    // At 29m59s: still alive
    now += DEFAULT_SESSION_TTL_MS - 1000;
    expect(store.getSession('sk-ttl')?.tier).toBe('medium');
    expect(store.getTriage('tk-ttl')?.tier).toBe('medium');

    // At 30m00s+: expired and tracked
    now += 1000;
    expect(store.getSession('sk-ttl')).toBeUndefined();
    expect(store.getTriage('tk-ttl')).toBeUndefined();
    expect(store.sessions.getEvictionStats().ttl).toBe(1);
    expect(store.triageCache.getEvictionStats().ttl).toBe(1);
  });

  it('evicts least-recently-used entries on capacity overflow and tracks manual deletions', () => {
    let now = 1_700_000_000_000;
    const lru = new LruTtlStore<string>({ maxEntries: 2, nowFn: () => now });

    lru.set('k1', 'v1');
    lru.set('k2', 'v2');
    // Touch k1 so k2 becomes least-recently-used
    expect(lru.get('k1')).toBe('v1');

    // Insert k3 -> evicts k2
    lru.set('k3', 'v3');
    expect(lru.get('k2')).toBeUndefined();
    expect(lru.get('k1')).toBe('v1');
    expect(lru.get('k3')).toBe('v3');
    expect(lru.getEvictionStats().lru).toBe(1);

    // Manual delete tracked
    expect(lru.delete('k1')).toBe(true);
    expect(lru.delete('missing')).toBe(false);
    expect(lru.getEvictionStats().manual).toBe(1);
  });
});
