import fs from 'node:fs';
import path from 'node:path';
import { load as loadYaml } from 'js-yaml';

export interface ModelPricingRate {
  input_per_1m: number;
  output_per_1m: number;
  cache_read_per_1m: number;
  cache_write_per_1m: number;
  thinking_per_1m: number;
  source?: string;
  retrieved_at?: string;
  preview_only?: boolean;
}

export interface PricingConfig {
  models: Record<string, ModelPricingRate>;
}

const pricingCache = new Map<string, PricingConfig>();

export function loadPricing(pricingPath = 'pricing.yaml'): PricingConfig {
  const resolved = path.resolve(pricingPath);
  if (pricingCache.has(resolved)) {
    return pricingCache.get(resolved)!;
  }

  if (!fs.existsSync(resolved)) {
    const fallback: PricingConfig = {
      models: {
        'claude-sonnet-4-20250514': {
          input_per_1m: 3.0,
          output_per_1m: 15.0,
          cache_read_per_1m: 0.3,
          cache_write_per_1m: 3.75,
          thinking_per_1m: 15.0,
        },
      },
    };
    pricingCache.set(resolved, fallback);
    return fallback;
  }

  try {
    const raw = fs.readFileSync(resolved, 'utf8');
    const parsed = loadYaml(raw) as PricingConfig;
    if (parsed && typeof parsed === 'object' && parsed.models) {
      pricingCache.set(resolved, parsed);
      return parsed;
    }
  } catch {
    // Fallback on parse error
  }

  const emptyConfig: PricingConfig = { models: {} };
  pricingCache.set(resolved, emptyConfig);
  return emptyConfig;
}

export function resetPricingCache(): void {
  pricingCache.clear();
}

export interface TokenCounts {
  tok_in?: number;
  tok_out?: number;
  tok_cache_read?: number;
  tok_cache_write?: number;
  tok_thinking?: number;
}

export function computeCostUsd(
  model: string | null | undefined,
  tokens: TokenCounts,
  pricingPath = 'pricing.yaml',
): number | null {
  if (!model) {
    return null;
  }

  const pricing = loadPricing(pricingPath);
  const rate = pricing.models[model];

  if (!rate) {
    console.warn(
      `[MIA Loud Warning] Unknown model "${model}" encountered in cost calculation. Cost set to NULL; never guessing pricing.`,
    );
    return null;
  }

  const MILLION = 1_000_000;
  const inTokens = Math.max(0, tokens.tok_in ?? 0);
  const outTokens = Math.max(0, tokens.tok_out ?? 0);
  const cacheReadTokens = Math.max(0, tokens.tok_cache_read ?? 0);
  const cacheWriteTokens = Math.max(0, tokens.tok_cache_write ?? 0);
  const thinkingTokens = Math.max(0, tokens.tok_thinking ?? 0);

  const cost =
    inTokens * (rate.input_per_1m / MILLION) +
    outTokens * (rate.output_per_1m / MILLION) +
    cacheReadTokens * (rate.cache_read_per_1m / MILLION) +
    cacheWriteTokens * (rate.cache_write_per_1m / MILLION) +
    thinkingTokens * (rate.thinking_per_1m / MILLION);

  return Number(cost.toFixed(8));
}
