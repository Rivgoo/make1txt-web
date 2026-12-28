import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconSparkles } from '@tabler/icons-react';
import { useFileStore } from '@/store/useFileStore';
import { useToast } from '@/shared/context/useToast';
import { formatCompactTokens } from '../utils/ai-ui-format.utils';
import {
  AiFilterStudioModal,
  type AiStudioTabId,
} from './AiFilterStudioModal';
import './AiFilterControlCard.css';

export function AiFilterControlCard() {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [isStudioOpen, setIsStudioOpen] = useState(false);
  const [initialTab, setInitialTab] = useState<AiStudioTabId | undefined>(
    undefined,
  );

  const {
    nodes,
    isAiFilterActive,
    activeAiSession,
    aiCompiledRuleSet,
    setAiFilterActive,
    getStats,
  } = useFileStore();

  const stats = getStats();
  const hasRules = aiCompiledRuleSet !== null;
  const isRestored = hasRules && activeAiSession === null;
  const totalAiSaved = stats.aiExcludedSavedTokens + stats.aiDemotedSavedTokens;
  const pendingFixes =
    activeAiSession?.groundingReport.summary.pendingUserActionCount ?? 0;
  const unresolvedReview = stats.aiUnresolvedReviewFiles;

  const openStudio = (tab?: AiStudioTabId) => {
    setInitialTab(tab);
    setIsStudioOpen(true);
  };

  const handleToggleActive = () => {
    const { autoEnabledTree } = setAiFilterActive(!isAiFilterActive);
    if (autoEnabledTree) {
      showToast('info', t('common.info'), t('structureOnly.autoEnabledTree'));
    }
  };

  return (
    <>
      <div
        className={`ai-control-card ${isAiFilterActive ? 'is-active' : ''}`}
        data-testid="ai-control-card"
      >
        <div className="ai-control-card-top">
          <span className="ai-control-card-title">
            <IconSparkles
              size={15}
              color={isAiFilterActive ? 'var(--ai-primary)' : 'var(--text-secondary)'}
            />
            {t('aiFilter.card.emptyTitle')}
          </span>

          {hasRules && (
            <button
              type="button"
              className={`ai-control-switch ${isAiFilterActive ? 'is-on' : ''}`}
              onClick={handleToggleActive}
              aria-pressed={isAiFilterActive}
            >
              {isAiFilterActive
                ? t('aiFilter.card.activeStatus')
                : t('aiFilter.card.inactiveStatus')}
            </button>
          )}
        </div>

        {!hasRules ? (
          <>
            <p className="ai-control-card-desc">
              {t('aiFilter.card.emptyDesc')}
            </p>
            <button
              type="button"
              className="ai-control-cta"
              disabled={nodes.length === 0}
              onClick={() => openStudio('configure')}
            >
              <IconSparkles size={15} />
              {t('aiFilter.card.ctaStart')}
            </button>
          </>
        ) : (
          <>
            <div className="ai-control-card-status-row">
              {totalAiSaved > 0 && (
                <span className="ai-control-pill is-saved">
                  {t('aiFilter.card.savedTokens', {
                    tokens: formatCompactTokens(totalAiSaved),
                  })}
                </span>
              )}
              {unresolvedReview > 0 && (
                <button
                  type="button"
                  className="ai-control-pill is-review"
                  onClick={() => openStudio('review')}
                >
                  {t('aiFilter.card.reviewBadge', { count: unresolvedReview })}
                </button>
              )}
              {pendingFixes > 0 && (
                <button
                  type="button"
                  className="ai-control-pill is-fixes"
                  onClick={() => openStudio('discrepancies')}
                >
                  {t('aiFilter.card.fixesBadge', { count: pendingFixes })}
                </button>
              )}
              {isRestored && (
                <span className="ai-control-pill">
                  {t('aiFilter.card.restoredProfile')}
                </span>
              )}
            </div>

            <button
              type="button"
              className="ai-control-cta is-secondary"
              onClick={() => openStudio(undefined)}
            >
              <IconSparkles size={14} />
              {t('aiFilter.openStudio')}
            </button>
          </>
        )}
      </div>

      <AiFilterStudioModal
        isOpen={isStudioOpen}
        initialTab={initialTab}
        onClose={() => setIsStudioOpen(false)}
      />
    </>
  );
}
