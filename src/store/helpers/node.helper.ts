import type {
  FileNode,
  GlobalSettings,
  LocalFilters,
  ExtensionStat,
  GitignoreScopeMap,
  IgnoreInfo,
  OutputMode,
  OutputModeSource,
} from '@/core/types/file.types';
import type {
  CSharpCompressionLevel,
  HierarchicalOverrideSource,
} from '@/core/types/csharp-compression.types';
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

  const globallyIgnoredInfoByDirId = new Map<string, IgnoreInfo>();
  const locallyIgnoredInfoByDirId = new Map<string, IgnoreInfo>();
  const activeScopesByDirId = new Map<string, ScopeEntry[]>();
  const selectedDirMap = new Map<string, boolean>();

  const rootRules = gitignoreScopes[''];
  const rootScopeStack: ScopeEntry[] =
    globalSettings.useGitignore && rootRules && rootRules.length > 0
      ? [{ scopeDir: '', rules: rootRules }]
      : [];

  const overrides = localFilters.outputModeOverrides ?? {};
  const resolvedModeMap = new Map<string, { mode: OutputMode; anchorPath: string | null }>();

  const defaultCsLevel: CSharpCompressionLevel =
    localFilters.defaultCSharpCompressionLevel ?? 'compact';
  const csOverrides = localFilters.csharpCompressionOverrides ?? {};
  const resolvedCsMap = new Map<
    string,
    { level: CSharpCompressionLevel; anchorPath: string | null }
  >();

  return state.nodes.map((node) => {
    let isGloballyIgnored = false;
    let isLocallyIgnored = false;
    let globalIgnoreInfo: IgnoreInfo | undefined;
    let localIgnoreInfo: IgnoreInfo | undefined;

    if (node.depth === 0) {
      // Workspace root must NEVER self-exclude via ignoredPaths or .gitignore rules
      if (node.isDirectory) {
        activeScopesByDirId.set(node.id, rootScopeStack);
      }
    } else {
      const projectRelPath = getProjectRelativePath(node, rootName, sourceMode);
      const parentGlobalIgnore = node.parentId
        ? globallyIgnoredInfoByDirId.get(node.parentId)
        : undefined;
      const parentLocalIgnore = node.parentId
        ? locallyIgnoredInfoByDirId.get(node.parentId)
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
            ? (activeScopesByDirId.get(node.parentId) ?? rootScopeStack)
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
          globallyIgnoredInfoByDirId.set(node.id, globalIgnoreInfo);
        }
        if (isLocallyIgnored && localIgnoreInfo) {
          locallyIgnoredInfoByDirId.set(node.id, localIgnoreInfo);
        }
        if (!isGloballyIgnored && globalSettings.useGitignore) {
          const parentScopes = node.parentId
            ? (activeScopesByDirId.get(node.parentId) ?? rootScopeStack)
            : rootScopeStack;
          const ownRules = gitignoreScopes[projectRelPath];
          const dirScopes =
            ownRules && ownRules.length > 0
              ? [...parentScopes, { scopeDir: projectRelPath, rules: ownRules }]
              : parentScopes;
          activeScopesByDirId.set(node.id, dirScopes);
        }
      }
    }

    const wasIgnored = node.isIgnored;
    const isIgnored = isGloballyIgnored || isLocallyIgnored;
    const ignoreInfo = globalIgnoreInfo ?? localIgnoreInfo;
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

    // O(N) top-down longest-prefix outputMode resolution
    const parentModeState = node.parentId
      ? (resolvedModeMap.get(node.parentId) ?? { mode: 'full' as OutputMode, anchorPath: null })
      : { mode: 'full' as OutputMode, anchorPath: null };

    const directOverride = overrides[node.relativePath];
    let outputMode: OutputMode;
    let outputModeSource: OutputModeSource;
    let outputModeAnchorPath: string | null;

    if (directOverride !== undefined) {
      outputMode = directOverride;
      outputModeSource = 'direct';
      outputModeAnchorPath = node.relativePath;
    } else {
      outputMode = parentModeState.mode;
      outputModeSource = parentModeState.anchorPath ? 'inherited' : 'default';
      outputModeAnchorPath = parentModeState.anchorPath;
    }

    if (node.isDirectory) {
      resolvedModeMap.set(node.id, { mode: outputMode, anchorPath: outputModeAnchorPath });
    }

    // O(N) top-down longest-prefix C# compression level resolution
    const parentCsState = node.parentId
      ? (resolvedCsMap.get(node.parentId) ?? { level: defaultCsLevel, anchorPath: null })
      : { level: defaultCsLevel, anchorPath: null };

    const isCsFile = !node.isDirectory && node.name.toLowerCase().endsWith('.cs');
    let csharpCompressionLevel: CSharpCompressionLevel = 'none';
    let csharpCompressionSource: HierarchicalOverrideSource = 'default';
    let csharpCompressionAnchorPath: string | null = null;

    if (node.isDirectory || isCsFile) {
      const directCs = csOverrides[node.relativePath];
      if (directCs !== undefined) {
        csharpCompressionLevel = directCs;
        csharpCompressionSource = 'direct';
        csharpCompressionAnchorPath = node.relativePath;
      } else {
        csharpCompressionLevel = parentCsState.level;
        csharpCompressionSource = parentCsState.anchorPath ? 'inherited' : 'default';
        csharpCompressionAnchorPath = parentCsState.anchorPath;
      }

      if (node.isDirectory) {
        resolvedCsMap.set(node.id, {
          level: csharpCompressionLevel,
          anchorPath: csharpCompressionAnchorPath,
        });
      }
    }

    return {
      ...node,
      isGloballyIgnored,
      isLocallyIgnored,
      isIgnored,
      ignoreInfo,
      isSelected,
      outputMode,
      outputModeSource,
      outputModeAnchorPath,
      csharpCompressionLevel,
      csharpCompressionSource,
      csharpCompressionAnchorPath,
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