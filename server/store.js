// État du serveur dans un seul fichier JSON : clés d'envoi, et pour chaque téléphone l'abonnement push,
// les trains à surveiller et les alertes déjà envoyées. Ni compte, ni nom, ni temps de trajet.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as webpush from 'web-push';
import { CHANGE } from '../public/trips.js';

const MAX_PHONES = 500;
const IDLE_DAYS = 90; // un téléphone qui n'a ni ouvert l'appli ni affiché de notification depuis est oublié

export const hashOf = (secret) => crypto.createHash('sha256').update(secret).digest('hex');

export class Store {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'state.json');
    const old = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {};
    this.data = { vapid: old.vapid ?? webpush.generateVAPIDKeys(), phones: old.phones ?? fromV0(old) };
    this.save();
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /** Ce téléphone, ou le même appareil sous un autre secret, est-il déjà inscrit ? */
  knows(id, sub) {
    return !!this.data.phones[id] || Object.values(this.data.phones).some((p) => p.sub.endpoint === sub.endpoint);
  }

  /** Note que ce téléphone est toujours là. Au jour près : inutile d'écrire sur la carte SD à chaque fois. */
  touch(phone, now = Date.now()) {
    if (now - phone.seen < 86_400_000) return;
    phone.seen = now;
    this.save();
  }

  /** Enregistre un téléphone, ou met à jour ses trains sans oublier ce qui lui a déjà été signalé. */
  put(id, sub, trains, now = Date.now()) {
    const { phones } = this.data, known = phones[id];
    if (known && JSON.stringify([known.sub, known.trains]) === JSON.stringify([sub, trains])) { this.touch(known, now); return true; }
    // Même appareil sous un autre secret (données effacées, ou version précédente de l'appli) : on le remplace.
    const same = Object.keys(phones).find((k) => phones[k].sub.endpoint === sub.endpoint);
    const sent = (phones[id] ?? phones[same])?.sent ?? {};
    if (same && same !== id) delete phones[same];
    if (!phones[id] && Object.keys(phones).length >= MAX_PHONES) return false;
    phones[id] = { sub, trains, sent, seen: now };
    this.save();
    return true;
  }

  remove(id) {
    if (!this.data.phones[id]) return;
    delete this.data.phones[id];
    this.save();
  }

  purge(now = Date.now()) {
    for (const [id, p] of Object.entries(this.data.phones)) if (now - p.seen > IDLE_DAYS * 86_400_000) this.remove(id);
  }
}

/**
 * La v0 gardait ici toute la configuration. On n'en retient que les trains à surveiller, plus le temps
 * jusqu'à la gare (`walk`) pour continuer à prévenir : l'ancienne appli attend un texte tout prêt.
 * Cette entrée est remplacée dès que le téléphone ouvre la nouvelle version.
 */
function fromV0({ config, subs = [], sent = {} }) {
  if (!config) return {};
  const trains = config.trips.map((t) => ({ id: t.id, from: t.from.uic, to: t.to.uic, fav: t.fav, notif: t.notif, walk: t.before.min }));
  return Object.fromEntries(subs.map((sub) => [hashOf(sub.endpoint), { sub, trains, sent: { ...sent }, seen: Date.now() }]));
}

const int = (v, lo, hi, what) => {
  if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${what} invalide`);
  return v;
};

/** Ne garde que les champs utiles à la surveillance, et lève une erreur lisible sinon. */
export function cleanTrains(input) {
  if (!Array.isArray(input) || !input.length || input.length > 10) throw new Error('Trajets invalides');
  const ids = new Set();
  return input.map((t) => {
    if (!/^[a-z0-9-]{1,20}$/.test(t?.id) || ids.has(t.id)) throw new Error('Identifiant de trajet invalide');
    ids.add(t.id);
    const n = t.notif ?? {};
    if (![t.from, t.to].every((s) => typeof s === 'string' && /^\d{8}$/.test(s)) || t.from === t.to) throw new Error('Gares invalides');
    if (!Array.isArray(n.days) || n.days.length !== 7) throw new Error('Jours invalides');
    if (n.pauseUntil && !/^\d{4}-\d\d-\d\d$/.test(n.pauseUntil)) throw new Error('Date de pause invalide');
    if (t.via && (!/^\d{8}$/.test(t.via.uic) || typeof t.via.uic !== 'string' || [t.from, t.to].includes(t.via.uic))) throw new Error('Gare de correspondance invalide');
    return {
      id: t.id, from: t.from, to: t.to, fav: int(t.fav, 0, 1439, 'Horaire'), ...(t.via && { via: { uic: t.via.uic, dep: int(t.via.dep, 0, 1439, 'Horaire') } }), change: int(t.change ?? CHANGE, 1, 45, 'Temps de correspondance'),
      notif: {
        before: !!n.before, ontime: !!n.ontime, veille: !!n.veille, lead: int(n.lead, 15, 180, 'Délai'),
        days: n.days.map(Boolean), pauseUntil: n.pauseUntil || null,
      },
    };
  });
}

// Le serveur écrit à l'adresse donnée par le téléphone : on n'accepte que les services push des navigateurs.
const PUSH_HOSTS = /(^|\.)(googleapis\.com|google\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;

export function cleanSub(s) {
  let url;
  try { url = new URL(s.endpoint); } catch { throw new Error('Abonnement invalide'); }
  const key = (k) => typeof k === 'string' && k.length < 200 && k;
  if (url.protocol !== 'https:' || url.port || !PUSH_HOSTS.test(url.hostname) || s.endpoint.length > 1000 || !key(s.keys?.p256dh) || !key(s.keys?.auth)) throw new Error('Abonnement invalide');
  return { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}
