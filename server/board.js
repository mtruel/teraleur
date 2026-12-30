// Trains directs entre deux gares, horaires et temps réel réunis. Rien ici ne dépend de la personne.
import { MIN, addDays, dayOf, epoch } from '../public/time.js';
import { numOf, readAlerts } from './realtime.js';

const DAYS = 8; // aujourd'hui et les 7 jours suivants : assez pour trouver le prochain jour coché

/** Tous les trains du jour `day`, avec temps réel. */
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

/** Tous les trains des prochains jours : c'est le téléphone qui choisit ce qu'il en montre. */
export function board(direct, rt, from, to, now) {
  const today = dayOf(now);
  const days = Object.fromEntries(Array.from({ length: DAYS }, (_, i) => addDays(today, i)).map((day) => [day, dayTrains(direct, rt, from, to, day, now)]));
  return { days, updatedAt: rt.at || null, fresh: rt.fresh };
}
