// Temps réel SNCF (GTFS-RT, toute la France) : retards et suppressions, plus les messages d'info trafic.
import bindings from 'gtfs-realtime-bindings';
import { uicOf } from './gtfs.js';
import { MIN, addDays, dayOf } from '../public/time.js';

const { FeedMessage } = bindings.transit_realtime;
const BASE = 'https://proxy.transport.data.gouv.fr/resource/';
export const TRIP_UPDATES_URL = BASE + 'sncf-gtfs-rt-trip-updates';
export const ALERTS_URL = BASE + 'sncf-gtfs-rt-service-alerts';

const TRIP = { ADDED: 1, CANCELED: 3, DELETED: 7 };
const SKIPPED = 1;
const CACHE = MIN;        // au plus un appel par minute, quel que soit le nombre d'écrans ouverts
const FOLLOW = 5 * MIN;   // relevé de fond, écran fermé
const MAX_AGE = 10 * MIN; // au-delà, on n'affirme plus rien sur l'état des trains

export const numOf = (tripId) => /^OCESN(\d+)/.exec(tripId || '')?.[1] ?? null;
/**
 * Un train un jour donné, pour rapprocher horaires et temps réel. L'identifiant SNCF finit par une date de fin
 * qui n'est pas toujours la même des deux côtés : on l'ignore, sinon un retard passerait inaperçu.
 */
export const runKey = (tripId, service) => `${tripId.replace(/:\d{8}$/, '')}|${service}`;
const ms = (ev) => (ev?.time ? Number(ev.time) * 1000 : null);

export function decodeTrips(buf) {
  const feed = FeedMessage.decode(buf);
  const updates = new Map();
  for (const { tripUpdate: u } of feed.entity) {
    if (!u) continue;
    const rel = u.trip.scheduleRelationship;
    const cancelled = rel === TRIP.CANCELED || rel === TRIP.DELETED;
    updates.set(runKey(u.trip.tripId, u.trip.startDate), {
      id: u.trip.tripId, date: u.trip.startDate,
      added: rel === TRIP.ADDED, cancelled,
      upset: cancelled || u.stopTimeUpdate.some((s) => s.scheduleRelationship === SKIPPED || s.departure?.delay >= 60 || s.arrival?.delay >= 60),
      stops: u.stopTimeUpdate.map((s) => ({
        uic: uicOf(s.stopId), dep: ms(s.departure), arr: ms(s.arrival), skipped: s.scheduleRelationship === SKIPPED,
      })),
    });
  }
  return { updates, at: Number(feed.header.timestamp) * 1000 };
}

const ENTITIES = { nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
const plain = (html) => html.replace(/<[^>]*>/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&(\w+);/g, (m, n) => ENTITIES[n] ?? m).replace(/\s+/g, ' ').trim();
const french = (t) => plain((t?.translation.find((x) => x.language === 'fr') ?? t?.translation[0])?.text ?? '');

export function decodeAlerts(buf) {
  const byNum = new Map();
  for (const { alert: a } of FeedMessage.decode(buf).entity) {
    if (!a) continue;
    const item = { header: french(a.headerText), text: french(a.descriptionText) };
    for (const num of new Set(a.informedEntity.map((i) => numOf(i.trip?.tripId)))) {
      if (!num) continue;
      if (!byNum.has(num)) byNum.set(num, []);
      byNum.get(num).push(item);
    }
  }
  return byNum;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Ce que l'info trafic dit d'un train un jour donné.
 * Les TER annoncent « <cause> : Votre TER du 31/12 sera supprimé », parfois dès la veille.
 */
export function readAlerts(alerts, date, isToday) {
  const ddmm = `${date.slice(6, 8)}/${date.slice(4, 6)}`;
  const out = { cancelled: false, cause: null };
  for (const { header, text } of alerts ?? []) {
    const m = /^(.*?)\s*:\s*Votre (?:TER|train) du (\d\d\/\d\d)\s+(.*)$/i.exec(header);
    if (m) {
      if (m[2] !== ddmm) continue;
      if (/supprim/i.test(m[3]) && !/partiel/i.test(m[3])) out.cancelled = true;
      if (m[1]) out.cause = m[1];
    } else if (isToday && !out.cause) {
      const c = /Cause\s*:\s*([^.]+)/i.exec(text);
      if (c) out.cause = c[1].trim();
    }
  }
  if (out.cause) out.cause = cap(out.cause.length > 70 ? out.cause.slice(0, 69).trimEnd() + '…' : out.cause);
  return out;
}

/**
 * La SNCF retire un train du flux une fois passé. On garde dans `past` le dernier état de ceux qui étaient
 * en retard ou supprimés, aujourd'hui et la veille ; les autres n'ont rien à raconter.
 */
export function remember(past, before, after, now) {
  for (const [key, u] of before) if (u.upset && !after.has(key)) past.set(key, u);
  const limit = addDays(dayOf(now), -1);
  for (const [key, u] of past) if (u.date < limit) past.delete(key);
}

export class Realtime {
  #data = { updates: new Map(), past: new Map(), alerts: new Map(), at: 0 };
  #checked = 0;
  #pending = null;

  /** Heure (ms) du dernier relevé reçu, donnée par la SNCF. */
  get at() { return this.#data.at; }

  async #fetch(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async #trips() {
    const next = decodeTrips(await this.#fetch(TRIP_UPDATES_URL));
    if (next.at < this.#data.at) return; // réponse plus ancienne, arrivée après
    remember(this.#data.past, this.#data.updates, next.updates, Date.now());
    Object.assign(this.#data, next);
  }

  /** À appeler de temps en temps, même sans écran ouvert, pour ne pas manquer un train avant sa sortie du flux. */
  async follow() {
    if (Date.now() - this.#data.at > FOLLOW) await this.#trips().catch((e) => console.warn('Temps réel indisponible :', e.message));
  }

  async #refresh() {
    const [trips, alerts] = await Promise.allSettled([
      this.#trips(), this.#fetch(ALERTS_URL).then(decodeAlerts),
    ]);
    if (trips.status === 'rejected') console.warn('Temps réel indisponible :', trips.reason.message);
    if (alerts.status === 'fulfilled') this.#data.alerts = alerts.value;
    else console.warn('Info trafic indisponible :', alerts.reason.message);
    this.#checked = Date.now();
  }

  /** {updates, past, alerts, at, fresh}. Ne lève jamais : `fresh` est faux si le flux ne répond plus. */
  async get() {
    if (Date.now() - this.#checked > CACHE) {
      this.#pending ??= this.#refresh().finally(() => { this.#pending = null; });
      await this.#pending;
    }
    return { ...this.#data, fresh: Date.now() - this.#data.at < MAX_AGE };
  }
}
