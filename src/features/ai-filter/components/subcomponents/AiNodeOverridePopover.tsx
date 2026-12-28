import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconSparkles } from '@tabler/icons-react';
import type { FileNode } from '@/core/types/file.types';
import type { AiExcludeDisposition } from '@/core/ai/domain/models/curation.types';
import { useFileStore } from '@/store/useFileStore';
import './AiNodeOverridePopover.css';

export interface AiNodeOverridePopoverProps {
  node: FileNode;
  excludeDisposition: AiExcludeDisposition;
}

export function AiNodeOverridePopover({
  node,
  excludeDisposition,
}: AiNodeOverridePopoverProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const setNodeAiOverride = useFileStore((s) => s.setNodeAiOverride);
  const clearNodeAiOverride = useFileStore((s) => s.clearNodeAiOverride);

  const isUserOverride = node.aiVerdictSource === 'user_override';

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  const excludeLabel =
    excludeDisposition === 'demote_to_meta_only'
      ? t('aiFilter.actions.forceExcludeMeta')
      : t('aiFilter.actions.forceExcludeHide');

  return (
    <div
      className="ai-popover-anchor"
      onClick={(e) => e.stopPropagation()}
      onMouseLeave={() => setIsOpen(false)}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`tree-node-action-btn ai-action-trigger ${isUserOverride ? 'is-override' : ''}`}
        aria-expanded={isOpen}
        aria-haspopup="true"
        aria-label={t('aiFilter.title')}
        title={t('aiFilter.title')}
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
      >
        <IconSparkles size={13} />
      </button>

      {isOpen && (
        <div
          className="ai-inline-popover"
          role="menu"
          aria-label={t('aiFilter.contextMenu.sectionTitle')}
        >
          <button
            type="button"
            role="menuitem"
            className={`ai-pop-btn is-keep ${node.aiVerdict === 'keep' && isUserOverride ? 'is-active' : ''}`}
            title={t('aiFilter.actions.forceKeep')}
            onClick={() => {
              setNodeAiOverride(node.relativePath, 'keep');
              setIsOpen(false);
            }}
          >
            {t('aiFilter.review.decisionKeep')}
          </button>
          <button
            type="button"
            role="menuitem"
            className={`ai-pop-btn is-review ${node.aiVerdict === 'review' && isUserOverride ? 'is-active' : ''}`}
            title={t('aiFilter.actions.markReview')}
            onClick={() => {
              setNodeAiOverride(node.relativePath, 'review');
              setIsOpen(false);
            }}
          >
            {t('aiFilter.review.decisionReview')}
          </button>
          <button
            type="button"
            role="menuitem"
            className={`ai-pop-btn is-exclude ${node.aiVerdict === 'exclude' && isUserOverride ? 'is-active' : ''}`}
            title={excludeLabel}
            onClick={() => {
              setNodeAiOverride(node.relativePath, 'exclude');
              setIsOpen(false);
            }}
          >
            {t('aiFilter.panel.reviewExclude')}
          </button>
          {isUserOverride && (
            <button
              type="button"
              role="menuitem"
              className="ai-pop-btn is-reset"
              title={t('aiFilter.actions.resetVerdict')}
              onClick={() => {
                clearNodeAiOverride(node.relativePath);
                setIsOpen(false);
              }}
            >
              ↺
            </button>
          )}
        </div>
      )}
    </div>
  );
}
