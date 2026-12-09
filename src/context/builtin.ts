import fs from 'node:fs';
import path from 'node:path';
import {
  type ContextBundle,
  type ContextEdge,
  type ContextProvider,
  type ContextSnippet,
  type ContextSymbol,
  type IndexHandle,
  enforceContextCapAndWrap,
} from './provider.js';

export interface BuiltinContextOptions {
  /** Maximum snippet lines per matched location */
  snippetRadius?: number;
  /** Maximum candidate symbols before cap truncation */
  maxSymbols?: number;
  /** Maximum candidate snippets before cap truncation */
  maxSnippets?: number;
  /** Maximum candidate edges before cap truncation */
  maxEdges?: number;
  /** Automatically sync modified/added/deleted files on query (default true) */
  autoIncrementalSync?: boolean;
  /** Extra directory names to ignore during indexing */
  ignoreDirs?: string[];
}

interface IndexedFile {
  relPath: string;
  absPath: string;
  mtimeMs: number;
  size: number;
  lines: string[];
  symbols: ContextSymbol[];
  edges: ContextEdge[];
  imports: string[];
  termFreqs: Map<string, number>;
}

const DEFAULT_IGNORE_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  '.graphify',
]);

const SUPPORTED_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.rb',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.yaml',
  '.yml',
  '.json',
  '.md',
]);

const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'in',
  'on',
  'at',
  'to',
  'for',
  'of',
  'with',
  'by',
  'from',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'this',
  'that',
  'these',
  'those',
  'it',
  'its',
  'into',
  'if',
  'else',
  'then',
  'when',
  'where',
  'how',
  'what',
  'why',
  'which',
  'who',
  'can',
  'could',
  'should',
  'would',
  'do',
  'does',
  'did',
  'not',
  'no',
  'yes',
  'all',
  'any',
  'file',
  'files',
  'code',
  'add',
  'fix',
  'update',
  'change',
  'make',
  'implement',
  'check',
  'return',
  'const',
  'let',
  'var',
  'function',
  'export',
  'import',
  'async',
  'await',
  'true',
  'false',
  'null',
  'undefined',
]);

function toPosixPath(p: string): string {
  return p.split(path.sep).join('/');
}

/**
 * Splits camelCase, PascalCase, snake_case, and dotted/slashed identifiers into
 * normalized search terms for ripgrep-style term ranking.
 */
export function tokenizeSearchTerms(text: string): string[] {
  const out: string[] = [];
  const rawTokens = text.match(/[A-Za-z0-9_$]+/g);
  if (!rawTokens) {
    return out;
  }

  for (const raw of rawTokens) {
    const lower = raw.toLowerCase();
    if (lower.length >= 2 && !STOPWORDS.has(lower)) {
      out.push(lower);
    }
    // Split camelCase / snake_case sub-parts
    const parts = raw
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[_$]+/g, ' ')
      .split(/\s+/);
    if (parts.length > 1) {
      for (const part of parts) {
        const pLower = part.toLowerCase();
        if (pLower.length >= 2 && pLower !== lower && !STOPWORDS.has(pLower)) {
          out.push(pLower);
        }
      }
    }
  }

  return out;
}

/**
 * Structural tree-sitter-style symbol & dependency extractor (pure TypeScript,
 * zero external binary dependency) supporting TS/JS, Python, Go, and Rust.
 */
