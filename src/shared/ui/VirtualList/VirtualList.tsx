import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useImperativeHandle,
  type ReactNode,
  type Ref,
} from 'react';
import './VirtualList.css';

export interface VirtualListHandle {
  scrollToIndex: (index: number, align?: 'start' | 'center' | 'end') => void;
  scrollToTop: () => void;
}

interface VirtualListProps<T> {
  items: T[];
  itemHeight: number;
  renderItem: (item: T, index: number) => ReactNode;
  overscan?: number;
  listRef?: Ref<VirtualListHandle>;
}

export function VirtualList<T>({
  items,
  itemHeight,
  renderItem,
  overscan = 5,
  listRef,
}: VirtualListProps<T>) {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const viewportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setViewportHeight(entry.contentRect.height);
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useImperativeHandle(
    listRef,
    () => ({
      scrollToIndex: (index: number, align: 'start' | 'center' | 'end' = 'center') => {
        const el = viewportRef.current;
        if (!el || items.length === 0) return;

        const clamped = Math.max(0, Math.min(index, items.length - 1));
        const itemTop = clamped * itemHeight;
        const viewH = el.clientHeight || viewportHeight || itemHeight * 10;
        const maxScroll = Math.max(0, items.length * itemHeight - viewH);

        let nextTop: number;
        if (align === 'start') {
          nextTop = itemTop;
        } else if (align === 'end') {
          nextTop = itemTop + itemHeight - viewH;
        } else {
          nextTop = itemTop - Math.max(0, (viewH - itemHeight) / 2);
        }

        const boundedTop = Math.max(0, Math.min(nextTop, maxScroll));
        el.scrollTop = boundedTop;
        setScrollTop(boundedTop);
      },
      scrollToTop: () => {
        const el = viewportRef.current;
        if (el) el.scrollTop = 0;
        setScrollTop(0);
      },
    }),
    [itemHeight, items.length, viewportHeight],
  );

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  }, []);

  const totalHeight = items.length * itemHeight;

  const startIndex = Math.max(0, Math.floor(scrollTop / itemHeight) - overscan);
  const visibleCount =
    viewportHeight > 0
      ? Math.ceil(viewportHeight / itemHeight) + 2 * overscan
      : items.length;
  const endIndex = Math.min(items.length, startIndex + visibleCount);

  const visibleItems = items.slice(startIndex, endIndex);
  const offsetY = startIndex * itemHeight;

  return (
    <div
      className="virtual-scroll-viewport"
      ref={viewportRef}
      onScroll={handleScroll}
    >
      <div className="virtual-scroll-container" style={{ height: totalHeight }}>
        <div
          className="virtual-scroll-content"
          style={{ transform: `translateY(${offsetY}px)` }}
        >
          {visibleItems.map((item, index) => renderItem(item, startIndex + index))}
        </div>
      </div>
    </div>
  );
}