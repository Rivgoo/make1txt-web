import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconAdjustments,
  IconAlertTriangle,
  IconChecklist,
  IconCode,
  IconFolder,
  IconLock,
  IconSparkles,
} from '@tabler/icons-react';
import { Button } from '@/shared/ui/Button/Button';
import { Modal } from '@/shared/ui/Modal/Modal';
import { useToast } from '@/shared/context/useToast';
import { useFileStore } from '@/store/useFileStore';
import {
  useAiFilterHotkeys,
  type AiStudioHotkeyTab,
} from '../hooks/useAiFilterHotkeys';
import { AiConfigureTab } from './tabs/AiConfigureTab';
import { AiReviewStudioTab } from './tabs/AiReviewStudioTab';
import { DiscrepancyResolverTab } from './tabs/DiscrepancyResolverTab';
import { AiInspectorTab } from './tabs/AiInspectorTab';
import './AiFilterStudioModal.css';

export type AiStudioTabId = AiStudioHotkeyTab;

export interface AiFilterStudioModalProps {
  isOpen: boolean;
  initialTab?: AiStudioTabId;
  onClose: () => void;
  onLocateNodeInTree?: (relativePath: string) => void;
}

const RUNNING_STATUSES = new Set([
  'building_snapshot',
  'counting_tokens',
  'preflight_warning',
  'awaiting_gemini',
  'retrying',
  'grounding',
  'error',
]);

