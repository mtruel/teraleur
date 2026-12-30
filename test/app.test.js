import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, epoch, hhmm } from '../server/time.js';
import { readAlerts } from '../server/realtime.js';
import { currentView, tripDay, viewJson } from '../server/trips.js';
import { decide, watch } from '../server/notify.js';
import { cleanConfig } from '../server/store.js';

const A = '87000001', B = '87000002', DAY = '20270105'; // un mardi
const at = (h, m, day = DAY) => epoch(day, h * 3600 + m * 60);
const T = (h, m, dates = [DAY]) => ({ id: `T${h}${m}`, num: `8${h}${m}`, mode: 'train', from: A, to: B, dep: h * 3600 + m * 60, arr: h * 3600 + m * 60 + 720, dates: new Set(dates) });
const direct = [T(7, 17), T(7, 32), T(7, 47), T(8, 2), T(8, 17), T(8, 32)];
const trip = (notif = {}) => ({
  id: 'aller', label: 'Aller', from: { uic: A, name: 'A' }, to: { uic: B, name: 'B' }, fav: 482, before: { mode: 'velo', min: 10 }, after: { mode: 'pied', min: 6 },
  notif: { before: true, ontime: true, veille: true, lead: 60, days: [true, true, true, true, true, false, false], pauseUntil: null, ...notif },
});
/** Temps réel : {T82: 10} = 10 min de retard, 'x' = supprimé. */
const rt = (spec = {}, alerts = {}) => ({
  fresh: true, at: 0, alerts: new Map(Object.entries(alerts)),
  updates: new Map(direct.map((t) => {
    const d = spec[t.id], s = (typeof d === 'number' ? d : 0) * 60;
    return [`${t.id}|${DAY}`, { id: t.id, date: DAY, added: false, cancelled: d === 'x', stops: [{ uic: A, dep: epoch(DAY, t.dep + s), arr: null }, { uic: B, dep: null, arr: epoch(DAY, t.arr + s) }] }];
  })),
});
const none = { fresh: true, at: 0, alerts: new Map(), updates: new Map() };
const see = (r, now = at(7, 10), t = trip()) => viewJson(tripDay(t, direct, r, DAY, now), now);

test('train à l’heure', () => {
  const v = see(rt());
  assert.equal(v.state, 'ok');
  assert.deepEqual([v.fav.dep, v.fav.leave, v.fav.arr, v.fav.door], ['08:02', '07:48', '08:14', '08:20']);
});

test('sans temps réel, on dit « prévu », pas « à l’heure »', () => {
  assert.equal(see(none).state, 'plan');
  assert.equal(see({ ...rt({ T82: 10 }), fresh: false }).state, 'plan');
});

test('retard : nouvelle heure de départ de chez soi', () => {
  const v = see(rt({ T82: 10 }));
  assert.equal(v.state, 'warn');
  assert.deepEqual([v.fav.plan, v.fav.dep, v.fav.planLeave, v.fav.leave], ['08:02', '08:12', '07:48', '07:58']);
});

test('supprimé : le train précédent en retard devient le meilleur choix', () => {
  const v = see(rt({ T82: 'x', T747: 20 }));
  assert.equal(v.state, 'bad');
  assert.equal(v.best.dep, '08:07');
  assert.deepEqual(v.trains.map((t) => t.dep), ['07:17', '07:32', '08:02', '08:07', '08:17', '08:32']);
});

test('un train qu’on n’a plus le temps d’attraper n’est jamais proposé', () => {
  const v = see(rt({ T82: 'x' }), at(7, 40));
  assert.equal(v.trains.find((t) => t.plan === '07:47').late, true);
  assert.equal(v.best.dep, '08:17');
});

test('gare sautée = train supprimé', () => {
  const r = rt();
  r.updates.get(`T82|${DAY}`).stops[1].skipped = true;
  assert.equal(see(r).state, 'bad');
});

test('jour sans ce train', () => {
  const day = addDays(DAY, 1), d = [T(9, 2, [day])];
  const v = viewJson(tripDay(trip(), d, none, day, at(18, 0)), at(18, 0));
  assert.deepEqual([v.fav.absent, v.dayLabel, v.best.dep], [true, 'demain', '09:02']);
});

