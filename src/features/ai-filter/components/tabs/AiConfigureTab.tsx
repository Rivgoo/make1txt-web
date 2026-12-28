import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconAlertTriangle,
  IconBinaryTree,
  IconBolt,
  IconBrain,
  IconBulb,
  IconCheck,
  IconCode,
  IconEyeOff,
  IconFilterOff,
  IconFlame,
  IconFolders,
  IconGauge,
  IconKey,
  IconLoader2,
  IconLock,
  IconMessageDots,
  IconNotes,
  IconScale,
  IconShieldCheck,
  IconShieldHalf,
  IconSparkles,
  IconTarget,
} from '@tabler/icons-react';
import { Button } from '@/shared/ui/Button/Button';
import { useFileStore } from '@/store/useFileStore';
import { useToast } from '@/shared/context/useToast';
import { getAiContainer } from '@/core/ai/aiContainer';
import type {
  AiExcludeDisposition,
  CurationStrictness,
} from '@/core/ai/domain/models/curation.types';
import type { ThinkingEffortPreset } from '@/core/ai/domain/models/gemini.types';
import type {
  CSharpMetaModeForAi,
  SnapshotScopeMode,
} from '@/core/ai/domain/models/snapshot.types';
import type { QuotaScopeLedger } from '@/core/ai/domain/models/quota.types';
import {
  MAX_TASK_BRIEF_CHARS,
  composeCurationPrompt,
  validateTaskBrief,
} from '@/core/ai/domain/prompting/PromptComposer';
import { estimateSchemaOverheadTokens } from '@/core/ai/domain/prompting/GeminiResponseSchema';
import { projectCSharpMetaOverheadTokens } from '@/core/ai/domain/prompting/AiTreeEncoder';
import { getRecommendedFallbackModel } from '@/core/ai/domain/gemini/GeminiModelClassifier';
import {
  computeRollingUsage,
  msUntilNextMidnightPt,
} from '@/core/ai/domain/quota/FreeTierQuotaEngine';
import { useAiQuotaTicker } from '../../hooks/useAiQuotaTicker';
import {
  formatCompactTokens,
  formatCountdownDuration,
} from '../../utils/ai-ui-format.utils';
import { KeyVaultDrawer } from '../subcomponents/KeyVaultDrawer';
import { ApiKeySelectorDropdown } from '../subcomponents/ApiKeySelectorDropdown';
import { ModelSelectorDropdown } from '../subcomponents/ModelSelectorDropdown';
import { TokenBudgetGauge } from '../subcomponents/TokenBudgetGauge';
import { PromptPreviewOverlay } from '../subcomponents/PromptPreviewOverlay';
import { AiRunStatusBanner } from '../subcomponents/AiRunStatusBanner';
import './AiConfigureTab.css';

