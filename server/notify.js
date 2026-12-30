// Décide quoi signaler, et quand. Le texte est écrit par le téléphone (public/message.js).
// Une par événement, jamais de notification permanente.
import { MIN, addDays, dayOf, epoch, hhmm, weekday } from '../public/time.js';

const VEILLE = [18, 21]; // la suppression peut n'être annoncée qu'en soirée : on vérifie jusqu'à 21 h

const activeOn = (trip, day) => trip.notif.days[weekday(day)] && !(trip.notif.pauseUntil && day <= trip.notif.pauseUntil.replaceAll('-', ''));

/** Jour à surveiller maintenant pour ce trajet, ou null (évite d'interroger la SNCF pour rien). */
export function watch(trip, now) {
  const today = dayOf(now), tomorrow = addDays(today, 1), n = trip.notif, h = +hhmm(now).slice(0, 2);
  const dep = epoch(today, trip.fav * 60);
  if ((n.before || n.ontime) && activeOn(trip, today) && now >= dep - n.lead * MIN && now < dep + 120 * MIN) return { kind: 'before', day: today };
  if (n.veille && activeOn(trip, tomorrow) && h >= VEILLE[0] && h < VEILLE[1]) return { kind: 'veille', day: tomorrow };
  return null;
}

const MAX_ALTS = 40; // le contenu d'une notification est limité à 4 Ko

/**
 * `prev` : ce qui a déjà été signalé pour ce trajet ce jour-là ({last, delay, alerted} ou undefined).
 * Renvoie {event|null, next}.
 */
export function decide(kind, trip, view, prev, now) {
  const n = trip.notif, { fav, state } = view;
  const none = { event: null, next: prev };
  if (kind === 'veille') return prev || state !== 'bad' ? none : { event: 'veille', next: { last: 'bad' } };

  if (fav.gone) return none;
  // Avec un changement, ce sont les deux trains et ce qui casse la correspondance qui font l'événement.
  const delay = !fav.via ? fav.delay : fav.broken ?? `${fav.delay}+${fav.via.delay}`;
  const next = { last: state, delay, alerted: !!prev?.alerted };
  if (fav.aboard && state !== 'bad' && !prev) return none; // déjà parti : rien à annoncer si tout suit son cours
  if (state === 'plan') {
    // Le temps réel n'a pas encore ce train. À mi-chemin du départ, mieux vaut le dire que se taire.
    return prev || !n.ontime || now < fav.plan - (n.lead / 2) * MIN ? none : { event: 'plan', next };
  }
  if (state === 'ok') {
    if (prev?.alerted) return { event: 'back', next: { ...next, alerted: false } };
    return { event: prev || !n.ontime ? null : 'ok', next };
  }
  if (!n.before) return { event: null, next };
  if (prev?.alerted && prev.last === state && prev.delay === delay) return none;
  return { event: state, next: { ...next, alerted: true } };
}

/** Ce qui part au téléphone : le train, et de quoi y choisir une alternative. */
export function payload(event, trip, { day, fav, trains }) {
  const m = { event, id: trip.id, day, fav: { plan: fav.plan, planArr: fav.planArr, dep: fav.dep, delay: fav.delay, absent: !!fav.absent, cause: fav.cause } };
  if (fav.via) {
    const { planArr, arr, planDep, dep, delay, next } = fav.via;
    m.fav.via = { planArr, arr, planDep, dep, delay, next: next && { dep: next.dep, arr: next.arr } };
    Object.assign(m.fav, { broken: fav.broken, aboard: fav.aboard });
  }
  if ((event === 'bad' || event === 'veille') && !fav.aboard) {
    m.alts = trains.filter((t) => !t.cancelled && !t.gone)
      .sort((a, b) => Math.abs(a.arr - fav.planArr) - Math.abs(b.arr - fav.planArr)).slice(0, MAX_ALTS)
      .map((t) => [Math.round(t.dep / MIN), Math.round(t.arr / MIN), t.via?.name]);
  }
  return m;
}
