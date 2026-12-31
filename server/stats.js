// Statistiques d'utilisation : seulement des totaux par jour. Aucun identifiant, aucune adresse IP, rien chez un tiers.
// C'est le téléphone qui sait s'il a déjà été compté aujourd'hui (public/app.js) : le serveur ne peut pas relier deux ouvertures.
import { addDays, dayOf, epoch } from '../public/time.js';

const KEEP_DAYS = 760; // 25 mois, durée recommandée par la CNIL et annoncée dans public/privacy.js
const SHOWN = 30;

/** Ce qu'un téléphone peut signaler. Le reste (notifications, inscrits) est compté par le serveur. */
const FROM_PHONE = ['open', 'device', 'app', 'install', 'search'];

export function cleanCounts(input) {
  if (!Array.isArray(input) || !input.length || new Set(input).size !== input.length || !input.every((n) => FROM_PHONE.includes(n))) throw new Error('Compteurs invalides');
  return input;
}

export class Stats {
  constructor(db) {
    db.exec('CREATE TABLE IF NOT EXISTS stats (day TEXT NOT NULL, name TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, name)) WITHOUT ROWID;');
    this.addTo = db.prepare('INSERT INTO stats VALUES (?1, ?2, ?3) ON CONFLICT DO UPDATE SET n = n + ?3');
    this.setTo = db.prepare('INSERT OR REPLACE INTO stats VALUES (?, ?, ?)');
    this.forget = db.prepare('DELETE FROM stats WHERE day < ?');
    this.all = db.prepare('SELECT day, name, n FROM stats ORDER BY day');
    this.pending = new Map(); // « jour|nom » → nombre, écrit une fois par minute pour ménager la carte SD
    this.written = '';
  }

  add(name, now = Date.now()) {
    const key = `${dayOf(now)}|${name}`;
    this.pending.set(key, (this.pending.get(key) ?? 0) + 1);
  }

  /** Écrit ce qui attend, et le nombre de téléphones inscrits aux alertes (le dernier de la journée reste). */
  flush(subs, now = Date.now()) {
    for (const [key, n] of this.pending) { this.addTo.run(...key.split('|'), n); this.pending.delete(key); }
    const today = dayOf(now), state = `${today}|${subs}`;
    if (state === this.written) return;
    this.setTo.run(today, 'subs', subs);
    this.forget.run(addDays(today, -KEEP_DAYS));
    this.written = state;
  }

  /** {jour: {nom: nombre}}, du plus ancien au plus récent. */
  read() {
    const days = {};
    for (const { day, name, n } of this.all.all()) (days[day] ??= {})[name] = n;
    return days;
  }
}

// --- Page ----------------------------------------------------------------------------------------

const COLUMNS = [['open', 'Ouvertures'], ['device', 'Appareils'], ['app', 'dont appli installée'], ['install', 'Installations'], ['search', 'Trajets ponctuels'], ['subs', 'Inscrits aux alertes'], ['sent', 'Notifs envoyées'], ['failed', 'Notifs refusées']];
const num = (n) => n.toLocaleString('fr-FR');
const dateText = (day, opts) => new Date(epoch(day, 12 * 3600)).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', ...opts });

/** Haut de l'échelle : un nombre rond, juste au-dessus du maximum. */
export function scale(max) {
  const p = 10 ** Math.floor(Math.log10(Math.max(max, 1)));
  return Math.max([1, 2, 5, 10].find((k) => k * p >= max) * p, 5);
}

