// Calcul de ce qu'on affiche pour un trajet : état du train favori, liste des trains, meilleur choix.
import { MIN, addDays, dayLabel, dayOf, epoch, hhmm, weekday } from './time.js';
import { numOf, readAlerts } from './realtime.js';

export const MARGIN = 4;          // minutes gardées sur le quai
const FAV_TOLERANCE = 5 * MIN;    // un horaire décalé de quelques minutes reste « ton train »
const AFTER = 60 * MIN;           // on garde le trajet du jour affiché 1 h après le départ
const WINDOW = [-75 * MIN, 120 * MIN];

/** Tous les trains du jour `day`, avec temps réel. */
export function dayTrains(direct, rt, { from, to }, day, now) {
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
      const u = rt.fresh ? rt.updates.get(`${t.id}|${service}`) : null;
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
    out.push({ num: numOf(u.id) ?? '', mode: 'train', plan: a.dep, planArr: b.arr, dep: a.dep, arr: b.arr, delay: 0, cancelled: false, live: true, cause: null });
  }
  return out;
}

const stateOf = (f) => (f.cancelled ? 'bad' : f.delay > 0 ? 'warn' : f.live ? 'ok' : 'plan');

/** Vue complète d'un trajet pour un jour donné. */
export function tripDay(trip, direct, rt, day, now) {
  const target = epoch(day, trip.fav * 60);
  const list = dayTrains(direct, rt, { from: trip.from.uic, to: trip.to.uic }, day, now);

  let fav = null;
  for (const t of list) {
    const gap = Math.abs(t.plan - target);
    if (gap <= FAV_TOLERANCE && (!fav || gap < Math.abs(fav.plan - target))) fav = t;
  }
  if (!fav) {
    // Pas de train à cette heure ce jour-là (jour férié, travaux, grève intégrée au plan).
    const ride = list.length ? Math.min(...list.map((t) => t.planArr - t.plan)) : 0;
    fav = { num: '', mode: 'train', plan: target, planArr: target + ride, dep: target, arr: target + ride, delay: 0, cancelled: true, absent: true, live: false, cause: null };
    list.push(fav);
  }
  for (const t of list) {
    t.fav = t === fav;
    t.leave = t.dep - (trip.before.min + MARGIN) * MIN;
    t.door = t.arr + trip.after.min * MIN;
    t.gone = !t.cancelled && t.dep <= now;
    t.late = !t.cancelled && !t.gone && t.leave < now;
  }
  list.sort((a, b) => a.dep - b.dep);

  // Meilleur choix : parmi les trains encore attrapables, celui qui arrive au plus près de l'heure habituelle.
  const near = list.filter((t) => t.plan >= fav.plan + WINDOW[0] && t.plan <= fav.plan + WINDOW[1]);
  let best = null;
  for (const t of near) {
    if (t.cancelled || t.gone || t.late) continue;
    if (!best || Math.abs(t.arr - fav.planArr) < Math.abs(best.arr - fav.planArr)) best = t;
  }
  return { day, fav, best, trains: near, state: stateOf(fav) };
}

/** Prochaine occurrence d'un trajet : aujourd'hui tant que ça sert, sinon le prochain jour coché. */
export function currentView(trip, direct, rt, now) {
  const today = dayOf(now);
  const active = trip.notif.days.some(Boolean) ? trip.notif.days : Array(7).fill(true);
  for (let i = 0; i < 8; i++) {
    const day = addDays(today, i);
    if (!active[weekday(day)]) continue;
    const v = tripDay(trip, direct, rt, day, now);
    if (i === 0 && now >= v.fav.dep + AFTER) continue;
    return v;
  }
  return null;
}

const trainJson = (t) => ({
  num: t.num, mode: t.mode, plan: hhmm(t.plan), planArr: hhmm(t.planArr), dep: hhmm(t.dep), arr: hhmm(t.arr),
  leave: hhmm(t.leave), door: hhmm(t.door), planLeave: hhmm(t.leave - (t.dep - t.plan)), delay: t.delay,
  cancelled: t.cancelled, absent: !!t.absent, live: t.live, cause: t.cause, fav: t.fav, gone: t.gone, late: t.late,
});

export function viewJson(v, now) {
  if (!v) return null;
  const { fav, best } = v;
  return {
    day: v.day, dayLabel: dayLabel(v.day, dayOf(now)), state: v.state, sort: fav.dep, gone: fav.gone,
    fav: trainJson(fav), best: best && trainJson(best),
    faster: !!best && best !== fav && (fav.cancelled || best.arr < fav.arr),
    trains: v.trains.map((t) => ({ ...trainJson(t), best: t === best && t !== fav })),
  };
}
