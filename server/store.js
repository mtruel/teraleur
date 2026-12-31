// État du serveur dans une base SQLite : clés d'envoi, et pour chaque téléphone l'abonnement push,
// les trains à surveiller et les alertes déjà envoyées. Ni compte, ni nom, ni temps de trajet.
// La même base contient les totaux de server/stats.js.
// Tout est lu en mémoire au démarrage ; ensuite, chaque changement n'écrit que la ligne du téléphone concerné.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as webpush from 'web-push';
import { CHANGE } from '../public/trips.js';

export const DB_FILE = 'teraleur.db';
const MAX_PHONES = 500;
const IDLE_DAYS = 90; // un téléphone qui n'a ni ouvert l'appli ni affiché de notification depuis est oublié
const SILENT_DAYS = 7; // serveur plein : un téléphone muet depuis plus longtemps cède sa place

export const hashOf = (secret) => crypto.createHash('sha256').update(secret).digest('hex');

export class Store {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, DB_FILE);
    fs.closeSync(fs.openSync(file, 'a', 0o600)); // SQLite la créerait lisible par tous
    // `timeout` : une sauvegarde en cours fait patienter l'écriture au lieu de la faire échouer.
    this.db = new DatabaseSync(file, { timeout: 5000 });
    this.db.exec(`PRAGMA secure_delete = ON; -- un téléphone effacé l'est aussi dans le fichier
      CREATE TABLE IF NOT EXISTS vapid (publicKey TEXT NOT NULL, privateKey TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS phones (id TEXT PRIMARY KEY, sub TEXT NOT NULL, trains TEXT NOT NULL, sent TEXT NOT NULL, seen INTEGER NOT NULL) WITHOUT ROWID;`);
    this.upsert = this.db.prepare('INSERT OR REPLACE INTO phones (id, sub, trains, sent, seen) VALUES (?, ?, ?, ?, ?)');
    this.erase = this.db.prepare('DELETE FROM phones WHERE id = ?');
    const readKeys = () => this.db.prepare('SELECT publicKey, privateKey FROM vapid').get();
    if (!readKeys()) this.init(path.join(dir, 'state.json'));
    const phones = this.db.prepare('SELECT * FROM phones').all()
      .map(({ id, sub, trains, sent, seen }) => [id, { sub: JSON.parse(sub), trains: JSON.parse(trains), sent: JSON.parse(sent), seen }]);
    this.data = { vapid: { ...readKeys() }, phones: Object.fromEntries(phones) };
  }

  /** Base neuve : reprend l'ancien fichier JSON s'il existe, en une seule transaction, puis le supprime. */
  init(json) {
    const old = fs.existsSync(json) ? JSON.parse(fs.readFileSync(json, 'utf8')) : {};
    const { publicKey, privateKey } = old.vapid ?? webpush.generateVAPIDKeys();
    this.db.exec('BEGIN');
    this.db.prepare('INSERT INTO vapid VALUES (?, ?)').run(publicKey, privateKey);
    for (const [id, phone] of Object.entries(old.phones ?? fromV0(old))) this.write(id, phone);
    this.db.exec('COMMIT');
    fs.rmSync(json, { force: true });
  }

  write(id, { sub, trains, sent, seen }) {
    this.upsert.run(id, JSON.stringify(sub), JSON.stringify(trains), JSON.stringify(sent), seen);
  }

  /** Enregistre ce qui a changé pour ce téléphone. */
  save(id) { this.write(id, this.data.phones[id]); }

  /** Ce téléphone, ou le même appareil sous un autre secret, est-il déjà inscrit ? */
  knows(id, sub) {
    return !!this.data.phones[id] || Object.values(this.data.phones).some((p) => p.sub.endpoint === sub.endpoint);
  }

  /** Note que ce téléphone est toujours là. Au jour près : inutile d'écrire sur la carte SD à chaque fois. */
  touch(id, now = Date.now()) {
    const phone = this.data.phones[id];
    if (!phone || now - phone.seen < 86_400_000) return;
    phone.seen = now;
    this.save(id);
  }

  /** Enregistre un téléphone, ou met à jour ses trains sans oublier ce qui lui a déjà été signalé. */
  put(id, sub, trains, now = Date.now()) {
    const { phones } = this.data, known = phones[id];
    if (known && JSON.stringify([known.sub, known.trains]) === JSON.stringify([sub, trains])) { this.touch(id, now); return true; }
    // Même appareil sous un autre secret (données effacées, ou version précédente de l'appli) : on le remplace.
    const same = Object.keys(phones).find((k) => phones[k].sub.endpoint === sub.endpoint);
    const sent = (phones[id] ?? phones[same])?.sent ?? {};
    if (!phones[id] && !same && Object.keys(phones).length >= MAX_PHONES && !this.makeRoom(now)) return false;
    phones[id] = { sub, trains, sent, seen: now };
    this.save(id);
    if (same && same !== id) this.remove(same); // après l'ajout : une coupure entre les deux ne perd rien
    return true;
  }

  /** Une appli utilisée se signale chaque jour ou presque : on oublie la plus silencieuse, si elle l'est depuis assez longtemps. */
  makeRoom(now) {
    const [id, { seen }] = Object.entries(this.data.phones).reduce((a, b) => (b[1].seen < a[1].seen ? b : a));
    if (now - seen <= SILENT_DAYS * 86_400_000) return false;
    this.remove(id);
    return true;
  }

  remove(id) {
    if (!this.data.phones[id]) return;
    delete this.data.phones[id];
    this.erase.run(id);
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

const MAX_TRAINS = 4; // l'appli en envoie deux : l'aller et le retour

/** Ne garde que les champs utiles à la surveillance, et lève une erreur lisible sinon. */
export function cleanTrains(input) {
  if (!Array.isArray(input) || !input.length || input.length > MAX_TRAINS) throw new Error('Trajets invalides');
  const ids = new Set();
  return input.map((t) => {
    if (typeof t?.id !== 'string' || !/^[a-z0-9-]{1,20}$/.test(t.id) || ids.has(t.id)) throw new Error('Identifiant de trajet invalide');
    ids.add(t.id);
    const n = t.notif ?? {};
    if (![t.from, t.to].every((s) => typeof s === 'string' && /^\d{8}$/.test(s)) || t.from === t.to) throw new Error('Gares invalides');
    if (!Array.isArray(n.days) || n.days.length !== 7) throw new Error('Jours invalides');
    if (n.pauseUntil && (typeof n.pauseUntil !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(n.pauseUntil))) throw new Error('Date de pause invalide');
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
const PUSH_HOSTS = /^(fcm\.googleapis\.com|jmt17\.google\.com|([\w-]+\.)*(push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com))$/;

export function cleanSub(s) {
  let url;
  try { url = new URL(s.endpoint); } catch { throw new Error('Abonnement invalide'); }
  // Tailles fixées par la norme (RFC 8291) : une clé mal formée ferait échouer chaque envoi.
  const key = (k, bytes) => typeof k === 'string' && k.length < 200 && Buffer.from(k, 'base64url').length === bytes;
  if (typeof s.endpoint !== 'string' || s.endpoint.length > 1000 || url.protocol !== 'https:' || url.port || url.username || !PUSH_HOSTS.test(url.hostname) || !key(s.keys?.p256dh, 65) || !key(s.keys?.auth, 16)) throw new Error('Abonnement invalide');
  return { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}
