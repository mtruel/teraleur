import { nextAt, nextRides } from './search.js';
import { addDays, dayOf, hhmm, weekday } from './time.js';
import { CHANGE, MARGIN, currentView, isPaused, viewJson } from './trips.js';

const svg = (d, extra = '') => `<svg class="i" viewBox="0 0 24 24" ${extra || 'aria-hidden="true"'}>${d}</svg>`;
const label = (t) => `role="img" aria-label="${t}"`;
const ICON = {
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>'),
  bell: svg('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>'),
  back: svg('<path d="M15 18l-6-6 6-6"/>'),
  ok: svg('<path d="M20 6 9 17l-5-5"/>'),
  warn: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  bad: svg('<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>'),
  plan: '',
  swap: svg('<path d="M7 4v16M3 8l4-4 4 4M17 20V4M21 16l-4 4-4-4"/>'),
  train: svg('<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 11h14M8 17l-2 4M16 17l2 4"/>', label('Train')),
  car: svg('<rect x="4" y="4" width="16" height="13" rx="2"/><path d="M4 11h16M7 17v3M17 17v3"/>', label('Car')),
  pied: svg('<circle cx="13" cy="4" r="2"/><path d="M10 22l2-6-2-3 1-5 3 3h3M8 12l2-4"/>', label('À pied')),
  velo: svg('<circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M15 6h2l3 11.5M5.5 17.5 9 10h7l-3.5 7.5M9 10 8 7H6"/>', label('Vélo')),
  trott: svg('<circle cx="6" cy="19" r="2"/><circle cx="18" cy="19" r="2"/><path d="M8 19h8M15 4h3l-2 15"/>', label('Trottinette')),
};
const MODES = [['pied', 'À pied'], ['velo', 'Vélo'], ['trott', 'Trottinette']];
const LEADS = [[30, '30 min'], [60, '1 h'], [90, '1 h 30'], [120, '2 h']];
const CHANGES = [2, 3, 5, 10, 15].map((m) => [m, `${m} min`]);
const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];

const $app = document.getElementById('app'), $flash = document.getElementById('flash'), $until = document.getElementById('until');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const hm = (m) => { m = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

// Tout ce qui te concerne reste ici, dans localStorage : trajets, temps de trajet, réglages.
const load = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));

let config = load('config');        // {trips: [...], change}, seul exemplaire
let boards = load('boards') ?? {};  // derniers trains reçus, par trajet « gare-gare »
let S = null;                       // ce qu'on affiche, calculé à partir des deux
let vapid = null;                   // clé publique du serveur pour les notifications
let offline = false, waiting = null;
let cfg = null;        // configuration en cours de saisie
let search = null;     // recherche ponctuelle affichée : {stations, at, board, error}, oubliée en quittant l'écran
let installPrompt = null, pushOn = false;

if (!config && load('state')?.config) { config = load('state').config; save('config', config); } // réglages faits avec la v0
localStorage.removeItem('state');
let secret = localStorage.getItem('secret'); // seul lien entre ce téléphone et son abonnement sur le serveur
if (!secret) {
  secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+', '-').replaceAll('/', '_').replace('=', '');
  localStorage.setItem('secret', secret);
}

// --- Serveur -------------------------------------------------------------------------------------

async function call(method, path, body) {
  const headers = { ...(body && { 'Content-Type': 'application/json' }), ...(path.startsWith('watch') && { Authorization: `Bearer ${secret}` }) };
  const res = await fetch('/api/' + path, { method, body: body && JSON.stringify(body), headers });
  const data = await res.json().catch(() => ({ error: `Erreur ${res.status}` }));
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}

const changeMin = () => config?.change ?? CHANGE; // pour tous les trajets
const boardKey = (t) => `${t.from.uic}-${t.to.uic}`;

/** Demande tous les trains entre les gares : cette requête ne dit ni lequel est le tien, ni d'où tu pars. */
async function fetchBoards(trips) {
  const keys = [...new Set(trips.map(boardKey))];
  return Object.fromEntries(await Promise.all(keys.map(async (k) => {
    const [from, to] = k.split('-');
    return [k, await call('GET', `board?from=${from}&to=${to}&change=${changeMin()}`)];
  })));
}

function setBoards(data) {
  boards = data; offline = false; waiting = null;
  try { save('boards', data); } catch { /* plus de place : pas de copie hors ligne */ }
}

function compute(now = Date.now()) {
  const got = config.trips.map((t) => boards[boardKey(t)]).filter(Boolean);
  if (!got.length) return null;
  const trips = config.trips.map((t) => {
    const b = boards[boardKey(t)];
    return { id: t.id, view: b ? viewJson(currentView(t, b, now), now) : null };
  });
  // Le prochain trajet d'abord ; un trajet dont le train est parti passe après.
  trips.sort((a, b) => (a.view?.gone ?? true) - (b.view?.gone ?? true) || (a.view?.sort ?? 0) - (b.view?.sort ?? 0));
  return { trips, updatedAt: got[0].updatedAt, fresh: got.every((b) => b.fresh) };
}

