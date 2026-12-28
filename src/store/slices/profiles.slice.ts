import type { StateCreator } from 'zustand';
import type { FileStore, ProfilesSlice } from '../store.types';
import type { Profile, SavedLocalFilters } from '@/core/types/file.types';
import type {
  DirectoryHealthStatus,
  MigrationCompatibilityReport,
  ProfileHealthRecord,
} from '@/core/types/profile-migration.types';
import { ALL_RULE_CATEGORIES } from '@/core/types/profile-migration.types';
import { dbService } from '@/core/services/DatabaseService';
import {
  probeDirectoryHandleHealth,
  requestDirectoryAccess,
  verifyAndProbeDirectory,
} from '@/core/services/FileSystemService';
import {
  analyzeMigrationCompatibility,
  applyRulesBundleToFilters,
  canonicalizeSavedLocalFilters,
  exportProfilesToJsonString,
  exportRulesToBundle,
  parseAndValidateRulesBundle,
  parseImportedProfilesJson,
  rebaseSavedLocalFilters,
} from '@/core/services/ProfileMigrationService';
import { recompileAndRecalculate } from '../helpers/node.helper';
import { mergeGlobalSettings, saveGlobalSettings } from '../helpers/settings.helper';
import { PREDEFINED_OPTIMIZATION_RULES } from '@/core/constants/optimization.constants';
import { computeOptimizationHash } from '@/core/utils/optimization.utils';
import { DEFAULT_CSHARP_COMPRESSION_OPTIONS } from '@/core/constants/csharp-compression.constants';
import {
  DEFAULT_AI_DISPOSITION_POLICY,
  type AiReviewLeaning,
  type CompiledRuleMeta,
} from '@/core/ai/domain/models/curation.types';
import type { SavedAiFilterState } from '@/core/ai/domain/models/session.types';
import { buildCompiledRuleSetFromSavedState } from './ai-filter.slice';

/**
 * Extracts a strictly secret-free portable AI filter rule snapshot from live store state.
 * Never touches WebCryptoKeyVault or API keys.
 */
function snapshotCurrentAiFilterState(
  state: FileStore,
): SavedAiFilterState | undefined {
  const compiled = state.aiCompiledRuleSet;
  if (!compiled) return undefined;

  const ruleReasons: Record<string, string> = {};
  const reviewLeanings: Record<string, AiReviewLeaning> = {};
  for (const [path, meta] of Object.entries(compiled.ruleMetadataMap)) {
    if (meta.reason) ruleReasons[path] = meta.reason;
    if (meta.leaning) reviewLeanings[path] = meta.leaning;
  }

  const rawBrief = state.activeAiSession?.taskBrief.rawText.trim();
  const taskSummary = rawBrief
    ? rawBrief.length > 140
      ? `${rawBrief.slice(0, 137)}...`
      : rawBrief
    : (state.aiRestoredTaskSummary ?? undefined);
  const modelId =
    state.activeAiSession?.modelId ?? state.aiRestoredModelId ?? undefined;

  return {
    isActive: state.isAiFilterActive,
    defaultVerdict: compiled.defaultVerdict,
    ruleMap: { ...compiled.ruleMap },
    ruleReasons,
    reviewLeanings,
    userOverrides: { ...state.aiUserOverrides },
    dispositionPolicy: {
      ...DEFAULT_AI_DISPOSITION_POLICY,
      ...state.aiDispositionPolicy,
    },
    showAiExcludedInTree: state.showAiExcludedInTree,
    ...(taskSummary ? { taskSummary } : {}),
    ...(modelId ? { modelId } : {}),
  };
}

