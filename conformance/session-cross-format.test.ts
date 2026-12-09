import { describe, expect, it } from 'vitest';
import { decodeAnthropicRequest } from '../src/adapters/anthropic/decode.js';
import { decodeOpenAiRequest } from '../src/adapters/openai/decode.js';
import { deriveSessionAndTurnKeys } from '../src/session/keys.js';
import { createInitialSessionState, SessionStore } from '../src/session/store.js';

describe('P3.D Cross-Format Session Identity Consistency (Anthropic vs OpenAI)', () => {
  it('produces identical session_key and turn_key when Anthropic and OpenAI adapters decode the same conversation', () => {
    const systemPrompt = 'You are a TypeScript code reviewer.';
    const userPrompt1 = 'Explain why invariant I2 forbids JSON reserialization.';
    const assistantText = 'Reserializing can reorder keys and alter partial tool JSON.';
    const userPrompt2 = 'Show an example.';

    const anthropicTurn1Raw = new TextEncoder().encode(
      JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt1 }],
      }),
    );

    const openAiTurn1Raw = new TextEncoder().encode(
      JSON.stringify({
        model: 'gpt-4o',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt1 },
        ],
      }),
    );

    const reqAnt1 = decodeAnthropicRequest(anthropicTurn1Raw);
    const reqOai1 = decodeOpenAiRequest(openAiTurn1Raw);
    expect(reqAnt1).not.toBeNull();
    expect(reqOai1).not.toBeNull();

    const keysAnt1 = deriveSessionAndTurnKeys('shared-client', reqAnt1!);
    const keysOai1 = deriveSessionAndTurnKeys('shared-client', reqOai1!);

    expect(keysAnt1.classification).toBe('NEW_TURN');
    expect(keysOai1.classification).toBe('NEW_TURN');
    expect(keysAnt1.session_key).toBe(keysOai1.session_key);
    expect(keysAnt1.turn_key).toBe(keysOai1.turn_key);

    // Feed shared SessionStore from Anthropic turn 1, then read from OpenAI turn 2
    const store = new SessionStore();
    store.setSession(keysAnt1.session_key, createInitialSessionState('big'));

    const anthropicTurn2Raw = new TextEncoder().encode(
      JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        system: systemPrompt,
        messages: [
          { role: 'user', content: userPrompt1 },
          { role: 'assistant', content: assistantText },
          { role: 'user', content: userPrompt2 },
        ],
      }),
    );

    const openAiTurn2Raw = new TextEncoder().encode(
      JSON.stringify({
        model: 'gpt-4o',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt1 },
          { role: 'assistant', content: assistantText },
          { role: 'user', content: userPrompt2 },
        ],
      }),
    );

    const keysAnt2 = deriveSessionAndTurnKeys(
      'shared-client',
      decodeAnthropicRequest(anthropicTurn2Raw)!,
    );
    const keysOai2 = deriveSessionAndTurnKeys(
      'shared-client',
      decodeOpenAiRequest(openAiTurn2Raw)!,
    );

    expect(keysAnt2.session_key).toBe(keysAnt1.session_key);
    expect(keysOai2.session_key).toBe(keysAnt1.session_key);
    expect(keysOai2.turn_key).toBe(keysAnt2.turn_key);
    expect(store.getSession(keysOai2.session_key)?.tier).toBe('big');
  });
});
