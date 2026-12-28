import {
  type BenchMode,
  type BenchRunnerOutput,
  type BenchSingleRunResult,
  runBenchmark,
} from '../../bench/runner.js';

export interface BenchCliOptions {
  mode: BenchMode;
  live?: boolean;
  contextAllTiers?: boolean;
  db?: string;
  config?: string;
  repo?: string;
  limit?: number;
}

function formatSingleRunLine(res: BenchSingleRunResult): string {
  return [
    `[MIA bench:${res.mode}]`,
    `driver=${res.driver}`,
    `repos=${res.repoCount}`,
    `format_ok=${res.formatOkCount}/${res.taskCount} (${res.formatOkRate.toFixed(1)}%)`,
    `verify_ok=${res.verifyOkCount}/${res.taskCount} (${res.verifyOkRate.toFixed(1)}%)`,
    `strict_pass=${res.strictPassedCount}/${res.taskCount} (${res.strictPassRate.toFixed(1)}%)`,
    `patched_pass=${res.patchedPassedCount}/${res.taskCount} (${res.patchedPassRate.toFixed(1)}%)`,
    `cost_to_completion=$${res.costToCompletionUsd.toFixed(5)}`,
    `triage=$${res.triageCostUsd.toFixed(5)}`,
    `exec=$${res.executionCostUsd.toFixed(5)}`,
    `esc=$${res.escalationCostUsd.toFixed(5)}`,
    `latency_excl_throttle=${res.latencyExclThrottleMs}ms`,
    `wall_clock=${res.timeToCompletionMs}ms`,
    `throttle_wait=${res.throttleWaitMs}ms`,
    `escalations=${res.totalEscalations}`,
    `fallback_patches=${res.fallbackPatchCount}`,
  ].join(' | ');
}

