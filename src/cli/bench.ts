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
    `tasks=${res.passedCount}/${res.taskCount} (${res.passRate.toFixed(1)}%)`,
    `total_usd=$${res.totalUsd.toFixed(4)}`,
    `wall_clock=${res.wallClockMs}ms`,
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
    return `SOURCE: live | provider: ${provider} | models: ${shortModels} | ${sample.taskCount} tasks | ${sample.repoCount} repos`;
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
      const saved = result.baseline.totalUsd - result.mia.totalUsd;
      const pct =
        result.baseline.totalUsd > 0
          ? (saved / result.baseline.totalUsd) * 100
          : 0;
      io.stdout(
        `[MIA bench:delta] saved=$${saved.toFixed(4)} (${pct.toFixed(1)}%) vs baseline`,
      );
    }

    return 0;
  } catch (err) {
    io.stderr(
      `MIA bench failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  }
}
