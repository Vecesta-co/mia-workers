import { TIERS, type Tier } from '../canonical/types.js';

export interface BudgetLimits {
  per_turn_usd: number;
  per_session_usd: number;
  per_day_usd: number;
}

export interface SpendTracking {
  turn: number;
  session: number;
  day: number;
}

export interface BudgetCheckResult {
  allowed: boolean;
  action: 'allow' | 'downgrade' | 'reject';
  targetTier?: Tier;
  breachedScope?: 'per_turn' | 'per_session' | 'per_day';
  error?: string;
}

const EPSILON = 1e-9;

function wouldExceed(current: number, limit: number, estimatedNext: number): boolean {
  if (current >= limit - EPSILON) {
    return true;
  }
  if (estimatedNext > 0 && current + estimatedNext > limit + EPSILON) {
    return true;
  }
  return false;
}

export function checkBudgets(
  spend: SpendTracking,
  limits: BudgetLimits,
  currentTier: Tier,
  estimatedNextCostUsd = 0,
): BudgetCheckResult {
  const est = Math.max(0, estimatedNextCostUsd);

  // Invariant I6: Budgets are hard ceilings, never soft warnings.
  if (wouldExceed(spend.day, limits.per_day_usd, est)) {
    return {
      allowed: false,
      action: 'reject',
      breachedScope: 'per_day',
      error: `Budget ceiling reached (per_day): $${spend.day.toFixed(4)} against limit $${limits.per_day_usd.toFixed(2)}.`,
    };
  }

  if (wouldExceed(spend.session, limits.per_session_usd, est)) {
    return {
      allowed: false,
      action: 'reject',
      breachedScope: 'per_session',
      error: `Budget ceiling reached (per_session): $${spend.session.toFixed(4)} against limit $${limits.per_session_usd.toFixed(2)}.`,
    };
  }

  if (wouldExceed(spend.turn, limits.per_turn_usd, est)) {
    const idx = TIERS.indexOf(currentTier);
    if (idx > 0) {
      return {
        allowed: true,
        action: 'downgrade',
        targetTier: 'smallest',
        breachedScope: 'per_turn',
        error: `Turn budget reached ($${spend.turn.toFixed(4)} vs $${limits.per_turn_usd.toFixed(2)}); downgrading tier "${currentTier}" -> "smallest" (I6).`,
      };
    }
    return {
      allowed: false,
      action: 'reject',
      breachedScope: 'per_turn',
      error: `Budget ceiling reached (per_turn): $${spend.turn.toFixed(4)} against limit $${limits.per_turn_usd.toFixed(2)} at lowest tier.`,
    };
  }

  return {
    allowed: true,
    action: 'allow',
  };
}
