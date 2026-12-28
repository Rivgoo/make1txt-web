import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconCheck,
  IconFileText,
  IconFolder,
  IconSearch,
  IconX,
} from '@tabler/icons-react';
import { Button } from '@/shared/ui/Button/Button';
import type { WorkspacePathIndex } from '@/core/ai/domain/grounding/WorkspacePathIndex';
import './WorkspacePathPicker.css';

export interface WorkspacePathPickerProps {
  isOpen: boolean;
  index: WorkspacePathIndex;
  initialQuery?: string;
  multiSelect?: boolean;
  title?: string;
  onConfirm: (selectedNodeRelativePaths: string[]) => void;
  onCancel: () => void;
}

export function WorkspacePathPicker({
  isOpen,
  index,
  initialQuery = '',
  multiSelect = true,
  title,
  onConfirm,
  onCancel,
}: WorkspacePathPickerProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState(initialQuery);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const hits = useMemo(
    () => index.searchWorkspacePaths(query, 30),
    [index, query],
  );

  // Capture Escape so parent Studio Modal stays open
  useEffect(() => {
    if (!isOpen) return;
    inputRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  const safeHighlightIdx =
    hits.length === 0 ? 0 : Math.min(highlightedIdx, hits.length - 1);

  const toggleSelection = (nodeRelativePath: string) => {
    if (!multiSelect) {
      setSelectedPaths([nodeRelativePath]);
      return;
    }
    setSelectedPaths((prev) =>
      prev.includes(nodeRelativePath)
        ? prev.filter((p) => p !== nodeRelativePath)
        : [...prev, nodeRelativePath],
    );
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIdx((prev) =>
        hits.length === 0 ? 0 : (prev + 1) % hits.length,
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIdx((prev) =>
        hits.length === 0 ? 0 : (prev - 1 + hits.length) % hits.length,
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedPaths.length > 0) {
        onConfirm(selectedPaths);
      } else if (hits[safeHighlightIdx]) {
        onConfirm([hits[safeHighlightIdx].nodeRelativePath]);
      }
    }
  };

  const handleConfirm = () => {
    if (selectedPaths.length > 0) {
      onConfirm(selectedPaths);
    } else if (hits[safeHighlightIdx]) {
      onConfirm([hits[safeHighlightIdx].nodeRelativePath]);
    }
  };

  return (
    <div
      className="ai-picker-overlay"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-label={title ?? t('aiFilter.discrepancies.pickerTitle')}
    >
      <div className="ai-picker-dialog" onClick={(e) => e.stopPropagation()}>
        <header className="ai-picker-header">
          <div className="ai-picker-title">
            <IconSearch size={16} color="var(--ai-primary)" />
            <span>{title ?? t('aiFilter.discrepancies.pickerTitle')}</span>
          </div>
          <button
            type="button"
            className="context-menu-close-btn"
            onClick={onCancel}
            aria-label={t('aiFilter.close')}
          >
            <IconX size={18} />
          </button>
        </header>

        <div className="ai-picker-search-bar">
          <div className="ai-picker-search-wrap">
            <IconSearch size={15} className="ai-picker-search-icon" />
            <input
              ref={inputRef}
              type="text"
              className="ai-picker-search-input"
              placeholder={t('aiFilter.discrepancies.pickerPlaceholder')}
              aria-label={t('aiFilter.discrepancies.pickerPlaceholder')}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setHighlightedIdx(0);
              }}
              onKeyDown={handleInputKeyDown}
            />
          </div>
        </div>

        <div
          className="ai-picker-list"
          role="listbox"
          aria-multiselectable={multiSelect}
        >
          {hits.length === 0 ? (
            <div className="ai-picker-empty">
              {t('aiFilter.discrepancies.pickerEmpty')}
            </div>
          ) : (
            hits.map((hit, idx) => {
              const isSelected = selectedPaths.includes(hit.nodeRelativePath);
              const isHighlighted = idx === safeHighlightIdx;

              return (
                <button
                  key={hit.nodeRelativePath}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`ai-picker-row ${hit.isDirectory ? 'is-dir' : ''} ${isSelected ? 'is-selected' : ''} ${isHighlighted ? 'is-highlighted' : ''}`}
                  onMouseEnter={() => setHighlightedIdx(idx)}
                  onClick={() => toggleSelection(hit.nodeRelativePath)}
                  onDoubleClick={() => onConfirm([hit.nodeRelativePath])}
                >
                  {multiSelect && (
                    <input
                      type="checkbox"
                      className="ai-picker-row-check"
                      checked={isSelected}
                      readOnly
                      tabIndex={-1}
                    />
                  )}
                  <span className="ai-picker-row-icon">
                    {hit.isDirectory ? (
                      <IconFolder size={15} />
                    ) : (
                      <IconFileText size={15} />
                    )}
                  </span>
                  <span
                    className="ai-picker-row-path"
                    title={hit.canonicalPath}
                  >
                    {hit.canonicalPath}
                    {hit.isDirectory ? '/' : ''}
                  </span>
                  {hit.isDirectory && (
                    <span className="ai-picker-row-count">
                      {hit.descendantFileCount}f
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        <footer className="ai-picker-footer">
          <span className="ai-picker-selected-info">
            {t('aiFilter.discrepancies.pickerSelectedCount', {
              count: selectedPaths.length,
            })}
          </span>
          <div className="ai-picker-footer-actions">
            <Button variant="secondary" onClick={onCancel}>
              {t('common.cancel')}
            </Button>
            <button
              type="button"
              className="ai-picker-confirm-btn"
              disabled={selectedPaths.length === 0 && hits.length === 0}
              onClick={handleConfirm}
            >
              <IconCheck size={15} />
              {t('aiFilter.discrepancies.pickerConfirm')}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}