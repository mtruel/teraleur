// Écrit le texte d'une notification, sur le téléphone : l'heure où partir dépend de réglages que le serveur n'a pas.
import { MIN, hhmm } from './time.js';
import { leaveAt, pickBest } from './trips.js';

/** `m` : message du serveur (server/notify.js). `trip` : le trajet gardé sur le téléphone, s'il y est encore. */
export function compose(m, trip, now) {
  if (m.event === 'test') return { kind: 'ok', title: 'Les notifications marchent', body: 'Tu seras prévenu ici.' };
  const { fav } = m, plan = hhmm(fav.plan);
  const pars = (dep) => (trip ? `Pars ${hhmm(leaveAt(dep, trip))}` : '');
  const gone = fav.absent ? 'ne circule pas' : 'supprimé';
  const alts = (m.alts ?? []).map(([dep, arr, via]) => ({ dep: dep * MIN, arr: arr * MIN, via }));
  const best = trip && pickBest(alts, fav.planArr, trip, now);
  const choice = best && `Meilleur choix : ${hhmm(best.dep)}${best.via ? ` via ${best.via}` : ''}`;
  switch (m.event) {
    case 'ok': return { kind: 'ok', title: `${plan} à l’heure`, body: pars(fav.dep) };
    case 'back': return { kind: 'ok', title: `${plan} de nouveau à l’heure`, body: pars(fav.dep) };
    case 'plan': return { kind: 'plan', title: `${plan} prévu · pas de temps réel`, body: pars(fav.dep) };
    case 'warn': return { kind: 'warn', title: `${plan} → ${hhmm(fav.dep)} · +${fav.delay} min`, body: pars(fav.dep) };
    case 'veille': return { kind: 'bad', title: `Demain : ${plan} ${gone}${fav.cause ? ' · ' + fav.cause.toLowerCase() : ''}`, body: choice || '' };
    default: return { kind: 'bad', title: `${plan} ${gone}`, body: best ? `${choice} · ${pars(best.dep)}` : trip ? 'Pas d’autre train dans les 2 h' : '' };
  }
}
