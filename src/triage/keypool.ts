export type FreeProviderKind = 'groq' | 'openrouter' | 'nvidia';

export const FREE_PROVIDER_BASE_URLS: Record<FreeProviderKind, string> = {
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  nvidia: 'https://integrate.api.nvidia.com/v1',
};

export interface FreeKeyConfig {
  id: string;
  provider: FreeProviderKind;
  model: string;
  apiKey: string;
  baseUrl?: string;
  dailyBudgetLimit?: number;
}

export interface KeypoolOptions {
  cooldown429Ms?: number;
  circuitBreakThreshold5xx?: number;
  circuitBreakDurationMs?: number;
  defaultDailyBudgetLimit?: number;
  nowFn?: () => number;
}

interface KeyRuntimeState {
  config: FreeKeyConfig;
  baseUrl: string;
  dailyBudgetLimit: number;
  cooldownUntil: number;
  consecutive5xx: number;
  circuitOpenUntil: number;
  dailyCount: number;
  dailyUtcDay: string;
}

const DEFAULT_COOLDOWN_429_MS = 60_000;
const DEFAULT_5XX_THRESHOLD = 3;
const DEFAULT_CIRCUIT_OPEN_MS = 120_000;
const DEFAULT_DAILY_LIMIT = 1000;

export class FreeProviderKeypool {
  private readonly entries: KeyRuntimeState[];
  private readonly cooldown429Ms: number;
  private readonly circuitBreakThreshold5xx: number;
  private readonly circuitBreakDurationMs: number;
  private readonly nowFn: () => number;
  private cursor = 0;

  constructor(keys: FreeKeyConfig[], options: KeypoolOptions = {}) {
    this.cooldown429Ms = options.cooldown429Ms ?? DEFAULT_COOLDOWN_429_MS;
    this.circuitBreakThreshold5xx =
      options.circuitBreakThreshold5xx ?? DEFAULT_5XX_THRESHOLD;
    this.circuitBreakDurationMs =
      options.circuitBreakDurationMs ?? DEFAULT_CIRCUIT_OPEN_MS;
    this.nowFn = options.nowFn ?? (() => Date.now());

    const defaultLimit = options.defaultDailyBudgetLimit ?? DEFAULT_DAILY_LIMIT;
    const today = this.currentUtcDay();

    this.entries = keys
      .filter((k) => k.apiKey.trim().length > 0)
      .map((config) => ({
        config,
        baseUrl: (
          config.baseUrl ?? FREE_PROVIDER_BASE_URLS[config.provider]
        ).replace(/\/+$/, ''),
        dailyBudgetLimit: config.dailyBudgetLimit ?? defaultLimit,
        cooldownUntil: 0,
        consecutive5xx: 0,
        circuitOpenUntil: 0,
        dailyCount: 0,
        dailyUtcDay: today,
      }));
  }

  private currentUtcDay(): string {
    return new Date(this.nowFn()).toISOString().slice(0, 10);
  }

  private resetDayIfNeeded(entry: KeyRuntimeState, utcDay: string): void {
    if (entry.dailyUtcDay !== utcDay) {
      entry.dailyUtcDay = utcDay;
      entry.dailyCount = 0;
    }
  }

  private isAvailable(entry: KeyRuntimeState, now: number, utcDay: string): boolean {
    this.resetDayIfNeeded(entry, utcDay);
    if (entry.dailyCount >= entry.dailyBudgetLimit) {
      return false;
    }
    if (now < entry.cooldownUntil) {
      return false;
    }
    if (now < entry.circuitOpenUntil) {
      return false;
    }
    return true;
  }

  /**
   * Round-robin selection across Groq / OpenRouter / NVIDIA NIM.
   * Returns null when all keys are cooled down, circuit-broken, or over daily budget.
   * Never throws (Invariant I1).
   */
  acquire(): {
    id: string;
    provider: FreeProviderKind;
    model: string;
    apiKey: string;
    baseUrl: string;
  } | null {
    if (this.entries.length === 0) {
      return null;
    }

    const now = this.nowFn();
    const utcDay = this.currentUtcDay();
    const total = this.entries.length;

    for (let offset = 0; offset < total; offset += 1) {
      const idx = (this.cursor + offset) % total;
      const entry = this.entries[idx];
      if (this.isAvailable(entry, now, utcDay)) {
        this.cursor = (idx + 1) % total;
        entry.dailyCount += 1;
        return {
          id: entry.config.id,
          provider: entry.config.provider,
          model: entry.config.model,
          apiKey: entry.config.apiKey,
          baseUrl: entry.baseUrl,
        };
      }
    }

    return null;
  }

  recordSuccess(id: string): void {
    const entry = this.entries.find((e) => e.config.id === id);
    if (!entry) {
      return;
    }
    entry.consecutive5xx = 0;
    entry.circuitOpenUntil = 0;
  }

  recordFailure(id: string, statusCode?: number): void {
    const entry = this.entries.find((e) => e.config.id === id);
    if (!entry) {
      return;
    }

    const now = this.nowFn();
    if (statusCode === 429) {
      entry.cooldownUntil = now + this.cooldown429Ms;
      return;
    }

    if (statusCode !== undefined && statusCode >= 500 && statusCode < 600) {
      entry.consecutive5xx += 1;
      if (entry.consecutive5xx >= this.circuitBreakThreshold5xx) {
        entry.circuitOpenUntil = now + this.circuitBreakDurationMs;
      }
      return;
    }

    // Network / timeout error counts toward consecutive failures
    entry.consecutive5xx += 1;
    if (entry.consecutive5xx >= this.circuitBreakThreshold5xx) {
      entry.circuitOpenUntil = now + this.circuitBreakDurationMs;
    }
  }

  getStats(): Array<{
    id: string;
    provider: FreeProviderKind;
    dailyCount: number;
    dailyBudgetLimit: number;
    inCooldown: boolean;
    circuitOpen: boolean;
    consecutive5xx: number;
  }> {
    const now = this.nowFn();
    const utcDay = this.currentUtcDay();
    return this.entries.map((entry) => {
      this.resetDayIfNeeded(entry, utcDay);
      return {
        id: entry.config.id,
        provider: entry.config.provider,
        dailyCount: entry.dailyCount,
        dailyBudgetLimit: entry.dailyBudgetLimit,
        inCooldown: now < entry.cooldownUntil,
        circuitOpen: now < entry.circuitOpenUntil,
        consecutive5xx: entry.consecutive5xx,
      };
    });
  }
}
