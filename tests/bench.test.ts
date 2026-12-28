import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BENCH_REPOS, BENCH_TASKS } from '../bench/tasks/index.js';
import { runCli, runDoctor } from '../src/cli/index.js';
import { runReport } from '../src/cli/report.js';

describe('Benchmark Runner (30 Tasks / 3 Repos), Report Table & CLI Init/Doctor', () => {
  const tempDirs: string[] = [];

  function makeTmp(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('defines 30 tasks evenly across 3 repositories', () => {
    expect(Object.keys(BENCH_REPOS)).toHaveLength(3);
    expect(BENCH_TASKS).toHaveLength(30);
    for (const repoId of ['auth-api', 'billing-ledger', 'cli-parser']) {
      expect(BENCH_TASKS.filter((t) => t.repo === repoId)).toHaveLength(10);
    }
  });

  it('executes baseline vs mia via CLI across all 30 tasks and generates the markdown comparison table', async () => {
    const tmp = makeTmp('mia-bench-cli-');
    const dbPath = path.join(tmp, 'bench.db');
    const stdoutBase: string[] = [];
    const stderrBase: string[] = [];

    const baseExit = await runCli(
      ['bench', '--mode', 'baseline', '--db', dbPath],
      {
        stdout: (line) => stdoutBase.push(line),
        stderr: (line) => stderrBase.push(line),
      },
    );
    expect(stderrBase).toEqual([]);
    expect(baseExit).toBe(0);
    expect(stdoutBase.join('\n')).toContain('[MIA bench:baseline]');
    expect(stdoutBase.join('\n')).toContain('eventual_pass=30/30');
    expect(stdoutBase.join('\n')).toContain('cost_to_completion=');
    expect(stdoutBase.join('\n')).toContain('first_attempt_cost=');

    const stdoutMia: string[] = [];
    const stderrMia: string[] = [];
    const miaExit = await runCli(
      ['bench', '--mode', 'mia', '--db', dbPath],
      {
        stdout: (line) => stdoutMia.push(line),
        stderr: (line) => stderrMia.push(line),
      },
    );
    expect(stderrMia).toEqual([]);
    expect(miaExit).toBe(0);
    expect(stdoutMia.join('\n')).toContain('[MIA bench:mia]');
    expect(stdoutMia.join('\n')).toContain('eventual_pass=30/30');
    expect(stdoutMia.join('\n')).toContain('cost_to_completion=');
    expect(stdoutMia.join('\n')).toContain('first_attempt_pass=');

    const reportLines: string[] = [];
    const reportExit = await runCli(
      ['report', '--format', 'markdown', '--db', dbPath],
      {
        stdout: (line) => reportLines.push(line),
        stderr: () => {},
      },
    );
    expect(reportExit).toBe(0);
    const md = reportLines.join('\n');
    expect(md).toContain('## Benchmark Comparison (Baseline vs MIA)');
    expect(md).toContain('**SOURCE: fixture**');
    expect(md).toContain('| baseline | fixture | 3 | 30 | 30 | 100.0% |');
    expect(md).toContain('| mia | fixture | 3 | 30 | 30 | 100.0% |');
    expect(md).toContain('## Benchmark Per-Repo Breakdown');
    expect(md).toContain('| auth-api | 10 |');
    expect(md).toContain('| billing-ledger | 10 |');
    expect(md).toContain('| cli-parser | 10 |');

    const directReport = runReport(dbPath, 'markdown');
    expect(directReport).toContain('% saved)');
  });

  it('runs mia init to generate all 4 client/project configs cleanly and passes mia doctor', async () => {
    const tmp = makeTmp('mia-init-');
    // Pre-populate existing .claude/settings.json with user keys to ensure non-destructive merge
    fs.mkdirSync(path.join(tmp, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, '.claude', 'settings.json'),
      JSON.stringify({ customFlag: true, env: { EXISTING_KEY: 'keep-me' } }, null, 2),
      'utf8',
    );

    const out: string[] = [];
    const err: string[] = [];
    const initCode = await runCli(['init', '--dir', tmp], {
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
    });
    expect(err).toEqual([]);
    expect(initCode).toBe(0);

    expect(fs.existsSync(path.join(tmp, 'mia.config.yaml'))).toBe(true);
    expect(fs.existsSync(path.join(tmp, '.aider.conf.yml'))).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'opencode.json'))).toBe(true);

    const claudeCfg = JSON.parse(
      fs.readFileSync(path.join(tmp, '.claude', 'settings.json'), 'utf8'),
    ) as { customFlag?: boolean; env?: Record<string, string> };
    expect(claudeCfg.customFlag).toBe(true);
    expect(claudeCfg.env?.EXISTING_KEY).toBe('keep-me');
    expect(claudeCfg.env?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8787');

    const aiderCfg = fs.readFileSync(path.join(tmp, '.aider.conf.yml'), 'utf8');
    expect(aiderCfg).toContain('openai-api-base: http://127.0.0.1:8787/v1');

    const opencodeCfg = JSON.parse(
      fs.readFileSync(path.join(tmp, 'opencode.json'), 'utf8'),
    ) as { provider?: { mia?: { options?: { baseURL?: string } } } };
    expect(opencodeCfg.provider?.mia?.options?.baseURL).toBe(
      'http://127.0.0.1:8787/v1',
    );

    // Running init again without --force skips existing files
    const out2: string[] = [];
    await runCli(['init', '--dir', tmp], {
      stdout: (l) => out2.push(l),
      stderr: () => {},
    });
    expect(out2.join('\n')).toContain('[skipped]');

    // Generated mia.config.yaml must pass mia doctor when required env keys are present
    const docOut: string[] = [];
    const docCode = runDoctor(
      path.join(tmp, 'mia.config.yaml'),
      {
        stdout: (l) => docOut.push(l),
        stderr: () => {},
      },
      {
        env: {
          OPENROUTER_API_KEY: 'test-or-key',
          ANTHROPIC_API_KEY: 'test-ant-key',
          OPENAI_API_KEY: 'test-oai-key',
          GEMINI_API_KEY: 'test-gem-key',
        },
      },
    );
    expect(docCode).toBe(0);
    expect(docOut.join('\n')).toContain('MIA doctor OK');
  });
});
