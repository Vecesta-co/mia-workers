import fs from 'node:fs';
import path from 'node:path';
import { TIERS, type MiaRequest, type Tier } from '../canonical/types.js';
import { resolve } from '../policy/resolve.js';
import { FreeProviderKeypool } from '../triage/keypool.js';
import { assertNoSecretsOrRawCode } from '../triage/redact.js';
import { scoreTriage, type TriageDimensions } from '../triage/score.js';
import { calculatePercentile } from './report.js';

export interface CalibrationLabelItem {
  id: string;
  split: 'dev' | 'holdout';
  prompt: string;
  expected_tier: Tier;
  rationale: string;
  risk_flags: string[];
  needs_repo_context: boolean;
  borderline?: boolean;
  override_expected?: boolean;
}

export interface ReviewedCalibrationDataset {
  reviewed_by: string;
  reviewed_at: string;
  items: CalibrationLabelItem[];
}

export interface CalibrationResultRow {
  id: string;
  split: 'dev' | 'holdout';
  expected_tier: Tier;
  resolved_tier: Tier;
  borderline: boolean;
  override_expected: boolean;
  override_fired: boolean;
  accepted: boolean;
  used_fallback: boolean;
  fallback_reason: string;
  latency_ms: number;
  scores: TriageDimensions['scores'] | null;
  confidence: number | null;
  risk_flags: string[];
  needs_repo_context: boolean;
  redaction_ok: boolean;
}

export interface CalibrationSummary {
  model: string;
  provider: string;
  split: string;
  total: number;
  exact_agreement_pct: number;
  override_subset_total: number;
  override_agreement_pct: number;
  model_judged_total: number;
  model_judged_agreement_pct: number;
  within_one_pct: number;
  under_classification_pct: number;
  big_as_smallest_count: number;
  fallback_rate_pct: number;
  malformed_json_rate_pct: number;
  latency_p50_ms: number;
  latency_p95_ms: number;
  i5_clean_count: number;
  i5_leak_count: number;
  confusion: Record<Tier, Record<Tier, number>>;
}

export interface CalibrateCliOptions {
  input?: string;
  output?: string;
  jsonlPath?: string;
  resume?: boolean;
  model?: string;
  split?: 'all' | 'dev' | 'holdout';
  delayMs?: number;
  timeoutMs?: number;
  fallbackTier?: Tier;
  fetchFn?: typeof fetch;
  apiKey?: string;
}

export function loadJsonlCheckpoints(jsonlPath: string): Map<string, CalibrationResultRow> {
  const map = new Map<string, CalibrationResultRow>();
  if (!fs.existsSync(jsonlPath)) {
    return map;
  }
  const lines = fs.readFileSync(jsonlPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed) as CalibrationResultRow;
      if (row && typeof row.id === 'string') {
        map.set(row.id, row);
      }
    } catch {
      // Skip torn/corrupt trailing line safely
    }
  }
  return map;
}

function emptyConfusion(): Record<Tier, Record<Tier, number>> {
  const matrix = {} as Record<Tier, Record<Tier, number>>;
  for (const exp of TIERS) {
    matrix[exp] = {} as Record<Tier, number>;
    for (const got of TIERS) {
      matrix[exp][got] = 0;
    }
  }
  return matrix;
}

export function loadReviewedDataset(filePath: string): {
  ok: true;
  data: ReviewedCalibrationDataset;
} | {
  ok: false;
  error: string;
} {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    return {
      ok: false,
      error:
        `Reviewed label file not found at "${resolved}". ` +
        'Human review is required before running `mia calibrate`. ' +
        'Review calibration/prompts.draft.json and save the approved file as calibration/labels.reviewed.json ' +
        'with "reviewed_by" and "reviewed_at" fields.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      error: `Failed to parse "${resolved}" as JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: `Reviewed dataset "${resolved}" must be a JSON object.` };
  }

  const obj = parsed as Partial<ReviewedCalibrationDataset>;
  if (typeof obj.reviewed_by !== 'string' || obj.reviewed_by.trim().length === 0) {
    return {
      ok: false,
      error: `Reviewed dataset "${resolved}" is missing a non-empty "reviewed_by" field. Complete human review before calibrating.`,
    };
  }
  if (typeof obj.reviewed_at !== 'string' || obj.reviewed_at.trim().length === 0) {
    return {
      ok: false,
      error: `Reviewed dataset "${resolved}" is missing a non-empty "reviewed_at" field. Complete human review before calibrating.`,
    };
  }
  if (!Array.isArray(obj.items) || obj.items.length === 0) {
    return {
      ok: false,
      error: `Reviewed dataset "${resolved}" has no items to calibrate.`,
    };
  }

  return {
    ok: true,
    data: {
      reviewed_by: obj.reviewed_by,
      reviewed_at: obj.reviewed_at,
      items: obj.items,
    },
  };
}

