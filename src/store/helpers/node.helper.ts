import type {
  FileNode,
  GlobalSettings,
  LocalFilters,
  ExtensionStat,
  GitignoreScopeMap,
  IgnoreInfo,
  OutputMode,
} from '@/core/types/file.types';
import type {
  CSharpCompressionLevel,
  HierarchicalOverrideSource,
} from '@/core/types/csharp-compression.types';
import {
  DEFAULT_AI_DISPOSITION_POLICY,
  type AiDispositionPolicy,
  type AiVerdictTier,
  type CompiledAiRuleSet,
} from '@/core/ai/domain/models/curation.types';
import type { AiFilterRuntimeContext } from '@/core/ai/domain/models/session.types';
import {
  EMPTY_PARENT_AI_LATTICE_STATE,
  resolveNodeAiProjection,
  type ParentAiLatticeState,
} from '@/core/ai/domain/algebra/AiPrecedenceLattice';
import {
  compileCustomPatternMatcher,
  evaluateGitignoreOnStack,
  getProjectRelativePath,
  matchCustomPatterns,
  matchGlobalIgnoredPath,
  isPathGloballyIgnored,
  type CompiledCustomMatcher,
  type ScopeEntry,
} from '@/core/services/IgnoreService';
import { getFileExtension } from '@/core/utils/stats.utils';

export interface NodeComputeContext {
  nodes: FileNode[];
  globalSettings: GlobalSettings;
  localFilters: LocalFilters;
  gitignoreScopes: GitignoreScopeMap;
  sourceMode: 'browser-fs' | 'ide-sync';
  compiledCustomMatchers: CompiledCustomMatcher[];
  // Optional orthogonal AI Filter fields (populated automatically when `...state` from FileStore is passed)
  isAiFilterActive?: boolean;
  aiCompiledRuleSet?: CompiledAiRuleSet | null;
  aiDispositionPolicy?: AiDispositionPolicy;
  aiUserOverrides?: Record<string, AiVerdictTier>;
}

interface IgnoreStageMaps {
  globallyIgnoredInfoByDirId: Map<string, IgnoreInfo>;
  locallyIgnoredInfoByDirId: Map<string, IgnoreInfo>;
  activeScopesByDirId: Map<string, ScopeEntry[]>;
}

interface IgnoreStageResult {
  isGloballyIgnored: boolean;
  isLocallyIgnored: boolean;
  isIgnored: boolean;
  ignoreInfo: IgnoreInfo | undefined;
}

interface ManualModeEntry {
  mode: OutputMode;
  anchorPath: string | null;
}

interface CSharpModeEntry {
  level: CSharpCompressionLevel;
  anchorPath: string | null;
}

export function buildExtMap(
  nodes: FileNode[],
  settings: GlobalSettings,
  oldExtMap: Record<string, ExtensionStat>,
  sourceMode: 'browser-fs' | 'ide-sync' = 'browser-fs',
): Record<string, ExtensionStat> {
  const newExtMap: Record<string, ExtensionStat> = {};
  const rootName = nodes.find((n) => n.depth === 0)?.relativePath ?? null;

  for (const node of nodes) {
    if (node.isDirectory) continue;

    const ext = getFileExtension(node.name);
    const projectRelPath = getProjectRelativePath(node, rootName, sourceMode);
    const isGloballyIgnoredPath = isPathGloballyIgnored(projectRelPath, settings.ignoredPaths);
    const isGloballyIgnoredExt = settings.ignoredExtensions.includes(ext);

    if (!isGloballyIgnoredPath && !isGloballyIgnoredExt) {
      if (!newExtMap[ext]) {
        newExtMap[ext] = { count: 0, isActive: oldExtMap[ext]?.isActive ?? true };
      }
      newExtMap[ext].count++;
    }
  }

  return newExtMap;
}

/**
 * Stage 1: L1 Global Ignore & L2 Local Ignore + nested .gitignore scope propagation.
 */
