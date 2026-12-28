import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconBraces,
  IconCheck,
  IconCode,
  IconCopy,
  IconDownload,
  IconFileText,
  IconShieldCheck,
  IconX,
} from '@tabler/icons-react';
import { AI_FILTER_RESPONSE_JSON_SCHEMA } from '@/core/ai/domain/prompting/GeminiResponseSchema';
import { formatFileSize } from '@/core/utils/stats.utils';
import './PromptPreviewOverlay.css';

const MAX_INLINE_PREVIEW_CHARS = 200_000;

export interface PromptPreviewOverlayProps {
  isOpen: boolean;
  systemInstruction: string;
  userPrompt: string;
  onClose: () => void;
}

type PreviewSection = 'user' | 'system' | 'schema';

export function PromptPreviewOverlay({
  isOpen,
  systemInstruction,
  userPrompt,
  onClose,
}: PromptPreviewOverlayProps) {
  const { t } = useTranslation();
  const [section, setSection] = useState<PreviewSection>('user');
  const [copied, setCopied] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);

  // Always reset to User Prompt & top scroll when opening so the task brief is immediately visible
  useEffect(() => {
    if (!isOpen) return;
    queueMicrotask(() => {
      setSection('user');
      if (preRef.current) {
        preRef.current.scrollTop = 0;
      }
    });
  }, [isOpen, userPrompt]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose]);

  const schemaJson = useMemo(
    () => JSON.stringify(AI_FILTER_RESPONSE_JSON_SCHEMA, null, 2),
    [],
  );

  if (!isOpen) return null;

  const fullActiveText =
    section === 'user'
      ? userPrompt
      : section === 'system'
        ? systemInstruction
        : schemaJson;

  const totalBytes = new TextEncoder().encode(fullActiveText).byteLength;
  const displayText =
    fullActiveText.length > MAX_INLINE_PREVIEW_CHARS
      ? `${fullActiveText.slice(0, MAX_INLINE_PREVIEW_CHARS)}\n\n... [PREVIEW TRUNCATED — Copy or Download for full ${formatFileSize(totalBytes)} payload] ...`
      : fullActiveText;

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullActiveText);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }
    } catch {
      // Clipboard denied
    }
  };

  const handleDownload = () => {
    const ext = section === 'schema' ? 'json' : 'txt';
    const blob = new Blob([fullActiveText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `make1txt-ai-${section}-payload.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="ai-prompt-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('aiFilter.configure.previewPayload')}
    >
      <div className="ai-prompt-dialog" onClick={(e) => e.stopPropagation()}>
        <header className="ai-prompt-header">
          <div className="ai-prompt-title">
            <IconCode size={17} color="var(--ai-primary)" />
            <span>{t('aiFilter.configure.previewPayload')}</span>
          </div>
          <button
            type="button"
            className="context-menu-close-btn"
            onClick={onClose}
            aria-label={t('aiFilter.close')}
          >
            <IconX size={18} />
          </button>
        </header>

        <div className="ai-prompt-toolbar">
          <div className="ai-prompt-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={section === 'user'}
              className={`ai-prompt-tab ${section === 'user' ? 'is-active' : ''}`}
              onClick={() => setSection('user')}
            >
              <IconFileText size={14} />
              {t('aiFilter.inspector.userPromptTitle')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'system'}
              className={`ai-prompt-tab ${section === 'system' ? 'is-active' : ''}`}
              onClick={() => setSection('system')}
            >
              <IconShieldCheck size={14} />
              {t('aiFilter.inspector.systemPromptTitle')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'schema'}
              className={`ai-prompt-tab ${section === 'schema' ? 'is-active' : ''}`}
              onClick={() => setSection('schema')}
            >
              <IconBraces size={14} />
              JSON Schema
            </button>
          </div>

          <div className="ai-prompt-actions">
            <span className="ai-prompt-meta">{formatFileSize(totalBytes)}</span>
            <button
              type="button"
              className="ai-budget-action-btn"
              onClick={() => void handleCopy()}
            >
              {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              {copied ? t('common.copied') : t('common.copy')}
            </button>
            <button
              type="button"
              className="ai-budget-action-btn"
              onClick={handleDownload}
            >
              <IconDownload size={14} />
              {t('common.downloadTxt')}
            </button>
          </div>
        </div>

        <pre ref={preRef} className="ai-prompt-pre">{displayText}</pre>
      </div>
    </div>
  );
}