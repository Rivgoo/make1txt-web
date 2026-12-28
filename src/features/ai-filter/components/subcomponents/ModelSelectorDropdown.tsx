import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconChevronDown, IconCpu, IconLoader2, IconRefresh } from '@tabler/icons-react';
import type {
  FreeTierEligibility,
  GeminiModelInfo,
} from '@/core/ai/domain/models/gemini.types';
import { isModelFreeTierVisible } from '@/core/ai/domain/gemini/GeminiModelClassifier';
import { formatCompactTokens } from '../../utils/ai-ui-format.utils';
import './ModelSelectorDropdown.css';

export interface ModelSelectorDropdownProps {
  models: readonly GeminiModelInfo[];
  selectedModelId: string | null;
  showPaidModels: boolean;
  isLoading: boolean;
  disabled?: boolean;
  onSelectModel: (modelId: string) => void;
  onToggleShowPaid: (show: boolean) => void;
  onRefresh: () => void;
}

function getBadgeMeta(
  eligibility: FreeTierEligibility,
  t: (key: string) => string,
): { label: string; className: string } {
  switch (eligibility) {
    case 'verified_free':
      return {
        label: t('aiFilter.configure.freeBadge'),
        className: 'ai-model-tier-badge--free',
      };
    case 'likely_free':
      return {
        label: t('aiFilter.configure.likelyFreeBadge'),
        className: 'ai-model-tier-badge--likely',
      };
    case 'legacy_restricted':
      return {
        label: t('aiFilter.configure.legacyBadge'),
        className: 'ai-model-tier-badge--legacy',
      };
    case 'paid_only_observed':
      return {
        label: t('aiFilter.configure.observedPaidBadge'),
        className: 'ai-model-tier-badge--paid',
      };
    case 'paid_only_known':
      return {
        label: t('aiFilter.configure.paidBadge'),
        className: 'ai-model-tier-badge--paid',
      };
  }
}

export function ModelSelectorDropdown({
  models,
  selectedModelId,
  showPaidModels,
  isLoading,
  disabled = false,
  onSelectModel,
  onToggleShowPaid,
  onRefresh,
}: ModelSelectorDropdownProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const anchorRef = useRef<HTMLDivElement>(null);

  const visibleModels = useMemo(() => {
    if (showPaidModels) return models;
    return models.filter(
      (m) => isModelFreeTierVisible(m) || m.id === selectedModelId,
    );
  }, [models, showPaidModels, selectedModelId]);

  const selectedModel = useMemo(
    () => models.find((m) => m.id === selectedModelId) ?? null,
    [models, selectedModelId],
  );

  useEffect(() => {
    if (!isOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isOpen]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setIsOpen(true);
        const selIdx = visibleModels.findIndex((m) => m.id === selectedModelId);
        setHighlightedIdx(selIdx >= 0 ? selIdx : 0);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIdx((prev) =>
        visibleModels.length === 0 ? 0 : (prev + 1) % visibleModels.length,
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIdx((prev) =>
        visibleModels.length === 0
          ? 0
          : (prev - 1 + visibleModels.length) % visibleModels.length,
      );
    } else if (e.key === 'Enter' && visibleModels[highlightedIdx]) {
      e.preventDefault();
      onSelectModel(visibleModels[highlightedIdx].id);
      setIsOpen(false);
    }
  };

  const selectedBadge = selectedModel
    ? getBadgeMeta(selectedModel.eligibility, t)
    : null;

  return (
    <div className="ai-model-selector">
      <div className="ai-model-header">
        <span className="ai-model-label" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <IconCpu size={15} color="var(--ai-primary)" />
          {t('aiFilter.configure.modelLabel')}
        </span>
        <button
          type="button"
          className="ai-model-refresh-btn"
          onClick={onRefresh}
          disabled={disabled || isLoading}
        >
          {isLoading ? (
            <IconLoader2 size={13} className="spin" />
          ) : (
            <IconRefresh size={13} />
          )}
          {t('aiFilter.configure.refreshModels')}
        </button>
      </div>

      <div className="ai-model-dropdown-anchor" ref={anchorRef}>
        <button
          type="button"
          className={`ai-model-trigger ${isOpen ? 'is-open' : ''}`}
          disabled={disabled || (visibleModels.length === 0 && !isLoading)}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-label={t('aiFilter.configure.modelLabel')}
          onClick={() => setIsOpen((v) => !v)}
          onKeyDown={handleKeyDown}
        >
          <span className="ai-model-trigger-main">
            <IconCpu size={15} color="var(--ai-primary)" style={{ flexShrink: 0 }} />
            {selectedModel ? (
              <>
                <span className="ai-model-trigger-name">{selectedModel.id}</span>
                {selectedBadge && (
                  <span className={`ai-model-tier-badge ${selectedBadge.className}`}>
                    {selectedBadge.label}
                  </span>
                )}
              </>
            ) : (
              <span className="ai-model-trigger-placeholder">
                {t('aiFilter.configure.noModelsPlaceholder')}
              </span>
            )}
          </span>
          <IconChevronDown size={15} color="var(--text-muted)" />
        </button>

        {isOpen && visibleModels.length > 0 && (
          <div className="ai-model-menu" role="listbox" aria-label={t('aiFilter.configure.modelLabel')}>
            {visibleModels.map((model, idx) => {
              const badge = getBadgeMeta(model.eligibility, t);
              const isSelected = model.id === selectedModelId;
              return (
                <button
                  key={model.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`ai-model-option ${isSelected ? 'is-selected' : ''} ${idx === highlightedIdx ? 'is-highlighted' : ''}`}
                  onMouseEnter={() => setHighlightedIdx(idx)}
                  onClick={() => {
                    onSelectModel(model.id);
                    setIsOpen(false);
                  }}
                >
                  <div className="ai-model-option-top">
                    <span className="ai-model-option-id">{model.id}</span>
                    <span className={`ai-model-tier-badge ${badge.className}`}>
                      {badge.label}
                    </span>
                  </div>
                  <div className="ai-model-option-meta">
                    <span>ctx {formatCompactTokens(model.inputTokenLimit)}</span>
                    <span>·</span>
                    <span>
                      ~{model.defaultSoftLimits.rpm} RPM /{' '}
                      {formatCompactTokens(model.defaultSoftLimits.tpm)} TPM /{' '}
                      {model.defaultSoftLimits.rpd} RPD
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <label className="ai-model-show-paid">
        <input
          type="checkbox"
          checked={showPaidModels}
          onChange={(e) => onToggleShowPaid(e.target.checked)}
        />
        <span>{t('aiFilter.configure.showPaidModels')}</span>
      </label>
    </div>
  );
}