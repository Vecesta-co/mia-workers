# Implementation Plan - Safety Net & Budget Enforcement

Build the deterministic safety net, escalation/de-escalation engine, and budget enforcement engine enforcing Invariants I3, I4, I6, and I8.

## User Review Required
> [!IMPORTANT]
> - **Signals & Escalation (`src/watchdog/signals.ts`, `escalate.ts`)**:
>   - Deterministic trigger counters tracked per turn:
>     - Malformed tool call x2 -> escalate +1 tier
>     - Same file edited x3 -> escalate +1 tier
>     - Tests fail consecutively x2 -> escalate +1 tier
>   - Monotonic escalation cap: maximum 2 bumps per turn (Invariant I8).
>   - De-escalation: drop coder to `'small'` once `plan_complete && turn_is_mechanical`.
>   - Invariant I4: Escalation is the ONLY allowed mid-turn model switch (logged).
> - **Budget Enforcement (`src/core/budgets.ts`)**:
>   - Tracks consumption against `per_turn_usd`, `per_session_usd`, and `per_day_usd` (Invariant I6: hard ceilings).
>   - At 100% budget utilization -> graceful downgrade or explicit budget-exhaustion error.
> - **Chaos Suite (`tests/chaos.test.ts`)**:
>   - Injects failures across 1000 simulated turns.
>   - Asserts 100% escalation catch rate, zero oscillation, and zero budget overspend.

- **No new dependencies required** (pure TypeScript logic).

## Proposed Changes

### Safety Net Module (`src/watchdog/`)

#### 1. `src/watchdog/signals.ts`
- Implement deterministic signal extractors and counters from tool calls, file edits, and test results:
  - `detectMalformedToolCall(msg)`
  - `detectFileEdit(msg)`
  - `detectTestFailure(msg)`

#### 2. `src/watchdog/escalate.ts`
- Implement escalation & de-escalation policy engine:
  - `evaluateEscalation(currentState, sessionState, signals) -> { newTier, escalated, reason }`:
    - Enforces max 2 bumps per turn (I8).
    - Checks malformed tool calls >= 2, repeated file edits >= 3, consecutive test failures >= 2.
    - Checks de-escalation (`plan_complete && mechanical`).
    - Logs model switch (I4).

#### 3. `src/core/budgets.ts`
- Implement hard budget ceiling enforcement (I6):
  - `checkBudgets(usage, currentSpend, limits) -> { allowed, action: 'allow' | 'downgrade' | 'reject', error?: string }`:
    - Compares turn, session, and day spending against configured ceilings.

#### 4. `tests/chaos.test.ts`
- Chaos test suite:
  - 1000 simulated turns with injected malformed tool calls, repeated file edits, and test failures.
  - Verifies 100% escalation catch, zero oscillation across 1000 turns, and strict budget ceilings.

## Verification Plan
- Run `npm test` to execute the chaos suite and all 64+ existing tests.
- Run `compile_applet` (`npm run build`) and `lint_applet` (`tsc --noEmit`).
