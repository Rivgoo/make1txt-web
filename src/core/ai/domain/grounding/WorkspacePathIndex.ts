import type {
  IndexedWorkspaceNode,
  WorkspacePathSearchHit,
} from '../models/grounding.types';
import { splitTerminalStemAndExt } from './PathNormalizer';

export interface WorkspaceIndexIgnoreInfo {
  reason: string;
  rule: string;
  sourceFile?: string;
  lineNumber?: number;
}

/**
 * Structurally compatible subset of `FileNode` / `SnapshotWorkspaceNode`.
 * Pure Domain type — zero imports from store or services.
 */
export interface WorkspaceIndexNodeInput {
  relativePath: string;
  isDirectory: boolean;
  depth: number;
  isIgnored: boolean;
  isGloballyIgnored?: boolean;
  isLocallyIgnored?: boolean;
  ignoreInfo?: WorkspaceIndexIgnoreInfo;
}

export interface IgnoredWorkspaceEntry {
  canonicalPath: string;
  nodeRelativePath: string;
  diagnostic: string;
}

export interface BuildWorkspacePathIndexParams {
  nodes: readonly WorkspaceIndexNodeInput[];
  rootName: string;
  sourceMode: 'browser-fs' | 'ide-sync';
}

function toCanonicalPosixPath(
  relativePath: string,
  depth: number,
  rootPrefix: string | null,
  sourceMode: 'browser-fs' | 'ide-sync',
): string {
  if (depth === 0) return '';
  const norm = relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (sourceMode === 'ide-sync' || !rootPrefix) return norm;
  const prefix = `${rootPrefix}/`;
  return norm.startsWith(prefix) ? norm.slice(prefix.length) : norm;
}

function formatIgnoredDiagnostic(info?: WorkspaceIndexIgnoreInfo): string {
  if (!info) return 'Ignored in workspace';
  if (info.reason === 'gitignore' && info.sourceFile) {
    return info.lineNumber !== undefined
      ? `${info.sourceFile}:${info.lineNumber} (${info.rule})`
      : `${info.sourceFile} (${info.rule})`;
  }
  return `${info.reason} (${info.rule})`;
}

/**
 * Extracts character 3-grams from `^${str}$` for sub-millisecond fuzzy candidate retrieval.
 */
export function extractPaddedTrigrams(value: string): string[] {
  if (!value) return [];
  const padded = `^${value}$`;
  if (padded.length < 3) return [padded];
  const seen = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) {
    seen.add(padded.slice(i, i + 3));
  }
  return Array.from(seen);
}

/**
 * Checks if `query` matches uppercase/word-boundary initials of `target` (e.g. "HMT" -> "HydrologyMacroTile").
 */
function matchesCamelCaseAcronym(queryLower: string, targetOriginal: string): boolean {
  if (queryLower.length < 2) return false;
  let initials = '';
  for (let i = 0; i < targetOriginal.length; i++) {
    const ch = targetOriginal[i];
    const prev = i > 0 ? targetOriginal[i - 1] : '/';
    const isUpper = ch >= 'A' && ch <= 'Z';
    const isBoundary = prev === '/' || prev === '_' || prev === '-' || prev === '.' || prev === ' ';
    if (isUpper || isBoundary) {
      initials += ch.toLowerCase();
    }
  }
  return initials.includes(queryLower);
}

/**
 * O(|V|) Multi-Key Inverted Workspace Index (SPEC-04 §5) supporting:
 *  - O(1) exact, case-folded, basename, stem, and ignored-node lookups
 *  - Inverted trigram & parent-segment posting lists for sub-millisecond candidate pooling
 *  - Interactive substring & camelCase search for the Manual Workspace Path Picker
 */
export class WorkspacePathIndex {
  readonly rootName: string;
  readonly sourceMode: 'browser-fs' | 'ide-sync';
  readonly allNodes: readonly IndexedWorkspaceNode[];

