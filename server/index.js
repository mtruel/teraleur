import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setImmediate as breathe, setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import * as webpush from 'web-push';
import { compose } from '../public/message.js';
import { MIN, addDays, dayOf, epoch, hhmm, minutesToHhmm, weekday } from '../public/time.js';
import { CHANGE, favDay } from '../public/trips.js';
import { board, dayLegs, dayList } from './board.js';
import { Timetable } from './gtfs.js';
import { problems } from './health.js';
import { networkOf } from './network.js';
import { decide, payload, watch } from './notify.js';
import { Platforms } from './platforms.js';
import { Realtime } from './realtime.js';
import { Stats, cleanCounts, statsPage } from './stats.js';
import { Store, cleanSub, cleanTrains, hashOf } from './store.js';

const PORT = +(process.env.PORT || 8080);
const HOST = process.env.HOST || '127.0.0.1';
const DATA = process.env.DATA_DIR || path.resolve(import.meta.dirname, '../data');
const CACHE = process.env.CACHE_DIR || DATA; // export SNCF, retéléchargeable
const PUBLIC = path.resolve(import.meta.dirname, '../public');

const store = new Store(DATA);
const stats = new Stats(store.db);
const timetable = new Timetable(CACHE);
const realtime = new Realtime();
const platforms = new Platforms();
let ready = false;
/** Mentions légales : propres à qui héberge, donc jamais dans le code. Vides, la page affiche « À compléter ». */
const legal = Object.fromEntries(['editor', 'contact', 'host'].map((k) => [k, (process.env[`LEGAL_${k.toUpperCase()}`] || '').replaceAll('\\n', '\n')]));
const health = { started: Date.now(), loop: 0, refusals: 0, refusedAt: 0 };

// --- Notifications -------------------------------------------------------------------------------

const vapidDetails = {
  // Contact demandé par le protocole : visible du service push (Google), donc rien de personnel par défaut.
  subject: process.env.VAPID_SUBJECT || 'https://github.com/mtruel/teraleur',
  publicKey: store.data.vapid.publicKey, privateKey: store.data.vapid.privateKey,
};

/** Envoie à un téléphone. Le contenu est chiffré pour lui seul. Renvoie vrai si l'envoi est accepté. */
async function push(id, message) {
  const { sub, sent } = store.data.phones[id];
  try {
    await webpush.sendNotification(sub, JSON.stringify(message), { vapidDetails, TTL: 1800, urgency: 'high', timeout: 15_000 });
    health.refusals = 0;
    stats.add('sent');
    return true;
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) store.remove(id); // appli désinstallée ou abonnement renouvelé
    // Jamais rien reçu : c'est l'abonnement qui est en cause, pas le service d'envoi. Rien à signaler sur /status.
    else if (message.event === 'test' || !Object.keys(sent).length) console.warn('Envoi refusé à un téléphone jamais joint');
    else {
      console.warn('Envoi push refusé :', e.statusCode ?? e.message);
      stats.add('failed');
      health.refusals++; health.refusedAt = Date.now();
    }
    return false;
  }
}

async function checkTrain(id, train, now) {
  const w = watch(train, now);
  if (!w) return;
  const { from, to, via } = train, rt = await realtime.get();
  const list = dayList(timetable.routes(from, to), rt, from, to, w.day, now, train.change);
  const view = favDay(train, list, w.day, now, via && dayLegs(legsOf(from, via.uic, to), rt, from, to, w.day, now));
  const phone = store.data.phones[id], key = `${train.id}|${w.kind}|${w.day}`;
  if (!phone?.trains.includes(train)) return; // modifié entre-temps : on verra à la prochaine minute
  const { event, next } = decide(w.kind, train, view, phone.sent[key], now);
  if (event) {
    let message = payload(event, train, view);
    // Téléphone encore sur la v0 : il attend le texte tout prêt.
    if (train.walk !== undefined) message = { ...compose(message, { before: { min: train.walk } }, now), url: `/#trip/${train.id}`, tag: `${train.id}-${w.day}` };
    if (!await push(id, message)) return; // rien n'est parti : on réessaie à la prochaine minute
    console.log(`Notification envoyée (${event})`);
  }
  if (JSON.stringify(next) !== JSON.stringify(phone.sent[key])) {
    phone.sent[key] = next;
    const limit = addDays(dayOf(now), -2);
    for (const k of Object.keys(phone.sent)) if (k.split('|')[2] < limit) delete phone.sent[k];
    // Le téléphone a pu se réenregistrer pendant l'envoi : ce qui vient d'être signalé reste signalé.
    if (store.data.phones[id]) { store.data.phones[id].sent = phone.sent; store.save(id); }
  }
}

async function checkAlerts(now = Date.now()) {
  store.purge(now);
  const checks = [];
  for (const [id, { trains }] of Object.entries(store.data.phones)) {
    checks.push((async () => { for (const train of trains) await checkTrain(id, train, now).catch((e) => console.error('Vérification des alertes :', e)); })());
    await breathe(); // laisse passer les visiteurs entre deux téléphones
  }
  await Promise.all(checks);
}

