import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconArrowRight,
  IconCheck,
  IconChecklist,
  IconCrosshair,
  IconSearch,
  IconSparkles,
} from '@tabler/icons-react';
import { Button } from '@/shared/ui/Button/Button';
import { VirtualList } from '@/shared/ui/VirtualList/VirtualList';
import { useFileStore } from '@/store/useFileStore';
import type {
  AiReviewLeaning,
  AiVerdictTier,
} from '@/core/ai/domain/models/curation.types';
import { resolveEffectiveAiVerdict } from '@/core/ai/domain/algebra/AiOverrideAlgebra';
import { estimateTokenCount } from '@/core/utils/stats.utils';
import {
  formatCompactTokens,
  formatDisplayRelativePath,
} from '../../utils/ai-ui-format.utils';
import './AiReviewStudioTab.css';

export interface AiReviewStudioTabProps {
  onLocateNodeInTree?: (relativePath: string) => void;
  onGoToDiscrepancies?: () => void;
  onApplyAndProceed?: () => void;
}

type ReviewSubTab = 'review' | 'excluded' | 'kept' | 'overrides';

interface ReviewRuleViewItem {
  path: string;
  displayPath: string;
  baseVerdict: AiVerdictTier;
  effectiveVerdict: AiVerdictTier;
  isUserOverridden: boolean;
  reason: string;
  leaning?: AiReviewLeaning;
  fileCount: number;
  tokens: number;
}