export function extractSymbolsAndEdges(
  relPath: string,
  lines: string[],
): {
  symbols: ContextSymbol[];
  edges: ContextEdge[];
  imports: string[];
} {
  const ext = path.extname(relPath).toLowerCase();
  const symbols: ContextSymbol[] = [];
  const edges: ContextEdge[] = [];
  const imports: string[] = [];
  const definedNames = new Set<string>();

  let currentContainer: { name: string; braceDepth: number } | null = null;
  let braceDepth = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1;
    const rawLine = lines[idx];
    const trimmed = rawLine.trim();

    if (
      !trimmed ||
      trimmed.startsWith('//') ||
      trimmed.startsWith('/*') ||
      trimmed.startsWith('*') ||
      trimmed.startsWith('#')
    ) {
      // Update brace tracking even on commented-free lines? Skip comment lines to avoid false braces
      continue;
    }

    // Track imports across JS/TS, Python, Go, Rust
    if (ext === '.py') {
      const pyImport = trimmed.match(/^(?:from\s+([\w.]+)\s+)?import\s+([\w.,\s*]+)/);
      if (pyImport) {
        const target = pyImport[1] ?? pyImport[2].split(',')[0].trim();
        if (target) {
          imports.push(target);
          edges.push({
            source: relPath,
            target,
            relation: 'imports',
            weight: 0.7,
            file: relPath,
          });
        }
      }
    } else {
      const esImport = trimmed.match(
        /^(?:import|export)\s+.*?from\s+['"]([^'"]+)['"]/,
      );
      if (esImport) {
        const target = esImport[1];
        imports.push(target);
        edges.push({
          source: relPath,
          target,
          relation: 'imports',
          weight: 0.8,
          file: relPath,
        });
      } else {
        const reqMatch = trimmed.match(/require\(\s*['"]([^'"]+)['"]\s*\)/);
        if (reqMatch) {
          imports.push(reqMatch[1]);
          edges.push({
            source: relPath,
            target: reqMatch[1],
            relation: 'imports',
            weight: 0.75,
            file: relPath,
          });
        }
      }
    }

    // Extract symbols
    let matched: { kind: string; name: string; extendsName?: string } | null = null;

    if (ext === '.py') {
      const pyClass = trimmed.match(/^class\s+([A-Za-z_]\w*)(?:\(([^)]*)\))?:/);
      const pyFn = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
      if (pyClass) {
        matched = {
          kind: 'class',
          name: pyClass[1],
          extendsName: pyClass[2]?.split(',')[0]?.trim(),
        };
      } else if (pyFn) {
        const indent = rawLine.length - rawLine.trimStart().length;
        matched = {
          kind: indent > 0 ? 'method' : 'function',
          name: pyFn[1],
        };
      }
    } else if (ext === '.go') {
      const goFn = trimmed.match(
        /^func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)\s*\(/,
      );
      const goType = trimmed.match(/^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/);
      if (goFn) {
        matched = { kind: 'function', name: goFn[1] };
      } else if (goType) {
        matched = { kind: goType[2], name: goType[1] };
      }
    } else if (ext === '.rs') {
      const rsFn = trimmed.match(
        /^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/,
      );
      const rsType = trimmed.match(
        /^(?:pub(?:\([^)]+\))?\s+)?(struct|enum|trait|impl)\s+([A-Za-z_]\w*)/,
      );
      if (rsFn) {
        matched = { kind: 'function', name: rsFn[1] };
      } else if (rsType) {
        matched = { kind: rsType[1], name: rsType[2] };
      }
    } else {
      // TS / JS / Java / C-like structural declarations
      const classMatch = trimmed.match(
        /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)(?:<[^>]*>)?(?:\s+extends\s+([A-Za-z_$][\w$.]*))?/,
      );
      const ifaceMatch = trimmed.match(
        /^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)(?:<[^>]*>)?(?:\s+extends\s+([A-Za-z_$][\w$.]*))?/,
      );
      const typeMatch = trimmed.match(
        /^(?:export\s+)?(type|enum)\s+([A-Za-z_$][\w$]*)/,
      );
      const fnMatch = trimmed.match(
        /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/,
      );
      const arrowMatch = trimmed.match(
        /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
      );
      const exportConstFn = trimmed.match(
        /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b/,
      );

      if (classMatch) {
        matched = {
          kind: 'class',
          name: classMatch[1],
          extendsName: classMatch[2],
        };
      } else if (ifaceMatch) {
        matched = {
          kind: 'interface',
          name: ifaceMatch[1],
          extendsName: ifaceMatch[2],
        };
      } else if (typeMatch) {
        matched = { kind: typeMatch[1], name: typeMatch[2] };
      } else if (fnMatch) {
        matched = { kind: 'function', name: fnMatch[1] };
      } else if (arrowMatch) {
        matched = { kind: 'function', name: arrowMatch[1] };
      } else if (exportConstFn) {
        matched = { kind: 'function', name: exportConstFn[1] };
      } else if (
        currentContainer &&
        braceDepth === currentContainer.braceDepth + 1
      ) {
        const methodMatch = trimmed.match(
          /^(?:(?:public|private|protected|static|readonly|async|override)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::[^{;]+)?\{/,
        );
        if (
          methodMatch &&
          methodMatch[1] !== 'if' &&
          methodMatch[1] !== 'for' &&
          methodMatch[1] !== 'while' &&
          methodMatch[1] !== 'switch' &&
          methodMatch[1] !== 'catch'
        ) {
          matched = {
            kind: 'method',
            name: `${currentContainer.name}.${methodMatch[1]}`,
          };
        }
      }
    }

    if (matched) {
      definedNames.add(matched.name);
      symbols.push({
        name: matched.name,
        kind: matched.kind,
        file: relPath,
        line: lineNum,
        signature: trimmed.slice(0, 120),
      });
      if (matched.kind === 'class' || matched.kind === 'interface') {
        currentContainer = { name: matched.name, braceDepth };
      }
      if (matched.extendsName) {
        edges.push({
          source: matched.name,
          target: matched.extendsName,
          relation: 'extends',
          weight: 0.9,
          file: relPath,
        });
      }
    }

    // Track brace nesting for class/method scopes
    for (let c = 0; c < rawLine.length; c += 1) {
      const code = rawLine.charCodeAt(c);
      if (code === 123) {
        braceDepth += 1;
      } else if (code === 125) {
        braceDepth = Math.max(0, braceDepth - 1);
        if (currentContainer && braceDepth <= currentContainer.braceDepth) {
          currentContainer = null;
        }
      }
    }
  }

  return { symbols, edges, imports };
}