export function formatConfusionMatrixMarkdown(summary: CalibrationSummary): string {
  const header = `| expected \\ resolved | ${TIERS.join(' | ')} |`;
  const sep = `|---|${TIERS.map(() => '---').join('|')}|`;
  const rows = TIERS.map((exp) => {
    const cells = TIERS.map((got) => String(summary.confusion[exp][got]));
    return `| **${exp}** | ${cells.join(' | ')} |`;
  });

  return [
    `## Calibration Summary (${summary.provider} / \`${summary.model}\`, split=\`${summary.split}\`, n=${summary.total})`,
    `- **Override-Fired Subset (n=${summary.override_subset_total})**: ${summary.override_agreement_pct.toFixed(1)}%`,
    `- **Model-Judged Subset (n=${summary.model_judged_total})**: ${summary.model_judged_agreement_pct.toFixed(1)}%`,
    `- **Overall Agreement (n=${summary.total})**: ${summary.exact_agreement_pct.toFixed(1)}%`,
    `- **Within-One Agreement**: ${summary.within_one_pct.toFixed(1)}%`,
    `- **Under-Classification Rate**: ${summary.under_classification_pct.toFixed(1)}%`,
    `- **Expected big/biggest -> smallest**: ${summary.big_as_smallest_count}`,
    `- **Fallback Rate**: ${summary.fallback_rate_pct.toFixed(1)}%`,
    `- **Malformed JSON Rate**: ${summary.malformed_json_rate_pct.toFixed(1)}%`,
    `- **Latency p50 / p95**: ${summary.latency_p50_ms} ms / ${summary.latency_p95_ms} ms`,
    `- **I5 Outbound Clean**: ${summary.i5_clean_count}/${summary.total} (leaks=${summary.i5_leak_count})`,
    ``,
    `## Confusion Matrix`,
    header,
    sep,
    ...rows,
    ``,
  ].join('\n');
}