export function statsPage(days, now = Date.now()) {
  const today = dayOf(now), last = Array.from({ length: SHOWN }, (_, i) => addDays(today, i - SHOWN + 1));
  const get = (day, name) => days[day]?.[name] ?? 0;
  const sum = (list, name) => list.reduce((n, d) => n + get(d, name), 0);
  const known = Object.keys(days), first = known[0] ?? today;

  const tile = (label, value, hint) => `<div class="tile"><span>${label}</span><b>${num(value)}</b><small>${hint}</small></div>`;
  const chart = (name, title, hint) => {
    const top = scale(Math.max(...last.map((d) => get(d, name))));
    const bars = last.map((d) => `<div class="slot"><i style="height:${(get(d, name) / top) * 100}%"></i><span class="tip">${dateText(d, { weekday: 'short', day: 'numeric', month: 'short' })}<b>${num(get(d, name))}</b></span></div>`).join('');
    return `<section><h2>${title}</h2><p>${hint}</p><div class="plot" aria-hidden="true"><span class="y top">${num(top)}</span><span class="y">0</span><div class="bars">${bars}</div></div>
      <div class="x" aria-hidden="true"><span>${dateText(last[0], { day: 'numeric', month: 'short' })}</span><span>aujourd’hui</span></div></section>`;
  };
  const rows = last.filter((d) => days[d]).reverse().map((d) => `<tr><th scope="row">${dateText(d, { weekday: 'short', day: 'numeric', month: 'short' })}</th>${COLUMNS.map(([k]) => `<td>${num(get(d, k))}</td>`).join('')}</tr>`).join('');

  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Statistiques TERaleur</title><style>${CSS}</style></head><body>
<h1>Statistiques TERaleur</h1>
<div class="tiles">${tile('Appareils aujourd’hui', get(today, 'device'), `dont ${num(get(today, 'app'))} avec l’appli installée`)}${tile('Ouvertures aujourd’hui', get(today, 'open'), `${num(sum(last, 'open'))} en ${SHOWN} jours`)}${tile('Installations', sum(known, 'install'), `depuis le ${dateText(first, { day: 'numeric', month: 'long', year: 'numeric' })}`)}${tile('Inscrits aux alertes', get(today, 'subs'), 'en ce moment')}</div>
<div class="charts">${chart('device', 'Appareils par jour', 'Chaque téléphone ou ordinateur compte une fois par jour.')}${chart('open', 'Ouvertures par jour', 'Une nouvelle ouverture après 30 min sans utiliser l’appli.')}</div>
<section><h2>Détail des ${SHOWN} derniers jours</h2><div class="scroll"><table><thead><tr><th scope="col">Jour</th>${COLUMNS.map(([, t]) => `<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div></section>
<p class="note">Chiffres approximatifs. Les désinstallations sont invisibles, et une réinstallation peut être comptée ou non. Sur iPhone, une installation est comptée à la première ouverture depuis l’écran d’accueil, et Safari et l’appli comptent comme deux appareils. Les ouvertures hors ligne ne sont pas toutes comptées. Les notifications d’essai sont comprises.</p>
</body></html>`;
}

const CSS = `
:root { color-scheme: light dark; --bg: #F4F5F2; --card: #FFF; --line: #E2E4E0; --fg: #15171A; --muted: #5B6168; --bar: #257de0; }
@media (prefers-color-scheme: dark) { :root { --bg: #121416; --card: #1C1F22; --line: #2C3034; --fg: #EEF0EE; --muted: #A3A9AF; --bar: #338ced; } }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 960px; padding: 24px 16px; display: grid; gap: 16px; background: var(--bg); color: var(--fg); font: 15px/1.4 system-ui, sans-serif; }
body > * { min-width: 0; } h1 { margin: 0; font-size: 26px; } h2 { margin: 0; font-size: 16px; } p { margin: 0; color: var(--muted); font-size: 13px; }
.tiles, .charts { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }
.charts { grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); }
.tile, section { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 16px; min-width: 0; }
.tile { display: grid; gap: 2px; align-content: start; } .tile b { font-size: 30px; line-height: 1.2; } .tile small { color: var(--muted); font-size: 13px; }
.plot { position: relative; height: 150px; margin: 20px 0 6px 36px; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
.y { position: absolute; right: 100%; bottom: -9px; padding-right: 8px; color: var(--muted); font-size: 12px; } .y.top { bottom: auto; top: -9px; }
.bars { display: flex; height: 100%; } .slot { flex: 1; position: relative; display: flex; align-items: flex-end; justify-content: center; }
.slot i { width: calc(100% - 2px); max-width: 24px; background: var(--bar); border-radius: 4px 4px 0 0; } .slot:hover { background: var(--line); }
.tip { display: none; position: absolute; z-index: 1; bottom: calc(100% + 4px); left: 50%; transform: translateX(-50%); padding: 6px 10px; border-radius: 8px; background: var(--fg); color: var(--bg); font-size: 12px; white-space: nowrap; }
.tip b { margin-left: 8px; } .slot:hover .tip { display: block; }
.slot:nth-child(-n+5) .tip { left: 0; transform: none; } .slot:nth-last-child(-n+5) .tip { left: auto; right: 0; transform: none; }
.x { display: flex; justify-content: space-between; margin-left: 36px; color: var(--muted); font-size: 12px; }
.scroll { overflow-x: auto; margin-top: 10px; } table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
th, td { padding: 7px 8px; text-align: right; border-top: 1px solid var(--line); } thead th { border: 0; color: var(--muted); font-weight: 500; vertical-align: bottom; } th:first-child { text-align: left; white-space: nowrap; }`;
