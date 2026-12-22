'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { Ball } from '@/lib/types';

type Permission = 'default' | 'granted' | 'denied' | 'unsupported';

/** The server's VAPID key arrives as base64url and the browser wants bytes. */
function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    typeof Notification !== 'undefined'
  );
}

interface Props {
  lastBall: Ball | undefined;
  matchId: string;
}

/**
 * Registers the service worker and offers wicket alerts.
 *
 * Two routes to the same alert. If the server has VAPID keys, the fan is
 * subscribed over the Web Push protocol and the alert arrives even with the tab
 * closed; the service worker raises it. If push is off or unsupported, the page
 * raises the alert itself from the live feed while it is open. Only one of the
 * two is ever armed, so a wicket never produces two notifications.
 *
 * Permission is only ever asked for on a click.
 */
export function InstallAndAlerts({ lastBall, matchId }: Props) {
  const { token } = useAuth();
  const [permission, setPermission] = useState<Permission>('default');
  const [offline, setOffline] = useState(false);
  const [notifiedSeq, setNotifiedSeq] = useState(0);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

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

  // Is real push available, and is this browser already subscribed?
  useEffect(() => {
    let cancelled = false;
    api
      .pushKey()
      .then(async (status) => {
        if (cancelled) return;
        setPushEnabled(status.enabled && pushSupported());
        setPublicKey(status.publicKey);
        if (!status.enabled || !pushSupported()) return;
        const registration = await navigator.serviceWorker.ready;
        const existing = await registration.pushManager.getSubscription();
        if (!cancelled) setSubscribed(existing !== null);
      })
      .catch(() => {
        // The page still works; alerts simply fall back to the in-page route.
        if (!cancelled) setPushEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const enablePush = useCallback(async () => {
    if (!publicKey || !token) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await Notification.requestPermission();
      setPermission(result as Permission);
      if (result !== 'granted') {
        setMessage('Alerts are blocked for this site in your browser settings.');
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
        }));
      const raw = subscription.toJSON() as { endpoint?: string; keys?: Record<string, string> };
      await api.pushSubscribe(token, matchId, {
        endpoint: raw.endpoint as string,
        keys: { p256dh: raw.keys?.['p256dh'] as string, auth: raw.keys?.['auth'] as string },
      });
      setSubscribed(true);
      setMessage('Wicket alerts on, even with this tab closed.');
    } catch (err) {
      setMessage(`Could not turn alerts on: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [publicKey, token, matchId]);

  const disablePush = useCallback(async () => {
    if (!token) return;
    setBusy(true);
    setMessage(null);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await api.pushUnsubscribe(token, subscription.endpoint).catch(() => undefined);
        await subscription.unsubscribe();
      }
      setSubscribed(false);
      setMessage('Wicket alerts off.');
    } catch (err) {
      setMessage(`Could not turn alerts off: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [token]);

  // The in-page route: only while real push is not doing the job.
  useEffect(() => {
    if (pushEnabled && subscribed) return;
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
  }, [lastBall, permission, notifiedSeq, pushEnabled, subscribed]);

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {offline && (
        <p className="rounded-full bg-amber-500/20 px-3 py-1 text-amber-200" role="status">
          Offline · showing the last saved scorecard
        </p>
      )}

      {permission === 'unsupported' ? (
        <span className="text-white/60">This browser does not support alerts.</span>
      ) : pushEnabled && token ? (
        <button
          type="button"
          className="rounded-full border border-white/15 px-3 py-1 text-pitch-100 hover:bg-white/10 disabled:opacity-50"
          onClick={() => void (subscribed ? disablePush() : enablePush())}
          disabled={busy}
          aria-pressed={subscribed}
        >
          {busy ? 'Working\u2026' : subscribed ? 'Wicket alerts on' : 'Alert me on wickets'}
        </button>
      ) : permission === 'default' ? (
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
      ) : permission === 'granted' ? (
        <span className="text-white/60">
          Wicket alerts on{pushEnabled ? '' : ' while this tab is open'}
        </span>
      ) : (
        <span className="text-white/60">Alerts are blocked in your browser settings.</span>
      )}

      {message && (
        <span className="text-white/50" role="status">
          {message}
        </span>
      )}
    </div>
  );
}
