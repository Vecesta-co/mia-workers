import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tokenizeSearchTerms } from './builtin.js';
import {
  type ContextBundle,
  type ContextEdge,
  type ContextProvider,
  type ContextSnippet,
  type ContextSymbol,
  type IndexHandle,
  enforceContextCapAndWrap,
} from './provider.js';

export interface GraphifyArtifactNode {
  id: string;
  label?: string;
  name?: string;
  type?: string;
  kind?: string;
  file?: string;
  source_file?: string;
  path?: string;
  line?: number;
  start_line?: number;
  end_line?: number;
  signature?: string;
  summary?: string;
  community?: string | number;
}

export interface GraphifyArtifactEdge {
  source?: string;
  from?: string;
  target?: string;
  to?: string;
  relation?: string;
  label?: string;
  type?: string;
  kind?: string;
  weight?: number;
  file?: string;
}

export interface GraphifyArtifact {
  repo_map?: string;
  nodes?: GraphifyArtifactNode[];
  links?: GraphifyArtifactEdge[];
  edges?: GraphifyArtifactEdge[];
  communities?: Array<{
    id?: string | number;
    label?: string;
    summary?: string;
    nodes?: string[];
  }>;
  symbols?: ContextSymbol[];
  snippets?: ContextSnippet[];
}

export interface GraphifyModuleApi {
  index?: (
    repoPath: string,
    options?: { changedFiles?: string[]; artifactPath?: string },
  ) => Promise<unknown> | unknown;
  build?: (repoPath: string) => Promise<unknown> | unknown;
  query?: (
    elaboration: string,
    options?: { repoPath?: string; capTokens?: number; artifactPath?: string },
  ) => Promise<Partial<ContextBundle> | GraphifyArtifact | null | undefined>
    | Partial<ContextBundle>
    | GraphifyArtifact
    | null
    | undefined;
}

export interface GraphifyContextOptions {
  /** Direct Node/TS module object (or factory result) exposing index/query */
  module?: GraphifyModuleApi;
  /** Package name or file path to dynamically import (defaults to GRAPHIFY_MODULE env) */
  modulePath?: string;
  /** Path to Graphify graph.json artifact (absolute or relative to repoPath) */
  artifactPath?: string;
  /** Optional path to GRAPH_REPORT.md / repo map file on disk */
  reportPath?: string;
  /** Snippet line radius when reading code snippets from matched node files */
  snippetRadius?: number;
  /** Automatically reload artifact / notify module when files change on disk */
  autoIncrementalSync?: boolean;
}

const DEFAULT_ARTIFACT_CANDIDATES = [
  '.graphify/graph.json',
  'graphify-out/graph.json',
  '.graphify/graphify.json',
  'graph.json',
];

const DEFAULT_REPORT_CANDIDATES = [
  '.graphify/GRAPH_REPORT.md',
  'graphify-out/GRAPH_REPORT.md',
  'GRAPH_REPORT.md',
];

interface NormalizedGraphNode {
  id: string;
  name: string;
  kind: string;
  file: string;
  line: number;
  endLine?: number;
  signature?: string;
  summary?: string;
  searchTerms: string[];
}

export class GraphifyContextProvider implements ContextProvider {
  public readonly name = 'graphify';

  private readonly snippetRadius: number;
  private readonly autoIncrementalSync: boolean;
  private readonly configuredModulePath?: string;
  private readonly configuredArtifactPath?: string;
  private readonly configuredReportPath?: string;

  private graphifyModule: GraphifyModuleApi | null;
  private moduleLoaded = false;

  private repoPath = '';
  private resolvedArtifactPath: string | null = null;
  private artifactMtimeMs = -1;
  private artifactSize = -1;

  private nodes: NormalizedGraphNode[] = [];
  private nodeById = new Map<string, NormalizedGraphNode>();
  private edges: ContextEdge[] = [];
  private edgesByNode = new Map<string, ContextEdge[]>();
  private artifactRepoMap = '';
  private presetSnippets: ContextSnippet[] = [];
  private fileLinesCache = new Map<
    string,
    { mtimeMs: number; size: number; lines: string[] }
  >();
  private trackedSourceMtimes = new Map<string, { mtimeMs: number; size: number }>();

  private version = 0;
  private incrementalUpdates = 0;
  private indexedAt = 0;

