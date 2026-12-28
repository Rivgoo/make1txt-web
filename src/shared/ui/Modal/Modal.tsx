import { useEffect, useId, useRef, type ReactNode } from 'react';
import { IconX } from '@tabler/icons-react';
import './Modal.css';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Module-scoped stack tracking currently mounted open modals so nested Escape
 * and Tab focus-trapping always target strictly the top-most dialog layer.
 */
const openModalStack: string[] = [];

export interface ModalProps {
  isOpen: boolean;
  title: ReactNode;
  maxWidth?: string;
  onClose: () => void;
  children: ReactNode;
  ariaLabel?: string;
  disableClose?: boolean;
  className?: string;
  closeOnEscape?: boolean;
  headerRight?: ReactNode;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute('aria-hidden') && el.tabIndex !== -1,
  );
}

export function Modal({
  isOpen,
  title,
  maxWidth = '500px',
  onClose,
  children,
  ariaLabel,
  disableClose = false,
  className = '',
  closeOnEscape = true,
  headerRight,
}: ModalProps) {
  const modalId = useId();
  const titleId = `${modalId}-title`;
  const contentRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    openModalStack.push(modalId);

    // Move focus into dialog container (first focusable control or dialog root)
    const container = contentRef.current;
    if (container) {
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        container.focus();
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      // Only the top-most open modal handles Escape and Tab trapping
      if (openModalStack[openModalStack.length - 1] !== modalId) {
        return;
      }

      if (e.key === 'Escape') {
        if (closeOnEscape && !disableClose) {
          e.preventDefault();
          e.stopPropagation();
          onCloseRef.current();
        }
        return;
      }

      if (e.key === 'Tab' && contentRef.current) {
        const focusables = getFocusableElements(contentRef.current);
        if (focusables.length === 0) {
          e.preventDefault();
          contentRef.current.focus();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (e.shiftKey) {
          if (active === first || !contentRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (active === last || !contentRef.current.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      const stackIdx = openModalStack.lastIndexOf(modalId);
      if (stackIdx !== -1) {
        openModalStack.splice(stackIdx, 1);
      }

      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [isOpen, modalId, closeOnEscape, disableClose]);

  if (!isOpen) return null;

  const handleOverlayClick = () => {
    if (!disableClose) {
      onClose();
    }
  };

  return (
    <div className="modal-overlay" onClick={handleOverlayClick}>
      <div
        ref={contentRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : titleId}
        tabIndex={-1}
        className={`modal-content ${className}`.trim()}
        style={{ '--modal-max-width': maxWidth } as React.CSSProperties}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-header">
          <h3 id={titleId} className="modal-title">
            {title}
          </h3>
          <div className="modal-header-actions">
            {headerRight}
            {!disableClose && (
              <button
                type="button"
                className="context-menu-close-btn"
                onClick={onClose}
                aria-label="Close modal"
              >
                <IconX size={20} />
              </button>
            )}
          </div>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}