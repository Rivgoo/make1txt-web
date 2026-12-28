import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import '@/core/i18n';

// Provide lightweight ResizeObserver polyfill if unavailable in test DOM
if (typeof globalThis.ResizeObserver === 'undefined') {
  class MockResizeObserver {
    private readonly callback: ResizeObserverCallback;

    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }

    observe(target: Element): void {
      const entry = {
        target,
        contentRect: {
          x: 0,
          y: 0,
          width: target.clientWidth || 800,
          height: target.clientHeight || 400,
          top: 0,
          right: target.clientWidth || 800,
          bottom: target.clientHeight || 400,
          left: 0,
          toJSON: () => ({}),
        },
        borderBoxSize: [],
        contentBoxSize: [],
        devicePixelContentBoxSize: [],
      } as unknown as ResizeObserverEntry;

      this.callback([entry], this as unknown as ResizeObserver);
    }

    unobserve(): void {}
    disconnect(): void {}
  }

  globalThis.ResizeObserver =
    MockResizeObserver as unknown as typeof ResizeObserver;
}

afterEach(() => {
  cleanup();
});