async function refresh() {
  const asked = config;
  try {
    if (!asked) { vapid = (await call('GET', 'key')).vapid; offline = false; waiting = null; }
    else {
      const data = await fetchBoards(asked.trips);
      if (config !== asked) return; // changée entre-temps
      setBoards(data);
      if (load('synced') !== watched()) syncPush().catch(() => {}); // réglage fait hors ligne
    }
  } catch (e) {
    if (e.status === 503) { waiting = e.message; setTimeout(refresh, 3000); }
    else offline = true;
  }
  tick();
  if (search) loadSearch();
}

let flashTimer;
function flash(text) { $flash.textContent = text; clearTimeout(flashTimer); flashTimer = setTimeout(() => { $flash.textContent = ''; }, 5000); }

// --- Notifications push --------------------------------------------------------------------------

const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const swReady = 'serviceWorker' in navigator ? navigator.serviceWorker.register('/sw.js', { type: 'module' }).then(async (reg) => {
  // Attend que la nouvelle version soit active : c'est elle qui sait lire les messages du serveur.
  const next = reg.installing ?? reg.waiting;
  if (next) await new Promise((done) => {
    const check = () => ['activated', 'redundant'].includes(next.state) && done();
    next.addEventListener('statechange', check); check();
  });
  return navigator.serviceWorker.ready;
}) : null;
swReady?.catch((e) => console.warn(e));

async function askPush() {
  if (!canPush()) throw new Error(window.isSecureContext ? 'Ce navigateur ne gère pas les notifications' : 'Il faut une adresse en https pour les notifications');
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications refusées : à autoriser dans les réglages d’Android');
}

