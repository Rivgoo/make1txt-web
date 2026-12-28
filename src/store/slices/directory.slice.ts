import type { StateCreator } from 'zustand';
import type { FileStore, DirectorySlice } from '../store.types';
import type { FileNode, GitignoreScopeMap, LocalFilters } from '@/core/types/file.types';
import {
  requestDirectoryAccess,
  readDirectoryRecursively,
  verifyAndProbeDirectory,
  type DirectoryScanContext,
} from '@/core/services/FileSystemService';
import {
  analyzeMigrationCompatibility,
  rebaseSavedLocalFilters,
} from '@/core/services/ProfileMigrationService';
import {
  getProjectRelativePath,
  parseGitignoreContent,
  type ScopeEntry,
} from '@/core/services/IgnoreService';
import { buildExtMap, recompileAndRecalculate } from '../helpers/node.helper';
import { mergeGlobalSettings, saveGlobalSettings } from '../helpers/settings.helper';
import { PREDEFINED_OPTIMIZATION_RULES } from '@/core/constants/optimization.constants';
import { IdeSyncService } from '@/core/services/IdeSyncService';
import { reconcileFileTree } from '@/core/utils/reconcile.utils';
import { pruneOrphanedOutputOverrides } from '@/core/utils/output-mode.utils';
import { pruneOrphanedOverrides } from '@/core/utils/hierarchical-override.utils';
import { DEFAULT_CSHARP_COMPRESSION_OPTIONS } from '@/core/constants/csharp-compression.constants';
import { computeOptimizationHash } from '@/core/utils/optimization.utils';
import { DEFAULT_FILE_NODE_AI_FIELDS } from '@/core/utils/node-eligibility.utils';
import { getAiContainer } from '@/core/ai/aiContainer';
import { DEFAULT_AI_DISPOSITION_POLICY } from '@/core/ai/domain/models/curation.types';
import { buildCompiledRuleSetFromSavedState } from './ai-filter.slice';

function invalidateAiMetaCacheForChangedIds(
  oldNodes: readonly FileNode[],
  reconciledNodes: readonly FileNode[],
  deletedNodeIds: ReadonlySet<string>,
  dirtyNodeIds: ReadonlySet<string>,
): void {
  if (deletedNodeIds.size === 0 && dirtyNodeIds.size === 0) return;
  const affectedPaths = new Set<string>();
  for (const n of oldNodes) {
    if (deletedNodeIds.has(n.id) || dirtyNodeIds.has(n.id)) {
      affectedPaths.add(n.relativePath);
    }
  }
  for (const n of reconciledNodes) {
    if (dirtyNodeIds.has(n.id)) {
      affectedPaths.add(n.relativePath);
    }
  }
  if (affectedPaths.size > 0) {
    getAiContainer().csharpMetaCache.invalidatePaths(affectedPaths);
  }
}

