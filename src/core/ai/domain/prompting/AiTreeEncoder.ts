import type {
  CSharpMetaModeForAi,
  SnapshotLargeDirWarning,
  SnapshotNodeInput,
  SnapshotScopeMode,
  StructureSnapshot,
  SubtreeSummaryEntry,
} from '../models/snapshot.types';

const WIRE_FORMAT_VERSION = 'm1t-dir-v1' as const;
const MAX_SUBTREE_FRONTIER_ENTRIES = 35;
const OUTLIER_FILE_TOKEN_THRESHOLD = 4_000;
const LARGE_DIR_FILE_THRESHOLD = 250;

const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const FNV1A_64_MASK = 0xffffffffffffffffn;

const textEncoder = new TextEncoder();

interface DirTrieNode {
  canonicalPath: string;
  directFileCount: number;
  totalFileCount: number;
  totalBodyTokens: number;
  children: Map<string, DirTrieNode>;
}

/**
 * Computes a deterministic 64-bit FNV-1a lowercase hex fingerprint over UTF-8 bytes.
 * Pure synchronous BigInt math — works in secure & insecure (LAN HTTP) contexts alike.
 */
export function computeFnv1a64Hex(input: string): string {
  const bytes = textEncoder.encode(input);
  let hash = FNV1A_64_OFFSET;
  for (let i = 0; i < bytes.byteLength; i++) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Calibrated local token estimator for encoded `m1t-dir-v1` wire text (SPEC-02 §8.2).
 */
export function estimateSnapshotTokens(
  wireText: string,
  metaMode: CSharpMetaModeForAi,
): number {
  const utf8Bytes = textEncoder.encode(wireText).byteLength;
  if (utf8Bytes === 0) return 0;

  const divisor =
    metaMode === 'full' ? 3.25 : metaMode === 'compact' ? 3.45 : 3.75;
  return Math.ceil(utf8Bytes / divisor);
}

/**
 * Instant O(1) projected token overhead shown in UI before user enables C# Meta-Analysis.
 */
export function projectCSharpMetaOverheadTokens(
  csharpFileCount: number,
  metaMode: CSharpMetaModeForAi,
): number {
  if (csharpFileCount <= 0 || metaMode === 'off') return 0;
  return metaMode === 'compact'
    ? csharpFileCount * 55
    : csharpFileCount * 310;
}

function formatCompactTokenCount(tokens: number): string {
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}kt`;
  }
  return `${Math.max(0, Math.round(tokens))}t`;
}

function getParentDirPath(canonicalPath: string): string {
  const idx = canonicalPath.lastIndexOf('/');
  return idx === -1 ? '' : canonicalPath.slice(0, idx);
}

function createDirTrieNode(canonicalPath: string): DirTrieNode {
  return {
    canonicalPath,
    directFileCount: 0,
    totalFileCount: 0,
    totalBodyTokens: 0,
    children: new Map(),
  };
}

function collapseSingleChildChain(node: DirTrieNode): DirTrieNode {
  let curr = node;
  while (curr.directFileCount === 0 && curr.children.size === 1) {
    const onlyChild = curr.children.values().next().value;
    if (!onlyChild || onlyChild.totalFileCount === 0) break;
    curr = onlyChild;
  }
  return curr;
}

/**
 * Builds the bounded architectural `@subtrees` macro-index via single-child chain collapse
 * and adaptive largest-subtree frontier expansion (capped at `maxEntries`, default 35).
 */
export function buildSubtreeFrontier(
  activeFiles: readonly SnapshotNodeInput[],
  maxEntries = MAX_SUBTREE_FRONTIER_ENTRIES,
): SubtreeSummaryEntry[] {
  if (activeFiles.length === 0) return [];

  const root = createDirTrieNode('');
  const totalActiveFiles = activeFiles.length;

  for (const file of activeFiles) {
    const parentDir = getParentDirPath(file.canonicalPath);
    root.totalFileCount++;
    root.totalBodyTokens += file.estimatedBodyTokens;

    if (!parentDir) {
      root.directFileCount++;
      continue;
    }

    const parts = parentDir.split('/');
    let curr = root;
    let acc = '';

    for (let i = 0; i < parts.length; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      let child = curr.children.get(parts[i]);
      if (!child) {
        child = createDirTrieNode(acc);
        curr.children.set(parts[i], child);
      }
      child.totalFileCount++;
      child.totalBodyTokens += file.estimatedBodyTokens;
      curr = child;
    }
    curr.directFileCount++;
  }

  // Seed frontier with collapsed top-level children of root
  const frontier: DirTrieNode[] = [];
  for (const child of root.children.values()) {
    if (child.totalFileCount > 0) {
      frontier.push(collapseSingleChildChain(child));
    }
  }

  if (frontier.length === 0) return [];

  const minExpandThreshold = Math.max(20, Math.ceil(0.05 * totalActiveFiles));

  while (frontier.length < maxEntries) {
    // Pick largest expandable directory node
    let bestIdx = -1;
    let bestFiles = -1;
    let bestTokens = -1;

    for (let i = 0; i < frontier.length; i++) {
      const candidate = frontier[i];
      if (candidate.children.size < 2) continue;
      if (candidate.totalFileCount < minExpandThreshold) continue;

      const expandedChildrenCount = candidate.children.size;
      if (frontier.length - 1 + expandedChildrenCount > maxEntries) continue;

      if (
        candidate.totalFileCount > bestFiles ||
        (candidate.totalFileCount === bestFiles &&
          candidate.totalBodyTokens > bestTokens)
      ) {
        bestIdx = i;
        bestFiles = candidate.totalFileCount;
        bestTokens = candidate.totalBodyTokens;
      }
    }

    if (bestIdx === -1) break;

    const target = frontier[bestIdx];
    const replacements: DirTrieNode[] = [];
    for (const child of target.children.values()) {
      if (child.totalFileCount > 0) {
        replacements.push(collapseSingleChildChain(child));
      }
    }

    frontier.splice(bestIdx, 1, ...replacements);
  }

  return frontier
    .map((node) => ({
      canonicalPath: node.canonicalPath,
      fileCount: node.totalFileCount,
      bodyTokens: node.totalBodyTokens,
    }))
    .sort((a, b) => a.canonicalPath.localeCompare(b.canonicalPath));
}

export interface EncodeWorkspaceToAiWireInput {
  rootName: string;
  sourceMode: 'browser-fs' | 'ide-sync';
  scopeMode: SnapshotScopeMode;
  metaMode: CSharpMetaModeForAi;
  activeFiles: readonly SnapshotNodeInput[];
  /** Optional known directory canonicalPath -> FileNode.relativePath mapping. */
  directoryPathMap?: ReadonlyMap<string, string>;
  /** Formatted metadata keyed by FileNode.relativePath (or canonicalPath). */
  formattedMetaMap?: Readonly<Record<string, string>>;
  ubiquitousTypesPruned?: readonly string[];
  csharpFilesTotal?: number;
  csharpFilesParsed?: number;
  csharpFilesSkippedOversized?: number;
  asmdefFilesParsed?: number;
  builtAtEpochMs?: number;
  buildDurationMs?: number;
}

/**
 * Deterministically encodes the active workspace universe into the `m1t-dir-v1` wire format
 * (`@root`, `@stats`, `@subtrees`, optional `@ubiquitous_types`, and `@dir` blocks).
 * Strictly ignores raw file bodies — emits only paths, counts, and optional AST symbol metadata.
 */
export function encodeWorkspaceToAiWire(
  input: EncodeWorkspaceToAiWireInput,
): StructureSnapshot {
  const {
    rootName,
    sourceMode,
    scopeMode,
    metaMode,
    activeFiles,
    directoryPathMap,
    formattedMetaMap = {},
    ubiquitousTypesPruned = [],
    csharpFilesParsed = 0,
    csharpFilesSkippedOversized = 0,
    asmdefFilesParsed = 0,
    builtAtEpochMs = Date.now(),
    buildDurationMs = 0,
  } = input;

  const dirGroups = new Map<string, SnapshotNodeInput[]>();
  const canonicalToNodePath = new Map<string, string>();
  const canonicalDirPaths = new Set<string>();

  let totalBodyTokens = 0;
  let computedCSharpTotal = 0;

  const resolveDirNodePath = (dirCanonical: string): string => {
    const known = directoryPathMap?.get(dirCanonical);
    if (known) return known;
    return sourceMode === 'browser-fs' && rootName
      ? `${rootName}/${dirCanonical}`
      : dirCanonical;
  };

  for (const file of activeFiles) {
    if (file.isDirectory) continue;

    canonicalToNodePath.set(file.canonicalPath, file.relativePath);
    totalBodyTokens += file.estimatedBodyTokens;
    if (file.name.toLowerCase().endsWith('.cs')) {
      computedCSharpTotal++;
    }

    const parentDir = getParentDirPath(file.canonicalPath);
    let group = dirGroups.get(parentDir);
    if (!group) {
      group = [];
      dirGroups.set(parentDir, group);
    }
    group.push(file);

    // Register parent and all intermediate ancestors in canonicalDirPaths & canonicalToNodePath
    if (parentDir) {
      const segs = parentDir.split('/');
      let acc = '';
      for (let i = 0; i < segs.length; i++) {
        acc = acc ? `${acc}/${segs[i]}` : segs[i];
        if (!canonicalDirPaths.has(acc)) {
          canonicalDirPaths.add(acc);
          canonicalToNodePath.set(acc, resolveDirNodePath(acc));
        }
      }
    }
  }

  const csharpFilesTotal = input.csharpFilesTotal ?? computedCSharpTotal;
  const sortedDirKeys = Array.from(dirGroups.keys()).sort((a, b) => {
    // Keep root-level files (`@dir .`) first
    if (a === '' && b !== '') return -1;
    if (b === '' && a !== '') return 1;
    return a.localeCompare(b);
  });

  const subtrees = buildSubtreeFrontier(activeFiles);
  const largeDirectoryWarnings: SnapshotLargeDirWarning[] = [];

  const lines: string[] = [];
  lines.push(`@root ${rootName}`);
  lines.push(
    `@stats files=${activeFiles.length} dirs=${sortedDirKeys.length} cs=${csharpFilesTotal} meta=${metaMode} body_tokens=${Math.round(totalBodyTokens)}`,
  );

  if (subtrees.length > 0) {
    lines.push('');
    lines.push('@subtrees');
    for (const sub of subtrees) {
      lines.push(
        `${sub.canonicalPath} (${sub.fileCount}f, ${formatCompactTokenCount(sub.bodyTokens)})`,
      );
    }
  }

  if (metaMode === 'compact' && ubiquitousTypesPruned.length > 0) {
    lines.push('');
    lines.push('@ubiquitous_types');
    lines.push(ubiquitousTypesPruned.join(', '));
  }

  for (const dirKey of sortedDirKeys) {
    const filesInDir = dirGroups.get(dirKey)!;
    filesInDir.sort((a, b) => a.name.localeCompare(b.name));

    if (filesInDir.length > LARGE_DIR_FILE_THRESHOLD) {
      largeDirectoryWarnings.push({
        canonicalPath: dirKey || '.',
        fileCount: filesInDir.length,
      });
    }

    lines.push('');
    lines.push(`@dir ${dirKey || '.'}`);

    for (const file of filesInDir) {
      let line = file.name;
      if (file.estimatedBodyTokens > OUTLIER_FILE_TOKEN_THRESHOLD) {
        line += ` [${Math.round(file.estimatedBodyTokens / 1_000)}kt]`;
      }

      if (metaMode !== 'off') {
        const metaStr =
          formattedMetaMap[file.relativePath] ??
          formattedMetaMap[file.canonicalPath] ??
          '';
        if (metaStr) {
          line += metaStr;
        }
      }

      lines.push(line);
    }
  }

  const wireText = `${lines.join('\n')}\n`;
  const estimatedWireTokens = estimateSnapshotTokens(wireText, metaMode);
  const fingerprint = computeFnv1a64Hex(
    `${WIRE_FORMAT_VERSION}\n${metaMode}\n${scopeMode}\n${wireText}`,
  );

  return {
    wireFormatVersion: WIRE_FORMAT_VERSION,
    rootName,
    sourceMode,
    scopeMode,
    metaMode,
    fingerprint,
    wireText,
    estimatedWireTokens,
    activeFileCount: activeFiles.length,
    activeDirCount: sortedDirKeys.length,
    csharpFilesTotal,
    csharpFilesParsed,
    csharpFilesSkippedOversized,
    asmdefFilesParsed,
    ubiquitousTypesPruned: [...ubiquitousTypesPruned],
    largeDirectoryWarnings,
    canonicalToNodePath,
    canonicalDirPaths,
    builtAtEpochMs,
    buildDurationMs,
  };
}