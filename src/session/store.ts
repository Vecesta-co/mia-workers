import type { Tier } from '../canonical/types.js';

export const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;
export const DEFAULT_MAX_ENTRIES = 10_000;

export interface SessionState {
  tier: Tier;
  escalation_count: number;
  plan_complete: boolean;
  token_burn: number;
  file_edit_counts: Record<string, number>;
  tool_errors: number;
  fired_triggers?: string[];
}

export interface TriageCacheEntry {
  tier: Tier;
  confidence: number;
  reason?: string;
  cachedAt: number;
}

export interface EvictionStats {
  lru: number;
  ttl: number;
  manual: number;
}

export interface LruTtlStoreOptions {
  maxEntries?: number;
  ttlMs?: number;
  nowFn?: () => number;
}

interface CacheNode<V> {
  value: V;
  expiresAt: number;
}

export class LruTtlStore<V> {
  private readonly map = new Map<string, CacheNode<V>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly nowFn: () => number;
  private readonly evictions: EvictionStats = {
    lru: 0,
    ttl: 0,
    manual: 0,
  };

  constructor(options: LruTtlStoreOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.ttlMs = Math.max(1, options.ttlMs ?? DEFAULT_SESSION_TTL_MS);
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  get(key: string): V | undefined {
    const node = this.map.get(key);
    if (!node) {
      return undefined;
    }

    const now = this.nowFn();
    if (now >= node.expiresAt) {
      this.map.delete(key);
      this.evictions.ttl += 1;
      return undefined;
    }

    // Promote to most-recently-used while preserving TTL expiration window or sliding?
    // Refresh recency in Map insertion order.
    this.map.delete(key);
    this.map.set(key, node);
    return node.value;
  }

  set(key: string, value: V): void {
    const now = this.nowFn();
    this.pruneExpired(now);

    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
        this.evictions.lru += 1;
      }
    }

    this.map.set(key, {
      value,
      expiresAt: now + this.ttlMs,
    });
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  delete(key: string): boolean {
    const existed = this.map.delete(key);
    if (existed) {
      this.evictions.manual += 1;
    }
    return existed;
  }

  pruneExpired(now: number = this.nowFn()): number {
    let removed = 0;
    for (const [key, node] of this.map.entries()) {
      if (now >= node.expiresAt) {
        this.map.delete(key);
        this.evictions.ttl += 1;
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    const count = this.map.size;
    this.map.clear();
    this.evictions.manual += count;
  }

  get size(): number {
    return this.map.size;
  }

  getEvictionStats(): EvictionStats {
    return { ...this.evictions };
  }
}

export function createInitialSessionState(tier: Tier): SessionState {
  return {
    tier,
    escalation_count: 0,
    plan_complete: false,
    token_burn: 0,
    file_edit_counts: {},
    tool_errors: 0,
  };
}

export class SessionStore {
  readonly sessions: LruTtlStore<SessionState>;
  readonly triageCache: LruTtlStore<TriageCacheEntry>;

  constructor(options: LruTtlStoreOptions = {}) {
    this.sessions = new LruTtlStore<SessionState>(options);
    this.triageCache = new LruTtlStore<TriageCacheEntry>(options);
  }

  getSession(sessionKey: string): SessionState | undefined {
    return this.sessions.get(sessionKey);
  }

  setSession(sessionKey: string, state: SessionState): void {
    this.sessions.set(sessionKey, state);
  }

  deleteSession(sessionKey: string): boolean {
    return this.sessions.delete(sessionKey);
  }

  getTriage(turnKey: string): TriageCacheEntry | undefined {
    return this.triageCache.get(turnKey);
  }

  setTriage(turnKey: string, entry: TriageCacheEntry): void {
    this.triageCache.set(turnKey, entry);
  }

  deleteTriage(turnKey: string): boolean {
    return this.triageCache.delete(turnKey);
  }

  pruneExpired(): { sessions: number; triage: number } {
    return {
      sessions: this.sessions.pruneExpired(),
      triage: this.triageCache.pruneExpired(),
    };
  }
}