export const createDirectorySlice: StateCreator<FileStore, [], [], DirectorySlice> = (set, get) => ({
  nodes: [],
  isLoading: false,
  isResyncing: false,
  scannedFilesCount: 0,
  rootHandle: null,
  sourceMode: 'browser-fs',
  syncProjectName: null,
  abortController: null,
  isRestoredFromProfile: false,
  activeTab: 'tree',
  generatedText: null,
  generatedZip: null,
  generatedResultFormat: null,
  previewNode: null,
  sessionFileName: null,
  gitignoreSources: {},
  gitignoreScopes: {},
  compiledCustomMatchers: [],
  prunedScanEntries: [],
  scanErrors: [],
  needsRescanForFilterChanges: false,

  setActiveTab: (tab) => set({ activeTab: tab }),
  setGeneratedText: (text) =>
    set({
      generatedText: text,
      generatedZip: text !== null ? null : get().generatedZip,
      generatedResultFormat: text !== null ? 'txt' : get().generatedZip ? 'zip' : null,
      sessionFileName: text !== null ? null : get().sessionFileName,
    }),
  setGeneratedZip: (zip) =>
    set({
      generatedZip: zip,
      generatedText: zip !== null ? null : get().generatedText,
      generatedResultFormat: zip !== null ? 'zip' : get().generatedText ? 'txt' : null,
      sessionFileName: zip !== null ? null : get().sessionFileName,
    }),
  clearGeneratedResult: () =>
    set({
      generatedText: null,
      generatedZip: null,
      generatedResultFormat: null,
      sessionFileName: null,
    }),
  setPreviewNode: (node) => set({ previewNode: node }),
  setSessionFileName: (name) => set({ sessionFileName: name }),

  cancelDirectoryLoad: () => {
    get().abortController?.abort();
    set({ isLoading: false, abortController: null, scannedFilesCount: 0 });
  },

  resyncWorkspace: async () => {
    const { rootHandle, isLoading, isResyncing, globalSettings, cancelTokenization, nodes } = get();
    if (isLoading || isResyncing) throw new Error('ALREADY_LOADING');
    if (!rootHandle) throw new Error('NO_DIRECTORY_LOADED');

    cancelTokenization();
    set({ isResyncing: true });

    try {
      await verifyAndProbeDirectory(rootHandle);

      const scanContext: DirectoryScanContext = {
        useGitignore: globalSettings.useGitignore,
        pruneIgnoredOnRead: globalSettings.pruneIgnoredOnRead,
        ignoredPaths: globalSettings.ignoredPaths,
        ignoredExtensions: globalSettings.ignoredExtensions,
        gitignoreSources: {},
        gitignoreScopes: {},
        prunedEntries: [],
        scanErrors: [],
      };

      const existingRoot = nodes.find((n) => n.depth === 0) || nodes[0];
      const rootId = existingRoot ? existingRoot.id : crypto.randomUUID();
      const rootNode: FileNode = {
        id: rootId,
        name: rootHandle.name,
        relativePath: rootHandle.name,
        isDirectory: true,
        sizeBytes: 0,
        handle: rootHandle,
        depth: 0,
        parentId: null,
        isSelected: existingRoot ? existingRoot.isSelected : true,
        isIgnored: false,
        isGloballyIgnored: false,
        isLocallyIgnored: false,
        isExpanded: existingRoot ? existingRoot.isExpanded : true,
        outputMode: 'full',
        outputModeSource: 'default',
        outputModeAnchorPath: null,
        csharpCompressionLevel: 'none',
        csharpCompressionSource: 'default',
        csharpCompressionAnchorPath: null,
        ...DEFAULT_FILE_NODE_AI_FIELDS,
      };

      const rawChildren = await readDirectoryRecursively(
        rootHandle,
        undefined,
        undefined,
        scanContext,
        { count: 0 },
        rootHandle.name,
        1,
        rootId,
        '',
        [],
      );

      const freshlyScannedNodes = [rootNode, ...rawChildren];
      const previousNodes = get().nodes;

      const { reconciledNodes, dirtyNodeIds, deletedNodeIds, stats } = reconcileFileTree({
        oldNodes: previousNodes,
        newScannedNodes: freshlyScannedNodes,
        globalSettings,
        localFilters: get().localFilters,
        gitignoreScopes: scanContext.gitignoreScopes,
      });

      get().pruneAndInvalidateTokens(deletedNodeIds, dirtyNodeIds);
      invalidateAiMetaCacheForChangedIds(
        previousNodes,
        reconciledNodes,
        deletedNodeIds,
        dirtyNodeIds,
      );

      const currentPreview = get().previewNode;
      if (currentPreview) {
        if (deletedNodeIds.has(currentPreview.id)) {
          set({ previewNode: null });
        } else {
          const updatedPreview = reconciledNodes.find((n) => n.id === currentPreview.id);
          if (updatedPreview) set({ previewNode: updatedPreview });
        }
      }

      const extMap = buildExtMap(
        reconciledNodes,
        globalSettings,
        get().localFilters.extensions,
        'browser-fs',
      );

      const hasCsFiles = reconciledNodes.some(
        (n) => !n.isDirectory && n.name.toLowerCase().endsWith('.cs'),
      );
      const currentCsChoice = get().localFilters?.enableCSharpAnalysis ?? true;
      const finalEnableCSharp = hasCsFiles ? currentCsChoice : false;

      const existingPaths = new Set(reconciledNodes.map((n) => n.relativePath));
      const prunedOverrides = pruneOrphanedOutputOverrides(
        get().localFilters.outputModeOverrides ?? {},
        reconciledNodes,
      );
      const prunedCsOverrides = pruneOrphanedOverrides(
        get().localFilters.csharpCompressionOverrides ?? {},
        existingPaths,
      );

      // Reconcile orthogonal AI filter state (prune dead overrides/grounding targets & flag drift)
      get().reconcileAiFilterOnResync(
        existingPaths,
        stats.addedCount,
        stats.deletedCount,
      );

      const nextState = {
        ...get(),
        nodes: reconciledNodes,
        gitignoreSources: scanContext.gitignoreSources,
        gitignoreScopes: scanContext.gitignoreScopes,
        prunedScanEntries: scanContext.prunedEntries,
        scanErrors: scanContext.scanErrors,
        needsRescanForFilterChanges: false,
        localFilters: {
          ...get().localFilters,
          extensions: extMap,
          outputModeOverrides: prunedOverrides,
          csharpCompressionOverrides: prunedCsOverrides,
          enableCSharpAnalysis: finalEnableCSharp,
        },
        isResyncing: false,
      };

      set({ ...nextState, ...recompileAndRecalculate(nextState) });
      get().evaluateTokenization();

      return stats;
    } catch (error) {
      set({ isResyncing: false });
      throw error;
    }
  },

  resyncSubtree: async (targetNodeId: string) => {
    const { nodes, isLoading, isResyncing, globalSettings, cancelTokenization, sourceMode } = get();
    if (isLoading || isResyncing) throw new Error('ALREADY_LOADING');

    const targetNode = nodes.find((n) => n.id === targetNodeId);
    if (!targetNode || !targetNode.isDirectory || !targetNode.handle) {
      throw new Error('INVALID_TARGET_NODE');
    }

    if (targetNode.depth === 0) {
      return get().resyncWorkspace();
    }

    cancelTokenization();
    set({ isResyncing: true });

    try {
      const dirHandle = targetNode.handle as FileSystemDirectoryHandle;
      await verifyAndProbeDirectory(dirHandle);

      const rootName = nodes.find((n) => n.depth === 0)?.relativePath ?? null;
      const targetProjectRel = getProjectRelativePath(targetNode, rootName, sourceMode);

      const existingSources = { ...get().gitignoreSources };
      const existingScopes: GitignoreScopeMap = { ...get().gitignoreScopes };

      // Collect active ancestor scopes (strictly shallower than targetProjectRel)
      const ancestorScopeStack: ScopeEntry[] = Object.keys(existingScopes)
        .filter(
          (scopeDir) =>
            scopeDir === '' || targetProjectRel.startsWith(`${scopeDir}/`),
        )
        .sort((a, b) => a.length - b.length)
        .map((scopeDir) => ({ scopeDir, rules: existingScopes[scopeDir] }))
        .filter((entry) => entry.rules.length > 0);

      // Remove stale .gitignore entries inside target subtree before re-scanning it
      const subScopePrefix = `${targetProjectRel}/`;
      for (const key of Object.keys(existingSources)) {
        if (key === targetProjectRel || key.startsWith(subScopePrefix)) {
          delete existingSources[key];
        }
      }
      for (const key of Object.keys(existingScopes)) {
        if (key === targetProjectRel || key.startsWith(subScopePrefix)) {
          delete existingScopes[key];
        }
      }

      const subtreeScanContext: DirectoryScanContext = {
        useGitignore: globalSettings.useGitignore,
        pruneIgnoredOnRead: globalSettings.pruneIgnoredOnRead,
        ignoredPaths: globalSettings.ignoredPaths,
        ignoredExtensions: globalSettings.ignoredExtensions,
        gitignoreSources: existingSources,
        gitignoreScopes: existingScopes,
        prunedEntries: [],
        scanErrors: [],
      };

      const rawChildren = await readDirectoryRecursively(
        dirHandle,
        undefined,
        undefined,
        subtreeScanContext,
        { count: 0 },
        targetNode.relativePath,
        targetNode.depth + 1,
        targetNode.id,
        targetProjectRel,
        ancestorScopeStack,
      );

      const freshlyScannedSubtree: FileNode[] = [
        { ...targetNode, handle: dirHandle },
        ...rawChildren,
      ];

      const previousNodes = get().nodes;
      const { reconciledNodes, dirtyNodeIds, deletedNodeIds, stats } = reconcileFileTree({
        oldNodes: previousNodes,
        newScannedNodes: freshlyScannedSubtree,
        targetSubtreeRootPath: targetNode.relativePath,
        globalSettings,
        localFilters: get().localFilters,
        gitignoreScopes: subtreeScanContext.gitignoreScopes,
      });

      get().pruneAndInvalidateTokens(deletedNodeIds, dirtyNodeIds);
      invalidateAiMetaCacheForChangedIds(
        previousNodes,
        reconciledNodes,
        deletedNodeIds,
        dirtyNodeIds,
      );

      const currentPreview = get().previewNode;
      if (currentPreview) {
        if (deletedNodeIds.has(currentPreview.id)) {
          set({ previewNode: null });
        } else {
          const updatedPreview = reconciledNodes.find((n) => n.id === currentPreview.id);
          if (updatedPreview) set({ previewNode: updatedPreview });
        }
      }

      const subtreePathPrefix = `${targetNode.relativePath}/`;
      const isInSubtreePath = (p: string) =>
        p === targetNode.relativePath || p.startsWith(subtreePathPrefix);

      const mergedPruned = [
        ...get().prunedScanEntries.filter((e) => !isInSubtreePath(e.relativePath)),
        ...subtreeScanContext.prunedEntries,
      ];
      const mergedErrors = [
        ...get().scanErrors.filter((e) => !isInSubtreePath(e.relativePath)),
        ...subtreeScanContext.scanErrors,
      ];

      const extMap = buildExtMap(
        reconciledNodes,
        globalSettings,
        get().localFilters.extensions,
        sourceMode,
      );

      const hasCsFiles = reconciledNodes.some(
        (n) => !n.isDirectory && n.name.toLowerCase().endsWith('.cs'),
      );
      const currentCsChoice = get().localFilters?.enableCSharpAnalysis ?? true;
      const finalEnableCSharp = hasCsFiles ? currentCsChoice : false;

      const existingPaths = new Set(reconciledNodes.map((n) => n.relativePath));
      const prunedOverrides = pruneOrphanedOutputOverrides(
        get().localFilters.outputModeOverrides ?? {},
        reconciledNodes,
      );
      const prunedCsOverrides = pruneOrphanedOverrides(
        get().localFilters.csharpCompressionOverrides ?? {},
        existingPaths,
      );

      get().reconcileAiFilterOnResync(
        existingPaths,
        stats.addedCount,
        stats.deletedCount,
      );

      const nextState = {
        ...get(),
        nodes: reconciledNodes,
        gitignoreSources: subtreeScanContext.gitignoreSources,
        gitignoreScopes: subtreeScanContext.gitignoreScopes,
        prunedScanEntries: mergedPruned,
        scanErrors: mergedErrors,
        localFilters: {
          ...get().localFilters,
          extensions: extMap,
          outputModeOverrides: prunedOverrides,
          csharpCompressionOverrides: prunedCsOverrides,
          enableCSharpAnalysis: finalEnableCSharp,
        },
        isResyncing: false,
      };

      set({ ...nextState, ...recompileAndRecalculate(nextState) });
      get().evaluateTokenization();

      return stats;
    } catch (error) {
      set({ isResyncing: false });
      throw error;
    }
  },

  loadFromIdeSync: async (port: string, token: string) => {
    if (get().isLoading) throw new Error('ALREADY_LOADING');

    get().cancelTokenization();
    get().resetWorkspaceAiFilterState();
    getAiContainer().csharpMetaCache.clear();

    set({
      isLoading: true,
      scannedFilesCount: 0,
      activeTab: 'tree',
      previewNode: null,
      generatedText: null,
      generatedZip: null,
      generatedResultFormat: null,
      sessionFileName: null,
      baseMetricsMap: {},
      optimizedMetricsMap: {},
      appliedOptimizationHash: 'none',
      needsManualTokenization: false,
      sourceMode: 'ide-sync',
      rootHandle: null,
      prunedScanEntries: [],
      scanErrors: [],
      needsRescanForFilterChanges: false,
    });

    try {
      const payload = await IdeSyncService.fetchContext(port, token);
      const { projectName, files } = payload;

      const gitignoreSources: Record<string, string> = {};
      const gitignoreScopes: GitignoreScopeMap = {};

      for (const file of files) {
        const normPath = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
        if (normPath === '.gitignore' || normPath.endsWith('/.gitignore')) {
          const scopeDir =
            normPath === '.gitignore' ? '' : normPath.slice(0, -'/.gitignore'.length);
          gitignoreSources[scopeDir] = file.content;
          gitignoreScopes[scopeDir] = parseGitignoreContent(
            file.content,
            scopeDir,
            normPath,
          );
        }
      }

      const rawNodes: FileNode[] = [];
      const dirMap = new Map<string, FileNode>();

      const rootId = crypto.randomUUID();
      const rootNode: FileNode = {
        id: rootId,
        name: projectName || 'project',
        relativePath: projectName || 'project',
        isDirectory: true,
        sizeBytes: 0,
        handle: null,
        depth: 0,
        parentId: null,
        isSelected: true,
        isIgnored: false,
        isGloballyIgnored: false,
        isLocallyIgnored: false,
        isExpanded: true,
        outputMode: 'full',
        outputModeSource: 'default',
        outputModeAnchorPath: null,
        csharpCompressionLevel: 'none',
        csharpCompressionSource: 'default',
        csharpCompressionAnchorPath: null,
        ...DEFAULT_FILE_NODE_AI_FIELDS,
      };

      rawNodes.push(rootNode);
      dirMap.set('', rootNode);

      files.forEach((file) => {
        const normPath = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
        const parts = normPath.split('/');
        const fileName = parts.pop()!;

        let currentPath = '';
        let parentId: string = rootId;
        let depth = 1;

        for (const part of parts) {
          currentPath = currentPath ? `${currentPath}/${part}` : part;

          if (!dirMap.has(currentPath)) {
            const dirNode: FileNode = {
              id: crypto.randomUUID(),
              name: part,
              relativePath: currentPath,
              isDirectory: true,
              sizeBytes: 0,
              handle: null,
              depth,
              parentId,
              isSelected: true,
              isIgnored: false,
              isGloballyIgnored: false,
              isLocallyIgnored: false,
              isExpanded: false,
              outputMode: 'full',
              outputModeSource: 'default',
              outputModeAnchorPath: null,
              csharpCompressionLevel: 'none',
              csharpCompressionSource: 'default',
              csharpCompressionAnchorPath: null,
              ...DEFAULT_FILE_NODE_AI_FIELDS,
            };
            rawNodes.push(dirNode);
            dirMap.set(currentPath, dirNode);
          }
          parentId = dirMap.get(currentPath)!.id;
          depth++;
        }

        rawNodes.push({
          id: crypto.randomUUID(),
          name: fileName,
          relativePath: normPath,
          isDirectory: false,
          sizeBytes: file.size,
          handle: null,
          content: file.content,
          depth,
          parentId,
          isSelected: true,
          isIgnored: false,
          isGloballyIgnored: false,
          isLocallyIgnored: false,
          isExpanded: false,
          outputMode: 'full',
          outputModeSource: 'default',
          outputModeAnchorPath: null,
          csharpCompressionLevel: 'none',
          csharpCompressionSource: 'default',
          csharpCompressionAnchorPath: null,
          ...DEFAULT_FILE_NODE_AI_FIELDS,
        });
      });

      set({ scannedFilesCount: rawNodes.length });

      const activeGlobalSettings = get().globalSettings;
      const extMap = buildExtMap(rawNodes, activeGlobalSettings, {}, 'ide-sync');

      const hasCsFiles = rawNodes.some(
        (n) => !n.isDirectory && n.name.toLowerCase().endsWith('.cs'),
      );
      const currentChoice = get().localFilters?.enableCSharpAnalysis ?? true;
      const finalEnableCSharp = hasCsFiles ? currentChoice : false;

      const resolvedProjectName = projectName || 'project';
      const initialState = {
        ...get(),
        syncProjectName: resolvedProjectName,
        gitignoreSources,
        gitignoreScopes,
        isRestoredFromProfile: false,
        localFilters: {
          ...get().localFilters,
          extensions: extMap,
          enableCSharpAnalysis: finalEnableCSharp,
        },
        nodes: rawNodes,
        isLoading: false,
        activeTab: 'tree' as const,
      };

      set({ ...initialState, ...recompileAndRecalculate(initialState) });
      get().evaluateTokenization();
      void get().loadAiSessionHistoryForWorkspace(resolvedProjectName);
    } catch (error) {
      set({ isLoading: false, scannedFilesCount: 0, sourceMode: 'browser-fs' });
      throw error;
    }
  },

  loadDirectory: async () => {
    if (get().isLoading) throw new Error('ALREADY_LOADING');
    const handle = await requestDirectoryAccess();
    await get().loadDirectoryFromHandle(handle, undefined, false);
  },

  loadDirectoryFromHandle: async (handle, applyProfile, isRestored = false) => {
    if (get().isLoading) throw new Error('ALREADY_LOADING');

    // Verify permission & physical existence BEFORE mutating/clearing the current workspace
    await verifyAndProbeDirectory(handle);

    get().cancelTokenization();
    get().resetWorkspaceAiFilterState();
    getAiContainer().csharpMetaCache.clear();

    const controller = new AbortController();

    set({
      isLoading: true,
      scannedFilesCount: 0,
      activeTab: 'tree',
      previewNode: null,
      generatedText: null,
      generatedZip: null,
      generatedResultFormat: null,
      sessionFileName: null,
      abortController: controller,
      baseMetricsMap: {},
      optimizedMetricsMap: {},
      appliedOptimizationHash: 'none',
      needsManualTokenization: false,
      sourceMode: 'browser-fs',
      syncProjectName: null,
      prunedScanEntries: [],
      scanErrors: [],
      needsRescanForFilterChanges: false,
    });

    try {
      let activeGlobalSettings = get().globalSettings;
      if (applyProfile) {
        activeGlobalSettings = mergeGlobalSettings(applyProfile.settings);
        set({ globalSettings: activeGlobalSettings });
        saveGlobalSettings(activeGlobalSettings);
      }

      const scanContext: DirectoryScanContext = {
        useGitignore: activeGlobalSettings.useGitignore,
        pruneIgnoredOnRead: activeGlobalSettings.pruneIgnoredOnRead,
        ignoredPaths: activeGlobalSettings.ignoredPaths,
        ignoredExtensions: activeGlobalSettings.ignoredExtensions,
        gitignoreSources: {},
        gitignoreScopes: {},
        prunedEntries: [],
        scanErrors: [],
      };

      const rootId = crypto.randomUUID();
      const rootNode: FileNode = {
        id: rootId,
        name: handle.name,
        relativePath: handle.name,
        isDirectory: true,
        sizeBytes: 0,
        handle,
        depth: 0,
        parentId: null,
        isSelected: true,
        isIgnored: false,
        isGloballyIgnored: false,
        isLocallyIgnored: false,
        isExpanded: true,
        outputMode: 'full',
        outputModeSource: 'default',
        outputModeAnchorPath: null,
        csharpCompressionLevel: 'none',
        csharpCompressionSource: 'default',
        csharpCompressionAnchorPath: null,
        ...DEFAULT_FILE_NODE_AI_FIELDS,
      };

      const rawChildren = await readDirectoryRecursively(
        handle,
        (count) => set({ scannedFilesCount: count }),
        controller.signal,
        scanContext,
        { count: 0 },
        handle.name,
        1,
        rootId,
        '',
        [],
      );

      const rawNodes = [rootNode, ...rawChildren];
      const extMap = buildExtMap(rawNodes, activeGlobalSettings, {}, 'browser-fs');

      const hasCsFiles = rawNodes.some(
        (n) => !n.isDirectory && n.name.toLowerCase().endsWith('.cs'),
      );

      let localFiltersToApply: Partial<LocalFilters> = {};
      let migrationReport = get().lastMigrationReport;
      let restoredAiPatch: Partial<FileStore> = {};

      if (applyProfile) {
        const oldRoot = applyProfile.directoryName ?? null;
        const shouldRebase = oldRoot !== handle.name;
        const savedFilters = shouldRebase
          ? rebaseSavedLocalFilters(applyProfile.localFilters, oldRoot, handle.name).filters
          : applyProfile.localFilters;

        Object.keys(extMap).forEach((ext) => {
          extMap[ext].isActive = !savedFilters.hiddenExtensions.includes(ext);
        });

        localFiltersToApply = {
          customPatterns: savedFilters.customPatterns,
          outputModeOverrides: savedFilters.outputModeOverrides ?? {},
          showGloballyIgnored: savedFilters.showGloballyIgnored ?? false,
          showLocallyIgnored: savedFilters.showLocallyIgnored ?? true,
          showEmptyFolders: savedFilters.showEmptyFolders ?? false,
          generateTree: savedFilters.generateTree ?? true,
          treeIncludeIgnored: savedFilters.treeIncludeIgnored ?? false,
          isOptimizationEnabled: savedFilters.isOptimizationEnabled ?? false,
          isOptimizationDirty: savedFilters.isOptimizationDirty ?? false,
          optimizationRules: savedFilters.optimizationRules ?? PREDEFINED_OPTIMIZATION_RULES,
          enableCSharpAnalysis: hasCsFiles ? (savedFilters.enableCSharpAnalysis ?? true) : false,
          isCSharpCompressionEnabled: savedFilters.isCSharpCompressionEnabled ?? false,
          defaultCSharpCompressionLevel: savedFilters.defaultCSharpCompressionLevel ?? 'compact',
          csharpCompressionOverrides: savedFilters.csharpCompressionOverrides ?? {},
          csharpCompressionOptions: {
            ...DEFAULT_CSHARP_COMPRESSION_OPTIONS,
            ...(savedFilters.csharpCompressionOptions ?? {}),
          },
        };

        if (savedFilters.aiFilterState) {
          const savedAi = savedFilters.aiFilterState;
          const filePaths = rawNodes
            .filter((n) => !n.isDirectory)
            .map((n) => n.relativePath);
          restoredAiPatch = {
            isAiFilterActive: savedAi.isActive,
            activeAiSession: null,
            aiCompiledRuleSet: buildCompiledRuleSetFromSavedState(savedAi, filePaths),
            aiDispositionPolicy: {
              ...DEFAULT_AI_DISPOSITION_POLICY,
              ...savedAi.dispositionPolicy,
            },
            aiUserOverrides: { ...savedAi.userOverrides },
            showAiExcludedInTree: savedAi.showAiExcludedInTree ?? true,
            aiRestoredTaskSummary: savedAi.taskSummary ?? null,
            aiRestoredModelId: savedAi.modelId ?? null,
          };
        }

        if (shouldRebase) {
          const existingPaths = new Set(rawNodes.map((n) => n.relativePath));
          const report = analyzeMigrationCompatibility(
            savedFilters,
            existingPaths,
            oldRoot,
            handle.name,
          );
          if (report.matchedPaths.length > 0 || report.orphanedPaths.length > 0) {
            migrationReport = report;
          } else {
            migrationReport = null;
          }
        } else {
          migrationReport = null;
        }
      } else {
        migrationReport = null;
      }

      const currentChoice = get().localFilters?.enableCSharpAnalysis ?? true;
      const finalEnableCSharp = hasCsFiles
        ? (localFiltersToApply.enableCSharpAnalysis ?? currentChoice)
        : false;

      const resolvedOptEnabled = localFiltersToApply.isOptimizationEnabled ?? false;
      const resolvedOptRules =
        localFiltersToApply.optimizationRules ?? PREDEFINED_OPTIMIZATION_RULES;
      const initialAppliedHash = resolvedOptEnabled
        ? computeOptimizationHash(true, resolvedOptRules)
        : 'none';

      const initialState = {
        ...get(),
        ...restoredAiPatch,
        rootHandle: handle,
        gitignoreSources: scanContext.gitignoreSources,
        gitignoreScopes: scanContext.gitignoreScopes,
        prunedScanEntries: scanContext.prunedEntries,
        scanErrors: scanContext.scanErrors,
        needsRescanForFilterChanges: false,
        isRestoredFromProfile: isRestored,
        appliedOptimizationHash: initialAppliedHash,
        appliedOptimizationRules: resolvedOptEnabled ? resolvedOptRules : [],
        localFilters: {
          extensions: extMap,
          customPatterns: localFiltersToApply.customPatterns ?? [],
          outputModeOverrides: localFiltersToApply.outputModeOverrides ?? {},
          showGloballyIgnored: localFiltersToApply.showGloballyIgnored ?? false,
          showLocallyIgnored: localFiltersToApply.showLocallyIgnored ?? true,
          showEmptyFolders: localFiltersToApply.showEmptyFolders ?? false,
          generateTree: localFiltersToApply.generateTree ?? true,
          treeIncludeIgnored: localFiltersToApply.treeIncludeIgnored ?? false,
          isOptimizationEnabled: resolvedOptEnabled,
          isOptimizationDirty: localFiltersToApply.isOptimizationDirty ?? false,
          optimizationRules: resolvedOptRules,
          enableCSharpAnalysis: finalEnableCSharp,
          isCSharpCompressionEnabled: localFiltersToApply.isCSharpCompressionEnabled ?? false,
          defaultCSharpCompressionLevel:
            localFiltersToApply.defaultCSharpCompressionLevel ?? 'compact',
          csharpCompressionOverrides: localFiltersToApply.csharpCompressionOverrides ?? {},
          csharpCompressionOptions:
            localFiltersToApply.csharpCompressionOptions ?? {
              ...DEFAULT_CSHARP_COMPRESSION_OPTIONS,
            },
        },
        nodes: rawNodes,
        isLoading: false,
        abortController: null,
        activeTab: 'tree' as const,
        lastMigrationReport: migrationReport,
      };

      set({ ...initialState, ...recompileAndRecalculate(initialState) });
      get().evaluateTokenization();
      void get().loadAiSessionHistoryForWorkspace(handle.name);
    } catch (error) {
      set({ isLoading: false, scannedFilesCount: 0, abortController: null });
      if (error instanceof Error && error.message === 'Scanning cancelled') {
        throw new Error('CANCELLED');
      }
      throw error;
    }
  },
});