function snapshotCurrentLocalFilters(state: FileStore): SavedLocalFilters {
  const { localFilters } = state;
  const hiddenExtensions = Object.entries(localFilters.extensions)
    .filter(([, stat]) => !stat.isActive)
    .map(([ext]) => ext);

  const aiFilterState = snapshotCurrentAiFilterState(state);

  return {
    hiddenExtensions,
    customPatterns: localFilters.customPatterns,
    outputModeOverrides: localFilters.outputModeOverrides ?? {},
    showGloballyIgnored: localFilters.showGloballyIgnored,
    showLocallyIgnored: localFilters.showLocallyIgnored,
    showEmptyFolders: localFilters.showEmptyFolders,
    generateTree: localFilters.generateTree,
    treeIncludeIgnored: localFilters.treeIncludeIgnored,
    isOptimizationEnabled: localFilters.isOptimizationEnabled,
    optimizationRules: localFilters.optimizationRules,
    enableCSharpAnalysis: localFilters.enableCSharpAnalysis,
    isCSharpCompressionEnabled: localFilters.isCSharpCompressionEnabled,
    defaultCSharpCompressionLevel: localFilters.defaultCSharpCompressionLevel,
    csharpCompressionOverrides: localFilters.csharpCompressionOverrides ?? {},
    csharpCompressionOptions: localFilters.csharpCompressionOptions,
    ...(aiFilterState ? { aiFilterState } : {}),
  };
}

function getCurrentRootName(state: FileStore): string | null {
  if (state.rootHandle) return state.rootHandle.name;
  const rootNode = state.nodes.find((n) => n.depth === 0);
  return rootNode ? rootNode.relativePath : null;
}

function applySettingsAndFiltersToWorkspace(
  set: Parameters<StateCreator<FileStore, [], [], ProfilesSlice>>[0],
  get: Parameters<StateCreator<FileStore, [], [], ProfilesSlice>>[1],
  mergedSettings: Profile['settings'],
  savedFilters: SavedLocalFilters,
  migrationReport?: MigrationCompatibilityReport | null,
) {
  set((state) => {
    const newExts = { ...state.localFilters.extensions };
    Object.keys(newExts).forEach((ext) => {
      newExts[ext] = {
        ...newExts[ext],
        isActive: !savedFilters.hiddenExtensions.includes(ext),
      };
    });

    const optEnabled = savedFilters.isOptimizationEnabled ?? false;
    const optRules = savedFilters.optimizationRules ?? PREDEFINED_OPTIMIZATION_RULES;
    const hasCsFiles = state.nodes.some(
      (n) => !n.isDirectory && n.name.toLowerCase().endsWith('.cs'),
    );

    const newLocalFilters = {
      ...state.localFilters,
      extensions: newExts,
      customPatterns: savedFilters.customPatterns ?? [],
      outputModeOverrides: savedFilters.outputModeOverrides ?? {},
      showGloballyIgnored: savedFilters.showGloballyIgnored ?? false,
      showLocallyIgnored: savedFilters.showLocallyIgnored ?? true,
      showEmptyFolders: savedFilters.showEmptyFolders ?? false,
      generateTree: savedFilters.generateTree ?? true,
      treeIncludeIgnored: savedFilters.treeIncludeIgnored ?? false,
      isOptimizationEnabled: optEnabled,
      isOptimizationDirty: false,
      optimizationRules: optRules,
      enableCSharpAnalysis: hasCsFiles
        ? (savedFilters.enableCSharpAnalysis ?? state.localFilters.enableCSharpAnalysis)
        : false,
      isCSharpCompressionEnabled: savedFilters.isCSharpCompressionEnabled ?? false,
      defaultCSharpCompressionLevel: savedFilters.defaultCSharpCompressionLevel ?? 'compact',
      csharpCompressionOverrides: savedFilters.csharpCompressionOverrides ?? {},
      csharpCompressionOptions: {
        ...DEFAULT_CSHARP_COMPRESSION_OPTIONS,
        ...(savedFilters.csharpCompressionOptions ?? {}),
      },
    };

    const currentAiSnap = snapshotCurrentAiFilterState(state);
    const incomingAi = savedFilters.aiFilterState;
    const aiChanged =
      JSON.stringify(currentAiSnap ?? null) !== JSON.stringify(incomingAi ?? null);

    let aiPatch: Partial<FileStore> = {};
    if (aiChanged) {
      if (incomingAi) {
        const activeFilePaths = state.nodes
          .filter((n) => !n.isDirectory && n.depth > 0)
          .map((n) => n.relativePath);
        aiPatch = {
          isAiFilterActive: incomingAi.isActive,
          activeAiSession: null,
          aiCompiledRuleSet: buildCompiledRuleSetFromSavedState(
            incomingAi,
            activeFilePaths,
          ),
          aiDispositionPolicy: {
            ...DEFAULT_AI_DISPOSITION_POLICY,
            ...incomingAi.dispositionPolicy,
          },
          aiUserOverrides: { ...incomingAi.userOverrides },
          showAiExcludedInTree: incomingAi.showAiExcludedInTree ?? true,
          aiRestoredTaskSummary: incomingAi.taskSummary ?? null,
          aiRestoredModelId: incomingAi.modelId ?? null,
        };
      } else {
        aiPatch = {
          isAiFilterActive: false,
          activeAiSession: null,
          aiCompiledRuleSet: null,
          aiDispositionPolicy: { ...DEFAULT_AI_DISPOSITION_POLICY },
          aiUserOverrides: {},
          showAiExcludedInTree: true,
          aiRestoredTaskSummary: null,
          aiRestoredModelId: null,
        };
      }
    }

    const tempState: FileStore = {
      ...state,
      ...aiPatch,
      globalSettings: mergedSettings,
      localFilters: newLocalFilters,
    };

    return {
      ...aiPatch,
      globalSettings: mergedSettings,
      localFilters: newLocalFilters,
      appliedOptimizationHash: optEnabled ? computeOptimizationHash(true, optRules) : 'none',
      appliedOptimizationRules: optEnabled ? optRules : [],
      ...(migrationReport !== undefined ? { lastMigrationReport: migrationReport } : {}),
      ...recompileAndRecalculate(tempState),
    };
  });

  saveGlobalSettings(mergedSettings);
  get().evaluateTokenization();
}

