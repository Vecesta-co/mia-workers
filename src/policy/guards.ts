import type { MiaConfig } from '../config/schema.js';
import { supportsReasoningKnob, supportsToolCalling } from './capabilities.js';

export function validatePolicyGuards(config: MiaConfig): void {
  const violations: string[] = [];

  for (const [slotKey, model] of Object.entries(config.slots.coder)) {
    if (!supportsToolCalling(model)) {
      violations.push(
        `slots.coder.${slotKey} ("${model}") does not support tool calling. Coder slots require tool calling. Set it to a tool-capable model (e.g. claude-sonnet-4-20250514), or run \`mia doctor\` to verify.`,
      );
    }
  }

  for (const [slotKey, model] of Object.entries(config.slots.thinker)) {
    if (!supportsReasoningKnob(model)) {
      violations.push(
        `slots.thinker.${slotKey} ("${model}") does not support a reasoning knob. Thinker slots require configurable reasoning/thinking. Set it to a reasoning-capable model (e.g. claude-3-7-sonnet-latest, o3-mini, gemini-2.5-flash), or run \`mia doctor\` to verify.`,
      );
    }
  }

  if (violations.length > 0) {
    throw new Error(
      `Boot guard violation — refusing to start MIA:\n  - ${violations.join('\n  - ')}`,
    );
  }
}
