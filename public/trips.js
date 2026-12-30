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

const stateOf = (f) => (f.cancelled ? 'bad' : f.delay > 0 || f.via?.delay > 0 ? 'warn' : f.live ? 'ok' : 'plan');
const minute = (ms) => Math.floor(ms / MIN); // les attentes se comptent comme à l'écran

// --- Correspondances ---

/** Le second train qui fait arriver le plus tôt, parmi ceux qui laissent au moins `change` minutes. */
export function connect(first, seconds, change, maxWait = Infinity) {
  let best = null;
  for (const t of seconds) {
    const wait = minute(t.dep) - minute(first.arr);
    if (!t.cancelled && wait >= change && wait <= maxWait && (!best || t.arr < best.arr)) best = t;
  }
  return best;
}

/** Deux trains mis bout à bout. Les champs du trajet sont ceux du premier ; `via` décrit le changement et le second. */
export const join = (first, second, name) => ({
  ...first, planArr: second.planArr, arr: second.arr, arrTrack: second.arrTrack, live: first.live && second.live, cause: first.cause ?? second.cause,
  via: { name, planArr: first.planArr, arr: first.arr, planDep: second.plan, dep: second.dep, delay: second.delay, num: second.num, mode: second.mode, arrTrack: first.arrTrack, track: second.track },
});

const near = (list, target) => {
  let best = null;
  for (const t of list) {
    const gap = Math.abs(t.plan - target);
    if (gap <= FAV_TOLERANCE && (!best || gap < Math.abs(best.plan - target))) best = t;
  }
  return best;
};

/**
 * Ton trajet quand il a un changement : tes deux trains du jour, et ce que devient la correspondance aux heures réelles.
 * `trip` : {fav, change, via: {dep, name}}, heures en minutes. `legs` : les trains du jour vers et depuis la gare de changement.
 * `broken` : 'first' ou 'second' (train supprimé), ou 'missed' (plus le temps de changer).
 * `aboard` : le premier train est parti, le trajet continue. `via.next` : le train de secours à la gare de changement.
 */
function favChange(trip, legs, day, now) {
  const start = epoch(day, trip.fav * 60), middle = epoch(day, trip.via.dep * 60);
  const a = near(legs.first, start), b = near(legs.second, middle);
  if (!a || !b) {
    const planArr = b?.planArr ?? middle + Math.min(...legs.second.map((t) => t.planArr - t.plan), 60 * MIN);
    return { ...absent(start, planArr), aboard: false };
  }
  const wait = minute(b.dep) - minute(a.arr), planned = minute(b.plan) - minute(a.planArr);
  const need = Math.max(0, Math.min(trip.change ?? CHANGE, planned)); // un changement prévu plus court que le réglage reste ton choix
  const broken = a.cancelled ? 'first' : b.cancelled ? 'second' : wait < need ? 'missed' : null;
  const next = broken && broken !== 'first' ? connect(a, legs.second, need) : null;
  const until = broken ? Math.max(b.dep, next?.dep ?? 0) : b.dep, left = !a.cancelled && a.dep <= now;
  const f = join(a, b, trip.via.name);
  return { ...f, via: { ...f.via, next }, cancelled: !!broken, broken, gone: left && until <= now, aboard: left && until > now };
}

const absent = (plan, planArr) => ({ num: '', mode: 'train', plan, planArr, dep: plan, arr: planArr, delay: 0, cancelled: true, absent: true, live: false, cause: null, gone: false });

/** Heure où partir de chez soi pour un train. */
export const leaveAt = (dep, trip) => dep - (trip.before.min + MARGIN) * MIN;

