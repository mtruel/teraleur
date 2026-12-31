import { viewPrivacy } from './privacy.js';
import { nextAt, nextRides } from './search.js';
import { dayOf, hhmm } from './time.js';
import { CHANGE, MARGIN, currentView, viewJson } from './trips.js';

const svg = (d, extra = '') => `<svg class="i" viewBox="0 0 24 24" ${extra || 'aria-hidden="true"'}>${d}</svg>`;
const label = (t) => `role="img" aria-label="${t}"`;
const ICON = {
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>'),
  bell: svg('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>'),
  back: svg('<path d="M15 18l-6-6 6-6"/>'),
  next: svg('<path d="M9 18l6-6-6-6"/>'),
  ok: svg('<path d="M20 6 9 17l-5-5"/>'),
  warn: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  bad: svg('<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>'),
  plan: '',
  swap: svg('<path d="M7 4v16M3 8l4-4 4 4M17 20V4M21 16l-4 4-4-4"/>'),
  change: svg('<circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="12" r="2.5"/><circle cx="12" cy="12" r="1.2"/><path d="M7.5 12h3.3M13.2 12h3.3"/>'),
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

const $app = document.getElementById('app'), $flash = document.getElementById('flash');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const hm = (m) => { m = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

// Tout ce qui te concerne reste ici, dans localStorage : trajets, temps de trajet, réglages.
const load = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));

let config = load('config');        // {trips: [...], change, direct}, seul exemplaire
let boards = load('boards') ?? {};  // derniers trains reçus, par trajet « gare-gare »
let S = null;                       // ce qu'on affiche, calculé à partir des deux
let vapid = null;                   // clé publique du serveur pour les notifications
let offline = false, waiting = null;
let cfg = null;        // configuration en cours de saisie
let search = null;     // recherche ponctuelle affichée : {stations, at, direct, board, error}, oubliée en quittant l'écran
let installPrompt = null, pushOn = false;
let picking = null;    // date de fin de pause en cours de choix
let legal = null, erasing = false; // page « Confidentialité » : éditeur du serveur, effacement à confirmer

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
const boardKey = (t) => [t.from.uic, t.to.uic, t.via?.uic].filter(Boolean).join('-');

