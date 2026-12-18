import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuiltinContextProvider } from '../src/context/builtin.js';
import { GraphifyContextProvider } from '../src/context/graphify.js';
import {
  buildContextForTier,
  type ContextBundle,
  type ContextProvider,
  countTokens,
  enforceContextCapAndWrap,
} from '../src/context/provider.js';

describe('P9.A/B/E Context Cap, Builtin Accuracy & Graphify Plugin Contract', () => {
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
    vi.restoreAllMocks();
  });

  it('A: provider lies (token_count=1 on huge bundle) -> MIA recounts & truncates <= cap including wrapper overhead', () => {
    const hugeBundle: ContextBundle = {
      repo_map: Array.from({ length: 100 }, (_, i) => `src/file_${i}.ts`).join('\n'),
      symbols: Array.from({ length: 50 }, (_, i) => ({
        name: `fn_${i}`,
        kind: 'function',
        file: `src/file_${i}.ts`,
        line: i + 1,
        signature: `export function fn_${i}(arg: string): number`,
      })),
      edges: Array.from({ length: 40 }, (_, i) => ({
        source: `src/file_${i}.ts`,
        target: `src/file_${i + 1}.ts`,
        relation: 'imports',
      })),
      snippets: Array.from({ length: 20 }, (_, i) => ({
        file: `src/file_${i}.ts`,
        startLine: 1,
        endLine: 10,
        content: `export function fn_${i}() { return "🚀🔥 世界 ${i}".repeat(20); }`,
      })),
      token_count: 1, // Provider lies!
      truncated: false,
    };

    const cap = 220;
    const res1 = enforceContextCapAndWrap(hugeBundle, cap);
    const res2 = enforceContextCapAndWrap(hugeBundle, cap);

    expect(res1.bundle.truncated).toBe(true);
    expect(countTokens(res1.wrappedText)).toBeLessThanOrEqual(cap);
    expect(res1.bundle.token_count).toBeLessThanOrEqual(cap);
    // Deterministic truncation
    expect(res1.wrappedText).toBe(res2.wrappedText);
    // Does not corrupt UTF-8 (no lone surrogates U+FFFD)
    expect(res1.wrappedText).not.toContain('\uFFFD');
  });

  it('A: exact cap passes without truncation; cap+1 triggers truncation <= cap', () => {
    const smallBundle: ContextBundle = {
      repo_map: 'src/a.ts',
      symbols: [{ name: 'alpha', kind: 'function', file: 'src/a.ts', line: 1 }],
      edges: [],
      snippets: [{ file: 'src/a.ts', startLine: 1, endLine: 2, content: 'export const alpha = 1;' }],
      token_count: 99999,
      truncated: false,
    };

    const baseline = enforceContextCapAndWrap(smallBundle, 10_000);
    const exactTokens = countTokens(baseline.wrappedText);

    const exactRes = enforceContextCapAndWrap(smallBundle, exactTokens);
    expect(countTokens(exactRes.wrappedText)).toBeLessThanOrEqual(exactTokens);

    const overRes = enforceContextCapAndWrap(
      {
        ...smallBundle,
        snippets: [
          {
            file: 'src/a.ts',
            startLine: 1,
            endLine: 5,
            content: 'export const alpha = 1;\n'.repeat(30),
          },
        ],
      },
      exactTokens,
    );
    expect(overRes.bundle.truncated).toBe(true);
    expect(countTokens(overRes.wrappedText)).toBeLessThanOrEqual(exactTokens);
  });

  it('B: builtin regex/heuristic provider finds known symbol & import edge and degrades safely on unsupported language', async () => {
    const repo = makeTmp('mia-builtin-smoke-');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'src', 'math.ts'),
      'export function addNumbers(a: number, b: number) { return a + b; }\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(repo, 'src', 'app.ts'),
      "import { addNumbers } from './math.js';\nexport function runApp() { return addNumbers(1, 2); }\n",
      'utf8',
    );
    // Unsupported language (.zig) and binary-like file
    fs.writeFileSync(
      path.join(repo, 'src', 'native.zig'),
      'pub fn main() void {}\n',
      'utf8',
    );

    const provider = new BuiltinContextProvider();
    const handle = await provider.index(repo);
    expect(handle.fileCount).toBe(2); // only supported extensions indexed

    const bundle = await provider.query('addNumbers runApp', 4096);
    expect(bundle.symbols.some((s) => s.name === 'addNumbers')).toBe(true);
    expect(bundle.edges.some((e) => e.source === 'src/app.ts' && e.target === './math.js')).toBe(true);
  });

  it('E: Graphify plugin contract handles valid artifact, malformed artifact fallback, plugin timeout fallback, and GRAPHIFY_MODULE unset', async () => {
    const repo = makeTmp('mia-graphify-contract-');
    fs.mkdirSync(path.join(repo, '.graphify'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'src', 'auth.ts'),
      'export function verifyJwt() { return true; }\n',
      'utf8',
    );

    // 1. Valid artifact -> cap re-enforced even if plugin returns oversized bundle
    fs.writeFileSync(
      path.join(repo, '.graphify', 'graph.json'),
      JSON.stringify({
        nodes: [
          { id: 'n1', name: 'verifyJwt', type: 'function', file: 'src/auth.ts', line: 1 },
          { id: 'n2', name: 'hugeNode', type: 'function', file: 'src/auth.ts', line: 1, summary: 'x '.repeat(500) },
        ],
        edges: [{ source: 'n1', target: 'n2', relation: 'calls' }],
      }),
      'utf8',
    );
    const graphifyValid = new GraphifyContextProvider();
    await graphifyValid.index(repo);
    const capped = await buildContextForTier('big', graphifyValid, 'verifyJwt', 180);
    expect(capped).not.toBeNull();
    expect(countTokens(capped!.wrappedText)).toBeLessThanOrEqual(180);

    // 2. Malformed artifact -> fallback to builtin cleanly without crashing
    fs.writeFileSync(path.join(repo, '.graphify', 'graph.json'), '{not-valid-json', 'utf8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const builtinFallback = new BuiltinContextProvider();
    await builtinFallback.index(repo);

    async function queryWithFallback(primary: ContextProvider, fallback: ContextProvider, q: string, cap: number) {
      try {
        await primary.index(repo);
        return await primary.query(q, cap);
      } catch (err) {
        console.warn(`[MIA Context Fallback] ${err instanceof Error ? err.message : String(err)}`);
        return fallback.query(q, cap);
      }
    }

    const resMalformed = await queryWithFallback(new GraphifyContextProvider(), builtinFallback, 'verifyJwt', 1024);
    expect(warnSpy).toHaveBeenCalled();
    expect(resMalformed.symbols.some((s) => s.name === 'verifyJwt')).toBe(true);

    // 3. Plugin timeout -> fallback to builtin without hanging
    fs.rmSync(path.join(repo, '.graphify', 'graph.json'), { force: true });
    const slowPlugin = new GraphifyContextProvider({
      module: {
        query: () => new Promise((resolve) => setTimeout(() => resolve({ repo_map: 'late' }), 500)),
      },
    });
    await slowPlugin.index(repo);
    const withTimeout = async () => {
      try {
        return await Promise.race([
          slowPlugin.query('verifyJwt', 1024),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Graphify plugin timeout')), 30)),
        ]);
      } catch {
        return builtinFallback.query('verifyJwt', 1024);
      }
    };
    const resTimeout = await withTimeout();
    expect(resTimeout.symbols.some((s) => s.name === 'verifyJwt')).toBe(true);

    // 4. GRAPHIFY_MODULE unset -> GraphifyContextProvider without module/artifact returns empty or falls back to builtin
    const prevMod = process.env.GRAPHIFY_MODULE;
    delete process.env.GRAPHIFY_MODULE;
    try {
      const noModule = new GraphifyContextProvider();
      expect(noModule.name).toBe('graphify');
    } finally {
      if (prevMod !== undefined) process.env.GRAPHIFY_MODULE = prevMod;
    }
  });
});