  private readonly exactMap = new Map<string, IndexedWorkspaceNode>();
  private readonly lowerPathMap = new Map<string, IndexedWorkspaceNode[]>();
  private readonly basenameMap = new Map<string, IndexedWorkspaceNode[]>();
  private readonly stemMap = new Map<string, IndexedWorkspaceNode[]>();
  private readonly trigramIndex = new Map<string, number[]>();
  private readonly segmentIndex = new Map<string, number[]>();
  private readonly ignoredLowerMap = new Map<string, IgnoredWorkspaceEntry>();

  constructor(
    rootName: string,
    sourceMode: 'browser-fs' | 'ide-sync',
    activeNodes: IndexedWorkspaceNode[],
    ignoredEntries: IgnoredWorkspaceEntry[],
  ) {
    this.rootName = rootName;
    this.sourceMode = sourceMode;
    this.allNodes = activeNodes;

    for (let idx = 0; idx < activeNodes.length; idx++) {
      const node = activeNodes[idx];
      this.exactMap.set(node.canonicalPath, node);

      let lowerArr = this.lowerPathMap.get(node.lowerPath);
      if (!lowerArr) {
        lowerArr = [];
        this.lowerPathMap.set(node.lowerPath, lowerArr);
      }
      lowerArr.push(node);

      let baseArr = this.basenameMap.get(node.basenameLower);
      if (!baseArr) {
        baseArr = [];
        this.basenameMap.set(node.basenameLower, baseArr);
      }
      baseArr.push(node);

      if (node.stemLower) {
        let stemArr = this.stemMap.get(node.stemLower);
        if (!stemArr) {
          stemArr = [];
          this.stemMap.set(node.stemLower, stemArr);
        }
        stemArr.push(node);

        for (const tg of extractPaddedTrigrams(node.stemLower)) {
          let post = this.trigramIndex.get(tg);
          if (!post) {
            post = [];
            this.trigramIndex.set(tg, post);
          }
          post.push(idx);
        }
      }

      if (node.parentSegments.length > 0) {
        const directParentSeg = node.parentSegments[node.parentSegments.length - 1];
        let segPost = this.segmentIndex.get(directParentSeg);
        if (!segPost) {
          segPost = [];
          this.segmentIndex.set(directParentSeg, segPost);
        }
        segPost.push(idx);
      }
    }

    for (const ig of ignoredEntries) {
      const lower = ig.canonicalPath.toLowerCase();
      if (!this.ignoredLowerMap.has(lower)) {
        this.ignoredLowerMap.set(lower, ig);
      }
    }
  }

  hasExact(canonicalPath: string): boolean {
    return this.exactMap.has(canonicalPath);
  }

  getExact(canonicalPath: string): IndexedWorkspaceNode | undefined {
    return this.exactMap.get(canonicalPath);
  }

  getByLowerPath(lowerPath: string): readonly IndexedWorkspaceNode[] {
    return this.lowerPathMap.get(lowerPath) ?? [];
  }

  getByBasename(basenameLower: string): readonly IndexedWorkspaceNode[] {
    return this.basenameMap.get(basenameLower) ?? [];
  }

  getByStem(stemLower: string): readonly IndexedWorkspaceNode[] {
    return this.stemMap.get(stemLower) ?? [];
  }

  getIgnoredByLowerPath(lowerPath: string): IgnoredWorkspaceEntry | undefined {
    return this.ignoredLowerMap.get(lowerPath);
  }

  /**
   * Finds all active nodes whose `lowerPath` ends cleanly with `/${suffixLower}`.
   */
  findExactSuffixMatches(
    basenameLower: string,
    suffixLower: string,
  ): IndexedWorkspaceNode[] {
    const baseHits = this.basenameMap.get(basenameLower);
    if (!baseHits || baseHits.length === 0) return [];
    const targetSuffix = `/${suffixLower}`;
    return baseHits.filter(
      (n) => n.lowerPath === suffixLower || n.lowerPath.endsWith(targetSuffix),
    );
  }