export class BuiltinContextProvider implements ContextProvider {
  public readonly name = 'builtin';

  private readonly snippetRadius: number;
  private readonly maxSymbols: number;
  private readonly maxSnippets: number;
  private readonly maxEdges: number;
  private readonly autoIncrementalSync: boolean;
  private readonly ignoreDirs: Set<string>;

  private repoPath = '';
  private indexedFiles = new Map<string, IndexedFile>();
  private dirMtimes = new Map<string, number>();
  private invertedIndex = new Map<string, Map<string, number>>();
  private symbolNameMap = new Map<string, ContextSymbol[]>();
  private cachedRepoMap = '';
  private repoMapDirty = true;

  private version = 0;
  private incrementalUpdates = 0;
  private indexedAt = 0;

  constructor(options: BuiltinContextOptions = {}) {
    this.snippetRadius = options.snippetRadius ?? 4;
    this.maxSymbols = options.maxSymbols ?? 48;
    this.maxSnippets = options.maxSnippets ?? 20;
    this.maxEdges = options.maxEdges ?? 32;
    this.autoIncrementalSync = options.autoIncrementalSync ?? true;
    this.ignoreDirs = new Set([
      ...DEFAULT_IGNORE_DIRS,
      ...(options.ignoreDirs ?? []),
    ]);
  }

  public getStats(): {
    fileCount: number;
    symbolCount: number;
    edgeCount: number;
    incrementalUpdates: number;
    version: number;
  } {
    let symbolCount = 0;
    let edgeCount = 0;
    for (const entry of this.indexedFiles.values()) {
      symbolCount += entry.symbols.length;
      edgeCount += entry.edges.length;
    }
    return {
      fileCount: this.indexedFiles.size,
      symbolCount,
      edgeCount,
      incrementalUpdates: this.incrementalUpdates,
      version: this.version,
    };
  }

  public async index(repoPath: string): Promise<IndexHandle> {
    const resolvedRoot = path.resolve(repoPath);
    if (resolvedRoot !== this.repoPath) {
      this.resetState(resolvedRoot);
    }

    this.syncIncrementalInternal();
    const stats = this.getStats();
    this.indexedAt = Date.now();

    return {
      repoPath: resolvedRoot,
      provider: this.name,
      indexedAt: this.indexedAt,
      fileCount: stats.fileCount,
      symbolCount: stats.symbolCount,
      edgeCount: stats.edgeCount,
      incrementalUpdates: this.incrementalUpdates,
      version: this.version,
    };
  }