const saveStats = () => {
  try { stats.flush(Object.keys(store.data.phones).length); }
  catch (e) { console.error('Statistiques :', e.message); } // jamais au détriment des alertes
};

async function alertLoop() {
  for (;;) {
    saveStats();
    await realtime.follow();
    if (ready) await checkAlerts().then(() => { health.loop = Date.now(); }, (e) => console.error('Vérification des alertes :', e));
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

// --- API -----------------------------------------------------------------------------------------

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function body(req) {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON attendu');
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 50_000) throw new HttpError(413, 'Requête trop longue'); }
  try { return JSON.parse(raw); } catch { throw new HttpError(400, 'JSON invalide'); }
}

/** Un téléphone n'est connu que par un secret qu'il a tiré au hasard ; seule son empreinte est gardée. */
function phoneOf(req) {
  const secret = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1];
  if (!secret) throw new HttpError(401, 'Téléphone non identifié');
  return hashOf(secret);
}

/** Freine l'inscription en masse de faux téléphones. Les adresses restent en mémoire, une heure au plus. */
const NEW_PER_HOUR = 20; // large : un opérateur mobile partage une adresse entre plusieurs abonnés
let newcomers = new Map(), hour = 0;
function limitNew(req) {
  const now = Math.floor(Date.now() / 3600_000);
  if (now !== hour) { newcomers = new Map(); hour = now; }
  const ip = req.headers['cf-connecting-ip']; // posé par Cloudflare ; absent en accès direct (LAN, VPN)
  if (!ip) return;
  const who = networkOf(ip), n = (newcomers.get(who) ?? 0) + 1;
  if (n > NEW_PER_HOUR) throw new HttpError(429, 'Trop de nouveaux téléphones depuis cette connexion, réessaie dans une heure');
  newcomers.set(who, n);
}

/** Les deux moitiés d'un trajet qui change à `uic`. */
const legsOf = (from, uic, to) => ({ uic, first: timetable.routes(from, uic).direct, second: timetable.routes(uic, to).direct });

async function getBoard(from, to, change, via) {
  if (![from, to, via || '00000000'].every((s) => /^\d{8}$/.test(s)) || from === to || via === from || via === to) throw new HttpError(400, 'Gares invalides');
  if (!/^\d{1,2}$/.test(change)) throw new HttpError(400, 'Temps de correspondance invalide');
  const [rt, voies] = await Promise.all([realtime.get(), platforms.get()]);
  return board(timetable.routes(from, to), { ...rt, platforms: voies }, from, to, Date.now(), +change, via && legsOf(from, via, to));
}

const NO_RT = { fresh: false, alerts: new Map(), updates: new Map() };

/** Trains d'un jour de semaine ordinaire, pour choisir son favori. Avec un changement seulement si `change` est donné. */
function getTrains(from, to, change) {
  if (!timetable.stations.has(from) || !timetable.stations.has(to) || from === to) throw new HttpError(400, 'Gares invalides');
  if (change && !/^\d{1,2}$/.test(change)) throw new HttpError(400, 'Temps de correspondance invalide');
  const { direct, vias } = timetable.routes(from, to), now = Date.now(), today = dayOf(now);
  let trains = [];
  for (let i = 0; i < 14; i++) {
    const day = addDays(today, i);
    if (weekday(day) > 4) continue;
    const list = dayList({ direct, vias: change ? vias : [] }, NO_RT, from, to, day, now, +change).map((t) => ({ ...t, start: epoch(day, 0) }));
    if (list.length > trains.length) trains = list;
  }
  return trains.sort((a, b) => a.dep - b.dep).map((t) => {
    const min = (ms) => Math.floor((ms - t.start) / MIN) % 1440, dep = min(t.plan), arr = min(t.planArr);
    const via = t.via && { uic: t.uic, name: t.via.name, min: min(t.via.planDep), arr: hhmm(t.via.planArr), dep: hhmm(t.via.planDep), wait: Math.round((t.via.planDep - t.via.planArr) / MIN) };
    return { min: dep, dep: minutesToHhmm(dep), arr: minutesToHhmm(arr), arrMin: arr, num: t.num, mode: t.mode, ...(via && { via }) };
  });
}

