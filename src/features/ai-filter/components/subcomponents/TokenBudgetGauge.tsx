import { useTranslation } from 'react-i18next';
import { IconCalculator, IconCode, IconCpu, IconLoader2 } from '@tabler/icons-react';
import { formatCompactTokens } from '../../utils/ai-ui-format.utils';
import './TokenBudgetGauge.css';

export interface TokenBudgetGaugeProps {
  treeTokens: number;
  systemTokens: number;
  schemaTokens: number;
  briefTokens: number;
  exactTotalTokens: number | null;
  softTpmLimit: number;
  contextWindow: number;
  isCountingExact: boolean;
  isBuildingPreview?: boolean;
  canCountExact: boolean;
  canPreviewPayload: boolean;
  onPreviewPayload: () => void;
  onCountExact: () => void;
}

export function TokenBudgetGauge({
  treeTokens,
  systemTokens,
  schemaTokens,
  briefTokens,
  exactTotalTokens,
  softTpmLimit,
  contextWindow,
  isCountingExact,
  isBuildingPreview = false,
  canCountExact,
  canPreviewPayload,
  onPreviewPayload,
  onCountExact,
}: TokenBudgetGaugeProps) {
  const { t } = useTranslation();

  const estimatedTotal = treeTokens + systemTokens + schemaTokens + briefTokens;
  const displayTokens = exactTotalTokens ?? estimatedTotal;
  const isExact = exactTotalTokens !== null;

  const safeTpm = Math.max(1, softTpmLimit);
  const ratio = displayTokens / safeTpm;
  const widthPct = Math.min(100, Math.max(2, Math.round(ratio * 100)));

  const isContextOverflow = displayTokens + 4_096 > contextWindow;
  const severity =
    isContextOverflow || ratio > 0.9
      ? 'is-danger'
      : ratio > 0.72
        ? 'is-warn'
        : '';

  return (
    <div className={`ai-budget-card ${severity}`}>
      <div className="ai-budget-top">
        <span className="ai-budget-title" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <IconCalculator size={16} color="var(--ai-primary)" />
          {t('aiFilter.configure.budgetTitle')}
        </span>
        <span className="ai-budget-total">
          <span>
            {!isExact && '~'}
            {formatCompactTokens(displayTokens)}
          </span>
          <span
            className={`ai-budget-precision-pill ${isExact ? 'is-exact' : ''}`}
          >
            {isExact
              ? t('aiFilter.configure.budgetExact')
              : t('aiFilter.configure.budgetEstimated')}
          </span>
        </span>
      </div>

      <div
        className="ai-budget-track"
        role="progressbar"
        aria-valuenow={displayTokens}
        aria-valuemin={0}
        aria-valuemax={safeTpm}
        aria-label={t('aiFilter.configure.budgetTitle')}
      >
        <div className="ai-budget-fill" style={{ width: `${widthPct}%` }} />
      </div>

      <div className="ai-budget-meta">
        <span>
          {t('aiFilter.configure.budgetVsLimits', {
            tpm: formatCompactTokens(softTpmLimit),
            ctx: formatCompactTokens(contextWindow),
          })}
        </span>
        <span>
          {t('aiFilter.configure.budgetBreakdown', {
            tree: formatCompactTokens(treeTokens),
            sys: formatCompactTokens(systemTokens),
            schema: formatCompactTokens(schemaTokens),
            brief: formatCompactTokens(briefTokens),
          })}
        </span>
      </div>

      <div className="ai-budget-actions">
        <button
          type="button"
          className="ai-budget-action-btn"
          onClick={onPreviewPayload}
          disabled={!canPreviewPayload || isBuildingPreview}
        >
          {isBuildingPreview ? (
            <IconLoader2 size={15} className="spin" />
          ) : (
            <IconCode size={15} />
          )}
          {t('aiFilter.configure.previewPayload')}
        </button>

        <button
          type="button"
          className="ai-budget-action-btn"
          onClick={onCountExact}
          disabled={!canCountExact || isCountingExact}
        >
          {isCountingExact ? (
            <IconLoader2 size={14} className="spin" />
          ) : (
            <IconCpu size={14} />
          )}
          {t('aiFilter.configure.countExact')}
        </button>
      </div>

      <span className="ai-budget-zero-note">
        {t('aiFilter.configure.zeroQuotaNote')}
      </span>
    </div>
  );
}