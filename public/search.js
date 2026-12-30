// Recherche ponctuelle : les prochains trains entre deux gares, sans trajet à pied ni train habituel.
import { MIN, addDays, dayLabel, dayOf, epoch, hhmm } from './time.js';
import { trust, viaJson } from './trips.js';

const SHOWN = 8;

/** "HH:MM" → ms : aujourd'hui, ou demain si l'heure est déjà passée. */
export function nextAt(time, now) {
  const [h, m] = time.split(':').map(Number), today = dayOf(now);
  const at = epoch(today, h * 3600 + m * 60);
  return at + MIN > now ? at : epoch(addDays(today, 1), h * 3600 + m * 60);
}

/**
 * Les trains à prendre à partir de `at` (null : maintenant). C'est l'heure réelle qui compte : un train
 * prévu plus tôt mais en retard est proposé s'il n'est pas encore parti.
 * `direct` : sans changement.
 */
export function nextRides(board, at, now, direct = false) {
  const from = Math.max(at ?? now, now), today = dayOf(now), first = dayOf(from);
  const list = [];
  // Depuis la veille : un train de ce soir peut glisser après minuit.
  for (let day = addDays(today, -1); day <= addDays(first, 1); day = addDays(day, 1)) list.push(...trust(board.days[day] ?? [], board, now));
  // Un train part à l'heure pile demandée ; pour « maintenant », celui de la minute en cours est parti.
  const open = list.filter((t) => !(direct && t.via) && (t.cancelled ? t.plan : t.dep) >= from && t.dep > now).sort((a, b) => a.dep - b.dep || a.arr - b.arr);
  const rides = [];
  let ok = 0;
  for (const t of open) { rides.push(t); if (!t.cancelled && ++ok === SHOWN) break; }
  let best = null;
  for (const t of rides) if (!t.cancelled && (!best || t.arr < best.arr || (t.arr === best.arr && t.dep > best.dep))) best = t;
  return rides.map((t) => ({
    ...t, via: t.via && viaJson(t.via), best: t === best, wait: Math.floor((t.dep - now) / MIN), lasts: Math.round((t.arr - t.dep) / MIN),
    day: dayLabel(dayOf(t.dep), today), planAt: hhmm(t.plan), depAt: hhmm(t.dep), arrAt: hhmm(t.arr),
  }));
}
