import { describe, expect, it } from 'vitest';
import { calculatePercentile } from '../src/cli/report.js';
import {
  createInitialSessionState,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_SESSION_TTL_MS,
  SessionStore,
} from '../src/session/store.js';

describe('P3.C LRU+TTL Store Stress (10,000 Concurrent Sessions)', () => {
  it('holds 10,000 concurrent sessions, evicts strictly at capacity, cleans up TTL, and achieves p95 lookup < 5ms', () => {
    let now = 1_700_000_000_000;
    const store = new SessionStore({
      maxEntries: DEFAULT_MAX_ENTRIES,
      ttlMs: DEFAULT_SESSION_TTL_MS,
      nowFn: () => now,
    });

    // Populate exactly 10,000 sessions — zero LRU evictions should occur
    for (let i = 0; i < DEFAULT_MAX_ENTRIES; i += 1) {
      store.setSession(`sess-${i}`, createInitialSessionState('medium'));
    }
    expect(store.sessions.size).toBe(10_000);
    expect(store.sessions.getEvictionStats().lru).toBe(0);

    // Measure 2,000 lookups across the 10,000 sessions -> p95 < 5ms
    const latencies: number[] = [];
    for (let i = 0; i < 2000; i += 1) {
      const key = `sess-${(i * 5) % DEFAULT_MAX_ENTRIES}`;
      const t0 = performance.now();
      const hit = store.getSession(key);
      latencies.push(performance.now() - t0);
      expect(hit?.tier).toBe('medium');
    }
    latencies.sort((a, b) => a - b);
    const p95 = calculatePercentile(latencies, 95);
    expect(p95).toBeLessThan(5);

    // Inserting 10,001st session triggers LRU eviction of the oldest un-touched entry
    store.setSession('sess-overflow', createInitialSessionState('big'));
    expect(store.sessions.size).toBe(10_000);
    expect(store.sessions.getEvictionStats().lru).toBe(1);
    expect(store.getSession('sess-1')).toBeUndefined(); // sess-0 was touched during lookup, sess-1 was LRU
    expect(store.getSession('sess-overflow')?.tier).toBe('big');

    // Advance past 30-minute TTL -> pruneExpired removes all remaining entries
    now += DEFAULT_SESSION_TTL_MS + 1;
    const pruned = store.pruneExpired();
    expect(pruned.sessions).toBe(10_000);
    expect(store.sessions.size).toBe(0);
    expect(store.sessions.getEvictionStats().ttl).toBe(10_000);
  });
});
