import { useEffect, useState } from 'react';

/**
 * 1Hz clock ticker strictly mounted while cooldowns or Midnight-PT counters are visible.
 * Automatically pauses when the browser tab is hidden (`document.hidden`) and cleans up
 * completely when disabled or unmounted.
 */
export function useAiQuotaTicker(enabled: boolean, intervalMs = 1000): number {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!enabled) return;

    let timerId: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (timerId !== null || document.hidden) return;
      timerId = setInterval(() => {
        setNowMs(Date.now());
      }, intervalMs);
    };

    const stop = () => {
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stop();
      } else {
        setNowMs(Date.now());
        start();
      }
    };

    start();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      stop();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled, intervalMs]);

  return nowMs;
}