  /**
   * Retrieves up to `maxPool` (default 80) candidate nodes for Stage 5 fuzzy scoring
   * via stem hits + inverted character-trigram overlap + direct parent-segment lookup (G7).
   */
  retrieveFuzzyCandidatePool(
    stemLower: string,
    parentSegments: readonly string[],
    maxPool = 80,
  ): IndexedWorkspaceNode[] {
    // Small repositories: score all nodes directly (<1 ms)
    if (this.allNodes.length <= 250) {
      return [...this.allNodes];
    }

    const selectedIndices = new Set<number>();
    const result: IndexedWorkspaceNode[] = [];

    const addNode = (node: IndexedWorkspaceNode) => {
      if (result.length >= maxPool) return;
      const idx = this.allNodes.indexOf(node);
      if (idx !== -1 && !selectedIndices.has(idx)) {
        selectedIndices.add(idx);
        result.push(node);
      }
    };

    // 1. Exact stem hits (100% recall for extension swaps A3 & sibling misplacements A6)
    const stemHits = this.stemMap.get(stemLower);
    if (stemHits) {
      for (const hit of stemHits) {
        addNode(hit);
      }
    }

    // 2. Direct parent-segment matches (guarantees recall on ultra-short 2-3 char names like IU -> UI, G7)
    if (parentSegments.length > 0) {
      const immediateParent = parentSegments[parentSegments.length - 1];
      const segHits = this.segmentIndex.get(immediateParent);
      if (segHits) {
        let addedFromParent = 0;
        for (const idx of segHits) {
          if (result.length >= maxPool || addedFromParent >= 30) break;
          if (!selectedIndices.has(idx)) {
            selectedIndices.add(idx);
            result.push(this.allNodes[idx]);
            addedFromParent++;
          }
        }
      }
    }

    // 3. Trigram overlap top-50 (high recall for character typos & transpositions A4)
    if (stemLower.length > 0 && result.length < maxPool) {
      const counts = new Map<number, number>();
      for (const tg of extractPaddedTrigrams(stemLower)) {
        const postings = this.trigramIndex.get(tg);
        if (!postings) continue;
        for (let i = 0; i < postings.length; i++) {
          const idx = postings[i];
          counts.set(idx, (counts.get(idx) ?? 0) + 1);
        }
      }

      const ranked = Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, 50);

      for (const [idx] of ranked) {
        if (result.length >= maxPool) break;
        if (!selectedIndices.has(idx)) {
          selectedIndices.add(idx);
          result.push(this.allNodes[idx]);
        }
      }
    }

    return result;
  }

  /**
   * Interactive search powering `WorkspacePathPicker` (SPEC-04 §9.2 & SPEC-06 §10).
   * Supports case-insensitive path substrings and PascalCase/camelCase acronym matching ("HMT").
   */
  searchWorkspacePaths(query: string, limit = 25): WorkspacePathSearchHit[] {
    const trimmed = query.trim().replace(/\\/g, '/');
    if (!trimmed) {
      return this.allNodes
        .slice()
        .sort((a, b) => {
          if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
          return a.canonicalPath.localeCompare(b.canonicalPath);
        })
        .slice(0, limit)
        .map((n) => ({
          canonicalPath: n.canonicalPath,
          nodeRelativePath: n.nodeRelativePath,
          isDirectory: n.isDirectory,
          descendantFileCount: n.descendantFileCount,
          score: 1,
        }));
    }

    const qLower = trimmed.toLowerCase();
    const hits: WorkspacePathSearchHit[] = [];

    for (const node of this.allNodes) {
      let score = 0;

      if (node.basenameLower === qLower || node.stemLower === qLower) {
        score = 100;
      } else if (node.basenameLower.startsWith(qLower)) {
        score = 88;
      } else if (node.lowerPath === qLower) {
        score = 96;
      } else if (node.basenameLower.includes(qLower)) {
        score = 76;
      } else if (node.lowerPath.includes(qLower)) {
        score = 62;
      } else {
        const lastSlash = node.canonicalPath.lastIndexOf('/');
        const baseOriginal =
          lastSlash === -1 ? node.canonicalPath : node.canonicalPath.slice(lastSlash + 1);
        if (matchesCamelCaseAcronym(qLower, baseOriginal)) {
          score = 54;
        } else if (matchesCamelCaseAcronym(qLower, node.canonicalPath)) {
          score = 44;
        }
      }

      if (score > 0) {
        // Mild preference for shallower paths on equal match quality
        const depthBonus = Math.max(0, 10 - node.segments.length) * 0.2;
        hits.push({
          canonicalPath: node.canonicalPath,
          nodeRelativePath: node.nodeRelativePath,
          isDirectory: node.isDirectory,
          descendantFileCount: node.descendantFileCount,
          score: score + depthBonus,
        });
      }
    }

    hits.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.canonicalPath.localeCompare(b.canonicalPath);
    });

    return hits.slice(0, limit);
  }
}

