'use client';

import { useEffect, useState } from 'react';

/** Safari only shipped these in 2022, so neither is assumed. */
type IdleWindow = {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/**
 * True once the browser has a quiet moment (or 1.5 seconds have passed).
 *
 * The match page hydrates a lot of markup at once, and on a mid-range phone
 * that is one long task with nothing able to interrupt it. The panels that are
 * not the match itself - the leaderboard, the leagues, Ask, chat - wait for
 * this, so the score, the worm and the ball feed become interactive first and
 * the rest arrives in its own, shorter task.
 */
export function useIdle(timeoutMs = 1_500): boolean {
  const [idle, setIdle] = useState(false);

  useEffect(() => {
    const view = window as unknown as IdleWindow;
    if (typeof view.requestIdleCallback === 'function') {
      const handle = view.requestIdleCallback(() => setIdle(true), { timeout: timeoutMs });
      return () => view.cancelIdleCallback?.(handle);
    }
    const timer = setTimeout(() => setIdle(true), 200);
    return () => clearTimeout(timer);
  }, [timeoutMs]);

  return idle;
}