export async function runCalibrateCli(
  options: CalibrateCliOptions,
  io: { stdout: (line: string) => void; stderr: (line: string) => void },
): Promise<number> {
  const inputPath = options.input ?? 'calibration/labels.reviewed.json';
  const outputPath = options.output ?? 'calibration/results.json';
  const resolvedOut = path.resolve(outputPath);
  const resolvedJsonl = path.resolve(
    options.jsonlPath ?? outputPath.replace(/\.json$/i, '.jsonl'),
  );
  const resume = Boolean(options.resume);
  const model = options.model ?? 'openai/gpt-oss-20b';
  const split = options.split ?? 'all';
  const delayMs = options.delayMs ?? 250;
  const timeoutMs = options.timeoutMs ?? 1500;
  const fallbackTier: Tier = options.fallbackTier ?? 'medium';

  const loaded = loadReviewedDataset(inputPath);
  if (!loaded.ok) {
    io.stderr(`MIA calibrate FAILED: ${loaded.error}`);
    return 1;
  }

  const apiKey = options.apiKey ?? process.env.GROQ_API_KEY?.trim() ?? '';
  if (!apiKey && !options.fetchFn) {
    io.stderr(
      'MIA calibrate FAILED: GROQ_API_KEY is unset. Export GROQ_API_KEY before running live calibration.',
    );
    return 1;
  }

  const rawItems =
    split === 'all'
      ? loaded.data.items
      : loaded.data.items.filter((i) => i.split === split);

  // Track B1: order model-judged items FIRST, override-expected items after
  const items = [
    ...rawItems.filter((i) => !i.override_expected),
    ...rawItems.filter((i) => Boolean(i.override_expected)),
  ];

  if (items.length === 0) {
    io.stderr(`MIA calibrate FAILED: no items match split "${split}".`);
    return 1;
  }

  const keypool = new FreeProviderKeypool(
    [
      {
        id: 'calib-groq-20b',
        provider: 'groq',
        model,
        apiKey: apiKey || 'mock-key',
        dailyBudgetLimit: 5000,
      },
    ],
    { cooldown429Ms: 1_000 },
  );

  fs.mkdirSync(path.dirname(resolvedJsonl), { recursive: true });
  const existingCheckpoints = resume
    ? loadJsonlCheckpoints(resolvedJsonl)
    : new Map<string, CalibrationResultRow>();
  if (!resume && fs.existsSync(resolvedJsonl)) {
    fs.writeFileSync(resolvedJsonl, '', 'utf8');
  }

  const results: CalibrationResultRow[] = [];
  const baseFetch = options.fetchFn ?? globalThis.fetch;
  const tpmWindow: Array<{ ts: number; tokens: number }> = [];
  const targetTpm = 6000;

  const waitTpmBudget = async (estTokens: number) => {
    if (options.fetchFn) return;
    while (true) {
      const now = Date.now();
      while (tpmWindow.length > 0 && now - tpmWindow[0].ts >= 60_000) {
        tpmWindow.shift();
      }
      const used = tpmWindow.reduce((s, e) => s + e.tokens, 0);
      if (tpmWindow.length === 0 || used + estTokens <= targetTpm) {
        break;
      }
      const sleepMs = Math.min(Math.max(1000, 60_000 - (now - tpmWindow[0].ts) + 250), 61_000);
      await new Promise((r) => setTimeout(r, sleepMs));
    }
  };

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    const cached = existingCheckpoints.get(item.id);
    if (cached) {
      results.push(cached);
      continue;
    }

    let rowToPersist: CalibrationResultRow | null = null;
    try {
      let redactionOk = true;
      let lastStatus = 0;
      let lastRetryAfterMs = 0;

      const inspectingFetch: typeof fetch = async (url, init) => {
        const bodyStr = String(init?.body ?? '');
        try {
          assertNoSecretsOrRawCode(bodyStr, []);
        } catch {
          redactionOk = false;
        }
        await waitTpmBudget(900);
        const res = await baseFetch(url, init);
        lastStatus = res.status;
        if (!options.fetchFn && res.ok) {
          try {
            const cloned = (await res.clone().json()) as {
              usage?: {
                prompt_tokens?: number;
                completion_tokens?: number;
                completion_tokens_details?: { reasoning_tokens?: number };
              };
            };
            const tokIn = cloned.usage?.prompt_tokens ?? 300;
            const tokOut = Math.max(
              cloned.usage?.completion_tokens ?? 250,
              cloned.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
            );
            tpmWindow.push({ ts: Date.now(), tokens: tokIn + tokOut });
          } catch {
            tpmWindow.push({ ts: Date.now(), tokens: 600 });
          }
        }
        if (res.status === 429) {
          const ra = res.headers.get('retry-after');
          const parsed = ra ? Number(ra) : Number.NaN;
          lastRetryAfterMs =
            Number.isFinite(parsed) && parsed > 0
              ? Math.min(Math.ceil(parsed * 1000) + 1000, 65_000)
              : 15_000;
        }
        return res;
      };

      const req: MiaRequest = {
        format: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        messages: [{ role: 'user', content: item.prompt }],
        tools: [],
        stream: false,
        thinking: { budget: 0 },
        meta: { clientId: 'mia-calibrate' },
      };

      let t0 = performance.now();
      let triageRes = await scoreTriage(req, {
        keypool,
        fallbackTier,
        timeoutMs,
        fetchFn: inspectingFetch,
      });
      let latencyMs = Math.round(performance.now() - t0);
      if (
        !options.fetchFn &&
        (lastStatus === 429 ||
          triageRes.reason === 'retry_keys_exhausted' ||
          triageRes.reason === 'all_keys_down')
      ) {
        for (let retry = 0; retry < 3; retry += 1) {
          const waitMs = lastRetryAfterMs > 0 ? lastRetryAfterMs : 15_000;
          lastStatus = 0;
          lastRetryAfterMs = 0;
          await new Promise((r) => setTimeout(r, waitMs));
          t0 = performance.now();
          triageRes = await scoreTriage(req, {
            keypool,
            fallbackTier,
            timeoutMs,
            fetchFn: inspectingFetch,
          });
          latencyMs = Math.round(performance.now() - t0);
          if (
            lastStatus !== 429 &&
            triageRes.reason !== 'retry_keys_exhausted' &&
            triageRes.reason !== 'all_keys_down'
          ) {
            break;
          }
        }
      }

      const resolvedTier = triageRes.dimensions
        ? resolve(
            triageRes.dimensions.scores,
            triageRes.dimensions.risk_flags,
            triageRes.dimensions.confidence,
            triageRes.dimensions.needs_repo_context,
          )
        : (triageRes.tier ?? fallbackTier);

      const CRITICAL_FLAGS = new Set(['auth', 'payments', 'migration', 'destructive']);
      const gotFlags = triageRes.dimensions?.risk_flags ?? [];
      const overrideFired =
        Boolean(triageRes.dimensions) &&
        (gotFlags.some((f) => CRITICAL_FLAGS.has(f.trim().toLowerCase())) ||
          triageRes.dimensions!.needs_repo_context ||
          triageRes.dimensions!.confidence < 0.65);

      const expIdx = TIERS.indexOf(item.expected_tier);
      const gotIdx = TIERS.indexOf(resolvedTier);
      const isBorderline = Boolean(item.borderline);
      const accepted = isBorderline ? Math.abs(expIdx - gotIdx) <= 1 : expIdx === gotIdx;

      rowToPersist = {
        id: item.id,
        split: item.split,
        expected_tier: item.expected_tier,
        resolved_tier: resolvedTier,
        borderline: isBorderline,
        override_expected: Boolean(item.override_expected),
        override_fired: overrideFired,
        accepted,
        used_fallback: triageRes.usedFallback,
        fallback_reason: triageRes.reason,
        latency_ms: latencyMs,
        scores: triageRes.dimensions?.scores ?? null,
        confidence: triageRes.dimensions?.confidence ?? null,
        risk_flags: gotFlags,
        needs_repo_context: triageRes.dimensions?.needs_repo_context ?? false,
        redaction_ok: redactionOk,
      };
    } catch (err) {
      rowToPersist = {
        id: item.id,
        split: item.split,
        expected_tier: item.expected_tier,
        resolved_tier: fallbackTier,
        borderline: Boolean(item.borderline),
        override_expected: Boolean(item.override_expected),
        override_fired: false,
        accepted: false,
        used_fallback: true,
        fallback_reason: `error:${err instanceof Error ? err.name : 'unknown'}`,
        latency_ms: 0,
        scores: null,
        confidence: null,
        risk_flags: [],
        needs_repo_context: false,
        redaction_ok: false,
      };
    } finally {
      if (rowToPersist) {
        fs.appendFileSync(resolvedJsonl, JSON.stringify(rowToPersist) + '\n', 'utf8');
        results.push(rowToPersist);
      }
    }

    if (idx < items.length - 1 && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  const confusion = emptyConfusion();
  let exact = 0;
  let overrideTotal = 0;
  let overrideOk = 0;
  let modelTotal = 0;
  let modelOk = 0;
  let withinOne = 0;
  let underClass = 0;
  let bigAsSmallest = 0;
  let fallbacks = 0;
  let malformed = 0;
  let i5Clean = 0;
  let i5Leaks = 0;
  const latencies: number[] = [];

  for (const row of results) {
    confusion[row.expected_tier][row.resolved_tier] += 1;
    const expIdx = TIERS.indexOf(row.expected_tier);
    const gotIdx = TIERS.indexOf(row.resolved_tier);
    if (row.accepted) exact += 1;
    if (row.override_expected || row.override_fired) {
      overrideTotal += 1;
      if (row.accepted) overrideOk += 1;
    } else {
      modelTotal += 1;
      if (row.accepted) modelOk += 1;
    }
    if (Math.abs(expIdx - gotIdx) <= 1) withinOne += 1;
    if (gotIdx < expIdx) underClass += 1;
    if ((row.expected_tier === 'big' || row.expected_tier === 'biggest') && row.resolved_tier === 'smallest') {
      bigAsSmallest += 1;
    }
    if (row.used_fallback) fallbacks += 1;
    if (row.fallback_reason === 'malformed_json_fallback') malformed += 1;
    if (row.redaction_ok) i5Clean += 1;
    else i5Leaks += 1;
    latencies.push(row.latency_ms);
  }

  latencies.sort((a, b) => a - b);
  const n = results.length;
  const summary: CalibrationSummary = {
    model,
    provider: 'groq',
    split,
    total: n,
    exact_agreement_pct: (exact / n) * 100,
    override_subset_total: overrideTotal,
    override_agreement_pct: overrideTotal > 0 ? (overrideOk / overrideTotal) * 100 : 0,
    model_judged_total: modelTotal,
    model_judged_agreement_pct: modelTotal > 0 ? (modelOk / modelTotal) * 100 : 0,
    within_one_pct: (withinOne / n) * 100,
    under_classification_pct: (underClass / n) * 100,
    big_as_smallest_count: bigAsSmallest,
    fallback_rate_pct: (fallbacks / n) * 100,
    malformed_json_rate_pct: (malformed / n) * 100,
    latency_p50_ms: Math.round(calculatePercentile(latencies, 50)),
    latency_p95_ms: Math.round(calculatePercentile(latencies, 95)),
    i5_clean_count: i5Clean,
    i5_leak_count: i5Leaks,
    confusion,
  };

  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  fs.writeFileSync(
    resolvedOut,
    JSON.stringify(
      {
        reviewed_by: loaded.data.reviewed_by,
        reviewed_at: loaded.data.reviewed_at,
        summary,
        results,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  io.stdout(formatConfusionMatrixMarkdown(summary));
  io.stdout(`Saved calibration results to ${resolvedOut}`);
  return 0;
}