test('info trafic : suppression annoncée la veille, avec la cause', () => {
  const list = [{ header: 'Conditions météorologiques : Votre TER du 06/01 sera supprimé.', text: '' }];
  assert.deepEqual(readAlerts(list, '20270106', false), { cancelled: true, cause: 'Conditions météorologiques' });
  assert.deepEqual(readAlerts(list, DAY, true), { cancelled: false, cause: null });
  assert.equal(readAlerts([{ header: ' : Votre TER du 06/01 sera supprimé.', text: '' }], '20270106', false).cancelled, true);
});

test('le trajet passe au prochain jour coché une heure après le départ', () => {
  const fri = '20270108', mon = '20270111', d = [T(8, 2, [fri, '20270109', mon])];
  assert.equal(currentView(trip(), d, none, at(8, 30, fri)).day, fri);
  assert.equal(currentView(trip(), d, none, at(9, 3, fri)).day, mon);
});

test('changement d’heure', () => {
  assert.equal(hhmm(epoch('20270328', 8 * 3600)), '08:00');
  assert.equal(hhmm(epoch('20271031', 8 * 3600)), '08:00');
});

test('fenêtre de surveillance', () => {
  assert.equal(watch(trip(), at(7, 1)), null);
  assert.deepEqual(watch(trip(), at(7, 2)), { kind: 'before', day: DAY });
  assert.equal(watch(trip({ pauseUntil: '2027-01-05' }), at(7, 2)), null);
  assert.deepEqual(watch(trip(), at(18, 0)), { kind: 'veille', day: '20270106' });
  assert.equal(watch(trip(), at(18, 0, '20270108')), null); // demain samedi
});

/** Rejoue une matinée et renvoie les titres envoyés. */
function play(steps, notif) {
  const t = trip(notif), out = [];
  let prev;
  for (const [h, m, r] of steps) {
    const now = at(h, m), { message, next } = decide('before', t, tripDay(t, direct, r, DAY, now), prev, now);
    if (message) out.push(message.title);
    prev = next && JSON.parse(JSON.stringify(next));
  }
  return out;
}

test('une seule notification quand tout va bien', () => {
  assert.deepEqual(play([[7, 2, rt()], [7, 3, rt()], [7, 40, rt()], [8, 2, rt()]]), ['08:02 à l’heure']);
  assert.deepEqual(play([[7, 2, rt()], [7, 3, rt()]], { ontime: false }), []);
});

test('une notification par événement', () => {
  const late = rt({ T82: 10 });
  assert.deepEqual(play([[7, 2, rt()], [7, 20, late], [7, 21, late], [7, 30, rt({ T82: 20 })], [7, 40, rt()], [7, 41, rt()], [7, 45, rt({ T82: 'x' })]]),
    ['08:02 à l’heure', '08:02 → 08:12 · +10 min', '08:02 → 08:22 · +20 min', '08:02 de nouveau à l’heure', '08:02 supprimé']);
});

test('temps réel absent : on le dit une fois, à mi-chemin', () => {
  assert.deepEqual(play([[7, 2, none], [7, 32, none], [7, 33, none], [7, 40, rt()], [7, 45, rt({ T82: 5 })]]), ['08:02 prévu · pas de temps réel', '08:02 → 08:07 · +5 min']);
});

test('résumé de la veille', () => {
  const now = at(18, 0, '20270104'), r = { ...none, alerts: new Map([['882', [{ header: 'Travaux : Votre TER du 05/01 sera supprimé.', text: '' }]]]) };
  const v = tripDay(trip(), direct, r, DAY, now), d = decide('veille', trip(), v, undefined, now);
  assert.equal(d.message.title, 'Demain : 08:02 supprimé · travaux');
  assert.equal(decide('veille', trip(), v, d.next, now).message, null);
  assert.equal(decide('veille', trip(), tripDay(trip(), direct, none, DAY, now), undefined, now).message, null);
});

test('configuration : champs inconnus retirés, valeurs invalides refusées', () => {
  const st = new Map([[A, { uic: A, name: 'A' }], [B, { uic: B, name: 'B' }]]);
  assert.equal(cleanConfig({ trips: [{ ...trip(), x: 1 }] }, st).trips[0].x, undefined);
  assert.throws(() => cleanConfig({ trips: [{ ...trip(), fav: '8' }] }, st), /Horaire/);
  assert.throws(() => cleanConfig({ trips: [{ ...trip(), to: { uic: A } }] }, st), /identiques/);
});