/**
 * Builds a complete `WorkspacePathIndex` in O(|V|) over live workspace nodes.
 */
export function buildWorkspacePathIndex(
  params: BuildWorkspacePathIndexParams,
): WorkspacePathIndex {
  const { nodes, rootName, sourceMode } = params;
  const rootPrefix =
    nodes.find((n) => n.depth === 0)?.relativePath ?? rootName;

  const activeByCanonical = new Map<string, IndexedWorkspaceNode>();
  const dirFileCounts = new Map<string, number>();
  const ignoredEntries: IgnoredWorkspaceEntry[] = [];

  for (const node of nodes) {
    if (node.depth === 0) continue;

    const canonical = toCanonicalPosixPath(
      node.relativePath,
      node.depth,
      rootPrefix,
      sourceMode,
    );
    if (!canonical) continue;

    const isExcludedByBase =
      node.isIgnored ||
      Boolean(node.isGloballyIgnored) ||
      Boolean(node.isLocallyIgnored);

    if (isExcludedByBase) {
      ignoredEntries.push({
        canonicalPath: canonical,
        nodeRelativePath: node.relativePath,
        diagnostic: formatIgnoredDiagnostic(node.ignoreInfo),
      });
      continue;
    }

    const lowerPath = canonical.toLowerCase();
    const segments = lowerPath.split('/');
    const parentSegments = segments.length > 1 ? segments.slice(0, -1) : [];
    const basenameLower = segments[segments.length - 1];
    const { stemLower, extLower } = splitTerminalStemAndExt(basenameLower);

    activeByCanonical.set(canonical, {
      canonicalPath: canonical,
      nodeRelativePath: node.relativePath,
      isDirectory: node.isDirectory,
      lowerPath,
      segments,
      parentSegments,
      basenameLower,
      stemLower,
      extLower,
      descendantFileCount: node.isDirectory ? 0 : 1,
    });

    if (!node.isDirectory) {
      let acc = '';
      const rawSegs = canonical.split('/');
      for (let i = 0; i < rawSegs.length - 1; i++) {
        acc = acc ? `${acc}/${rawSegs[i]}` : rawSegs[i];
        dirFileCounts.set(acc, (dirFileCounts.get(acc) ?? 0) + 1);
      }
    }
  }

  // Propagate exact descendantFileCount onto every active directory and drop empty dirs with 0 files
  const activeNodes: IndexedWorkspaceNode[] = [];
  for (const [canonical, item] of activeByCanonical.entries()) {
    if (item.isDirectory) {
      const count = dirFileCounts.get(canonical) ?? 0;
      if (count === 0) continue;
      activeNodes.push({ ...item, descendantFileCount: count });
    } else {
      activeNodes.push(item);
    }
  }

  return new WorkspacePathIndex(rootName, sourceMode, activeNodes, ignoredEntries);
}