  constructor(options: GraphifyContextOptions = {}) {
    this.graphifyModule = options.module ?? null;
    this.moduleLoaded = Boolean(options.module);
    this.configuredModulePath =
      options.modulePath ?? process.env.GRAPHIFY_MODULE?.trim() ?? undefined;
    this.configuredArtifactPath = options.artifactPath;
    this.configuredReportPath = options.reportPath;
    this.snippetRadius = options.snippetRadius ?? 4;
    this.autoIncrementalSync = options.autoIncrementalSync ?? true;
  }

  public async index(repoPath: string): Promise<IndexHandle> {
    const resolvedRoot = path.resolve(repoPath);
    if (resolvedRoot !== this.repoPath) {
      this.resetState(resolvedRoot);
    }

    await this.ensureModuleLoaded();
    const changedSources = this.detectChangedSourceFiles();

    if (this.graphifyModule) {
      const targetArtifact =
        this.resolveArtifactFilePath() ??
        path.join(resolvedRoot, '.graphify', 'graph.json');
      if (typeof this.graphifyModule.index === 'function') {
        await this.graphifyModule.index(resolvedRoot, {
          changedFiles: changedSources,
          artifactPath: targetArtifact,
        });
      } else if (typeof this.graphifyModule.build === 'function') {
        await this.graphifyModule.build(resolvedRoot);
      }
    }

    const reloaded = this.loadArtifactFromDiskIfChanged();
    if (changedSources.length > 0 && !reloaded) {
      this.incrementalUpdates += changedSources.length;
      this.version += 1;
    }

    this.indexedAt = Date.now();
    return {
      repoPath: resolvedRoot,
      provider: this.name,
      indexedAt: this.indexedAt,
      fileCount: this.countReferencedFiles(),
      symbolCount: this.nodes.length,
      edgeCount: this.edges.length,
      incrementalUpdates: this.incrementalUpdates,
      version: Math.max(1, this.version),
    };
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

    await this.ensureModuleLoaded();

    if (this.autoIncrementalSync) {
      const changed = this.detectChangedSourceFiles();
      if (changed.length > 0 && this.graphifyModule?.index) {
        await this.graphifyModule.index(this.repoPath, {
          changedFiles: changed,
          artifactPath: this.resolveArtifactFilePath() ?? undefined,
        });
      }
      this.loadArtifactFromDiskIfChanged();
    }

    // If Graphify Node/TS module provides a direct query() hook, combine or wrap its output
    if (this.graphifyModule && typeof this.graphifyModule.query === 'function') {
      const moduleResult = await this.graphifyModule.query(elaboration, {
        repoPath: this.repoPath,
        capTokens,
        artifactPath: this.resolvedArtifactPath ?? undefined,
      });

      if (moduleResult && typeof moduleResult === 'object') {
        const directBundle = this.coerceModuleResultToBundle(
          moduleResult,
          elaboration,
        );
        // HARD RULE: Never trust moduleResult.token_count; always recount & cap in MIA
        return enforceContextCapAndWrap(directBundle, capTokens).bundle;
      }
    }

    const rawBundle = this.queryLoadedArtifact(elaboration);
    return enforceContextCapAndWrap(rawBundle, capTokens).bundle;
  }

  private resetState(newRoot: string): void {
    this.repoPath = newRoot;
    this.resolvedArtifactPath = null;
    this.artifactMtimeMs = -1;
    this.artifactSize = -1;
    this.nodes = [];
    this.nodeById.clear();
    this.edges = [];
    this.edgesByNode.clear();
    this.artifactRepoMap = '';
    this.presetSnippets = [];
    this.fileLinesCache.clear();
    this.trackedSourceMtimes.clear();
    this.version = 0;
    this.incrementalUpdates = 0;
  }

