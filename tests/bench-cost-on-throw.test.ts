import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeWithCostAccounting, gradeBenchAttempt } from '../bench/runner.js';
import { computeCostUsd } from '../src/ledger/cost.js';
import { MeasurementLedger } from '../src/ledger/db.js';

describe('L5.A: Benchmark cost accounting runs in finally even when verify() throws', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it('records non-zero cost matching token counts when verify() throws', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-l5-cost-'));
    const dbPath = path.join(tmpDir, 'ledger.db');
    const ledger = new MeasurementLedger(dbPath);
    cleanups.push(() => {
      ledger.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const usage = {
      tok_in: 96,
      tok_out: 3494,
      tok_cache_read: 0,
      tok_cache_write: 0,
      tok_thinking: 0,
    };
    const expectedCost = computeCostUsd('openai/gpt-oss-120b', usage);
    expect(expectedCost).not.toBeNull();
    expect(expectedCost!).toBeGreaterThan(0);

    const res = await executeWithCostAccounting({
      model: 'openai/gpt-oss-120b',
      usage: () => usage,
      ledger,
      requestId: 'bench-l5-throw-1',
      client: 'mia-bench-baseline',
      mode: 'baseline',
      tier: 'frontier',
      latencyMs: () => 5372,
      runVerify: async () => {
        throw new Error('Verification assertion failed');
      },
    });

    expect(res.verifyOk).toBe(false);
    expect(res.verifyError).toContain('Verification assertion failed');
    expect(res.costUsd).toBeCloseTo(expectedCost!, 8);

    const events = ledger.getEvents();
    expect(events).toHaveLength(1);
    expect(events[0].outcome).toBe('failure');
    expect(events[0].tok_in).toBe(96);
    expect(events[0].tok_out).toBe(3494);
    expect(events[0].cost_usd).toBeCloseTo(expectedCost!, 8);
  });

  it('grades truncated responses (finish_reason=length) as format_ok=false and strictPassed=false even if fallback patch passes verify()', () => {
    const truncatedNoBlock = gradeBenchAttempt({
      matchedFileBlock: false,
      finishReason: 'length',
      verifyOk: true,
    });
    expect(truncatedNoBlock.formatOk).toBe(false);
    expect(truncatedNoBlock.verifyOk).toBe(true);
    expect(truncatedNoBlock.strictPassed).toBe(false);

    const truncatedWithPartialBlock = gradeBenchAttempt({
      matchedFileBlock: true,
      finishReason: 'length',
      verifyOk: true,
    });
    expect(truncatedWithPartialBlock.formatOk).toBe(false);
    expect(truncatedWithPartialBlock.strictPassed).toBe(false);

    const cleanPass = gradeBenchAttempt({
      matchedFileBlock: true,
      finishReason: 'stop',
      verifyOk: true,
    });
    expect(cleanPass.formatOk).toBe(true);
    expect(cleanPass.verifyOk).toBe(true);
    expect(cleanPass.strictPassed).toBe(true);
  });
});