function resolveIgnoreAndScopeStage(
  node: FileNode,
  rootName: string | null,
  sourceMode: 'browser-fs' | 'ide-sync',
  globalSettings: GlobalSettings,
  localFilters: LocalFilters,
  gitignoreScopes: GitignoreScopeMap,
  compiledCustomMatchers: CompiledCustomMatcher[],
  rootScopeStack: ScopeEntry[],
  maps: IgnoreStageMaps,
): IgnoreStageResult {
  let isGloballyIgnored = false;
  let isLocallyIgnored = false;
  let globalIgnoreInfo: IgnoreInfo | undefined;
  let localIgnoreInfo: IgnoreInfo | undefined;

  if (node.depth === 0) {
    // Workspace root must NEVER self-exclude via ignoredPaths or .gitignore rules
    if (node.isDirectory) {
      maps.activeScopesByDirId.set(node.id, rootScopeStack);
    }
  } else {
    const projectRelPath = getProjectRelativePath(node, rootName, sourceMode);
    const parentGlobalIgnore = node.parentId
      ? maps.globallyIgnoredInfoByDirId.get(node.parentId)
      : undefined;
    const parentLocalIgnore = node.parentId
      ? maps.locallyIgnoredInfoByDirId.get(node.parentId)
      : undefined;

    if (parentGlobalIgnore) {
      isGloballyIgnored = true;
      globalIgnoreInfo = parentGlobalIgnore;
    } else {
      const matchedGlobalDir = matchGlobalIgnoredPath(
        projectRelPath,
        globalSettings.ignoredPaths,
      );
      if (matchedGlobalDir !== null) {
        isGloballyIgnored = true;
        globalIgnoreInfo = { reason: 'global-dir', rule: matchedGlobalDir };
      } else if (
        !node.isDirectory &&
        globalSettings.maxFileSizeKb > 0 &&
        node.sizeBytes > globalSettings.maxFileSizeKb * 1024
      ) {
        isGloballyIgnored = true;
        globalIgnoreInfo = {
          reason: 'global-size',
          rule: `> ${globalSettings.maxFileSizeKb} KB`,
        };
      } else if (
        !node.isDirectory &&
        globalSettings.ignoredExtensions.includes(getFileExtension(node.name))
      ) {
        isGloballyIgnored = true;
        globalIgnoreInfo = {
          reason: 'global-ext',
          rule: getFileExtension(node.name),
        };
      } else if (globalSettings.useGitignore) {
        const parentScopes = node.parentId
          ? (maps.activeScopesByDirId.get(node.parentId) ?? rootScopeStack)
          : rootScopeStack;
        const gitMatch = evaluateGitignoreOnStack(
          parentScopes,
          projectRelPath,
          node.isDirectory,
        );
        if (gitMatch.ignored && gitMatch.matchedRule) {
          isGloballyIgnored = true;
          globalIgnoreInfo = {
            reason: 'gitignore',
            rule: gitMatch.matchedRule.rawPattern,
            sourceFile: gitMatch.matchedRule.sourceFile,
            lineNumber: gitMatch.matchedRule.lineNumber,
          };
        }
      }
    }

    if (parentLocalIgnore) {
      isLocallyIgnored = true;
      localIgnoreInfo = parentLocalIgnore;
    } else {
      const matchedCustom = matchCustomPatterns(
        compiledCustomMatchers,
        node.relativePath,
        projectRelPath,
      );
      if (matchedCustom) {
        isLocallyIgnored = true;
        localIgnoreInfo = {
          reason: 'custom-pattern',
          rule: matchedCustom.rawPattern,
        };
      } else if (!node.isDirectory) {
        const ext = getFileExtension(node.name);
        const extStat = localFilters.extensions[ext];
        if (extStat && !extStat.isActive) {
          isLocallyIgnored = true;
          localIgnoreInfo = { reason: 'local-ext', rule: ext };
        }
      }
    }

    if (node.isDirectory) {
      if (isGloballyIgnored && globalIgnoreInfo) {
        maps.globallyIgnoredInfoByDirId.set(node.id, globalIgnoreInfo);
      }
      if (isLocallyIgnored && localIgnoreInfo) {
        maps.locallyIgnoredInfoByDirId.set(node.id, localIgnoreInfo);
      }
      if (!isGloballyIgnored && globalSettings.useGitignore) {
        const parentScopes = node.parentId
          ? (maps.activeScopesByDirId.get(node.parentId) ?? rootScopeStack)
          : rootScopeStack;
        const ownRules = gitignoreScopes[projectRelPath];
        const dirScopes =
          ownRules && ownRules.length > 0
            ? [...parentScopes, { scopeDir: projectRelPath, rules: ownRules }]
            : parentScopes;
        maps.activeScopesByDirId.set(node.id, dirScopes);
      }
    }
  }

  return {
    isGloballyIgnored,
    isLocallyIgnored,
    isIgnored: isGloballyIgnored || isLocallyIgnored,
    ignoreInfo: globalIgnoreInfo ?? localIgnoreInfo,
  };
}

/**
 * Stage 2: Pre-AI manual selection recovery (never mutated by AI Filter Layer).
 */