/** Demande tous les trains entre les gares : cette requête ne dit ni lequel est le tien, ni d'où tu pars. */
async function fetchBoards(trips) {
  const keys = [...new Set(trips.map(boardKey))];
  return Object.fromEntries(await Promise.all(keys.map(async (k) => {
    const [from, to, via] = k.split('-');
    return [k, await call('GET', `board?from=${from}&to=${to}&change=${changeMin()}${via ? `&via=${via}` : ''}`)];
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
    return { id: t.id, view: b ? viewJson(currentView({ ...t, change: changeMin(), direct: config.direct }, b, now), now) : null };
  });
  // Le prochain trajet d'abord ; un trajet dont le train est parti passe après.
  trips.sort((a, b) => (a.view?.gone ?? true) - (b.view?.gone ?? true) || (a.view?.sort ?? 0) - (b.view?.sort ?? 0));
  return { trips, updatedAt: got[0].updatedAt, fresh: got.every((b) => b.fresh) };
}

// Statistiques : le serveur n'additionne que des totaux. Ce qui évite de compter deux fois reste ici.
const uncounted = () => !!load('uncounted'); // « Ne pas compter cet appareil » : plus rien n'est envoyé
const count = async (...names) => { if (!uncounted()) await call('POST', 'count', names); };
const PAUSE = 30 * 60_000; // au-delà, revenir dans l'appli est une nouvelle ouverture
const installedApp = () => navigator.standalone || matchMedia('(display-mode: standalone)').matches;

function countVisit() {
  if (document.hidden || uncounted()) return;
  const now = Date.now(), day = dayOf(now), last = load('visit') ?? {}, app = installedApp();
  const names = [now - (last.at ?? 0) > PAUSE && 'open', last.day !== day && 'device', app && last.app !== day && 'app'].filter(Boolean);
  save('visit', { at: now, day, app: app ? day : last.app });
  if (names.length) count(...names).catch(() => save('visit', last)); // hors ligne : nouvel essai dans une minute
  if (app) countInstall();
}

/** Une fois par appareil : à l'installation (Chrome), sinon à la première ouverture depuis l'écran d'accueil (iPhone). */
function countInstall() {
  if (uncounted() || load('installed')) return;
  save('installed', true);
  count('install').catch(() => localStorage.removeItem('installed'));
}

async function refresh() {
  countVisit();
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
  .map((t) => ({ id: t.id, from: t.from.uic, to: t.to.uic, fav: t.fav, via: t.via && { uic: t.via.uic, dep: t.via.dep }, change: changeMin(), notif: t.notif }));
const allowed = () => canPush() && Notification.permission === 'granted';
/** Ce que le serveur devrait savoir, ou null s'il ne doit plus rien avoir. */
const watched = () => { const list = watchList(); return allowed() && list.length ? JSON.stringify(list) : null; };

async function doSync() {
  // Le service worker écrit le texte des notifications : il lui faut le temps de trajet et la gare de changement.
  if ('caches' in window && config) {
    const mine = { secret, trips: config.trips.map(({ id, before, via }) => ({ id, before, direct: config.direct, via: via && { name: via.name } })) };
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

/**
 * Efface tout, le serveur d'abord : sans le secret, plus rien ne permettrait d'y retrouver ce téléphone.
 * Passe par la même file que syncPush, pour qu'un réglage en cours d'envoi ne réinscrive pas le téléphone après coup.
 */
function eraseAll() {
  const run = syncing.then(async () => {
    try { await call('DELETE', 'watch'); }
    catch { throw new Error('Rien n’a été effacé : le serveur ne répond pas. Veuillez réessayer dans un moment.'); }
    // L'adresse d'envoi cesse d'exister : même une vieille sauvegarde restaurée ne pourrait plus écrire ici.
    const reg = await navigator.serviceWorker?.getRegistration();
    await (await reg?.pushManager?.getSubscription())?.unsubscribe().catch(() => {});
    for (const n of await reg?.getNotifications?.() ?? []) n.close();
    if ('caches' in window) await caches.delete('telephone');
    localStorage.clear();
    sessionStorage.setItem('erased', '1');
    history.replaceState(null, '', '/');
    location.reload();
    await new Promise(() => {}); // rien ne doit se réenregistrer avant le rechargement
  });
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

/** Ce qui ne va pas : `broken` ne concerne que ton trajet, quand il a un changement. */
const badText = (t) => (t.broken && t.broken !== 'first' ? 'Correspondance ratée' : 'Supprimé');
const lateText = (t) => (t.delay || !t.via?.delay ? `+${t.delay} min` : `Correspondance +${t.via.delay} min`);

function pill(v, big) {
  const f = v.fav, c = `pill ${f.gone ? 'gone' : v.state}${big ? ' big' : ''}`;
  const text = f.gone ? 'Parti' : { ok: 'À l’heure', warn: lateText(f), plan: 'Prévu', bad: f.absent ? 'Ne circule pas' : badText(f) }[v.state];
  return `<span class="${c}">${big && !f.gone ? ICON[v.state] : ''}${text}</span>`;
}
const vehicle = (t) => `${t.mode === 'car' ? 'Car' : 'TER'} ${esc(t.num)}`;
const voie = (t) => (t.track ? `<span class="voie">Voie <b>${esc(t.track)}</b></span>` : '');
const vehicles = (t) => vehicle(t) + (t.via ? ` puis ${vehicle(t.via)}` : '');
/** Heure réelle, avec l'heure prévue barrée si elle a changé. */
const real = (plan, time) => (plan === time ? '' : `<span class="strike">${plan}</span> `) + `<b>${time}</b>`;
const waitText = ({ via, broken }) => (broken === 'second' ? `Le ${via.planDep} est supprimé` : via.wait < 0 ? `Le ${via.dep} part avant ton arrivée` : `${via.wait} min${broken ? ', trop juste' : ''}`);

/** Le changement en deux lignes : où, combien de temps, à quelles heures et sur quelles voies. */
const changeLine = (t) => `<span class="chg ${t.broken ? 'bad' : ''}"><span>Correspondance à ${esc(t.via.name)} · ${waitText(t)}</span><span class="chg-t">${real(t.via.planArr, t.via.arr)}${voie({ track: t.via.arrTrack })}<span aria-hidden="true">→</span>${real(t.via.planDep, t.via.dep)}${voie(t.via)}</span></span>`;

/** Un trajet avec changement, étape par étape. */
function legs(trip, t) {
  const v = t.via, stop = (time, name, track) => `<li><span class="h">${time}</span><span class="n">${esc(name)}</span>${voie({ track })}</li>`;
  return `<ol class="legs">${stop(real(t.plan, t.dep), trip.from.name, t.track)}<li class="ride">${vehicle(t)}</li>${stop(real(v.planArr, v.arr), v.name, v.arrTrack)}
    <li class="wait ${t.broken ? 'bad' : ''}">${t.broken ? '' : 'Correspondance · '}${waitText(t)}</li>${stop(real(v.planDep, v.dep), v.name, v.track)}<li class="ride">${vehicle(v)}</li>${stop(real(t.planArr, t.arr), trip.to.name, t.arrTrack)}</ol>`;
}

/** Correspondance ratée alors que tu es déjà dans le premier train : le suivant à prendre sur place. */
const rescue = ({ via }) => (via.next ? `<div class="best-line"><span>À ${esc(via.name)}, prends le <strong>${via.next.dep}</strong> ${voie(via.next)}</span><span>En gare à ${via.next.arr}</span></div>` : `<div class="muted">Pas d’autre train à ${esc(via.name)}.</div>`);
const viaText = (t) => (t.via ? ` <span class="small">via ${esc(t.via.name)}</span>` : '');
const dirLabel = (t, v) => esc(t.label) + (v?.dayLabel ? ` · ${esc(v.dayLabel)}` : '') + (v && v.day <= (t.notif.pauseUntil ?? '').replaceAll('-', '') ? ' · alertes en pause' : '');

function bigCard(t, v) {
  const f = v.fav, b = v.best, s = f.gone ? 'gone' : v.state;
  let h = `<section class="card ${s}" aria-label="${esc(t.label)}"><div class="card-head"><div>${pill(v, true)}<span class="dir">${dirLabel(t, v)}</span></div>
    <button class="round flat" data-go="settings/${t.id}" aria-label="Notifications ${esc(t.label)}">${ICON.bell}</button></div>`;
  if (s === 'bad') {
    const cut = f.broken && f.broken !== 'first';
    h += `<div><div class="hero-time"><span class="strike">${f.plan}</span><b class="bad ${cut ? 'long' : ''}">${f.absent ? 'Pas de train' : badText(f)}</b></div>${f.cause ? `<div class="muted">${esc(f.cause)}</div>` : ''}</div>`;
    if (cut) h += changeLine(f);
    h += f.aboard || (!b && f.via?.next) ? rescue(f) : b ? `<div class="best-line"><span>Meilleur choix : <strong>${b.dep}</strong>${viaText(b)} ${voie(b)}</span><span>Pars ${b.leave} · Arrivée ${b.door}</span></div>` : '<div class="muted">Pas d’autre train dans les 2 h.</div>';
  } else if (f.aboard) {
    const { via } = f;
    h += `<div><div class="muted">Correspondance à ${esc(via.name)}</div><div class="hero-time">${via.delay ? `<span class="strike">${via.planDep}</span>` : ''}<b class="${s}">${via.dep}</b></div><div class="row"><span class="muted">→ ${f.arr} · ${vehicle(via)}</span>${voie(via)}</div></div>
      <div class="foot"><span>Descends à <strong>${via.arr}</strong> ${voie({ track: via.arrTrack })}</span><span class="arr">Arrivée ${f.door}</span></div>`;
  } else {
    const sub = [`→ ${f.arr}`, f.via ? '' : vehicle(f), s === 'warn' && esc(f.cause)].filter(Boolean).join(' · ');
    h += `<div><div class="hero-time">${f.delay ? `<span class="strike">${f.plan}</span>` : ''}<b class="${f.delay ? s : ''}">${f.dep}</b></div><div class="row"><span class="muted">${sub}</span>${s === 'gone' ? '' : voie(f)}</div></div>${f.via ? changeLine(f) : ''}
      <div class="foot"><span>Pars ${f.delay ? `<span class="strike">${f.planLeave}</span> ` : ''}<strong>${f.leave}</strong></span>
      <span class="steps">${ICON[t.before.mode]}<span aria-hidden="true">›</span>${ICON[f.mode]}<span aria-hidden="true">›</span>${f.via ? `${ICON[f.via.mode]}<span aria-hidden="true">›</span>` : ''}${ICON[t.after.mode]}</span><span class="arr">Arrivée ${f.door}</span></div>`;
    if (v.faster && (s === 'warn' || s === 'gone')) h += `<div class="best-line"><span>${s === 'gone' ? 'Prochain' : 'Plus rapide'} : <strong>${b.dep}</strong>${viaText(b)} ${voie(b)}</span><span>Pars ${b.leave} · Arrivée ${b.door}</span></div>`;
  }
  const alt = s === 'warn' || s === 'bad';
  return `${h}<button class="btn ${alt ? 'primary' : ''}" data-go="trip/${t.id}">${alt ? 'Alternatives' : 'Autres trains'}</button></section>`;
}

function miniCard(t, v) {
  const f = v.fav;
  return `<button class="mini ${f.gone ? '' : v.state}" data-go="trip/${t.id}"><span class="col"><span class="dir">${dirLabel(t, v)}</span><span class="tm">${f.delay ? `<span class="strike small">${f.plan}</span> ` : ''}${f.dep} → ${f.arr}${viaText(f)}</span></span>${f.gone ? '' : voie(f)}${pill(v)}${ICON.next}</button>`;
}

function viewHome() {
  let h = `<header class="top"><div class="t"><h1>TERaleur</h1>${age(S)}</div><button class="round" data-go="settings/${S.trips[0].id}" aria-label="Réglages">${ICON.gear}</button></header>`;
  S.trips.forEach(({ id, view }, i) => {
    const t = tripOf(id);
    h += !view ? `<section class="card"><span class="dir">${esc(t.label)}</span>Aucun horaire trouvé pour les prochains jours.</section>` : i === 0 ? bigCard(t, view) : miniCard(t, view);
  });
  h += '<button class="btn" data-go="search">Trajet ponctuel</button>';
  if (installPrompt) h += '<button class="btn" data-act="install">Installer l’appli</button>';
  return h;
}

const backRow = (id) => `<div class="back-row"><button class="round" data-act="back" aria-label="Retour">${ICON.back}</button>${age(S)}<button class="round" data-go="settings/${id}" aria-label="Notifications">${ICON.bell}</button></div>`;

function viewTrip(t) {
  const v = viewOf(t.id);
  const head = `<div class="stick">${backRow(t.id)}<div><h2 class="title2">${esc(t.from.name)} → ${esc(t.to.name)}</h2>${v?.dayLabel ? `<div class="dir" style="margin-top:4px">${esc(v.dayLabel)}</div>` : ''}</div></div>`;
  if (!v) return head + '<p>Aucun horaire trouvé pour les prochains jours.</p>';
  const f = v.fav, b = v.best;
  let h = ''; // ce qu'il faut savoir sur ton train, juste au-dessus de lui dans la liste
  if (!f.gone && (v.state === 'warn' || v.state === 'bad')) {
    h += `<div class="banner ${v.state}">${ICON[v.state]}<div class="col"><b>${f.plan} ${f.absent ? 'ne circule pas' : v.state === 'bad' ? `: ${badText(f).toLowerCase()}` : `: ${lateText(f).toLowerCase()}`}</b>${f.cause ? `<span>${esc(f.cause)}</span>` : ''}</div></div>`;
  }
  if (f.via) h += `<div class="box"><span class="semi">Ton trajet</span>${legs(t, f)}</div>`;
  if (f.aboard && f.broken) h += rescue(f);
  if (b && !(f.via && b.fav) && (v.faster || v.state === 'warn') && (f.gone || v.state !== 'ok')) {
    h += `<div class="best"><span class="eyebrow">${f.gone ? 'Prochain possible' : 'Meilleur choix'}</span><div class="row"><span>${b.delay ? `<span class="strike">${b.plan}</span> ` : ''}<b>${b.dep} → ${b.arr}</b></span>${status(b)}</div>${b.via ? legs(t, b) : ''}<div class="row"><span>Pars <strong>${b.leave}</strong></span>${b.via ? '' : voie(b)}<span>Arrivée <strong>${b.door}</strong></span></div></div>`;
  }
  return head + '<div class="list" role="list">' + v.trains.map((t) => {
    const cls = t.cancelled ? 'cancel' : t.gone || t.late ? 'past' : t.fav ? 'fav' : t.best && v.state !== 'ok' && v.state !== 'plan' ? 'isbest' : '';
    const mid = t.cancelled || t.gone ? '' : t.aboard ? 'En route' : t.late ? 'Trop tard' : `Pars ${t.leave}`;
    const row = `<div class="tr ${t.via ? 'wrap' : ''} ${cls}"><div class="c1"><div class="d">${t.delay ? `<span class="strike small">${t.plan}</span>` : ''}<b>${t.fav ? '<span aria-label="Ton train">★</span> ' : ''}${t.dep}</b></div><span class="muted small">→ ${t.arr}${t.mode === 'car' || t.via?.mode === 'car' ? ' · car' : ''}</span></div><span class="c2">${mid}${t.gone ? '' : voie(t)}</span>${status(t)}${t.via && !t.fav ? `<span class="more small">${changeLine(t)}</span>` : ''}</div>`;
    return t.fav ? `<div class="list" id="mine" role="listitem">${h}${row}</div>` : `<div role="listitem">${row}</div>`;
  }).join('') + '</div>';
}

function status(t) {
  const [c, text] = t.cancelled ? ['bad', t.absent ? 'Pas de train' : badText(t)] : t.gone ? ['gone', t.delay || t.via?.delay ? `Parti · ${lateText(t)}` : 'Parti'] : t.delay || t.via?.delay ? [t.late ? 'gone' : 'warn', lateText(t)] : t.live ? [t.late ? 'gone' : 'ok', 'À l’heure'] : ['plan', 'Prévu'];
  return `<span class="pill ${c}">${text}</span>`;
}

const chips = (list, on, attrs) => `<div class="chips">${list.map(([k, text]) => `<button class="chip" aria-pressed="${on === k}" ${attrs} data-v="${k}">${text}</button>`).join('')}</div>`;
const tabs = (cur, act) => `<div class="tabs" role="tablist">${(cfg ?? config).trips.map((t) => `<button role="tab" aria-selected="${t.id === cur}" data-act="${act}" data-id="${t.id}">${esc(t.label)}</button>`).join('')}</div>`;

/** Fin de la pause en cours, sinon null. La pause vaut pour tous les trajets. */
const pausedUntil = () => config.trips.map((t) => t.notif.pauseUntil).filter((d) => d >= inDays(0)).sort().at(-1) ?? null;
const dateText = (iso) => new Date(`${iso}T12:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

function pauseBox(until) {
  if (until) return `<div class="box paused"><span class="col"><strong>Alertes en pause</strong><span>Jusqu’au ${dateText(until)} inclus</span></span><button class="btn" data-act="resume">Reprendre</button></div>`;
  const pick = picking === null ? '' : `<div class="pause-pick"><label class="field">Dernier jour sans alerte<input type="date" id="pause-date" value="${picking}" min="${inDays(0)}"></label><button class="btn primary" data-act="pause-set">Mettre en pause</button></div>`;
  return `<div class="box"><span class="semi">Mettre les alertes en pause</span>
    <div class="chips"><button class="chip" data-act="pause">Jusqu’à demain inclus</button><button class="chip" data-act="pause-pick" aria-expanded="${picking !== null}">Choisir une date</button></div>${pick}</div>`;
}

/** Le même réglage pour les trajets habituels (configuration et réglages) et la recherche ponctuelle. */
const allowChanges = (direct) => `<div class="toggles"><div class="tg">${ICON.change}<span class="col"><span class="semi">Autoriser les correspondances</span><span class="muted small">${direct ? 'Trains directs seulement' : 'Une correspondance au plus'}</span></span><button class="sw" role="switch" aria-checked="${!direct}" aria-label="Autoriser les correspondances" data-act="direct"><span></span></button></div></div>`;

function viewSettings(t) {
  const n = t.notif, until = pausedUntil();
  const sw = (key, title, hint) => `<div class="tg"><span class="col"><span class="semi">${title}</span><span class="muted small">${hint}</span></span><button class="sw" role="switch" aria-checked="${!!n[key]}" aria-label="${title}" data-act="toggle" data-v="${key}"><span></span></button></div>`;
  const changes = !config.direct || config.trips.some((x) => x.via);
  let h = `<div class="back-row" style="justify-content:flex-start"><button class="round" data-act="back" aria-label="Retour">${ICON.back}</button><h2 class="title2">Réglages</h2></div>`;
  h += pushOn ? '' : '<div class="box"><span><strong>Notifications coupées sur cet appareil.</strong></span><button class="btn primary" data-act="push">Activer les notifications</button></div>';
  h += pauseBox(until) + tabs(t.id, 'tab') + `<div class="group${until ? ' off' : ''}"${until ? ' inert' : ''}><span class="semi">${esc(t.label)} · ${hm(t.fav)}</span>`;
  h += `<div class="toggles">${sw('before', 'Retard ou suppression', 'Avant le départ')}${sw('ontime', 'À l’heure', 'Quand tout va bien')}${sw('veille', 'La veille', 'Train supprimé demain · dès 18:00')}</div>`;
  h += `<div class="box"><span class="semi">Me prévenir avant le départ</span>${chips(LEADS, n.lead, 'data-act="lead"')}</div>`;
  h += `<div class="box"><span class="semi">Jours</span><div class="days">${DAYS.map((d, i) => `<button class="chip" aria-pressed="${n.days[i]}" aria-label="${d}" data-act="day" data-v="${i}">${d[0].toUpperCase()}</button>`).join('')}</div></div>`;
  h += '</div>';
  h += allowChanges(config.direct);
  if (changes) h += `<div class="box"><span class="col"><span class="semi">Temps de correspondance</span><span class="muted small">Au minimum, pour tous les trajets</span></span>${chips(CHANGES, changeMin(), 'data-act="change"')}</div>`;
  if (pushOn) h += '<button class="btn" data-act="test">Envoyer une notification d’essai</button>';
  h += '<button class="btn" data-act="reconfig">Refaire la configuration</button>';
  if (installPrompt) h += '<button class="btn" data-act="install">Installer l’appli</button>';
  h += '<button class="btn" data-go="confidentialite">Confidentialité et mentions légales</button>';
  return h + '<p class="credit">Données : <a href="https://transport.data.gouv.fr/datasets/horaires-sncf" rel="noreferrer">SNCF, via transport.data.gouv.fr</a> (licence ODbL). <a href="https://github.com/mtruel/teraleur" rel="noreferrer">Code source</a> (licence AGPL-3.0).</p>';
}

// --- Recherche ponctuelle -------------------------------------------------------------------------

const samePair = (a, b) => a?.[0]?.uic === b?.[0]?.uic && a?.[1]?.uic === b?.[1]?.uic;

/** Repart de la dernière recherche, sinon du prochain trajet habituel. Toujours « maintenant ». */
function openSearch() {
  count('search').catch(() => {});
  const t = tripOf(S.trips[0].id);
  search = { stations: load('search') ?? [t.from, t.to], at: null, direct: !!load('searchDirect'), board: null, error: null };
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
  const { stations, at, direct } = search;
  return `<div class="back-row" style="justify-content:flex-start"><button class="round" data-act="back" aria-label="Retour">${ICON.back}</button><h2 class="title2">Trajet ponctuel</h2></div>
    ${stationFields(stations)}
    ${allowChanges(direct)}
    <div class="chips"><button class="chip" aria-pressed="${at === null}" data-act="search-now">Maintenant</button><button class="chip" aria-pressed="${at !== null}" data-act="search-later">À une heure</button>${at === null ? '' : `<input type="time" aria-label="Partir à partir de" value="${hhmm(at)}" data-act="search-time">`}</div>
    <div id="found" class="list">${viewFound()}</div>`;
}

function viewFound() {
  const { stations: [a, b], at, board, error } = search, alert = error ? `<p role="alert">${esc(error)}</p>` : '';
  if (!a || !b) return '<p class="muted">Choisis deux gares dans la liste.</p>';
  if (a.uic === b.uic) return '<p class="muted">Choisis deux gares différentes.</p>';
  if (!board) return alert || '<p class="muted">Recherche des trains…</p>';
  const rides = nextRides(board, at, Date.now(), search.direct);
  if (!rides.length) return `${alert}<p>Aucun train ${search.direct ? 'direct trouvé.' : 'trouvé, direct ou avec une correspondance.'}</p>`;
  let day = null;
  return `${alert}<div>${age(board)}</div>` + rides.map((t, i) => {
    const first = t.best && i > 0; // sinon, ça se voit déjà
    const head = t.day === day ? '' : `<h3 class="dir">${esc(t.day)}</h3>`;
    day = t.day;
    const wait = t.cancelled || t.wait >= 60 ? '' : t.wait < 1 ? 'dans moins d’1 min' : `dans ${t.wait} min`;
    const more = t.cancelled ? esc(t.cause) : t.via ? vehicles(t) : `Direct · ${t.mode === 'car' ? 'car' : 'train'} ${esc(t.num)}`;
    return `${head}<div class="tr wrap ${t.cancelled ? 'cancel' : t.best ? 'isbest' : ''}"><div class="c1"><div class="d">${t.delay ? `<span class="strike small">${t.planAt}</span>` : ''}<b>${t.depAt}</b></div><span class="muted small">→ ${t.arrAt} · ${t.lasts} min</span></div><span class="c2">${wait}${voie(t)}</span>${status(t)}${more || first ? `<span class="more small muted">${first ? '<strong class="first">Arrive en premier</strong> · ' : ''}${more}</span>` : ''}${t.via ? `<span class="more small">${changeLine(t)}</span>` : ''}</div>`;
  }).join('');
}

// --- Configuration -------------------------------------------------------------------------------

const defaultNotif = () => ({ before: true, lead: 60, ontime: true, veille: true, days: [true, true, true, true, true, false, false], pauseUntil: null });

function startConfig() {
  const old = config && structuredClone(config.trips);
  const trips = old ?? [{ id: 'aller', label: 'Aller', fav: null, notif: defaultNotif() }, { id: 'retour', label: 'Retour', fav: null, notif: defaultNotif() }];
  cfg = {
    step: 1, tab: trips[0].id, trips, first: !old, direct: !!config?.direct, trains: {}, ontime: trips[0].notif.ontime,
    stations: old ? [trips[0].from, trips[0].to] : [null, null],
    home: trips[0].before ?? { mode: 'velo', min: 10 }, work: trips[0].after ?? { mode: 'pied', min: 5 },
  };
  if (location.hash !== '#config') location.hash = 'config';
  render();
}

/** Le train choisi, ou les deux s'il y a un changement : la gare et l'heure du second. */
const pick = (t, x) => { t.fav = x.min; t.via = x.via && { uic: x.via.uic, name: x.via.name, dep: x.via.min }; };
const isPick = (t, x) => x.min === t.fav && x.via?.uic === t.via?.uic && x.via?.min === t.via?.dep;

async function loadTrains() {
  const [a, b] = cfg.stations, c = cfg;
  c.trains = {}; c.error = null;
  try {
    const lists = await Promise.all([[a, b], [b, a]].map(([x, y]) => call('GET', `trains?from=${x.uic}&to=${y.uic}${c.direct ? '' : `&change=${changeMin()}`}`)));
    lists.forEach((l, i) => {
      const t = c.trips[i], target = t.fav ?? [8 * 60, 17 * 60 + 30][i];
      c.trains[t.id] = l;
      // Sans choix déjà fait, un changement doit tomber nettement mieux qu'un direct pour être présélectionné.
      const off = (x) => (isPick(t, x) ? -1 : Math.abs(x.min - target) + (x.via ? 15 : 0));
      const near = l.reduce((m, x) => (!m || off(x) < off(m) ? x : m), null);
      if (near) pick(t, near); else t.fav = null;
    });
    if (lists.some((l) => !l.length)) c.error = c.direct ? 'Aucun train direct entre ces deux gares.' : 'Aucun train entre ces deux gares, même avec une correspondance.';
  } catch (e) { c.error = e.message || 'Le serveur ne répond pas.'; }
  if (cfg === c) { render(); scrollToPick(); }
}
const scrollToPick = () => document.querySelector('.pick[aria-selected="true"]')?.scrollIntoView({ block: 'center' });

function viewConfig() {
  const c = cfg, [out] = c.trips;
  let h = `<div class="cfg"><div class="progress" role="img" aria-label="Étape ${c.step} sur 4">${[1, 2, 3, 4].map((i) => `<span class="${i <= c.step ? 'on' : ''}"></span>`).join('')}</div>`, ready = true;
  if (c.step === 1) {
    ready = c.stations.every(Boolean) && c.stations[0].uic !== c.stations[1].uic;
    h += `<h2>Ton trajet</h2>${stationFields(c.stations)}${allowChanges(c.direct)}`;
  } else if (c.step === 2) {
    const list = c.trains[c.tab], cur = c.trips.find((t) => t.id === c.tab);
    ready = !c.error && c.trips.every((t) => t.fav !== null && c.trains[t.id]);
    h += `<h2>Ton train</h2>${tabs(c.tab, 'cfg-tab')}`;
    h += c.error ? `<p role="alert">${esc(c.error)}</p>${c.direct && Object.keys(c.trains).length ? '<button class="btn" data-act="direct">Autoriser les correspondances</button>' : ''}` : !list ? '<p class="muted">Recherche des trains…</p>'
      : `<div class="list scroll" role="listbox" aria-label="Trains">${list.map((x, i) => `<button class="pick" role="option" aria-selected="${isPick(cur, x)}" data-act="fav" data-v="${i}"><b>${x.dep}</b><span class="muted col">→ ${x.arr}${x.mode === 'car' ? ' · car' : ''}${x.via ? `<span class="small">${esc(x.via.name)} ${x.via.arr} → ${x.via.dep} · ${x.via.wait} min</span>` : ''}</span>${isPick(cur, x) ? '★' : ''}</button>`).join('')}</div>`;
  } else if (c.step === 3) {
    const tr = c.trains[out.id].find((x) => isPick(out, x));
    h += '<h2>Porte à porte</h2>' + [['home', 'Entre chez toi et la gare'], ['work', 'Entre la gare et le travail']].map(([k, title]) => `<div class="box"><span class="muted small semi">${title}</span>${chips(MODES, c[k].mode, `data-act="mode" data-leg="${k}"`)}
      <div class="stepper"><button class="round" data-act="min" data-leg="${k}" data-v="-1" aria-label="Moins">−</button><b>${c[k].min} min</b><button class="round" data-act="min" data-leg="${k}" data-v="1" aria-label="Plus">+</button></div></div>`).join('');
    h += `<div class="row muted"><span>Pars <strong style="color:var(--fg)">${hm(out.fav - c.home.min - MARGIN)}</strong></span><span>Arrivée <strong style="color:var(--fg)">${hm(tr.arrMin + c.work.min)}</strong></span></div>`;
  } else {
    h += `<div style="margin-top:40px"><span class="pill ok big">${ICON.ok}</span><h2 style="margin-top:14px">Prévenu aussi quand tout va bien ?</h2><p class="muted">« ${hm(out.fav)} à l’heure »</p></div>
      <div class="list" role="radiogroup" aria-label="Notification à l’heure">${[[true, 'Oui'], [false, 'Non']].map(([v, l]) => `<button class="radio" role="radio" aria-checked="${c.ontime === v}" data-act="ontime" data-v="${v}">${l}<i aria-hidden="true"></i></button>`).join('')}</div>`;
  }
  h += `<div class="bottom"><button class="btn primary tall" id="next" data-act="next" ${ready ? '' : 'disabled'}>${c.step === 4 ? 'C’est parti' : 'Suivant'}</button>`;
  if (c.step === 1) h += '<p class="credit">Le serveur enregistre le trajet uniquement pour envoyer les notifications. <a href="#confidentialite">Confidentialité et mentions légales</a></p>';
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
  config = { ...config, trips: c.trips, direct: c.direct };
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
  if (view === 'confidentialite') {
    $app.innerHTML = `<div class="back-row" style="justify-content:flex-start"><button class="round" data-act="leave" aria-label="Retour">${ICON.back}</button><h2 class="title2">Confidentialité et mentions légales</h2></div><div class="legal">${viewPrivacy(legal, erasing, esc, uncounted())}</div>`;
    if (!legal) call('GET', 'legal').then((l) => { legal = l; if (onPrivacy()) render(); }).catch(() => {});
    return;
  }
  S = config && compute();
  if (config ? !S : !vapid) { $app.innerHTML = `<p class="muted">${esc(waiting) || (offline ? 'Le serveur ne répond pas. Nouvel essai dans une minute.' : 'Chargement…')}</p>`; return; }
  if (cfg) { $app.innerHTML = viewConfig(); return; }
  if (!config) return startConfig();
  if (view !== 'search') search = null;
  $app.innerHTML = view === 'search' ? viewSearch() : view === 'trip' ? viewTrip(tripOf(id)) : view === 'settings' ? viewSettings(tripOf(id)) : viewHome();
  center(view === 'trip' && `${id} ${viewOf(tripOf(id).id)?.day}`);
}

const onPrivacy = () => location.hash === '#confidentialite';

/** À l'ouverture d'un trajet, amène ton train au milieu de l'écran. Ensuite, on ne touche plus au défilement. */
let centered = false;
function center(key) {
  if (key && key !== centered) document.getElementById('mine')?.scrollIntoView({ block: 'center' });
  centered = key;
}

/** Nouvelles données : on met l'écran à jour sans interrompre une saisie. */
function tick() {
  if (cfg || picking !== null || onPrivacy()) return;
  if (search && document.getElementById('found')) paintFound(); else render();
}

window.addEventListener('hashchange', () => {
  picking = null; erasing = false;
  if (cfg && !['#config', '#confidentialite'].includes(location.hash)) cfg = null; // retour Android : on quitte la configuration
  window.scrollTo(0, 0); render();
});

function saveNotif(change) {
  const [, id] = location.hash.slice(1).split('/');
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
const pauseAll = (day) => { picking = null; return saveTrips((trips) => trips.forEach((t) => { t.notif.pauseUntil = day; })); };
const inDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };

function stationsChanged() {
  if (!cfg) { search.board = search.error = null; loadSearch(); }
  render();
}

const ACTIONS = {
  back: () => { location.hash = ''; },
  leave: () => { location.hash = cfg ? 'config' : config ? `settings/${config.trips[0].id}` : ''; },
  'erase-ask': () => { erasing = !erasing; render(); },
  erase: eraseAll,
  uncount: () => {
    save('uncounted', !uncounted());
    if (uncounted()) localStorage.removeItem('visit'); else countVisit();
    render();
  },
  tab: (d) => { history.replaceState(null, '', `#settings/${d.id}`); render(); },
  toggle: (d) => saveNotif((n) => { n[d.v] = !n[d.v]; }),
  lead: (d) => saveNotif((n) => { n.lead = +d.v; }),
  change: (d) => { config = { ...config, change: +d.v }; save('config', config); render(); return refresh(); },
  direct: () => {
    if (cfg) { cfg.direct = !cfg.direct; render(); return cfg.step === 2 && loadTrains(); }
    if (search) { search.direct = !search.direct; save('searchDirect', search.direct); return render(); }
    config = { ...config, direct: !config.direct }; save('config', config); render();
    return syncPush(); // les notifications ne doivent plus proposer de changement
  },
  day: (d) => saveNotif((n) => { n.days[+d.v] = !n.days[+d.v]; }),
  pause: () => pauseAll(inDays(1)),
  'pause-pick': () => {
    picking = picking === null ? inDays(7) : null; render();
    // Une fois le champ dessiné, sinon le calendrier s'ouvre dans un coin. Sans calendrier, le champ visible suffit.
    requestAnimationFrame(() => requestAnimationFrame(() => { try { document.getElementById('pause-date')?.showPicker(); } catch { /* rien */ } }));
  },
  'pause-set': () => {
    if (!(picking >= inDays(0))) throw new Error('Choisis une date à partir d’aujourd’hui');
    return pauseAll(picking);
  },
  resume: () => pauseAll(null),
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
  fav: (d) => { pick(cfg.trips.find((t) => t.id === cfg.tab), cfg.trains[cfg.tab][+d.v]); const top = document.querySelector('.scroll').scrollTop; render(); document.querySelector('.scroll').scrollTop = top; },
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

document.addEventListener('change', (e) => {
  if (e.target.dataset.act === 'search-time' && e.target.value) { search.at = nextAt(e.target.value, Date.now()); paintFound(); }
});

// Un appui sur une gare déjà remplie la sélectionne : on tape directement la nouvelle.
document.addEventListener('focusin', (e) => { if (e.target.dataset.st) e.target.select(); });

let searchTimer;
document.addEventListener('input', (e) => {
  if (e.target.id === 'pause-date') { picking = e.target.value; return; }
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
window.addEventListener('appinstalled', () => { installPrompt = null; countInstall(); tick(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden) refresh(); }, 60_000);

// Effacé depuis un autre onglet : ne pas garder ici, puis réenregistrer, ce qui vient de l'être.
window.addEventListener('storage', (e) => { if (e.key === null) location.reload(); });

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.open !== undefined) { cfg = null; location.hash = e.data.open; refresh(); } });
}
if (location.hash === '#config') history.replaceState(null, '', '/');
render();
if (sessionStorage.getItem('erased')) { sessionStorage.removeItem('erased'); flash('Vos données ont été effacées.'); }
syncPush().catch(() => {}).then(tick); // l'abonnement a pu être renouvelé par le navigateur
refresh();