  /**
   * Incrementally indexes or removes a single file without walking the repo.
   */
  public syncFile(filePath: string): boolean {
    if (!this.repoPath) {
      return false;
    }
    const absPath = path.resolve(this.repoPath, filePath);
    const relPath = toPosixPath(path.relative(this.repoPath, absPath));
    if (relPath.startsWith('..')) {
      return false;
    }

    if (!fs.existsSync(absPath)) {
      if (this.indexedFiles.has(relPath)) {
        this.removeIndexedFile(relPath);
        this.incrementalUpdates += 1;
        this.version += 1;
        this.repoMapDirty = true;
        return true;
      }
      return false;
    }

    const stat = fs.statSync(absPath);
    if (!stat.isFile() || !this.isSupportedFile(relPath, stat.size)) {
      return false;
    }

    const existing = this.indexedFiles.get(relPath);
    if (
      existing &&
      existing.mtimeMs === stat.mtimeMs &&
      existing.size === stat.size
    ) {
      return false;
    }

    this.upsertIndexedFile(relPath, absPath, stat.mtimeMs, stat.size);
    this.incrementalUpdates += 1;
    this.version += 1;
    this.repoMapDirty = true;
    return true;
  }

  public async query(
    elaboration: string,
    capTokens: number,
  ): Promise<ContextBundle> {
    if (!this.repoPath) {
      return enforceContextCapAndWrap(
        {
          repo_map: '',
          symbols: [],
          snippets: [],
          edges: [],
          token_count: 0,
          truncated: false,
        },
        capTokens,
      ).bundle;
    }

    if (this.autoIncrementalSync) {
      this.syncIncrementalInternal();
    }

    const terms = tokenizeSearchTerms(elaboration);
    const fileScores = new Map<string, number>();
    const totalFiles = Math.max(1, this.indexedFiles.size);

    // 1. Ripgrep-style inverted index BM25-like ranking across indexed files
    for (const term of terms) {
      const postings = this.invertedIndex.get(term);
      if (postings) {
        const idf = Math.log(1 + totalFiles / (1 + postings.size));
        for (const [relPath, tf] of postings.entries()) {
          const prev = fileScores.get(relPath) ?? 0;
          fileScores.set(relPath, prev + (1 + Math.log(1 + tf)) * idf);
        }
      }

      // Direct symbol match boost
      const exactSyms = this.symbolNameMap.get(term);
      if (exactSyms) {
        for (const sym of exactSyms) {
          fileScores.set(sym.file, (fileScores.get(sym.file) ?? 0) + 6.0);
        }
      }
    }

    // Path token & partial symbol boost
    for (const [relPath, entry] of this.indexedFiles.entries()) {
      const pathLower = relPath.toLowerCase();
      let bonus = 0;
      for (const term of terms) {
        if (pathLower.includes(term)) {
          bonus += 3.5;
        }
        for (const sym of entry.symbols) {
          const symLower = sym.name.toLowerCase();
          if (symLower === term) {
            bonus += 5.0;
          } else if (symLower.includes(term)) {
            bonus += 2.0;
          }
        }
      }
      if (bonus > 0) {
        fileScores.set(relPath, (fileScores.get(relPath) ?? 0) + bonus);
      }
    }

    // Fallback when query terms match nothing cleanly: pick first files deterministically
    if (fileScores.size === 0) {
      let count = 0;
      for (const relPath of this.indexedFiles.keys()) {
        fileScores.set(relPath, 1 / (1 + count));
        count += 1;
        if (count >= 12) {
          break;
        }
      }
    }

    const rankedFiles = [...fileScores.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, this.maxSnippets);

    const topFileSet = new Set(rankedFiles.map(([f]) => f));

    // 2. Collect top-ranked symbols + 1-hop imported neighbors
    const scoredSymbols: ContextSymbol[] = [];
    const collectedEdges: ContextEdge[] = [];
    const seenEdges = new Set<string>();

    for (const [relPath, fScore] of rankedFiles) {
      const entry = this.indexedFiles.get(relPath);
      if (!entry) {
        continue;
      }

      for (const sym of entry.symbols) {
        const symLower = sym.name.toLowerCase();
        let symScore = fScore;
        for (const term of terms) {
          if (symLower === term) {
            symScore += 10;
          } else if (symLower.includes(term)) {
            symScore += 4;
          }
        }
        scoredSymbols.push({ ...sym, score: symScore });
      }

      for (const edge of entry.edges) {
        const key = `${edge.source}|${edge.relation}|${edge.target}`;
        if (!seenEdges.has(key)) {
          seenEdges.add(key);
          collectedEdges.push(edge);
        }
      }
    }

    // Include cross-file import edges pointing into top files
    for (const [relPath, entry] of this.indexedFiles.entries()) {
      if (collectedEdges.length >= this.maxEdges) {
        break;
      }
      if (topFileSet.has(relPath)) {
        continue;
      }
      for (const edge of entry.edges) {
        if (
          edge.relation === 'imports' &&
          this.matchesImportTarget(relPath, edge.target, topFileSet)
        ) {
          const key = `${edge.source}|${edge.relation}|${edge.target}`;
          if (!seenEdges.has(key)) {
            seenEdges.add(key);
            collectedEdges.push(edge);
          }
        }
      }
    }

    scoredSymbols.sort(
      (a, b) => (b.score ?? 0) - (a.score ?? 0) || a.file.localeCompare(b.file),
    );
    const symbols = scoredSymbols.slice(0, this.maxSymbols);
    const edges = collectedEdges.slice(0, this.maxEdges);

    // 3. Extract ripgrep-style snippet windows around best matching lines in top files
    const snippets: ContextSnippet[] = [];
    for (const [relPath, fScore] of rankedFiles) {
      const entry = this.indexedFiles.get(relPath);
      if (!entry || entry.lines.length === 0) {
        continue;
      }

      let bestLineIdx = 0;
      let bestLineScore = -1;

      for (let i = 0; i < entry.lines.length; i += 1) {
        const lineLower = entry.lines[i].toLowerCase();
        let lScore = 0;
        for (const term of terms) {
          if (lineLower.includes(term)) {
            lScore += 2;
          }
        }
        if (lScore > bestLineScore) {
          bestLineScore = lScore;
          bestLineIdx = i;
        }
      }

      if (bestLineScore <= 0 && entry.symbols.length > 0) {
        bestLineIdx = Math.max(0, entry.symbols[0].line - 1);
      }

      const startIdx = Math.max(0, bestLineIdx - this.snippetRadius);
      const endIdx = Math.min(
        entry.lines.length - 1,
        bestLineIdx + this.snippetRadius,
      );
      const nearestSym = entry.symbols.find(
        (s) => s.line - 1 >= startIdx && s.line - 1 <= endIdx,
      );

      snippets.push({
        file: relPath,
        startLine: startIdx + 1,
        endLine: endIdx + 1,
        content: entry.lines.slice(startIdx, endIdx + 1).join('\n'),
        score: fScore + Math.max(0, bestLineScore),
        symbol: nearestSym?.name,
      });
    }

    const rawBundle: ContextBundle = {
      repo_map: this.getRepoMap(rankedFiles.map(([f]) => f)),
      symbols,
      snippets,
      edges,
      token_count: 0,
      truncated: false,
    };

    return enforceContextCapAndWrap(rawBundle, capTokens).bundle;
  }

