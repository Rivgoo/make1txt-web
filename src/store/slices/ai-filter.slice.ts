import type { StateCreator } from 'zustand';
import type { AiFilterSlice, FileStore } from '../store.types';
import {
  DEFAULT_AI_DISPOSITION_POLICY,
  type AiDispositionPolicy,
  type AiVerdictTier,
  type CompiledAiRuleSet,
  type CompiledRuleMeta,
} from '@/core/ai/domain/models/curation.types';
import type {
  AiFilterSession,
  SavedAiFilterState,
} from '@/core/ai/domain/models/session.types';
import type { GroundedRuleItem } from '@/core/ai/domain/models/grounding.types';
import { getAiContainer } from '@/core/ai/aiContainer';
import {
  bulkResolveReviewTier,
  clearAiUserOverride,
  setAiUserOverride,
} from '@/core/ai/domain/algebra/AiOverrideAlgebra';
import {
  compileDualPolarityRules,
  resolveCompiledVerdictForPath,
} from '@/core/ai/domain/algebra/DualPolarityCompiler';
import { computeGroundingSummary } from '@/core/ai/domain/grounding/PathGroundingEngine';
import { isModelFreeTierVisible } from '@/core/ai/domain/gemini/GeminiModelClassifier';
import { getPacificDayKey } from '@/core/ai/domain/quota/FreeTierQuotaEngine';
import type { RunAiFilterOutcome } from '@/core/ai/application/RunAiContextFilterUseCase';
import { pruneOrphanedOverrides } from '@/core/utils/hierarchical-override.utils';
import { computeNodes } from '../helpers/node.helper';

/**
 * Pure helper reconstructing a runtime `CompiledAiRuleSet` from a portable,
 * secret-free `SavedAiFilterState` (used when loading Profiles or pasting rules).
 */
export function buildCompiledRuleSetFromSavedState(
  saved: SavedAiFilterState,
  activeFilePaths?: readonly string[],
): CompiledAiRuleSet {
  const polarity = saved.defaultVerdict === 'keep' ? 'exclude_list' : 'include_list';
  const ruleMap: Record<string, AiVerdictTier> = { ...saved.ruleMap };
  const ruleMetadataMap: Record<string, CompiledRuleMeta> = {};

  let idx = 1;
  for (const [path, verdict] of Object.entries(ruleMap)) {
    const reason = saved.ruleReasons?.[path] ?? '';
    const leaning = saved.reviewLeanings?.[path];
    ruleMetadataMap[path] = {
      verdict,
      reason,
      ...(leaning ? { leaning } : {}),
      sourceRuleId: `profile-rule-${idx++}`,
    };
  }

  let keepFiles = 0;
  let reviewFiles = 0;
  let excludeFiles = 0;

  if (activeFilePaths && activeFilePaths.length > 0) {
    for (const filePath of activeFilePaths) {
      const v = resolveCompiledVerdictForPath(
        filePath,
        ruleMap,
        saved.defaultVerdict,
      );
      if (v === 'keep') keepFiles++;
      else if (v === 'review') reviewFiles++;
      else excludeFiles++;
    }
  }

  const totalActive = activeFilePaths?.length ?? 0;
  const extremeExclusionWarning =
    totalActive >= 20 &&
    (keepFiles + reviewFiles === 0 || excludeFiles / totalActive > 0.98);

  return {
    defaultVerdict: saved.defaultVerdict,
    ruleMap,
    ruleMetadataMap,
    diagnostics: {
      polarity,
      defaultVerdict: saved.defaultVerdict,
      totalInputRules: Object.keys(ruleMap).length,
      canonicalRuleCount: Object.keys(ruleMap).length,
      redundantRulesPruned: 0,
      samePathConflicts: [],
      extremeExclusionWarning,
      resolvedCounts: { keepFiles, reviewFiles, excludeFiles },
    },
  };
}

function getActiveWorkspaceRootName(state: FileStore): string {
  if (state.rootHandle?.name) return state.rootHandle.name;
  if (state.syncProjectName) return state.syncProjectName;
  const rootNode = state.nodes.find((n) => n.depth === 0);
  return rootNode?.name ?? 'project';
}

function collectActiveEligibleFilePaths(state: FileStore): string[] {
  return state.nodes
    .filter(
      (n) =>
        !n.isDirectory &&
        n.depth > 0 &&
        !n.isIgnored &&
        !n.isGloballyIgnored &&
        !n.isLocallyIgnored,
    )
    .map((n) => n.relativePath);
}

function shouldAutoEnableTreeForPolicy(policy: AiDispositionPolicy): boolean {
  return (
    policy.onExclude === 'demote_to_meta_only' ||
    policy.onUnresolvedReview === 'demote_to_meta_only'
  );
}

function persistSessionInBackground(session: AiFilterSession | null): void {
  if (!session) return;
  void getAiContainer()
    .sessionRepo.saveSession(session)
    .catch(() => {
      // Non-fatal in private browsing or test harnesses without IndexedDB
    });
}

