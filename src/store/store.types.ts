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
import type {
  AiDispositionPolicy,
  AiTaskBrief,
  AiVerdictTier,
  CompiledAiRuleSet,
} from '@/core/ai/domain/models/curation.types';
import type {
  AiProviderError,
  GeminiModelInfo,
  ThinkingEffortPreset,
} from '@/core/ai/domain/models/gemini.types';
import type { PreflightQuotaDecision } from '@/core/ai/domain/models/quota.types';
import type {
  AiFilterSession,
  AiFilterSessionSummary,
  AiPipelineStatus,
  SavedAiFilterState,
} from '@/core/ai/domain/models/session.types';
import type {
  CSharpMetaModeForAi,
  SnapshotScopeMode,
} from '@/core/ai/domain/models/snapshot.types';
import type {
  GeminiKeyMeta,
  KeyStorageMode,
  VaultStatus,
} from '@/core/ai/domain/models/vault.types';
import type { PreparedAiFilterRun } from '@/core/ai/application/RunAiContextFilterUseCase';
import type { BulkReviewResolveStrategy } from '@/core/ai/domain/algebra/AiOverrideAlgebra';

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
  // Optional AI folder counters (populated by FileBrowser in Phase 12)
  aiExcludedCount?: number;
  aiExcludedSavedTokens?: number;
  aiDemotedCount?: number;
  aiReviewCount?: number;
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

export interface AiFilterSlice {
  // 1. Vault & Model Catalog State (STRICTLY SECRET-FREE)
  vaultStatus: VaultStatus | null;
  keyProfiles: GeminiKeyMeta[];
  activeKeyId: string | null;
  availableModels: GeminiModelInfo[];
  selectedModelId: string | null;
  showPaidModels: boolean;
  isDiscoveringModels: boolean;
  hasAcceptedPrivacyConsent: boolean;

  // 2. Active Orthogonal AI Filter Layer State
  isAiFilterActive: boolean;
  activeAiSession: AiFilterSession | null;
  aiCompiledRuleSet: CompiledAiRuleSet | null;
  aiDispositionPolicy: AiDispositionPolicy;
  aiUserOverrides: Record<string, AiVerdictTier>;
  showAiExcludedInTree: boolean;
  recentAiSessions: AiFilterSessionSummary[];
  /** Informational label when restored from a portable profile (without full session transcript). */
  aiRestoredTaskSummary: string | null;
  aiRestoredModelId: string | null;

  // 3. Pipeline Execution FSM State
  aiRunStatus: AiPipelineStatus;
  aiRunProgress: {
    phase: string;
    processed: number;
    total: number;
    waitMs?: number;
  } | null;
  aiRunAbortController: AbortController | null;
  lastAiError: AiProviderError | null;
  lastAiValidationFailure: {
    code: string;
    message: string;
    rawJsonText: string;
    thoughtSummary: string | null;
  } | null;
  lastPreflightDecision: PreflightQuotaDecision | null;
  pendingPreparedRun: PreparedAiFilterRun | null;
  pendingRunOptions: {
    thinkingEffort?: ThinkingEffortPreset;
    includeThoughtSummary?: boolean;
    maxOutputTokens?: number;
  } | null;

  // 4. Vault & Model Actions
  initAiSubsystem: () => Promise<void>;
  acceptAiPrivacyConsent: () => Promise<void>;
  saveGeminiKey: (params: {
    label: string;
    rawSecret: string;
    storageMode: KeyStorageMode;
    projectGroupId?: string;
  }) => Promise<{ keyMeta: GeminiKeyMeta; valid: boolean; error: AiProviderError | null }>;
  testGeminiKey: (
    keyId: string,
  ) => Promise<{ valid: boolean; error: AiProviderError | null }>;
  deleteGeminiKey: (keyId: string) => Promise<void>;
  selectGeminiKey: (keyId: string | null) => Promise<void>;
  updateGeminiKeyMetadata: (
    keyId: string,
    patch: Partial<Pick<GeminiKeyMeta, 'label' | 'projectGroupId'>>,
  ) => Promise<void>;
  refreshGeminiModels: (forceNetwork?: boolean) => Promise<void>;
  setSelectedModelId: (modelId: string | null) => void;
  setShowPaidModels: (show: boolean) => void;
  setAiVaultPassphrase: (passphrase: string) => Promise<VaultStatus>;
  unlockAiVault: (passphrase: string) => Promise<boolean>;
  lockAiVault: () => Promise<void>;

  // 5. Execution Pipeline Actions
  startAiContextFilter: (params: {
    taskBrief: AiTaskBrief;
    metaMode: CSharpMetaModeForAi;
    scopeMode: SnapshotScopeMode;
    thinkingEffort?: ThinkingEffortPreset;
    includeThoughtSummary?: boolean;
    maxOutputTokens?: number;
  }) => Promise<void>;
  confirmPreflightAndDispatch: () => Promise<void>;
  cancelAiRun: () => void;
  clearAiError: () => void;

  // 6. Non-Destructive Layer & Triage Actions
  setAiFilterActive: (active: boolean) => { autoEnabledTree: boolean };
  setAiDispositionPolicy: (
    patch: Partial<AiDispositionPolicy>,
  ) => { autoEnabledTree: boolean };
  setShowAiExcludedInTree: (show: boolean) => void;
  clearActiveAiFilter: () => void;
  setNodeAiOverride: (relativePath: string, verdict: AiVerdictTier) => void;
  clearNodeAiOverride: (relativePath: string) => void;
  clearAllAiOverrides: () => void;
  bulkResolveAiReviewTier: (strategy: BulkReviewResolveStrategy) => void;

  // 7. Discrepancy Reconciliation Actions
  acceptDiscrepancySuggestion: (itemId: string, chosenNodePaths: string[]) => void;
  acceptAllHighConfidenceDiscrepancies: () => number;
  remapDiscrepancyManualPaths: (itemId: string, manualNodePaths: string[]) => void;
  dismissDiscrepancy: (itemId: string) => void;
  revertDiscrepancyResolution: (itemId: string) => void;

  // 8. Session History, Resync & Portable Profile Hooks
  loadAiSessionHistoryForWorkspace: (workspaceRootName: string) => Promise<void>;
  restoreAiSessionFromHistory: (sessionId: string) => Promise<void>;
  deleteAiSessionFromHistory: (sessionId: string) => Promise<void>;
  reconcileAiFilterOnResync: (
    existingPaths: Set<string>,
    addedCount: number,
    deletedCount: number,
  ) => void;
  hydrateAiFilterFromSavedState: (
    saved: SavedAiFilterState | null | undefined,
  ) => void;
  resetWorkspaceAiFilterState: () => void;
}

export interface FileStore
  extends DirectorySlice,
    SettingsSlice,
    FiltersSlice,
    SelectionSlice,
    TokenizationSlice,
    ProfilesSlice,
    OptimizationSlice,
    AiFilterSlice {}