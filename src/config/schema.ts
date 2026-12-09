import { z } from 'zod';
import {
  CODER_SLOTS,
  THINKER_SLOTS,
  TIERS,
  type CoderSlot,
  type ThinkerSlot,
} from '../canonical/types.js';

export const TierSchema = z.enum(TIERS);
export const CoderSlotSchema = z.enum(CODER_SLOTS);
export const ThinkerSlotSchema = z.enum(THINKER_SLOTS);

export const ModeSchema = z.enum(['shadow', 'advise', 'enforce']);

export const TriageProviderSchema = z
  .object({
    id: z.string().min(1),
    model: z.string().min(1),
    api_key_env: z.string().min(1),
  })
  .strict();

export const TriageConfigSchema = z
  .object({
    providers: z.array(TriageProviderSchema).min(1),
    rotation: z.enum(['round_robin', 'priority', 'random']).default('round_robin'),
    timeout_ms: z.number().int().min(100).max(30000).default(1500),
    fallback_tier: TierSchema.default('medium'),
  })
  .strict();

export const SlotsConfigSchema = z
  .object({
    coder: z
      .object({
        small: z.string().min(1),
        avg: z.string().min(1),
        big: z.string().min(1),
      })
      .strict(),
    thinker: z
      .object({
        trace: z.string().min(1),
        light: z.string().min(1),
        standard: z.string().min(1),
        deep: z.string().min(1),
        max: z.string().min(1),
      })
      .strict(),
  })
  .strict();

export const TierEntrySchema = z
  .object({
    coder: CoderSlotSchema,
    thinker: ThinkerSlotSchema,
    graphify: z.boolean(),
    context_cap: z.number().int().positive(),
  })
  .strict();

export const TiersConfigSchema = z
  .object({
    smallest: TierEntrySchema,
    small: TierEntrySchema,
    medium: TierEntrySchema,
    big: TierEntrySchema,
    biggest: TierEntrySchema,
  })
  .strict();

export const EscalationTriggerSchema = z.enum([
  'tool_error',
  'refusal',
  'context_overflow',
  'low_confidence',
  'explicit_header',
]);

export const PolicyConfigSchema = z
  .object({
    sticky_tier: z.boolean().default(true),
    escalate_on: z
      .array(EscalationTriggerSchema)
      .default(['tool_error', 'context_overflow']),
    deescalate_after_plan: z.boolean().default(true),
  })
  .strict();

export const BudgetsConfigSchema = z
  .object({
    per_turn_usd: z.number().positive(),
    per_session_usd: z.number().positive(),
    per_day_usd: z.number().positive(),
  })
  .strict();

const CODER_RANK: Record<CoderSlot, number> = {
  small: 0,
  avg: 1,
  big: 2,
};

const THINKER_RANK: Record<ThinkerSlot, number> = {
  trace: 0,
  light: 1,
  standard: 2,
  deep: 3,
  max: 4,
};

export const MiaConfigSchema = z
  .object({
    config_version: z.literal(1),
    mode: ModeSchema.default('shadow'),
    triage: TriageConfigSchema,
    slots: SlotsConfigSchema,
    tiers: TiersConfigSchema,
    policy: PolicyConfigSchema,
    budgets: BudgetsConfigSchema,
    default_model: z.string().min(1),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    for (let i = 1; i < TIERS.length; i += 1) {
      const prevName = TIERS[i - 1];
      const currName = TIERS[i];
      const prev = cfg.tiers[prevName];
      const curr = cfg.tiers[currName];

      if (CODER_RANK[curr.coder] < CODER_RANK[prev.coder]) {
        ctx.addIssue({
          code: 'custom',
          path: ['tiers', currName, 'coder'],
          message: `Non-monotonic coder ladder: "${currName}" uses "${curr.coder}" which is lower than "${prevName}" ("${prev.coder}"). Set "${currName}.coder" to "${prev.coder}" or higher.`,
        });
      }

      if (THINKER_RANK[curr.thinker] < THINKER_RANK[prev.thinker]) {
        ctx.addIssue({
          code: 'custom',
          path: ['tiers', currName, 'thinker'],
          message: `Non-monotonic thinker ladder: "${currName}" uses "${curr.thinker}" which is lower than "${prevName}" ("${prev.thinker}"). Set "${currName}.thinker" to "${prev.thinker}" or higher.`,
        });
      }

      if (curr.context_cap < prev.context_cap) {
        ctx.addIssue({
          code: 'custom',
          path: ['tiers', currName, 'context_cap'],
          message: `Non-monotonic context_cap: "${currName}" (${curr.context_cap}) is smaller than "${prevName}" (${prev.context_cap}). Set "${currName}.context_cap" >= ${prev.context_cap}.`,
        });
      }
    }

    if (cfg.budgets.per_turn_usd > cfg.budgets.per_session_usd) {
      ctx.addIssue({
        code: 'custom',
        path: ['budgets', 'per_turn_usd'],
        message: `Budget hierarchy invalid: per_turn_usd (${cfg.budgets.per_turn_usd}) exceeds per_session_usd (${cfg.budgets.per_session_usd}). Lower per_turn_usd or raise per_session_usd.`,
      });
    }

    if (cfg.budgets.per_session_usd > cfg.budgets.per_day_usd) {
      ctx.addIssue({
        code: 'custom',
        path: ['budgets', 'per_session_usd'],
        message: `Budget hierarchy invalid: per_session_usd (${cfg.budgets.per_session_usd}) exceeds per_day_usd (${cfg.budgets.per_day_usd}). Lower per_session_usd or raise per_day_usd.`,
      });
    }
  });

export type MiaConfig = z.infer<typeof MiaConfigSchema>;
