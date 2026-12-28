import { useRef, useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Modal } from '@/shared/ui/Modal/Modal';
import {
  VirtualList,
  type VirtualListHandle,
} from '@/shared/ui/VirtualList/VirtualList';
import {
  computePathSegmentDiff,
  formatCompactTokens,
  formatCountdownDuration,
} from '@/features/ai-filter/utils/ai-ui-format.utils';

function NestedModalHarness({ disableChildClose = false }: { disableChildClose?: boolean }) {
  const [parentOpen, setParentOpen] = useState(false);
  const [childOpen, setChildOpen] = useState(false);

  return (
    <div>
      <button type="button" onClick={() => setParentOpen(true)}>
        Open Parent Modal
      </button>

      <Modal
        isOpen={parentOpen}
        title="Parent Dialog"
        onClose={() => setParentOpen(false)}
        headerRight={<span>Header Badge</span>}
        className="modal-content--studio"
      >
        <button type="button" onClick={() => setChildOpen(true)}>
          Open Child Modal
        </button>
        <button type="button">Parent Last Action</button>
      </Modal>

      <Modal
        isOpen={childOpen}
        title="Child Dialog"
        disableClose={disableChildClose}
        onClose={() => setChildOpen(false)}
      >
        <button type="button">Child Action</button>
      </Modal>
    </div>
  );
}

describe('Accessible Shared Primitives — Modal Focus Trap, Stacked Escape & VirtualList Scroll', () => {
  it('enforces ARIA dialog roles, traps Tab focus, unwinds nested Escape top-most first, and restores focus', async () => {
    const user = userEvent.setup();
    render(<NestedModalHarness />);

    const triggerBtn = screen.getByRole('button', { name: 'Open Parent Modal' });
    triggerBtn.focus();
    expect(document.activeElement).toBe(triggerBtn);

    // 1. Open Parent Modal -> role="dialog", aria-modal="true", focus enters dialog
    await user.click(triggerBtn);
    const parentDialog = screen.getByRole('dialog', { name: 'Parent Dialog' });
    expect(parentDialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByText('Header Badge')).toBeTruthy();
    expect(parentDialog.contains(document.activeElement)).toBe(true);

    // 2. Verify Tab focus trap cycles strictly inside Parent Dialog
    const closeBtn = screen.getByRole('button', { name: 'Close modal' });
    const openChildBtn = screen.getByRole('button', { name: 'Open Child Modal' });
    const lastActionBtn = screen.getByRole('button', { name: 'Parent Last Action' });

    lastActionBtn.focus();
    await user.tab();
    expect(document.activeElement).toBe(closeBtn);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(lastActionBtn);

    // 3. Open nested Child Modal -> first Escape closes ONLY Child Modal!
    await user.click(openChildBtn);
    expect(screen.getByRole('dialog', { name: 'Child Dialog' })).toBeTruthy();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Child Dialog' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Parent Dialog' })).toBeTruthy();

    // 4. Second Escape closes Parent Modal and restores focus to original trigger button!
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Parent Dialog' })).toBeNull();
    expect(document.activeElement).toBe(triggerBtn);
  });

  it('respects disableClose={true} by blocking backdrop clicks and Escape', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <Modal isOpen title="Locked Vault" disableClose onClose={onClose}>
        <button type="button">Unlock</button>
      </Modal>,
    );

    expect(screen.queryByRole('button', { name: 'Close modal' })).toBeNull();

    await user.keyboard('{Escape}');
    const overlay = document.querySelector('.modal-overlay')!;
    fireEvent.click(overlay);

    expect(onClose).not.toHaveBeenCalled();
  });

  it('exposes VirtualList scrollToIndex via listRef and formats AI UI metrics cleanly', () => {
    function VirtualHarness() {
      const ref = useRef<VirtualListHandle>(null);
      const items = Array.from({ length: 100 }, (_, i) => `Row ${i}`);
      return (
        <div>
          <button
            type="button"
            onClick={() => ref.current?.scrollToIndex(50, 'start')}
          >
            Jump 50
          </button>
          <div style={{ height: 240 }}>
            <VirtualList
              listRef={ref}
              items={items}
              itemHeight={24}
              renderItem={(item) => <div key={item}>{item}</div>}
            />
          </div>
        </div>
      );
    }

    render(<VirtualHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Jump 50' }));

    const viewport = document.querySelector('.virtual-scroll-viewport') as HTMLDivElement;
    expect(viewport.scrollTop).toBeGreaterThan(0);

    // Format helpers sanity assertions
    expect(formatCompactTokens(850)).toBe('850');
    expect(formatCompactTokens(10_412)).toBe('10k');
    expect(formatCompactTokens(4_620)).toBe('4.6k');
    expect(formatCompactTokens(1_250_000)).toBe('1.25M');

    expect(formatCountdownDuration(9_200)).toBe('10s');
    expect(formatCountdownDuration(125_000)).toBe('2m 5s');
    expect(formatCountdownDuration(7_260_000)).toBe('2h 1m');

    const diff = computePathSegmentDiff(
      'Assets/Base/ConsoleIntergation',
      'Assets/Base/ConsoleIntegration',
    );
    expect(diff).toEqual([
      { segment: 'Assets', changed: false },
      { segment: 'Base', changed: false },
      { segment: 'ConsoleIntegration', changed: true },
    ]);
  });
});