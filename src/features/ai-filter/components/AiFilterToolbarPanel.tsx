import { useTranslation } from 'react-i18next';
import {
  IconAlertTriangle,
  IconSparkles,
  IconTrash,
  IconRefresh,
} from '@tabler/icons-react';
import { Button } from '@/shared/ui/Button/Button';
import { useFileStore } from '@/store/useFileStore';
import { useToast } from '@/shared/context/useToast';
import { formatCompactTokens } from '../utils/ai-ui-format.utils';
import type { AiStudioTabId } from './AiFilterStudioModal';
import './AiFilterToolbarPanel.css';

export interface AiFilterToolbarPanelProps {
  onOpenStudio: (tab?: AiStudioTabId) => void;
}

export function AiFilterToolbarPanel({
  onOpenStudio,
}: AiFilterToolbarPanelProps) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const {
    isAiFilterActive,
    activeAiSession,
    aiCompiledRuleSet,
    aiDispositionPolicy,
    showAiExcludedInTree,
    aiRestoredTaskSummary,
    aiRestoredModelId,
    setAiFilterActive,
    setAiDispositionPolicy,
    setShowAiExcludedInTree,
    clearActiveAiFilter,
    getStats,
  } = useFileStore();

  const stats = getStats();
  const hasRules = aiCompiledRuleSet !== null;
  const isRestoredFromProfile = hasRules && activeAiSession === null;
  const pendingFixes =
    activeAiSession?.groundingReport.summary.pendingUserActionCount ?? 0;
  const unresolvedReview = stats.aiUnresolvedReviewFiles;
  const totalAiSaved = stats.aiExcludedSavedTokens + stats.aiDemotedSavedTokens;

  const polarityLabel = aiCompiledRuleSet
    ? aiCompiledRuleSet.defaultVerdict === 'keep'
      ? t('aiFilter.panel.polarityExclude')
      : t('aiFilter.panel.polarityInclude')
    : null;

  const handleToggleMaster = () => {
    if (!hasRules) {
      onOpenStudio('configure');
      return;
    }
    const { autoEnabledTree } = setAiFilterActive(!isAiFilterActive);
    if (autoEnabledTree) {
      showToast('info', t('common.info'), t('structureOnly.autoEnabledTree'));
    }
  };

  const handleExcludeModeChange = (
    mode: 'demote_to_meta_only' | 'exclude_from_selection',
  ) => {
    const { autoEnabledTree } = setAiDispositionPolicy({ onExclude: mode });
    if (autoEnabledTree) {
      showToast('info', t('common.info'), t('structureOnly.autoEnabledTree'));
    }
  };

  const handleReviewModeChange = (
    mode: 'keep_full' | 'demote_to_meta_only' | 'exclude_from_selection',
  ) => {
    const { autoEnabledTree } = setAiDispositionPolicy({
      onUnresolvedReview: mode,
    });
    if (autoEnabledTree) {
      showToast('info', t('common.info'), t('structureOnly.autoEnabledTree'));
    }
  };

  const sessionBriefText =
    activeAiSession?.taskBrief.rawText ?? aiRestoredTaskSummary ?? null;
  const sessionModelText =
    activeAiSession?.modelId ?? aiRestoredModelId ?? null;

  return (
    <div className="ai-toolbar-panel" data-testid="ai-toolbar-panel">
      <div className="ai-toolbar-header">
        <div className="ai-toolbar-title-group">
          <span className="ai-toolbar-title">
            <IconSparkles size={16} color="var(--ai-primary)" />
            {t('aiFilter.title')}
          </span>
          <button
            type="button"
            className={`ai-toolbar-toggle ${isAiFilterActive ? 'is-on' : ''}`}
            onClick={handleToggleMaster}
            aria-pressed={isAiFilterActive}
            data-testid="ai-toolbar-master-toggle"
          >
            <span className="ai-toolbar-toggle-dot" />
            {isAiFilterActive ? t('aiFilter.active') : t('aiFilter.inactive')}
          </button>
          {polarityLabel && (
            <span className="ai-toolbar-polarity-pill">{polarityLabel}</span>
          )}
          {isRestoredFromProfile && (
            <span className="ai-toolbar-restored-pill">
              {t('aiFilter.panel.restoredNotice')}
            </span>
          )}
        </div>

        <Button
          variant="secondary"
          onClick={() => onOpenStudio(undefined)}
          style={{ padding: '3px 10px', fontSize: '0.74rem' }}
        >
          <IconSparkles size={14} color="var(--ai-primary)" />
          {t('aiFilter.openStudio')}
        </Button>
      </div>

      {hasRules ? (
        <>
          {(sessionBriefText || sessionModelText || totalAiSaved > 0) && (
            <div className="ai-toolbar-session-line">
              {sessionBriefText && (
                <span className="ai-toolbar-session-brief" title={sessionBriefText}>
                  “{sessionBriefText}”
                </span>
              )}
              {sessionModelText && <span>· {sessionModelText}</span>}
              {totalAiSaved > 0 && (
                <span className="ai-toolbar-saved">
                  · {t('aiFilter.card.savedTokens', { tokens: formatCompactTokens(totalAiSaved) })}
                </span>
              )}
            </div>
          )}

          <div className="ai-toolbar-controls">
            <div className="ai-toolbar-control-row">
              <span className="ai-toolbar-control-label">
                {t('aiFilter.panel.excludedMode')}
              </span>
              <div
                className="ai-toolbar-segmented"
                role="radiogroup"
                aria-label={t('aiFilter.panel.excludedMode')}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={aiDispositionPolicy.onExclude === 'demote_to_meta_only'}
                  className={`ai-toolbar-seg-btn ${aiDispositionPolicy.onExclude === 'demote_to_meta_only' ? 'is-active' : ''}`}
                  onClick={() => handleExcludeModeChange('demote_to_meta_only')}
                >
                  {t('aiFilter.panel.modeMetaOnly')}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={aiDispositionPolicy.onExclude === 'exclude_from_selection'}
                  className={`ai-toolbar-seg-btn ${aiDispositionPolicy.onExclude === 'exclude_from_selection' ? 'is-active' : ''}`}
                  onClick={() => handleExcludeModeChange('exclude_from_selection')}
                >
                  {t('aiFilter.panel.modeFullExclude')}
                </button>
              </div>
            </div>

            <div className="ai-toolbar-control-row">
              <span className="ai-toolbar-control-label">
                {t('aiFilter.panel.reviewMode')}
                {unresolvedReview === 0 && (
                  <span className="ai-toolbar-all-triaged">
                    ({t('aiFilter.panel.allTriaged')})
                  </span>
                )}
              </span>
              <div
                className="ai-toolbar-segmented"
                role="radiogroup"
                aria-label={t('aiFilter.panel.reviewMode')}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={aiDispositionPolicy.onUnresolvedReview === 'keep_full'}
                  className={`ai-toolbar-seg-btn ${aiDispositionPolicy.onUnresolvedReview === 'keep_full' ? 'is-active' : ''}`}
                  onClick={() => handleReviewModeChange('keep_full')}
                >
                  {t('aiFilter.panel.reviewKeep')}
                  {unresolvedReview > 0 ? ` (${unresolvedReview})` : ''}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={aiDispositionPolicy.onUnresolvedReview === 'demote_to_meta_only'}
                  className={`ai-toolbar-seg-btn ${aiDispositionPolicy.onUnresolvedReview === 'demote_to_meta_only' ? 'is-active' : ''}`}
                  onClick={() => handleReviewModeChange('demote_to_meta_only')}
                >
                  {t('aiFilter.panel.reviewMetaOnly')}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={aiDispositionPolicy.onUnresolvedReview === 'exclude_from_selection'}
                  className={`ai-toolbar-seg-btn ${aiDispositionPolicy.onUnresolvedReview === 'exclude_from_selection' ? 'is-active' : ''}`}
                  onClick={() => handleReviewModeChange('exclude_from_selection')}
                >
                  {t('aiFilter.panel.reviewExclude')}
                </button>
              </div>
            </div>

            <label className="ai-toolbar-checkbox-label">
              <input
                type="checkbox"
                checked={showAiExcludedInTree}
                onChange={(e) => setShowAiExcludedInTree(e.target.checked)}
              />
              <span>{t('aiFilter.panel.showExcludedInTree')}</span>
            </label>
          </div>

          {activeAiSession?.isWorkspaceDrifted && (
            <div className="ai-toolbar-drift" role="status">
              <span className="ai-toolbar-drift-left">
                <IconAlertTriangle size={14} />
                {t('aiFilter.panel.driftBanner', {
                  added: activeAiSession.driftSummary?.addedFiles ?? 0,
                  deleted: activeAiSession.driftSummary?.deletedFiles ?? 0,
                })}
              </span>
              <button
                type="button"
                className="ai-toolbar-link-btn"
                onClick={() => onOpenStudio('configure')}
              >
                <IconRefresh size={12} />
                {t('aiFilter.panel.rerun')}
              </button>
            </div>
          )}

          <div className="ai-toolbar-footer">
            <div className="ai-toolbar-quick-links">
              <button
                type="button"
                className={`ai-toolbar-link-btn ${unresolvedReview > 0 ? 'is-review' : ''}`}
                onClick={() => onOpenStudio('review')}
              >
                {t('aiFilter.tabs.review')}
                {unresolvedReview > 0 ? ` (${unresolvedReview})` : ''}
              </button>
              <button
                type="button"
                className={`ai-toolbar-link-btn ${pendingFixes > 0 ? 'is-fixes' : ''}`}
                disabled={isRestoredFromProfile}
                onClick={() => onOpenStudio('discrepancies')}
              >
                {t('aiFilter.tabs.discrepancies')}
                {pendingFixes > 0 ? ` (${pendingFixes})` : ''}
              </button>
            </div>

            <button
              type="button"
              className="ai-toolbar-link-btn"
              onClick={clearActiveAiFilter}
            >
              <IconTrash size={12} />
              {t('aiFilter.panel.clear')}
            </button>
          </div>
        </>
      ) : (
        <div className="ai-toolbar-session-line">
          <span>{t('aiFilter.card.emptyDesc')}</span>
        </div>
      )}
    </div>
  );
}
