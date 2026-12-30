import './time.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import * as webpush from 'web-push';
import { Timetable } from './gtfs.js';
import { decide, watch } from './notify.js';
import { Realtime } from './realtime.js';
import { Store, cleanConfig } from './store.js';
import { MIN, addDays, dayOf, epoch, minutesToHhmm, weekday } from './time.js';
import { currentView, tripDay, viewJson } from './trips.js';

const PORT = +(process.env.PORT || 8080);
const HOST = process.env.HOST || '127.0.0.1';
const DATA = process.env.DATA_DIR || path.resolve(import.meta.dirname, '../data');
const CACHE = process.env.CACHE_DIR || DATA; // export SNCF, retéléchargeable
const PUBLIC = path.resolve(import.meta.dirname, '../public');

const store = new Store(DATA);
const CODE = process.env.ACCESS_CODE || store.data.code;
const OPEN = CODE === 'off'; // seulement derrière un réseau privé (LAN, VPN)
const timetable = new Timetable(CACHE);
const realtime = new Realtime();
let ready = false;

// --- Notifications -------------------------------------------------------------------------------

const vapidDetails = {
  // Contact demandé par le protocole : visible du service push (Google), donc rien de personnel par défaut.
  subject: process.env.VAPID_SUBJECT || 'https://github.com/mtruel/terraleur',
  publicKey: store.data.vapid.publicKey, privateKey: store.data.vapid.privateKey,
};

/** Envoie à tous les appareils. Renvoie le nombre d'envois acceptés. */
async function push(message, { url, tag }) {
  let ok = 0;
  const gone = new Set();
  await Promise.all(store.data.subs.map(async (sub) => {
    try {
      await webpush.sendNotification(sub, JSON.stringify({ ...message, url, tag }), { vapidDetails, TTL: 1800, urgency: 'high', timeout: 15_000 });
      ok++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) gone.add(sub.endpoint);
      else console.warn('Envoi push refusé :', e.statusCode ?? e.message);
    }
  }));
  if (gone.size) { store.data.subs = store.data.subs.filter((s) => !gone.has(s.endpoint)); store.save(); }
  return ok;
}

async function checkAlerts(now = Date.now()) {
  if (!store.data.config || !store.data.subs.length) return;
  for (const trip of store.data.config.trips) {
    const w = watch(trip, now);
    if (!w) continue;
    const direct = await timetable.direct(trip.from.uic, trip.to.uic);
    const view = tripDay(trip, direct, await realtime.get(), w.day, now);
    const key = `${trip.id}|${w.kind}|${w.day}`;
    const { message, next } = decide(w.kind, trip, view, store.data.sent[key], now);
    if (message) {
      const sent = await push(message, { url: `/#trip/${trip.id}`, tag: `${trip.id}-${w.day}` });
      if (!sent) continue; // rien n'est parti : on réessaie à la prochaine minute
      console.log(`Notification (${trip.id}) : ${message.title}`);
    }
    if (JSON.stringify(next) !== JSON.stringify(store.data.sent[key])) {
      store.data.sent[key] = next;
      const limit = addDays(dayOf(now), -2);
      for (const k of Object.keys(store.data.sent)) if (k.split('|')[2] < limit) delete store.data.sent[k];
      store.save();
    }
  }
}

async function alertLoop() {
  for (;;) {
    if (ready) await checkAlerts().catch((e) => console.error('Vérification des alertes :', e));
    await sleep(MIN);
  }
}

/** Horaires : au démarrage, puis à 5 h et à 17 h 30 (avant le résumé de la veille). */
async function timetableLoop() {
  while (!ready) {
    try { await timetable.init(); ready = true; }
    catch (e) { console.error('Horaires indisponibles, nouvel essai dans 1 min :', e.message); await sleep(MIN); }
  }
  for (;;) {
    const now = Date.now(), today = dayOf(now);
    const next = [epoch(today, 5 * 3600), epoch(today, 17.5 * 3600), epoch(addDays(today, 1), 5 * 3600)].find((t) => t > now);
    await sleep(next - now + 1000);
    for (let i = 0; i < 4; i++) {
      try { await timetable.refresh(); break; }
      catch (e) { console.warn('Horaires : échec du téléchargement.', e.message); await sleep(5 * MIN); }
    }
  }
}

// --- Accès ---------------------------------------------------------------------------------------

const session = crypto.createHmac('sha256', store.data.secret).update(CODE).digest('hex');
const same = (a, b) => {
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
};
const loggedIn = (req) => OPEN || same(/(?:^|;\s*)session=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1] ?? '', session);
let failures = [];

// --- API -----------------------------------------------------------------------------------------

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function body(req) {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON attendu');
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 50_000) throw new HttpError(413, 'Requête trop longue'); }
  try { return JSON.parse(raw); } catch { throw new HttpError(400, 'JSON invalide'); }
}