export function AiReviewStudioTab({
  onLocateNodeInTree,
  onGoToDiscrepancies,
  onApplyAndProceed,
}: AiReviewStudioTabProps) {
  const { t } = useTranslation();
  const {
    nodes,
    rootHandle,
    syncProjectName,
    baseMetricsMap,
    activeAiSession,
    aiCompiledRuleSet,
    aiDispositionPolicy,
    aiUserOverrides,
    setAiFilterActive,
    setNodeAiOverride,
    clearNodeAiOverride,
    clearAllAiOverrides,
    bulkResolveAiReviewTier,
    getStats,
  } = useFileStore();

  const [subTab, setSubTab] = useState<ReviewSubTab>('review');
  const [searchQuery, setSearchQuery] = useState('');
  const [extremeAcknowledged, setExtremeAcknowledged] = useState(false);

  const rootName =
    rootHandle?.name ||
    syncProjectName ||
    nodes.find((n) => n.depth === 0)?.name ||
    null;

  // Compute O(N) fileCount & token weights per path (for sorting high-impact folders first)
  const pathWeightMap = useMemo(() => {
    const map = new Map<string, { files: number; tokens: number }>();
    const addWeight = (key: string, tok: number) => {
      const prev = map.get(key);
      if (prev) {
        prev.files += 1;
        prev.tokens += tok;
      } else {
        map.set(key, { files: 1, tokens: tok });
      }
    };

    for (const n of nodes) {
      if (n.isDirectory || n.isIgnored) continue;
      const baseEntry = baseMetricsMap[n.id];
      const tok =
        baseEntry?.exactTokens !== null && baseEntry?.exactTokens !== undefined
          ? baseEntry.exactTokens
          : estimateTokenCount(baseEntry?.bytes ?? n.sizeBytes);

      addWeight(n.relativePath, tok);
      const parts = n.relativePath.split('/');
      parts.pop();
      while (parts.length > 0) {
        addWeight(parts.join('/'), tok);
        parts.pop();
      }
    }
    return map;
  }, [nodes, baseMetricsMap]);

  const categorizedItems = useMemo(() => {
    const review: ReviewRuleViewItem[] = [];
    const excluded: ReviewRuleViewItem[] = [];
    const kept: ReviewRuleViewItem[] = [];
    const overrides: ReviewRuleViewItem[] = [];

    if (!aiCompiledRuleSet) {
      return { review, excluded, kept, overrides };
    }

    const allRulePaths = new Set<string>([
      ...Object.keys(aiCompiledRuleSet.ruleMap),
      ...Object.keys(aiUserOverrides),
    ]);

    for (const path of allRulePaths) {
      const baseVerdict =
        aiCompiledRuleSet.ruleMap[path] ?? aiCompiledRuleSet.defaultVerdict;
      const effectiveVerdict = resolveEffectiveAiVerdict(
        path,
        aiUserOverrides,
        aiCompiledRuleSet,
      );
      const isUserOverridden = aiUserOverrides[path] !== undefined;
      const meta = aiCompiledRuleSet.ruleMetadataMap[path];
      const weight = pathWeightMap.get(path) ?? { files: 0, tokens: 0 };

      const item: ReviewRuleViewItem = {
        path,
        displayPath: formatDisplayRelativePath(path, rootName),
        baseVerdict,
        effectiveVerdict,
        isUserOverridden,
        reason: meta?.reason ?? '',
        leaning: meta?.leaning,
        fileCount: weight.files,
        tokens: weight.tokens,
      };

      if (isUserOverridden) {
        overrides.push(item);
      }

      if (baseVerdict === 'review') {
        review.push(item);
      } else if (effectiveVerdict === 'exclude') {
        excluded.push(item);
      } else if (effectiveVerdict === 'keep') {
        kept.push(item);
      }
    }

    const sortByTokensDesc = (a: ReviewRuleViewItem, b: ReviewRuleViewItem) =>
      b.tokens - a.tokens || a.displayPath.localeCompare(b.displayPath);

    review.sort(sortByTokensDesc);
    excluded.sort(sortByTokensDesc);
    kept.sort(sortByTokensDesc);
    overrides.sort(sortByTokensDesc);

    return { review, excluded, kept, overrides };
  }, [aiCompiledRuleSet, aiUserOverrides, pathWeightMap, rootName]);

  const activeList = useMemo(() => {
    const source =
      subTab === 'review'
        ? categorizedItems.review
        : subTab === 'excluded'
          ? categorizedItems.excluded
          : subTab === 'kept'
            ? categorizedItems.kept
            : categorizedItems.overrides;

    const q = searchQuery.trim().toLowerCase();
    if (!q) return source;
    return source.filter(
      (item) =>
        item.displayPath.toLowerCase().includes(q) ||
        item.reason.toLowerCase().includes(q),
    );
  }, [subTab, categorizedItems, searchQuery]);

  if (!aiCompiledRuleSet) {
    return (
      <div className="ai-review-empty">
        <IconChecklist size={36} color="var(--ai-primary)" stroke={1.4} />
        <h4>{t('aiFilter.review.emptyTitle')}</h4>
        <p>{t('aiFilter.review.emptyDesc')}</p>
      </div>
    );
  }

  const stats = getStats();
  const isExcludeMeta = aiDispositionPolicy.onExclude === 'demote_to_meta_only';
  const excludeBtnLabel = isExcludeMeta
    ? t('aiFilter.review.decisionExcludeMeta')
    : t('aiFilter.review.decisionExcludeHide');

  const unresolvedReviewAnchorCount = categorizedItems.review.filter(
    (r) => !r.isUserOverridden,
  ).length;

  const showExtremeWarning =
    aiCompiledRuleSet.diagnostics.extremeExclusionWarning &&
    !extremeAcknowledged;

  return (
    <div className="ai-review-root">
      <div className="ai-review-header">
        <div className="ai-review-strategy-top">
          <span className="ai-review-strategy-title">
            <IconSparkles size={15} color="var(--ai-primary)" />
            {t('aiFilter.review.strategyTitle')}
          </span>
          <div className="ai-review-polarity-pills">
            <span className="ai-review-pill ai-review-pill--indigo">
              {aiCompiledRuleSet.diagnostics.polarity}
            </span>
            <span className="ai-review-pill">
              {aiCompiledRuleSet.defaultVerdict === 'keep'
                ? t('aiFilter.review.defaultBgKeep')
                : t('aiFilter.review.defaultBgExclude')}
            </span>
          </div>
        </div>

        {activeAiSession?.structuredResponse.strategy_summary ? (
          <p className="ai-review-strategy-text">
            {activeAiSession.structuredResponse.strategy_summary}
          </p>
        ) : (
          <div className="ai-review-banner ai-review-banner--info">
            <span>{t('aiFilter.review.restoredBanner')}</span>
          </div>
        )}

        {showExtremeWarning && (
          <div className="ai-review-banner ai-review-banner--extreme" role="alert">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <IconAlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span>
                <strong>{t('aiFilter.review.extremeWarningTitle')}:</strong>{' '}
                {t('aiFilter.review.extremeWarningDesc')}
              </span>
            </div>
            <div style={{ display: 'flex', gap: '6px' }}>
              <Button
                variant="secondary"
                onClick={() => setExtremeAcknowledged(true)}
                style={{ padding: '4px 9px', fontSize: '0.74rem' }}
              >
                {t('aiFilter.review.confirmKeepActive')}
              </Button>
              <Button
                variant="danger"
                onClick={() => setAiFilterActive(false)}
                style={{ padding: '4px 9px', fontSize: '0.74rem' }}
              >
                {t('aiFilter.review.turnOffFilter')}
              </Button>
            </div>
          </div>
        )}
      </div>

      <div className="ai-review-controls">
        <div className="ai-review-subtabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'review'}
            className={`ai-review-subtab ${subTab === 'review' ? 'is-active' : ''}`}
            onClick={() => setSubTab('review')}
          >
            {t('aiFilter.review.subtabs.review')} ({categorizedItems.review.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'excluded'}
            className={`ai-review-subtab ${subTab === 'excluded' ? 'is-active' : ''}`}
            onClick={() => setSubTab('excluded')}
          >
            {t('aiFilter.review.subtabs.excluded')} ({categorizedItems.excluded.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'kept'}
            className={`ai-review-subtab ${subTab === 'kept' ? 'is-active' : ''}`}
            onClick={() => setSubTab('kept')}
          >
            {t('aiFilter.review.subtabs.kept')} ({categorizedItems.kept.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'overrides'}
            className={`ai-review-subtab ${subTab === 'overrides' ? 'is-active' : ''}`}
            onClick={() => setSubTab('overrides')}
          >
            {t('aiFilter.review.subtabs.overrides')} ({categorizedItems.overrides.length})
          </button>
        </div>

        <div className="ai-review-search-wrap">
          <IconSearch size={14} className="ai-review-search-icon" />
          <input
            type="text"
            className="ai-review-search-input"
            placeholder={t('aiFilter.review.searchPlaceholder')}
            aria-label={t('aiFilter.review.searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
      </div>

      {subTab === 'review' && unresolvedReviewAnchorCount > 0 && (
        <div className="ai-review-bulk-bar">
          <span>{t('aiFilter.review.bulkLabel')}</span>
          <div className="ai-review-bulk-actions">
            <button
              type="button"
              className="ai-review-bulk-btn"
              onClick={() => bulkResolveAiReviewTier('keep_all')}
            >
              {t('aiFilter.actions.keepAll', { count: unresolvedReviewAnchorCount })}
            </button>
            <button
              type="button"
              className="ai-review-bulk-btn"
              onClick={() => bulkResolveAiReviewTier('follow_leaning')}
            >
              <IconSparkles size={13} color="var(--ai-primary)" />
              {t('aiFilter.actions.followLeaning')}
            </button>
            <button
              type="button"
              className="ai-review-bulk-btn"
              onClick={() => bulkResolveAiReviewTier('exclude_all')}
            >
              {t('aiFilter.actions.excludeAll', { count: unresolvedReviewAnchorCount })}
            </button>
          </div>
        </div>
      )}

      {subTab === 'overrides' && categorizedItems.overrides.length > 0 && (
        <div className="ai-review-bulk-bar">
          <span>
            {t('aiFilter.review.subtabs.overrides')} ({categorizedItems.overrides.length})
          </span>
          <button
            type="button"
            className="ai-review-bulk-btn"
            onClick={clearAllAiOverrides}
          >
            <IconArrowBackUp size={13} />
            {t('aiFilter.actions.resetAllOverrides', {
              count: categorizedItems.overrides.length,
            })}
          </button>
        </div>
      )}

      {subTab === 'kept' && aiCompiledRuleSet.defaultVerdict === 'keep' && (
        <div className="ai-review-bulk-bar">
          <span>{t('aiFilter.review.keptBackboneNote')}</span>
        </div>
      )}

      <div className="ai-review-list-wrap">
        {activeList.length === 0 ? (
          <div className="ai-review-empty">
            <p>{t('aiFilter.review.noMatchingRules')}</p>
          </div>
        ) : (
          <VirtualList
            items={activeList}
            itemHeight={112}
            renderItem={(item) => {
              const cardAccent =
                item.effectiveVerdict === 'keep'
                  ? 'ai-review-card--keep'
                  : item.effectiveVerdict === 'review'
                    ? 'ai-review-card--review'
                    : 'ai-review-card--exclude';

              return (
                <div key={item.path} className="ai-review-card-slot">
                  <div className={`ai-review-card ${cardAccent}`}>
                    <div className="ai-review-card-top">
                      <div className="ai-review-card-path-group">
                        <span className="ai-review-card-path" title={item.displayPath}>
                          {item.displayPath}
                        </span>
                      </div>
                      <span className="ai-review-card-stats">
                        {item.fileCount}f · ~{formatCompactTokens(item.tokens)}
                      </span>
                    </div>

                    <div className="ai-review-card-reason" title={item.reason}>
                      {item.leaning && (
                        <span
                          className={`ai-review-leaning-pill ${item.leaning === 'likely_keep' ? 'ai-review-leaning-pill--keep' : 'ai-review-leaning-pill--exclude'}`}
                        >
                          {item.leaning === 'likely_keep'
                            ? t('aiFilter.badges.likelyKeep')
                            : t('aiFilter.badges.likelyExclude')}
                        </span>
                      )}
                      <span>{item.reason || '—'}</span>
                    </div>

                    <div className="ai-review-card-footer">
                      <div className="ai-review-decisions">
                        <button
                          type="button"
                          className={`ai-decision-btn ${item.effectiveVerdict === 'keep' ? 'is-active-keep' : ''}`}
                          onClick={() => setNodeAiOverride(item.path, 'keep')}
                        >
                          {t('aiFilter.review.decisionKeep')}
                        </button>
                        <button
                          type="button"
                          className={`ai-decision-btn ${item.effectiveVerdict === 'review' ? 'is-active-review' : ''}`}
                          onClick={() => setNodeAiOverride(item.path, 'review')}
                        >
                          {t('aiFilter.review.decisionReview')}
                        </button>
                        <button
                          type="button"
                          className={`ai-decision-btn ${item.effectiveVerdict === 'exclude' ? 'is-active-exclude' : ''}`}
                          onClick={() => setNodeAiOverride(item.path, 'exclude')}
                        >
                          {excludeBtnLabel}
                        </button>
                        {item.isUserOverridden && (
                          <button
                            type="button"
                            className="ai-decision-btn"
                            onClick={() => clearNodeAiOverride(item.path)}
                            title={t('aiFilter.actions.resetVerdict')}
                          >
                            <IconArrowBackUp size={12} /> {t('aiFilter.review.resetOverride')}
                          </button>
                        )}
                      </div>

                      {onLocateNodeInTree && (
                        <button
                          type="button"
                          className="ai-locate-btn"
                          onClick={() => onLocateNodeInTree(item.path)}
                        >
                          <IconCrosshair size={13} />
                          {t('aiFilter.actions.locateInTree')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            }}
          />
        )}
      </div>

      <footer className="ai-review-impact-footer">
        <span>
          {t('aiFilter.review.impactBar', {
            full: stats.fullSelectedFiles,
            tokens: formatCompactTokens(stats.tokens),
            meta: stats.structureOnlyFiles,
            excl: stats.aiExcludedFiles,
            review: stats.aiUnresolvedReviewFiles,
          })}
        </span>
        <div className="ai-review-footer-actions">
          {(activeAiSession?.groundingReport.summary.pendingUserActionCount ?? 0) > 0 &&
            onGoToDiscrepancies && (
              <Button
                variant="secondary"
                onClick={onGoToDiscrepancies}
                style={{ padding: '6px 12px', fontSize: '0.78rem' }}
              >
                <IconAlertTriangle size={14} color="var(--ai-exclude)" />
                {t('aiFilter.actions.goToDiscrepancies', {
                  count: activeAiSession?.groundingReport.summary.pendingUserActionCount ?? 0,
                })}
              </Button>
            )}
          {onApplyAndProceed && (
            <button
              type="button"
              className="ai-review-apply-cta"
              onClick={onApplyAndProceed}
            >
              <IconCheck size={15} />
              <span>{t('aiFilter.actions.applyAndProceed')}</span>
              <IconArrowRight size={15} />
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}