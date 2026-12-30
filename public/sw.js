// Change ce numéro quand la liste SHELL change.
const CACHE = 'trajets-1';
const SHELL = ['/', '/app.js', '/style.css', '/manifest.webmanifest', '/inter.woff2', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Réseau d'abord, copie locale si le serveur ne répond pas. L'API n'est jamais mise en cache ici.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request, { signal: AbortSignal.timeout(4000) });
      if (res.ok && SHELL.includes(url.pathname)) await cache.put(url.pathname, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(url.pathname);
      if (hit) return hit;
      throw err;
    }
  })());
});

self.addEventListener('push', (e) => {
  const m = e.data?.json() ?? { kind: 'plan', title: 'Trajets' };
  e.waitUntil(self.registration.showNotification(m.title, {
    body: m.body || '', icon: `/icons/${m.kind}.png`, badge: '/icons/badge.png', lang: 'fr',
    tag: m.tag, renotify: !!m.tag, // la nouvelle info remplace l'ancienne du même trajet, et sonne
    data: { url: m.url || '/' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', location.origin).href;
  e.waitUntil((async () => {
    const [win] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!win) return self.clients.openWindow(url);
    await win.focus();
    win.postMessage({ open: new URL(url).hash });
  })());
});
