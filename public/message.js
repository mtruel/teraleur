// Écrit le texte d'une notification, sur le téléphone : l'heure où partir dépend de réglages que le serveur n'a pas.
import { MIN, hhmm } from './time.js';
import { leaveAt, pickBest } from './trips.js';

/** `m` : message du serveur (server/notify.js). `trip` : le trajet gardé sur le téléphone, s'il y est encore. */
export function compose(m, trip, now) {
  if (m.event === 'test') return { kind: 'ok', title: 'Les notifications marchent', body: 'Tu seras prévenu ici.' };
  const { fav } = m, plan = hhmm(fav.plan);
  const pars = (dep) => (trip ? `Pars ${hhmm(leaveAt(dep, trip))}` : '');
  const gone = fav.absent ? 'ne circule pas' : 'supprimé';
  const alts = (m.alts ?? []).map(([dep, arr, via]) => ({ dep: dep * MIN, arr: arr * MIN, via })).filter((t) => !(trip?.direct && t.via));
  const best = trip && pickBest(alts, fav.planArr, trip, now);
  const choice = best && `Meilleur choix : ${hhmm(best.dep)}${best.via ? ` via ${best.via}` : ''}`;
  if (fav.via) return composeChange(m, trip, best, pars);
  switch (m.event) {
    case 'ok': return { kind: 'ok', title: `${plan} à l’heure`, body: pars(fav.dep) };
    case 'back': return { kind: 'ok', title: `${plan} de nouveau à l’heure`, body: pars(fav.dep) };
    case 'plan': return { kind: 'plan', title: `${plan} prévu · pas de temps réel`, body: pars(fav.dep) };
    case 'warn': return { kind: 'warn', title: `${plan} → ${hhmm(fav.dep)} · +${fav.delay} min`, body: pars(fav.dep) };
    case 'veille': return { kind: 'bad', title: `Demain : ${plan} ${gone}${fav.cause ? ' · ' + fav.cause.toLowerCase() : ''}`, body: choice || '' };
    default: return { kind: 'bad', title: `${plan} ${gone}`, body: best ? `${choice} · ${pars(best.dep)}` : trip ? 'Pas d’autre train dans les 2 h' : '' };
  }
}

/** Trajet habituel avec un changement : dire lequel des deux trains bouge, et si la correspondance tient. */
function composeChange({ event, fav }, trip, best, pars) {
  const { via } = fav, at = trip?.via?.name ? ` à ${trip.via.name}` : '', plan = hhmm(fav.plan);
  const start = fav.aboard ? '' : `${pars(fav.dep)} · `, change = `Correspondance${at} : ${hhmm(via.arr)} → ${hhmm(via.dep)}`;
  const what = {
    first: `${plan} supprimé`, second: `Correspondance de ${hhmm(via.planDep)} supprimée`,
    missed: `Correspondance de ${hhmm(via.planDep)} ${via.dep < via.arr ? 'ratée' : 'trop juste'}`,
  }[fav.broken];
  const rescue = via.next ? `Prends le ${hhmm(via.next.dep)}${at}, arrivée ${hhmm(via.next.arr)}` : `Pas d’autre train${at}`;
  const choice = best ? `Meilleur choix : ${hhmm(best.dep)}${best.via ? ` via ${best.via}` : ''}` : '';
  switch (event) {
    case 'ok': return { kind: 'ok', title: `${plan} à l’heure`, body: start + change };
    case 'back': return { kind: 'ok', title: `${plan} de nouveau à l’heure`, body: start + change };
    case 'plan': return { kind: 'plan', title: `${plan} prévu · pas de temps réel`, body: start + change };
    case 'warn': return {
      kind: 'warn', body: start + change,
      title: fav.delay ? `${plan} → ${hhmm(fav.dep)} · +${fav.delay} min` : `Correspondance ${hhmm(via.planDep)} → ${hhmm(via.dep)} · +${via.delay} min`,
    };
    case 'veille': return { kind: 'bad', title: `Demain : ${what[0].toLowerCase()}${what.slice(1)}${fav.cause ? ' · ' + fav.cause.toLowerCase() : ''}`, body: choice };
    default: return { kind: 'bad', title: what, body: fav.aboard ? rescue : best ? `${choice} · ${pars(best.dep)}` : trip ? 'Pas d’autre train dans les 2 h' : '' };
  }
}