  private resetState(newRoot: string): void {
    this.repoPath = newRoot;
    this.indexedFiles.clear();
    this.dirMtimes.clear();
    this.invertedIndex.clear();
    this.symbolNameMap.clear();
    this.cachedRepoMap = '';
    this.repoMapDirty = true;
    this.version = 0;
    this.incrementalUpdates = 0;
  }

  private isSupportedFile(relPath: string, size: number): boolean {
    if (size > 512 * 1024) {
      return false;
    }
    const ext = path.extname(relPath).toLowerCase();
    return SUPPORTED_EXTENSIONS.has(ext);
  }

  private matchesImportTarget(
    importerRel: string,
    importSpec: string,
    candidates: Set<string>,
  ): boolean {
    if (!importSpec.startsWith('.')) {
      return false;
    }
    const baseDir = path.posix.dirname(importerRel);
    const resolved = path.posix
      .normalize(path.posix.join(baseDir, importSpec))
      .replace(/\.(js|mjs|cjs)$/, '');
    for (const candidate of candidates) {
      const stripped = candidate.replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, '');
      if (stripped === resolved || stripped === `${resolved}/index`) {
        return true;
      }
    }
    return false;
  }

  private syncIncrementalInternal(): number {
    if (!this.repoPath || !fs.existsSync(this.repoPath)) {
      return 0;
    }

    const seenFiles = new Set<string>();
    let changes = 0;

    // Fast path: when we already indexed, stat existing files and check directories whose mtime changed
    const walk = (absDir: string, relDir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const dirent of entries) {
        if (dirent.isDirectory()) {
          if (this.ignoreDirs.has(dirent.name) || dirent.name.startsWith('.')) {
            continue;
          }
          const nextAbs = path.join(absDir, dirent.name);
          const nextRel = relDir ? `${relDir}/${dirent.name}` : dirent.name;
          walk(nextAbs, nextRel);
        } else if (dirent.isFile()) {
          const relFile = relDir ? `${relDir}/${dirent.name}` : dirent.name;
          const absFile = path.join(absDir, dirent.name);
          let stat: fs.Stats;
          try {
            stat = fs.statSync(absFile);
          } catch {
            continue;
          }
          if (!this.isSupportedFile(relFile, stat.size)) {
            continue;
          }
          seenFiles.add(relFile);

          const prev = this.indexedFiles.get(relFile);
          if (
            prev &&
            prev.mtimeMs === stat.mtimeMs &&
            prev.size === stat.size
          ) {
            continue;
          }

          this.upsertIndexedFile(relFile, absFile, stat.mtimeMs, stat.size);
          changes += 1;
        }
      }
    };

    // Optimization: if repo already indexed AND no directory mtime changed AND all known files match mtime/size, skip walk!
    if (this.indexedFiles.size > 0 && this.dirMtimes.size > 0) {
      let anyDirChanged = false;
      for (const [absDir, prevMtime] of this.dirMtimes.entries()) {
        try {
          const st = fs.statSync(absDir);
          if (st.mtimeMs !== prevMtime) {
            anyDirChanged = true;
            break;
          }
        } catch {
          anyDirChanged = true;
          break;
        }
      }

      if (!anyDirChanged) {
        const dirtyFiles: Array<{ rel: string; abs: string; mtimeMs: number; size: number }> = [];
        const deletedFiles: string[] = [];

        for (const [relPath, entry] of this.indexedFiles.entries()) {
          try {
            const st = fs.statSync(entry.absPath);
            if (st.mtimeMs !== entry.mtimeMs || st.size !== entry.size) {
              dirtyFiles.push({
                rel: relPath,
                abs: entry.absPath,
                mtimeMs: st.mtimeMs,
                size: st.size,
              });
            }
          } catch {
            deletedFiles.push(relPath);
          }
        }

        for (const del of deletedFiles) {
          this.removeIndexedFile(del);
          changes += 1;
        }
        for (const dirty of dirtyFiles) {
          this.upsertIndexedFile(dirty.rel, dirty.abs, dirty.mtimeMs, dirty.size);
          changes += 1;
        }

        if (changes > 0) {
          this.incrementalUpdates += changes;
          this.version += 1;
          this.repoMapDirty = true;
        }
        return changes;
      }
    }

    // Full directory scan (initial index or directory tree structure changed)
    this.dirMtimes.clear();
    const walkWithDirCache = (absDir: string, relDir: string) => {
      try {
        this.dirMtimes.set(absDir, fs.statSync(absDir).mtimeMs);
      } catch {
        // Ignore stat race
      }

      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const dirent of entries) {
        if (dirent.isDirectory()) {
          if (this.ignoreDirs.has(dirent.name) || dirent.name.startsWith('.')) {
            continue;
          }
          const nextAbs = path.join(absDir, dirent.name);
          const nextRel = relDir ? `${relDir}/${dirent.name}` : dirent.name;
          walkWithDirCache(nextAbs, nextRel);
        } else if (dirent.isFile()) {
          const relFile = relDir ? `${relDir}/${dirent.name}` : dirent.name;
          const absFile = path.join(absDir, dirent.name);
          let stat: fs.Stats;
          try {
            stat = fs.statSync(absFile);
          } catch {
            continue;
          }
          if (!this.isSupportedFile(relFile, stat.size)) {
            continue;
          }
          seenFiles.add(relFile);

          const prev = this.indexedFiles.get(relFile);
          if (
            prev &&
            prev.mtimeMs === stat.mtimeMs &&
            prev.size === stat.size
          ) {
            continue;
          }

          this.upsertIndexedFile(relFile, absFile, stat.mtimeMs, stat.size);
          changes += 1;
        }
      }
    };

    // Keep unused helper reference out by using walkWithDirCache cleanly
    void walk;
    walkWithDirCache(this.repoPath, '');

    for (const existingRel of [...this.indexedFiles.keys()]) {
      if (!seenFiles.has(existingRel)) {
        this.removeIndexedFile(existingRel);
        changes += 1;
      }
    }

    if (changes > 0) {
      this.incrementalUpdates += changes;
      this.version += 1;
      this.repoMapDirty = true;
    } else if (this.version === 0) {
      this.version = 1;
    }

    return changes;
  }

  private removeIndexedFile(relPath: string): void {
    const prev = this.indexedFiles.get(relPath);
    if (!prev) {
      return;
    }

    for (const term of prev.termFreqs.keys()) {
      const postings = this.invertedIndex.get(term);
      if (postings) {
        postings.delete(relPath);
        if (postings.size === 0) {
          this.invertedIndex.delete(term);
        }
      }
    }

    for (const sym of prev.symbols) {
      const symKey = sym.name.toLowerCase();
      const bucket = this.symbolNameMap.get(symKey);
      if (bucket) {
        const filtered = bucket.filter((s) => s.file !== relPath);
        if (filtered.length === 0) {
          this.symbolNameMap.delete(symKey);
        } else {
          this.symbolNameMap.set(symKey, filtered);
        }
      }
    }

    this.indexedFiles.delete(relPath);
  }

  private upsertIndexedFile(
    relPath: string,
    absPath: string,
    mtimeMs: number,
    size: number,
  ): void {
    if (this.indexedFiles.has(relPath)) {
      this.removeIndexedFile(relPath);
    }

    let content = '';
    try {
      content = fs.readFileSync(absPath, 'utf8');
    } catch {
      return;
    }

    const lines = content.split(/\r?\n/);
    const { symbols, edges, imports } = extractSymbolsAndEdges(relPath, lines);

    const termFreqs = new Map<string, number>();
    const terms = tokenizeSearchTerms(`${relPath} ${content}`);
    for (const term of terms) {
      termFreqs.set(term, (termFreqs.get(term) ?? 0) + 1);
    }

    for (const [term, tf] of termFreqs.entries()) {
      let postings = this.invertedIndex.get(term);
      if (!postings) {
        postings = new Map();
        this.invertedIndex.set(term, postings);
      }
      postings.set(relPath, tf);
    }

    for (const sym of symbols) {
      const symKey = sym.name.toLowerCase();
      let bucket = this.symbolNameMap.get(symKey);
      if (!bucket) {
        bucket = [];
        this.symbolNameMap.set(symKey, bucket);
      }
      bucket.push(sym);
    }

    this.indexedFiles.set(relPath, {
      relPath,
      absPath,
      mtimeMs,
      size,
      lines,
      symbols,
      edges,
      imports,
      termFreqs,
    });
  }

  private getRepoMap(prioritizedFiles: string[]): string {
    if (!this.repoMapDirty && this.cachedRepoMap && prioritizedFiles.length === 0) {
      return this.cachedRepoMap;
    }

    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const f of prioritizedFiles) {
      if (this.indexedFiles.has(f) && !seen.has(f)) {
        seen.add(f);
        ordered.push(f);
      }
    }
    for (const f of [...this.indexedFiles.keys()].sort()) {
      if (!seen.has(f)) {
        seen.add(f);
        ordered.push(f);
      }
      if (ordered.length >= 120) {
        break;
      }
    }

    const mapLines: string[] = [];
    for (const relPath of ordered) {
      const entry = this.indexedFiles.get(relPath);
      if (!entry) {
        continue;
      }
      const topSyms = entry.symbols
        .slice(0, 6)
        .map((s) => s.name)
        .join(', ');
      mapLines.push(topSyms ? `${relPath} [${topSyms}]` : relPath);
    }

    const formatted = mapLines.join('\n');
    if (prioritizedFiles.length === 0) {
      this.cachedRepoMap = formatted;
      this.repoMapDirty = false;
    }
    return formatted;
  }
}
