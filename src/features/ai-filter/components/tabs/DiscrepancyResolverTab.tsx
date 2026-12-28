import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconArrowRight,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconChecks,
  IconFolderSearch,
  IconX,
} from '@tabler/icons-react';
import { Button } from '@/shared/ui/Button/Button';
import { useFileStore } from '@/store/useFileStore';
import { buildWorkspacePathIndex } from '@/core/ai/domain/grounding/WorkspacePathIndex';
import type { GroundedRuleItem } from '@/core/ai/domain/models/grounding.types';
import { computePathSegmentDiff } from '../../utils/ai-ui-format.utils';
import { WorkspacePathPicker } from '../subcomponents/WorkspacePathPicker';
import './DiscrepancyResolverTab.css';

export interface DiscrepancyResolverTabProps {
  onNestedOverlayChange?: (open: boolean) => void;
  onGoToReview?: () => void;
  onApplyAndProceed?: () => void;
}

export function DiscrepancyResolverTab({
  onNestedOverlayChange,
  onGoToReview,
  onApplyAndProceed,
}: DiscrepancyResolverTabProps) {
  const { t } = useTranslation();
  const {
    nodes,
    rootHandle,
    syncProjectName,
    sourceMode,
    activeAiSession,
    acceptDiscrepancySuggestion,
    acceptAllHighConfidenceDiscrepancies,
    remapDiscrepancyManualPaths,
    dismissDiscrepancy,
    revertDiscrepancyResolution,
  } = useFileStore();

  const [selectedByItem, setSelectedByItem] = useState<Record<string, string[]>>(
    {},
  );
  const [showResolved, setShowResolved] = useState(false);
  const [pickerTarget, setPickerTarget] = useState<GroundedRuleItem | null>(
    null,
  );

  useEffect(() => {
    onNestedOverlayChange?.(pickerTarget !== null);
  }, [pickerTarget, onNestedOverlayChange]);

  const rootName =
    rootHandle?.name ||
    syncProjectName ||
    nodes.find((n) => n.depth === 0)?.name ||
    'project';

  const workspaceIndex = useMemo(
    () =>
      buildWorkspacePathIndex({
        nodes,
        rootName,
        sourceMode,
      }),
    [nodes, rootName, sourceMode],
  );

  if (!activeAiSession) {
    return (
      <div className="ai-disc-empty">
        <IconCheck size={36} color="var(--success)" stroke={1.5} />
        <h4>{t('aiFilter.discrepancies.emptyTitle')}</h4>
        <p>{t('aiFilter.discrepancies.restoredEmptyDesc')}</p>
      </div>
    );
  }

  const { groundingReport } = activeAiSession;
  const { summary } = groundingReport;

  const pendingItems = groundingReport.items.filter(
    (item) => item.userResolution === 'pending',
  );
  const resolvedItems = groundingReport.items.filter(
    (item) => item.userResolution !== 'pending',
  );
  const pendingHighConfidenceCount = pendingItems.filter(
    (item) => item.status === 'high_confidence_fix',
  ).length;

  const getChosenForItem = (item: GroundedRuleItem): string[] => {
    const existing = selectedByItem[item.id];
    if (existing !== undefined) return existing;
    if (item.status === 'fuzzy_suggestion' && item.candidates.length > 0) {
      return [item.candidates[0].nodeRelativePath];
    }
    return [];
  };

  const toggleAmbiguousPath = (itemId: string, nodePath: string) => {
    setSelectedByItem((prev) => {
      const curr = prev[itemId] ?? [];
      const next = curr.includes(nodePath)
        ? curr.filter((p) => p !== nodePath)
        : [...curr, nodePath];
      return { ...prev, [itemId]: next };
    });
  };

  const selectFuzzyCandidate = (itemId: string, nodePath: string) => {
    setSelectedByItem((prev) => ({ ...prev, [itemId]: [nodePath] }));
  };

  return (
    <div className="ai-disc-root">
      <div className="ai-disc-summary-bar">
        <span className="ai-disc-summary-text">
          {t('aiFilter.discrepancies.auditSummary', {
            exact: summary.exactCount,
            normalized: summary.normalizedCount,
            ignored: summary.alreadyIgnoredCount,
            pending: summary.pendingUserActionCount,
          })}
        </span>

        {pendingHighConfidenceCount > 0 && (
          <button
            type="button"
            className="ai-disc-batch-btn"
            onClick={() => acceptAllHighConfidenceDiscrepancies()}
          >
            <IconChecks size={15} />
            {t('aiFilter.actions.approveAllHigh', {
              count: pendingHighConfidenceCount,
            })}
          </button>
        )}
      </div>

      <div className="ai-disc-scroll">
        {pendingItems.length === 0 ? (
          <div className="ai-disc-empty">
            <IconCheck size={36} color="var(--success)" stroke={1.5} />
            <h4>{t('aiFilter.discrepancies.emptyTitle')}</h4>
            <p>{t('aiFilter.discrepancies.emptyDesc')}</p>
            <div style={{ display: 'flex', gap: '10px', marginTop: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
              {onGoToReview && (
                <Button variant="secondary" onClick={onGoToReview}>
                  {t('aiFilter.actions.goToReview')}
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
          </div>
        ) : (
          pendingItems.map((item) => {
            const topCand = item.candidates[0];
            const chosen = getChosenForItem(item);
            const bucketLabel =
              item.bucket === 'primary'
                ? t('aiFilter.discrepancies.bucketPrimary')
                : item.bucket === 'exception'
                  ? t('aiFilter.discrepancies.bucketException')
                  : t('aiFilter.discrepancies.bucketReview');

            const cardClass =
              item.status === 'high_confidence_fix'
                ? 'ai-disc-card--high'
                : item.status === 'unresolved_ghost'
                  ? 'ai-disc-card--ghost'
                  : 'ai-disc-card--fuzzy';

            return (
              <div key={item.id} className={`ai-disc-card ${cardClass}`}>
                <div className="ai-disc-card-top">
                  {item.status === 'high_confidence_fix' && topCand && (
                    <span className="ai-disc-badge ai-disc-badge--high">
                      {t('aiFilter.discrepancies.statusHighFix', {
                        percent: Math.round(topCand.confidence * 100),
                      })}
                    </span>
                  )}
                  {item.status === 'ambiguous' && (
                    <span className="ai-disc-badge ai-disc-badge--warn">
                      {t('aiFilter.discrepancies.statusAmbiguous', {
                        count: item.candidates.length,
                      })}
                    </span>
                  )}
                  {item.status === 'fuzzy_suggestion' && (
                    <span className="ai-disc-badge ai-disc-badge--warn">
                      {t('aiFilter.discrepancies.statusFuzzy')}
                    </span>
                  )}
                  {item.status === 'unresolved_ghost' && (
                    <span className="ai-disc-badge ai-disc-badge--ghost">
                      {t('aiFilter.discrepancies.statusGhost')}
                    </span>
                  )}

                  <span className="ai-disc-bucket-tag">{bucketLabel}</span>
                </div>

                <div className="ai-disc-path-line">
                  <span className="ai-disc-path-label">
                    {t('aiFilter.discrepancies.aiWrote')}
                  </span>
                  <span className="ai-disc-code ai-disc-code--raw">
                    {item.rawAiPath}
                  </span>
                </div>

                {item.containsUnsupportedGlob && (
                  <div className="ai-disc-glob-warn">
                    <IconAlertTriangle size={14} style={{ flexShrink: 0 }} />
                    <span>{t('aiFilter.discrepancies.globWarning')}</span>
                  </div>
                )}

                {/* High-Confidence Fix: Visual React-safe segment diff */}
                {item.status === 'high_confidence_fix' && topCand && (
                  <div className="ai-disc-path-line">
                    <span className="ai-disc-path-label">
                      {t('aiFilter.discrepancies.suggested')}
                    </span>
                    <span className="ai-disc-code">
                      {computePathSegmentDiff(
                        item.rawAiPath,
                        topCand.canonicalPath,
                      ).map((part, idx) => (
                        <span key={`${part.segment}-${idx}`}>
                          {idx > 0 ? '/' : ''}
                          <span
                            className={
                              part.changed ? 'ai-disc-seg-changed' : ''
                            }
                          >
                            {part.segment}
                          </span>
                        </span>
                      ))}
                      {topCand.isDirectory
                        ? ` (${topCand.descendantFileCount}f)`
                        : ''}
                    </span>
                  </div>
                )}

                {/* Ambiguous Collision: 1-to-Many Checkboxes */}
                {item.status === 'ambiguous' && (
                  <>
                    <span
                      style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}
                    >
                      {t('aiFilter.discrepancies.selectTargets')}
                    </span>
                    <div className="ai-disc-candidates">
                      {item.candidates.map((cand) => {
                        const checked = chosen.includes(cand.nodeRelativePath);
                        return (
                          <label
                            key={cand.nodeRelativePath}
                            className="ai-disc-cand-row"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleAmbiguousPath(
                                  item.id,
                                  cand.nodeRelativePath,
                                )
                              }
                            />
                            <span className="ai-disc-cand-path">
                              {cand.canonicalPath}
                              {cand.isDirectory ? '/' : ''}
                            </span>
                            <span className="ai-disc-cand-meta">
                              {cand.isDirectory
                                ? `${cand.descendantFileCount}f`
                                : 'file'}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </>
                )}

                {/* Fuzzy Suggestion: Ranked Radio Candidates */}
                {item.status === 'fuzzy_suggestion' && (
                  <div className="ai-disc-candidates" role="radiogroup">
                    {item.candidates.map((cand) => {
                      const isPicked = chosen[0] === cand.nodeRelativePath;
                      return (
                        <label
                          key={cand.nodeRelativePath}
                          className="ai-disc-cand-row"
                        >
                          <input
                            type="radio"
                            name={`fuzzy-${item.id}`}
                            checked={isPicked}
                            onChange={() =>
                              selectFuzzyCandidate(
                                item.id,
                                cand.nodeRelativePath,
                              )
                            }
                          />
                          <span className="ai-disc-cand-path">
                            {cand.canonicalPath}
                            {cand.isDirectory ? '/' : ''}
                          </span>
                          <span className="ai-disc-cand-meta">
                            {Math.round(cand.confidence * 100)}% ·{' '}
                            {cand.matchReason}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {/* Unresolved Ghost */}
                {item.status === 'unresolved_ghost' && (
                  <span
                    style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}
                  >
                    {t('aiFilter.discrepancies.ghostExplain')}
                  </span>
                )}

                {/* Action Row */}
                <div className="ai-disc-actions">
                  {item.status === 'high_confidence_fix' && topCand && (
                    <button
                      type="button"
                      className="ai-disc-btn ai-disc-btn--primary"
                      onClick={() =>
                        acceptDiscrepancySuggestion(item.id, [
                          topCand.nodeRelativePath,
                        ])
                      }
                    >
                      <IconCheck size={14} />
                      {t('aiFilter.actions.approveFix')}
                    </button>
                  )}

                  {item.status === 'ambiguous' && (
                    <>
                      <button
                        type="button"
                        className="ai-disc-btn ai-disc-btn--primary"
                        disabled={chosen.length === 0}
                        onClick={() =>
                          acceptDiscrepancySuggestion(item.id, chosen)
                        }
                      >
                        <IconCheck size={14} />
                        {t('aiFilter.actions.applySelected', {
                          count: chosen.length,
                        })}
                      </button>
                      <button
                        type="button"
                        className="ai-disc-btn"
                        onClick={() =>
                          acceptDiscrepancySuggestion(
                            item.id,
                            item.candidates.map((c) => c.nodeRelativePath),
                          )
                        }
                      >
                        {t('aiFilter.actions.applyAll', {
                          count: item.candidates.length,
                        })}
                      </button>
                    </>
                  )}

                  {item.status === 'fuzzy_suggestion' && (
                    <button
                      type="button"
                      className="ai-disc-btn ai-disc-btn--primary"
                      disabled={chosen.length === 0}
                      onClick={() =>
                        acceptDiscrepancySuggestion(item.id, chosen)
                      }
                    >
                      <IconCheck size={14} />
                      {t('aiFilter.actions.approveFix')}
                    </button>
                  )}

                  <button
                    type="button"
                    className={`ai-disc-btn ${item.status === 'unresolved_ghost' ? 'ai-disc-btn--primary' : ''}`}
                    onClick={() => setPickerTarget(item)}
                  >
                    <IconFolderSearch size={14} />
                    {item.status === 'unresolved_ghost'
                      ? t('aiFilter.actions.locateManual')
                      : t('aiFilter.actions.pickOther')}
                  </button>

                  <button
                    type="button"
                    className="ai-disc-btn"
                    onClick={() => dismissDiscrepancy(item.id)}
                  >
                    <IconX size={14} />
                    {t('aiFilter.actions.dismiss')}
                  </button>
                </div>
              </div>
            );
          })
        )}

        {/* Collapsible Resolved & Auto-Grounded Section with Revert */}
        {resolvedItems.length > 0 && (
          <div>
            <button
              type="button"
              className="ai-disc-resolved-toggle"
              onClick={() => setShowResolved((v) => !v)}
            >
              {showResolved ? (
                <IconChevronDown size={15} />
              ) : (
                <IconChevronRight size={15} />
              )}
              <span>
                {t('aiFilter.discrepancies.resolvedSectionTitle', {
                  count: resolvedItems.length,
                })}
              </span>
            </button>

            {showResolved && (
              <div
                className="ai-disc-resolved-list"
                style={{ marginTop: '6px' }}
              >
                {resolvedItems.map((item) => (
                  <div key={item.id} className="ai-disc-resolved-row">
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '2px',
                        minWidth: 0,
                      }}
                    >
                      <span className="ai-disc-code">
                        {item.rawAiPath}
                        {item.resolvedPaths.length > 0 &&
                          item.resolvedPaths[0] !== item.rawAiPath && (
                            <> → {item.resolvedPaths.join(', ')}</>
                          )}
                      </span>
                      <span
                        style={{
                          fontSize: '0.68rem',
                          color: 'var(--text-muted)',
                        }}
                      >
                        {item.status} · {item.userResolution}
                        {item.ignoredDiagnostic
                          ? ` (${item.ignoredDiagnostic})`
                          : ''}
                      </span>
                    </div>

                    {item.userResolution !== 'auto_accepted' && (
                      <button
                        type="button"
                        className="ai-disc-btn"
                        onClick={() => revertDiscrepancyResolution(item.id)}
                      >
                        <IconArrowBackUp size={13} />
                        {t('aiFilter.actions.revert')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {pickerTarget && (
        <WorkspacePathPicker
          key={pickerTarget.id}
          isOpen
          index={workspaceIndex}
          initialQuery={pickerTarget.normalizedPath.split('/').pop() ?? ''}
          multiSelect
          title={`${t('aiFilter.discrepancies.pickerTitle')}: ${pickerTarget.rawAiPath}`}
          onConfirm={(selectedPaths) => {
            remapDiscrepancyManualPaths(pickerTarget.id, selectedPaths);
            setPickerTarget(null);
          }}
          onCancel={() => setPickerTarget(null)}
        />
      )}
    </div>
  );
}