import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Tier } from '../src/canonical/types.js';
import type { MiaConfig } from '../src/config/schema.js';
import {
  getProviderForModel,
  supportsReasoningKnob,
  supportsToolCalling,
} from '../src/policy/capabilities.js';
import { validatePolicyGuards } from '../src/policy/guards.js';
import {
  mapTier,
  resolve,
  translateThinking,
  type TriageScores,
} from '../src/policy/resolve.js';

function createValidConfig(overrides?: Partial<MiaConfig>): MiaConfig {
  return {
    config_version: 1,
    mode: 'shadow',
    triage: {
      providers: [{ id: 'test', model: 'llama-3.3-70b-versatile', api_key_env: 'GROQ_API_KEY' }],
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
      per_turn_usd: 0.5,
      per_session_usd: 3.0,
      per_day_usd: 15.0,
    },
    default_model: 'claude-sonnet-4-20250514',
    ...overrides,
  };
}

describe('Policy Decision Core (Invariant I7: Pure / Zero I/O)', () => {
  describe('resolve() - 20-Case Golden Table', () => {
    const cases: Array<{
      name: string;
      scores: TriageScores;
      riskFlags: string[];
      confidence: number;
      needsRepoContext: boolean;
      expected: Tier;
    }> = [
      {
        name: 'G01: zero scores -> smallest (weighted = 0.0)',
        scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
        riskFlags: [],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'smallest',
      },
      {
        name: 'G02: just below 1.0 -> smallest (weighted = 0.95)',
        scores: { scope: 1, novelty: 1, reasoning_depth: 1, risk: 1, ambiguity: 1, context_dependency: 0.5 },
        riskFlags: [],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'smallest',
      },
      {
        name: 'G03: exact lower bound 1.0 -> small (weighted = 1.0)',
        scores: { scope: 1, novelty: 1, reasoning_depth: 1, risk: 1, ambiguity: 1, context_dependency: 1 },
        riskFlags: [],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'small',
      },
      {
        name: 'G04: upper small band -> small (weighted = 1.8)',
        scores: { scope: 2, novelty: 2, reasoning_depth: 2, risk: 2, ambiguity: 1, context_dependency: 1 },
        riskFlags: [],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'small',
      },
      {
        name: 'G05: exact lower bound 2.0 -> medium (weighted = 2.0)',
        scores: { scope: 2, novelty: 2, reasoning_depth: 2, risk: 2, ambiguity: 2, context_dependency: 2 },
        riskFlags: [],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'medium',
      },
      {
        name: 'G06: upper medium band -> medium (weighted = 2.6)',
        scores: { scope: 3, novelty: 3, reasoning_depth: 3, risk: 2, ambiguity: 2, context_dependency: 2 },
        riskFlags: [],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'medium',
      },
      {
        name: 'G07: exact lower bound 3.0 -> big (weighted = 3.0)',
        scores: { scope: 3, novelty: 3, reasoning_depth: 3, risk: 3, ambiguity: 3, context_dependency: 3 },
        riskFlags: [],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'big',
      },
      {
        name: 'G08: exact lower bound 4.0 -> biggest (weighted = 4.0)',
        scores: { scope: 4, novelty: 4, reasoning_depth: 4, risk: 4, ambiguity: 4, context_dependency: 4 },
        riskFlags: [],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'biggest',
      },
      {
        name: 'G09: risk flag auth floors smallest -> big',
        scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
        riskFlags: ['auth'],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'big',
      },
      {
        name: 'G10: risk flag payments floors small -> big',
        scores: { scope: 1, novelty: 1, reasoning_depth: 1, risk: 1, ambiguity: 1, context_dependency: 1 },
        riskFlags: ['payments'],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'big',
      },
      {
        name: 'G11: risk flag migration floors medium -> big',
        scores: { scope: 2, novelty: 2, reasoning_depth: 2, risk: 2, ambiguity: 2, context_dependency: 2 },
        riskFlags: ['migration'],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'big',
      },
      {
        name: 'G12: risk flag destructive preserves biggest',
        scores: { scope: 5, novelty: 5, reasoning_depth: 5, risk: 5, ambiguity: 5, context_dependency: 5 },
        riskFlags: ['destructive'],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'biggest',
      },
      {
        name: 'G13: non-critical risk flag does not floor',
        scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
        riskFlags: ['formatting', 'docs'],
        confidence: 1.0,
        needsRepoContext: false,
        expected: 'smallest',
      },
      {
        name: 'G14: confidence < 0.65 bumps smallest -> small',
        scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
        riskFlags: [],
        confidence: 0.5,
        needsRepoContext: false,
        expected: 'small',
      },
      {
        name: 'G15: confidence < 0.65 bumps big -> biggest',
        scores: { scope: 3, novelty: 3, reasoning_depth: 3, risk: 3, ambiguity: 3, context_dependency: 3 },
        riskFlags: [],
        confidence: 0.64,
        needsRepoContext: false,
        expected: 'biggest',
      },
      {
        name: 'G16: confidence === 0.65 does NOT bump',
        scores: { scope: 1, novelty: 1, reasoning_depth: 1, risk: 1, ambiguity: 1, context_dependency: 1 },
        riskFlags: [],
        confidence: 0.65,
        needsRepoContext: false,
        expected: 'small',
      },
      {
        name: 'G17: confidence < 0.65 on biggest caps at biggest',
        scores: { scope: 5, novelty: 5, reasoning_depth: 5, risk: 5, ambiguity: 5, context_dependency: 5 },
        riskFlags: [],
        confidence: 0.2,
        needsRepoContext: false,
        expected: 'biggest',
      },
      {
        name: 'G18: needs_repo_context floors smallest -> big',
        scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
        riskFlags: [],
        confidence: 1.0,
        needsRepoContext: true,
        expected: 'big',
      },
      {
        name: 'G19: ordered overrides risk_flags -> confidence bumps big -> biggest',
        scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
        riskFlags: ['auth'],
        confidence: 0.5,
        needsRepoContext: false,
        expected: 'biggest',
      },
      {
        name: 'G20: ordered overrides confidence bump runs BEFORE needs_repo_context floor (smallest -> small -> big)',
        scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
        riskFlags: [],
        confidence: 0.4,
        needsRepoContext: true,
        expected: 'big',
      },
    ];

    for (const tc of cases) {
      it(tc.name, () => {
        const result = resolve(tc.scores, tc.riskFlags, tc.confidence, tc.needsRepoContext);
        expect(result).toBe(tc.expected);
      });
    }
  });

  describe('mapTier() and translateThinking()', () => {
    it('maps every tier to coder, thinker, thinking_budget, and context_cap', () => {
      const cfg = createValidConfig();
      expect(mapTier('smallest', cfg)).toEqual({
        coder: 'claude-3-5-haiku-latest',
        thinker: 'gemini-2.5-flash',
        thinking_budget: 0,
        context_cap: 16384,
        graphify: false,
      });
      expect(mapTier('medium', cfg)).toEqual({
        coder: 'claude-sonnet-4-20250514',
        thinker: 'claude-sonnet-4-20250514',
        thinking_budget: 4096,
        context_cap: 65536,
        graphify: true,
      });
      expect(mapTier('biggest', cfg)).toEqual({
        coder: 'claude-opus-4-20250514',
        thinker: 'claude-opus-4-20250514',
        thinking_budget: 32768,
        context_cap: 200000,
        graphify: true,
      });
    });

    it('translates thinking budgets for anthropic, openai, and gemini', () => {
      expect(translateThinking('anthropic', 4096)).toEqual({
        type: 'enabled',
        budget_tokens: 4096,
      });
      expect(translateThinking('anthropic', 0)).toEqual({
        type: 'disabled',
        budget_tokens: 0,
      });
      expect(translateThinking('openai', 1024)).toEqual({
        reasoning_effort: 'low',
      });
      expect(translateThinking('openai', 4096)).toEqual({
        reasoning_effort: 'medium',
      });
      expect(translateThinking('openai', 16384)).toEqual({
        reasoning_effort: 'high',
      });
      expect(translateThinking('gemini', 2048)).toEqual({
        thinkingConfig: {
          thinkingBudget: 2048,
        },
      });
    });
  });

  describe('capabilities & validatePolicyGuards()', () => {
    it('accurately detects provider and tool/reasoning capabilities', () => {
      expect(getProviderForModel('claude-sonnet-4-20250514')).toBe('anthropic');
      expect(getProviderForModel('o3-mini')).toBe('openai');
      expect(getProviderForModel('gemini-2.5-flash')).toBe('gemini');

      expect(supportsToolCalling('claude-3-5-haiku-latest')).toBe(true);
      expect(supportsToolCalling('o1-mini')).toBe(false);
      expect(supportsToolCalling('text-davinci-003')).toBe(false);

      expect(supportsReasoningKnob('o3-mini')).toBe(true);
      expect(supportsReasoningKnob('claude-3-7-sonnet-latest')).toBe(true);
      expect(supportsReasoningKnob('gemini-2.5-flash')).toBe(true);
      expect(supportsReasoningKnob('gpt-4o-mini')).toBe(false);
      expect(supportsReasoningKnob('claude-3-5-haiku-latest')).toBe(false);
    });

    it('passes valid config with tool-capable coders and reasoning-capable thinkers', () => {
      expect(() => validatePolicyGuards(createValidConfig())).not.toThrow();
    });

    it('refuses to start with clear message when a coder slot lacks tool calling', () => {
      const cfg = createValidConfig();
      cfg.slots.coder.small = 'o1-mini';
      expect(() => validatePolicyGuards(cfg)).toThrow(/slots\.coder\.small \("o1-mini"\).*tool calling/);
    });

    it('refuses to start with clear message when a thinker slot lacks a reasoning knob', () => {
      const cfg = createValidConfig();
      cfg.slots.thinker.trace = 'gpt-4o-mini';
      expect(() => validatePolicyGuards(cfg)).toThrow(/slots\.thinker\.trace \("gpt-4o-mini"\).*reasoning knob/);
    });
  });

  describe('I7 Purity Enforcement', () => {
    it('fails if src/policy/ imports fs, net, http, or uses Date.now()', () => {
      const policyDir = path.resolve(process.cwd(), 'src/policy');
      const files = fs.readdirSync(policyDir).filter((file) => file.endsWith('.ts'));
      expect(files.length).toBeGreaterThan(0);

      for (const file of files) {
        const content = fs.readFileSync(path.join(policyDir, file), 'utf8');
        expect(content, `${file} must not import fs`).not.toMatch(/['"](?:node:)?fs['"]/);
        expect(content, `${file} must not import net`).not.toMatch(/['"](?:node:)?net['"]/);
        expect(content, `${file} must not import http`).not.toMatch(/['"](?:node:)?https?['"]/);
        expect(content, `${file} must not import child_process`).not.toMatch(
          /['"](?:node:)?child_process['"]/,
        );
        expect(content, `${file} must not call Date.now()`).not.toMatch(/\bDate\.now\s*\(/);
        expect(content, `${file} must not instantiate Date`).not.toMatch(/\bnew\s+Date\b/);
        expect(content, `${file} must not call fetch()`).not.toMatch(/\bfetch\s*\(/);
      }
    });
  });
});
