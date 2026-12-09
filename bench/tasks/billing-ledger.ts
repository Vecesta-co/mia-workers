import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  type BenchRepoSpec,
  type BenchTask,
  loadWorkspaceTsModule,
  replaceInFile,
} from './types.js';

export const BILLING_LEDGER_REPO: BenchRepoSpec = {
  id: 'billing-ledger',
  name: 'billing-ledger',
  description: 'Invoicing, currency precision, idempotency keys, tax rules, and refund ledger',
  files: {
    'src/currency.ts': `export const DEFAULT_CURRENCY = 'usd';

export function formatMoney(cents: number, currency = DEFAULT_CURRENCY): string {
  return \`\${currency} \${(cents / 100).toFixed(2)}\`;
}

export function dollarsToCents(dollars: number): number {
  return Math.floor(dollars * 100);
}
`,
    'src/tax.ts': `const RATES: Record<string, number> = {
  US: 0.08,
  EU: 0.20,
  IN: 0.18,
};

export function computeTaxCents(subtotalCents: number, region: string): number {
  const rate = RATES[region] ?? 0;
  return Math.round(subtotalCents * rate);
}
`,
    'src/discount.ts': `export function applyPercentDiscount(cents: number, percent: number): number {
  const factor = (100 - percent) / 100;
  return Math.round(cents * factor);
}
`,
    'src/idempotency.ts': `export class IdempotencyStore<T> {
  private readonly records = new Map<string, T>();

  getOrCompute(key: string, fn: () => T): T {
    if (this.records.has(key)) {
      return this.records.get(key) as T;
    }
    const val = fn();
    this.records.set(key, val);
    return val;
  }
}
`,
    'src/invoice.ts': `import { computeTaxCents } from './tax.js';

export interface LineItem {
  sku: string;
  unitCents: number;
  qty: number;
}

export interface Invoice {
  id: string;
  region: string;
  items: LineItem[];
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

export function buildInvoice(id: string, region: string, items: LineItem[]): Invoice {
  const subtotalCents = items.reduce((sum, item) => sum + item.unitCents * item.qty, 0);
  const taxCents = computeTaxCents(subtotalCents, region);
  return {
    id,
    region,
    items,
    subtotalCents,
    taxCents,
    totalCents: subtotalCents + taxCents,
  };
}
`,
    'src/refunds.ts': `export interface ChargeRecord {
  id: string;
  amountCents: number;
  refundedCents: number;
}

export function applyRefund(charge: ChargeRecord, refundCents: number): ChargeRecord {
  return {
    ...charge,
    refundedCents: charge.refundedCents + refundCents,
  };
}
`,
    'src/migration.ts': `export interface LegacyRow {
  id: string;
  amountDollars: number;
  currency: string;
}

export interface V2Row {
  id: string;
  amountCents: number;
  currency: string;
}

export function migrateRow(row: LegacyRow): V2Row {
  return {
    id: row.id,
    amountCents: Math.round(row.amountDollars * 100),
    currency: row.currency,
  };
}
`,
  },
};

