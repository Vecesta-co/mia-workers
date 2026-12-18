import fs from 'node:fs';
import path from 'node:path';
import {
  type BenchRunRow,
  type BenchTaskRow,
  type EventRow,
  MeasurementLedger,
} from '../ledger/db.js';

export function calculatePercentile(sortedValues: number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  if (sortedValues.length === 1) {
    return sortedValues[0];
  }

  const index = (percentile / 100) * (sortedValues.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;

  if (upper >= sortedValues.length) {
    return sortedValues[sortedValues.length - 1];
  }

  return sortedValues[lower] * (1 - weight) + sortedValues[upper] * weight;
}

export function formatWouldHaveSavedLine(actualCostUsd: number, wouldHaveCostUsd: number): string {
  const saved = actualCostUsd - wouldHaveCostUsd;
  if (actualCostUsd <= 0) {
    return 'would have saved $0.0000 (0.0%)';
  }
  const pct = (saved / actualCostUsd) * 100;
  return `would have saved $${saved.toFixed(4)} (${pct.toFixed(1)}%)`;
}

export function generateReportMarkdown(
  events: EventRow[],
  benchRuns: BenchRunRow[] = [],
  benchTasks: BenchTaskRow[] = [],
): string {
  const totalRequests = events.length;
  let totalCostUsd = 0;
  let shadowActualCostUsd = 0;
  let shadowWouldHaveCostUsd = 0;
  let hasShadowCosts = false;
  let costNullCount = 0;
  let totalEscalations = 0;

  const tierMap: Record<string, { count: number; cost: number }> = {};
  const modelMap: Record<string, { count: number; cost: number; tokens: number }> = {};
  const latencies: number[] = [];

  for (const ev of events) {
    if (ev.cost_usd !== null && Number.isFinite(ev.cost_usd)) {
      totalCostUsd += ev.cost_usd;
      if (
        (ev.mode === 'shadow' || ev.mode === 'advise') &&
        ev.would_have_cost !== undefined &&
        ev.would_have_cost !== null &&
        Number.isFinite(ev.would_have_cost)
      ) {
        hasShadowCosts = true;
        shadowActualCostUsd += ev.cost_usd;
        shadowWouldHaveCostUsd += ev.would_have_cost;
      }
    } else {
      costNullCount += 1;
    }

    totalEscalations += ev.escalations;
    latencies.push(ev.latency_ms);

    const tier = ev.tier || 'unassigned';
    if (!tierMap[tier]) {
      tierMap[tier] = { count: 0, cost: 0 };
    }
    tierMap[tier].count += 1;
    tierMap[tier].cost += ev.cost_usd ?? 0;

    const model = ev.coder_model || ev.thinker_model || 'unknown';
    if (!modelMap[model]) {
      modelMap[model] = { count: 0, cost: 0, tokens: 0 };
    }
    modelMap[model].count += 1;
    modelMap[model].cost += ev.cost_usd ?? 0;
    modelMap[model].tokens +=
      ev.tok_in + ev.tok_out + ev.tok_cache_read + ev.tok_cache_write + ev.tok_thinking;
  }

  latencies.sort((a, b) => a - b);
  const p50 = Math.round(calculatePercentile(latencies, 50));
  const p95 = Math.round(calculatePercentile(latencies, 95));
  const escalationRate = totalRequests > 0 ? (totalEscalations / totalRequests) * 100 : 0;

  const lines: string[] = [
    `# MIA Measurement Report`,
    ``,
    `## Summary`,
    `- **Total Requests**: ${totalRequests}`,
    `- **Total Cost**: $${totalCostUsd.toFixed(4)}${costNullCount > 0 ? ` (${costNullCount} requests with unknown models / null cost)` : ''}`,
    ...(hasShadowCosts
      ? [
          `- **Shadow Savings**: ${formatWouldHaveSavedLine(shadowActualCostUsd, shadowWouldHaveCostUsd)}`,
        ]
      : []),
    `- **Escalation Rate**: ${escalationRate.toFixed(1)}% (${totalEscalations} total bumps)`,
    `- **Latency p50**: ${p50} ms`,
    `- **Latency p95**: ${p95} ms`,
    ``,
  ];

  // Benchmark comparison section when baseline/mia runs exist
  const latestBaseline = benchRuns.find((r) => r.mode === 'baseline');
  const latestMia = benchRuns.find((r) => r.mode === 'mia');

  if (latestBaseline || latestMia) {
    const sourceDriver = latestMia?.driver ?? latestBaseline?.driver ?? 'fixture';
    lines.push(
      `## Benchmark Comparison (Baseline vs MIA)`,
      `**SOURCE: ${sourceDriver}**${sourceDriver === 'fixture' ? ' (synthetic deterministic harness — not measured live savings)' : ' (measured live upstream run)'}`,
      ``,
      `| Mode | Driver | Repos | Tasks | Passed | Pass Rate | Total Cost (USD) | Delta vs Baseline | Wall-Clock (ms) |`,
      `|---|---|---|---|---|---|---|---|---|`,
    );

    const rowsToShow = [latestBaseline, latestMia].filter(
      (r): r is BenchRunRow => Boolean(r),
    );
    for (const run of rowsToShow) {
      const passPct =
        run.task_count > 0
          ? `${((run.passed_count / run.task_count) * 100).toFixed(1)}%`
          : '0.0%';
      let deltaStr = '—';
      if (run.mode === 'mia' && latestBaseline && latestBaseline.total_cost_usd > 0) {
        const diff = latestBaseline.total_cost_usd - run.total_cost_usd;
        const pct = (diff / latestBaseline.total_cost_usd) * 100;
        deltaStr = `${diff >= 0 ? '-' : '+'}$${Math.abs(diff).toFixed(4)} (${pct.toFixed(1)}% saved)`;
      }
      lines.push(
        `| ${run.mode} | ${run.driver} | ${run.repo_count} | ${run.task_count} | ${run.passed_count} | ${passPct} | $${run.total_cost_usd.toFixed(4)} | ${deltaStr} | ${run.wall_clock_ms} |`,
      );
    }
    lines.push('');

    if (latestBaseline && latestMia && benchTasks.length > 0) {
      const repoStats = new Map<
        string,
        { baseCost: number; miaCost: number; basePass: number; miaPass: number; count: number }
      >();
      for (const task of benchTasks) {
        if (task.run_id !== latestBaseline.run_id && task.run_id !== latestMia.run_id) {
          continue;
        }
        const entry = repoStats.get(task.repo) ?? {
          baseCost: 0,
          miaCost: 0,
          basePass: 0,
          miaPass: 0,
          count: 0,
        };
        if (task.run_id === latestBaseline.run_id) {
          entry.baseCost += task.cost_usd;
          entry.basePass += task.passed;
          entry.count += 1;
        } else if (task.run_id === latestMia.run_id) {
          entry.miaCost += task.cost_usd;
          entry.miaPass += task.passed;
        }
        repoStats.set(task.repo, entry);
      }

      if (repoStats.size > 0) {
        lines.push(
          `## Benchmark Per-Repo Breakdown`,
          `| Repo | Tasks | Baseline Pass | MIA Pass | Baseline USD | MIA USD | Saved |`,
          `|---|---|---|---|---|---|---|`,
        );
        for (const [repo, st] of repoStats.entries()) {
          const saved = st.baseCost - st.miaCost;
          const pct = st.baseCost > 0 ? (saved / st.baseCost) * 100 : 0;
          lines.push(
            `| ${repo} | ${st.count} | ${st.basePass}/${st.count} | ${st.miaPass}/${st.count} | $${st.baseCost.toFixed(4)} | $${st.miaCost.toFixed(4)} | $${saved.toFixed(4)} (${pct.toFixed(1)}%) |`,
          );
        }
        lines.push('');
      }
    }
  }

  lines.push(
    `## Per-Tier Breakdown`,
    `| Tier | Requests | Total Cost (USD) |`,
    `|---|---|---|`,
  );

  for (const [tier, data] of Object.entries(tierMap)) {
    lines.push(`| ${tier} | ${data.count} | $${data.cost.toFixed(4)} |`);
  }

  lines.push(
    ``,
    `## Per-Model Breakdown`,
    `| Model | Requests | Total Tokens | Total Cost (USD) |`,
    `|---|---|---|---|`,
  );

  for (const [model, data] of Object.entries(modelMap)) {
    lines.push(`| ${model} | ${data.count} | ${data.tokens.toLocaleString()} | $${data.cost.toFixed(4)} |`);
  }

  return lines.join('\n') + '\n';
}

export function runReport(
  dbPath = './data/mia-measurement.db',
  _format: 'markdown' = 'markdown',
): string {
  const resolvedDb = path.resolve(dbPath);
  if (!fs.existsSync(resolvedDb)) {
    return `# MIA Measurement Report\n\nNo measurement ledger found at ${resolvedDb}.\n`;
  }

  const ledger = new MeasurementLedger(resolvedDb);
  try {
    const events = ledger.getEvents();
    const benchRuns = ledger.getBenchRuns();
    const benchTasks = ledger.getBenchTasks();
    return generateReportMarkdown(events, benchRuns, benchTasks);
  } finally {
    ledger.close();
  }
}
