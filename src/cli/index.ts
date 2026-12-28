#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { TIERS } from '../canonical/types.js';
import { loadConfig } from '../config/load.js';
import { INGRESS_HOST, INGRESS_PORT, startIngressServer } from '../ingress/server.js';
import { loadPricing } from '../ledger/cost.js';
import { MeasurementLedger } from '../ledger/db.js';
import { getProviderForModel } from '../policy/capabilities.js';
import { validatePolicyGuards } from '../policy/guards.js';
import { SessionStore } from '../session/store.js';
import { FreeProviderKeypool, type FreeProviderKind } from '../triage/keypool.js';
import { runBenchCli } from './bench.js';
import { runCalibrateCli } from './calibrate.js';
import { runInitCli } from './init.js';
import { runReport } from './report.js';

export interface CliIO {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const DEFAULT_IO: CliIO = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

const PROVIDER_ENV_KEY: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
};

export interface DoctorOptions {
  env?: NodeJS.ProcessEnv;
  pricingPath?: string;
}

export function runDoctor(
  configPath: string,
  io: CliIO = DEFAULT_IO,
  options: DoctorOptions = {},
): number {
  const result = loadConfig(configPath);
  if (!result.ok) {
    io.stderr(`MIA doctor FAILED for ${result.path}`);
    for (const issue of result.issues) {
      io.stderr(`  - [${issue.path}] ${issue.message}`);
      io.stderr(`    Action: ${issue.hint}`);
    }
    return 1;
  }

  const { config } = result;
  const failures: string[] = [];

  try {
    validatePolicyGuards(config);
  } catch (err) {
    failures.push(err instanceof Error ? err.message : String(err));
  }

  const pricing = loadPricing(options.pricingPath ?? 'pricing.yaml');
  const configuredModels: Array<{ label: string; model: string }> = [
    { label: 'default_model', model: config.default_model },
    ...Object.entries(config.slots.coder).map(([k, m]) => ({
      label: `slots.coder.${k}`,
      model: m,
    })),
    ...Object.entries(config.slots.thinker).map(([k, m]) => ({
      label: `slots.thinker.${k}`,
      model: m,
    })),
  ];

  for (const { label, model } of configuredModels) {
    if (!pricing.models[model]) {
      failures.push(
        `[pricing.yaml] ${label} ("${model}") has no pricing entry. Unknown models cause cost_usd=NULL. Add "${model}" to pricing.yaml.`,
      );
    }
  }

  const env = options.env ?? process.env;
  const checkedEnvVars = new Set<string>();

  for (const provider of config.triage.providers) {
    if (!checkedEnvVars.has(provider.api_key_env)) {
      checkedEnvVars.add(provider.api_key_env);
      if (!env[provider.api_key_env]?.trim()) {
        failures.push(
          `[env] Triage provider "${provider.id}" requires ${provider.api_key_env}, which is unset. Export ${provider.api_key_env} in your shell or .env file.`,
        );
      }
    }
  }

  for (const { label, model } of configuredModels) {
    const provider = getProviderForModel(model);
    const isGroqHosted =
      model.toLowerCase().startsWith('openai/gpt-oss-') && Boolean(env.GROQ_API_KEY?.trim());
    if (isGroqHosted) {
      continue;
    }
    const envVar = PROVIDER_ENV_KEY[provider];
    if (envVar && !checkedEnvVars.has(envVar)) {
      checkedEnvVars.add(envVar);
      if (!env[envVar]?.trim()) {
        failures.push(
          `[env] ${label} ("${model}") requires ${envVar} for provider "${provider}", which is unset. Export ${envVar} before starting MIA.`,
        );
      }
    }
  }

  if (failures.length > 0) {
    io.stderr(`MIA doctor FAILED for ${result.path}`);
    for (const msg of failures) {
      io.stderr(`  - ${msg}`);
    }
    return 1;
  }

  const ladderSummary = TIERS.map(
    (tier) =>
      `${tier}(coder=${config.tiers[tier].coder},thinker=${config.tiers[tier].thinker},cap=${config.tiers[tier].context_cap})`,
  ).join(' -> ');

  io.stdout(`MIA doctor OK: ${result.path}`);
  io.stdout(
    `  mode=${config.mode} | triage_providers=${config.triage.providers.length} | fallback_tier=${config.triage.fallback_tier}`,
  );
  io.stdout(`  ladder: ${ladderSummary}`);
  io.stdout(
    `  budgets(usd): turn=${config.budgets.per_turn_usd}, session=${config.budgets.per_session_usd}, day=${config.budgets.per_day_usd}`,
  );
  io.stdout(`  default_model(I10 fail-open)=${config.default_model}`);
  io.stdout(`  env_keys_verified=${checkedEnvVars.size} | pricing_models_verified=${configuredModels.length}`);
  return 0;
}

