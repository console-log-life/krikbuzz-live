/*
 * Krikbuzz Live service worker.
 *
 * Two jobs:
 *  1. keep the app shell available offline;
 *  2. keep the last scorecard readable offline, by caching the match state and
 *     ball responses as they come in and serving the stored copy when the
 *     network is gone.
 *
 * The live feed itself is a WebSocket, which a service worker cannot cache, so
 * an offline visitor sees the last known score marked as stale rather than an
 * error page.
 */
const SHELL_CACHE = 'krikbuzz-shell-v1';
const DATA_CACHE = 'krikbuzz-data-v1';
const SHELL_ASSETS = ['/', '/match/demo', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE && key !== DATA_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

/** Match data: fresh if possible, the stored copy if the network is down. */
async function networkFirst(request) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) {
      // Tell the page this body came from the cache.
      const headers = new Headers(cached.headers);
      headers.set('x-krikbuzz-offline', '1');
      return new Response(await cached.blob(), { status: 200, headers });
    }
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isMatchData =
    url.pathname.includes('/api/matches') &&
    (url.pathname.endsWith('/state') || url.pathname.endsWith('/balls'));

  if (isMatchData) {
    event.respondWith(networkFirst(request));
    return;
  }

  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ??
        fetch(request)
          .then((response) => {
            if (response.ok && request.destination !== 'document') {
              const copy = response.clone();
              void caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          })
          .catch(() => caches.match('/match/demo')),
    ),
  );
});

/* A notification click brings the match centre forward instead of opening a new tab. */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      const existing = clientList.find((client) => client.url.includes('/match/'));
      if (existing) return existing.focus();
      return self.clients.openWindow('/match/demo');
    }),
  );
});
