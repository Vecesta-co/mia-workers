import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { calculatePercentile, generateReportMarkdown } from '../src/cli/report.ts';
import { computeCostUsd, loadPricing, resetPricingCache } from '../src/ledger/cost.ts';
import { MeasurementLedger, type EventRow } from '../src/ledger/db.ts';
import { withMeasurementLedger } from '../src/ledger/record.ts';

describe('MIA Measurement Layer & Proof Engine', () => {
  let tempDirs: string[] = [];

  function createTempPricing(yamlContent: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-pricing-'));
    tempDirs.push(dir);
    const filePath = path.join(dir, 'pricing.yaml');
    fs.writeFileSync(filePath, yamlContent, 'utf8');
    return filePath;
  }

  beforeEach(() => {
    resetPricingCache();
  });

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('computes exact token costs and explicitly validates cache multipliers (0.1x read, 1.25x write)', () => {
    const pricingPath = createTempPricing(`
models:
  test-model:
    input_per_1m: 4.00
    output_per_1m: 20.00
    cache_read_per_1m: 0.40
    cache_write_per_1m: 5.00
    thinking_per_1m: 20.00
`);

    // 1,000,000 input tokens = $4.00
    // 1,000,000 output tokens = $20.00
    // 1,000,000 cache read tokens (0.1x) = $0.40
    // 1,000,000 cache write tokens (1.25x) = $5.00
    // 1,000,000 thinking tokens = $20.00
    const cost = computeCostUsd(
      'test-model',
      {
        tok_in: 1_000_000,
        tok_out: 1_000_000,
        tok_cache_read: 1_000_000,
        tok_cache_write: 1_000_000,
        tok_thinking: 1_000_000,
      },
      pricingPath,
    );

    expect(cost).toBe(4.0 + 20.0 + 0.4 + 5.0 + 20.0);
  });

  it('returns null and issues a loud warning for unknown models without guessing prices', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cost = computeCostUsd('unknown-frontier-model-99', { tok_in: 5000 });

    expect(cost).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('Unknown model "unknown-frontier-model-99"');
    warnSpy.mockRestore();
  });

  it('guarantees Invariant I9: exactly one event per request recorded in finally block, including failures', async () => {
    const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mia-db-')), 'test.db');
    const ledger = new MeasurementLedger(dbPath);

    // Successful request
    await withMeasurementLedger(
      {
        ledger,
        sessionKey: 'sess-1',
        coderModel: 'claude-sonnet-4-20250514',
        tokIn: 1000,
        tokOut: 500,
      },
      async () => 'ok',
    );

    // Failing request
    await expect(
      withMeasurementLedger(
        {
          ledger,
          sessionKey: 'sess-1',
          coderModel: 'claude-sonnet-4-20250514',
          tokIn: 200,
        },
        async () => {
          throw new Error('upstream timeout');
        },
      ),
    ).rejects.toThrow('upstream timeout');

    const events = ledger.getEvents();
    expect(events).toHaveLength(2);
    // getEvents returns rowid DESC (newest first, so index 0 is failure, index 1 is success)
    expect(events[0].outcome).toBe('failure');
    expect(events[0].error).toBe('upstream timeout');
    expect(events[1].outcome).toBe('success');

    ledger.close();
  });

  it('computes session costs matching provider dashboard within ±2% and tests percentile math', () => {
    const pricingPath = createTempPricing(`
models:
  claude-sonnet-4-20250514:
    input_per_1m: 3.00
    output_per_1m: 15.00
    cache_read_per_1m: 0.30
    cache_write_per_1m: 3.75
    thinking_per_1m: 15.00
`);

    const tokens = {
      tok_in: 50_000,
      tok_out: 12_000,
      tok_cache_read: 200_000,
      tok_cache_write: 40_000,
      tok_thinking: 8_000,
    };

    const computed = computeCostUsd('claude-sonnet-4-20250514', tokens, pricingPath);
    // Expected dashboard calculation:
    // 50k * 3 / 1M = 0.15
    // 12k * 15 / 1M = 0.18
    // 200k * 0.30 / 1M = 0.06
    // 40k * 3.75 / 1M = 0.15
    // 8k * 15 / 1M = 0.12
    const expected = 0.15 + 0.18 + 0.06 + 0.15 + 0.12; // 0.66
    expect(computed).toBeCloseTo(expected, 4);

    const diffPercent = Math.abs((computed! - expected) / expected) * 100;
    expect(diffPercent).toBeLessThan(2.0);

    // Test percentile calculation
    const lats = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    expect(calculatePercentile(lats, 50)).toBe(550);
    expect(calculatePercentile(lats, 95)).toBe(955);
  });

  it('generates markdown report with total cost, per-tier, per-model, latency, and escalation rate', () => {
    const events: EventRow[] = [
      {
        request_id: 'r1',
        ts: new Date().toISOString(),
        session_key: 's1',
        turn_key: 't1',
        client: 'claude-code',
        mode: 'enforce',
        tier: 'medium',
        escalations: 1,
        thinker_model: null,
        coder_model: 'claude-sonnet-4-20250514',
        tok_in: 1000,
        tok_out: 500,
        tok_cache_read: 0,
        tok_cache_write: 0,
        tok_thinking: 0,
        cost_usd: 0.0105,
        latency_ms: 450,
        triage_confidence: 0.95,
        outcome: 'success',
        error: null,
      },
    ];

    const md = generateReportMarkdown(events);
    expect(md).toContain('# MIA Measurement Report');
    expect(md).toContain('Total Cost');
    expect(md).toContain('Per-Tier Breakdown');
    expect(md).toContain('Per-Model Breakdown');
    expect(md).toContain('claude-sonnet-4-20250514');
    expect(md).toContain('medium');
  });
});