export async function runStart(
  configPath: string,
  stub: boolean,
  io: CliIO = DEFAULT_IO,
): Promise<number> {
  if (stub) {
    io.stdout(
      `MIA start [stub]: proxy runtime skipped (--stub) for config=${path.resolve(configPath)}.`,
    );
    return 0;
  }

  let loadedConfig: import('../config/schema.js').MiaConfig | undefined;
  if (fs.existsSync(path.resolve(configPath))) {
    const result = loadConfig(configPath);
    if (!result.ok) {
      io.stderr(`MIA start FAILED for ${result.path}`);
      for (const issue of result.issues) {
        io.stderr(`  - [${issue.path}] ${issue.message}`);
      }
      return 1;
    }
    try {
      validatePolicyGuards(result.config);
      loadedConfig = result.config;
    } catch (err) {
      io.stderr(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }

  const dbPath = process.env.MIA_DB_PATH?.trim() || './data/mia-measurement.db';
  const ledger = new MeasurementLedger(dbPath);
  const sessionStore = new SessionStore();
  const keypool = loadedConfig
    ? new FreeProviderKeypool(
        loadedConfig.triage.providers.map((p) => {
          const kind: FreeProviderKind = p.id.includes('groq')
            ? 'groq'
            : p.id.includes('nvidia') || p.id.includes('nim')
              ? 'nvidia'
              : 'openrouter';
          return {
            id: p.id,
            provider: kind,
            model: p.model,
            apiKey: process.env[p.api_key_env]?.trim() ?? '',
          };
        }),
      )
    : undefined;

  const running = await startIngressServer({
    port: INGRESS_PORT,
    config: loadedConfig,
    ledger,
    sessionStore,
    keypool,
  });
  io.stdout(
    `MIA transparent Anthropic proxy listening on http://${INGRESS_HOST}:${running.port}${loadedConfig ? ` (mode=${loadedConfig.mode})` : ''}`,
  );

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      void running.close().finally(() => {
        try {
          ledger.close();
        } catch {
          // Ignore close errors on shutdown
        }
        resolve();
      });
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });

  return 0;
}