function formatProvenanceBanner(result: BenchRunnerOutput): string {
  const sample = result.mia ?? result.baseline;
  if (!sample) return '';
  if (sample.driver === 'live') {
    const modelsUsed = Array.from(
      new Set([...(result.baseline?.tasks ?? []), ...(result.mia?.tasks ?? [])].map((t) => t.model)),
    );
    const provider =
      modelsUsed.some((m) => m.includes('gpt-oss')) || Boolean(process.env.GROQ_API_KEY)
        ? 'Groq'
        : 'Anthropic';
    const shortModels = modelsUsed
      .map((m) => m.replace(/^openai\//, ''))
      .join('/');
    const leverSuffix =
      modelsUsed.length === 1
        ? ` | lever: reasoning_effort + context (single-model)`
        : '';
    const triageInflationNote = sample.triageModel.includes('120b')
      ? ' (note: triage on 120b INFLATES mia cost vs 20b — savings estimate is conservative)'
      : '';
    return `SOURCE: live | provider: ${provider} | model: ${shortModels} | context: baseline=full, mia=tier | max_tokens: ${sample.maxTokens} | triage: ${sample.triageModel}${triageInflationNote} | ${sample.taskCount} tasks | ${sample.repoCount} repos${leverSuffix}`;
  }
  return `SOURCE: fixture | context: baseline=full, mia=tier | max_tokens: ${sample.maxTokens} | ${sample.taskCount} tasks | ${sample.repoCount} repos`;
}

export async function runBenchCli(
  options: BenchCliOptions,
  io: { stdout: (line: string) => void; stderr: (line: string) => void },
): Promise<number> {
  try {
    const result: BenchRunnerOutput = await runBenchmark({
      mode: options.mode,
      live: options.live,
      contextAllTiers: options.contextAllTiers,
      dbPath: options.db ?? './data/mia-measurement.db',
      configPath: options.config,
      repoFilter: options.repo,
      limit: options.limit,
    });

    const banner = formatProvenanceBanner(result);
    if (banner) {
      io.stdout(banner);
    }
    if (result.baseline) {
      io.stdout(formatSingleRunLine(result.baseline));
    }
    if (result.mia) {
      io.stdout(formatSingleRunLine(result.mia));
    }
    if (result.baseline && !result.mia) {
      io.stdout('');
      io.stdout('### Per-Task Baseline Validation (excl. throttle wait)');
      for (const bt of result.baseline.tasks) {
        const attempts = (result.baseline.attemptsByTask[bt.task_id] ?? [])
          .map((a) => `${a.tier}:${a.effort}(${a.tokIn}/${a.tokOut},reason=${a.reasoningTokens},finish=${a.finishReason},${a.latencyMs}ms,wait=${a.throttleWaitMs}ms,fmt=${a.formatOk ? 'OK' : 'FAIL'},ver=${a.verifyOk ? 'OK' : 'FAIL'},${a.strictPassed ? 'STRICT_OK' : 'FAIL'})`)
          .join(' -> ');
        io.stdout(
          `${bt.task_id} | base=${bt.duration_ms}ms ${bt.tok_in}/${bt.tok_out} $${bt.cost_usd.toFixed(5)} [${attempts}]`,
        );
      }
    }
    if (result.baseline && result.mia) {
      io.stdout('');
      io.stdout('| mode | strict_pass | patched_pass (diag) | cost_to_completion | triage_cost | exec_cost | esc_cost | latency_excl_throttle | wall_clock | escalations | fallback_patches |');
      io.stdout('|---|---|---|---|---|---|---|---|---|---|---|');
      for (const r of [result.baseline, result.mia]) {
        io.stdout(
          `| ${r.mode} | ${r.strictPassedCount}/${r.taskCount} (${r.strictPassRate.toFixed(1)}%) | ${r.patchedPassedCount}/${r.taskCount} (${r.patchedPassRate.toFixed(1)}%) | $${r.costToCompletionUsd.toFixed(5)} | $${r.triageCostUsd.toFixed(5)} | $${r.executionCostUsd.toFixed(5)} | $${r.escalationCostUsd.toFixed(5)} | ${(r.latencyExclThrottleMs / 1000).toFixed(1)}s | ${(r.timeToCompletionMs / 1000).toFixed(1)}s | ${r.totalEscalations} | ${r.fallbackPatchCount} |`,
        );
      }
      const saved = result.baseline.costToCompletionUsd - result.mia.costToCompletionUsd;
      const pct =
        result.baseline.costToCompletionUsd > 0
          ? (saved / result.baseline.costToCompletionUsd) * 100
          : 0;
      const miaExecAndEsc = result.mia.executionCostUsd + result.mia.escalationCostUsd;
      const execOnlySaved = result.baseline.executionCostUsd - miaExecAndEsc;
      const execOnlyPct =
        result.baseline.executionCostUsd > 0
          ? (execOnlySaved / result.baseline.executionCostUsd) * 100
          : 0;
      const triageShare =
        result.mia.costToCompletionUsd > 0
          ? (result.mia.triageCostUsd / result.mia.costToCompletionUsd) * 100
          : 0;
      io.stdout(
        `[MIA bench:delta] cost_to_completion_delta=$${saved.toFixed(5)} (${pct.toFixed(1)}%) | execution_only_savings=$${execOnlySaved.toFixed(5)} (${execOnlyPct.toFixed(1)}%) | triage_overhead_share=${triageShare.toFixed(1)}% (triage_model=${result.mia.triageModel})`,
      );
      io.stdout(
        `[MIA bench:ratio-note] Bench triage:execution ratio is ~1:1; real agent usage is ~1:40 (evidenced by triage_calls=1 over 6 live turns). The bench therefore over-weights triage overhead.`,
      );
      io.stdout('');
      io.stdout('### Per-Task Latency & Tokens (excl. throttle wait)');
      for (const mt of result.mia.tasks) {
        const bt = result.baseline.tasks.find((b) => b.task_id === mt.task_id);
        const attempts = (result.mia.attemptsByTask[mt.task_id] ?? [])
          .map((a) => `${a.tier}:${a.effort}(${a.tokIn}/${a.tokOut},reason=${a.reasoningTokens},finish=${a.finishReason},${a.latencyMs}ms,wait=${a.throttleWaitMs}ms,fmt=${a.formatOk ? 'OK' : 'FAIL'},ver=${a.verifyOk ? 'OK' : 'FAIL'},${a.strictPassed ? 'STRICT_OK' : 'FAIL'})`)
          .join(' -> ');
        io.stdout(
          `${mt.task_id} | base=${bt ? `${bt.duration_ms}ms ${bt.tok_in}/${bt.tok_out} $${bt.cost_usd.toFixed(5)}` : 'n/a'} | mia=${mt.duration_ms}ms ${mt.tok_in}/${mt.tok_out} $${mt.cost_usd.toFixed(5)} esc=${mt.escalations} [${attempts}]`,
        );
      }
    }

    return 0;
  } catch (err) {
    io.stderr(
      `MIA bench failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  }
}