export const createAiFilterSlice: StateCreator<
  FileStore,
  [],
  [],
  AiFilterSlice
> = (set, get) => {
  const applyRunOutcome = (outcome: RunAiFilterOutcome) => {
    if (outcome.status === 'completed') {
      const session = outcome.session;
      const autoEnableTree =
        shouldAutoEnableTreeForPolicy(session.dispositionPolicy) &&
        !get().localFilters.generateTree;

      set((state) => {
        const nextFilters = autoEnableTree
          ? { ...state.localFilters, generateTree: true }
          : state.localFilters;

        const nextState: FileStore = {
          ...state,
          localFilters: nextFilters,
          isAiFilterActive: true,
          activeAiSession: session,
          aiCompiledRuleSet: session.compiledRuleSet,
          aiDispositionPolicy: session.dispositionPolicy,
          aiUserOverrides: session.userOverrides,
          aiRestoredTaskSummary: null,
          aiRestoredModelId: null,
          aiRunStatus: 'idle',
          aiRunProgress: null,
          aiRunAbortController: null,
          lastAiError: null,
          lastAiValidationFailure: null,
          lastPreflightDecision: outcome.prepared.preflightDecision,
          pendingPreparedRun: null,
          pendingRunOptions: null,
        };

        return {
          localFilters: nextFilters,
          isAiFilterActive: true,
          activeAiSession: session,
          aiCompiledRuleSet: session.compiledRuleSet,
          aiDispositionPolicy: session.dispositionPolicy,
          aiUserOverrides: session.userOverrides,
          aiRestoredTaskSummary: null,
          aiRestoredModelId: null,
          aiRunStatus: 'idle',
          aiRunProgress: null,
          aiRunAbortController: null,
          lastAiError: null,
          lastAiValidationFailure: null,
          lastPreflightDecision: outcome.prepared.preflightDecision,
          pendingPreparedRun: null,
          pendingRunOptions: null,
          nodes: computeNodes(nextState),
        };
      });

      get().evaluateTokenization();
      void get().loadAiSessionHistoryForWorkspace(session.workspaceRootName);
      return;
    }

    if (outcome.status === 'preflight_warning') {
      set({
        aiRunStatus: 'preflight_warning',
        aiRunProgress: null,
        aiRunAbortController: null,
        lastAiError: null,
        lastAiValidationFailure: null,
        lastPreflightDecision: outcome.prepared.preflightDecision,
        pendingPreparedRun: outcome.prepared,
      });
      return;
    }

    if (outcome.status === 'validation_error') {
      set({
        aiRunStatus: 'error',
        aiRunProgress: null,
        aiRunAbortController: null,
        lastAiError: null,
        lastAiValidationFailure: {
          code: outcome.code,
          message: outcome.message,
          rawJsonText: outcome.rawJsonText,
          thoughtSummary: outcome.thoughtSummary,
        },
        lastPreflightDecision: outcome.prepared.preflightDecision,
        pendingPreparedRun: null,
        pendingRunOptions: null,
      });
      return;
    }

    if (outcome.status === 'preflight_blocked') {
      set({
        aiRunStatus: 'error',
        aiRunProgress: null,
        aiRunAbortController: null,
        lastAiError: outcome.error,
        lastAiValidationFailure: null,
        lastPreflightDecision: outcome.prepared.preflightDecision,
        pendingPreparedRun: null,
        pendingRunOptions: null,
      });
      return;
    }

    // provider_error
    if (outcome.error.code === 'USER_ABORTED') {
      set({
        aiRunStatus: 'idle',
        aiRunProgress: null,
        aiRunAbortController: null,
        pendingPreparedRun: null,
        pendingRunOptions: null,
      });
      return;
    }

    set({
      aiRunStatus: 'error',
      aiRunProgress: null,
      aiRunAbortController: null,
      lastAiError: outcome.error,
      lastAiValidationFailure: null,
      ...(outcome.prepared
        ? { lastPreflightDecision: outcome.prepared.preflightDecision }
        : {}),
      pendingPreparedRun: null,
      pendingRunOptions: null,
    });

    // If paid-only limit:0 was observed, refresh cached model eligibility overlay immediately
    if (outcome.error.code === 'PAID_ONLY_MODEL_LIMIT_ZERO') {
      void get().refreshGeminiModels(false);
    }
  };

  return {
    // 1. Vault & Model Catalog State
    vaultStatus: null,
    keyProfiles: [],
    activeKeyId: null,
    availableModels: [],
    selectedModelId: null,
    showPaidModels: false,
    isDiscoveringModels: false,
    hasAcceptedPrivacyConsent: false,

    // 2. Active Orthogonal AI Filter Layer State
    isAiFilterActive: false,
    activeAiSession: null,
    aiCompiledRuleSet: null,
    aiDispositionPolicy: { ...DEFAULT_AI_DISPOSITION_POLICY },
    aiUserOverrides: {},
    showAiExcludedInTree: true,
    recentAiSessions: [],
    aiRestoredTaskSummary: null,
    aiRestoredModelId: null,

    // 3. Pipeline Execution FSM State
    aiRunStatus: 'idle',
    aiRunProgress: null,
    aiRunAbortController: null,
    lastAiError: null,
    lastAiValidationFailure: null,
    lastPreflightDecision: null,
    pendingPreparedRun: null,
    pendingRunOptions: null,

    // 4. Vault & Model Actions
    initAiSubsystem: async () => {
      const container = getAiContainer();
      try {
        const snapshot = await container.manageKeyVault.initialize();
        set({
          vaultStatus: snapshot.vaultStatus,
          keyProfiles: snapshot.keys,
          activeKeyId: snapshot.activeKeyId,
          selectedModelId: snapshot.selectedModelId,
          hasAcceptedPrivacyConsent: snapshot.hasAcceptedPrivacyConsent,
        });

        // Opportunistically prune stale Pacific-day quota ledgers in background
        void container.quotaLedgerRepo
          .pruneStaleDays(getPacificDayKey(Date.now()))
          .catch(() => {});
      } catch (err) {
        console.warn('[AiFilterSlice] Failed to initialize AI subsystem:', err);
      }
    },

    acceptAiPrivacyConsent: async () => {
      await getAiContainer().manageKeyVault.acceptPrivacyConsent();
      set({ hasAcceptedPrivacyConsent: true });
    },

    saveGeminiKey: async (params) => {
      const container = getAiContainer();
      const result = await container.manageKeyVault.addAndValidateKey(params);
      const [keys, vaultStatus] = await Promise.all([
        container.keyVault.listKeys(),
        container.keyVault.getVaultStatus(),
      ]);

      if (result.valid && result.models.length > 0) {
        container.discoverModels.seedCache(result.keyMeta.id, result.models);
      }

      const currentSelectedModel = get().selectedModelId;
      const defaultFreeModel =
        result.models.find((m) => isModelFreeTierVisible(m)) ??
        result.models[0] ??
        null;
      const nextModelId =
        currentSelectedModel &&
        result.models.some((m) => m.id === currentSelectedModel)
          ? currentSelectedModel
          : (defaultFreeModel?.id ?? currentSelectedModel);

      if (nextModelId) {
        await container.manageKeyVault.setSelectedModelId(nextModelId);
      }

      set({
        vaultStatus,
        keyProfiles: keys,
        activeKeyId: result.keyMeta.id,
        ...(result.models.length > 0 ? { availableModels: result.models } : {}),
        selectedModelId: nextModelId,
      });

      return {
        keyMeta: result.keyMeta,
        valid: result.valid,
        error: result.error,
      };
    },

    testGeminiKey: async (keyId) => {
      const container = getAiContainer();
      const result = await container.manageKeyVault.testKey(keyId);
      const keys = await container.keyVault.listKeys();

      if (result.valid && result.models.length > 0) {
        container.discoverModels.seedCache(keyId, result.models);
      }

      set((state) => ({
        keyProfiles: keys,
        ...(state.activeKeyId === keyId && result.models.length > 0
          ? { availableModels: result.models }
          : {}),
      }));

      return { valid: result.valid, error: result.error };
    },

    deleteGeminiKey: async (keyId) => {
      const container = getAiContainer();
      container.discoverModels.invalidateCache(keyId);
      const { keys, activeKeyId, vaultStatus } =
        await container.manageKeyVault.deleteKey(keyId);

      set({
        keyProfiles: keys,
        activeKeyId,
        vaultStatus,
        ...(activeKeyId === null ? { availableModels: [] } : {}),
      });
    },

    selectGeminiKey: async (keyId) => {
      const container = getAiContainer();
      await container.manageKeyVault.selectKey(keyId);
      set({ activeKeyId: keyId });

      if (keyId) {
        await get().refreshGeminiModels(false);
      } else {
        set({ availableModels: [] });
      }
    },

    updateGeminiKeyMetadata: async (keyId, patch) => {
      const container = getAiContainer();
      await container.keyVault.updateKeyMetadata(keyId, patch);
      const keys = await container.keyVault.listKeys();
      set({ keyProfiles: keys });
    },

    refreshGeminiModels: async (forceNetwork = false) => {
      const { activeKeyId, selectedModelId } = get();
      if (!activeKeyId) return;

      const container = getAiContainer();
      set({ isDiscoveringModels: true });

      try {
        const res = await container.discoverModels.execute({
          keyId: activeKeyId,
          forceRefresh: forceNetwork,
        });

        const hasCurrent =
          selectedModelId !== null &&
          res.models.some((m) => m.id === selectedModelId);
        const topFree =
          res.models.find((m) => isModelFreeTierVisible(m)) ??
          res.models[0] ??
          null;
        const nextModelId = hasCurrent
          ? selectedModelId
          : (topFree?.id ?? null);

        if (nextModelId !== selectedModelId) {
          await container.manageKeyVault.setSelectedModelId(nextModelId);
        }

        set({
          availableModels: res.models,
          selectedModelId: nextModelId,
          isDiscoveringModels: false,
        });
      } catch (err) {
        set({ isDiscoveringModels: false });
        throw err;
      }
    },

    setSelectedModelId: (modelId) => {
      set({ selectedModelId: modelId });
      void getAiContainer()
        .manageKeyVault.setSelectedModelId(modelId)
        .catch(() => {});
    },

    setShowPaidModels: (show) => set({ showPaidModels: show }),

    setAiVaultPassphrase: async (passphrase) => {
      const vaultStatus =
        await getAiContainer().manageKeyVault.setPassphraseProtection(passphrase);
      const keys = await getAiContainer().keyVault.listKeys();
      set({ vaultStatus, keyProfiles: keys });
      return vaultStatus;
    },

    unlockAiVault: async (passphrase) => {
      const { unlocked, vaultStatus } =
        await getAiContainer().manageKeyVault.unlockVault(passphrase);
      set({ vaultStatus });
      return unlocked;
    },

    lockAiVault: async () => {
      const vaultStatus = await getAiContainer().manageKeyVault.lockVault();
      set({ vaultStatus });
    },

    // 5. Execution Pipeline Actions
    startAiContextFilter: async (params) => {
      const state = get();
      if (!state.activeKeyId) {
        set({
          aiRunStatus: 'error',
          lastAiError: {
            code: 'INVALID_API_KEY',
            httpStatus: null,
            apiStatus: 'NO_ACTIVE_KEY',
            message: 'Please add and select a Gemini API key first.',
            retryable: false,
          },
        });
        return;
      }

      const model = state.availableModels.find(
        (m) => m.id === state.selectedModelId,
      );
      if (!model) {
        set({
          aiRunStatus: 'error',
          lastAiError: {
            code: 'UNKNOWN_PROVIDER_ERROR',
            httpStatus: null,
            apiStatus: 'NO_MODEL_SELECTED',
            message: 'Please select a Gemini model first.',
            retryable: false,
          },
        });
        return;
      }

      // Abort any previous in-flight run cleanly
      state.aiRunAbortController?.abort();
      const abortController = new AbortController();

      const nextPolicy: AiDispositionPolicy = {
        ...state.aiDispositionPolicy,
        onExclude: params.taskBrief.targetExcludeDisposition,
      };

      set({
        aiRunStatus: 'building_snapshot',
        aiRunProgress: { phase: 'projecting', processed: 0, total: state.nodes.length },
        aiRunAbortController: abortController,
        lastAiError: null,
        lastAiValidationFailure: null,
        pendingPreparedRun: null,
        pendingRunOptions: {
          thinkingEffort: params.thinkingEffort,
          includeThoughtSummary: params.includeThoughtSummary,
          maxOutputTokens: params.maxOutputTokens,
        },
        aiDispositionPolicy: nextPolicy,
      });

      const rootName = getActiveWorkspaceRootName(state);
      const outcome = await getAiContainer().runContextFilter.execute({
        nodes: state.nodes,
        rootName,
        sourceMode: state.sourceMode,
        isRestoredFromProfile: state.isRestoredFromProfile,
        baseMetricsMap: state.baseMetricsMap,
        keyId: state.activeKeyId,
        model,
        taskBrief: params.taskBrief,
        metaMode: params.metaMode,
        scopeMode: params.scopeMode,
        dispositionPolicy: nextPolicy,
        thinkingEffort: params.thinkingEffort,
        includeThoughtSummary: params.includeThoughtSummary,
        maxOutputTokens: params.maxOutputTokens,
        signal: abortController.signal,
        onPhaseChange: (status, progress) => {
          if (get().aiRunAbortController !== abortController) return;
          set({
            aiRunStatus: status,
            aiRunProgress: progress ?? null,
          });
        },
      });

      if (get().aiRunAbortController !== abortController) {
        return;
      }

      applyRunOutcome(outcome);
    },

    confirmPreflightAndDispatch: async () => {
      const state = get();
      if (!state.pendingPreparedRun) return;

      const prepared = state.pendingPreparedRun;
      const runOpts = state.pendingRunOptions ?? {};
      const abortController = new AbortController();

      set({
        aiRunStatus: 'awaiting_gemini',
        aiRunProgress: { phase: 'awaiting_gemini', processed: 0, total: 1 },
        aiRunAbortController: abortController,
        lastAiError: null,
        lastAiValidationFailure: null,
      });

      const outcome = await getAiContainer().runContextFilter.executePreparedRun(
        prepared,
        {
          nodes: state.nodes,
          dispositionPolicy: state.aiDispositionPolicy,
          thinkingEffort: runOpts.thinkingEffort,
          includeThoughtSummary: runOpts.includeThoughtSummary,
          maxOutputTokens: runOpts.maxOutputTokens,
          signal: abortController.signal,
          onPhaseChange: (status, progress) => {
            if (get().aiRunAbortController !== abortController) return;
            set({
              aiRunStatus: status,
              aiRunProgress: progress ?? null,
            });
          },
        },
      );

      if (get().aiRunAbortController !== abortController) {
        return;
      }

      applyRunOutcome(outcome);
    },

    cancelAiRun: () => {
      const ctrl = get().aiRunAbortController;
      if (ctrl) {
        ctrl.abort();
      }
      set({
        aiRunStatus: 'idle',
        aiRunProgress: null,
        aiRunAbortController: null,
        pendingPreparedRun: null,
        pendingRunOptions: null,
      });
    },

    clearAiError: () => {
      set((state) => ({
        lastAiError: null,
        lastAiValidationFailure: null,
        aiRunStatus: state.aiRunStatus === 'error' ? 'idle' : state.aiRunStatus,
      }));
    },

    // 6. Non-Destructive Layer & Triage Actions
    setAiFilterActive: (active) => {
      let autoEnabledTree = false;
      set((state) => {
        if (active && !state.aiCompiledRuleSet) {
          return state;
        }

        const shouldEnableTree =
          active &&
          shouldAutoEnableTreeForPolicy(state.aiDispositionPolicy) &&
          !state.localFilters.generateTree;
        autoEnabledTree = shouldEnableTree;

        const nextFilters = shouldEnableTree
          ? { ...state.localFilters, generateTree: true }
          : state.localFilters;

        const tempState: FileStore = {
          ...state,
          localFilters: nextFilters,
          isAiFilterActive: active,
        };

        return {
          localFilters: nextFilters,
          isAiFilterActive: active,
          nodes: computeNodes(tempState),
        };
      });

      get().evaluateTokenization();
      return { autoEnabledTree };
    },

    setAiDispositionPolicy: (patch) => {
      let autoEnabledTree = false;
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        const nextPolicy: AiDispositionPolicy = {
          ...state.aiDispositionPolicy,
          ...patch,
        };

        const shouldEnableTree =
          state.isAiFilterActive &&
          shouldAutoEnableTreeForPolicy(nextPolicy) &&
          !state.localFilters.generateTree;
        autoEnabledTree = shouldEnableTree;

        const nextFilters = shouldEnableTree
          ? { ...state.localFilters, generateTree: true }
          : state.localFilters;

        updatedSession = state.activeAiSession
          ? {
              ...state.activeAiSession,
              updatedAt: Date.now(),
              dispositionPolicy: nextPolicy,
            }
          : null;

        const tempState: FileStore = {
          ...state,
          localFilters: nextFilters,
          aiDispositionPolicy: nextPolicy,
          activeAiSession: updatedSession,
        };

        return {
          localFilters: nextFilters,
          aiDispositionPolicy: nextPolicy,
          activeAiSession: updatedSession,
          nodes: computeNodes(tempState),
        };
      });

      persistSessionInBackground(updatedSession);
      get().evaluateTokenization();
      return { autoEnabledTree };
    },

    setShowAiExcludedInTree: (show) => set({ showAiExcludedInTree: show }),

    clearActiveAiFilter: () => {
      set((state) => {
        const tempState: FileStore = {
          ...state,
          isAiFilterActive: false,
          activeAiSession: null,
          aiCompiledRuleSet: null,
          aiUserOverrides: {},
          aiRestoredTaskSummary: null,
          aiRestoredModelId: null,
        };
        return {
          isAiFilterActive: false,
          activeAiSession: null,
          aiCompiledRuleSet: null,
          aiUserOverrides: {},
          aiRestoredTaskSummary: null,
          aiRestoredModelId: null,
          nodes: computeNodes(tempState),
        };
      });
      get().evaluateTokenization();
    },

    setNodeAiOverride: (relativePath, verdict) => {
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        if (!state.aiCompiledRuleSet) return state;
        const nextOverrides = setAiUserOverride(
          state.aiUserOverrides,
          relativePath,
          verdict,
          state.aiCompiledRuleSet,
        );

        updatedSession = state.activeAiSession
          ? {
              ...state.activeAiSession,
              updatedAt: Date.now(),
              userOverrides: nextOverrides,
            }
          : null;

        const tempState: FileStore = {
          ...state,
          aiUserOverrides: nextOverrides,
          activeAiSession: updatedSession,
        };

        return {
          aiUserOverrides: nextOverrides,
          activeAiSession: updatedSession,
          nodes: computeNodes(tempState),
        };
      });

      persistSessionInBackground(updatedSession);
      get().evaluateTokenization();
    },

    clearNodeAiOverride: (relativePath) => {
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        if (!state.aiCompiledRuleSet) return state;
        const nextOverrides = clearAiUserOverride(
          state.aiUserOverrides,
          relativePath,
          state.aiCompiledRuleSet,
        );

        updatedSession = state.activeAiSession
          ? {
              ...state.activeAiSession,
              updatedAt: Date.now(),
              userOverrides: nextOverrides,
            }
          : null;

        const tempState: FileStore = {
          ...state,
          aiUserOverrides: nextOverrides,
          activeAiSession: updatedSession,
        };

        return {
          aiUserOverrides: nextOverrides,
          activeAiSession: updatedSession,
          nodes: computeNodes(tempState),
        };
      });

      persistSessionInBackground(updatedSession);
      get().evaluateTokenization();
    },

    clearAllAiOverrides: () => {
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        updatedSession = state.activeAiSession
          ? {
              ...state.activeAiSession,
              updatedAt: Date.now(),
              userOverrides: {},
            }
          : null;

        const tempState: FileStore = {
          ...state,
          aiUserOverrides: {},
          activeAiSession: updatedSession,
        };

        return {
          aiUserOverrides: {},
          activeAiSession: updatedSession,
          nodes: computeNodes(tempState),
        };
      });

      persistSessionInBackground(updatedSession);
      get().evaluateTokenization();
    },

    bulkResolveAiReviewTier: (strategy) => {
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        if (!state.aiCompiledRuleSet) return state;
        const nextOverrides = bulkResolveReviewTier(
          state.aiUserOverrides,
          state.aiCompiledRuleSet,
          strategy,
        );

        updatedSession = state.activeAiSession
          ? {
              ...state.activeAiSession,
              updatedAt: Date.now(),
              userOverrides: nextOverrides,
            }
          : null;

        const tempState: FileStore = {
          ...state,
          aiUserOverrides: nextOverrides,
          activeAiSession: updatedSession,
        };

        return {
          aiUserOverrides: nextOverrides,
          activeAiSession: updatedSession,
          nodes: computeNodes(tempState),
        };
      });

      persistSessionInBackground(updatedSession);
      get().evaluateTokenization();
    },

    // 7. Discrepancy Reconciliation Actions
    acceptDiscrepancySuggestion: (itemId, chosenNodePaths) => {
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        const session = state.activeAiSession;
        if (!session) return state;

        const liveWorkspacePaths = new Set(state.nodes.map((n) => n.relativePath));
        const activeFilePaths = collectActiveEligibleFilePaths(state);

        const out = getAiContainer().resolveDiscrepancy.acceptSuggestion(
          {
            polarity: session.structuredResponse.polarity,
            groundingReport: session.groundingReport,
            activeFilePaths,
            liveWorkspacePaths,
          },
          itemId,
          chosenNodePaths,
        );

        if (out.changedCount === 0) return state;

        updatedSession = {
          ...session,
          updatedAt: Date.now(),
          groundingReport: out.groundingReport,
          compiledRuleSet: out.compiledRuleSet,
        };

        const tempState: FileStore = {
          ...state,
          activeAiSession: updatedSession,
          aiCompiledRuleSet: out.compiledRuleSet,
        };

        return {
          activeAiSession: updatedSession,
          aiCompiledRuleSet: out.compiledRuleSet,
          nodes: computeNodes(tempState),
        };
      });

      persistSessionInBackground(updatedSession);
      get().evaluateTokenization();
    },

    acceptAllHighConfidenceDiscrepancies: () => {
      let approvedCount = 0;
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        const session = state.activeAiSession;
        if (!session) return state;

        const liveWorkspacePaths = new Set(state.nodes.map((n) => n.relativePath));
        const activeFilePaths = collectActiveEligibleFilePaths(state);

        const out =
          getAiContainer().resolveDiscrepancy.acceptAllHighConfidenceFixes({
            polarity: session.structuredResponse.polarity,
            groundingReport: session.groundingReport,
            activeFilePaths,
            liveWorkspacePaths,
          });

        approvedCount = out.changedCount;
        if (approvedCount === 0) return state;

        updatedSession = {
          ...session,
          updatedAt: Date.now(),
          groundingReport: out.groundingReport,
          compiledRuleSet: out.compiledRuleSet,
        };

        const tempState: FileStore = {
          ...state,
          activeAiSession: updatedSession,
          aiCompiledRuleSet: out.compiledRuleSet,
        };

        return {
          activeAiSession: updatedSession,
          aiCompiledRuleSet: out.compiledRuleSet,
          nodes: computeNodes(tempState),
        };
      });

      persistSessionInBackground(updatedSession);
      if (approvedCount > 0) {
        get().evaluateTokenization();
      }
      return approvedCount;
    },

    remapDiscrepancyManualPaths: (itemId, manualNodePaths) => {
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        const session = state.activeAiSession;
        if (!session) return state;

        const liveWorkspacePaths = new Set(state.nodes.map((n) => n.relativePath));
        const activeFilePaths = collectActiveEligibleFilePaths(state);

        const out = getAiContainer().resolveDiscrepancy.remapManualPaths(
          {
            polarity: session.structuredResponse.polarity,
            groundingReport: session.groundingReport,
            activeFilePaths,
            liveWorkspacePaths,
          },
          itemId,
          manualNodePaths,
        );

        if (out.changedCount === 0) return state;

        updatedSession = {
          ...session,
          updatedAt: Date.now(),
          groundingReport: out.groundingReport,
          compiledRuleSet: out.compiledRuleSet,
        };

        const tempState: FileStore = {
          ...state,
          activeAiSession: updatedSession,
          aiCompiledRuleSet: out.compiledRuleSet,
        };

        return {
          activeAiSession: updatedSession,
          aiCompiledRuleSet: out.compiledRuleSet,
          nodes: computeNodes(tempState),
        };
      });

      persistSessionInBackground(updatedSession);
      get().evaluateTokenization();
    },

    dismissDiscrepancy: (itemId) => {
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        const session = state.activeAiSession;
        if (!session) return state;

        const activeFilePaths = collectActiveEligibleFilePaths(state);
        const out = getAiContainer().resolveDiscrepancy.dismissItem(
          {
            polarity: session.structuredResponse.polarity,
            groundingReport: session.groundingReport,
            activeFilePaths,
          },
          itemId,
        );

        if (out.changedCount === 0) return state;

        updatedSession = {
          ...session,
          updatedAt: Date.now(),
          groundingReport: out.groundingReport,
          compiledRuleSet: out.compiledRuleSet,
        };

        const tempState: FileStore = {
          ...state,
          activeAiSession: updatedSession,
          aiCompiledRuleSet: out.compiledRuleSet,
        };

        return {
          activeAiSession: updatedSession,
          aiCompiledRuleSet: out.compiledRuleSet,
          nodes: computeNodes(tempState),
        };
      });

      persistSessionInBackground(updatedSession);
      get().evaluateTokenization();
    },

    revertDiscrepancyResolution: (itemId) => {
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        const session = state.activeAiSession;
        if (!session) return state;

        const activeFilePaths = collectActiveEligibleFilePaths(state);
        const out = getAiContainer().resolveDiscrepancy.revertResolution(
          {
            polarity: session.structuredResponse.polarity,
            groundingReport: session.groundingReport,
            activeFilePaths,
          },
          itemId,
        );

        if (out.changedCount === 0) return state;

        updatedSession = {
          ...session,
          updatedAt: Date.now(),
          groundingReport: out.groundingReport,
          compiledRuleSet: out.compiledRuleSet,
        };

        const tempState: FileStore = {
          ...state,
          activeAiSession: updatedSession,
          aiCompiledRuleSet: out.compiledRuleSet,
        };

        return {
          activeAiSession: updatedSession,
          aiCompiledRuleSet: out.compiledRuleSet,
          nodes: computeNodes(tempState),
        };
      });

      persistSessionInBackground(updatedSession);
      get().evaluateTokenization();
    },

    // 8. Session History, Resync & Portable Profile Hooks
    loadAiSessionHistoryForWorkspace: async (workspaceRootName) => {
      try {
        const summaries =
          await getAiContainer().sessionRepo.getSessionsForWorkspace(
            workspaceRootName,
          );
        set({ recentAiSessions: summaries });
      } catch {
        set({ recentAiSessions: [] });
      }
    },

    restoreAiSessionFromHistory: async (sessionId) => {
      const session =
        await getAiContainer().sessionRepo.getSessionById(sessionId);
      if (!session) return;

      const autoEnableTree =
        shouldAutoEnableTreeForPolicy(session.dispositionPolicy) &&
        !get().localFilters.generateTree;

      set((state) => {
        const nextFilters = autoEnableTree
          ? { ...state.localFilters, generateTree: true }
          : state.localFilters;

        const tempState: FileStore = {
          ...state,
          localFilters: nextFilters,
          isAiFilterActive: true,
          activeAiSession: session,
          aiCompiledRuleSet: session.compiledRuleSet,
          aiDispositionPolicy: session.dispositionPolicy,
          aiUserOverrides: session.userOverrides,
          aiRestoredTaskSummary: null,
          aiRestoredModelId: null,
        };

        return {
          localFilters: nextFilters,
          isAiFilterActive: true,
          activeAiSession: session,
          aiCompiledRuleSet: session.compiledRuleSet,
          aiDispositionPolicy: session.dispositionPolicy,
          aiUserOverrides: session.userOverrides,
          aiRestoredTaskSummary: null,
          aiRestoredModelId: null,
          nodes: computeNodes(tempState),
        };
      });

      // Prune any paths deleted since the session was saved
      const livePaths = new Set(get().nodes.map((n) => n.relativePath));
      get().reconcileAiFilterOnResync(livePaths, 0, 0);
      get().evaluateTokenization();
    },

    deleteAiSessionFromHistory: async (sessionId) => {
      await getAiContainer().sessionRepo.deleteSession(sessionId);
      set((state) => ({
        recentAiSessions: state.recentAiSessions.filter(
          (s) => s.id !== sessionId,
        ),
      }));
    },

    reconcileAiFilterOnResync: (existingPaths, addedCount, deletedCount) => {
      let updatedSession: AiFilterSession | null = null;

      set((state) => {
        if (!state.aiCompiledRuleSet && !state.activeAiSession) {
          return state;
        }

        const prunedUserOverrides = pruneOrphanedOverrides(
          state.aiUserOverrides,
          existingPaths,
        );

        const activeFilePaths = collectActiveEligibleFilePaths(state).filter(
          (p) => existingPaths.has(p),
        );

        let nextCompiled = state.aiCompiledRuleSet;
        const session = state.activeAiSession;

        if (session) {
          const nextItems: GroundedRuleItem[] =
            session.groundingReport.items.map((item) => {
              const filteredResolved = item.resolvedPaths.filter((p) =>
                existingPaths.has(p),
              );
              const filteredCandidates = item.candidates.filter((c) =>
                existingPaths.has(c.nodeRelativePath),
              );

              if (
                filteredResolved.length === item.resolvedPaths.length &&
                filteredCandidates.length === item.candidates.length
              ) {
                return item;
              }

              return {
                ...item,
                resolvedPaths: filteredResolved,
                candidates: filteredCandidates,
              };
            });

          const nextReport = {
            ...session.groundingReport,
            items: nextItems,
            summary: computeGroundingSummary(nextItems),
          };

          nextCompiled = compileDualPolarityRules({
            polarity: session.structuredResponse.polarity,
            groundedItems: nextItems,
            activeFilePaths,
          });

          const drifted =
            session.isWorkspaceDrifted || addedCount > 0 || deletedCount > 0;
          const prevDrift = session.driftSummary ?? {
            addedFiles: 0,
            deletedFiles: 0,
          };

          updatedSession = {
            ...session,
            updatedAt: Date.now(),
            groundingReport: nextReport,
            compiledRuleSet: nextCompiled,
            userOverrides: prunedUserOverrides,
            isWorkspaceDrifted: drifted,
            ...(drifted
              ? {
                  driftSummary: {
                    addedFiles: prevDrift.addedFiles + addedCount,
                    deletedFiles: prevDrift.deletedFiles + deletedCount,
                  },
                }
              : {}),
          };
        } else if (nextCompiled) {
          // Restored-from-profile mode (no activeAiSession): prune dead keys directly
          const prunedRuleMap = pruneOrphanedOverrides(
            nextCompiled.ruleMap,
            existingPaths,
          );
          const prunedMetaMap: Record<string, CompiledRuleMeta> = {};
          for (const key of Object.keys(prunedRuleMap)) {
            if (nextCompiled.ruleMetadataMap[key]) {
              prunedMetaMap[key] = nextCompiled.ruleMetadataMap[key];
            }
          }
          nextCompiled = {
            ...nextCompiled,
            ruleMap: prunedRuleMap,
            ruleMetadataMap: prunedMetaMap,
            diagnostics: {
              ...nextCompiled.diagnostics,
              canonicalRuleCount: Object.keys(prunedRuleMap).length,
            },
          };
        }

        return {
          activeAiSession: updatedSession,
          aiCompiledRuleSet: nextCompiled,
          aiUserOverrides: prunedUserOverrides,
        };
      });

      persistSessionInBackground(updatedSession);
    },

    hydrateAiFilterFromSavedState: (saved) => {
      if (!saved) {
        set({
          isAiFilterActive: false,
          activeAiSession: null,
          aiCompiledRuleSet: null,
          aiDispositionPolicy: { ...DEFAULT_AI_DISPOSITION_POLICY },
          aiUserOverrides: {},
          showAiExcludedInTree: true,
          aiRestoredTaskSummary: null,
          aiRestoredModelId: null,
        });
        return;
      }

      const activeFilePaths = collectActiveEligibleFilePaths(get());
      const compiled = buildCompiledRuleSetFromSavedState(saved, activeFilePaths);

      set({
        isAiFilterActive: saved.isActive,
        activeAiSession: null,
        aiCompiledRuleSet: compiled,
        aiDispositionPolicy: {
          ...DEFAULT_AI_DISPOSITION_POLICY,
          ...saved.dispositionPolicy,
        },
        aiUserOverrides: { ...saved.userOverrides },
        showAiExcludedInTree: saved.showAiExcludedInTree ?? true,
        aiRestoredTaskSummary: saved.taskSummary ?? null,
        aiRestoredModelId: saved.modelId ?? null,
      });
    },

    resetWorkspaceAiFilterState: () => {
      get().cancelAiRun();
      set({
        isAiFilterActive: false,
        activeAiSession: null,
        aiCompiledRuleSet: null,
        aiUserOverrides: {},
        aiRestoredTaskSummary: null,
        aiRestoredModelId: null,
        lastAiError: null,
        lastAiValidationFailure: null,
        lastPreflightDecision: null,
        pendingPreparedRun: null,
        pendingRunOptions: null,
        recentAiSessions: [],
      });
    },
  };
};