function resolveManualSelectionStage(
  node: FileNode,
  isIgnored: boolean,
  selectedDirMap: Map<string, boolean>,
  forceSelectExt?: string,
  forceSelectAllExts?: boolean,
): boolean {
  const wasIgnored = node.isIgnored;
  let isSelected = node.isSelected;

  if (isIgnored) {
    isSelected = false;
  } else if (!node.isDirectory) {
    const ext = getFileExtension(node.name);
    if (forceSelectAllExts) {
      isSelected = true;
    } else if (forceSelectExt === ext) {
      isSelected = true;
    } else if (wasIgnored) {
      isSelected = node.parentId ? (selectedDirMap.get(node.parentId) ?? true) : true;
    }
  } else if (wasIgnored) {
    isSelected = node.parentId ? (selectedDirMap.get(node.parentId) ?? true) : true;
  }

  if (node.isDirectory) {
    selectedDirMap.set(node.id, isSelected);
  }

  return isSelected;
}

/**
 * Stage 3: L5 Manual `outputModeOverrides` top-down longest-prefix resolution.
 */
function resolveManualOutputModeStage(
  node: FileNode,
  overrides: Readonly<Record<string, OutputMode>>,
  resolvedManualModeMap: Map<string, ManualModeEntry>,
): {
  mode: OutputMode;
  source: 'default' | 'direct' | 'inherited';
  anchorPath: string | null;
} {
  const parentModeState = node.parentId
    ? (resolvedManualModeMap.get(node.parentId) ?? {
        mode: 'full' as OutputMode,
        anchorPath: null,
      })
    : { mode: 'full' as OutputMode, anchorPath: null };

  const directOverride = overrides[node.relativePath];
  let mode: OutputMode;
  let source: 'default' | 'direct' | 'inherited';
  let anchorPath: string | null;

  if (directOverride !== undefined) {
    mode = directOverride;
    source = 'direct';
    anchorPath = node.relativePath;
  } else {
    mode = parentModeState.mode;
    source = parentModeState.anchorPath ? 'inherited' : 'default';
    anchorPath = parentModeState.anchorPath;
  }

  if (node.isDirectory) {
    resolvedManualModeMap.set(node.id, { mode, anchorPath });
  }

  return { mode, source, anchorPath };
}

/**
 * Stage 5: C# AST compression level top-down longest-prefix resolution.
 */
function resolveCSharpCompressionStage(
  node: FileNode,
  defaultCsLevel: CSharpCompressionLevel,
  csOverrides: Readonly<Record<string, CSharpCompressionLevel>>,
  resolvedCsMap: Map<string, CSharpModeEntry>,
): {
  level: CSharpCompressionLevel;
  source: HierarchicalOverrideSource;
  anchorPath: string | null;
} {
  const parentCsState = node.parentId
    ? (resolvedCsMap.get(node.parentId) ?? {
        level: defaultCsLevel,
        anchorPath: null,
      })
    : { level: defaultCsLevel, anchorPath: null };

  const isCsFile = !node.isDirectory && node.name.toLowerCase().endsWith('.cs');
  let level: CSharpCompressionLevel = 'none';
  let source: HierarchicalOverrideSource = 'default';
  let anchorPath: string | null = null;

  if (node.isDirectory || isCsFile) {
    const directCs = csOverrides[node.relativePath];
    if (directCs !== undefined) {
      level = directCs;
      source = 'direct';
      anchorPath = node.relativePath;
    } else {
      level = parentCsState.level;
      source = parentCsState.anchorPath ? 'inherited' : 'default';
      anchorPath = parentCsState.anchorPath;
    }

    if (node.isDirectory) {
      resolvedCsMap.set(node.id, { level, anchorPath });
    }
  }

  return { level, source, anchorPath };
}

/**
 * Single-pass O(N) DFS pre-order tree recomputation implementing the complete
 * 5-Level Filter Precedence Lattice (L1 Global > L2 Local > L3 User AI Override >
 * L4 AI Rule Set > L5 Manual OutputMode) without mutating `node.isSelected`.
 */