export async function runCli(
  argv: string[] = hideBin(process.argv),
  io: CliIO = DEFAULT_IO,
): Promise<number> {
  let exitCode = 0;
  let handledCommand = false;
  let parseErrorMessage: string | null = null;

  const parser = yargs(argv)
    .scriptName('mia')
    .usage('Usage: $0 <command> [options]')
    .option('config', {
      alias: 'c',
      type: 'string',
      default: 'mia.config.yaml',
      description: 'Path to MIA YAML configuration file',
    })
    .command(
      'doctor',
      'Validate MIA configuration and monotonic tier ladder',
      () => {},
      (args) => {
        handledCommand = true;
        exitCode = runDoctor(String(args.config), io);
      },
    )
    .command(
      'start',
      'Start the transparent Anthropic proxy on 127.0.0.1:8787',
      (cmd) =>
        cmd.option('stub', {
          type: 'boolean',
          default: false,
          description: 'Exit immediately without binding HTTP port',
        }),
      async (args) => {
        handledCommand = true;
        exitCode = await runStart(String(args.config), Boolean(args.stub), io);
      },
    )
    .command(
      'init',
      'Initialize mia.config.yaml and coding client configs (Claude Code, Aider, OpenCode)',
      (cmd) =>
        cmd
          .option('dir', {
            type: 'string',
            default: process.cwd(),
            description: 'Target workspace directory for generated configs',
          })
          .option('port', {
            type: 'number',
            default: INGRESS_PORT,
            description: 'Local MIA proxy port',
          })
          .option('force', {
            type: 'boolean',
            default: false,
            description: 'Overwrite existing configuration files',
          }),
      (args) => {
        handledCommand = true;
        exitCode = runInitCli(
          {
            dir: String(args.dir),
            port: Number(args.port),
            force: Boolean(args.force),
          },
          io,
        );
      },
    )
    .command(
      'bench',
      'Run 30-task 3-repo benchmark suite under baseline, mia, compare, or live routing',
      (cmd) =>
        cmd
          .option('mode', {
            type: 'string',
            choices: ['baseline', 'mia', 'compare', 'live', 'fixture'] as const,
            default: 'mia',
            description: 'Benchmark mode: baseline | mia | compare | live | fixture (--mode fixture is an alias for compare without --live)',
          })
          .option('live', {
            type: 'boolean',
            default: false,
            description: 'Use live upstream provider APIs instead of deterministic fixture replay',
          })
          .option('db', {
            type: 'string',
            default: './data/mia-measurement.db',
            description: 'Path to SQLite measurement ledger database',
          })
          .option('repo', {
            type: 'string',
            description: 'Filter tasks to a single repo (auth-api | billing-ledger | cli-parser)',
          })
          .option('limit', {
            type: 'number',
            description: 'Limit number of tasks executed',
          })
          .option('context-all-tiers', {
            type: 'boolean',
            default: false,
            description: 'Attach repo context on all tiers at execution time (Part 1 experiment)',
          }),
      async (args) => {
        if (argv.includes('--help') || argv.includes('-h')) {
          return;
        }
        handledCommand = true;
        const rawMode = args.mode as 'baseline' | 'mia' | 'compare' | 'live' | 'fixture';
        const isLive = rawMode === 'fixture' ? false : Boolean(args.live) || rawMode === 'live';
        const resolvedMode: 'baseline' | 'mia' | 'compare' =
          rawMode === 'live' || rawMode === 'fixture' ? 'compare' : rawMode;
        exitCode = await runBenchCli(
          {
            mode: resolvedMode,
            live: isLive,
            contextAllTiers: Boolean(args.contextAllTiers),
            db: String(args.db),
            config: args.config ? String(args.config) : undefined,
            repo: args.repo ? String(args.repo) : undefined,
            limit: args.limit !== undefined ? Number(args.limit) : undefined,
          },
          io,
        );
      },
    )
    .command(
      'calibrate',
      'Run live Stage 1 triage calibration against a human-reviewed dataset',
      (cmd) =>
        cmd
          .option('input', {
            type: 'string',
            default: 'calibration/labels.reviewed.json',
            description: 'Path to human-reviewed calibration labels JSON',
          })
          .option('output', {
            type: 'string',
            default: 'calibration/results.json',
            description: 'Path to save calibration results JSON',
          })
          .option('model', {
            type: 'string',
            default: 'openai/gpt-oss-20b',
            description: 'Groq triage model id',
          })
          .option('split', {
            type: 'string',
            choices: ['all', 'dev', 'holdout'] as const,
            default: 'all',
            description: 'Dataset split to run: all | dev | holdout',
          })
          .option('delay-ms', {
            type: 'number',
            default: 250,
            description: 'Delay between sequential triage calls (ms)',
          })
          .option('live', {
            type: 'boolean',
            default: true,
            description: 'Execute live triage calls against Groq',
          })
          .option('resume', {
            type: 'boolean',
            default: false,
            description: 'Resume from existing JSONL checkpoint file',
          }),
      async (args) => {
        handledCommand = true;
        exitCode = await runCalibrateCli(
          {
            input: String(args.input),
            output: String(args.output),
            model: String(args.model),
            split: args.split as 'all' | 'dev' | 'holdout',
            delayMs: Number(args.delayMs),
            resume: Boolean(args.resume),
          },
          io,
        );
      },
    )
    .command(
      'report',
      'Print markdown cost and latency report from the MIA ledger',
      (cmd) =>
        cmd
          .option('db', {
            type: 'string',
            default: './data/mia-measurement.db',
            description: 'Path to SQLite measurement ledger database',
          })
          .option('format', {
            type: 'string',
            choices: ['markdown'] as const,
            default: 'markdown',
            description: 'Report output format',
          }),
      (args) => {
        handledCommand = true;
        io.stdout(
          runReport(String(args.db), args.format as 'markdown'),
        );
        exitCode = 0;
      },
    )
    .demandCommand(1, 'Specify a command: init | doctor | start | bench | calibrate | report')
    .strict()
    .help(false)
    .version(false)
    .option('help', {
      alias: 'h',
      type: 'boolean',
      default: false,
      description: 'Show help',
    })
    .exitProcess(false)
    .fail((msg, err) => {
      parseErrorMessage = err ? err.message : msg;
    });

  if (argv.includes('--help') || argv.includes('-h')) {
    if (argv[0] === 'bench') {
      io.stdout(
        [
          'Usage: mia bench [options]',
          '',
          'Run the 30-task, 3-repo benchmark suite under baseline, mia, compare, or live routing.',
          '',
          'Options:',
          '  --mode     Benchmark mode: baseline | mia | compare | live | fixture (default: mia)',
          '             (--mode live = compare + --live; --mode fixture = compare without --live)',
          '  --live     Use live upstream provider APIs instead of fixture replay (default: false)',
          '  --config   Path to MIA YAML configuration file (default: mia.config.yaml)',
          '  --db       Path to SQLite measurement ledger database (default: ./data/mia-measurement.db)',
          '  --repo     Filter tasks to a single repo (auth-api | billing-ledger | cli-parser)',
          '  --limit    Limit number of tasks executed',
          '  -h, --help Show help',
        ].join('\n'),
      );
      return 0;
    }
    const helpText = await parser.getHelp();
    io.stdout(helpText);
    return 0;
  }

  await parser.parseAsync();

  if (parseErrorMessage) {
    io.stderr(`MIA CLI error: ${parseErrorMessage}`);
    return 1;
  }

  if (!handledCommand) {
    return 1;
  }

  return exitCode;
}

function isMainEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const resolvedEntry = fs.realpathSync(path.resolve(entry));
    const resolvedSelf = fs.realpathSync(fileURLToPath(import.meta.url));
    return resolvedEntry === resolvedSelf;
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  if (fs.existsSync('.env') && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile('.env');
  }
  runCli().then((code) => {
    process.exitCode = code;
  });
}
