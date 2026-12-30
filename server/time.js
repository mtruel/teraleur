// Toutes les heures sont celles de Paris, quel que soit le réglage de la machine.
process.env.TZ = 'Europe/Paris';

export const MIN = 60_000;

/** Date → "YYYYMMDD" (jour local). */
export function dayOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

function noon(day) {
  return new Date(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8), 12);
}

export function addDays(day, n) {
  const d = noon(day);
  d.setDate(d.getDate() + n);
  return dayOf(d.getTime());
}

/** Heure GTFS (secondes depuis « midi moins 12 h ») → ms. Correct aux changements d'heure. */
export function epoch(day, secs) {
  return noon(day).getTime() - 12 * 3600_000 + secs * 1000;
}

/** 0 = lundi … 6 = dimanche. */
export function weekday(day) {
  return (noon(day).getDay() + 6) % 7;
}

export function hhmm(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function minutesToHhmm(m) {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function dayLabel(day, today) {
  if (day === today) return null;
  if (day === addDays(today, 1)) return 'demain';
  return noon(day).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric' });
}