export function computeNodes(
  state: NodeComputeContext,
  forceSelectExt?: string,
  forceSelectAllExts?: boolean,
): FileNode[] {
  const {
    globalSettings,
    localFilters,
    gitignoreScopes,
    sourceMode,
    compiledCustomMatchers,
  } = state;

  const rootName = state.nodes.find((n) => n.depth === 0)?.relativePath ?? null;

  const ignoreMaps: IgnoreStageMaps = {
    globallyIgnoredInfoByDirId: new Map<string, IgnoreInfo>(),
    locallyIgnoredInfoByDirId: new Map<string, IgnoreInfo>(),
    activeScopesByDirId: new Map<string, ScopeEntry[]>(),
  };
  const selectedDirMap = new Map<string, boolean>();
  const resolvedManualModeMap = new Map<string, ManualModeEntry>();
  const aiParentStateByDirId = new Map<string, ParentAiLatticeState>();
  const resolvedCsMap = new Map<string, CSharpModeEntry>();

  const rootRules = gitignoreScopes[''];
  const rootScopeStack: ScopeEntry[] =
    globalSettings.useGitignore && rootRules && rootRules.length > 0
      ? [{ scopeDir: '', rules: rootRules }]
      : [];

  const manualOverrides = localFilters.outputModeOverrides ?? {};
  const defaultCsLevel: CSharpCompressionLevel =
    localFilters.defaultCSharpCompressionLevel ?? 'compact';
  const csOverrides = localFilters.csharpCompressionOverrides ?? {};

  const aiContext: AiFilterRuntimeContext | null =
    state.isAiFilterActive && state.aiCompiledRuleSet
      ? {
          isActive: true,
          compiledRuleSet: state.aiCompiledRuleSet,
          dispositionPolicy:
            state.aiDispositionPolicy ?? DEFAULT_AI_DISPOSITION_POLICY,
          userOverrides: state.aiUserOverrides ?? {},
        }
      : null;

  return state.nodes.map((node) => {
    // Stage 1: L1 Global + L2 Local Ignores
    const ignoreOut = resolveIgnoreAndScopeStage(
      node,
      rootName,
      sourceMode,
      globalSettings,
      localFilters,
      gitignoreScopes,
      compiledCustomMatchers,
      rootScopeStack,
      ignoreMaps,
    );

    // Stage 2: Manual Selection (orthogonal to AI Filter Layer)
    const isSelected = resolveManualSelectionStage(
      node,
      ignoreOut.isIgnored,
      selectedDirMap,
      forceSelectExt,
      forceSelectAllExts,
    );

    // Stage 3: L5 Manual OutputMode
    const manualModeOut = resolveManualOutputModeStage(
      node,
      manualOverrides,
      resolvedManualModeMap,
    );

    // Stage 4: Orthogonal AI Filter Layer (L3 User AI Override > L4 AI Rule Set > L5)
    const parentAiState = node.parentId
      ? (aiParentStateByDirId.get(node.parentId) ?? EMPTY_PARENT_AI_LATTICE_STATE)
      : EMPTY_PARENT_AI_LATTICE_STATE;

    const aiOut = resolveNodeAiProjection({
      relativePath: node.relativePath,
      depth: node.depth,
      isIgnored: ignoreOut.isIgnored,
      manualOutputMode: manualModeOut.mode,
      manualOutputModeSource: manualModeOut.source,
      manualOutputModeAnchorPath: manualModeOut.anchorPath,
      aiContext,
      parentState: parentAiState,
    });

    if (node.isDirectory) {
      aiParentStateByDirId.set(node.id, aiOut.nextParentState);
    }

    // Stage 5: C# AST Compression Level
    const csOut = resolveCSharpCompressionStage(
      node,
      defaultCsLevel,
      csOverrides,
      resolvedCsMap,
    );

    return {
      ...node,
      isGloballyIgnored: ignoreOut.isGloballyIgnored,
      isLocallyIgnored: ignoreOut.isLocallyIgnored,
      isIgnored: ignoreOut.isIgnored,
      ignoreInfo: ignoreOut.ignoreInfo,
      isSelected,
      outputMode: aiOut.outputMode,
      outputModeSource: aiOut.outputModeSource,
      outputModeAnchorPath: aiOut.outputModeAnchorPath,
      csharpCompressionLevel: csOut.level,
      csharpCompressionSource: csOut.source,
      csharpCompressionAnchorPath: csOut.anchorPath,
      aiVerdict: aiOut.aiVerdict,
      aiVerdictSource: aiOut.aiVerdictSource,
      aiAnchorPath: aiOut.aiAnchorPath,
      isAiExcluded: aiOut.isAiExcluded,
      isAiDemotedToMeta: aiOut.isAiDemotedToMeta,
    };
  });
}

export function recompileAndRecalculate(state: NodeComputeContext): {
  compiledCustomMatchers: CompiledCustomMatcher[];
  nodes: FileNode[];
} {
  const rootName = state.nodes.find((n) => n.depth === 0)?.relativePath ?? null;
  const activePatterns = state.localFilters.customPatterns.filter((p) => p.isActive);
  const compiled = activePatterns.map((p) => compileCustomPatternMatcher(p, rootName));

  const tempState: NodeComputeContext = { ...state, compiledCustomMatchers: compiled };

  return {
    compiledCustomMatchers: compiled,
    nodes: computeNodes(tempState),
  };
}