  private async ensureModuleLoaded(): Promise<void> {
    if (this.moduleLoaded) {
      return;
    }
    this.moduleLoaded = true;
    if (!this.configuredModulePath) {
      return;
    }

    const specifier =
      this.configuredModulePath.startsWith('.') ||
      path.isAbsolute(this.configuredModulePath)
        ? pathToFileURL(
            path.resolve(this.repoPath || process.cwd(), this.configuredModulePath),
          ).href
        : this.configuredModulePath;

    try {
      const imported = (await import(specifier)) as
        | GraphifyModuleApi
        | { default?: GraphifyModuleApi };
      const candidate =
        'default' in imported && imported.default ? imported.default : imported;
      if (candidate && typeof candidate === 'object') {
        this.graphifyModule = candidate as GraphifyModuleApi;
      }
    } catch (err) {
      throw new Error(
        `Failed to import Graphify module "${this.configuredModulePath}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private resolveArtifactFilePath(): string | null {
    if (!this.repoPath) {
      return null;
    }
    if (this.configuredArtifactPath) {
      return path.isAbsolute(this.configuredArtifactPath)
        ? this.configuredArtifactPath
        : path.resolve(this.repoPath, this.configuredArtifactPath);
    }

    for (const rel of DEFAULT_ARTIFACT_CANDIDATES) {
      const candidate = path.join(this.repoPath, rel);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private readReportFileIfPresent(): string {
    if (!this.repoPath) {
      return '';
    }
    if (this.configuredReportPath) {
      const target = path.isAbsolute(this.configuredReportPath)
        ? this.configuredReportPath
        : path.resolve(this.repoPath, this.configuredReportPath);
      if (fs.existsSync(target)) {
        try {
          return fs.readFileSync(target, 'utf8');
        } catch {
          return '';
        }
      }
    }
    for (const rel of DEFAULT_REPORT_CANDIDATES) {
      const candidate = path.join(this.repoPath, rel);
      if (fs.existsSync(candidate)) {
        try {
          return fs.readFileSync(candidate, 'utf8');
        } catch {
          return '';
        }
      }
    }
    return '';
  }

  private loadArtifactFromDiskIfChanged(): boolean {
    const artifactPath = this.resolveArtifactFilePath();
    this.resolvedArtifactPath = artifactPath;
    if (!artifactPath || !fs.existsSync(artifactPath)) {
      return false;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(artifactPath);
    } catch {
      return false;
    }

    if (
      stat.mtimeMs === this.artifactMtimeMs &&
      stat.size === this.artifactSize
    ) {
      return false;
    }

    const rawText = fs.readFileSync(artifactPath, 'utf8');
    const parsed = JSON.parse(rawText) as GraphifyArtifact;

    this.ingestArtifact(parsed);
    this.artifactMtimeMs = stat.mtimeMs;
    this.artifactSize = stat.size;
    this.incrementalUpdates += 1;
    this.version += 1;

    // Seed tracked source file mtimes referenced by nodes
    for (const node of this.nodes) {
      if (!node.file) continue;
      const absFile = path.resolve(this.repoPath, node.file);
      if (!this.trackedSourceMtimes.has(node.file) && fs.existsSync(absFile)) {
        try {
          const st = fs.statSync(absFile);
          this.trackedSourceMtimes.set(node.file, {
            mtimeMs: st.mtimeMs,
            size: st.size,
          });
        } catch {
          // Ignore stat error
        }
      }
    }

    return true;
  }

  private detectChangedSourceFiles(): string[] {
    const changed: string[] = [];
    for (const [relFile, prev] of this.trackedSourceMtimes.entries()) {
      const absFile = path.resolve(this.repoPath, relFile);
      try {
        const st = fs.statSync(absFile);
        if (st.mtimeMs !== prev.mtimeMs || st.size !== prev.size) {
          this.trackedSourceMtimes.set(relFile, {
            mtimeMs: st.mtimeMs,
            size: st.size,
          });
          this.fileLinesCache.delete(relFile);
          changed.push(relFile);
        }
      } catch {
        this.trackedSourceMtimes.delete(relFile);
        this.fileLinesCache.delete(relFile);
        changed.push(relFile);
      }
    }
    return changed;
  }

  private ingestArtifact(artifact: GraphifyArtifact): void {
    this.nodes = [];
    this.nodeById.clear();
    this.edges = [];
    this.edgesByNode.clear();
    this.presetSnippets = Array.isArray(artifact.snippets) ? artifact.snippets : [];

    const rawNodes = Array.isArray(artifact.nodes) ? artifact.nodes : [];
    for (const raw of rawNodes) {
      if (!raw || typeof raw !== 'object') {
        continue;
      }
      const id = String(raw.id ?? raw.name ?? raw.label ?? '');
      if (!id) {
        continue;
      }
      const name = String(raw.label ?? raw.name ?? id);
      const kind = String(raw.type ?? raw.kind ?? 'symbol');
      const file = String(raw.source_file ?? raw.file ?? raw.path ?? '');
      const line =
        typeof raw.line === 'number'
          ? raw.line
          : typeof raw.start_line === 'number'
            ? raw.start_line
            : 1;
      const normalized: NormalizedGraphNode = {
        id,
        name,
        kind,
        file,
        line,
        endLine: typeof raw.end_line === 'number' ? raw.end_line : undefined,
        signature: typeof raw.signature === 'string' ? raw.signature : undefined,
        summary: typeof raw.summary === 'string' ? raw.summary : undefined,
        searchTerms: tokenizeSearchTerms(
          `${id} ${name} ${file} ${raw.summary ?? ''} ${raw.signature ?? ''}`,
        ),
      };
      this.nodes.push(normalized);
      this.nodeById.set(id, normalized);
    }

    // Also absorb top-level `symbols` if artifact uses ContextBundle shape directly
    if (this.nodes.length === 0 && Array.isArray(artifact.symbols)) {
      for (const sym of artifact.symbols) {
        const id = `${sym.file}:${sym.name}`;
        const normalized: NormalizedGraphNode = {
          id,
          name: sym.name,
          kind: sym.kind,
          file: sym.file,
          line: sym.line,
          endLine: sym.endLine,
          signature: sym.signature,
          searchTerms: tokenizeSearchTerms(
            `${sym.name} ${sym.file} ${sym.signature ?? ''}`,
          ),
        };
        this.nodes.push(normalized);
        this.nodeById.set(id, normalized);
      }
    }

    const rawEdges = [
      ...(Array.isArray(artifact.links) ? artifact.links : []),
      ...(Array.isArray(artifact.edges) ? artifact.edges : []),
    ];
    for (const rawEdge of rawEdges) {
      if (!rawEdge || typeof rawEdge !== 'object') {
        continue;
      }
      const source = String(rawEdge.source ?? rawEdge.from ?? '');
      const target = String(rawEdge.target ?? rawEdge.to ?? '');
      if (!source || !target) {
        continue;
      }
      const edge: ContextEdge = {
        source,
        target,
        relation: String(
          rawEdge.relation ?? rawEdge.label ?? rawEdge.type ?? rawEdge.kind ?? 'relates_to',
        ),
        weight: typeof rawEdge.weight === 'number' ? rawEdge.weight : undefined,
        file: typeof rawEdge.file === 'string' ? rawEdge.file : undefined,
      };
      this.edges.push(edge);

      const srcBucket = this.edgesByNode.get(source) ?? [];
      srcBucket.push(edge);
      this.edgesByNode.set(source, srcBucket);

      const tgtBucket = this.edgesByNode.get(target) ?? [];
      tgtBucket.push(edge);
      this.edgesByNode.set(target, tgtBucket);
    }

    const reportText = this.readReportFileIfPresent();
    if (typeof artifact.repo_map === 'string' && artifact.repo_map.trim().length > 0) {
      this.artifactRepoMap = artifact.repo_map;
    } else if (reportText.trim().length > 0) {
      this.artifactRepoMap = reportText;
    } else if (Array.isArray(artifact.communities) && artifact.communities.length > 0) {
      this.artifactRepoMap = artifact.communities
        .map((c) => `${c.label ?? c.id ?? 'community'}: ${c.summary ?? ''}`.trim())
        .join('\n');
    } else {
      const files = [...new Set(this.nodes.map((n) => n.file).filter(Boolean))];
      this.artifactRepoMap = files.slice(0, 100).join('\n');
    }
  }

  private coerceModuleResultToBundle(
    result: Partial<ContextBundle> | GraphifyArtifact,
    elaboration: string,
  ): ContextBundle {
    if ('nodes' in result && Array.isArray(result.nodes)) {
      this.ingestArtifact(result as GraphifyArtifact);
      return this.queryLoadedArtifact(elaboration);
    }

    const bundleLike = result as Partial<ContextBundle>;
    return {
      repo_map:
        typeof bundleLike.repo_map === 'string'
          ? bundleLike.repo_map
          : this.artifactRepoMap,
      symbols: Array.isArray(bundleLike.symbols) ? bundleLike.symbols : [],
      snippets: Array.isArray(bundleLike.snippets) ? bundleLike.snippets : [],
      edges: Array.isArray(bundleLike.edges) ? bundleLike.edges : [],
      token_count:
        typeof bundleLike.token_count === 'number' ? bundleLike.token_count : 0,
      truncated: Boolean(bundleLike.truncated),
    };
  }

  private queryLoadedArtifact(elaboration: string): ContextBundle {
    const queryTerms = new Set(tokenizeSearchTerms(elaboration));
    const scoredNodes: Array<{ node: NormalizedGraphNode; score: number }> = [];

    for (const node of this.nodes) {
      let score = 0;
      const nameLower = node.name.toLowerCase();
      const fileLower = node.file.toLowerCase();
      for (const term of queryTerms) {
        if (nameLower === term) {
          score += 10;
        } else if (nameLower.includes(term)) {
          score += 5;
        }
        if (fileLower.includes(term)) {
          score += 3;
        }
        if (node.searchTerms.includes(term)) {
          score += 2;
        }
      }
      // Slight structural centrality boost for connected graph nodes
      const degree = (this.edgesByNode.get(node.id) ?? []).length;
      score += Math.min(2, degree * 0.25);

      if (score > 0 || queryTerms.size === 0) {
        scoredNodes.push({ node, score });
      }
    }

    scoredNodes.sort(
      (a, b) => b.score - a.score || a.node.name.localeCompare(b.node.name),
    );
    const topNodes = scoredNodes.slice(0, 32);
    const topIds = new Set(topNodes.map((item) => item.node.id));

    const symbols: ContextSymbol[] = topNodes.map(({ node, score }) => ({
      name: node.name,
      kind: node.kind,
      file: node.file,
      line: node.line,
      endLine: node.endLine,
      signature: node.signature,
      score,
    }));

    // Collect 1-hop edges connected to top nodes
    const matchedEdges: ContextEdge[] = [];
    const seenEdgeKey = new Set<string>();
    for (const { node } of topNodes) {
      for (const edge of this.edgesByNode.get(node.id) ?? []) {
        const key = `${edge.source}|${edge.relation}|${edge.target}`;
        if (!seenEdgeKey.has(key)) {
          seenEdgeKey.add(key);
          matchedEdges.push(edge);
        }
      }
    }

    // Add 1-hop neighbor symbols not yet included
    for (const edge of matchedEdges) {
      const neighborId = topIds.has(edge.source) ? edge.target : edge.source;
      if (!topIds.has(neighborId)) {
        const neighbor = this.nodeById.get(neighborId);
        if (neighbor) {
          topIds.add(neighborId);
          symbols.push({
            name: neighbor.name,
            kind: neighbor.kind,
            file: neighbor.file,
            line: neighbor.line,
            endLine: neighbor.endLine,
            signature: neighbor.signature,
            score: 1,
          });
        }
      }
    }

    // Read source snippets from disk around matched node files/lines
    const snippets: ContextSnippet[] = [];
    const seenSnippetSpan = new Set<string>();
    for (const { node, score } of topNodes.slice(0, 16)) {
      if (!node.file) continue;
      const lines = this.readFileLines(node.file);
      if (!lines || lines.length === 0) continue;

      const centerIdx = Math.max(0, Math.min(lines.length - 1, node.line - 1));
      const startIdx = Math.max(0, centerIdx - this.snippetRadius);
      const endIdx = Math.min(
        lines.length - 1,
        (node.endLine ? Math.max(centerIdx, node.endLine - 1) : centerIdx) +
          this.snippetRadius,
      );
      const spanKey = `${node.file}:${startIdx}:${endIdx}`;
      if (seenSnippetSpan.has(spanKey)) {
        continue;
      }
      seenSnippetSpan.add(spanKey);

      snippets.push({
        file: node.file,
        startLine: startIdx + 1,
        endLine: endIdx + 1,
        content: lines.slice(startIdx, endIdx + 1).join('\n'),
        score,
        symbol: node.name,
      });
    }

    if (snippets.length === 0 && this.presetSnippets.length > 0) {
      snippets.push(...this.presetSnippets);
    }

    return {
      repo_map: this.artifactRepoMap,
      symbols,
      snippets,
      edges: matchedEdges.slice(0, 40),
      token_count: 0,
      truncated: false,
    };
  }

  private readFileLines(relFile: string): string[] | null {
    const absPath = path.resolve(this.repoPath, relFile);
    if (!fs.existsSync(absPath)) {
      return null;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(absPath);
    } catch {
      return null;
    }

    const cached = this.fileLinesCache.get(relFile);
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size
    ) {
      return cached.lines;
    }

    try {
      const content = fs.readFileSync(absPath, 'utf8');
      const lines = content.split(/\r?\n/);
      this.fileLinesCache.set(relFile, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        lines,
      });
      this.trackedSourceMtimes.set(relFile, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      });
      return lines;
    } catch {
      return null;
    }
  }

  private countReferencedFiles(): number {
    const files = new Set<string>();
    for (const node of this.nodes) {
      if (node.file) {
        files.add(node.file);
      }
    }
    return files.size;
  }
}
