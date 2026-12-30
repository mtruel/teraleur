// Partagé entre le serveur (état du train favori) et l'appli (tout le reste).
// Le temps de trajet jusqu'à la gare n'est connu que du téléphone : seuls tripDay et pickBest s'en servent.
import { MIN, addDays, dayLabel, dayOf, epoch, hhmm, weekday } from './time.js';

export const MARGIN = 4;          // minutes gardées sur le quai
export const CHANGE = 3;          // minutes qu'il faut au moins pour changer de train, sauf réglage contraire
const FAV_TOLERANCE = 5 * MIN;    // un horaire décalé de quelques minutes reste « ton train »
const AFTER = 60 * MIN;           // on garde le trajet du jour affiché 1 h après le départ
const STALE = 10 * MIN;           // au-delà, une copie ne permet plus d'affirmer « à l'heure »
const WINDOW = [-75 * MIN, 120 * MIN];
const CHANGE_COST = 5 * MIN;      // à arrivée presque égale, un direct vaut mieux qu'un changement

const stateOf = (f) => (f.cancelled ? 'bad' : f.delay > 0 ? 'warn' : f.live ? 'ok' : 'plan');

/** Alertes coupées ce jour-là : pause jusqu'à une date, ou jour sauté (`skip`). */
export const isPaused = (n, day) => (!!n.pauseUntil && day <= n.pauseUntil.replaceAll('-', '')) || !!n.skip?.includes(day);

/** Heure où partir de chez soi pour un train. */
export const leaveAt = (dep, trip) => dep - (trip.before.min + MARGIN) * MIN;

/** Le train habituel ce jour-là, et ceux qui l'entourent. `list` n'est pas modifiée. */
export function favDay(favMin, list, day, now) {
  const target = epoch(day, favMin * 60);
  list = list.map((t) => ({ ...t, gone: !t.cancelled && t.dep <= now }));
  let fav = null;
  for (const t of list) {
    if (t.via) continue; // « ton train » est toujours un direct
    const gap = Math.abs(t.plan - target);
    if (gap <= FAV_TOLERANCE && (!fav || gap < Math.abs(fav.plan - target))) fav = t;
  }
  if (!fav) {
    // Pas de train à cette heure ce jour-là (jour férié, travaux, grève intégrée au plan).
    const rides = list.filter((t) => !t.via).map((t) => t.planArr - t.plan), ride = rides.length ? Math.min(...rides) : 0;
    fav = { num: '', mode: 'train', plan: target, planArr: target + ride, dep: target, arr: target + ride, delay: 0, cancelled: true, absent: true, live: false, cause: null, gone: false };
    list.push(fav);
  }
  // Heures réelles : un train prévu bien plus tôt mais très en retard est encore là, et peut servir.
  const trains = list.filter((t) => t.dep >= fav.plan + WINDOW[0] && t.plan <= fav.dep + WINDOW[1]).sort((a, b) => a.dep - b.dep);
  return { day, fav, trains, state: stateOf(fav) };
}

/** Meilleur choix : parmi les trains encore attrapables, celui qui arrive au plus près de l'heure habituelle. */
export function pickBest(trains, planArr, trip, now) {
  const cost = (t) => Math.abs(t.arr - planArr) + (t.via ? CHANGE_COST : 0);
  let best = null;
  for (const t of trains) {
    if (t.cancelled || t.dep <= now || leaveAt(t.dep, trip) < now) continue;
    if (!best || cost(t) < cost(best)) best = t;
  }
  return best;
}

/** Vue complète d'un trajet pour un jour donné. */
export function tripDay(trip, list, day, now) {
  const v = favDay(trip.fav, list, day, now);
  for (const t of v.trains) {
    t.fav = t === v.fav;
    t.leave = leaveAt(t.dep, trip);
    t.door = t.arr + trip.after.min * MIN;
    t.late = !t.cancelled && !t.gone && t.leave < now;
  }
  return { ...v, best: pickBest(v.trains, v.fav.planArr, trip, now) };
}

/** Une copie trop vieille garde retards et suppressions connus, mais plus les « à l'heure ». */
export function trust(list, board, now) {
  if (board.fresh && now - board.updatedAt < STALE) return list;
  return list.map((t) => (t.live && !t.delay && !t.cancelled ? { ...t, live: false } : t));
}

/** Prochaine occurrence d'un trajet : aujourd'hui tant que ça sert, sinon le prochain jour coché. */
export function currentView(trip, board, now) {
  const today = dayOf(now);
  const active = trip.notif.days.some(Boolean) ? trip.notif.days : Array(7).fill(true);
  for (let i = 0; i < 8; i++) {
    const day = addDays(today, i);
    if (!active[weekday(day)] || !board.days[day]) continue;
    const v = tripDay(trip, trust(board.days[day], board, now), day, now);
    if (i === 0 && now >= v.fav.dep + AFTER) continue;
    return v;
  }
  return null;
}

const trainJson = (t) => ({
  num: t.num, mode: t.mode, plan: hhmm(t.plan), planArr: hhmm(t.planArr), dep: hhmm(t.dep), arr: hhmm(t.arr),
  leave: hhmm(t.leave), door: hhmm(t.door), planLeave: hhmm(t.leave - (t.dep - t.plan)), delay: t.delay,
  cancelled: t.cancelled, absent: !!t.absent, live: t.live, cause: t.cause, fav: t.fav, gone: t.gone, late: t.late,
  via: t.via && { name: t.via.name, arr: hhmm(t.via.arr), dep: hhmm(t.via.dep), wait: Math.floor(t.via.dep / MIN) - Math.floor(t.via.arr / MIN) },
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
