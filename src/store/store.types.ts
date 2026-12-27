import type {
  FileNode,
  GeneratorStats,
  GitignoreScopeMap,
  Profile,
  GlobalSettings,
  LocalFilters,
  PrunedScanEntry,
  ScanErrorEntry,
  SubtreeSyncResult,
  OutputMode,
} from '@/core/types/file.types';
import type { CompiledCustomMatcher } from '@/core/services/IgnoreService';
import type {
  CSharpCompressionLevel,
  CSharpCompressionOptions,
} from '@/core/types/csharp-compression.types';
import type { OptimizationRule } from '@/core/types/optimization.types';
import type { BaseFileMetrics, OptimizedFileMetrics } from '@/core/types/worker.types';
import type {
  DirectoryHealthStatus,
  MigrationCompatibilityReport,
  ProfileHealthRecord,
  RuleCategoryKey,
  RuleImportStrategy,
} from '@/core/types/profile-migration.types';
import type { ExportFormat, GeneratedZipResult } from '@/core/types/zip-export.types';

export interface FolderStat {
  total: number;
  selected: number;
  fullSelected: number;
  structureOnlySelected: number;
  absoluteTotal: number;
  absoluteSizeBytes: number;
  absoluteTokens: number;
  eligibleSizeBytes: number;
  selectedBaseBytes: number;
  selectedActiveBytes: number;
  structureOnlySavedBytes: number;
  totalEligibleTokens: number;
  isTotalEligibleExact: boolean;
  selectedBaseTokens: number;
  isSelectedBaseExact: boolean;
  selectedActiveTokens: number;
  isSelectedActiveExact: boolean;
  structureOnlySavedTokens: number;
  optimizedFilesCount: number;
  csharpTotal: number;
  csharpCompressedCount: number;
}

export interface DirectorySlice {
  nodes: FileNode[];
  isLoading: boolean;
  isResyncing: boolean;
  scannedFilesCount: number;
  rootHandle: FileSystemDirectoryHandle | null;
  sourceMode: 'browser-fs' | 'ide-sync';
  syncProjectName: string | null;
  abortController: AbortController | null;
  isRestoredFromProfile: boolean;
  activeTab: 'tree' | 'result';
  generatedText: string | null;
  generatedZip: GeneratedZipResult | null;
  generatedResultFormat: ExportFormat | null;
  previewNode: FileNode | null;
  sessionFileName: string | null;
  gitignoreSources: Record<string, string>;
  gitignoreScopes: GitignoreScopeMap;
  compiledCustomMatchers: CompiledCustomMatcher[];
  prunedScanEntries: PrunedScanEntry[];
  scanErrors: ScanErrorEntry[];
  needsRescanForFilterChanges: boolean;

  setActiveTab: (tab: 'tree' | 'result') => void;
  setGeneratedText: (text: string | null) => void;
  setGeneratedZip: (zip: GeneratedZipResult | null) => void;
  clearGeneratedResult: () => void;
  setPreviewNode: (node: FileNode | null) => void;
  setSessionFileName: (name: string | null) => void;
  loadDirectory: () => Promise<void>;
  loadDirectoryFromHandle: (
    handle: FileSystemDirectoryHandle,
    applyProfile?: Profile,
    isRestored?: boolean,
  ) => Promise<void>;
  loadFromIdeSync: (port: string, token: string) => Promise<void>;
  cancelDirectoryLoad: () => void;
  resyncWorkspace: () => Promise<SubtreeSyncResult>;
  resyncSubtree: (targetNodeId: string) => Promise<SubtreeSyncResult>;
}

export interface SettingsSlice {
  globalSettings: GlobalSettings;
  updateGlobalSettings: (newSettings: Partial<GlobalSettings>) => void;
  resetGlobalSettings: () => void;
}

export interface FiltersSlice {
  localFilters: LocalFilters;
  updateLocalFilters: (newFilters: Partial<LocalFilters>) => void;
  toggleExtension: (ext: string) => void;
  setAllExtensionsState: (isActive: boolean) => void;
  addCustomPattern: (pattern: string) => void;
  updateCustomPattern: (id: string, newPattern: string) => void;
  toggleCustomPattern: (id: string) => void;
  removeCustomPattern: (id: string) => void;
  moveCustomPattern: (id: string, direction: 'up' | 'down') => void;
  toggleLocalPathIgnore: (path: string) => void;
  setNodeOutputMode: (relativePath: string, mode: OutputMode) => void;
  toggleNodeOutputMode: (nodeId: string) => void;
  clearNodeOutputModeOverride: (relativePath: string) => void;
  clearAllOutputModeOverrides: () => void;
  toggleCSharpCompression: (isEnabled: boolean) => void;
  setDefaultCSharpCompressionLevel: (level: CSharpCompressionLevel) => void;
  setNodeCSharpCompressionLevel: (relativePath: string, level: CSharpCompressionLevel) => void;
  clearNodeCSharpCompressionOverride: (relativePath: string) => void;
  clearAllCSharpCompressionOverrides: () => void;
  updateCSharpCompressionOptions: (options: Partial<CSharpCompressionOptions>) => void;
}