/** Le train habituel ce jour-là, ceux qui l'entourent (`trains`) et tous ceux du jour (`all`). `list` n'est pas modifiée. `legs` : voir favChange. */
export function favDay(trip, list, day, now, legs) {
  const target = epoch(day, trip.fav * 60);
  list = list.map((t) => ({ ...t, gone: !t.cancelled && t.dep <= now }));
  let fav;
  if (trip.via) {
    fav = favChange(trip, legs ?? { first: [], second: [] }, day, now);
    list = list.filter((t) => !(t.via && t.num === fav.num && t.plan === fav.plan && t.via.num === fav.via?.num));
    list.push(fav);
  } else fav = near(list.filter((t) => !t.via), target);
  if (!fav) {
    // Pas de train à cette heure ce jour-là (jour férié, travaux, grève intégrée au plan).
    const rides = list.filter((t) => !t.via).map((t) => t.planArr - t.plan), ride = rides.length ? Math.min(...rides) : 0;
    fav = absent(target, target + ride);
    list.push(fav);
  }
  // Heures réelles : un train prévu bien plus tôt mais très en retard est encore là, et peut servir.
  const all = list.sort((a, b) => a.dep - b.dep);
  const trains = all.filter((t) => t.dep >= fav.plan + WINDOW[0] && t.plan <= fav.dep + WINDOW[1]);
  return { day, fav, trains, all, state: stateOf(fav) };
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
export function tripDay(trip, list, day, now, legs) {
  const v = favDay(trip, list, day, now, legs);
  for (const t of v.all) {
    t.fav = t === v.fav;
    t.leave = leaveAt(t.dep, trip);
    t.door = t.arr + trip.after.min * MIN;
    t.late = !t.cancelled && !t.gone && !t.aboard && t.leave < now;
  }
  // Déjà en route : les autres départs ne servent plus, seul compte le train de secours au changement.
  return { ...v, best: v.fav.aboard ? null : pickBest(v.trains, v.fav.planArr, trip, now) };
}

/** Une copie trop vieille garde retards et suppressions connus, mais plus les « à l'heure » ni les voies. */
export function trust(list, board, now) {
  if (board.fresh && now - board.updatedAt < STALE) return list;
  return list.map((t) => ({ ...t, live: t.live && (!!t.delay || t.cancelled), track: undefined, arrTrack: undefined, via: t.via && { ...t.via, track: undefined, arrTrack: undefined } }));
}

/** `trip.direct` : ne proposer que des trains directs. Prochaine occurrence d'un trajet : aujourd'hui tant que ça sert, sinon le prochain jour coché. */
export function currentView(trip, board, now) {
  const today = dayOf(now);
  const active = trip.notif.days.some(Boolean) ? trip.notif.days : Array(7).fill(true);
  for (let i = 0; i < 8; i++) {
    const day = addDays(today, i);
    if (!active[weekday(day)] || !board.days[day]) continue;
    const list = trust(board.days[day], board, now).filter((t) => !(trip.direct && t.via)), legs = board.legs?.[day];
    const v = tripDay(trip, list, day, now, legs && { first: trust(legs.first, board, now), second: trust(legs.second, board, now) });
    if (i === 0 && !v.fav.aboard && now >= v.fav.dep + AFTER) continue;
    return v;
  }
  return null;
}

export const viaJson = (v) => ({
  name: v.name, planArr: hhmm(v.planArr), arr: hhmm(v.arr), planDep: hhmm(v.planDep), dep: hhmm(v.dep), delay: v.delay, wait: minute(v.dep) - minute(v.arr),
  num: v.num, mode: v.mode, arrTrack: v.arrTrack, track: v.track, next: v.next ? { track: v.next.track, dep: hhmm(v.next.dep), arr: hhmm(v.next.arr), num: v.next.num, mode: v.next.mode } : null,
});

const trainJson = (t) => ({
  num: t.num, mode: t.mode, track: t.track, arrTrack: t.arrTrack, plan: hhmm(t.plan), planArr: hhmm(t.planArr), dep: hhmm(t.dep), arr: hhmm(t.arr),
  leave: hhmm(t.leave), door: hhmm(t.door), planLeave: hhmm(t.leave - (t.dep - t.plan)), delay: t.delay,
  cancelled: t.cancelled, absent: !!t.absent, live: t.live, cause: t.cause, fav: t.fav, gone: t.gone, late: t.late,
  broken: t.broken ?? null, aboard: !!t.aboard, via: t.via && viaJson(t.via),
});

export function viewJson(v, now) {
  if (!v) return null;
  const { fav, best } = v;
  return {
    day: v.day, dayLabel: dayLabel(v.day, dayOf(now)), state: v.state, sort: fav.dep, gone: fav.gone,
    fav: trainJson(fav), best: best && trainJson(best),
    faster: !!best && best !== fav && (fav.cancelled || best.arr < fav.arr),
    // Toute la journée, mise en forme seulement quand on ouvre l'écran du trajet.
    get trains() { return v.all.map((t) => ({ ...trainJson(t), best: t === best && t !== fav })); },
  };
}
