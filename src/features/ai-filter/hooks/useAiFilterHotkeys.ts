import { useEffect } from 'react';

export type AiStudioHotkeyTab =
  | 'configure'
  | 'review'
  | 'discrepancies'
  | 'inspector';

export interface UseAiFilterHotkeysParams {
  isOpen: boolean;
  activeTab: AiStudioHotkeyTab;
  onSelectTab: (tab: AiStudioHotkeyTab) => void;
  onTriggerRun?: () => void;
  canTriggerRun?: boolean;
}

const ALT_DIGIT_TO_TAB: Record<string, AiStudioHotkeyTab> = {
  '1': 'configure',
  '2': 'review',
  '3': 'discrepancies',
  '4': 'inspector',
};

/**
 * Scoped keyboard shortcut handler active strictly while `AiFilterStudioModal` is open:
 *   - Alt+1 / Alt+2 / Alt+3 / Alt+4 -> switch Studio tabs
 *   - Ctrl+Enter / Cmd+Enter (on Configure tab) -> trigger AI Context Filter run
 */
export function useAiFilterHotkeys({
  isOpen,
  activeTab,
  onSelectTab,
  onTriggerRun,
  canTriggerRun = false,
}: UseAiFilterHotkeysParams): void {
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const targetTab = ALT_DIGIT_TO_TAB[e.key];
        if (targetTab) {
          e.preventDefault();
          onSelectTab(targetTab);
          return;
        }
      }

      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        e.key === 'Enter' &&
        activeTab === 'configure' &&
        canTriggerRun &&
        onTriggerRun
      ) {
        e.preventDefault();
        e.stopPropagation();
        onTriggerRun();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, activeTab, onSelectTab, onTriggerRun, canTriggerRun]);
}