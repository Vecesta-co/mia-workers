import {
  type BenchMode,
  type BenchRunnerOutput,
  type BenchSingleRunResult,
  runBenchmark,
} from '../../bench/runner.js';

export interface BenchCliOptions {
  mode: BenchMode;
  live?: boolean;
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
    `eventual_pass=${res.eventualPassedCount}/${res.taskCount} (${res.eventualPassRate.toFixed(1)}%)`,
    `cost_to_completion=$${res.costToCompletionUsd.toFixed(4)}`,
    `time_to_completion=${res.timeToCompletionMs}ms`,
    `first_attempt_pass=${res.firstAttemptPassedCount}/${res.taskCount} (${res.firstAttemptPassRate.toFixed(1)}%)`,
    `first_attempt_cost=$${res.firstAttemptUsd.toFixed(4)}`,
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
    return `SOURCE: live | provider: ${provider} | model: ${shortModels} | ${sample.taskCount} tasks | ${sample.repoCount} repos${leverSuffix}`;
  }
  return `SOURCE: fixture | ${sample.taskCount} tasks | ${sample.repoCount} repos`;
}

export async function runBenchCli(
  options: BenchCliOptions,
  io: { stdout: (line: string) => void; stderr: (line: string) => void },
): Promise<number> {
  try {
    const result: BenchRunnerOutput = await runBenchmark({
      mode: options.mode,
      live: options.live,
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
    if (result.baseline && result.mia) {
      io.stdout('');
      io.stdout('| mode | eventual pass | cost_to_completion | time_to_completion | first_attempt pass | first_attempt cost | escalations |');
      io.stdout('|---|---|---|---|---|---|---|');
      for (const r of [result.baseline, result.mia]) {
        io.stdout(
          `| ${r.mode} | ${r.eventualPassedCount}/${r.taskCount} (${r.eventualPassRate.toFixed(1)}%) | $${r.costToCompletionUsd.toFixed(4)} | ${(r.timeToCompletionMs / 1000).toFixed(1)}s | ${r.firstAttemptPassedCount}/${r.taskCount} (${r.firstAttemptPassRate.toFixed(1)}%) | $${r.firstAttemptUsd.toFixed(4)} | ${r.totalEscalations} |`,
        );
      }
      const saved = result.baseline.costToCompletionUsd - result.mia.costToCompletionUsd;
      const pct =
        result.baseline.costToCompletionUsd > 0
          ? (saved / result.baseline.costToCompletionUsd) * 100
          : 0;
      const timeDelta = result.mia.timeToCompletionMs - result.baseline.timeToCompletionMs;
      io.stdout(
        `[MIA bench:delta] cost_to_completion saved=$${saved.toFixed(4)} (${pct.toFixed(1)}%) | time_delta=${timeDelta >= 0 ? '+' : ''}${(timeDelta / 1000).toFixed(1)}s vs baseline`,
      );
      if (result.mia.driver === 'live') {
        io.stdout('');
        io.stdout('### Per-Task Latency & Tokens');
        for (const mt of result.mia.tasks) {
          const bt = result.baseline.tasks.find((b) => b.task_id === mt.task_id);
          const attempts = (result.mia.attemptsByTask[mt.task_id] ?? [])
            .map((a) => `${a.tier}:${a.effort}(${a.tokIn}/${a.tokOut},${a.latencyMs}ms,${a.passed ? 'OK' : 'FAIL'})`)
            .join(' -> ');
          io.stdout(
            `${mt.task_id} | base=${bt ? `${bt.duration_ms}ms ${bt.tok_in}/${bt.tok_out} $${bt.cost_usd.toFixed(5)}` : 'n/a'} | mia=${mt.duration_ms}ms ${mt.tok_in}/${mt.tok_out} $${mt.cost_usd.toFixed(5)} esc=${mt.escalations} [${attempts}]`,
          );
        }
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