async function subscribe() {
  const reg = await swReady;
  vapid ??= (await call('GET', 'key')).vapid;
  const key = Uint8Array.from(atob(vapid.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  let sub = await reg.pushManager.getSubscription();
  const old = sub?.options.applicationServerKey && new Uint8Array(sub.options.applicationServerKey);
  if (sub && String(old) !== String(key)) { await sub.unsubscribe(); sub = null; } // serveur réinstallé
  try { return sub ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); }
  catch (e) { console.warn(e); throw new Error('Le navigateur n’a pas pu activer les notifications'); }
}

/** Tout ce que le serveur garde sur nous, en plus de l'abonnement. Ni noms, ni temps de trajet. */
const watchList = () => (config?.trips ?? []).filter(({ notif: n }) => n.before || n.ontime || n.veille)
  .map((t) => ({ id: t.id, from: t.from.uic, to: t.to.uic, fav: t.fav, change: changeMin(), notif: t.notif }));
const allowed = () => canPush() && Notification.permission === 'granted';
/** Ce que le serveur devrait savoir, ou null s'il ne doit plus rien avoir. */
const watched = () => { const list = watchList(); return allowed() && list.length ? JSON.stringify(list) : null; };

async function doSync() {
  // Le service worker écrit le texte des notifications : il lui faut le temps de trajet.
  if ('caches' in window && config) {
    const mine = { secret, trips: config.trips.map(({ id, before }) => ({ id, before })) };
    await (await caches.open('telephone')).put('/phone', new Response(JSON.stringify(mine)));
  }
  const want = watched();
  if (want) await call('PUT', 'watch', { sub: (await subscribe()).toJSON(), trains: JSON.parse(want) });
  else if (load('synced')) await call('DELETE', 'watch');
  save('synced', want);
}

let syncing = Promise.resolve();
/** Met le serveur à jour. L'un après l'autre : le dernier réglage gagne. */
function syncPush() {
  const run = syncing.then(doSync).finally(() => { pushOn = allowed() && (!watchList().length || !!load('synced')); });
  syncing = run.catch(() => {});
  return run;
}

async function enablePush() { await askPush(); await syncPush(); }

// --- Écrans --------------------------------------------------------------------------------------

const tripOf = (id) => config.trips.find((t) => t.id === id) ?? config.trips[0];
const viewOf = (id) => S.trips.find((t) => t.id === id)?.view;

function age(S) {
  if (offline) return '<span class="small stale">Hors ligne</span>';
  if (!S.updatedAt) return '<span class="small stale">Pas de temps réel</span>';
  const min = Math.max(0, Math.round((Date.now() - S.updatedAt) / 60000));
  const text = min < 1 ? 'à l’instant' : min < 60 ? `il y a ${min} min` : 'il y a plus d’1 h';
  return S.fresh ? `<span class="muted small">${text}</span>` : `<span class="small stale">Temps réel ${text}</span>`;
}

function pill(v, big) {
  const f = v.fav, c = `pill ${f.gone ? 'gone' : v.state}${big ? ' big' : ''}`;
  const text = f.gone ? 'Parti' : { ok: 'À l’heure', warn: `+${f.delay} min`, plan: 'Prévu', bad: f.absent ? 'Ne circule pas' : 'Supprimé' }[v.state];
  return `<span class="${c}">${big && !f.gone ? ICON[v.state] : ''}${text}</span>`;
}
const vehicle = (t) => `${t.mode === 'car' ? 'Car' : 'TER'} ${esc(t.num)}`;
const viaText = (t) => (t.via ? ` <span class="small">via ${esc(t.via.name)}</span>` : '');
const dirLabel = (t, v) => esc(t.label) + (v?.dayLabel ? ` · ${esc(v.dayLabel)}` : '') + (v && !v.gone && isPaused(t.notif, v.day) ? ' · en pause' : '');

/** Les 3 prochains jours où ce train peut être mis en pause, comme on saute une sonnerie de réveil. */
function snoozeDays(t, v) {
  const n = t.notif, today = dayOf(Date.now());
  if (!v || !(n.before || n.ontime || n.veille)) return [];
  return Array.from({ length: 8 }, (_, i) => addDays(v.day, i + (v.gone ? 1 : 0)))
    .filter((d) => n.days[weekday(d)] && !isPaused({ pauseUntil: n.pauseUntil }, d)).slice(0, 3)
    .map((d) => ({ day: d, off: !!n.skip?.includes(d), name: d === today ? 'aujourd’hui' : d === addDays(today, 1) ? 'demain' : DAYS[weekday(d)] }));
}
const snoozeAttrs = (t, d) => `data-act="snooze" data-id="${t.id}" data-v="${d.day}"`;

/** Pause longue en cours pour ce train : sa date de fin, sinon null. */
const longPause = (n) => (isPaused({ pauseUntil: n.pauseUntil }, dayOf(Date.now())) ? n.pauseUntil : null);
const pausedRow = (when, attrs) => `<div class="paused"><span class="semi">En pause ${when}</span><button class="btn" ${attrs}>Reprendre</button></div>`;
const longRow = (until) => pausedRow(`jusqu’au ${dateText(until)}`, `data-act="resume" data-v="${until}"`);
// Plus rare que « Pas demain » : n'apparaît qu'une fois un jour mis en pause.
const UNTIL = '<button class="btn bare" data-act="until">Plutôt jusqu’au…</button>';

function snoozeButton(t, v) {
  const [d] = snoozeDays(t, v), until = longPause(t.notif);
  // Sans notifications il n'y a rien à mettre en pause : proposer d'abord de les activer.
  if (!allowed()) return `<button class="btn bare" data-act="push">${ICON.bell}Activer les alertes</button>`;
  if (until) return longRow(until);
  if (!d) return '';
  return d.off ? `<div>${pausedRow(d.name, snoozeAttrs(t, d))}${UNTIL}</div>` : `<button class="btn bare" ${snoozeAttrs(t, d)}>Pas ${d.name}</button>`;
}

function snoozeBox(t, v) {
  const days = allowed() ? snoozeDays(t, v) : [], until = longPause(t.notif);
  if (until) return `<div class="box">${longRow(until)}</div>`;
  return days.length ? `<div class="box"><span class="semi">Désactiver les alertes pour ce train</span><div class="chips">${days.map((d) => `<button class="chip" aria-pressed="${d.off}" ${snoozeAttrs(t, d)}>${d.name[0].toUpperCase() + d.name.slice(1)}</button>`).join('')}</div>${days.some((d) => d.off) ? UNTIL : ''}</div>` : '';
}

function bigCard(t, v) {
  const f = v.fav, b = v.best, s = f.gone ? 'gone' : v.state;
  let h = `<section class="card ${s}" aria-label="${esc(t.label)}"><div class="card-head"><div>${pill(v, true)}<span class="dir">${dirLabel(t, v)}</span></div>
    <button class="round flat" data-go="settings/${t.id}" aria-label="Notifications ${esc(t.label)}">${ICON.bell}</button></div>`;
  if (s === 'bad') {
    h += `<div><div class="hero-time"><span class="strike">${f.plan}</span><b class="bad">${f.absent ? 'Pas de train' : 'Supprimé'}</b></div>${f.cause ? `<div class="muted">${esc(f.cause)}</div>` : ''}</div>`;
    h += b ? `<div class="best-line"><span>Meilleur choix : <strong>${b.dep}</strong>${viaText(b)}</span><span>Pars ${b.leave} · Arrivée ${b.door}</span></div>` : '<div class="muted">Pas d’autre train dans les 2 h.</div>';
  } else {
    const sub = [`→ ${f.arr}`, vehicle(f), s === 'warn' && esc(f.cause)].filter(Boolean).join(' · ');
    h += `<div><div class="hero-time">${f.delay ? `<span class="strike">${f.plan}</span>` : ''}<b class="${s}">${f.dep}</b></div><div class="muted">${sub}</div></div>
      <div class="foot"><span>Pars ${f.delay ? `<span class="strike">${f.planLeave}</span> ` : ''}<strong>${f.leave}</strong></span>
      <span class="steps">${ICON[t.before.mode]}<span aria-hidden="true">›</span>${ICON[f.mode]}<span aria-hidden="true">›</span>${ICON[t.after.mode]}</span><span class="arr">Arrivée ${f.door}</span></div>`;
    if (v.faster && (s === 'warn' || s === 'gone')) h += `<div class="best-line"><span>${s === 'gone' ? 'Prochain' : 'Plus rapide'} : <strong>${b.dep}</strong>${viaText(b)}</span><span>Pars ${b.leave} · Arrivée ${b.door}</span></div>`;
  }
  const alt = s === 'warn' || s === 'bad';
  return `${h}<button class="btn ${alt ? 'primary' : ''}" data-go="trip/${t.id}">${alt ? 'Alternatives' : 'Autres trains'}</button>${snoozeButton(t, v)}</section>`;
}

function miniCard(t, v) {
  const f = v.fav;
  return `<button class="mini ${f.gone ? '' : v.state}" data-go="trip/${t.id}"><span class="col"><span class="dir">${dirLabel(t, v)}</span><span class="tm">${f.delay ? `<span class="strike small">${f.plan}</span> ` : ''}${f.dep} → ${f.arr}</span></span>${pill(v)}</button>`;
}

function viewHome() {
  let h = `<header class="top"><div class="t"><h1>Trajets</h1>${age(S)}</div><button class="round" data-go="settings/${S.trips[0].id}" aria-label="Réglages">${ICON.gear}</button></header>`;
  S.trips.forEach(({ id, view }, i) => {
    const t = tripOf(id);
    h += !view ? `<section class="card"><span class="dir">${esc(t.label)}</span>Aucun horaire trouvé pour les prochains jours.</section>` : i === 0 ? bigCard(t, view) : miniCard(t, view);
  });
  h += '<button class="btn" data-go="search">Chercher un autre trajet</button>';
  if (installPrompt) h += '<button class="btn" data-act="install">Installer l’appli</button>';
  return h;
}

const backRow = (id) => `<div class="back-row"><button class="round" data-act="back" aria-label="Retour">${ICON.back}</button>${age(S)}<button class="round" data-go="settings/${id}" aria-label="Notifications">${ICON.bell}</button></div>`;

function viewTrip(t) {
  const v = viewOf(t.id);
  let h = `${backRow(t.id)}<div><h2 class="title2">${esc(t.from.name)} → ${esc(t.to.name)}</h2>${v?.dayLabel ? `<div class="dir" style="margin-top:4px">${esc(v.dayLabel)}</div>` : ''}</div>`;
  if (!v) return h + '<p>Aucun horaire trouvé pour les prochains jours.</p>';
  const f = v.fav, b = v.best;
  if (!f.gone && (v.state === 'warn' || v.state === 'bad')) {
    h += `<div class="banner ${v.state}">${ICON[v.state]}<div class="col"><b>${f.plan} ${f.absent ? 'ne circule pas' : v.state === 'bad' ? 'supprimé' : `+${f.delay} min`}</b>${f.cause ? `<span>${esc(f.cause)}</span>` : ''}</div></div>`;
  }
  if (b && (v.faster || v.state === 'warn') && (f.gone || v.state !== 'ok')) {
    h += `<div class="best"><span class="eyebrow">${f.gone ? 'Prochain possible' : 'Meilleur choix'}</span><div class="row"><span>${b.delay ? `<span class="strike">${b.plan}</span> ` : ''}<b>${b.dep} → ${b.arr}</b></span>${status(b)}</div>${b.via ? `<div>Change à ${esc(b.via.name)} : ${b.via.arr} → ${b.via.dep} (${b.via.wait} min)</div>` : ''}<div class="row"><span>Pars <strong>${b.leave}</strong></span><span>Arrivée <strong>${b.door}</strong></span></div></div>`;
  }
  h += '<div class="list" role="list">' + v.trains.map((t) => {
    const cls = t.cancelled ? 'cancel' : t.gone || t.late ? 'past' : t.fav ? 'fav' : t.best && v.state !== 'ok' && v.state !== 'plan' ? 'isbest' : '';
    const mid = t.cancelled || t.gone ? '' : t.late ? 'Trop tard' : `Pars ${t.leave}`;
    return `<div class="tr ${cls}" role="listitem"><div class="c1"><div class="d">${t.delay ? `<span class="strike small">${t.plan}</span>` : ''}<b>${t.fav ? '<span aria-label="Ton train">★</span> ' : ''}${t.dep}</b></div><span class="muted small">→ ${t.arr}${t.mode === 'car' ? ' · car' : ''}</span>${t.via ? `<span class="muted small">${esc(t.via.name)} ${t.via.arr} → ${t.via.dep}</span>` : ''}</div><span class="c2">${mid}</span>${status(t)}</div>`;
  }).join('') + '</div>';
  return h + snoozeBox(t, v);
}

function status(t) {
  const [c, text] = t.cancelled ? ['bad', t.absent ? 'Pas de train' : 'Supprimé'] : t.gone ? ['gone', 'Parti'] : t.delay ? [t.late ? 'gone' : 'warn', `+${t.delay} min`] : t.live ? [t.late ? 'gone' : 'ok', 'À l’heure'] : ['plan', 'Prévu'];
  return `<span class="pill ${c}">${text}</span>`;
}

const chips = (list, on, attrs) => `<div class="chips">${list.map(([k, text]) => `<button class="chip" aria-pressed="${on === k}" ${attrs} data-v="${k}">${text}</button>`).join('')}</div>`;
const tabs = (cur, act) => `<div class="tabs" role="tablist">${(cfg ?? config).trips.map((t) => `<button role="tab" aria-selected="${t.id === cur}" data-act="${act}" data-id="${t.id}">${esc(t.label)}</button>`).join('')}</div>`;

function viewSettings(t) {
  const n = t.notif;
  const sw = (key, title, hint) => `<div class="tg"><span class="col"><span class="semi">${title}</span><span class="muted small">${hint}</span></span><button class="sw" role="switch" aria-checked="${!!n[key]}" aria-label="${title}" data-act="toggle" data-v="${key}"><span></span></button></div>`;
  let h = `<div class="back-row" style="justify-content:flex-start"><button class="round" data-act="back" aria-label="Retour">${ICON.back}</button><h2 class="title2">${esc(t.label)} · ${hm(t.fav)}</h2></div>${tabs(t.id, 'tab')}`;
  h += pushOn ? '' : '<div class="box"><span><strong>Notifications coupées sur cet appareil.</strong></span><button class="btn primary" data-act="push">Activer les notifications</button></div>';
  h += `<div class="toggles">${sw('before', 'Retard ou suppression', 'Avant le départ')}${sw('ontime', 'À l’heure', 'Quand tout va bien')}${sw('veille', 'La veille', 'Train supprimé demain · dès 18:00')}</div>`;
  h += `<div class="box"><span class="semi">Me prévenir avant le départ</span>${chips(LEADS, n.lead, 'data-act="lead"')}</div>`;
  h += `<div class="box"><span class="semi">Jours</span><div class="days">${DAYS.map((d, i) => `<button class="chip" aria-pressed="${n.days[i]}" aria-label="${d}" data-act="day" data-v="${i}">${d[0].toUpperCase()}</button>`).join('')}</div></div>`;
  h += `<div class="toggles"><div class="tg"><span class="col"><span class="semi">Pause</span><span class="muted small">${n.pauseUntil ? 'Jusqu’au (inclus)' : 'Vacances, télétravail'}</span></span>${n.pauseUntil ? `<input type="date" aria-label="Pause jusqu’au" value="${n.pauseUntil}" data-act="pause-date">` : ''}<button class="sw" role="switch" aria-checked="${!!n.pauseUntil}" aria-label="Pause" data-act="pause"><span></span></button></div></div>`;
  h += `<div class="box"><span class="col"><span class="semi">Temps pour changer de train</span><span class="muted small">Au minimum, pour tous les trajets</span></span>${chips(CHANGES, changeMin(), 'data-act="change"')}</div>`;
  if (pushOn) h += '<button class="btn" data-act="test">Envoyer une notification d’essai</button>';
  h += '<button class="btn" data-act="reconfig">Refaire la configuration</button>';
  if (installPrompt) h += '<button class="btn" data-act="install">Installer l’appli</button>';
  return h + '<p class="credit">Données : <a href="https://transport.data.gouv.fr/datasets/horaires-sncf" rel="noreferrer">SNCF, via transport.data.gouv.fr</a> (licence ODbL).</p>';
}

// --- Recherche ponctuelle -------------------------------------------------------------------------

const samePair = (a, b) => a?.[0]?.uic === b?.[0]?.uic && a?.[1]?.uic === b?.[1]?.uic;

/** Repart de la dernière recherche, sinon du prochain trajet habituel. Toujours « maintenant ». */
function openSearch() {
  const t = tripOf(S.trips[0].id);
  search = { stations: load('search') ?? [t.from, t.to], at: null, board: null, error: null };
  loadSearch();
}

async function loadSearch() {
  const s = search, asked = [...s.stations], [a, b] = asked;
  if (a && b && a.uic !== b.uic) {
    try {
      const board = await call('GET', `board?from=${a.uic}&to=${b.uic}&change=${changeMin()}`);
      if (!samePair(s.stations, asked)) return; // gares changées entre-temps
      s.board = board; s.error = null;
      save('search', asked); // une seule, la dernière
    } catch (e) {
      if (!samePair(s.stations, asked)) return;
      s.error = e.status ? e.message : 'Le serveur ne répond pas.';
    }
  }
  if (search === s) paintFound();
}

/** Seulement les résultats : les champs au-dessus sont peut-être en cours de saisie. */
function paintFound() {
  const box = document.getElementById('found');
  if (box) box.innerHTML = viewFound();
}

const stationFields = (stations) => `<div class="fields"><div>${['Départ', 'Arrivée'].map((l, i) => `<label class="field">${l}<input data-st="${i}" value="${esc(stations[i]?.name)}" placeholder="Nom de la gare" autocomplete="off" enterkeyhint="search"></label><div class="sugg" id="sugg${i}" hidden></div>`).join('')}</div>
      <button class="round" data-act="swap" aria-label="Inverser les gares">${ICON.swap}</button></div>`;

function viewSearch() {
  if (!search) openSearch();
  const { stations, at } = search;
  return `<div class="back-row" style="justify-content:flex-start"><button class="round" data-act="back" aria-label="Retour">${ICON.back}</button><h2 class="title2">Chercher un trajet</h2></div>
    ${stationFields(stations)}
    <div class="chips"><button class="chip" aria-pressed="${at === null}" data-act="search-now">Maintenant</button><button class="chip" aria-pressed="${at !== null}" data-act="search-later">À une heure</button>${at === null ? '' : `<input type="time" aria-label="Partir à partir de" value="${hhmm(at)}" data-act="search-time">`}</div>
    <div id="found" class="list">${viewFound()}</div>`;
}

function viewFound() {
  const { stations: [a, b], at, board, error } = search, alert = error ? `<p role="alert">${esc(error)}</p>` : '';
  if (!a || !b) return '<p class="muted">Choisis deux gares dans la liste.</p>';
  if (a.uic === b.uic) return '<p class="muted">Choisis deux gares différentes.</p>';
  if (!board) return alert || '<p class="muted">Recherche des trains…</p>';
  const rides = nextRides(board, at, Date.now());
  if (!rides.length) return alert + '<p>Aucun train trouvé, direct ou avec un changement.</p>';
  let day = null;
  return `${alert}<div>${age(board)}</div>` + rides.map((t, i) => {
    const first = t.best && i > 0; // sinon, ça se voit déjà
    const head = t.day === day ? '' : `<h3 class="dir">${esc(t.day)}</h3>`;
    day = t.day;
    const wait = t.cancelled || t.wait >= 60 ? '' : t.wait < 1 ? 'dans moins d’1 min' : `dans ${t.wait} min`;
    const more = t.cancelled ? esc(t.cause) : t.via ? `Change à ${esc(t.via.name)} : ${hhmm(t.via.arr)} → ${hhmm(t.via.dep)}` : `Direct · ${t.mode === 'car' ? 'car' : 'train'} ${esc(t.num)}`;
    return `${head}<div class="tr wrap ${t.cancelled ? 'cancel' : t.best ? 'isbest' : ''}"><div class="c1"><div class="d">${t.delay ? `<span class="strike small">${t.planAt}</span>` : ''}<b>${t.depAt}</b></div><span class="muted small">→ ${t.arrAt} · ${t.lasts} min</span></div><span class="c2">${wait}</span>${status(t)}${more || first ? `<span class="more small muted">${first ? '<strong class="first">Arrive en premier</strong> · ' : ''}${more}</span>` : ''}</div>`;
  }).join('');
}

// --- Configuration -------------------------------------------------------------------------------

const defaultNotif = () => ({ before: true, lead: 60, ontime: true, veille: true, days: [true, true, true, true, true, false, false], pauseUntil: null });

function startConfig() {
  const old = config && structuredClone(config.trips);
  const trips = old ?? [{ id: 'aller', label: 'Aller', fav: null, notif: defaultNotif() }, { id: 'retour', label: 'Retour', fav: null, notif: defaultNotif() }];
  cfg = {
    step: 1, tab: trips[0].id, trips, first: !old, trains: {}, ontime: trips[0].notif.ontime,
    stations: old ? [trips[0].from, trips[0].to] : [null, null],
    home: trips[0].before ?? { mode: 'velo', min: 10 }, work: trips[0].after ?? { mode: 'pied', min: 5 },
  };
  if (location.hash !== '#config') location.hash = 'config';
  render();
}

async function loadTrains() {
  const [a, b] = cfg.stations, c = cfg;
  c.trains = {}; c.error = null;
  try {
    const lists = await Promise.all([[a, b], [b, a]].map(([x, y]) => call('GET', `trains?from=${x.uic}&to=${y.uic}`)));
    lists.forEach((l, i) => {
      const t = c.trips[i], target = t.fav ?? [8 * 60, 17 * 60 + 30][i];
      c.trains[t.id] = l;
      const near = l.reduce((m, x) => (!m || Math.abs(x.min - target) < Math.abs(m.min - target) ? x : m), null);
      t.fav = near?.min ?? null;
    });
    if (lists.some((l) => !l.length)) c.error = 'Aucun train direct entre ces deux gares.';
  } catch (e) { c.error = e.message || 'Le serveur ne répond pas.'; }
  if (cfg === c) { render(); scrollToPick(); }
}
const scrollToPick = () => document.querySelector('.pick[aria-selected="true"]')?.scrollIntoView({ block: 'center' });

function viewConfig() {
  const c = cfg, [out] = c.trips;
  let h = `<div class="cfg"><div class="progress" role="img" aria-label="Étape ${c.step} sur 4">${[1, 2, 3, 4].map((i) => `<span class="${i <= c.step ? 'on' : ''}"></span>`).join('')}</div>`, ready = true;
  if (c.step === 1) {
    ready = c.stations.every(Boolean) && c.stations[0].uic !== c.stations[1].uic;
    h += `<h2>Ton trajet</h2>${stationFields(c.stations)}`;
  } else if (c.step === 2) {
    const list = c.trains[c.tab], cur = c.trips.find((t) => t.id === c.tab);
    ready = !c.error && c.trips.every((t) => t.fav !== null && c.trains[t.id]);
    h += `<h2>Ton train</h2>${tabs(c.tab, 'cfg-tab')}`;
    h += c.error ? `<p role="alert">${esc(c.error)}</p>` : !list ? '<p class="muted">Recherche des trains…</p>'
      : `<div class="list scroll" role="listbox" aria-label="Trains">${list.map((x) => `<button class="pick" role="option" aria-selected="${x.min === cur.fav}" data-act="fav" data-v="${x.min}"><b>${x.dep}</b><span class="muted" style="flex:1">→ ${x.arr}${x.mode === 'car' ? ' · car' : ''}</span>${x.min === cur.fav ? '★' : ''}</button>`).join('')}</div>`;
  } else if (c.step === 3) {
    const tr = c.trains[out.id].find((x) => x.min === out.fav);
    h += '<h2>Porte à porte</h2>' + [['home', 'Entre chez toi et la gare'], ['work', 'Entre la gare et le travail']].map(([k, title]) => `<div class="box"><span class="muted small semi">${title}</span>${chips(MODES, c[k].mode, `data-act="mode" data-leg="${k}"`)}
      <div class="stepper"><button class="round" data-act="min" data-leg="${k}" data-v="-1" aria-label="Moins">−</button><b>${c[k].min} min</b><button class="round" data-act="min" data-leg="${k}" data-v="1" aria-label="Plus">+</button></div></div>`).join('');
    h += `<div class="row muted"><span>Pars <strong style="color:var(--fg)">${hm(out.fav - c.home.min - MARGIN)}</strong></span><span>Arrivée <strong style="color:var(--fg)">${hm(tr.arrMin + c.work.min)}</strong></span></div>`;
  } else {
    h += `<div style="margin-top:40px"><span class="pill ok big">${ICON.ok}</span><h2 style="margin-top:14px">Prévenu aussi quand tout va bien ?</h2><p class="muted">« ${hm(out.fav)} à l’heure »</p></div>
      <div class="list" role="radiogroup" aria-label="Notification à l’heure">${[[true, 'Oui'], [false, 'Non']].map(([v, l]) => `<button class="radio" role="radio" aria-checked="${c.ontime === v}" data-act="ontime" data-v="${v}">${l}<i aria-hidden="true"></i></button>`).join('')}</div>`;
  }
  h += `<div class="bottom"><button class="btn primary tall" id="next" data-act="next" ${ready ? '' : 'disabled'}>${c.step === 4 ? 'C’est parti' : 'Suivant'}</button>`;
  h += c.step > 1 ? '<button class="btn bare" data-act="prev">Précédent</button>' : c.first ? '' : '<button class="btn bare" data-act="cancel">Annuler</button>';
  return h + '</div></div>';
}

async function finishConfig() {
  const c = cfg, [a, b] = c.stations;
  c.trips.forEach((t, i) => Object.assign(t, i ? { from: b, to: a, before: c.work, after: c.home } : { from: a, to: b, before: c.home, after: c.work }));
  c.trips.forEach((t) => { t.notif.ontime = c.ontime; });
  // La permission doit être demandée dans la foulée de l'appui sur le bouton.
  const asked = askPush().catch((e) => e);
  setBoards(await fetchBoards(c.trips));
  config = { ...config, trips: c.trips };
  save('config', config);
  navigator.storage?.persist?.(); // seul exemplaire : demander au navigateur de ne pas l'effacer
  cfg = null;
  history.replaceState(null, '', '/');
  render();
  const err = await asked ?? await syncPush().catch((e) => e);
  if (err) flash(err.message);
  render();
}

// --- Navigation et actions -----------------------------------------------------------------------

function render() {
  const [view, id] = location.hash.slice(1).split('/');
  S = config && compute();
  if (config ? !S : !vapid) { $app.innerHTML = `<p class="muted">${esc(waiting) || (offline ? 'Le serveur ne répond pas. Nouvel essai dans une minute.' : 'Chargement…')}</p>`; return; }
  if (cfg) { $app.innerHTML = viewConfig(); return; }
  if (!config) return startConfig();
  if (view !== 'search') search = null;
  $app.innerHTML = view === 'search' ? viewSearch() : view === 'trip' ? viewTrip(tripOf(id)) : view === 'settings' ? viewSettings(tripOf(id)) : viewHome();
}

/** Nouvelles données : on met l'écran à jour sans interrompre une saisie. */
function tick() {
  if (cfg) return;
  if (search && document.getElementById('found')) paintFound(); else render();
}

window.addEventListener('hashchange', () => {
  if (cfg && location.hash !== '#config') cfg = null; // retour Android : on quitte la configuration
  render(); window.scrollTo(0, 0);
});

function saveNotif(change, id = location.hash.slice(1).split('/')[1]) {
  return saveTrips((trips) => change((trips.find((t) => t.id === id) ?? trips[0]).notif));
}
async function saveTrips(change) {
  const next = structuredClone(config);
  change(next.trips);
  config = next; save('config', config); render();
  try { await syncPush(); }
  catch (e) { flash(!(e instanceof TypeError) ? e.message : 'Enregistré sur le téléphone. Les notifications suivront au retour du réseau.'); }
  render();
}
const dateText = (iso) => new Date(`${iso}T12:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
const inDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };

function stationsChanged() {
  if (!cfg) { search.board = search.error = null; loadSearch(); }
  render();
}

const ACTIONS = {
  back: () => { location.hash = ''; },
  tab: (d) => { history.replaceState(null, '', `#settings/${d.id}`); render(); },
  toggle: (d) => saveNotif((n) => { n[d.v] = !n[d.v]; }),
  lead: (d) => saveNotif((n) => { n.lead = +d.v; }),
  change: (d) => { config = { ...config, change: +d.v }; save('config', config); render(); return refresh(); },
  day: (d) => saveNotif((n) => { n.days[+d.v] = !n.days[+d.v]; }),
  pause: () => saveNotif((n) => { n.pauseUntil = n.pauseUntil ? null : inDays(7); }),
  snooze: (d) => saveNotif((n) => {
    const skip = (n.skip ?? []).filter((x) => x >= dayOf(Date.now())); // les jours passés ne servent plus
    n.skip = skip.includes(d.v) ? skip.filter((x) => x !== d.v) : [...skip, d.v];
  }, d.id),
  until: () => { $until.value = ''; $until.min = inDays(0); $until.showPicker(); },
  resume: (d) => saveTrips((trips) => trips.forEach(({ notif: n }) => { if (n.pauseUntil === d.v) n.pauseUntil = null; })),
  push: async () => { await enablePush(); render(); flash('Notifications activées'); },
  test: async () => { await call('POST', 'watch/test'); },
  install: async () => { await installPrompt.prompt(); installPrompt = null; render(); },
  reconfig: startConfig,
  cancel: () => { cfg = null; location.hash = ''; render(); },
  swap: () => { (cfg ?? search).stations.reverse(); stationsChanged(); },
  station: (d) => { (cfg ?? search).stations[+d.i] = { uic: d.uic, name: d.name }; stationsChanged(); },
  'search-now': () => { search.at = null; render(); },
  'search-later': () => { search.at ??= Date.now(); render(); document.querySelector('[type=time]').focus(); },
  'cfg-tab': (d) => { cfg.tab = d.id; render(); scrollToPick(); },
  fav: (d) => { cfg.trips.find((t) => t.id === cfg.tab).fav = +d.v; const top = document.querySelector('.scroll').scrollTop; render(); document.querySelector('.scroll').scrollTop = top; },
  mode: (d) => { cfg[d.leg].mode = d.v; render(); },
  min: (d) => { cfg[d.leg].min = Math.max(0, Math.min(90, cfg[d.leg].min + +d.v)); render(); },
  ontime: (d) => { cfg.ontime = d.v === 'true'; render(); },
  prev: () => { cfg.step--; render(); scrollToPick(); },
  next: async () => {
    if (cfg.step === 4) return finishConfig();
    // Premier passage dans la liste : montrer aussi le retour avant de continuer.
    if (cfg.step === 2 && cfg.first && cfg.tab === cfg.trips[0].id) { cfg.tab = cfg.trips[1].id; render(); return scrollToPick(); }
    cfg.step++; render(); window.scrollTo(0, 0);
    if (cfg.step === 2) { cfg.tab = cfg.trips[0].id; loadTrains(); }
  },
};

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act], [data-go]');
  if (!b || b.tagName === 'INPUT') return;
  if (b.dataset.go) { location.hash = b.dataset.go; return; }
  try { await ACTIONS[b.dataset.act](b.dataset); } catch (err) { flash(err.message || 'Le serveur ne répond pas'); }
});

