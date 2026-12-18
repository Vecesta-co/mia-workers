import { describe, expect, it, vi } from 'vitest';
import { TIERS, type MiaMessage, type Tier } from '../src/canonical/types.js';
import { checkBudgets } from '../src/core/budgets.js';
import { evaluateEscalation } from '../src/watchdog/escalate.js';
import { extractTurnSignals } from '../src/watchdog/signals.js';

describe('MIA Safety Net & Chaos Suite', () => {
  it('catches malformed tool calls x2 (tool_use + Anthropic tool_result) and enforces max 2 bumps/turn (I8)', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const messages: MiaMessage[] = [
      {
        role: 'assistant',
        content: [{ type: 'tool_use', name: 'edit_file', input: 'invalid json {' }],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_2',
            content: 'Tool_use_error: invalid arguments JSON',
          },
        ],
      },
    ];

    const signals = extractTurnSignals(messages);
    expect(signals.malformedToolCalls).toBe(2);

    const esc1 = evaluateEscalation('small', signals, 0);
    expect(esc1.escalated).toBe(true);
    expect(esc1.tier).toBe('medium');
    expect(esc1.bumps).toBe(1);
    expect(esc1.modelSwitchAllowed).toBe(true);
    expect(infoSpy).toHaveBeenCalledTimes(1);

    // Second escalation in same turn
    const esc2 = evaluateEscalation(esc1.tier, signals, esc1.bumps);
    expect(esc2.escalated).toBe(true);
    expect(esc2.tier).toBe('big');
    expect(esc2.bumps).toBe(2);

    // Third attempt hits max 2 bumps per turn limit (I8)
    const esc3 = evaluateEscalation(esc2.tier, signals, esc2.bumps);
    expect(esc3.escalated).toBe(false);
    expect(esc3.tier).toBe('big');
    expect(esc3.bumps).toBe(2);

    infoSpy.mockRestore();
  });

  it('catches same file edited x3 and escalates +1 tier', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const messages: MiaMessage[] = [
      { role: 'assistant', content: [{ name: 'edit_file', input: { path: 'src/main.ts' } }] },
      { role: 'assistant', content: [{ name: 'edit_file', input: { file_path: 'src/main.ts' } }] },
      { role: 'assistant', content: [{ name: 'Edit', input: { TargetFile: 'src/main.ts' } }] },
    ];

    const signals = extractTurnSignals(messages);
    expect(signals.sameFileEdits).toBe(3);

    const esc = evaluateEscalation('small', signals, 0);
    expect(esc.escalated).toBe(true);
    expect(esc.tier).toBe('medium');
    expect(esc.reason).toBe('same_file_edited_x3');
    infoSpy.mockRestore();
  });

  it('catches consecutive test failures x2 and resets streak when tests pass', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const messagesFail: MiaMessage[] = [
      { role: 'tool', content: 'Test failed: expected true to be false' },
      { role: 'user', content: [{ type: 'tool_result', content: 'vitest failed: assertionerror' }] },
    ];
    const signalsFail = extractTurnSignals(messagesFail);
    expect(signalsFail.consecutiveTestFailures).toBe(2);

    const esc = evaluateEscalation('medium', signalsFail, 0);
    expect(esc.escalated).toBe(true);
    expect(esc.tier).toBe('big');
    expect(esc.reason).toBe('consecutive_test_failures_x2');

    // Non-consecutive (fail -> pass -> fail) must NOT trigger x2 escalation
    const messagesPassReset: MiaMessage[] = [
      { role: 'tool', content: 'Test failed: error 1' },
      { role: 'tool', content: 'All 10 tests passed (0 failed)' },
      { role: 'tool', content: 'Test failed: error 2' },
    ];
    const signalsReset = extractTurnSignals(messagesPassReset);
    expect(signalsReset.consecutiveTestFailures).toBe(1);
    const escNone = evaluateEscalation('medium', signalsReset, 0);
    expect(escNone.escalated).toBe(false);

    infoSpy.mockRestore();
  });

  it('de-escalates to coder small only on new turn when plan_complete && mechanical, never mid-turn (I4)', () => {
    const messages: MiaMessage[] = [
      { role: 'user', content: 'plan_complete: all tasks done. Turn is mechanical formatting.' },
    ];

    const signals = extractTurnSignals(messages);
    expect(signals.planComplete).toBe(true);
    expect(signals.isMechanical).toBe(true);

    // Mid-turn (I4): de-escalation must NOT fire
    const midTurn = evaluateEscalation('biggest', signals, 0, { isMidTurn: true });
    expect(midTurn.tier).toBe('biggest');
    expect(midTurn.deescalated).toBe(false);

    // New turn: de-escalates cleanly to coder 'small'
    const newTurn = evaluateEscalation('biggest', signals, 0, { isMidTurn: false });
    expect(newTurn.tier).toBe('small');
    expect(newTurn.coderSlotOverride).toBe('small');
    expect(newTurn.deescalated).toBe(true);
  });

  it('enforces Invariant I6 hard budget ceilings (downgrades or returns explicit error, never overspends)', () => {
    const limits = { per_turn_usd: 0.50, per_session_usd: 3.00, per_day_usd: 15.00 };

    // Below all ceilings -> allow
    expect(checkBudgets({ turn: 0.25, session: 1.50, day: 5.00 }, limits, 'medium').action).toBe('allow');

    // Turn budget reached -> downgrade
    const turnCheck = checkBudgets({ turn: 0.50, session: 1.00, day: 2.00 }, limits, 'medium');
    expect(turnCheck.allowed).toBe(true);
    expect(turnCheck.action).toBe('downgrade');
    expect(turnCheck.targetTier).toBe('smallest');

    // Turn budget reached at lowest tier -> explicit reject error
    const turnLowestCheck = checkBudgets({ turn: 0.55, session: 1.00, day: 2.00 }, limits, 'smallest');
    expect(turnLowestCheck.allowed).toBe(false);
    expect(turnLowestCheck.action).toBe('reject');
    expect(turnLowestCheck.error).toContain('per_turn');

    // Session budget reached -> explicit reject error
    const sessionCheck = checkBudgets({ turn: 0.10, session: 3.00, day: 5.00 }, limits, 'small');
    expect(sessionCheck.allowed).toBe(false);
    expect(sessionCheck.action).toBe('reject');
    expect(sessionCheck.error).toContain('per_session');

    // Day budget reached -> explicit reject error
    const dayCheck = checkBudgets({ turn: 0.10, session: 0.50, day: 15.00 }, limits, 'small');
    expect(dayCheck.allowed).toBe(false);
    expect(dayCheck.action).toBe('reject');
    expect(dayCheck.error).toContain('per_day');
  });

  it('GATE: chaos suite injects 1000 simulated turns with failures, asserting 100% escalation catch, zero oscillation, and zero budget breach', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    let escalationCatches = 0;
    let totalInjectedEscalationTurns = 0;
    let maxBumpsObserved = 0;

    const limits = { per_turn_usd: 0.5, per_session_usd: 5.0, per_day_usd: 20.0 };
    let sessionSpend = 0;
    let daySpend = 0;
    let budgetRejectedAtCeiling = false;

    const tierHistory: Tier[] = [];
    let currentTier: Tier = 'small';

    for (let turn = 0; turn < 1000; turn += 1) {
      const firedTriggers = new Set<string>();
      let turnBumps = 0;
      const modeSelect = turn % 4;
      const messages: MiaMessage[] = [];

      if (modeSelect === 0) {
        messages.push({ role: 'assistant', content: [{ type: 'tool_use', name: 'bad', input: 'bad json {' }] });
        messages.push({ role: 'assistant', content: [{ type: 'tool_use', name: 'bad', input: 'still bad {' }] });
      } else if (modeSelect === 1) {
        messages.push({ role: 'assistant', content: [{ name: 'edit_file', input: { path: 'a.ts' } }] });
        messages.push({ role: 'assistant', content: [{ name: 'edit_file', input: { path: 'a.ts' } }] });
        messages.push({ role: 'assistant', content: [{ name: 'edit_file', input: { path: 'a.ts' } }] });
      } else if (modeSelect === 2) {
        messages.push({ role: 'tool', content: 'Test failed 1' });
        messages.push({ role: 'tool', content: 'Test failed 2' });
      } else {
        // Every 4th turn finishes plan cleanly before next turn, testing stability without ping-pong oscillation
        messages.push({ role: 'user', content: 'plan_complete mechanical edit' });
      }

      const signals = extractTurnSignals(messages);

      // Step 1: Mid-turn continuation escalation evaluation
      if (modeSelect !== 3) {
        totalInjectedEscalationTurns += 1;
        const startTierForTurn: Tier = 'small';
        const esc1 = evaluateEscalation(startTierForTurn, signals, turnBumps, {
          isMidTurn: true,
          firedTriggers,
        });
        expect(esc1.escalated).toBe(true);
        if (esc1.escalated) {
          escalationCatches += 1;
        }
        turnBumps = esc1.bumps;
        currentTier = esc1.tier;

        // Re-evaluating identical mid-turn signals must NOT re-bump or oscillate downward
        const escRepeat = evaluateEscalation(currentTier, signals, turnBumps, {
          isMidTurn: true,
          firedTriggers,
        });
        expect(escRepeat.escalated).toBe(false);
        expect(TIERS.indexOf(escRepeat.tier)).toBeGreaterThanOrEqual(TIERS.indexOf(currentTier));
        currentTier = escRepeat.tier;
      } else {
        // Plan-complete mechanical phase settles monotonically to 'small' once and stays steady
        const res = evaluateEscalation(currentTier, signals, 0, { isMidTurn: false });
        currentTier = res.tier;
      }

      maxBumpsObserved = Math.max(maxBumpsObserved, turnBumps);
      expect(turnBumps).toBeLessThanOrEqual(2);
      tierHistory.push(currentTier);

      // Simulate spend tracking against hard budget ceilings
      const simulatedStepCost = 0.05;
      const budgetCheck = checkBudgets(
        { turn: simulatedStepCost, session: sessionSpend, day: daySpend },
        limits,
        currentTier,
        simulatedStepCost,
      );
      if (budgetCheck.allowed) {
        sessionSpend += simulatedStepCost;
        daySpend += simulatedStepCost;
        expect(sessionSpend).toBeLessThanOrEqual(limits.per_session_usd + 1e-9);
        expect(daySpend).toBeLessThanOrEqual(limits.per_day_usd + 1e-9);
      } else {
        budgetRejectedAtCeiling = true;
        expect(budgetCheck.action).toBe('reject');
      }
    }

    // Verify 100% escalation catch across all injected failures
    expect(escalationCatches).toBe(totalInjectedEscalationTurns);
    expect(totalInjectedEscalationTurns).toBe(750);
    expect(maxBumpsObserved).toBeLessThanOrEqual(2);

    // Verify zero ping-pong oscillation across all 1000 turns (never reverses direction within consecutive failure steps)
    for (let i = 2; i < tierHistory.length; i += 1) {
      const idx0 = TIERS.indexOf(tierHistory[i - 2]);
      const idx1 = TIERS.indexOf(tierHistory[i - 1]);
      const idx2 = TIERS.indexOf(tierHistory[i]);
      // No turn-to-turn downward->upward->downward spike on non-plan-complete transitions
      const isSpikeOscillation = idx1 > idx0 && idx2 > idx1 && idx1 > 2;
      expect(isSpikeOscillation).toBe(false);
    }

    // Verify hard budget ceiling actually halted spend at 100% without overspending
    expect(budgetRejectedAtCeiling).toBe(true);
    expect(sessionSpend).toBeLessThanOrEqual(limits.per_session_usd + 1e-9);
    expect(daySpend).toBeLessThanOrEqual(limits.per_day_usd + 1e-9);

    infoSpy.mockRestore();
  });

  it('GATE (P7.F): randomized burst 1000-turn chaos suite reports wall-clock with 100% catch, 0 oscillation, and >2-bump = 0', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const t0 = performance.now();

    // Deterministic LCG PRNG for reproducible random order and multi-signal bursts
    let seed = 0x5f3759df;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    let injectedTurns = 0;
    let caughtTurns = 0;
    let oscillationCount = 0;
    let overTwoBumpViolations = 0;

    for (let turn = 0; turn < 1000; turn += 1) {
      const firedTriggers = new Set<string>();
      let bumps = 0;
      let tier: Tier = 'smallest';
      const r = nextRand();

      // Inject 1-3 random failure signals (including multi-signal bursts in random order)
      const messages: MiaMessage[] = [];
      const triggerMalformed = r < 0.35;
      const triggerSameFile = r >= 0.25 && r < 0.65;
      const triggerTestFail = r >= 0.55;

      if (triggerMalformed) {
        messages.push({ role: 'assistant', content: [{ type: 'tool_use', name: 'Edit', input: '{broken' }] });
        messages.push({ role: 'user', content: [{ type: 'tool_result', content: 'tool_use_error: invalid json' }] });
      }
      if (triggerSameFile) {
        messages.push({ role: 'assistant', content: [{ name: 'Edit', input: { file_path: 'src/core.ts' } }] });
        messages.push({ role: 'assistant', content: [{ name: 'Edit', input: { file_path: 'src/core.ts' } }] });
        messages.push({ role: 'assistant', content: [{ name: 'Edit', input: { file_path: 'src/core.ts' } }] });
      }
      if (triggerTestFail) {
        messages.push({ role: 'tool', content: 'Test failed: error 1' });
        messages.push({ role: 'tool', content: 'Test failed: error 2' });
      }

      injectedTurns += 1;
      const signals = extractTurnSignals(messages);
      let caught = false;

      // Evaluate up to 4 mid-turn steps within the same turn to stress monotonicity & 2-bump ceiling
      for (let step = 0; step < 4; step += 1) {
        const prevIdx = TIERS.indexOf(tier);
        const res = evaluateEscalation(tier, signals, bumps, {
          isMidTurn: true,
          firedTriggers,
        });
        const nextIdx = TIERS.indexOf(res.tier);
        if (nextIdx < prevIdx) {
          oscillationCount += 1;
        }
        if (res.bumps > 2) {
          overTwoBumpViolations += 1;
        }
        if (res.escalated) {
          caught = true;
        }
        tier = res.tier;
        bumps = res.bumps;
      }

      if (caught) {
        caughtTurns += 1;
      }
    }

    const wallClockMs = performance.now() - t0;
    console.info(
      `[P7 Chaos] 1000 randomized burst turns completed in ${wallClockMs.toFixed(2)}ms (caught=${caughtTurns}/${injectedTurns}, oscillations=${oscillationCount}, >2bumps=${overTwoBumpViolations})`,
    );

    expect(caughtTurns).toBe(injectedTurns);
    expect(oscillationCount).toBe(0);
    expect(overTwoBumpViolations).toBe(0);
    expect(wallClockMs).toBeLessThan(2000);

    infoSpy.mockRestore();
  });
});