export function AiFilterStudioModal({
  isOpen,
  initialTab,
  onClose,
  onLocateNodeInTree,
}: AiFilterStudioModalProps) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const {
    nodes,
    rootHandle,
    syncProjectName,
    vaultStatus,
    activeAiSession,
    aiCompiledRuleSet,
    recentAiSessions,
    lastAiValidationFailure,
    isAiFilterActive,
    aiRunStatus,
    cancelAiRun,
    getStats,
  } = useFileStore();

  const stats = getStats();
  const pendingDiscrepancies =
    activeAiSession?.groundingReport.summary.pendingUserActionCount ?? 0;
  const unresolvedReviews = stats.aiUnresolvedReviewFiles;

  const hasFilterResult = activeAiSession !== null || aiCompiledRuleSet !== null;
  const isInspectorUnlocked =
    hasFilterResult ||
    lastAiValidationFailure !== null ||
    recentAiSessions.length > 0;
  const isRunning = RUNNING_STATUSES.has(aiRunStatus) && aiRunStatus !== 'error';

  const canAccessTab = (tab: AiStudioTabId): boolean => {
    if (tab === 'configure') return true;
    if (tab === 'inspector') return isInspectorUnlocked;
    return hasFilterResult;
  };

  // Smart FSM default tab routing (SPEC-06 §2.2)
  const smartDefaultTab: AiStudioTabId = useMemo(() => {
    if (initialTab) return initialTab;
    if (RUNNING_STATUSES.has(aiRunStatus)) return 'configure';
    if (pendingDiscrepancies > 0) return 'discrepancies';
    if (unresolvedReviews > 0) return 'review';
    return 'configure';
  }, [initialTab, aiRunStatus, pendingDiscrepancies, unresolvedReviews]);

  const [tabOverride, setTabOverride] = useState<AiStudioTabId | null>(null);
  const [hasNestedOverlay, setHasNestedOverlay] = useState(false);
  const [isConfigDirty, setIsConfigDirty] = useState(false);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);

  // Latch the smart initial tab when the modal transitions from closed -> open
  // so resolving the last discrepancy does NOT yank the user away from Tab 3.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      wasOpenRef.current = true;
      queueMicrotask(() => setTabOverride((prev) => prev ?? smartDefaultTab));
    } else if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      queueMicrotask(() => {
        setTabOverride(null);
        setHasNestedOverlay(false);
        setIsConfigDirty(false);
        setShowCloseConfirm(false);
      });
    }
  }, [isOpen, smartDefaultTab]);

  const runTriggerRef = useRef<{ canRun: boolean; trigger: () => void }>({
    canRun: false,
    trigger: () => {},
  });

  // Auto-route to Discrepancies or Review upon completion of a fresh AI session
  const prevSessionIdRef = useRef<string | null>(activeAiSession?.id ?? null);
  useEffect(() => {
    const currentId = activeAiSession?.id ?? null;
    if (currentId && currentId !== prevSessionIdRef.current) {
      prevSessionIdRef.current = currentId;
      const nextTab: AiStudioTabId =
        pendingDiscrepancies > 0 ? 'discrepancies' : 'review';
      queueMicrotask(() => setTabOverride(nextTab));
    } else if (!currentId) {
      prevSessionIdRef.current = null;
    }
  }, [activeAiSession?.id, pendingDiscrepancies]);

  const activeTab: AiStudioTabId = (() => {
    const candidate = tabOverride ?? smartDefaultTab;
    return canAccessTab(candidate) ? candidate : 'configure';
  })();

  const handleClose = () => {
    setTabOverride(null);
    setHasNestedOverlay(false);
    setIsConfigDirty(false);
    setShowCloseConfirm(false);
    onClose();
  };

  const requestClose = () => {
    if (isRunning || isConfigDirty) {
      setShowCloseConfirm(true);
      return;
    }
    handleClose();
  };

  const handleForceClose = () => {
    if (isRunning) {
      cancelAiRun();
    }
    handleClose();
  };

  const handleApplyAndProceed = () => {
    handleClose();
    showToast('success', t('common.success'), t('aiFilter.actions.appliedToast'));
  };

  const handleLocateAndClose = onLocateNodeInTree
    ? (relativePath: string) => {
        onLocateNodeInTree(relativePath);
        handleClose();
      }
    : undefined;

  useAiFilterHotkeys({
    isOpen,
    activeTab,
    onSelectTab: (tab) => {
      if (canAccessTab(tab)) {
        setTabOverride(tab);
      }
    },
    canTriggerRun: true,
    onTriggerRun: () => {
      if (runTriggerRef.current.canRun) {
        runTriggerRef.current.trigger();
      }
    },
  });

  const workspaceName =
    rootHandle?.name ||
    syncProjectName ||
    nodes.find((n) => n.depth === 0)?.name ||
    '';

  const headerRight = (
    <div className="ai-studio-header-pills">
      {vaultStatus?.mode === 'passphrase_locked' && (
        <span className="ai-studio-pill ai-studio-pill--locked">
          <IconLock size={12} />
          {t('aiFilter.vault.unlockTitle')}
        </span>
      )}
      {isAiFilterActive && (
        <span className="ai-studio-pill ai-studio-pill--active">
          <IconSparkles size={12} />
          {t('aiFilter.card.activeStatus')}
        </span>
      )}
      {workspaceName && (
        <span className="ai-studio-pill">
          <IconFolder size={12} />
          {workspaceName}
        </span>
      )}
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      maxWidth="1480px"
      className="modal-content--studio"
      closeOnEscape={!hasNestedOverlay}
      onClose={requestClose}
      headerRight={headerRight}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <IconSparkles size={20} color="var(--ai-primary)" />
          {t('aiFilter.studioTitle')}
        </span>
      }
    >
      {showCloseConfirm && (
        <div className="ai-studio-close-confirm" role="alert">
          <span className="ai-studio-close-confirm-left">
            <IconAlertTriangle size={16} />
            <span>
              {isRunning
                ? t('aiFilter.closeConfirm.runningMessage')
                : t('aiFilter.closeConfirm.message')}
            </span>
          </span>
          <div className="ai-studio-close-confirm-actions">
            <Button
              variant="secondary"
              onClick={() => setShowCloseConfirm(false)}
              style={{ padding: '4px 12px', fontSize: '0.78rem' }}
            >
              {t('aiFilter.closeConfirm.stay')}
            </Button>
            <Button
              variant="danger"
              onClick={handleForceClose}
              style={{ padding: '4px 12px', fontSize: '0.78rem' }}
            >
              {isRunning
                ? t('aiFilter.closeConfirm.stopAndClose')
                : t('aiFilter.closeConfirm.discard')}
            </Button>
          </div>
        </div>
      )}

      <div
        className="ai-studio-tabs"
        role="tablist"
        aria-label={t('aiFilter.studioTitle')}
      >
        <button
          type="button"
          role="tab"
          id="ai-tab-configure"
          aria-selected={activeTab === 'configure'}
          aria-controls="ai-panel-configure"
          className={`ai-studio-tab ${activeTab === 'configure' ? 'is-active' : ''}`}
          onClick={() => setTabOverride('configure')}
        >
          <IconAdjustments size={16} />
          <span>1. {t('aiFilter.tabs.configure')}</span>
        </button>

        <button
          type="button"
          role="tab"
          id="ai-tab-review"
          aria-selected={activeTab === 'review'}
          aria-controls="ai-panel-review"
          disabled={!hasFilterResult}
          title={!hasFilterResult ? t('aiFilter.tabs.runFirstTooltip') : undefined}
          className={`ai-studio-tab ${activeTab === 'review' ? 'is-active' : ''}`}
          onClick={() => hasFilterResult && setTabOverride('review')}
        >
          <IconChecklist size={16} />
          <span>2. {t('aiFilter.tabs.review')}</span>
          {unresolvedReviews > 0 && (
            <span className="ai-studio-tab-badge ai-studio-tab-badge--review">
              {unresolvedReviews}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          id="ai-tab-discrepancies"
          aria-selected={activeTab === 'discrepancies'}
          aria-controls="ai-panel-discrepancies"
          disabled={!hasFilterResult}
          title={!hasFilterResult ? t('aiFilter.tabs.runFirstTooltip') : undefined}
          className={`ai-studio-tab ${activeTab === 'discrepancies' ? 'is-active' : ''}`}
          onClick={() => hasFilterResult && setTabOverride('discrepancies')}
        >
          <IconAlertTriangle size={16} />
          <span>3. {t('aiFilter.tabs.discrepancies')}</span>
          {pendingDiscrepancies > 0 && (
            <span className="ai-studio-tab-badge ai-studio-tab-badge--fix">
              {pendingDiscrepancies}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          id="ai-tab-inspector"
          aria-selected={activeTab === 'inspector'}
          aria-controls="ai-panel-inspector"
          disabled={!isInspectorUnlocked}
          title={!isInspectorUnlocked ? t('aiFilter.tabs.runFirstTooltip') : undefined}
          className={`ai-studio-tab ${activeTab === 'inspector' ? 'is-active' : ''}`}
          onClick={() => isInspectorUnlocked && setTabOverride('inspector')}
        >
          <IconCode size={16} />
          <span>4. {t('aiFilter.tabs.inspector')}</span>
        </button>
      </div>

      <div
        className="ai-studio-panel"
        role="tabpanel"
        id={`ai-panel-${activeTab}`}
        aria-labelledby={`ai-tab-${activeTab}`}
      >
        {activeTab === 'configure' && (
          <AiConfigureTab
            onCloseModal={requestClose}
            onInspectRaw={() => setTabOverride('inspector')}
            onNestedOverlayChange={setHasNestedOverlay}
            onDirtyChange={setIsConfigDirty}
            registerRunTrigger={(handler) => {
              runTriggerRef.current = handler;
            }}
          />
        )}

        {activeTab === 'review' && (
          <AiReviewStudioTab
            onLocateNodeInTree={handleLocateAndClose}
            onGoToDiscrepancies={() => setTabOverride('discrepancies')}
            onApplyAndProceed={handleApplyAndProceed}
          />
        )}

        {activeTab === 'discrepancies' && (
          <DiscrepancyResolverTab
            onNestedOverlayChange={setHasNestedOverlay}
            onGoToReview={() => setTabOverride('review')}
            onApplyAndProceed={handleApplyAndProceed}
          />
        )}

        {activeTab === 'inspector' && <AiInspectorTab />}
      </div>
    </Modal>
  );
}