export interface SelectionSlice {
  toggleSelection: (id: string, checked: boolean) => void;
  setDirectChildrenSelection: (folderId: string, checked: boolean) => void;
  toggleExpand: (id: string) => void;
  selectAll: () => void;
  deselectAll: () => void;
  getStats: () => GeneratorStats;
}

export interface TokenizationSlice {
  baseMetricsMap: Record<string, BaseFileMetrics>;
  optimizedMetricsMap: Record<string, OptimizedFileMetrics>;
  appliedOptimizationHash: string;
  appliedOptimizationRules: OptimizationRule[];
  isTokenizing: boolean;
  tokenizationProgress: number;
  needsManualTokenization: boolean;
  tokenizerWorker: Worker | null;
  tokenizationRunId: number;
  pendingReevaluate: boolean;

  evaluateTokenization: () => void;
  runTokenization: (forceExact: boolean, preempt?: boolean) => void;
  cancelTokenization: () => void;
  invalidateOptimizedMetrics: () => void;
  invalidateAllMetrics: () => void;
  pruneAndInvalidateTokens: (deletedNodeIds: Set<string>, dirtyNodeIds: Set<string>) => void;
}

export interface ProfilesSlice {
  profiles: Profile[];
  activeProfileId: string | null;
  activeProfileSnapshot: Profile | null;
  hasUnsavedProfileChanges: boolean;
  profileHealthMap: Record<string, ProfileHealthRecord>;
  lastMigrationReport: MigrationCompatibilityReport | null;

  fetchProfiles: () => Promise<void>;
  saveCurrentProfile: (name: string, saveDirectory: boolean) => Promise<void>;
  loadProfile: (profile: Profile, onBeforeScan?: () => void) => Promise<void>;
  deleteProfile: (id: string) => Promise<void>;
  checkProfileChanges: () => void;
  saveActiveProfileChanges: () => Promise<void>;

  probeProfilesHealth: (profileIds?: string[]) => Promise<void>;
  setProfileHealth: (
    profileId: string,
    status: DirectoryHealthStatus,
    errorMessage?: string,
  ) => void;

  relinkProfileDirectory: (
    profileId: string,
    loadAfterRelink?: boolean,
  ) => Promise<MigrationCompatibilityReport | null>;
  migrateProfileDirectory: (
    profileId: string,
    loadAfterMigrate?: boolean,
  ) => Promise<MigrationCompatibilityReport | null>;
  detachProfileDirectory: (profileId: string) => Promise<void>;

  applyProfileRulesOnly: (
    profile: Profile,
    strategy?: RuleImportStrategy,
  ) => MigrationCompatibilityReport | null;
  duplicateProfile: (
    profileId: string,
    newName?: string,
    includeDirectory?: boolean,
  ) => Promise<Profile>;
  renameProfile: (profileId: string, newName: string) => Promise<void>;
  copyProfileRulesToClipboard: (
    target: string | 'current',
    categories: RuleCategoryKey[],
  ) => Promise<string>;
  pasteRulesFromClipboard: (
    target: string | 'current',
    strategy: RuleImportStrategy,
    rawJson?: string,
  ) => Promise<RuleCategoryKey[]>;
  exportProfilesToJson: (profileIds?: string[]) => string;
  importProfilesFromJson: (jsonText: string) => Promise<number>;
  clearMigrationReport: () => void;
  pruneOrphanedRulesFromActive: () => void;
}

export interface OptimizationSlice {
  toggleOptimization: (isEnabled: boolean) => void;
  toggleOptimizationRule: (id: string) => void;
  addCustomOptimizationRule: (rule: Omit<OptimizationRule, 'id' | 'isPredefined'>) => void;
  removeCustomOptimizationRule: (id: string) => void;
  updateCustomOptimizationRule: (id: string, updates: Partial<OptimizationRule>) => void;
  applyOptimization: () => void;
}

export interface FileStore
  extends DirectorySlice,
    SettingsSlice,
    FiltersSlice,
    SelectionSlice,
    TokenizationSlice,
    ProfilesSlice,
    OptimizationSlice {}