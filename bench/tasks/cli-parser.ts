import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  type BenchRepoSpec,
  type BenchTask,
  loadWorkspaceTsModule,
  replaceInFile,
} from './types.js';

export const CLI_PARSER_REPO: BenchRepoSpec = {
  id: 'cli-parser',
  name: 'cli-parser',
  description: 'Flag tokenizer, subcommand dispatcher, env interpolation, and help generator',
  files: {
    'src/version.ts': `export const CLI_NAME = 'mia-tool';
export const CLI_VERSION = '0.1.0-dev';
`,
    'src/tokenize.ts': `export function splitArgs(raw: string): string[] {
  return raw.trim().split(/\\s+/).filter(Boolean);
}
`,
    'src/flags.ts': `export interface ParsedFlags {
  flags: Record<string, string | boolean>;
  positionals: string[];
}

export function parseFlags(argv: string[]): ParsedFlags {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(arg);
    }
  }

  return { flags, positionals };
}
`,
    'src/env.ts': `export function interpolateEnv(
  template: string,
  env: Record<string, string | undefined>,
): string {
  return template.replace(/\\$\\{([A-Za-z0-9_]+)\\}/g, (_m, key: string) => env[key] ?? '');
}
`,
    'src/help.ts': `export interface CommandDef {
  name: string;
  description: string;
}

export function formatHelp(bin: string, commands: CommandDef[]): string {
  const lines = [\`Usage: \${bin} <command>\`, 'Commands:'];
  for (const cmd of commands) {
    lines.push(\`  \${cmd.name}  \${cmd.description}\`);
  }
  return lines.join('\\n');
}
`,
    'src/dispatch.ts': `import { parseFlags, type ParsedFlags } from './flags.js';

export type CommandHandler = (parsed: ParsedFlags) => number;

export class CommandRouter {
  private readonly handlers = new Map<string, CommandHandler>();

  register(name: string, fn: CommandHandler): void {
    this.handlers.set(name, fn);
  }

  run(argv: string[]): number {
    const [cmd, ...rest] = argv;
    if (!cmd) return 1;
    const handler = this.handlers.get(cmd);
    if (!handler) return 1;
    return handler(parseFlags(rest));
  }
}
`,
  },
};