export const createProfilesSlice: StateCreator<FileStore, [], [], ProfilesSlice> = (set, get) => ({
  profiles: [],
  activeProfileId: null,
  activeProfileSnapshot: null,
  hasUnsavedProfileChanges: false,
  profileHealthMap: {},
  lastMigrationReport: null,

  fetchProfiles: async () => {
    const data = await dbService.getAllProfiles();
    set({ profiles: data });
  },

  setProfileHealth: (
    profileId: string,
    status: DirectoryHealthStatus,
    errorMessage?: string,
  ) => {
    set((state) => ({
      profileHealthMap: {
        ...state.profileHealthMap,
        [profileId]: {
          profileId,
          status,
          checkedAt: Date.now(),
          ...(errorMessage ? { errorMessage } : {}),
        },
      },
    }));
  },

  probeProfilesHealth: async (profileIds?: string[]) => {
    const { profiles } = get();
    const targetProfiles = profileIds
      ? profiles.filter((p) => profileIds.includes(p.id))
      : profiles;

    if (targetProfiles.length === 0) return;

    const results = await Promise.all(
      targetProfiles.map(async (profile) => {
        const { status, errorMessage } = await probeDirectoryHandleHealth(
          profile.directoryHandle,
        );
        const record: ProfileHealthRecord = {
          profileId: profile.id,
          status,
          checkedAt: Date.now(),
          ...(errorMessage ? { errorMessage } : {}),
        };
        return [profile.id, record] as const;
      }),
    );

    set((state) => {
      const nextMap = { ...state.profileHealthMap };
      for (const [id, record] of results) {
        nextMap[id] = record;
      }
      return { profileHealthMap: nextMap };
    });
  },

  saveCurrentProfile: async (name, saveDirectory) => {
    const state = get();
    const { rootHandle, globalSettings } = state;
    const savedFilters = snapshotCurrentLocalFilters(state);
    const currentRoot = getCurrentRootName(state);

    const profile: Profile = {
      id: crypto.randomUUID(),
      name,
      lastUsed: Date.now(),
      directoryHandle: saveDirectory && rootHandle ? rootHandle : undefined,
      directoryName: saveDirectory && rootHandle ? rootHandle.name : undefined,
      settings: globalSettings,
      localFilters:
        saveDirectory && rootHandle
          ? savedFilters
          : canonicalizeSavedLocalFilters(savedFilters, currentRoot),
    };

    await dbService.saveProfile(profile);
    await get().fetchProfiles();

    set((s) => ({
      activeProfileId: profile.id,
      activeProfileSnapshot: profile,
      hasUnsavedProfileChanges: false,
      profileHealthMap: {
        ...s.profileHealthMap,
        [profile.id]: {
          profileId: profile.id,
          status: profile.directoryHandle ? 'healthy' : 'unbound',
          checkedAt: Date.now(),
        },
      },
    }));
  },

  loadProfile: async (profile, onBeforeScan) => {
    if (get().isLoading) throw new Error('ALREADY_LOADING');

    if (profile.directoryHandle) {
      // Pre-flight verification BEFORE mutating activeProfileId, lastUsed, or workspace state
      try {
        await verifyAndProbeDirectory(profile.directoryHandle);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'DIR_NOT_FOUND';
        if (msg === 'NO_PERMISSION') {
          get().setProfileHealth(profile.id, 'denied', msg);
        } else {
          get().setProfileHealth(profile.id, 'missing', msg);
        }
        throw err;
      }

      get().setProfileHealth(profile.id, 'healthy');

      // Close modal as soon as pre-flight succeeds so the scan overlay is immediately visible
      onBeforeScan?.();

      const updatedProfile: Profile = { ...profile, lastUsed: Date.now() };
      await dbService.saveProfile(updatedProfile);
      await get().fetchProfiles();

      set({
        activeProfileId: updatedProfile.id,
        activeProfileSnapshot: updatedProfile,
        hasUnsavedProfileChanges: false,
      });

      await get().loadDirectoryFromHandle(profile.directoryHandle, updatedProfile, true);
    } else {
      onBeforeScan?.();
      const updatedProfile: Profile = { ...profile, lastUsed: Date.now() };
      await dbService.saveProfile(updatedProfile);
      await get().fetchProfiles();

      set({
        activeProfileId: updatedProfile.id,
        activeProfileSnapshot: updatedProfile,
        hasUnsavedProfileChanges: false,
      });

      const state = get();
      const currentRoot = getCurrentRootName(state);
      const mergedSettings = mergeGlobalSettings(profile.settings);
      const effectiveFilters = currentRoot
        ? rebaseSavedLocalFilters(profile.localFilters, profile.directoryName ?? null, currentRoot)
            .filters
        : profile.localFilters;

      let report: MigrationCompatibilityReport | null = null;
      if (currentRoot && state.nodes.length > 0) {
        const existingPaths = new Set(state.nodes.map((n) => n.relativePath));
        const analyzed = analyzeMigrationCompatibility(
          effectiveFilters,
          existingPaths,
          profile.directoryName ?? null,
          currentRoot,
        );
        if (analyzed.matchedPaths.length > 0 || analyzed.orphanedPaths.length > 0) {
          report = analyzed;
        }
      }

      applySettingsAndFiltersToWorkspace(set, get, mergedSettings, effectiveFilters, report);
    }
  },

  relinkProfileDirectory: async (profileId, loadAfterRelink = true) => {
    const profile = get().profiles.find((p) => p.id === profileId);
    if (!profile) throw new Error('PROFILE_NOT_FOUND');

    const newHandle = await requestDirectoryAccess();
    await verifyAndProbeDirectory(newHandle);

    const oldRootName = profile.directoryName ?? null;
    const { filters: rebasedFilters } = rebaseSavedLocalFilters(
      profile.localFilters,
      oldRootName,
      newHandle.name,
    );

    const updatedProfile: Profile = {
      ...profile,
      lastUsed: Date.now(),
      directoryHandle: newHandle,
      directoryName: newHandle.name,
      localFilters: rebasedFilters,
    };

    await dbService.saveProfile(updatedProfile);
    await get().fetchProfiles();

    get().setProfileHealth(profileId, 'healthy');

    if (get().activeProfileId === profileId) {
      set({
        activeProfileSnapshot: updatedProfile,
        hasUnsavedProfileChanges: false,
      });
    }

    if (loadAfterRelink) {
      set({
        activeProfileId: updatedProfile.id,
        activeProfileSnapshot: updatedProfile,
        hasUnsavedProfileChanges: false,
      });
      await get().loadDirectoryFromHandle(newHandle, updatedProfile, true);

      const existingPaths = new Set(get().nodes.map((n) => n.relativePath));
      const report = analyzeMigrationCompatibility(
        rebasedFilters,
        existingPaths,
        oldRootName,
        newHandle.name,
      );
      set({ lastMigrationReport: report });
      return report;
    }

    return null;
  },

  migrateProfileDirectory: async (profileId, loadAfterMigrate) => {
    const shouldLoad = loadAfterMigrate ?? get().activeProfileId === profileId;
    return get().relinkProfileDirectory(profileId, shouldLoad);
  },

  detachProfileDirectory: async (profileId) => {
    const profile = get().profiles.find((p) => p.id === profileId);
    if (!profile) return;

    const canonicalFilters = canonicalizeSavedLocalFilters(
      profile.localFilters,
      profile.directoryName ?? null,
    );

    const updatedProfile: Profile = {
      ...profile,
      directoryHandle: undefined,
      directoryName: undefined,
      localFilters: canonicalFilters,
      lastUsed: Date.now(),
    };

    await dbService.saveProfile(updatedProfile);
    await get().fetchProfiles();

    get().setProfileHealth(profileId, 'unbound');

    if (get().activeProfileId === profileId) {
      set({
        activeProfileSnapshot: updatedProfile,
        hasUnsavedProfileChanges: false,
      });
    }
  },

  applyProfileRulesOnly: (profile, strategy = 'replace') => {
    const state = get();
    const currentRoot = getCurrentRootName(state);
    const currentFilters = snapshotCurrentLocalFilters(state);

    const bundle = exportRulesToBundle(
      {
        settings: profile.settings,
        localFilters: profile.localFilters,
        rootName: profile.directoryName ?? null,
        profileName: profile.name,
      },
      ALL_RULE_CATEGORIES,
    );

    const applied = applyRulesBundleToFilters(
      { settings: state.globalSettings, localFilters: currentFilters },
      bundle,
      currentRoot,
      strategy,
    );

    let report: MigrationCompatibilityReport | null = null;
    if (currentRoot && state.nodes.length > 0) {
      const existingPaths = new Set(state.nodes.map((n) => n.relativePath));
      const analyzed = analyzeMigrationCompatibility(
        applied.localFilters,
        existingPaths,
        profile.directoryName ?? null,
        currentRoot,
      );
      if (analyzed.matchedPaths.length > 0 || analyzed.orphanedPaths.length > 0) {
        report = analyzed;
      }
    }

    applySettingsAndFiltersToWorkspace(set, get, applied.settings, applied.localFilters, report);
    return report;
  },

  duplicateProfile: async (profileId, newName, includeDirectory = true) => {
    const source = get().profiles.find((p) => p.id === profileId);
    if (!source) throw new Error('PROFILE_NOT_FOUND');

    const copyName = newName?.trim() || `${source.name} (Copy)`;
    const clonedFilters = includeDirectory
      ? JSON.parse(JSON.stringify(source.localFilters))
      : canonicalizeSavedLocalFilters(source.localFilters, source.directoryName ?? null);

    const duplicated: Profile = {
      id: crypto.randomUUID(),
      name: copyName,
      lastUsed: Date.now(),
      directoryHandle: includeDirectory ? source.directoryHandle : undefined,
      directoryName: includeDirectory ? source.directoryName : undefined,
      settings: JSON.parse(JSON.stringify(source.settings)),
      localFilters: clonedFilters,
    };

    await dbService.saveProfile(duplicated);
    await get().fetchProfiles();

    const sourceHealth = get().profileHealthMap[source.id]?.status;
    get().setProfileHealth(
      duplicated.id,
      includeDirectory ? (sourceHealth ?? (duplicated.directoryHandle ? 'needs-permission' : 'unbound')) : 'unbound',
    );

    return duplicated;
  },

  renameProfile: async (profileId, newName) => {
    const trimmed = newName.trim();
    if (!trimmed) return;

    const profile = get().profiles.find((p) => p.id === profileId);
    if (!profile) return;

    const updatedProfile: Profile = {
      ...profile,
      name: trimmed,
    };

    await dbService.saveProfile(updatedProfile);
    await get().fetchProfiles();

    if (get().activeProfileId === profileId) {
      set({ activeProfileSnapshot: updatedProfile });
    }
  },

  copyProfileRulesToClipboard: async (target, categories) => {
    const state = get();
    let sourceSettings = state.globalSettings;
    let sourceFilters: SavedLocalFilters;
    let rootName: string | null;
    let profileName: string | undefined;

    if (target === 'current') {
      sourceFilters = snapshotCurrentLocalFilters(state);
      rootName = getCurrentRootName(state);
    } else {
      const profile = state.profiles.find((p) => p.id === target);
      if (!profile) throw new Error('PROFILE_NOT_FOUND');
      sourceSettings = profile.settings;
      sourceFilters = profile.localFilters;
      rootName = profile.directoryName ?? null;
      profileName = profile.name;
    }

    const bundle = exportRulesToBundle(
      { settings: sourceSettings, localFilters: sourceFilters, rootName, profileName },
      categories,
    );
    const jsonText = JSON.stringify(bundle, null, 2);

    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(jsonText);
    } else {
      throw new Error('CLIPBOARD_UNAVAILABLE');
    }

    return jsonText;
  },

  pasteRulesFromClipboard: async (target, strategy, rawJson) => {
    let text = rawJson;
    if (text === undefined) {
      if (!navigator.clipboard?.readText) {
        throw new Error('CLIPBOARD_UNAVAILABLE');
      }
      text = await navigator.clipboard.readText();
    }

    const bundle = parseAndValidateRulesBundle(text);

    if (target === 'current') {
      const state = get();
      const currentRoot = getCurrentRootName(state);
      const currentFilters = snapshotCurrentLocalFilters(state);

      const applied = applyRulesBundleToFilters(
        { settings: state.globalSettings, localFilters: currentFilters },
        bundle,
        currentRoot,
        strategy,
      );

      let report: MigrationCompatibilityReport | null = null;
      if (currentRoot && state.nodes.length > 0) {
        const existingPaths = new Set(state.nodes.map((n) => n.relativePath));
        const analyzed = analyzeMigrationCompatibility(
          applied.localFilters,
          existingPaths,
          bundle.sourceRootName ?? null,
          currentRoot,
        );
        if (analyzed.matchedPaths.length > 0 || analyzed.orphanedPaths.length > 0) {
          report = analyzed;
        }
      }

      applySettingsAndFiltersToWorkspace(
        set,
        get,
        applied.settings,
        applied.localFilters,
        report,
      );
    } else {
      const profile = get().profiles.find((p) => p.id === target);
      if (!profile) throw new Error('PROFILE_NOT_FOUND');

      const applied = applyRulesBundleToFilters(
        { settings: profile.settings, localFilters: profile.localFilters },
        bundle,
        profile.directoryName ?? null,
        strategy,
      );

      const updatedProfile: Profile = {
        ...profile,
        lastUsed: Date.now(),
        settings: applied.settings,
        localFilters: applied.localFilters,
      };

      await dbService.saveProfile(updatedProfile);
      await get().fetchProfiles();

      if (get().activeProfileId === target) {
        set({ activeProfileSnapshot: updatedProfile });
        get().checkProfileChanges();
      }
    }

    return bundle.categories;
  },

  exportProfilesToJson: (profileIds) => {
    const { profiles } = get();
    const selected = profileIds
      ? profiles.filter((p) => profileIds.includes(p.id))
      : profiles;
    return exportProfilesToJsonString(selected);
  },

  importProfilesFromJson: async (jsonText) => {
    const items = parseImportedProfilesJson(jsonText);
    const newHealthEntries: Record<string, ProfileHealthRecord> = {};

    for (const item of items) {
      const newProfile: Profile = {
        id: crypto.randomUUID(),
        name: item.name,
        lastUsed: item.lastUsed || Date.now(),
        directoryHandle: undefined,
        ...(item.directoryName ? { directoryName: item.directoryName } : {}),
        settings: item.settings,
        localFilters: item.localFilters,
      };
      await dbService.saveProfile(newProfile);
      newHealthEntries[newProfile.id] = {
        profileId: newProfile.id,
        status: 'unbound',
        checkedAt: Date.now(),
      };
    }

    await get().fetchProfiles();
    set((state) => ({
      profileHealthMap: { ...state.profileHealthMap, ...newHealthEntries },
    }));

    return items.length;
  },

  clearMigrationReport: () => set({ lastMigrationReport: null }),

  pruneOrphanedRulesFromActive: () => {
    const { lastMigrationReport } = get();
    if (!lastMigrationReport || lastMigrationReport.orphanedPaths.length === 0) return;

    const orphanedSet = new Set(lastMigrationReport.orphanedPaths);

    set((state) => {
      const nextOutputOverrides = Object.fromEntries(
        Object.entries(state.localFilters.outputModeOverrides ?? {}).filter(
          ([k]) => !orphanedSet.has(k),
        ),
      );
      const nextCsOverrides = Object.fromEntries(
        Object.entries(state.localFilters.csharpCompressionOverrides ?? {}).filter(
          ([k]) => !orphanedSet.has(k),
        ),
      );
      const nextPatterns = state.localFilters.customPatterns.filter(
        (p) => !(p.matchType === 'exact' && orphanedSet.has(p.pattern)),
      );

      const nextAiUserOverrides = Object.fromEntries(
        Object.entries(state.aiUserOverrides).filter(([k]) => !orphanedSet.has(k)),
      );

      let nextAiCompiled = state.aiCompiledRuleSet;
      if (nextAiCompiled) {
        const prunedRuleMap = Object.fromEntries(
          Object.entries(nextAiCompiled.ruleMap).filter(([k]) => !orphanedSet.has(k)),
        );
        const prunedMetaMap: Record<string, CompiledRuleMeta> = {};
        for (const k of Object.keys(prunedRuleMap)) {
          if (nextAiCompiled.ruleMetadataMap[k]) {
            prunedMetaMap[k] = nextAiCompiled.ruleMetadataMap[k];
          }
        }
        nextAiCompiled = {
          ...nextAiCompiled,
          ruleMap: prunedRuleMap,
          ruleMetadataMap: prunedMetaMap,
          diagnostics: {
            ...nextAiCompiled.diagnostics,
            canonicalRuleCount: Object.keys(prunedRuleMap).length,
          },
        };
      }

      const newLocalFilters = {
        ...state.localFilters,
        outputModeOverrides: nextOutputOverrides,
        csharpCompressionOverrides: nextCsOverrides,
        customPatterns: nextPatterns,
      };

      const tempState: FileStore = {
        ...state,
        localFilters: newLocalFilters,
        aiCompiledRuleSet: nextAiCompiled,
        aiUserOverrides: nextAiUserOverrides,
      };
      return {
        localFilters: newLocalFilters,
        aiCompiledRuleSet: nextAiCompiled,
        aiUserOverrides: nextAiUserOverrides,
        lastMigrationReport: null,
        ...recompileAndRecalculate(tempState),
      };
    });

    get().evaluateTokenization();
    get().checkProfileChanges();
  },

  deleteProfile: async (id) => {
    await dbService.deleteProfile(id);

    set((state) => {
      const nextHealth = { ...state.profileHealthMap };
      delete nextHealth[id];
      return {
        profileHealthMap: nextHealth,
        ...(state.activeProfileId === id
          ? {
              activeProfileId: null,
              activeProfileSnapshot: null,
              hasUnsavedProfileChanges: false,
            }
          : {}),
      };
    });

    await get().fetchProfiles();
  },

  checkProfileChanges: () => {
    const { activeProfileSnapshot, globalSettings, rootHandle } = get();
    if (!activeProfileSnapshot) return;

    const currentSavedFilters = snapshotCurrentLocalFilters(get());

    const snapshotFilters: SavedLocalFilters = {
      ...activeProfileSnapshot.localFilters,
      outputModeOverrides: activeProfileSnapshot.localFilters.outputModeOverrides ?? {},
      isCSharpCompressionEnabled:
        activeProfileSnapshot.localFilters.isCSharpCompressionEnabled ?? false,
      defaultCSharpCompressionLevel:
        activeProfileSnapshot.localFilters.defaultCSharpCompressionLevel ?? 'compact',
      csharpCompressionOverrides:
        activeProfileSnapshot.localFilters.csharpCompressionOverrides ?? {},
      csharpCompressionOptions: {
        ...DEFAULT_CSHARP_COMPRESSION_OPTIONS,
        ...(activeProfileSnapshot.localFilters.csharpCompressionOptions ?? {}),
      },
    };

    const isSettingsChanged =
      JSON.stringify(globalSettings) !== JSON.stringify(activeProfileSnapshot.settings);
    const isFiltersChanged =
      JSON.stringify(currentSavedFilters) !== JSON.stringify(snapshotFilters);
    const isDirChanged = activeProfileSnapshot.directoryHandle
      ? (rootHandle?.name ?? undefined) !== activeProfileSnapshot.directoryName
      : false;

    set({ hasUnsavedProfileChanges: isSettingsChanged || isFiltersChanged || isDirChanged });
  },

  saveActiveProfileChanges: async () => {
    const state = get();
    const { activeProfileSnapshot, globalSettings, rootHandle } = state;
    if (!activeProfileSnapshot) return;

    const savedFilters = snapshotCurrentLocalFilters(state);
    const keepBoundDir = Boolean(activeProfileSnapshot.directoryHandle);

    const updatedProfile: Profile = {
      ...activeProfileSnapshot,
      lastUsed: Date.now(),
      ...(keepBoundDir && rootHandle
        ? { directoryHandle: rootHandle, directoryName: rootHandle.name }
        : {}),
      settings: globalSettings,
      localFilters: keepBoundDir
        ? savedFilters
        : canonicalizeSavedLocalFilters(savedFilters, getCurrentRootName(state)),
    };

    await dbService.saveProfile(updatedProfile);
    await get().fetchProfiles();

    set({
      activeProfileSnapshot: updatedProfile,
      hasUnsavedProfileChanges: false,
    });
  },
});