async function api(req, url) {
  if (req.method === 'GET' && url.pathname === '/api/legal') return legal;
  if (req.method === 'POST' && url.pathname === '/api/count') {
    let names;
    try { names = cleanCounts(await body(req)); } catch (e) { throw e.status ? e : new HttpError(400, e.message); }
    for (const name of names) stats.add(name);
    return {};
  }
  if (!ready) throw new HttpError(503, 'Chargement des horaires SNCF, encore quelques secondes');
  const q = (name) => url.searchParams.get(name) || '';
  switch (`${req.method} ${url.pathname}`) {
    case 'GET /api/key': return { vapid: vapidDetails.publicKey };
    case 'GET /api/stations': return timetable.search(q('q').slice(0, 60));
    case 'GET /api/trains': return getTrains(q('from'), q('to'), q('change'));
    case 'GET /api/board': return getBoard(q('from'), q('to'), q('change') || String(CHANGE), q('via'));
    case 'PUT /api/watch': {
      const id = phoneOf(req), input = await body(req);
      let sub, trains;
      try { sub = cleanSub(input?.sub); trains = cleanTrains(input?.trains); } catch (e) { throw new HttpError(400, e.message); }
      if (!store.knows(id, sub)) limitNew(req);
      if (!store.put(id, sub, trains)) throw new HttpError(503, 'Ce serveur suit déjà trop de téléphones');
      return {};
    }
    case 'DELETE /api/watch': store.remove(phoneOf(req)); return {};
    case 'POST /api/watch/seen': store.touch(phoneOf(req)); return {}; // une notification s'est affichée : le téléphone est toujours là
    case 'POST /api/watch/test': {
      const id = phoneOf(req);
      if (!store.data.phones[id]) throw new HttpError(404, 'Aucune notification n’est activée');
      if (!await push(id, { event: 'test' })) throw new HttpError(502, 'Le service de notification a refusé l’envoi');
      return {};
    }
  }
  throw new HttpError(404, 'Introuvable');
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

/** Fichiers de l'appli, lus et compressés une fois au démarrage. */
const files = new Map();
for (const name of fs.readdirSync(PUBLIC, { recursive: true })) {
  const type = TYPES[path.extname(name)];
  if (!type) continue;
  const raw = fs.readFileSync(path.join(PUBLIC, name)), zip = /png|woff2/.test(type) ? null : zlib.gzipSync(raw, { level: 9 });
  const etag = `"${crypto.createHash('sha256').update(raw).digest('base64url').slice(0, 16)}"`;
  files.set('/' + name.replaceAll(path.sep, '/'), { raw, zip, headers: { 'Content-Type': type, 'Cache-Control': 'no-cache', ETag: etag, ...(zip && { Vary: 'Accept-Encoding' }) } });
}
files.set('/', files.get('/index.html'));

function serveFile(req, res, pathname) {
  const f = files.get(pathname);
  if (!f) throw new HttpError(404, 'Introuvable');
  // Un proxy qui recompresse rend l'ETag « faible » (W/) : même contenu pour nous.
  if ((req.headers['if-none-match'] || '').replace('W/', '') === f.headers.ETag) { res.writeHead(304, f.headers); return res.end(); }
  const zip = f.zip && acceptsGzip(req);
  res.writeHead(200, { ...f.headers, ...(zip && { 'Content-Encoding': 'gzip' }) });
  res.end(zip ? f.zip : f.raw);
}

const acceptsGzip = (req) => /\bgzip\b/.test(req.headers['accept-encoding']);
const gzip = promisify(zlib.gzip);

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Strict-Transport-Security', 'max-age=15552000'); // ignoré par le navigateur en http
  try {
    if (!URL.canParse(req.url, 'http://localhost')) throw new HttpError(400, 'Adresse invalide');
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') { res.writeHead(ready ? 200 : 503); return res.end(ready ? 'ok' : 'chargement'); }
    if (url.pathname === '/status') {
      const list = problems({ ...health, timetable: timetable.at, realtime: realtime.at }, Date.now());
      res.writeHead(list.length ? 503 : 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(list.join('\n') || 'ok');
    }
    if (!url.pathname.startsWith('/api/')) return serveFile(req, res, url.pathname);
    const json = JSON.stringify(await api(req, url)), zip = json.length > 2000 && acceptsGzip(req);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(zip && { 'Content-Encoding': 'gzip' }) });
    res.end(zip ? await gzip(json) : json);
  } catch (e) {
    if (!e.status) console.error(e);
    res.writeHead(e.status || 500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: e.status ? e.message : 'Erreur du serveur' }));
  }
});

server.listen(PORT, HOST, () => console.log(`TERaleur écoute sur http://${HOST}:${PORT}`));

// Statistiques : sur un port à part, jamais publié sur Internet. L'adresse publique n'y mène pas.
if (process.env.STATS_PORT) {
  http.createServer((req, res) => {
    // Une requête passée par Cloudflare n'a rien à faire ici : le tunnel serait mal réglé.
    if (req.headers['cf-connecting-ip'] || req.method !== 'GET' || req.url !== '/') { res.writeHead(404); return res.end(); }
    try {
      saveStats();
      const html = statsPage(stats.read());
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" });
      res.end(html);
    } catch (e) { console.error('Statistiques :', e); res.writeHead(500); res.end(); }
  }).listen(+process.env.STATS_PORT, HOST, () => console.log(`Statistiques sur http://${HOST}:${process.env.STATS_PORT}`));
}

// Les écritures sont synchrones : on peut s'arrêter tout de suite.
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { saveStats(); process.exit(0); });
timetableLoop();
alertLoop();
