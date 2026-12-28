import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconCheck,
  IconChevronDown,
  IconKey,
  IconShieldLock,
} from '@tabler/icons-react';
import type { GeminiKeyMeta } from '@/core/ai/domain/models/vault.types';
import './ApiKeySelectorDropdown.css';

export interface ApiKeySelectorDropdownProps {
  keys: GeminiKeyMeta[];
  selectedKeyId: string | null;
  disabled?: boolean;
  onSelectKey: (keyId: string | null) => void;
}

export function ApiKeySelectorDropdown({
  keys,
  selectedKeyId,
  disabled = false,
  onSelectKey,
}: ApiKeySelectorDropdownProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const selectedKey = keys.find((k) => k.id === selectedKeyId) ?? null;

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedIdx((prev) =>
          keys.length === 0 ? 0 : (prev + 1) % keys.length,
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedIdx((prev) =>
          keys.length === 0 ? 0 : (prev - 1 + keys.length) % keys.length,
        );
      } else if (e.key === 'Enter' && keys[highlightedIdx]) {
        const target = keys[highlightedIdx];
        if (target.lastValidationStatus !== 'corrupted_unreadable') {
          e.preventDefault();
          onSelectKey(target.id);
          setIsOpen(false);
        }
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, keys, highlightedIdx, onSelectKey]);

  const renderStatusBadge = (k: GeminiKeyMeta) => {
    if (k.lastValidationStatus === 'valid') {
      return (
        <span className="ai-key-status-badge ai-key-status-badge--valid">
          {t('aiFilter.vault.statusValid')}
        </span>
      );
    }
    if (k.lastValidationStatus === 'invalid') {
      return (
        <span className="ai-key-status-badge ai-key-status-badge--invalid">
          {t('aiFilter.vault.statusInvalid')}
        </span>
      );
    }
    if (k.lastValidationStatus === 'corrupted_unreadable') {
      return (
        <span className="ai-key-status-badge ai-key-status-badge--corrupted">
          {t('aiFilter.vault.statusCorrupted')}
        </span>
      );
    }
    return (
      <span className="ai-key-status-badge">
        {t('aiFilter.vault.statusUntested')}
      </span>
    );
  };

  return (
    <div className="ai-key-dropdown" ref={containerRef}>
      <button
        type="button"
        id="ai-active-key-select"
        className={`ai-key-trigger ${isOpen ? 'is-open' : ''}`}
        disabled={disabled || keys.length === 0}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label={t('aiFilter.configure.keyLabel')}
        onClick={() => {
          const currentIdx = Math.max(
            0,
            keys.findIndex((k) => k.id === selectedKeyId),
          );
          setHighlightedIdx(currentIdx);
          setIsOpen((prev) => !prev);
        }}
      >
        <div className="ai-key-trigger-main">
          <span className="ai-key-trigger-icon">
            <IconKey size={14} />
          </span>
          {selectedKey ? (
            <div className="ai-key-trigger-text">
              <span className="ai-key-trigger-label">{selectedKey.label}</span>
              <span className="ai-key-trigger-masked">
                {selectedKey.maskedKey}
              </span>
            </div>
          ) : (
            <span className="ai-key-trigger-placeholder">
              {t('aiFilter.configure.noKeysPlaceholder')}
            </span>
          )}
        </div>
        {selectedKey && renderStatusBadge(selectedKey)}
        <IconChevronDown
          size={16}
          className={`ai-key-chevron ${isOpen ? 'is-open' : ''}`}
        />
      </button>

      {isOpen && (
        <div
          className="ai-key-menu"
          role="listbox"
          aria-label={t('aiFilter.configure.keyLabel')}
        >
          {keys.length === 0 ? (
            <div className="ai-key-empty">
              {t('aiFilter.vault.emptyKeys')}
            </div>
          ) : (
            keys.map((k, idx) => {
              const isSelected = k.id === selectedKeyId;
              const isCorrupted =
                k.lastValidationStatus === 'corrupted_unreadable';
              return (
                <button
                  key={k.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={isCorrupted}
                  className={`ai-key-option ${isSelected ? 'is-selected' : ''} ${idx === highlightedIdx ? 'is-highlighted' : ''}`}
                  onMouseEnter={() => setHighlightedIdx(idx)}
                  onClick={() => {
                    onSelectKey(k.id);
                    setIsOpen(false);
                  }}
                >
                  <div className="ai-key-option-left">
                    <div className="ai-key-option-top">
                      <span className="ai-key-option-label">{k.label}</span>
                      {renderStatusBadge(k)}
                      {k.storageMode === 'ram_only' && (
                        <span className="ai-key-status-badge ai-key-status-badge--ram">
                          RAM
                        </span>
                      )}
                    </div>
                    <div className="ai-key-option-meta">
                      <span>{k.maskedKey}</span>
                      <span>·</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                        <IconShieldLock size={11} />
                        {k.storageMode === 'encrypted_passphrase'
                          ? 'PBKDF2'
                          : k.storageMode === 'encrypted_device'
                            ? 'AES-256'
                            : 'RAM'}
                      </span>
                    </div>
                  </div>
                  {isSelected && (
                    <IconCheck size={16} className="ai-key-check" />
                  )}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
