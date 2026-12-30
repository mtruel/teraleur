// Partagé entre le serveur, l'appli et le service worker.
// Toutes les heures sont celles de Paris, quel que soit le réglage de la machine ou du téléphone.
export const MIN = 60_000;

const PARIS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const paris = (ms) => Object.fromEntries(PARIS.formatToParts(ms).map((p) => [p.type, p.value]));
const pad = (n) => String(n).padStart(2, '0');
const utcNoon = (day) => Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8), 12);

/** ms → "YYYYMMDD" (jour à Paris). */
export function dayOf(ms) {
  const p = paris(ms);
  return p.year + p.month + p.day;
}

export function addDays(day, n) {
  return new Date(utcNoon(day) + n * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
}

const noons = new Map();
/** Midi à Paris ce jour-là. */
function noon(day) {
  if (!noons.has(day)) {
    if (noons.size > 100) noons.clear();
    const utc = utcNoon(day);
    noons.set(day, utc - (paris(utc).hour - 12) * 3600_000);
  }
  return noons.get(day);
}

/** Heure GTFS (secondes depuis « midi moins 12 h ») → ms. Correct aux changements d'heure. */
export function epoch(day, secs) {
  return noon(day) - 12 * 3600_000 + secs * 1000;
}

/** 0 = lundi … 6 = dimanche. */
export function weekday(day) {
  return (new Date(utcNoon(day)).getUTCDay() + 6) % 7;
}

export function hhmm(ms) {
  const p = paris(ms);
  return `${p.hour}:${p.minute}`;
}

export function minutesToHhmm(m) {
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

export function dayLabel(day, today) {
  if (day === today) return null;
  if (day === addDays(today, 1)) return 'demain';
  return new Date(utcNoon(day)).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', timeZone: 'UTC' });
}
