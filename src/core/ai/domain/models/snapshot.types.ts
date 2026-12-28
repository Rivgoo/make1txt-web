export type CSharpMetaModeForAi = 'off' | 'compact' | 'full';

export type SnapshotScopeMode = 'all_eligible' | 'selected_only';

export interface SnapshotNodeInput {
  id: string;
  name: string;
  /** Raw FileNode.relativePath (includes root prefix in browser-fs mode). */
  relativePath: string;
  /** Project-relative POSIX path (root prefix stripped). */
  canonicalPath: string;
  isDirectory: boolean;
  sizeBytes: number;
  estimatedBodyTokens: number;
  handle: FileSystemFileHandle | null;
  content?: string;
}

export interface SubtreeSummaryEntry {
  canonicalPath: string;
  fileCount: number;
  bodyTokens: number;
}

export interface SnapshotLargeDirWarning {
  canonicalPath: string;
  fileCount: number;
}

export interface StructureSnapshot {
  wireFormatVersion: 'm1t-dir-v1';
  rootName: string;
  sourceMode: 'browser-fs' | 'ide-sync';
  scopeMode: SnapshotScopeMode;
  metaMode: CSharpMetaModeForAi;
  /** Deterministic 64-bit FNV-1a hex fingerprint over wireText + modes. */
  fingerprint: string;
  /** Encoded payload injected into LLM user prompt. */
  wireText: string;
  /** Calibrated local token estimate of wireText alone. */
  estimatedWireTokens: number;
  activeFileCount: number;
  activeDirCount: number;
  csharpFilesTotal: number;
  csharpFilesParsed: number;
  csharpFilesSkippedOversized: number;
  asmdefFilesParsed: number;
  ubiquitousTypesPruned: string[];
  largeDirectoryWarnings: SnapshotLargeDirWarning[];
  /** O(1) mapping from canonical project-relative path -> FileNode.relativePath. */
  canonicalToNodePath: ReadonlyMap<string, string>;
  /** All canonical directory paths (including intermediate ancestors) present in T_U. */
  canonicalDirPaths: ReadonlySet<string>;
  builtAtEpochMs: number;
  buildDurationMs: number;
}

export interface SnapshotBuildProgress {
  phase: 'projecting' | 'hydrating_handles' | 'extracting_csharp_meta' | 'encoding';
  processed: number;
  total: number;
}