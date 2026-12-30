// Décide quelles notifications envoyer. Une par événement, jamais de notification permanente.
import { MIN, addDays, dayOf, epoch, hhmm, weekday } from './time.js';

const VEILLE = [18, 21]; // la suppression peut n'être annoncée qu'en soirée : on vérifie jusqu'à 21 h

const activeOn = (trip, day) => trip.notif.days[weekday(day)] && !(trip.notif.pauseUntil && day <= trip.notif.pauseUntil.replaceAll('-', ''));

/** Jour à surveiller maintenant pour ce trajet, ou null (évite d'interroger la SNCF pour rien). */
export function watch(trip, now) {
  const today = dayOf(now), tomorrow = addDays(today, 1), n = trip.notif, h = new Date(now).getHours();
  const dep = epoch(today, trip.fav * 60);
  if ((n.before || n.ontime) && activeOn(trip, today) && now >= dep - n.lead * MIN && now < dep + 120 * MIN) return { kind: 'before', day: today };
  if (n.veille && activeOn(trip, tomorrow) && h >= VEILLE[0] && h < VEILLE[1]) return { kind: 'veille', day: tomorrow };
  return null;
}

/**
 * `prev` : ce qui a déjà été signalé pour ce trajet ce jour-là ({last, delay, alerted} ou undefined).
 * Renvoie {message|null, next}.
 */
export function decide(kind, trip, view, prev, now) {
  const n = trip.notif, { fav, best, state } = view, plan = hhmm(fav.plan);
  const none = { message: null, next: prev };

  if (kind === 'veille') {
    if (prev || state !== 'bad') return none;
    const what = fav.absent ? 'ne circule pas' : 'supprimé';
    return {
      message: { kind: 'bad', title: `Demain : ${plan} ${what}${fav.cause ? ' · ' + fav.cause.toLowerCase() : ''}`, body: best ? `Meilleur choix : ${hhmm(best.dep)}` : '' },
      next: { last: 'bad' },
    };
  }

  if (fav.gone) return none;
  const next = { last: state, delay: fav.delay, alerted: !!prev?.alerted };

  if (state === 'plan') {
    // Le temps réel n'a pas encore ce train. À mi-chemin du départ, mieux vaut le dire que se taire.
    if (prev || !n.ontime || now < fav.plan - (n.lead / 2) * MIN) return none;
    return { message: { kind: 'plan', title: `${plan} prévu · pas de temps réel`, body: `Pars ${hhmm(fav.leave)}` }, next };
  }
  if (state === 'ok') {
    if (prev?.alerted) return { message: { kind: 'ok', title: `${plan} de nouveau à l’heure`, body: `Pars ${hhmm(fav.leave)}` }, next: { ...next, alerted: false } };
    if (prev || !n.ontime) return { message: null, next };
    return { message: { kind: 'ok', title: `${plan} à l’heure`, body: `Pars ${hhmm(fav.leave)}` }, next };
  }
  if (!n.before) return { message: null, next };
  if (prev?.alerted && prev.last === state && prev.delay === fav.delay) return none;
  next.alerted = true;
  if (state === 'warn') {
    return { message: { kind: 'warn', title: `${plan} → ${hhmm(fav.dep)} · +${fav.delay} min`, body: `Pars ${hhmm(fav.leave)}` }, next };
  }
  return { message: { kind: 'bad', title: `${plan} ${fav.absent ? 'ne circule pas' : 'supprimé'}`, body: best ? `Meilleur choix : ${hhmm(best.dep)} · Pars ${hhmm(best.leave)}` : 'Pas d’autre train dans les 2 h' }, next };
}
