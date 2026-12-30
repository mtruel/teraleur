// Trains entre deux gares, directs ou avec un changement, horaires et temps réel réunis. Rien ici ne dépend de la personne.
import { MIN, addDays, dayOf, epoch, hhmm } from '../public/time.js';
import { CHANGE, connect, join } from '../public/trips.js';
import { platformKey } from './platforms.js';
import { numOf, readAlerts, runKey } from './realtime.js';

const MAX_WAIT = 45; // minutes d'attente au plus entre les deux trains
const GAIN = 5;      // un changement doit faire arriver au moins 5 min plus tôt qu'un direct
const DAYS = 8; // aujourd'hui et les 7 jours suivants : assez pour trouver le prochain jour coché

/** Voie du train dans cette gare, si elle est annoncée. `rt.platforms` manque pour les notifications, qui n'en parlent pas. */
const platformOf = (rt, num, service, uic) => rt.platforms?.get(platformKey(num, service, uic));

/** Les trains de `direct` le jour `day`, avec temps réel. */
export function dayTrains(direct, rt, from, to, day, now) {
  const today = dayOf(now), out = [];
  // Un départ après minuit appartient au service de la veille (heure GTFS ≥ 24:00).
  for (const [service, late] of [[addDays(day, -1), true], [day, false]]) {
    for (const t of direct) {
      if (!t.dates.has(service) || (t.dep >= 86400) !== late) continue;
      const tr = {
        num: t.num, mode: t.mode, plan: epoch(service, t.dep), planArr: epoch(service, t.arr),
        delay: 0, cancelled: false, live: false, cause: null,
      };
      tr.dep = tr.plan; tr.arr = tr.planArr;
      const info = readAlerts(rt.alerts.get(t.num), day, day === today);
      const key = runKey(t.id, service);
      const u = (rt.fresh && rt.updates.get(key)) || (tr.plan <= now && rt.past?.get(key)); // passé : dernier état connu
      if (u) {
        const a = u.stops.find((s) => s.uic === from), b = u.stops.findLast((s) => s.uic === to);
        tr.live = true;
        tr.cancelled = u.cancelled || !!a?.skipped || !!b?.skipped;
        if (a?.dep) tr.dep = a.dep;
        if (b?.arr) tr.arr = b.arr;
        tr.delay = Math.max(0, Math.round((tr.dep - tr.plan) / MIN));
      } else if (info.cancelled) tr.cancelled = true;
      if (tr.cancelled) { tr.dep = tr.plan; tr.arr = tr.planArr; tr.delay = 0; }
      if (tr.cancelled || tr.delay) tr.cause = info.cause;
      if (!tr.cancelled && t.mode === 'train') {
        tr.track = platformOf(rt, t.num, service, from);
        tr.arrTrack = platformOf(rt, t.num, service, to);
      }
      out.push(tr);
    }
  }
  // Trains ajoutés le jour même, absents des horaires théoriques.
  if (rt.fresh) for (const u of rt.updates.values()) {
    if (!u.added || u.cancelled) continue;
    const i = u.stops.findIndex((s) => s.uic === from && !s.skipped && s.dep);
    const b = i < 0 ? null : u.stops.slice(i + 1).find((s) => s.uic === to && !s.skipped && s.arr);
    const a = u.stops[i];
    if (!b || dayOf(a.dep) !== day) continue;
    const num = numOf(u.id) ?? '';
    out.push({ num, track: platformOf(rt, num, u.date, from), arrTrack: platformOf(rt, num, u.date, to), mode: 'train', plan: a.dep, planArr: b.arr, dep: a.dep, arr: b.arr, delay: 0, cancelled: false, live: true, cause: null });
  }
  return out;
}

/**
 * Trajets avec un changement qui valent la peine. Seules les heures réelles comptent : un premier train
 * en retard peut casser une correspondance, un second en retard peut la sauver.
 */
function dayChanges(vias, direct, rt, from, to, day, now, change) {
  const all = [];
  for (const { uic, name, first, second } of vias) {
    const next = dayTrains(second, rt, uic, to, day, now);
    for (const f of dayTrains(first, rt, from, uic, day, now)) {
      if (f.cancelled) continue;
      const s = connect(f, next, change, MAX_WAIT);
      if (s) all.push({ ...join(f, s, name), uic });
    }
  }
  // Partir plus tôt pour arriver plus tard, ou à peine plus tôt qu'un direct, ne sert à rien.
  const running = direct.filter((t) => !t.cancelled);
  let earliest = Infinity;
  return all.sort((p, q) => q.dep - p.dep || p.arr - q.arr).filter((c) => {
    if (c.arr >= earliest || running.some((t) => t.dep >= c.dep && t.arr < c.arr + GAIN * MIN)) return false;
    earliest = c.arr;
    return true;
  });
}

/** Tout ce qui permet de faire le trajet le jour `day`. `routes` : voir Timetable.routes. `change` : minutes pour changer. */
export function dayList({ direct, vias }, rt, from, to, day, now, change = CHANGE) {
  const trains = dayTrains(direct, rt, from, to, day, now);
  return [...trains, ...dayChanges(vias, trains, rt, from, to, day, now, change)];
}

/** Tous les trains vers et depuis une gare de changement, pour suivre un trajet habituel qui y passe. `legs` : {uic, first, second}. */
export const dayLegs = ({ uic, first, second }, rt, from, to, day, now) => ({
  first: dayTrains(first, rt, from, uic, day, now), second: dayTrains(second, rt, uic, to, day, now),
});

/** Tous les trains des prochains jours : c'est le téléphone qui choisit ce qu'il en montre. `legs` : voir dayLegs. */
export function board(routes, rt, from, to, now, change, legs) {
  const today = dayOf(now);
  const first = +hhmm(now).slice(0, 2) < 6 ? -1 : 0; // la nuit, un train de la veille très en retard peut encore passer
  const each = (f) => Object.fromEntries(Array.from({ length: DAYS - first }, (_, i) => addDays(today, i + first)).map((day) => [day, f(day)]));
  const days = each((day) => dayList(routes, rt, from, to, day, now, change));
  return { days, ...(legs && { legs: each((day) => dayLegs(legs, rt, from, to, day, now)) }), updatedAt: rt.at || null, fresh: rt.fresh };
}
