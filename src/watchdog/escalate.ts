import { TIERS, type CoderSlot, type Tier } from '../canonical/types.js';
import type { TurnSignals } from './signals.js';

export interface EscalationResult {
  tier: Tier;
  coderSlotOverride?: CoderSlot;
  escalated: boolean;
  deescalated: boolean;
  bumps: number;
  reason: string | null;
  modelSwitchAllowed: boolean;
}

export interface EscalationOptions {
  /** Whether evaluation is mid-turn (continuation) vs a new turn. De-escalation is disallowed mid-turn (I4). */
  isMidTurn?: boolean;
  /** Already-fired escalation triggers within this turn so identical counts don't re-fire spuriously. */
  firedTriggers?: Set<string>;
}

const TIER_ORDER: Tier[] = [...TIERS];
const SMALL_INDEX = TIER_ORDER.indexOf('small');

export function evaluateEscalation(
  currentTier: Tier,
  signals: TurnSignals,
  currentTurnBumps: number = 0,
  options: EscalationOptions = {},
): EscalationResult {
  let currentIndex = TIER_ORDER.indexOf(currentTier);
  if (currentIndex === -1) {
    currentIndex = SMALL_INDEX;
  }

  const isMidTurn = options.isMidTurn ?? true;
  const fired = options.firedTriggers;

  let bumps = currentTurnBumps;
  let escalated = false;
  let deescalated = false;
  let coderSlotOverride: CoderSlot | undefined;
  let reason: string | null = null;

  // Monotonic escalation: max 2 bumps per turn (Invariant I8)
  if (bumps < 2 && currentIndex < TIER_ORDER.length - 1) {
    const canFire = (key: string) => !fired || !fired.has(key);

    if (signals.malformedToolCalls >= 2 && canFire('malformed_tool_call')) {
      currentIndex += 1;
      bumps += 1;
      escalated = true;
      reason = `malformed_tool_calls_x${signals.malformedToolCalls}`;
      fired?.add('malformed_tool_call');
    } else if (signals.sameFileEdits >= 3 && canFire('same_file_edit')) {
      currentIndex += 1;
      bumps += 1;
      escalated = true;
      reason = `same_file_edited_x${signals.sameFileEdits}`;
      fired?.add('same_file_edit');
    } else if (signals.consecutiveTestFailures >= 2 && canFire('consecutive_test_failure')) {
      currentIndex += 1;
      bumps += 1;
      escalated = true;
      reason = `consecutive_test_failures_x${signals.consecutiveTestFailures}`;
      fired?.add('consecutive_test_failure');
    }
  }

  // De-escalation to coder 'small' ONLY once plan_complete && turn is mechanical,
  // ONLY on a non-mid-turn boundary (so Escalation remains the ONLY allowed mid-turn switch, I4),
  // and NEVER when an active escalation occurred (prevents oscillation).
  if (!isMidTurn && !escalated && signals.planComplete && signals.isMechanical) {
    if (currentIndex > SMALL_INDEX) {
      currentIndex = SMALL_INDEX;
    }
    coderSlotOverride = 'small';
    deescalated = true;
    reason = 'plan_complete_and_mechanical_deescalation';
  }

  const newTier = TIER_ORDER[currentIndex];

  if (escalated) {
    console.info(
      `[MIA Safety Net Invariant I4] Mid-turn model escalation triggered: tier "${currentTier}" -> "${newTier}" due to "${reason}" (bump ${bumps}/2).`,
    );
  }

  return {
    tier: newTier,
    coderSlotOverride,
    escalated,
    deescalated,
    bumps,
    reason,
    modelSwitchAllowed: escalated,
  };
}