export interface AiConfigureTabProps {
  onCloseModal: () => void;
  onInspectRaw?: () => void;
  onNestedOverlayChange?: (open: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  registerRunTrigger?: (handler: { canRun: boolean; trigger: () => void }) => void;
}

const ACTIVE_RUN_SET = new Set([
  'building_snapshot',
  'counting_tokens',
  'awaiting_gemini',
  'retrying',
  'grounding',
]);

export function AiConfigureTab({
  onCloseModal,
  onInspectRaw,
  onNestedOverlayChange,
  onDirtyChange,
  registerRunTrigger,
}: AiConfigureTabProps) {
  const { t } = useTranslation();
  const { showToast } = useToast();

  const {
    nodes,
    rootHandle,
    syncProjectName,
    sourceMode,
    isRestoredFromProfile,
    baseMetricsMap,
    vaultStatus,
    keyProfiles,
    activeKeyId,
    availableModels,
    selectedModelId,
    showPaidModels,
    isDiscoveringModels,
    hasAcceptedPrivacyConsent,
    activeAiSession,
    aiDispositionPolicy,
    aiRunStatus,
    aiRunProgress,
    lastAiError,
    lastAiValidationFailure,
    lastPreflightDecision,
    acceptAiPrivacyConsent,
    selectGeminiKey,
    testGeminiKey,
    refreshGeminiModels,
    setSelectedModelId,
    setShowPaidModels,
    startAiContextFilter,
    confirmPreflightAndDispatch,
    cancelAiRun,
    clearAiError,
  } = useFileStore();

  // Form state (C# Meta strictly defaults to OFF per ADR-004)
  const [briefText, setBriefText] = useState(
    () => activeAiSession?.taskBrief.rawText ?? '',
  );
  const [strictness, setStrictness] = useState<CurationStrictness>(
    () => activeAiSession?.taskBrief.strictness ?? 'balanced',
  );
  const [scopeMode, setScopeMode] = useState<SnapshotScopeMode>('all_eligible');
  const [includeCSharpMeta, setIncludeCSharpMeta] = useState(false);
  const [csharpMetaTier, setCsharpMetaTier] = useState<'compact' | 'full'>(
    'compact',
  );
  const [excludeDisposition, setExcludeDisposition] =
    useState<AiExcludeDisposition>(aiDispositionPolicy.onExclude);
  const [thinkingEffortOverride, setThinkingEffortOverride] =
    useState<ThinkingEffortPreset | null>(null);
  const [includeThoughts, setIncludeThoughts] = useState(false);

  // Nested drawers/overlays
  const [isVaultOpen, setIsVaultOpen] = useState(false);
  const [previewPayload, setPreviewPayload] = useState<{
    systemInstruction: string;
    userPrompt: string;
  } | null>(null);

  // Local async state for exact token count, key test, and quota ledger display
  const [exactCountResult, setExactCountResult] = useState<{
    signature: string;
    totalTokens: number;
  } | null>(null);
  const [isCountingExact, setIsCountingExact] = useState(false);
  const [isBuildingPreview, setIsBuildingPreview] = useState(false);
  const [isTestingActiveKey, setIsTestingActiveKey] = useState(false);
  const latestBriefRef = useRef(briefText);
  useEffect(() => {
    latestBriefRef.current = briefText;
  }, [briefText]);
  const [activeLedger, setActiveLedger] = useState<QuotaScopeLedger | null>(
    null,
  );
  const [runStartedAtMs, setRunStartedAtMs] = useState<number | null>(null);
  const [errorOccurredAtMs, setErrorOccurredAtMs] = useState<number | null>(
    null,
  );

  const nowMs = useAiQuotaTicker(true, 10_000);

  const rootName = useMemo(() => {
    if (rootHandle?.name) return rootHandle.name;
    if (syncProjectName) return syncProjectName;
    return nodes.find((n) => n.depth === 0)?.name ?? 'project';
  }, [rootHandle?.name, syncProjectName, nodes]);

  const workspaceCounts = useMemo(() => {
    let eligibleFiles = 0;
    let selectedEligibleFiles = 0;
    let csharpFiles = 0;
    let eligibleDirs = 0;
    let rawPathChars = 0;

    for (const n of nodes) {
      if (n.depth === 0 || n.isGloballyIgnored || n.isLocallyIgnored) continue;
      if (n.isDirectory) {
        eligibleDirs++;
        continue;
      }
      eligibleFiles++;
      if (n.isSelected) selectedEligibleFiles++;
      if (n.name.toLowerCase().endsWith('.cs')) csharpFiles++;
      rawPathChars += n.name.length + 1;
    }

    // Approximate m1t-dir-v1 wire tokens without disk I/O
    const estimatedTreeOnlyTokens = Math.max(
      60,
      Math.ceil((rawPathChars + eligibleDirs * 38) / 3.75),
    );

    return {
      eligibleFiles,
      selectedEligibleFiles,
      csharpFiles,
      estimatedTreeOnlyTokens,
    };
  }, [nodes]);

  const effectiveMetaMode: CSharpMetaModeForAi =
    includeCSharpMeta && workspaceCounts.csharpFiles > 0
      ? csharpMetaTier
      : 'off';

  const selectedModel = useMemo(
    () => availableModels.find((m) => m.id === selectedModelId) ?? null,
    [availableModels, selectedModelId],
  );

  const activeKeyMeta = useMemo(
    () => keyProfiles.find((k) => k.id === activeKeyId) ?? null,
    [keyProfiles, activeKeyId],
  );

  const fallbackModel = useMemo(
    () => getRecommendedFallbackModel(availableModels, selectedModelId),
    [availableModels, selectedModelId],
  );

  const effectiveThinkingEffort: ThinkingEffortPreset =
    thinkingEffortOverride &&
    selectedModel?.supportedThinkingLevels.includes(thinkingEffortOverride)
      ? thinkingEffortOverride
      : (selectedModel?.defaultThinkingEffort ?? 'medium');

  const isRunning = ACTIVE_RUN_SET.has(aiRunStatus);
  const isVaultLocked = vaultStatus?.mode === 'passphrase_locked';
  const briefValidation = useMemo(
    () => validateTaskBrief(briefText),
    [briefText],
  );

  const canRun =
    !isRunning &&
    !isVaultLocked &&
    Boolean(activeKeyId) &&
    Boolean(selectedModel) &&
    hasAcceptedPrivacyConsent &&
    briefValidation.ok &&
    workspaceCounts.eligibleFiles > 0;

  // Notify parent StudioModal whenever a nested drawer/overlay opens or closes
  useEffect(() => {
    onNestedOverlayChange?.(isVaultOpen || previewPayload !== null);
  }, [isVaultOpen, previewPayload, onNestedOverlayChange]);

  // Report unsaved changes to parent StudioModal to guard against accidental close
  const isConfigDirty = useMemo(() => {
    const initialBrief = activeAiSession?.taskBrief.rawText ?? '';
    const initialStrictness = activeAiSession?.taskBrief.strictness ?? 'balanced';
    const briefChanged =
      briefText.trim().length > 0 && briefText !== initialBrief;
    return (
      briefChanged ||
      strictness !== initialStrictness ||
      includeCSharpMeta ||
      scopeMode !== 'all_eligible' ||
      excludeDisposition !== aiDispositionPolicy.onExclude ||
      includeThoughts
    );
  }, [
    activeAiSession?.taskBrief.rawText,
    activeAiSession?.taskBrief.strictness,
    briefText,
    strictness,
    includeCSharpMeta,
    scopeMode,
    excludeDisposition,
    aiDispositionPolicy.onExclude,
    includeThoughts,
  ]);

  useEffect(() => {
    onDirtyChange?.(isConfigDirty);
  }, [isConfigDirty, onDirtyChange]);

  // Auto-discover models when opening Studio with an already-selected unlocked key
  const autoLoadedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      !activeKeyId ||
      isVaultLocked ||
      availableModels.length > 0 ||
      isDiscoveringModels ||
      autoLoadedKeyRef.current === activeKeyId
    ) {
      return;
    }
    autoLoadedKeyRef.current = activeKeyId;
    void refreshGeminiModels(false).catch(() => {
      // Allow manual retry via Refresh button if transient failure occurs
    });
  }, [
    activeKeyId,
    isVaultLocked,
    availableModels.length,
    isDiscoveringModels,
    refreshGeminiModels,
  ]);

  // Fetch local quota ledger for active (projectGroupId, modelId)
  useEffect(() => {
    if (!activeKeyMeta || !selectedModel) {
      return;
    }

    let cancelled = false;
    void getAiContainer()
      .quotaLedgerRepo.getLedger(activeKeyMeta.projectGroupId, selectedModel.id)
      .then((ledger) => {
        if (!cancelled) setActiveLedger(ledger);
      })
      .catch(() => {
        if (!cancelled) setActiveLedger(null);
      });

    return () => {
      cancelled = true;
    };
  }, [activeKeyMeta, selectedModel, aiRunStatus]);

  // Token breakdown estimate
  const compactProjectedDelta = projectCSharpMetaOverheadTokens(
    workspaceCounts.csharpFiles,
    'compact',
  );
  const fullProjectedDelta = projectCSharpMetaOverheadTokens(
    workspaceCounts.csharpFiles,
    'full',
  );

  const projectedTreeTokens =
    workspaceCounts.estimatedTreeOnlyTokens +
    projectCSharpMetaOverheadTokens(
      workspaceCounts.csharpFiles,
      effectiveMetaMode,
    );
  const estimatedSystemTokens = effectiveMetaMode === 'off' ? 540 : 620;
  const estimatedSchemaTokens = estimateSchemaOverheadTokens(
    selectedModel?.structuredJsonSupport ?? 'response_json_schema',
  );
  const estimatedBriefTokens = Math.ceil(
    new TextEncoder().encode(briefText.trim()).byteLength / 3.4,
  );

  const softTpmLimit = selectedModel?.defaultSoftLimits.tpm ?? 250_000;
  const contextWindow = selectedModel?.inputTokenLimit ?? 1_048_576;

  const exactSignature = `${selectedModelId ?? ''}::${effectiveMetaMode}::${scopeMode}::${strictness}::${briefText.length}`;
  const activeExactTokens =
    exactCountResult && exactCountResult.signature === exactSignature
      ? exactCountResult.totalTokens
      : null;

  const showFullMetaTpmWarning =
    includeCSharpMeta &&
    csharpMetaTier === 'full' &&
    workspaceCounts.estimatedTreeOnlyTokens + fullProjectedDelta >
      softTpmLimit * 0.75;

  const quotaMetrics = useMemo(() => {
    const limits = selectedModel?.defaultSoftLimits ?? {
      rpm: 5,
      tpm: 250_000,
      rpd: 20,
      source: 'default_heuristic' as const,
    };
    if (!activeLedger) {
      return {
        rpm: 0,
        tpm: 0,
        rpd: 0,
        limits,
      };
    }
    const rolling = computeRollingUsage(activeLedger, nowMs);
    return {
      rpm: rolling.currentRpm,
      tpm: rolling.currentTpm,
      rpd: rolling.currentRpd,
      limits: activeLedger.limits,
    };
  }, [activeLedger, selectedModel, nowMs]);

  const handleRun = (overrides?: {
    metaMode?: CSharpMetaModeForAi;
    thinkingEffort?: ThinkingEffortPreset;
    maxOutputTokens?: number;
  }) => {
    if (!activeKeyId || !selectedModel || !briefValidation.ok || isVaultLocked) {
      return;
    }

    const nextMeta = overrides?.metaMode ?? effectiveMetaMode;
    setRunStartedAtMs(Date.now());
    setErrorOccurredAtMs(null);

    void startAiContextFilter({
      taskBrief: {
        rawText: briefText,
        strictness,
        targetExcludeDisposition: excludeDisposition,
      },
      metaMode: nextMeta,
      scopeMode,
      thinkingEffort: overrides?.thinkingEffort ?? effectiveThinkingEffort,
      includeThoughtSummary: includeThoughts,
      maxOutputTokens: overrides?.maxOutputTokens,
    }).then(() => {
      if (useFileStore.getState().aiRunStatus === 'error') {
        setErrorOccurredAtMs(Date.now());
      }
    });
  };

  // Keep parent Ctrl+Enter hotkey wired to latest form state
  useEffect(() => {
    registerRunTrigger?.({
      canRun,
      trigger: () => handleRun(),
    });
  });

  const handlePreviewPayload = async () => {
    setIsBuildingPreview(true);
    setPreviewPayload(null);
    const briefAtClick = briefText;
    try {
      const snapshot = await getAiContainer().buildSnapshot.execute({
        nodes,
        rootName,
        sourceMode,
        scopeMode,
        metaMode: effectiveMetaMode,
        isRestoredFromProfile,
        baseMetricsMap,
      });

      const resolvedBrief = (latestBriefRef.current || briefAtClick).trim();
      const composed = composeCurationPrompt({
        taskBrief: {
          rawText: resolvedBrief || '(Task brief not entered yet)',
          strictness,
          targetExcludeDisposition: excludeDisposition,
        },
        snapshot,
        structuredJsonSupport:
          selectedModel?.structuredJsonSupport ?? 'response_json_schema',
      });

      setPreviewPayload({
        systemInstruction: composed.systemInstruction,
        userPrompt: composed.userPrompt,
      });
    } catch (err) {
      showToast(
        'error',
        t('common.error'),
        err instanceof Error ? err.message : t('common.error'),
      );
    } finally {
      setIsBuildingPreview(false);
    }
  };

  const handleCountExact = async () => {
    if (!activeKeyId || !selectedModel || isCountingExact || isVaultLocked) {
      return;
    }
    if (!briefValidation.ok) {
      showToast('warning', t('common.warning'), t('aiFilter.configure.briefMinHint'));
      return;
    }

    setIsCountingExact(true);
    try {
      const prepared = await getAiContainer().runContextFilter.preparePreflight({
        nodes,
        rootName,
        sourceMode,
        isRestoredFromProfile,
        baseMetricsMap,
        keyId: activeKeyId,
        model: selectedModel,
        taskBrief: {
          rawText: briefText,
          strictness,
          targetExcludeDisposition: excludeDisposition,
        },
        metaMode: effectiveMetaMode,
        scopeMode,
      });

      setExactCountResult({
        signature: exactSignature,
        totalTokens: prepared.preflightDecision.effectiveInputTokens,
      });
    } catch (err) {
      showToast(
        'error',
        t('common.error'),
        err instanceof Error ? err.message : t('common.error'),
      );
    } finally {
      setIsCountingExact(false);
    }
  };

  const handleTestActiveKey = async () => {
    if (!activeKeyId || isTestingActiveKey || isVaultLocked) return;
    setIsTestingActiveKey(true);
    try {
      const res = await testGeminiKey(activeKeyId);
      if (res.valid) {
        showToast('success', t('common.success'), t('aiFilter.vault.statusValid'));
      } else if (res.error) {
        showToast('error', t('common.error'), res.error.message);
      }
    } catch (err) {
      showToast(
        'error',
        t('common.error'),
        err instanceof Error ? err.message : t('common.error'),
      );
    } finally {
      setIsTestingActiveKey(false);
    }
  };

  const handleRefreshModels = async () => {
    if (!activeKeyId || isVaultLocked) return;
    try {
      await refreshGeminiModels(true);
    } catch (err) {
      showToast(
        'error',
        t('common.error'),
        err instanceof Error ? err.message : t('common.error'),
      );
    }
  };

  const handleDowngradeMeta = (mode: 'compact' | 'off') => {
    clearAiError();
    if (mode === 'off') {
      setIncludeCSharpMeta(false);
    } else {
      setIncludeCSharpMeta(true);
      setCsharpMetaTier('compact');
    }
    setExactCountResult(null);
  };

  const handleSwitchModel = (modelId: string, retryImmediately: boolean) => {
    setSelectedModelId(modelId);
    clearAiError();
    if (retryImmediately) {
      setTimeout(() => {
        const nextState = useFileStore.getState();
        const nextModel = nextState.availableModels.find((m) => m.id === modelId);
        if (nextModel && nextState.activeKeyId && briefValidation.ok) {
          setRunStartedAtMs(Date.now());
          void startAiContextFilter({
            taskBrief: {
              rawText: briefText,
              strictness,
              targetExcludeDisposition: excludeDisposition,
            },
            metaMode: effectiveMetaMode,
            scopeMode,
            thinkingEffort: nextModel.defaultThinkingEffort,
            includeThoughtSummary: includeThoughts,
          });
        }
      }, 0);
    }
  };

  const strictnessDesc =
    strictness === 'conservative'
      ? t('aiFilter.configure.strictnessConservativeDesc')
      : strictness === 'balanced'
        ? t('aiFilter.configure.strictnessBalancedDesc')
        : t('aiFilter.configure.strictnessFocusedDesc');

  const ptResetCountdown = formatCountdownDuration(msUntilNextMidnightPt(nowMs));

  return (
    <div className="ai-config-root">
      <div className="ai-config-scroll">
        <AiRunStatusBanner
          status={aiRunStatus}
          progress={aiRunProgress}
          runStartedAtMs={runStartedAtMs}
          errorOccurredAtMs={errorOccurredAtMs}
          activeModelId={selectedModelId}
          fallbackModel={fallbackModel}
          lastError={lastAiError}
          lastValidationFailure={lastAiValidationFailure}
          onCancel={cancelAiRun}
          onDismissError={clearAiError}
          onOpenVault={() => setIsVaultOpen(true)}
          onSwitchModel={handleSwitchModel}
          onDowngradeMeta={handleDowngradeMeta}
          onRetryLowThinking={() =>
            handleRun({ thinkingEffort: 'low', maxOutputTokens: 32_768 })
          }
          onRetryNow={() => handleRun()}
          onInspectRaw={onInspectRaw}
        />

        <div className="ai-config-grid">
          {/* LEFT COLUMN: Task Intent & Snapshot Scope */}
          <div className="ai-config-col">
            <div className="ai-config-card">
              <div className="ai-config-label-row">
                <label className="ai-config-label" htmlFor="ai-task-brief-input">
                  <IconNotes size={16} className="ai-config-label-icon" />
                  {t('aiFilter.configure.briefLabel')}
                </label>
                <span
                  className={`ai-config-counter ${briefText.length > 0 && !briefValidation.ok ? 'is-short' : ''}`}
                >
                  {briefText.length.toLocaleString()} /{' '}
                  {MAX_TASK_BRIEF_CHARS.toLocaleString()}
                </span>
              </div>

              <textarea
                id="ai-task-brief-input"
                className="ai-config-textarea"
                maxLength={MAX_TASK_BRIEF_CHARS}
                placeholder={t('aiFilter.configure.briefPlaceholder')}
                value={briefText}
                onChange={(e) => setBriefText(e.target.value)}
                disabled={isRunning}
              />

              {briefText.length === 0 && (
                <div className="ai-config-starters">
                  <span className="ai-config-starter-label">
                    {t('aiFilter.configure.starterLabel')}
                  </span>
                  {(['feature', 'bug', 'refactor', 'shaders'] as const).map(
                    (starterKey) => (
                      <button
                        key={starterKey}
                        type="button"
                        className="ai-config-starter-chip"
                        onClick={() =>
                          setBriefText(
                            t(`aiFilter.configure.starters.${starterKey}`),
                          )
                        }
                      >
                        {starterKey}
                      </button>
                    ),
                  )}
                </div>
              )}

              {briefText.length > 0 && !briefValidation.ok ? (
                <span className="ai-config-hint ai-config-hint--warn">
                  {t('aiFilter.configure.briefMinHint')}
                </span>
              ) : (
                <span className="ai-config-hint">
                  {t('aiFilter.configure.briefTip')}
                </span>
              )}
            </div>

            {/* Curation Strictness */}
            <div className="ai-config-card">
              <span className="ai-config-label">
                <IconShieldHalf size={16} className="ai-config-label-icon" />
                {t('aiFilter.configure.strictness')}
              </span>
              <div
                className="ai-strictness-grid"
                role="radiogroup"
                aria-label={t('aiFilter.configure.strictness')}
              >
                {(
                  [
                    ['conservative', 'strictnessConservative', '~20–40%', IconShieldCheck],
                    ['balanced', 'strictnessBalanced', '~50–75%', IconScale],
                    ['focused', 'strictnessFocused', '~70–90%', IconTarget],
                  ] as const
                ).map(([val, labelKey, pctLabel, IconComp]) => (
                  <button
                    key={val}
                    type="button"
                    role="radio"
                    aria-checked={strictness === val}
                    className={`ai-strictness-card ${strictness === val ? 'is-active' : ''}`}
                    disabled={isRunning}
                    onClick={() => setStrictness(val)}
                  >
                    <span className="ai-strictness-card-top">
                      <IconComp size={15} />
                      <span>{t(`aiFilter.configure.${labelKey}`)}</span>
                    </span>
                    <span className="ai-strictness-pct">{pctLabel}</span>
                  </button>
                ))}
              </div>
              <span className="ai-config-hint">{strictnessDesc}</span>
            </div>

            {/* Snapshot Scope & Explicit C# Meta-Analysis Opt-In (Default OFF) */}
            <div className="ai-config-card">
              <span className="ai-config-label">
                <IconFolders size={16} className="ai-config-label-icon" />
                {t('aiFilter.configure.scopeLabel')}
              </span>
              <div
                className="ai-radio-stack"
                role="radiogroup"
                aria-label={t('aiFilter.configure.scopeLabel')}
              >
                <label className="ai-radio-option">
                  <input
                    type="radio"
                    name="ai-scope-mode"
                    checked={scopeMode === 'all_eligible'}
                    disabled={isRunning}
                    onChange={() => setScopeMode('all_eligible')}
                  />
                  <span>
                    {t('aiFilter.configure.scopeAllEligible', {
                      count: workspaceCounts.eligibleFiles,
                    })}
                  </span>
                </label>

                <label className="ai-radio-option">
                  <input
                    type="radio"
                    name="ai-scope-mode"
                    checked={scopeMode === 'selected_only'}
                    disabled={isRunning}
                    onChange={() => setScopeMode('selected_only')}
                  />
                  <span>
                    {t('aiFilter.configure.scopeSelectedOnly', {
                      count: workspaceCounts.selectedEligibleFiles,
                    })}
                  </span>
                </label>
              </div>

              <div
                className={`ai-meta-box ${includeCSharpMeta ? 'is-enabled' : ''} ${workspaceCounts.csharpFiles === 0 ? 'is-disabled' : ''}`}
              >
                <label className="ai-meta-checkbox">
                  <input
                    type="checkbox"
                    checked={includeCSharpMeta}
                    disabled={isRunning || workspaceCounts.csharpFiles === 0}
                    onChange={(e) => setIncludeCSharpMeta(e.target.checked)}
                  />
                  <IconCode size={15} className="ai-config-label-icon" />
                  <span>
                    {workspaceCounts.csharpFiles > 0
                      ? t('aiFilter.configure.csharpMetaCheckbox', {
                          count: workspaceCounts.csharpFiles,
                        })
                      : t('aiFilter.configure.noCsFiles')}
                  </span>
                </label>

                {workspaceCounts.csharpFiles > 0 && !includeCSharpMeta && (
                  <span className="ai-config-hint">
                    {t('aiFilter.configure.csharpMetaWarning')}
                  </span>
                )}

                {workspaceCounts.csharpFiles > 0 && includeCSharpMeta && (
                  <div className="ai-meta-sub" role="radiogroup">
                    <label className="ai-radio-option">
                      <input
                        type="radio"
                        name="ai-cs-meta-tier"
                        checked={csharpMetaTier === 'compact'}
                        disabled={isRunning}
                        onChange={() => setCsharpMetaTier('compact')}
                      />
                      <span>
                        {t('aiFilter.configure.csharpMetaCompact', {
                          tokens: formatCompactTokens(compactProjectedDelta),
                        })}
                      </span>
                    </label>
                    <label className="ai-radio-option">
                      <input
                        type="radio"
                        name="ai-cs-meta-tier"
                        checked={csharpMetaTier === 'full'}
                        disabled={isRunning}
                        onChange={() => setCsharpMetaTier('full')}
                      />
                      <span>
                        {t('aiFilter.configure.csharpMetaFull', {
                          tokens: formatCompactTokens(fullProjectedDelta),
                        })}
                      </span>
                    </label>
                    {showFullMetaTpmWarning && (
                      <span className="ai-config-hint ai-config-hint--warn">
                        {t('aiFilter.configure.csharpMetaTpmWarn')}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <span className="ai-config-label" style={{ marginTop: '4px' }}>
                <IconFilterOff size={16} className="ai-config-label-icon" />
                {t('aiFilter.configure.initialDispositionLabel')}
              </span>
              <div
                className="ai-segmented ai-segmented--2"
                role="radiogroup"
                aria-label={t('aiFilter.configure.initialDispositionLabel')}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={excludeDisposition === 'demote_to_meta_only'}
                  className={`ai-seg-btn ${excludeDisposition === 'demote_to_meta_only' ? 'is-active' : ''}`}
                  disabled={isRunning}
                  onClick={() => setExcludeDisposition('demote_to_meta_only')}
                >
                  <IconBinaryTree size={15} />
                  {t('aiFilter.panel.modeMetaOnly')}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={excludeDisposition === 'exclude_from_selection'}
                  className={`ai-seg-btn ${excludeDisposition === 'exclude_from_selection' ? 'is-active' : ''}`}
                  disabled={isRunning}
                  onClick={() => setExcludeDisposition('exclude_from_selection')}
                >
                  <IconEyeOff size={15} />
                  {t('aiFilter.panel.modeFullExclude')}
                </button>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: Key Vault, Model Discovery, Quota & Token Budget */}
          <div className="ai-config-col">
            <div className="ai-config-card">
              <div className="ai-config-label-row">
                <label className="ai-config-label" htmlFor="ai-active-key-select">
                  <IconKey size={16} className="ai-config-label-icon" />
                  {t('aiFilter.configure.keyLabel')}
                </label>
                <button
                  type="button"
                  className="ai-inline-btn"
                  onClick={() => setIsVaultOpen(true)}
                  disabled={isRunning}
                >
                  {isVaultLocked ? <IconLock size={14} /> : <IconKey size={14} />}
                  {t('aiFilter.vault.manageKeys')}
                </button>
              </div>

              {isVaultLocked ? (
                <div className="ai-config-hint ai-config-hint--warn">
                  {t('aiFilter.configure.vaultLockedWarning')}
                </div>
              ) : (
                <div className="ai-key-row">
                  <ApiKeySelectorDropdown
                    keys={keyProfiles}
                    selectedKeyId={activeKeyId}
                    disabled={isRunning}
                    onSelectKey={(keyId) => void selectGeminiKey(keyId)}
                  />

                  {activeKeyId && (
                    <button
                      type="button"
                      className="ai-inline-btn"
                      disabled={isRunning || isTestingActiveKey}
                      onClick={() => void handleTestActiveKey()}
                    >
                      {isTestingActiveKey ? (
                        <IconLoader2 size={14} className="spin" />
                      ) : (
                        <IconCheck size={14} />
                      )}
                      {t('aiFilter.vault.testKey')}
                    </button>
                  )}
                </div>
              )}

              <ModelSelectorDropdown
                models={availableModels}
                selectedModelId={selectedModelId}
                showPaidModels={showPaidModels}
                isLoading={isDiscoveringModels}
                disabled={isRunning || !activeKeyId || isVaultLocked}
                onSelectModel={setSelectedModelId}
                onToggleShowPaid={setShowPaidModels}
                onRefresh={() => void handleRefreshModels()}
              />

              {/* Local Quota Ledger Display */}
              {selectedModel && (
                <div className="ai-quota-box">
                  <div className="ai-quota-header">
                    <span className="ai-quota-title">
                      <IconGauge size={15} className="ai-config-label-icon" />
                      {t('aiFilter.configure.quotaTitle')}
                    </span>
                    <span className="ai-quota-reset">
                      {t('aiFilter.configure.quotaResetsIn', {
                        time: ptResetCountdown,
                      })}
                    </span>
                  </div>
                  <div className="ai-quota-meters">
                    <div className="ai-quota-meter">
                      <span className="ai-quota-meter-label">
                        {t('aiFilter.configure.rpm')}
                      </span>
                      <span className="ai-quota-meter-val">
                        {quotaMetrics.rpm} / {quotaMetrics.limits.rpm}
                      </span>
                    </div>
                    <div className="ai-quota-meter">
                      <span className="ai-quota-meter-label">
                        {t('aiFilter.configure.tpm')}
                      </span>
                      <span className="ai-quota-meter-val">
                        {formatCompactTokens(quotaMetrics.tpm)} /{' '}
                        {formatCompactTokens(quotaMetrics.limits.tpm)}
                      </span>
                    </div>
                    <div className="ai-quota-meter">
                      <span className="ai-quota-meter-label">
                        {t('aiFilter.configure.rpd')}
                      </span>
                      <span className="ai-quota-meter-val">
                        {quotaMetrics.rpd} / {quotaMetrics.limits.rpd}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Thinking Effort Selector */}
              {selectedModel && selectedModel.thinkingProtocol !== 'none' && (
                <>
                  <span className="ai-config-label">
                    <IconBrain size={16} className="ai-config-label-icon" />
                    {t('aiFilter.configure.thinkingEffort')}
                  </span>
                  <div
                    className={`ai-segmented ${selectedModel.supportedThinkingLevels.length === 4 ? 'ai-segmented--4' : ''}`}
                    role="radiogroup"
                    aria-label={t('aiFilter.configure.thinkingEffort')}
                  >
                    {selectedModel.supportedThinkingLevels.map((lvl) => {
                      const labelKey =
                        lvl === 'minimal'
                          ? 'effortMinimal'
                          : lvl === 'low'
                            ? 'effortLow'
                            : lvl === 'medium'
                              ? 'effortMedium'
                              : 'effortHigh';
                      const EffortIcon =
                        lvl === 'minimal'
                          ? IconBolt
                          : lvl === 'low'
                            ? IconSparkles
                            : lvl === 'medium'
                              ? IconBulb
                              : IconFlame;
                      return (
                        <button
                          key={lvl}
                          type="button"
                          role="radio"
                          aria-checked={effectiveThinkingEffort === lvl}
                          className={`ai-seg-btn ${effectiveThinkingEffort === lvl ? 'is-active' : ''}`}
                          disabled={isRunning}
                          onClick={() => setThinkingEffortOverride(lvl)}
                        >
                          <EffortIcon size={14} />
                          {t(`aiFilter.configure.${labelKey}`)}
                        </button>
                      );
                    })}
                  </div>
                  <label className="ai-thoughts-check">
                    <input
                      type="checkbox"
                      checked={includeThoughts}
                      disabled={isRunning}
                      onChange={(e) => setIncludeThoughts(e.target.checked)}
                    />
                    <IconMessageDots size={14} className="ai-config-label-icon" />
                    <span>{t('aiFilter.configure.includeThoughts')}</span>
                  </label>
                </>
              )}
            </div>

            <TokenBudgetGauge
              treeTokens={projectedTreeTokens}
              systemTokens={estimatedSystemTokens}
              schemaTokens={estimatedSchemaTokens}
              briefTokens={estimatedBriefTokens}
              exactTotalTokens={activeExactTokens}
              softTpmLimit={softTpmLimit}
              contextWindow={contextWindow}
              isCountingExact={isCountingExact}
              isBuildingPreview={isBuildingPreview}
              canCountExact={
                !isRunning &&
                Boolean(activeKeyId) &&
                Boolean(selectedModel) &&
                !isVaultLocked &&
                briefValidation.ok
              }
              canPreviewPayload={!isRunning && workspaceCounts.eligibleFiles > 0}
              onPreviewPayload={() => void handlePreviewPayload()}
              onCountExact={() => void handleCountExact()}
            />
          </div>
        </div>
      </div>

      {/* STICKY FOOTER: Consent Gate / Soft TPM Warning / Primary Run CTA */}
      <footer className="ai-config-footer">
        {aiRunStatus === 'preflight_warning' && lastPreflightDecision ? (
          <div className="ai-preflight-interstitial" role="alert">
            <div className="ai-preflight-title">
              <IconAlertTriangle size={16} />
              <span>{t('aiFilter.configure.preflightTpmTitle')}</span>
            </div>
            <p className="ai-preflight-desc">
              {t('aiFilter.configure.preflightTpmDesc', {
                effective: lastPreflightDecision.effectiveInputTokens.toLocaleString(),
                limit: lastPreflightDecision.limits.tpm.toLocaleString(),
                model: selectedModelId ?? 'Gemini',
              })}
            </p>
            <div className="ai-preflight-actions">
              {effectiveMetaMode === 'full' && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    cancelAiRun();
                    handleDowngradeMeta('compact');
                  }}
                >
                  {t('aiFilter.configure.switchCompact')}
                </Button>
              )}
              {effectiveMetaMode !== 'off' && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    cancelAiRun();
                    handleDowngradeMeta('off');
                  }}
                >
                  {t('aiFilter.configure.switchTreeOnly')}
                </Button>
              )}
              <button
                type="button"
                className="ai-run-cta"
                onClick={() => void confirmPreflightAndDispatch()}
              >
                <IconSparkles size={15} />
                {t('aiFilter.configure.proceedAnyway')}
              </button>
              <Button variant="secondary" onClick={cancelAiRun}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {!hasAcceptedPrivacyConsent && (
              <div className="ai-consent-bar">
                <span>{t('aiFilter.configure.consentNotice')}</span>
                <label className="ai-consent-check">
                  <input
                    type="checkbox"
                    checked={hasAcceptedPrivacyConsent}
                    onChange={(e) => {
                      if (e.target.checked) {
                        void acceptAiPrivacyConsent();
                      }
                    }}
                  />
                  <span>{t('aiFilter.configure.consentCheckbox')}</span>
                </label>
              </div>
            )}

            <div className="ai-footer-actions">
              <Button variant="secondary" onClick={onCloseModal}>
                {t('common.cancel')}
              </Button>
              <button
                type="button"
                className="ai-run-cta"
                disabled={!canRun}
                onClick={() => handleRun()}
              >
                {isRunning ? (
                  <IconLoader2 size={16} className="spin" />
                ) : (
                  <IconSparkles size={16} />
                )}
                {isRunning
                  ? t('aiFilter.configure.runningBtn')
                  : t('aiFilter.configure.runBtn')}
              </button>
            </div>
          </>
        )}
      </footer>

      <KeyVaultDrawer
        isOpen={isVaultOpen}
        onClose={() => setIsVaultOpen(false)}
      />

      <PromptPreviewOverlay
        isOpen={previewPayload !== null}
        systemInstruction={previewPayload?.systemInstruction ?? ''}
        userPrompt={previewPayload?.userPrompt ?? ''}
        onClose={() => setPreviewPayload(null)}
      />
    </div>
  );
}