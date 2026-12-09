import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TriageScores } from '../../src/policy/resolve.js';

export type BenchRepoId = 'auth-api' | 'billing-ledger' | 'cli-parser';

export interface BenchRepoSpec {
  id: BenchRepoId;
  name: string;
  description: string;
  files: Record<string, string>;
}

export interface BenchTokenProfile {
  tokIn: number;
  tokOut: number;
  tokCacheRead: number;
  tokCacheWrite: number;
  tokThinking: number;
  latencyMs: number;
}

export interface BenchTriageProfile {
  scores: TriageScores;
  risk_flags: string[];
  confidence: number;
  needs_repo_context: boolean;
}

export interface BenchTask {
  id: string;
  repo: BenchRepoId;
  title: string;
  prompt: string;
  elaboration: string;
  triageProfile: BenchTriageProfile;
  /** Baseline always uses frontier model with full context tokens */
  baselineProfile: BenchTokenProfile;
  /** Routed MIA execution profile (calibrated per task complexity & slot) */
  miaProfile: BenchTokenProfile;
  /** Optional simulated watchdog escalation on first attempt (e.g. malformed tool call) */
  simulateInitialToolFailure?: boolean;
  /** Edits applied by the candidate solution */
  applyPatch: (workspaceDir: string) => void;
  /** Real runtime assertions executed against the patched workspace on disk */
  verify: (workspaceDir: string) => Promise<void> | void;
}

export async function loadWorkspaceTsModule<T = Record<string, unknown>>(
  workspaceDir: string,
  relTsPath: string,
): Promise<T> {
  const absTs = path.resolve(workspaceDir, relTsPath);
  const { build } = await import('esbuild');
  const outMjs = path.join(
    workspaceDir,
    `.compiled-${path.basename(relTsPath, '.ts')}-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`,
  );

  await build({
    entryPoints: [absTs],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: outMjs,
    logLevel: 'silent',
  });

  return (await import(pathToFileURL(outMjs).href)) as T;
}

export function materializeRepo(
  repo: BenchRepoSpec,
  targetDir: string,
): void {
  for (const [relPath, content] of Object.entries(repo.files)) {
    const absPath = path.join(targetDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, 'utf8');
  }
}

export function replaceInFile(
  workspaceDir: string,
  relPath: string,
  search: string,
  replacement: string,
): void {
  const absPath = path.resolve(workspaceDir, relPath);
  const current = fs.readFileSync(absPath, 'utf8');
  if (!current.includes(search)) {
    throw new Error(`Patch target "${search}" not found in ${relPath}`);
  }
  fs.writeFileSync(absPath, current.replace(search, replacement), 'utf8');
}
