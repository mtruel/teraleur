import { compose } from './message.js';

// Change ce numéro quand la liste SHELL change.
const CACHE = 'trajets-4';
const PHONE = 'telephone'; // copie des réglages déposée par l'appli : un service worker ne lit pas localStorage
const SHELL = ['/', '/app.js', '/message.js', '/trips.js', '/search.js', '/privacy.js', '/time.js', '/style.css', '/manifest.webmanifest', '/inter.woff2', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== PHONE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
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

/** {secret, trips} : ce que l'appli a déposé pour les notifications. */
const phone = async () => (await (await caches.open(PHONE)).match('/phone'))?.json().catch(() => null);

self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    const m = e.data?.json() ?? { event: 'test' }, me = await phone().catch(() => null);
    const { kind, title, body } = compose(m, me?.trips.find((t) => t.id === m.id), Date.now());
    const tag = m.id ? `${m.id}-${m.day}` : m.event;
    await self.registration.showNotification(title, {
      body, icon: `/icons/${kind}.png`, badge: '/icons/badge.png', lang: 'fr',
      tag, renotify: true, // la nouvelle info remplace l'ancienne du même trajet, et sonne
      data: { url: m.id ? `/#trip/${m.id}` : '/' },
    });
    // Le serveur oublie les téléphones muets : on lui dit que celui-ci reçoit toujours.
    if (me) await fetch('/api/watch/seen', { method: 'POST', headers: { Authorization: `Bearer ${me.secret}` } }).catch(() => {});
  })());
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
