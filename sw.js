// Keeps the app on the phone so it also works where the court has no signal. App files refresh when online.
const APP = 'app-v2', BIG = 'tracker-1.5.0';
const FILES = ['./', 'app.js', 'core.js', 'coach.js', 'critique.js', 'style.css', 'manifest.json', 'icon.svg', 'icon-180.png'];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(APP).then((c) => c.addAll(FILES))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== APP && x !== BIG).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const big = /\/(vendor|models)\//.test(u.pathname);
  e.respondWith((async () => {
    const c = await caches.open(big ? BIG : APP);
    if (big) { const hit = await c.match(e.request); if (hit) return hit; }
    try { const r = await fetch(e.request); if (r.status === 200) c.put(e.request, r.clone()); return r; }
    catch (err) { const hit = await c.match(e.request, { ignoreSearch: true }); if (hit) return hit; throw err; }
  })());
});