async function getState() {
  const { config } = store.data, now = Date.now();
  if (!config) return { config: null, trips: [], vapid: vapidDetails.publicKey };
  const rt = await realtime.get();
  const trips = await Promise.all(config.trips.map(async (trip) => {
    const direct = await timetable.direct(trip.from.uic, trip.to.uic);
    return { id: trip.id, view: viewJson(currentView(trip, direct, rt, now), now) };
  }));
  // Le prochain trajet d'abord ; un trajet dont le train est parti passe après.
  trips.sort((a, b) => (a.view?.gone ?? true) - (b.view?.gone ?? true) || (a.view?.sort ?? 0) - (b.view?.sort ?? 0));
  return { config, trips, vapid: vapidDetails.publicKey, updatedAt: rt.at || null, fresh: rt.fresh };
}

/** Trains d'un jour de semaine ordinaire, pour choisir son favori. */
async function getTrains(from, to) {
  if (!timetable.stations.has(from) || !timetable.stations.has(to) || from === to) throw new HttpError(400, 'Gares invalides');
  const direct = await timetable.direct(from, to), today = dayOf(Date.now());
  let trains = [];
  for (let i = 0; i < 14; i++) {
    const day = addDays(today, i);
    if (weekday(day) > 4) continue;
    const list = direct.filter((t) => t.dates.has(day) && t.dep < 86400);
    if (list.length > trains.length) trains = list;
  }
  return trains.sort((a, b) => a.dep - b.dep).map((t) => {
    const dep = Math.floor(t.dep / 60), arr = Math.floor(t.arr / 60) % 1440;
    return { min: dep, dep: minutesToHhmm(dep), arr: minutesToHhmm(arr), arrMin: arr, num: t.num, mode: t.mode };
  });
}

async function api(req, url, res) {
  const route = `${req.method} ${url.pathname}`;
  if (route === 'POST /api/login') {
    failures = failures.filter((t) => t > Date.now() - 10 * MIN);
    if (failures.length >= 20) throw new HttpError(429, 'Trop d’essais, réessaie dans 10 minutes');
    if (!same((await body(req)).code?.trim?.() ?? '', CODE)) { failures.push(Date.now()); throw new HttpError(403, 'Code incorrect'); }
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=34560000${secure}`);
    return {};
  }
  if (!loggedIn(req)) throw new HttpError(401, 'Code d’accès requis');
  if (!ready) throw new HttpError(503, 'Chargement des horaires SNCF, encore quelques secondes');
  switch (route) {
    case 'GET /api/state': return getState();
    case 'GET /api/stations': return timetable.search((url.searchParams.get('q') || '').slice(0, 60));
    case 'GET /api/trains': return getTrains(url.searchParams.get('from'), url.searchParams.get('to'));
    case 'PUT /api/config': {
      const input = await body(req);
      try { store.data.config = cleanConfig(input, timetable.stations); } catch (e) { throw new HttpError(400, e.message); }
      store.save();
      return getState();
    }
    case 'POST /api/push': {
      const s = await body(req);
      if (!/^https:\/\//.test(s?.endpoint) || !s.keys?.p256dh || !s.keys?.auth) throw new HttpError(400, 'Abonnement invalide');
      const sub = { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
      store.data.subs = [...store.data.subs.filter((x) => x.endpoint !== sub.endpoint), sub].slice(-10);
      store.save();
      return {};
    }
    case 'POST /api/push/test': {
      const sent = await push({ kind: 'ok', title: 'Les notifications marchent', body: 'Tu seras prévenu ici.' }, { url: '/', tag: 'test' });
      if (!sent) throw new HttpError(502, 'Aucun appareil n’a accepté la notification');
      return { sent };
    }
  }
  throw new HttpError(404, 'Introuvable');
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

function serveFile(url, res) {
  let file;
  try { file = path.join(PUBLIC, path.normalize(decodeURIComponent(url.pathname))); } catch { throw new HttpError(400, 'Adresse invalide'); }
  if (url.pathname === '/') file = path.join(PUBLIC, 'index.html');
  if (!file.startsWith(PUBLIC + path.sep) || !TYPES[path.extname(file)] || !fs.existsSync(file)) throw new HttpError(404, 'Introuvable');
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' });
  res.end(fs.readFileSync(file));
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') { res.writeHead(ready ? 200 : 503); return res.end(ready ? 'ok' : 'chargement'); }
    if (!url.pathname.startsWith('/api/')) return serveFile(url, res);
    const data = await api(req, url, res);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  } catch (e) {
    if (!e.status) console.error(e);
    res.writeHead(e.status || 500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: e.status ? e.message : 'Erreur du serveur' }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Terraleur écoute sur http://${HOST}:${PORT}`);
  if (OPEN) console.log('Aucun code d’accès : à réserver à un réseau privé.');
  else if (!process.env.ACCESS_CODE) console.log(`Code d'accès : ${CODE}`);
});
// Les écritures sont synchrones : on peut s'arrêter tout de suite.
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
timetableLoop();
alertLoop();
