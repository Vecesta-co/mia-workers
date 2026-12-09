import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Tier } from '../src/canonical/types.js';
import { loadConfig } from '../src/config/load.js';
import { validatePolicyGuards } from '../src/policy/guards.js';
import {
  mapTier,
  resolve,
  translateThinking,
  type TriageScores,
} from '../src/policy/resolve.js';

interface GoldenCase {
  id: string;
  scores: TriageScores;
  riskFlags: string[];
  confidence: number;
  needsRepoContext: boolean;
  expected: Tier;
}

/**
 * Hand-computed golden table from Section 5 spec:
 *   weighted = 0.20*scope + 0.15*novelty + 0.25*reasoning_depth
 *            + 0.20*risk + 0.10*ambiguity + 0.10*context_dependency
 *   bands: <1.0 smallest | <2.0 small | <3.0 medium | <4.0 big | >=4.0 biggest
 *   overrides IN ORDER:
 *     1) risk_flags ∩ {auth,payments,migration,destructive} -> floor 'big'
 *     2) confidence < 0.65 -> bump +1 tier
 *     3) needs_repo_context && tier < big -> floor 'big'
 */
const GOLDEN_TABLE: GoldenCase[] = [
  // 1-2: Extremes
  {
    id: 'G01_all_zero',
    scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
    riskFlags: [],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'smallest',
  },
  {
    id: 'G02_all_five',
    scores: { scope: 5, novelty: 5, reasoning_depth: 5, risk: 5, ambiguity: 5, context_dependency: 5 },
    riskFlags: [],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'biggest',
  },
  // 3-6: Exact band boundaries (1.0, 2.0, 3.0, 4.0) pin `<` vs `>=`
  {
    id: 'G03_boundary_exact_1_0',
    scores: { scope: 1, novelty: 1, reasoning_depth: 1, risk: 1, ambiguity: 1, context_dependency: 1 }, // weighted = 1.0
    riskFlags: [],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'small',
  },
  {
    id: 'G04_boundary_just_below_1_0',
    scores: { scope: 0, novelty: 1, reasoning_depth: 1, risk: 1, ambiguity: 1, context_dependency: 2 }, // 0.15+0.25+0.20+0.10+0.20 = 0.90
    riskFlags: [],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'smallest',
  },
  {
    id: 'G05_boundary_exact_2_0',
    scores: { scope: 2, novelty: 2, reasoning_depth: 2, risk: 2, ambiguity: 2, context_dependency: 2 }, // weighted = 2.0
    riskFlags: [],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'medium',
  },
  {
    id: 'G06_boundary_exact_3_0',
    scores: { scope: 3, novelty: 3, reasoning_depth: 3, risk: 3, ambiguity: 3, context_dependency: 3 }, // weighted = 3.0
    riskFlags: [],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'big',
  },
  {
    id: 'G07_boundary_exact_4_0',
    scores: { scope: 4, novelty: 4, reasoning_depth: 4, risk: 4, ambiguity: 4, context_dependency: 4 }, // weighted = 4.0
    riskFlags: [],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'biggest',
  },
  // 8-11: All 5 tiers reachable by weighted score alone
  {
    id: 'G08_weighted_small',
    scores: { scope: 2, novelty: 1, reasoning_depth: 2, risk: 1, ambiguity: 1, context_dependency: 1 }, // 0.4+0.15+0.5+0.2+0.1+0.1 = 1.45
    riskFlags: [],
    confidence: 0.9,
    needsRepoContext: false,
    expected: 'small',
  },
  {
    id: 'G09_weighted_medium',
    scores: { scope: 3, novelty: 2, reasoning_depth: 3, risk: 2, ambiguity: 2, context_dependency: 2 }, // 0.6+0.3+0.75+0.4+0.2+0.2 = 2.45
    riskFlags: [],
    confidence: 0.9,
    needsRepoContext: false,
    expected: 'medium',
  },
  {
    id: 'G10_weighted_big',
    scores: { scope: 4, novelty: 3, reasoning_depth: 4, risk: 3, ambiguity: 3, context_dependency: 3 }, // 0.8+0.45+1.0+0.6+0.3+0.3 = 3.45
    riskFlags: [],
    confidence: 0.9,
    needsRepoContext: false,
    expected: 'big',
  },
  // 11-14: Risk floors (each critical flag floors tiny weighted score -> 'big')
  {
    id: 'G11_risk_auth_floor',
    scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
    riskFlags: ['auth'],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'big',
  },
  {
    id: 'G12_risk_payments_floor',
    scores: { scope: 1, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
    riskFlags: ['payments'],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'big',
  },
  {
    id: 'G13_risk_migration_floor',
    scores: { scope: 2, novelty: 2, reasoning_depth: 2, risk: 2, ambiguity: 2, context_dependency: 2 },
    riskFlags: ['migration'],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'big',
  },
  {
    id: 'G14_risk_destructive_multiple_flags',
    scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
    riskFlags: ['auth', 'payments', 'destructive'],
    confidence: 1.0,
    needsRepoContext: false,
    expected: 'big',
  },
  // 15-17: Confidence bump & exact 0.65 boundary
  {
    id: 'G15_confidence_low_bumps_smallest_to_small',
    scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
    riskFlags: [],
    confidence: 0.64,
    needsRepoContext: false,
    expected: 'small',
  },
  {
    id: 'G16_confidence_exact_0_65_no_bump',
    scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
    riskFlags: [],
    confidence: 0.65,
    needsRepoContext: false,
    expected: 'smallest',
  },
  {
    id: 'G17_confidence_low_caps_at_biggest',
    scores: { scope: 5, novelty: 5, reasoning_depth: 5, risk: 5, ambiguity: 5, context_dependency: 5 },
    riskFlags: [],
    confidence: 0.2,
    needsRepoContext: false,
    expected: 'biggest',
  },
  // 18-19: needs_repo_context floor
  {
    id: 'G18_repo_context_floors_smallest_to_big',
    scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
    riskFlags: [],
    confidence: 1.0,
    needsRepoContext: true,
    expected: 'big',
  },
  {
    id: 'G19_repo_context_preserves_biggest',
    scores: { scope: 4, novelty: 4, reasoning_depth: 4, risk: 4, ambiguity: 4, context_dependency: 4 },
    riskFlags: [],
    confidence: 1.0,
    needsRepoContext: true,
    expected: 'biggest',
  },
  // 20-21: Override interaction (risk floor runs BEFORE confidence bump: floored 'big' + low confidence -> 'biggest')
  {
    id: 'G20_override_interaction_risk_floor_then_confidence_bump',
    scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
    riskFlags: ['auth'],
    confidence: 0.5,
    needsRepoContext: false,
    expected: 'biggest', // step 1 floors smallest -> big; step 2 bumps big -> biggest
  },
  {
    id: 'G21_override_interaction_confidence_then_repo_context',
    scores: { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
    riskFlags: [],
    confidence: 0.5,
    needsRepoContext: true,
    expected: 'big', // step 2 bumps smallest -> small; step 3 floors small -> big
  },
  // 22: Non-critical risk flag does not trigger floor
  {
    id: 'G22_non_critical_risk_flag_no_floor',
    scores: { scope: 1, novelty: 1, reasoning_depth: 1, risk: 1, ambiguity: 1, context_dependency: 1 },
    riskFlags: ['formatting', 'style'],
    confidence: 0.9,
    needsRepoContext: false,
    expected: 'small',
  },
];

describe('P5 Pure Policy Engine: Golden Table, Determinism, mapTier, translateThinking & Guards', () => {
  it.each(GOLDEN_TABLE)('A: Golden $id -> $expected', (tc) => {
    expect(resolve(tc.scores, tc.riskFlags, tc.confidence, tc.needsRepoContext)).toBe(tc.expected);
  });

  it('C: resolve() is 100% deterministic across 1,000 identical calls', () => {
    const scores: TriageScores = {
      scope: 2,
      novelty: 3,
      reasoning_depth: 2,
      risk: 1,
      ambiguity: 2,
      context_dependency: 1,
    };
    const baseline = resolve(scores, ['migration'], 0.64, true);
    for (let i = 0; i < 1000; i += 1) {
      expect(resolve(scores, ['migration'], 0.64, true)).toBe(baseline);
    }
  });

  it('D: mapTier() matches shipped monotonic ladder in mia.config.example.yaml for all 5 tiers', () => {
    // DR-2: Shipped default uses the monotonic ladder (smallest -> biggest), not profile:literal_v1.
    const loaded = loadConfig(path.resolve(process.cwd(), 'mia.config.example.yaml'));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const cfg = loaded.config;
    expect(mapTier('smallest', cfg)).toEqual({
      coder: 'claude-3-5-haiku-latest',
      thinker: 'gemini-2.5-flash',
      thinking_budget: 0,
      context_cap: 16384,
      graphify: false,
    });
    expect(mapTier('small', cfg)).toEqual({
      coder: 'claude-3-5-haiku-latest',
      thinker: 'claude-3-7-sonnet-latest',
      thinking_budget: 1024,
      context_cap: 32768,
      graphify: false,
    });
    expect(mapTier('medium', cfg)).toEqual({
      coder: 'claude-sonnet-4-20250514',
      thinker: 'claude-sonnet-4-20250514',
      thinking_budget: 4096,
      context_cap: 65536,
      graphify: true,
    });
    expect(mapTier('big', cfg)).toEqual({
      coder: 'claude-opus-4-20250514',
      thinker: 'o3-mini',
      thinking_budget: 16384,
      context_cap: 131072,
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

  it('E: translateThinking() maps min (0) and max (32768) budgets for anthropic, openai, and gemini', () => {
    expect(translateThinking('anthropic', 0)).toEqual({ type: 'disabled', budget_tokens: 0 });
    expect(translateThinking('anthropic', 32768)).toEqual({ type: 'enabled', budget_tokens: 32768 });

    expect(translateThinking('openai', 0)).toEqual({ reasoning_effort: 'low' });
    expect(translateThinking('openai', 32768)).toEqual({ reasoning_effort: 'high' });

    expect(translateThinking('gemini', 0)).toEqual({ thinkingConfig: { thinkingBudget: 0 } });
    expect(translateThinking('gemini', 32768)).toEqual({ thinkingConfig: { thinkingBudget: 32768 } });
  });

  it('F: validatePolicyGuards() accepts valid config and rejects non-tool coder or non-reasoning thinker with actionable errors', () => {
    const loaded = loadConfig(path.resolve(process.cwd(), 'mia.config.example.yaml'));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    expect(() => validatePolicyGuards(loaded.config)).not.toThrow();

    const badCoder = structuredClone(loaded.config);
    badCoder.slots.coder.avg = 'o1-mini';
    expect(() => validatePolicyGuards(badCoder)).toThrow(/slots\.coder\.avg.*tool calling/);

    const badThinker = structuredClone(loaded.config);
    badThinker.slots.thinker.light = 'gpt-4o-mini';
    expect(() => validatePolicyGuards(badThinker)).toThrow(/slots\.thinker\.light.*reasoning knob/);
  });
});