// Une pause longue (congés) vaut pour tous les trajets, et remplace les jours sautés un par un.
$until.addEventListener('change', () => {
  const day = $until.value;
  if (day >= inDays(0)) saveTrips((trips) => trips.forEach(({ notif: n }) => { n.pauseUntil = day; n.skip = (n.skip ?? []).filter((d) => d > day.replaceAll('-', '')); }));
});

document.addEventListener('change', (e) => {
  if (e.target.dataset.act === 'search-time' && e.target.value) { search.at = nextAt(e.target.value, Date.now()); paintFound(); }
  if (e.target.dataset.act === 'pause-date' && e.target.value) saveNotif((n) => { n.pauseUntil = e.target.value; });
});

// Un appui sur une gare déjà remplie la sélectionne : on tape directement la nouvelle.
document.addEventListener('focusin', (e) => { if (e.target.dataset.st) e.target.select(); });

let searchTimer;
document.addEventListener('input', (e) => {
  const i = e.target.dataset.st;
  if (i === undefined) return;
  (cfg ?? search).stations[i] = null;
  if (cfg) document.getElementById('next').disabled = true;
  else { search.board = search.error = null; paintFound(); }
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    const q = e.target.value.trim(), box = document.getElementById(`sugg${i}`);
    const list = q.length < 2 ? [] : await call('GET', `stations?q=${encodeURIComponent(q)}`).catch(() => { flash('Le serveur ne répond pas'); return []; });
    if (!box.isConnected || e.target.value.trim() !== q) return;
    box.hidden = !list.length;
    box.innerHTML = list.map((s) => `<button data-act="station" data-i="${i}" data-uic="${s.uic}" data-name="${esc(s.name)}">${esc(s.name)}</button>`).join('');
  }, 200);
});

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; tick(); });
window.addEventListener('appinstalled', () => { installPrompt = null; tick(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden) refresh(); }, 60_000);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.open !== undefined) { cfg = null; location.hash = e.data.open; refresh(); } });
}
if (location.hash === '#config') history.replaceState(null, '', '/');
render();
syncPush().catch(() => {}).then(tick); // l'abonnement a pu être renouvelé par le navigateur
refresh();
