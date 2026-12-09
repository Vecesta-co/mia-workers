import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CODER_SLOTS,
  THINKER_SLOTS,
  TIERS,
  type MiaRequest,
  type MiaUsage,
} from '../src/canonical/types.js';
import { runCli, type CliIO } from '../src/cli/index.js';
import { loadConfig } from '../src/config/load.js';
import { assertLoopbackHost, startIngressServer } from '../src/ingress/server.js';

function createCapturedIO(): {
  io: CliIO;
  stdout: string[];
  stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    stdout,
    stderr,
  };
}

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listTsFiles(full));
    } else if (entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('MIA Skeleton: Canonical Types, Config Schema & CLI Doctor Gate', () => {
  const tempDirs: string[] = [];

  function writeTempConfig(filename: string, contents: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-cfg-'));
    tempDirs.push(dir);
    const filePath = path.join(dir, filename);
    fs.writeFileSync(filePath, contents, 'utf8');
    return filePath;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('exports canonical request, usage, tier, and slot types cleanly', () => {
    const req: MiaRequest = {
      format: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      system: 'You are helpful.',
      messages: [{ role: 'user', content: 'Hello' }],
      tools: [],
      stream: false,
      thinking: { budget: 2048 },
      maxTokens: 4096,
      meta: { sessionId: 'sess-1' },
    };
    const usage: MiaUsage = {
      input: 100,
      output: 50,
      cacheRead: 25,
      cacheWrite: 10,
      thinking: 30,
    };

    expect(TIERS).toEqual(['smallest', 'small', 'medium', 'big', 'biggest']);
    expect(CODER_SLOTS).toEqual(['small', 'avg', 'big']);
    expect(THINKER_SLOTS).toEqual([
      'trace',
      'light',
      'standard',
      'deep',
      'max',
    ]);
    expect(req.thinking.budget).toBe(2048);
    expect(usage.thinking).toBe(30);
  });

  it('loads mia.config.example.yaml and exits 0 via `mia doctor`', async () => {
    const examplePath = path.resolve(process.cwd(), 'mia.config.example.yaml');
    const loaded = loadConfig(examplePath);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.config.config_version).toBe(1);
      expect(loaded.config.mode).toBe('shadow');
      expect(loaded.config.triage.timeout_ms).toBe(1500);
      expect(loaded.config.triage.fallback_tier).toBe('medium');
      expect(loaded.config.policy.sticky_tier).toBe(true);
      expect(loaded.config.policy.deescalate_after_plan).toBe(true);
      expect(loaded.config.default_model).toBe('claude-sonnet-4-20250514');
    }

    const prevEnv = {
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    };
    process.env.OPENROUTER_API_KEY = 'test-or-key';
    process.env.ANTHROPIC_API_KEY = 'test-ant-key';
    process.env.OPENAI_API_KEY = 'test-oai-key';
    process.env.GEMINI_API_KEY = 'test-gem-key';

    try {
      const { io, stdout, stderr } = createCapturedIO();
      const code = await runCli(['doctor', '--config', examplePath], io);
      expect(code).toBe(0);
      expect(stderr).toHaveLength(0);
      expect(stdout.join('\n')).toContain('MIA doctor OK');
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('executes real CLI process `mia doctor` with exit code 0 on valid config and 1 on invalid config', () => {
    const cliEntry = path.resolve(process.cwd(), 'src/cli/index.ts');
    const tsxCli = path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs');
    const examplePath = path.resolve(process.cwd(), 'mia.config.example.yaml');

    const okOutput = execFileSync(
      process.execPath,
      [tsxCli, cliEntry, 'doctor', '--config', examplePath],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          OPENROUTER_API_KEY: 'test-or-key',
          ANTHROPIC_API_KEY: 'test-ant-key',
          OPENAI_API_KEY: 'test-oai-key',
          GEMINI_API_KEY: 'test-gem-key',
        },
      },
    );
    expect(okOutput).toContain('MIA doctor OK');

    const invalidPath = writeTempConfig(
      'bad.yaml',
      'config_version: 2\nmode: shadow\n',
    );
    let failedCode: number | undefined;
    let failedStderr = '';
    try {
      execFileSync(
        process.execPath,
        [tsxCli, cliEntry, 'doctor', '--config', invalidPath],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
    } catch (err) {
      const execErr = err as { status?: number; stderr?: string };
      failedCode = execErr.status;
      failedStderr = String(execErr.stderr ?? '');
    }
    expect(failedCode).toBe(1);
    expect(failedStderr).toContain('MIA doctor FAILED');
    expect(failedStderr).toContain('config_version');
  });

  it('exits 1 with actionable message when config file does not exist', async () => {
    const { io, stderr } = createCapturedIO();
    const missing = path.join(os.tmpdir(), 'does-not-exist-mia.yaml');
    const code = await runCli(['doctor', '--config', missing], io);

    expect(code).toBe(1);
    const out = stderr.join('\n');
    expect(out).toContain('Configuration file not found');
    expect(out).toContain('mia.config.example.yaml');
  });

  it('exits 1 with actionable message on YAML syntax error', async () => {
    const badYamlPath = writeTempConfig(
      'syntax-err.yaml',
      'config_version: 1\ntriage:\n  providers: [\n',
    );
    const { io, stderr } = createCapturedIO();
    const code = await runCli(['doctor', '--config', badYamlPath], io);

    expect(code).toBe(1);
    const out = stderr.join('\n');
    expect(out).toContain('Invalid YAML syntax');
    expect(out).toContain('Action:');
  });

  it('exits 1 with specific path and remediation on non-monotonic tier ladder', async () => {
    const example = fs.readFileSync(
      path.resolve(process.cwd(), 'mia.config.example.yaml'),
      'utf8',
    );
    // Break monotonicity: small has coder: small, medium has coder: avg, set big.coder back to small
    const broken = example.replace(
      '  big:\n    coder: big',
      '  big:\n    coder: small',
    );
    const brokenPath = writeTempConfig('non-monotonic.yaml', broken);

    const { io, stderr } = createCapturedIO();
    const code = await runCli(['doctor', '--config', brokenPath], io);

    expect(code).toBe(1);
    const out = stderr.join('\n');
    expect(out).toContain('tiers.big.coder');
    expect(out).toContain('Non-monotonic coder ladder');
  });

  it('exits 1 with specific path when budgets violate turn <= session <= day', async () => {
    const example = fs.readFileSync(
      path.resolve(process.cwd(), 'mia.config.example.yaml'),
      'utf8',
    );
    const broken = example.replace(
      '  per_turn_usd: 0.50',
      '  per_turn_usd: 5.00',
    );
    const brokenPath = writeTempConfig('bad-budget.yaml', broken);

    const { io, stderr } = createCapturedIO();
    const code = await runCli(['doctor', '--config', brokenPath], io);

    expect(code).toBe(1);
    const out = stderr.join('\n');
    expect(out).toContain('budgets.per_turn_usd');
    expect(out).toContain('Budget hierarchy invalid');
  });

  it('exits 1 when default_model (I10 fail-open target) is missing', async () => {
    const example = fs.readFileSync(
      path.resolve(process.cwd(), 'mia.config.example.yaml'),
      'utf8',
    );
    const broken = example.replace(
      'default_model: claude-sonnet-4-20250514',
      '',
    );
    const brokenPath = writeTempConfig('no-default-model.yaml', broken);

    const { io, stderr } = createCapturedIO();
    const code = await runCli(['doctor', '--config', brokenPath], io);

    expect(code).toBe(1);
    const out = stderr.join('\n');
    expect(out).toContain('default_model');
    expect(out).toContain('fail-open');
  });

  it('exits 1 with actionable output when required env keys or pricing.yaml entries are missing', async () => {
    const examplePath = path.resolve(process.cwd(), 'mia.config.example.yaml');
    const { runDoctor } = await import('../src/cli/index.js');

    const { io: envIo, stderr: envStderr } = createCapturedIO();
    const envCode = runDoctor(examplePath, envIo, { env: {} });
    expect(envCode).toBe(1);
    expect(envStderr.join('\n')).toContain('OPENROUTER_API_KEY');
    expect(envStderr.join('\n')).toContain('Export OPENROUTER_API_KEY');

    const emptyPricing = writeTempConfig('empty-pricing.yaml', 'models: {}\n');
    const { io: priceIo, stderr: priceStderr } = createCapturedIO();
    const priceCode = runDoctor(examplePath, priceIo, {
      env: {
        OPENROUTER_API_KEY: 'k1',
        ANTHROPIC_API_KEY: 'k2',
        OPENAI_API_KEY: 'k3',
        GEMINI_API_KEY: 'k4',
      },
      pricingPath: emptyPricing,
    });
    expect(priceCode).toBe(1);
    expect(priceStderr.join('\n')).toContain('pricing.yaml');
    expect(priceStderr.join('\n')).toContain('cost_usd=NULL');
  });

  it('supports `mia start --stub` without binding a network port', async () => {
    const { io, stdout } = createCapturedIO();
    const code = await runCli(['start', '--stub'], io);
    expect(code).toBe(0);
    expect(stdout.join('\n')).toContain('stub');
  });

  it('GATE (A1): ingress binds strictly to loopback 127.0.0.1 and refuses 0.0.0.0', async () => {
    expect(() => assertLoopbackHost('0.0.0.0')).toThrow(/loopback|127\.0\.0\.1/i);
    expect(() => assertLoopbackHost('::')).toThrow(/loopback|127\.0\.0\.1/i);
    await expect(startIngressServer({ host: '0.0.0.0', port: 0 })).rejects.toThrow(
      /127\.0\.0\.1/,
    );

    const running = await startIngressServer({ port: 0 });
    try {
      expect(running.host).toBe('127.0.0.1');
      const addr = running.server.address();
      expect(addr).not.toBeNull();
      if (addr && typeof addr === 'object') {
        expect(addr.address).toBe('127.0.0.1');
      }
    } finally {
      await running.close();
    }
  });

  it('ships synchronized schema/mia.config.schema.json and contains zero network calls in offline config/canonical modules', () => {
    const schemaPath = path.resolve(
      process.cwd(),
      'schema/mia.config.schema.json',
    );
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as {
      required: string[];
      $defs: {
        tier: { enum: string[] };
        coderSlot: { enum: string[] };
        thinkerSlot: { enum: string[] };
      };
    };

    expect(schema.required).toEqual([
      'config_version',
      'triage',
      'slots',
      'tiers',
      'policy',
      'budgets',
      'default_model',
    ]);
    expect(schema.$defs.tier.enum).toEqual([...TIERS]);
    expect(schema.$defs.coderSlot.enum).toEqual([...CODER_SLOTS]);
    expect(schema.$defs.thinkerSlot.enum).toEqual([...THINKER_SLOTS]);

    const offlineFiles = [
      ...listTsFiles(path.resolve(process.cwd(), 'src/canonical')),
      ...listTsFiles(path.resolve(process.cwd(), 'src/config')),
    ];
    const forbiddenNetworkPatterns = [
      /\bfetch\s*\(/,
      /\bnode:http\b/,
      /\bnode:https\b/,
      /\bnode:net\b/,
      /\bfrom\s+['"](?:hono|@hono\/node-server|express)['"]/,
    ];
    for (const file of offlineFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pattern of forbiddenNetworkPatterns) {
        expect(content, `Unexpected network usage in ${file}`).not.toMatch(
          pattern,
        );
      }
    }
  });
});
