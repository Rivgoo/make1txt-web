import type { OutputMode, OutputModeSource, TreeSymbols } from './file.types';
import type { CSharpCompressionLevel } from './csharp-compression.types';

export type ExportFormat = 'txt' | 'zip';

export type ZipCompressionLevel = 0 | 1 | 6 | 9;

export type ZipRootLayout = 'strip-root' | 'preserve-root';

export interface ZipExportSettings {
  /** Place generated directory tree file in the archive root (requires generateTree). */
  includeStructureFile: boolean;
  /** Filename for the generated directory structure file at the ZIP root. */
  structureFileName: string;
  /** DEFLATE compression level: 0 (STORE), 1 (Fast), 6 (Balanced), 9 (Maximum). */
  compressionLevel: ZipCompressionLevel;
  /** Whether files sit directly in archive root or inside `<projectName>/`. */
  rootLayout: ZipRootLayout;
  /** Apply active regex optimization & C# AST compression to text files packed into ZIP. */
  applyOptimizations: boolean;
  /** Emit explicit empty directory entries for selected empty folders. */
  includeEmptyFolders: boolean;
}

export type ZipEntryKind = 'structure' | 'file' | 'skipped';

export interface ZipManifestEntry {
  /** Final normalized POSIX path inside the ZIP archive (or intended path if skipped). */
  archivePath: string;
  /** Original FileNode.relativePath (null for generated structure file). */
  sourceRelativePath: string | null;
  kind: ZipEntryKind;
  rawBytes: number;
  processedBytes: number;
  isOptimized: boolean;
  isBinary: boolean;
  compressionMethod: 'STORE' | 'DEFLATE' | 'NONE';
  csharpLevel: CSharpCompressionLevel;
  skippedReason?: 'size-limit' | 'read-error';
}

export interface ZipPathCollision {
  originalPath: string;
  resolvedPath: string;
  reason: 'structure-conflict' | 'duplicate-path';
}

export interface ZipArchiveManifest {
  entries: ZipManifestEntry[];
  structureFileName: string | null;
  structureText: string | null;
  totalFiles: number;
  structureOnlyOmittedFiles: number;
  skippedOversizedFiles: number;
  optimizedFilesCount: number;
  binaryFilesCount: number;
  emptyFoldersCount: number;
  totalUncompressedBytes: number;
  archiveSizeBytes: number;
  /** Percentage of space saved by ZIP DEFLATE compression (0..100). */
  compressionRatio: number;
  collisions: ZipPathCollision[];
  generatedAt: number;
}

export interface GeneratedZipResult {
  blob: Blob;
  manifest: ZipArchiveManifest;
  metaMap: Record<string, string>;
}

/** Lightweight serializable projection of FileNode for Worker tree generation. */
export interface TreeNodeSnapshot {
  id: string;
  name: string;
  relativePath: string;
  isDirectory: boolean;
  parentId: string | null;
  isSelected: boolean;
  isIgnored: boolean;
  isAiExcluded?: boolean;
  outputMode: OutputMode;
  outputModeSource: OutputModeSource;
}

export interface ZipTreeGenerationInput {
  generateTree: boolean;
  includeIgnored: boolean;
  showEmptyFolders: boolean;
  symbols: TreeSymbols;
  treeWrapper: string;
  nodes: TreeNodeSnapshot[];
}