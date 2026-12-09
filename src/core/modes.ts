import type { Tier } from '../canonical/types.js';
import type { MiaConfig } from '../config/schema.js';
import { formatWouldHaveSavedLine } from '../cli/report.js';

export type MiaMode = 'shadow' | 'advise' | 'enforce';

export const DEFAULT_MODE: MiaMode = 'shadow';

export interface ModeExecutionResult {
  effectiveModel: string;
  effectiveTier: Tier;
  suggestedTier: Tier;
  headers: Record<string, string>;
  wouldHaveCost: number | null;
  actualCost: number | null;
}

export function resolveActiveMode(config: Pick<MiaConfig, 'mode'>): MiaMode {
  return config.mode ?? DEFAULT_MODE;
}

export function applyAdviseHeaders(
  headers: Record<string, string>,
  mode: MiaMode,
  effectiveTier: Tier,
  suggestedTier: Tier,
): Record<string, string> {
  if (mode !== 'advise') {
    return headers;
  }
  return {
    ...headers,
    'X-Mia-Mode': 'advise',
    'X-Mia-Tier': effectiveTier,
    'X-Mia-Suggested-Tier': suggestedTier,
  };
}

export function formatWouldHaveSavedReport(actualCost: number, wouldHaveCost: number): string {
  return formatWouldHaveSavedLine(actualCost, wouldHaveCost);
}