export const BILLING_LEDGER_TASKS: BenchTask[] = [
  {
    id: 'bill-01',
    repo: 'billing-ledger',
    title: 'Normalize DEFAULT_CURRENCY uppercase formatting in formatMoney',
    prompt: 'Uppercase currency code in formatMoney inside src/currency.ts.',
    elaboration: 'Uppercase currency code in formatMoney',
    triageProfile: {
      scores: { scope: 0.4, novelty: 0.2, reasoning_depth: 0.3, risk: 0.2, ambiguity: 0.2, context_dependency: 0.2 },
      risk_flags: [],
      confidence: 0.98,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 13800, tokOut: 290, tokCacheRead: 1900, tokCacheWrite: 0, tokThinking: 750, latencyMs: 1750 },
    miaProfile: { tokIn: 1950, tokOut: 120, tokCacheRead: 700, tokCacheWrite: 0, tokThinking: 0, latencyMs: 310 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/currency.ts',
        'return `${currency} ${(cents / 100).toFixed(2)}`;',
        'return `${currency.toUpperCase()} ${(cents / 100).toFixed(2)}`;',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ formatMoney: (c: number, cur?: string) => string }>(dir, 'src/currency.ts');
      assert.equal(mod.formatMoney(1250), 'USD 12.50');
      assert.equal(mod.formatMoney(500, 'eur'), 'EUR 5.00');
    },
  },
  {
    id: 'bill-02',
    repo: 'billing-ledger',
    title: 'Use Math.round instead of Math.floor in dollarsToCents',
    prompt: 'Fix IEEE-754 float truncation in dollarsToCents(19.99) by rounding cleanly.',
    elaboration: 'Use Math.round in dollarsToCents to fix float truncation',
    triageProfile: {
      scores: { scope: 0.7, novelty: 0.5, reasoning_depth: 0.8, risk: 0.6, ambiguity: 0.4, context_dependency: 0.3 },
      risk_flags: [],
      confidence: 0.96,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 14500, tokOut: 340, tokCacheRead: 2100, tokCacheWrite: 0, tokThinking: 850, latencyMs: 1900 },
    miaProfile: { tokIn: 2200, tokOut: 145, tokCacheRead: 950, tokCacheWrite: 0, tokThinking: 0, latencyMs: 350 },
    applyPatch: (dir) =>
      replaceInFile(dir, 'src/currency.ts', 'return Math.floor(dollars * 100);', 'return Math.round(dollars * 100);'),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ dollarsToCents: (d: number) => number }>(dir, 'src/currency.ts');
      assert.equal(mod.dollarsToCents(19.99), 1999);
      assert.equal(mod.dollarsToCents(1.13), 113);
    },
  },
  {
    id: 'bill-03',
    repo: 'billing-ledger',
    title: 'Handle lowercase region codes in computeTaxCents',
    prompt: 'Normalize region key to uppercase before lookup in src/tax.ts.',
    elaboration: 'Normalize region case in computeTaxCents lookup',
    triageProfile: {
      scores: { scope: 0.8, novelty: 0.4, reasoning_depth: 0.8, risk: 0.6, ambiguity: 0.4, context_dependency: 0.4 },
      risk_flags: [],
      confidence: 0.95,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 14900, tokOut: 360, tokCacheRead: 2200, tokCacheWrite: 0, tokThinking: 920, latencyMs: 1980 },
    miaProfile: { tokIn: 2450, tokOut: 165, tokCacheRead: 1050, tokCacheWrite: 0, tokThinking: 0, latencyMs: 380 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/tax.ts',
        'const rate = RATES[region] ?? 0;',
        'const rate = RATES[region.toUpperCase()] ?? 0;',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ computeTaxCents: (s: number, r: string) => number }>(dir, 'src/tax.ts');
      assert.equal(mod.computeTaxCents(1000, 'in'), 180);
      assert.equal(mod.computeTaxCents(1000, 'uk'), 0);
    },
  },
  {
    id: 'bill-04',
    repo: 'billing-ledger',
    title: 'Clamp discount percentage between 0 and 100',
    prompt: 'Guard applyPercentDiscount in src/discount.ts so negative or >100% discounts cannot inflate or invert prices.',
    elaboration: 'Clamp discount percentage [0, 100] in applyPercentDiscount',
    triageProfile: {
      scores: { scope: 1.0, novelty: 0.7, reasoning_depth: 1.1, risk: 1.2, ambiguity: 0.6, context_dependency: 0.6 },
      risk_flags: [],
      confidence: 0.93,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 15900, tokOut: 400, tokCacheRead: 2400, tokCacheWrite: 0, tokThinking: 1080, latencyMs: 2150 },
    miaProfile: { tokIn: 3000, tokOut: 185, tokCacheRead: 1300, tokCacheWrite: 0, tokThinking: 250, latencyMs: 490 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/discount.ts',
        'const factor = (100 - percent) / 100;',
        'const clamped = Math.min(100, Math.max(0, percent));\n  const factor = (100 - clamped) / 100;',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ applyPercentDiscount: (c: number, p: number) => number }>(dir, 'src/discount.ts');
      assert.equal(mod.applyPercentDiscount(1000, 150), 0);
      assert.equal(mod.applyPercentDiscount(1000, -10), 1000);
      assert.equal(mod.applyPercentDiscount(1000, 20), 800);
    },
  },
  {
    id: 'bill-05',
    repo: 'billing-ledger',
    title: 'Add unitCents and qty validation to buildInvoice',
    prompt: 'Throw explicit error if any LineItem has negative unitCents or non-positive qty.',
    elaboration: 'Validate line item quantities and unit prices in buildInvoice',
    triageProfile: {
      scores: { scope: 1.9, novelty: 1.4, reasoning_depth: 1.8, risk: 1.7, ambiguity: 1.1, context_dependency: 1.5 },
      risk_flags: [],
      confidence: 0.90,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 17800, tokOut: 520, tokCacheRead: 2900, tokCacheWrite: 0, tokThinking: 1450, latencyMs: 2500 },
    miaProfile: { tokIn: 4800, tokOut: 340, tokCacheRead: 1950, tokCacheWrite: 0, tokThinking: 600, latencyMs: 880 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/invoice.ts',
        'export function buildInvoice(id: string, region: string, items: LineItem[]): Invoice {',
        'export function buildInvoice(id: string, region: string, items: LineItem[]): Invoice {\n  for (const item of items) {\n    if (item.unitCents < 0 || item.qty <= 0) {\n      throw new Error(`Invalid line item: ${item.sku}`);\n    }\n  }',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ buildInvoice: (id: string, r: string, i: Array<Record<string, unknown>>) => { totalCents: number } }>(dir, 'src/invoice.ts');
      assert.throws(() => mod.buildInvoice('inv1', 'US', [{ sku: 'a', unitCents: -1, qty: 1 }]));
      assert.equal(mod.buildInvoice('inv2', 'US', [{ sku: 'a', unitCents: 500, qty: 2 }]).totalCents, 1080);
    },
  },
  {
    id: 'bill-06',
    repo: 'billing-ledger',
    title: 'Support optional discountCents on buildInvoice before tax calculation',
    prompt: 'Add optional discountPercent parameter to buildInvoice using applyPercentDiscount before computeTaxCents.',
    elaboration: 'Apply discount before computing invoice tax in buildInvoice',
    triageProfile: {
      scores: { scope: 2.3, novelty: 2.0, reasoning_depth: 2.4, risk: 2.1, ambiguity: 1.4, context_dependency: 2.2 },
      risk_flags: [],
      confidence: 0.88,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 19600, tokOut: 640, tokCacheRead: 3400, tokCacheWrite: 0, tokThinking: 1680, latencyMs: 2850 },
    miaProfile: { tokIn: 6100, tokOut: 450, tokCacheRead: 2600, tokCacheWrite: 0, tokThinking: 850, latencyMs: 1120 },
    simulateInitialToolFailure: true,
    applyPatch: (dir) => {
      replaceInFile(
        dir,
        'src/invoice.ts',
        "import { computeTaxCents } from './tax.js';",
        "import { computeTaxCents } from './tax.js';\nimport { applyPercentDiscount } from './discount.js';",
      );
      replaceInFile(
        dir,
        'src/invoice.ts',
        'export function buildInvoice(id: string, region: string, items: LineItem[]): Invoice {\n  const subtotalCents = items.reduce((sum, item) => sum + item.unitCents * item.qty, 0);\n  const taxCents = computeTaxCents(subtotalCents, region);',
        'export function buildInvoice(id: string, region: string, items: LineItem[], discountPercent = 0): Invoice {\n  const rawSubtotal = items.reduce((sum, item) => sum + item.unitCents * item.qty, 0);\n  const subtotalCents = discountPercent > 0 ? applyPercentDiscount(rawSubtotal, discountPercent) : rawSubtotal;\n  const taxCents = computeTaxCents(subtotalCents, region);',
      );
    },
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        buildInvoice: (id: string, r: string, i: Array<Record<string, unknown>>, disc?: number) => { subtotalCents: number; taxCents: number; totalCents: number };
      }>(dir, 'src/invoice.ts');
      const inv = mod.buildInvoice('inv1', 'EU', [{ sku: 'pro', unitCents: 1000, qty: 1 }], 20);
      assert.equal(inv.subtotalCents, 800);
      assert.equal(inv.taxCents, 160);
      assert.equal(inv.totalCents, 960);
    },
  },
  {
    id: 'bill-07',
    repo: 'billing-ledger',
    title: 'Prevent over-refunding beyond original charge amount',
    prompt: 'Reject negative refunds and cumulative refunds exceeding charge.amountCents in src/refunds.ts.',
    elaboration: 'Guard applyRefund against negative or excessive refund amounts',
    triageProfile: {
      scores: { scope: 2.6, novelty: 2.1, reasoning_depth: 3.0, risk: 4.1, ambiguity: 1.4, context_dependency: 2.2 },
      risk_flags: ['payments'],
      confidence: 0.93,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 21500, tokOut: 690, tokCacheRead: 3800, tokCacheWrite: 0, tokThinking: 2450, latencyMs: 3200 },
    miaProfile: { tokIn: 14100, tokOut: 590, tokCacheRead: 3300, tokCacheWrite: 0, tokThinking: 1950, latencyMs: 2700 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/refunds.ts',
        'export function applyRefund(charge: ChargeRecord, refundCents: number): ChargeRecord {\n  return {',
        'export function applyRefund(charge: ChargeRecord, refundCents: number): ChargeRecord {\n  if (refundCents <= 0) {\n    throw new Error("Refund must be positive");\n  }\n  if (charge.refundedCents + refundCents > charge.amountCents) {\n    throw new Error("Refund exceeds original charge amount");\n  }\n  return {',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        applyRefund: (c: { id: string; amountCents: number; refundedCents: number }, r: number) => { refundedCents: number };
      }>(dir, 'src/refunds.ts');
      const after1 = mod.applyRefund({ id: 'ch_1', amountCents: 1000, refundedCents: 0 }, 600);
      assert.equal(after1.refundedCents, 600);
      assert.throws(() => mod.applyRefund( { id: 'ch_1', amountCents: 1000, refundedCents: 600 }, 500));
    },
  },
  {
    id: 'bill-08',
    repo: 'billing-ledger',
    title: 'Prevent idempotency key collision across different request payloads',
    prompt: 'Update IdempotencyStore in src/idempotency.ts to bind payloadFingerprint and reject mismatched reuse of an existing idempotency key.',
    elaboration: 'Detect payload fingerprint conflicts in IdempotencyStore for payments safety',
    triageProfile: {
      scores: { scope: 3.3, novelty: 3.1, reasoning_depth: 3.5, risk: 4.3, ambiguity: 1.8, context_dependency: 3.2 },
      risk_flags: ['payments'],
      confidence: 0.90,
      needs_repo_context: true,
    },
    baselineProfile: { tokIn: 24800, tokOut: 890, tokCacheRead: 4500, tokCacheWrite: 0, tokThinking: 3100, latencyMs: 3750 },
    miaProfile: { tokIn: 17100, tokOut: 780, tokCacheRead: 4000, tokCacheWrite: 0, tokThinking: 2600, latencyMs: 3250 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/idempotency.ts',
        `export class IdempotencyStore<T> {
  private readonly records = new Map<string, T>();

  getOrCompute(key: string, fn: () => T): T {
    if (this.records.has(key)) {
      return this.records.get(key) as T;
    }
    const val = fn();
    this.records.set(key, val);
    return val;
  }
}`,
        `export class IdempotencyStore<T> {
  private readonly records = new Map<string, { fingerprint?: string; value: T }>();

  getOrCompute(key: string, fn: () => T, fingerprint?: string): T {
    const existing = this.records.get(key);
    if (existing) {
      if (fingerprint && existing.fingerprint && existing.fingerprint !== fingerprint) {
        throw new Error(\`Idempotency key conflict for "\${key}"\`);
      }
      return existing.value;
    }
    const value = fn();
    this.records.set(key, { fingerprint, value });
    return value;
  }
}`,
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        IdempotencyStore: new () => { getOrCompute: (k: string, fn: () => number, fp?: string) => number };
      }>(dir, 'src/idempotency.ts');
      const store = new mod.IdempotencyStore();
      let calls = 0;
      assert.equal(store.getOrCompute('k1', () => ++calls, 'fp-a'), 1);
      assert.equal(store.getOrCompute('k1', () => ++calls, 'fp-a'), 1);
      assert.throws(() => store.getOrCompute('k1', () => ++calls, 'fp-b'));
    },
  },
  {
    id: 'bill-09',
    repo: 'billing-ledger',
    title: 'Migrate legacy currency rows safely using currency.ts helper and validation',
    prompt: 'Update src/migration.ts to validate non-negative finite amounts, normalize currency uppercase, and compute batch checksum.',
    elaboration: 'Harden billing ledger v2 migration script with validation and batch checksum',
    triageProfile: {
      scores: { scope: 3.5, novelty: 3.0, reasoning_depth: 3.4, risk: 4.2, ambiguity: 1.7, context_dependency: 3.4 },
      risk_flags: ['migration', 'payments'],
      confidence: 0.91,
      needs_repo_context: true,
    },
    baselineProfile: { tokIn: 25400, tokOut: 910, tokCacheRead: 4600, tokCacheWrite: 0, tokThinking: 3300, latencyMs: 3850 },
    miaProfile: { tokIn: 17500, tokOut: 820, tokCacheRead: 4100, tokCacheWrite: 0, tokThinking: 2800, latencyMs: 3350 },
    applyPatch: (dir) => {
      replaceInFile(
        dir,
        'src/migration.ts',
        `export function migrateRow(row: LegacyRow): V2Row {
  return {
    id: row.id,
    amountCents: Math.round(row.amountDollars * 100),
    currency: row.currency,
  };
}`,
        `import { dollarsToCents } from './currency.js';

export function migrateRow(row: LegacyRow): V2Row {
  if (!Number.isFinite(row.amountDollars) || row.amountDollars < 0) {
    throw new Error(\`Invalid legacy amount for row \${row.id}\`);
  }
  return {
    id: row.id,
    amountCents: Math.round(row.amountDollars * 100) || dollarsToCents(row.amountDollars),
    currency: row.currency.trim().toUpperCase(),
  };
}

export function migrateBatch(rows: LegacyRow[]): { rows: V2Row[]; totalCents: number } {
  const migrated = rows.map(migrateRow);
  const totalCents = migrated.reduce((sum, r) => sum + r.amountCents, 0);
  return { rows: migrated, totalCents };
}`,
      );
    },
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        migrateBatch: (r: Array<{ id: string; amountDollars: number; currency: string }>) => { rows: Array<{ currency: string; amountCents: number }>; totalCents: number };
      }>(dir, 'src/migration.ts');
      const res = mod.migrateBatch([
        { id: '1', amountDollars: 12.5, currency: 'usd' },
        { id: '2', amountDollars: 19.99, currency: 'eur' },
      ]);
      assert.equal(res.totalCents, 3249);
      assert.equal(res.rows[0].currency, 'USD');
      assert.throws(() => mod.migrateBatch([{ id: 'bad', amountDollars: -5, currency: 'usd' }]));
    },
  },
  {
    id: 'bill-10',
    repo: 'billing-ledger',
    title: 'Implement double-entry ledger reconciliation invariant across invoices and refunds',
    prompt: 'Create src/reconcile.ts enforcing debits === credits across invoices, tax, and refunds with deterministic imbalance reporting.',
    elaboration: 'Implement cross-repo double-entry reconciliation across invoices and refunds',
    triageProfile: {
      scores: { scope: 4.4, novelty: 4.0, reasoning_depth: 4.5, risk: 4.7, ambiguity: 2.3, context_dependency: 4.3 },
      risk_flags: ['payments'],
      confidence: 0.87,
      needs_repo_context: true,
    },
    baselineProfile: { tokIn: 30800, tokOut: 1410, tokCacheRead: 5500, tokCacheWrite: 0, tokThinking: 5100, latencyMs: 4800 },
    miaProfile: { tokIn: 24200, tokOut: 1290, tokCacheRead: 5000, tokCacheWrite: 0, tokThinking: 4500, latencyMs: 4400 },
    applyPatch: (dir) => {
      fs.writeFileSync(
        path.join(dir, 'src', 'reconcile.ts'),
        `import type { Invoice } from './invoice.js';
import type { ChargeRecord } from './refunds.js';

export interface ReconciliationSummary {
  billedCents: number;
  collectedNetCents: number;
  balanced: boolean;
  discrepancyCents: number;
}

export function reconcileLedger(
  invoices: Invoice[],
  charges: ChargeRecord[],
): ReconciliationSummary {
  const billedCents = invoices.reduce((sum, inv) => sum + inv.totalCents, 0);
  const collectedNetCents = charges.reduce(
    (sum, ch) => sum + (ch.amountCents - ch.refundedCents),
    0,
  );
  const discrepancyCents = billedCents - collectedNetCents;
  return {
    billedCents,
    collectedNetCents,
    balanced: discrepancyCents === 0,
    discrepancyCents,
  };
}
`,
        'utf8',
      );
    },
    verify: async (dir) => {
      const invMod = await loadWorkspaceTsModule<{
        buildInvoice: (id: string, r: string, i: Array<Record<string, unknown>>) => Record<string, unknown>;
      }>(dir, 'src/invoice.ts');
      const recMod = await loadWorkspaceTsModule<{
        reconcileLedger: (inv: unknown[], ch: unknown[]) => { balanced: boolean; discrepancyCents: number };
      }>(dir, 'src/reconcile.ts');
      const inv = invMod.buildInvoice('i1', 'US', [{ sku: 's1', unitCents: 1000, qty: 1 }]);
      assert.equal(recMod.reconcileLedger([inv], [{ id: 'c1', amountCents: 1080, refundedCents: 0 }]).balanced, true);
      assert.equal(recMod.reconcileLedger([inv], [{ id: 'c1', amountCents: 1080, refundedCents: 80 }]).discrepancyCents, 80);
    },
  },
];
