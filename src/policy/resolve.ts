import { TIERS, type Tier } from '../canonical/types.js';
import type { MiaConfig } from '../config/schema.js';
import type { ProviderName } from './capabilities.js';

export interface TriageScores {
  scope: number;
  novelty: number;
  reasoning_depth: number;
  risk: number;
  ambiguity: number;
  context_dependency: number;
}

const BIG_INDEX = TIERS.indexOf('big');
const MAX_INDEX = TIERS.length - 1;

const CRITICAL_RISK_FLAGS = new Set([
  'auth',
  'payments',
  'migration',
  'destructive',
]);

export function resolve(
  scores: TriageScores,
  riskFlags: string[] = [],
  confidence: number = 1.0,
  needsRepoContext: boolean = false,
): Tier {
  const weighted =
    0.20 * scores.scope +
    0.15 * scores.novelty +
    0.25 * scores.reasoning_depth +
    0.20 * scores.risk +
    0.10 * scores.ambiguity +
    0.10 * scores.context_dependency;

  let tierIdx = 0;
  if (weighted >= 4.0) {
    tierIdx = 4; // biggest
  } else if (weighted >= 3.0) {
    tierIdx = 3; // big
  } else if (weighted >= 2.0) {
    tierIdx = 2; // medium
  } else if (weighted >= 1.0) {
    tierIdx = 1; // small
  } else {
    tierIdx = 0; // smallest
  }

  // Overrides IN ORDER:
  // 1. risk_flags ∩ {auth, payments, migration, destructive} -> floor 'big'
  const hasCriticalRisk = riskFlags.some((flag) =>
    CRITICAL_RISK_FLAGS.has(flag.trim().toLowerCase()),
  );
  if (hasCriticalRisk && tierIdx < BIG_INDEX) {
    tierIdx = BIG_INDEX;
  }

  // 2. confidence < 0.65 -> bump +1 tier
  if (confidence < 0.65 && tierIdx < MAX_INDEX) {
    tierIdx += 1;
  }

  // 3. needs_repo_context && tier < big -> floor 'big'
  if (needsRepoContext && tierIdx < BIG_INDEX) {
    tierIdx = BIG_INDEX;
  }

  return TIERS[tierIdx];
}

export interface MappedTierInfo {
  coder: string;
  thinker: string;
  thinking_budget: number;
  context_cap: number;
  graphify: boolean;
}

const DEFAULT_THINKING_BUDGETS: Record<string, number> = {
  trace: 0,
  light: 1024,
  standard: 4096,
  deep: 16384,
  max: 32768,
};

export function mapTier(tier: Tier, config: MiaConfig): MappedTierInfo {
  const entry = config.tiers[tier];
  if (!entry) {
    throw new Error(`Tier "${tier}" not found in configuration.`);
  }

  const coder = config.slots.coder[entry.coder];
  const thinker = config.slots.thinker[entry.thinker];
  const thinking_budget = DEFAULT_THINKING_BUDGETS[entry.thinker] ?? 4096;
  const context_cap = entry.context_cap;

  return {
    coder,
    thinker,
    thinking_budget,
    context_cap,
    graphify: entry.graphify,
  };
}

export type ThinkingPayload =
  | { type: 'enabled' | 'disabled'; budget_tokens: number }
  | { reasoning_effort: 'low' | 'medium' | 'high' }
  | { thinkingConfig: { thinkingBudget: number } }
  | { budget_tokens: number };

export function translateThinking(
  provider: ProviderName | 'anthropic' | 'openai' | 'gemini',
  budget: number,
): ThinkingPayload {
  const normalizedBudget = Math.max(0, Math.trunc(budget));
  switch (provider) {
    case 'anthropic':
      return {
        type: normalizedBudget > 0 ? 'enabled' : 'disabled',
        budget_tokens: normalizedBudget,
      };
    case 'openai': {
      let effort: 'low' | 'medium' | 'high' = 'low';
      if (normalizedBudget > 8192) {
        effort = 'high';
      } else if (normalizedBudget > 2048) {
        effort = 'medium';
      }
      return {
        reasoning_effort: effort,
      };
    }
    case 'gemini':
      return {
        thinkingConfig: {
          thinkingBudget: normalizedBudget,
        },
      };
    default:
      return {
        budget_tokens: normalizedBudget,
      };
  }
}
