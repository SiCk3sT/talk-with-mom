// Keeps the app usable with a weak connection: serve fresh files when online,
// fall back to the last copy when not. The hand model and tracker are cached too.
const CACHE = 'twm-v1';
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const ours = url.origin === location.origin;
  const lib = url.hostname === 'cdn.jsdelivr.net' || url.hostname.endsWith('gstatic.com') || url.hostname === 'fonts.googleapis.com';
  if (!ours && !lib) return;
  const big = url.pathname.endsWith('.task') || url.pathname.endsWith('.wasm') || lib;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (big) {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    }
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      return (await cache.match(req)) || Response.error();
    }
  })());
});
