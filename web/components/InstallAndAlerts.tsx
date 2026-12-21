'use client';

import { useEffect, useState } from 'react';
import type { Ball } from '@/lib/types';

type Permission = 'default' | 'granted' | 'denied' | 'unsupported';

/**
 * Registers the service worker and offers wicket alerts.
 *
 * Alerts are raised by this page from the live feed, which is what a match
 * centre needs while it is open. Waking a closed browser would need the Web Push
 * protocol, a VAPID key pair and a subscription endpoint stored per fan; the
 * service worker already handles the click, so that is the remaining piece.
 */
export function InstallAndAlerts({ lastBall }: { lastBall: Ball | undefined }) {
  const [permission, setPermission] = useState<Permission>('default');
  const [offline, setOffline] = useState(false);
  const [notifiedSeq, setNotifiedSeq] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
    setPermission(
      typeof Notification === 'undefined' ? 'unsupported' : (Notification.permission as Permission),
    );
    setOffline(!navigator.onLine);

    const goOffline = () => setOffline(true);
    const goOnline = () => setOffline(false);
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  // One alert per wicket, never a repeat for the same ball.
  useEffect(() => {
    if (!lastBall?.wicket || permission !== 'granted') return;
    if (lastBall.seq <= notifiedSeq) return;
    setNotifiedSeq(lastBall.seq);
    try {
      new Notification('Wicket!', {
        body: `${lastBall.wicket.playerOut} ${lastBall.wicket.kind.replace(/-/g, ' ')} · ${lastBall.score.runs}/${lastBall.score.wickets} after ${lastBall.score.overs}`,
        icon: '/icon.svg',
        tag: `wicket-${lastBall.seq}`,
      });
    } catch {
      /* the browser may refuse while the tab is hidden */
    }
  }, [lastBall, permission, notifiedSeq]);

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {offline && (
        <p className="rounded-full bg-amber-500/20 px-3 py-1 text-amber-200" role="status">
          Offline · showing the last saved scorecard
        </p>
      )}
      {permission === 'default' && (
        <button
          type="button"
          className="rounded-full border border-white/15 px-3 py-1 text-pitch-100 hover:bg-white/10"
          onClick={() => {
            void Notification.requestPermission().then((result) =>
              setPermission(result as Permission),
            );
          }}
        >
          Alert me on wickets
        </button>
      )}
      {permission === 'granted' && <span className="text-white/40">Wicket alerts on</span>}
    </div>
  );
}