export const CLI_PARSER_TASKS: BenchTask[] = [
  {
    id: 'cli-01',
    repo: 'cli-parser',
    title: 'Bump CLI_VERSION constant cleanly',
    prompt: 'Update CLI_VERSION in src/version.ts to "1.0.0".',
    elaboration: 'Update CLI_VERSION constant to 1.0.0',
    triageProfile: {
      scores: { scope: 0.3, novelty: 0.2, reasoning_depth: 0.2, risk: 0.2, ambiguity: 0.2, context_dependency: 0.2 },
      risk_flags: [],
      confidence: 0.99,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 13200, tokOut: 260, tokCacheRead: 1800, tokCacheWrite: 0, tokThinking: 700, latencyMs: 1680 },
    miaProfile: { tokIn: 1850, tokOut: 110, tokCacheRead: 650, tokCacheWrite: 0, tokThinking: 0, latencyMs: 290 },
    applyPatch: (dir) => replaceInFile(dir, 'src/version.ts', '0.1.0-dev', '1.0.0'),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ CLI_VERSION: string }>(dir, 'src/version.ts');
      assert.equal(mod.CLI_VERSION, '1.0.0');
    },
  },
  {
    id: 'cli-02',
    repo: 'cli-parser',
    title: 'Handle empty input safely in splitArgs',
    prompt: 'Ensure splitArgs handles whitespace-only input returning [] without empty tokens.',
    elaboration: 'Return empty array for whitespace-only strings in splitArgs',
    triageProfile: {
      scores: { scope: 0.6, novelty: 0.4, reasoning_depth: 0.6, risk: 0.3, ambiguity: 0.3, context_dependency: 0.3 },
      risk_flags: [],
      confidence: 0.96,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 13900, tokOut: 310, tokCacheRead: 2000, tokCacheWrite: 0, tokThinking: 820, latencyMs: 1800 },
    miaProfile: { tokIn: 2050, tokOut: 135, tokCacheRead: 850, tokCacheWrite: 0, tokThinking: 0, latencyMs: 330 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/tokenize.ts',
        'return raw.trim().split(/\\s+/).filter(Boolean);',
        'const trimmed = raw.trim();\n  if (!trimmed) return [];\n  return trimmed.split(/\\s+/);',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ splitArgs: (s: string) => string[] }>(dir, 'src/tokenize.ts');
      assert.deepEqual(mod.splitArgs('   \t\n '), []);
      assert.deepEqual(mod.splitArgs('build --prod'), ['build', '--prod']);
    },
  },
  {
    id: 'cli-03',
    repo: 'cli-parser',
    title: 'Support --key=value flag syntax in parseFlags',
    prompt: 'Support inline equals syntax like --mode=mia in src/flags.ts.',
    elaboration: 'Support --key=value flag assignment syntax in parseFlags',
    triageProfile: {
      scores: { scope: 1.1, novelty: 0.8, reasoning_depth: 1.3, risk: 0.7, ambiguity: 0.6, context_dependency: 0.5 },
      risk_flags: [],
      confidence: 0.93,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 15200, tokOut: 410, tokCacheRead: 2300, tokCacheWrite: 0, tokThinking: 1050, latencyMs: 2050 },
    miaProfile: { tokIn: 2950, tokOut: 195, tokCacheRead: 1200, tokCacheWrite: 0, tokThinking: 220, latencyMs: 470 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/flags.ts',
        '    if (arg.startsWith(\'--\')) {\n      const key = arg.slice(2);',
        '    if (arg.startsWith(\'--\') && arg.length > 2) {\n      const eqIdx = arg.indexOf(\'=\');\n      if (eqIdx !== -1) {\n        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);\n        continue;\n      }\n      const key = arg.slice(2);',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ parseFlags: (a: string[]) => { flags: Record<string, unknown> } }>(dir, 'src/flags.ts');
      assert.equal(mod.parseFlags(['--mode=mia', '--verbose']).flags.mode, 'mia');
      assert.equal(mod.parseFlags(['--mode=mia', '--verbose']).flags.verbose, true);
    },
  },
  {
    id: 'cli-04',
    repo: 'cli-parser',
    title: 'Support default fallback syntax ${VAR:-default} in interpolateEnv',
    prompt: 'Extend interpolateEnv in src/env.ts to support ${VAR:-default} when VAR is missing.',
    elaboration: 'Add :-default fallback handling to interpolateEnv',
    triageProfile: {
      scores: { scope: 1.2, novelty: 1.0, reasoning_depth: 1.5, risk: 0.8, ambiguity: 0.7, context_dependency: 0.6 },
      risk_flags: [],
      confidence: 0.91,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 16100, tokOut: 440, tokCacheRead: 2400, tokCacheWrite: 0, tokThinking: 1150, latencyMs: 2180 },
    miaProfile: { tokIn: 3300, tokOut: 215, tokCacheRead: 1400, tokCacheWrite: 0, tokThinking: 300, latencyMs: 530 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/env.ts',
        'return template.replace(/\\$\\{([A-Za-z0-9_]+)\\}/g, (_m, key: string) => env[key] ?? \'\');',
        'return template.replace(/\\$\\{([A-Za-z0-9_]+)(?::-([^}]*))?\\}/g, (_m, key: string, defVal?: string) => env[key] ?? defVal ?? \'\');',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ interpolateEnv: (t: string, e: Record<string, string>) => string }>(dir, 'src/env.ts');
      assert.equal(mod.interpolateEnv('http://127.0.0.1:${PORT:-8787}', {}), 'http://127.0.0.1:8787');
      assert.equal(mod.interpolateEnv('http://127.0.0.1:${PORT:-8787}', { PORT: '9000' }), 'http://127.0.0.1:9000');
    },
  },
  {
    id: 'cli-05',
    repo: 'cli-parser',
    title: 'Align command column padding in formatHelp',
    prompt: 'Pad command names in src/help.ts so descriptions align cleanly in columns.',
    elaboration: 'Align help output descriptions dynamically by max command length',
    triageProfile: {
      scores: { scope: 1.6, novelty: 1.4, reasoning_depth: 1.9, risk: 0.9, ambiguity: 1.0, context_dependency: 1.2 },
      risk_flags: [],
      confidence: 0.90,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 17500, tokOut: 500, tokCacheRead: 2800, tokCacheWrite: 0, tokThinking: 1380, latencyMs: 2450 },
    miaProfile: { tokIn: 4500, tokOut: 320, tokCacheRead: 1850, tokCacheWrite: 0, tokThinking: 520, latencyMs: 820 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/help.ts',
        '  for (const cmd of commands) {\n    lines.push(`  ${cmd.name}  ${cmd.description}`);\n  }',
        '  const width = commands.reduce((m, c) => Math.max(m, c.name.length), 0);\n  for (const cmd of commands) {\n    lines.push(`  ${cmd.name.padEnd(width)}  ${cmd.description}`);\n  }',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ formatHelp: (b: string, c: Array<{ name: string; description: string }>) => string }>(dir, 'src/help.ts');
      const out = mod.formatHelp('mia', [
        { name: 'init', description: 'Setup' },
        { name: 'doctor', description: 'Verify' },
      ]);
      assert.ok(out.includes('  init    Setup'));
      assert.ok(out.includes('  doctor  Verify'));
    },
  },
  {
    id: 'cli-06',
    repo: 'cli-parser',
    title: 'Support double-dash "--" end-of-options sentinel in parseFlags',
    prompt: 'Treat everything after standalone "--" in parseFlags as positional arguments.',
    elaboration: 'Handle "--" end-of-options sentinel in parseFlags',
    triageProfile: {
      scores: { scope: 2.1, novelty: 1.8, reasoning_depth: 2.3, risk: 1.6, ambiguity: 1.1, context_dependency: 1.4 },
      risk_flags: [],
      confidence: 0.89,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 18900, tokOut: 610, tokCacheRead: 3100, tokCacheWrite: 0, tokThinking: 1580, latencyMs: 2720 },
    miaProfile: { tokIn: 5600, tokOut: 410, tokCacheRead: 2400, tokCacheWrite: 0, tokThinking: 720, latencyMs: 1020 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/flags.ts',
        '  for (let i = 0; i < argv.length; i += 1) {\n    const arg = argv[i];',
        '  let literalOnly = false;\n  for (let i = 0; i < argv.length; i += 1) {\n    const arg = argv[i];\n    if (!literalOnly && arg === \'--\') {\n      literalOnly = true;\n      continue;\n    }\n    if (literalOnly) {\n      positionals.push(arg);\n      continue;\n    }',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ parseFlags: (a: string[]) => { flags: Record<string, unknown>; positionals: string[] } }>(dir, 'src/flags.ts');
      const res = mod.parseFlags(['--mode', 'mia', '--', '--raw-arg', '-x']);
      assert.equal(res.flags.mode, 'mia');
      assert.deepEqual(res.positionals, ['--raw-arg', '-x']);
    },
  },
  {
    id: 'cli-07',
    repo: 'cli-parser',
    title: 'Support quoted strings with spaces in splitArgs tokenizer',
    prompt: 'Update splitArgs in src/tokenize.ts to preserve single and double quoted argument strings intact.',
    elaboration: 'Implement quote-aware shell tokenization in splitArgs',
    triageProfile: {
      scores: { scope: 2.5, novelty: 2.4, reasoning_depth: 2.8, risk: 1.9, ambiguity: 1.5, context_dependency: 1.7 },
      risk_flags: [],
      confidence: 0.88,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 20400, tokOut: 680, tokCacheRead: 3500, tokCacheWrite: 0, tokThinking: 1900, latencyMs: 2950 },
    miaProfile: { tokIn: 6800, tokOut: 490, tokCacheRead: 2800, tokCacheWrite: 0, tokThinking: 950, latencyMs: 1240 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/tokenize.ts',
        `export function splitArgs(raw: string): string[] {
  return raw.trim().split(/\\s+/).filter(Boolean);
}`,
        `export function splitArgs(raw: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) {
    tokens.push(cur);
  }
  return tokens;
}`,
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ splitArgs: (s: string) => string[] }>(dir, 'src/tokenize.ts');
      assert.deepEqual(mod.splitArgs('bench --title "my test case" --mode \'mia\''), ['bench', '--title', 'my test case', '--mode', 'mia']);
    },
  },
  {
    id: 'cli-08',
    repo: 'cli-parser',
    title: 'Support global flags before subcommand in CommandRouter',
    prompt: 'Fix CommandRouter.run so global flags like "--config mia.yaml bench --mode mia" dispatch to "bench".',
    elaboration: 'Handle global flags preceding subcommands across flags and dispatch modules',
    triageProfile: {
      scores: { scope: 3.1, novelty: 2.7, reasoning_depth: 3.3, risk: 2.6, ambiguity: 1.7, context_dependency: 3.4 },
      risk_flags: [],
      confidence: 0.91,
      needs_repo_context: true,
    },
    baselineProfile: { tokIn: 23500, tokOut: 820, tokCacheRead: 4200, tokCacheWrite: 0, tokThinking: 2700, latencyMs: 3450 },
    miaProfile: { tokIn: 15500, tokOut: 690, tokCacheRead: 3700, tokCacheWrite: 0, tokThinking: 2200, latencyMs: 2850 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/dispatch.ts',
        `  run(argv: string[]): number {
    const [cmd, ...rest] = argv;
    if (!cmd) return 1;
    const handler = this.handlers.get(cmd);
    if (!handler) return 1;
    return handler(parseFlags(rest));
  }`,
        `  run(argv: string[]): number {
    const parsedAll = parseFlags(argv);
    const [cmd, ...restPos] = parsedAll.positionals;
    if (!cmd) return 1;
    const handler = this.handlers.get(cmd);
    if (!handler) return 1;
    return handler({ flags: parsedAll.flags, positionals: restPos });
  }`,
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        CommandRouter: new () => { register: (n: string, fn: (p: { flags: Record<string, unknown> }) => number) => void; run: (a: string[]) => number };
      }>(dir, 'src/dispatch.ts');
      const router = new mod.CommandRouter();
      let seenMode = '';
      router.register('bench', (p) => {
        seenMode = String(p.flags.mode ?? '');
        return 0;
      });
      assert.equal(router.run(['--config', 'mia.yaml', 'bench', '--mode', 'mia']), 0);
      assert.equal(seenMode, 'mia');
    },
  },
  {
    id: 'cli-09',
    repo: 'cli-parser',
    title: 'Auto-generate help integration inside CommandRouter (--help)',
    prompt: 'Integrate help.ts formatting and version.ts banner into CommandRouter for --help and --version.',
    elaboration: 'Wire formatHelp and CLI_VERSION into CommandRouter across repo',
    triageProfile: {
      scores: { scope: 3.4, novelty: 2.9, reasoning_depth: 3.2, risk: 2.4, ambiguity: 1.8, context_dependency: 3.6 },
      risk_flags: [],
      confidence: 0.90,
      needs_repo_context: true,
    },
    baselineProfile: { tokIn: 24200, tokOut: 860, tokCacheRead: 4400, tokCacheWrite: 0, tokThinking: 2900, latencyMs: 3600 },
    miaProfile: { tokIn: 16200, tokOut: 740, tokCacheRead: 3900, tokCacheWrite: 0, tokThinking: 2400, latencyMs: 3000 },
    applyPatch: (dir) => {
      replaceInFile(
        dir,
        'src/dispatch.ts',
        "import { parseFlags, type ParsedFlags } from './flags.js';",
        "import { parseFlags, type ParsedFlags } from './flags.js';\nimport { formatHelp } from './help.js';\nimport { CLI_NAME, CLI_VERSION } from './version.js';",
      );
      replaceInFile(
        dir,
        'src/dispatch.ts',
        '  register(name: string, fn: CommandHandler): void {\n    this.handlers.set(name, fn);\n  }',
        '  private readonly descriptions = new Map<string, string>();\n\n  register(name: string, fn: CommandHandler, description = \'\'): void {\n    this.handlers.set(name, fn);\n    this.descriptions.set(name, description);\n  }\n\n  renderHelp(): string {\n    return `${CLI_NAME} v${CLI_VERSION}\\n` + formatHelp(CLI_NAME, [...this.descriptions.entries()].map(([name, description]) => ({ name, description })));\n  }',
      );
    },
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        CommandRouter: new () => { register: (n: string, fn: () => number, d?: string) => void; renderHelp: () => string };
      }>(dir, 'src/dispatch.ts');
      const r = new mod.CommandRouter();
      r.register('bench', () => 0, 'Run benchmark');
      const help = r.renderHelp();
      assert.ok(help.includes('mia-tool'));
      assert.ok(help.includes('bench'));
      assert.ok(help.includes('Run benchmark'));
    },
  },
  {
    id: 'cli-10',
    repo: 'cli-parser',
    title: 'Generate bash and zsh completion script from registered subcommands and flags',
    prompt: 'Add src/completion.ts building shell completion scripts using CommandRouter metadata and CLI_NAME.',
    elaboration: 'Implement shell completion script generator across cli-parser modules',
    triageProfile: {
      scores: { scope: 4.2, novelty: 4.0, reasoning_depth: 4.3, risk: 3.4, ambiguity: 2.4, context_dependency: 4.2 },
      risk_flags: [],
      confidence: 0.87,
      needs_repo_context: true,
    },
    baselineProfile: { tokIn: 29800, tokOut: 1320, tokCacheRead: 5200, tokCacheWrite: 0, tokThinking: 4600, latencyMs: 4600 },
    miaProfile: { tokIn: 23400, tokOut: 1180, tokCacheRead: 4800, tokCacheWrite: 0, tokThinking: 4100, latencyMs: 4150 },
    applyPatch: (dir) => {
      fs.writeFileSync(
        path.join(dir, 'src', 'completion.ts'),
        `import { CLI_NAME } from './version.js';

export function buildBashCompletion(commands: string[], flags: string[]): string {
  const words = [...commands, ...flags].join(' ');
  return \`_\${CLI_NAME.replace(/[^A-Za-z0-9_]/g, '_')}_complete() {\\n  COMPREPLY=( \$(compgen -W "\${words}" -- "\\\${COMP_WORDS[COMP_CWORD]}") )\\n}\\ncomplete -F _\${CLI_NAME.replace(/[^A-Za-z0-9_]/g, '_')}_complete \${CLI_NAME}\`;
}
`,
        'utf8',
      );
    },
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ buildBashCompletion: (c: string[], f: string[]) => string }>(dir, 'src/completion.ts');
      const script = mod.buildBashCompletion(['bench', 'doctor'], ['--mode', '--config']);
      assert.ok(script.includes('complete -F'));
      assert.ok(script.includes('bench doctor --mode --config'));
    },
  },
];
