import type { OptimizationRule } from './optimization.types';
import type {
  CSharpCompressionLevel,
  CSharpCompressionOptions,
  HierarchicalOverrideSource,
} from './csharp-compression.types';
import type { ExportFormat, ZipExportSettings } from './zip-export.types';

export interface FileSystemHandle {
  readonly kind: 'file' | 'directory';
  readonly name: string;
}

export type OutputMode = 'full' | 'structure-only';
export type OutputModeSource = 'default' | 'direct' | 'inherited';

export interface CompiledGitignoreRule {
  rawLine: string;
  rawPattern: string;
  sourceFile: string;
  lineNumber: number;
  scopeDir: string;
  isNegated: boolean;
  isDirOnly: boolean;
  isAnchored: boolean;
  matcher: RegExp;
}

export type GitignoreScopeMap = Record<string, CompiledGitignoreRule[]>;

export interface GitignoreMatchResult {
  ignored: boolean;
  matchedRule?: CompiledGitignoreRule;
}

export type IgnoreReason =
  | 'global-dir'
  | 'global-ext'
  | 'global-size'
  | 'gitignore'
  | 'custom-pattern'
  | 'local-ext'
  | 'inherited';

export interface IgnoreInfo {
  reason: IgnoreReason;
  rule: string;
  sourceFile?: string;
  lineNumber?: number;
}

export interface PrunedScanEntry {
  relativePath: string;
  name: string;
  isDirectory: boolean;
  ignoreInfo: IgnoreInfo;
}

export interface ScanErrorEntry {
  relativePath: string;
  message: string;
}

export interface FileNode {
  id: string;
  name: string;
  relativePath: string;
  isDirectory: boolean;
  sizeBytes: number;
  handle: FileSystemHandle | null;
  content?: string;
  depth: number;
  parentId: string | null;
  isSelected: boolean;
  isIgnored: boolean;
  isGloballyIgnored: boolean;
  isLocallyIgnored: boolean;
  ignoreInfo?: IgnoreInfo;
  isExpanded: boolean;
  outputMode: OutputMode;
  outputModeSource: OutputModeSource;
  outputModeAnchorPath: string | null;
  csharpCompressionLevel: CSharpCompressionLevel;
  csharpCompressionSource: HierarchicalOverrideSource;
  csharpCompressionAnchorPath: string | null;
}

export interface IdeSyncPayload {
  projectName: string;
  files: {
    path: string;
    content: string;
    size: number;
  }[];
}

export interface GeneratorStats {
  totalFiles: number;
  selectedFiles: number;
  fullSelectedFiles: number;
  structureOnlyFiles: number;
  totalSizeBytes: number;
  totalOptimizedBytes: number;
  structureOnlySavedBytes: number;
  totalWords: number;
  baseTokens: number;
  tokens: number;
  structureOnlySavedTokens: number;
  isExactTokens: boolean;
  isBaseExactTokens: boolean;
  optimizationSavedTokens: number;
  compressedCSharpFiles: number;
  csharpLevelCounts: Record<CSharpCompressionLevel, number>;
}

export interface TreeSymbols {
  branch: string;
  last: string;
  vertical: string;
  space: string;
  ignoredSuffix: string;
  structureOnlySuffix: string;
}

export type SaveStrategy = 'default' | 'ask';
export type FileDelimiterFormat = 'markdown' | 'classic' | 'custom';

export interface GlobalSettings {
  language: 'auto' | 'en' | 'uk';
  maxFileSizeKb: number;
  ignoredExtensions: string[];
  ignoredPaths: string[];
  useGitignore: boolean;
  pruneIgnoredOnRead: boolean;
  fileDelimiterFormat: FileDelimiterFormat;
  outputTemplate: string;
  treePlacement: 'top' | 'bottom';
  treeWrapper: string;
  treeSymbols: TreeSymbols;
  saveStrategy: SaveStrategy;
  fileNameTemplate: string;
  exportFormat: ExportFormat;
  zipExport: ZipExportSettings;
}

export interface CustomPattern {
  id: string;
  pattern: string;
  isActive: boolean;
  matchType?: 'glob' | 'exact';
}

export interface ExtensionStat {
  count: number;
  isActive: boolean;
}

export interface LocalFilters {
  extensions: Record<string, ExtensionStat>;
  customPatterns: CustomPattern[];
  outputModeOverrides: Record<string, OutputMode>;
  showGloballyIgnored: boolean;
  showLocallyIgnored: boolean;
  showEmptyFolders: boolean;
  generateTree: boolean;
  treeIncludeIgnored: boolean;
  isOptimizationEnabled: boolean;
  isOptimizationDirty: boolean;
  optimizationRules: OptimizationRule[];
  enableCSharpAnalysis: boolean;
  isCSharpCompressionEnabled: boolean;
  defaultCSharpCompressionLevel: CSharpCompressionLevel;
  csharpCompressionOverrides: Record<string, CSharpCompressionLevel>;
  csharpCompressionOptions: CSharpCompressionOptions;
}

export interface SavedLocalFilters {
  hiddenExtensions: string[];
  customPatterns: CustomPattern[];
  outputModeOverrides?: Record<string, OutputMode>;
  showGloballyIgnored: boolean;
  showLocallyIgnored: boolean;
  showEmptyFolders: boolean;
  generateTree: boolean;
  treeIncludeIgnored: boolean;
  isOptimizationEnabled: boolean;
  isOptimizationDirty?: boolean;
  optimizationRules: OptimizationRule[];
  enableCSharpAnalysis?: boolean;
  isCSharpCompressionEnabled?: boolean;
  defaultCSharpCompressionLevel?: CSharpCompressionLevel;
  csharpCompressionOverrides?: Record<string, CSharpCompressionLevel>;
  csharpCompressionOptions?: Partial<CSharpCompressionOptions>;
}

export interface Profile {
  id: string;
  name: string;
  lastUsed: number;
  directoryHandle?: FileSystemDirectoryHandle;
  directoryName?: string;
  settings: GlobalSettings;
  localFilters: SavedLocalFilters;
}

export interface SubtreeSyncResult {
  addedCount: number;
  updatedCount: number;
  deletedCount: number;
  affectedBytes: number;
}

export interface ReconcileOptions {
  oldNodes: FileNode[];
  newScannedNodes: FileNode[];
  targetSubtreeRootPath?: string;
  globalSettings: GlobalSettings;
  localFilters: LocalFilters;
  gitignoreScopes?: GitignoreScopeMap;
}

export interface ReconciledTreeOutput {
  reconciledNodes: FileNode[];
  dirtyNodeIds: Set<string>;
  deletedNodeIds: Set<string>;
  stats: SubtreeSyncResult;
}