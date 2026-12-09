import { AUTH_API_REPO, AUTH_API_TASKS } from './auth-api.js';
import { BILLING_LEDGER_REPO, BILLING_LEDGER_TASKS } from './billing-ledger.js';
import { CLI_PARSER_REPO, CLI_PARSER_TASKS } from './cli-parser.js';
import type { BenchRepoId, BenchRepoSpec, BenchTask } from './types.js';

export const BENCH_REPOS: Record<BenchRepoId, BenchRepoSpec> = {
  'auth-api': AUTH_API_REPO,
  'billing-ledger': BILLING_LEDGER_REPO,
  'cli-parser': CLI_PARSER_REPO,
};

export const BENCH_TASKS: BenchTask[] = [
  ...AUTH_API_TASKS,
  ...BILLING_LEDGER_TASKS,
  ...CLI_PARSER_TASKS,
];

export type {
  BenchRepoId,
  BenchRepoSpec,
  BenchTask,
  BenchTokenProfile,
  BenchTriageProfile,
} from './types.js';
export {
  loadWorkspaceTsModule,
  materializeRepo,
  replaceInFile,
} from './types.js';
