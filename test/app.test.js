import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import bindings from 'gtfs-realtime-bindings';
import path from 'node:path';
import { compose } from '../public/message.js';
import { addDays, dayOf, epoch, hhmm, weekday } from '../public/time.js';
import { viewPrivacy } from '../public/privacy.js';
import { nextAt, nextRides } from '../public/search.js';
import { currentView, favDay, tripDay, viewJson } from '../public/trips.js';
import { board, dayLegs, dayList, dayTrains } from '../server/board.js';
import { platformKey, readPlatforms } from '../server/platforms.js';
import { problems } from '../server/health.js';
import { networkOf } from '../server/network.js';
import { decide, payload, watch } from '../server/notify.js';
import { decodeTrips, readAlerts, remember } from '../server/realtime.js';
import { Stats, cleanCounts, scale, statsPage } from '../server/stats.js';
import { Store, cleanSub, cleanTrains, hashOf } from '../server/store.js';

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
const trains = (r, now, day = DAY, d = direct) => dayTrains(d, r, A, B, day, now);
const see = (r, now = at(7, 10), t = trip()) => viewJson(tripDay(t, trains(r, now), DAY, now), now);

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

test('identifiant : la date finale peut différer entre horaires et temps réel', () => {
  const { FeedMessage } = bindings.transit_realtime, id = 'OCESN882F1187_F:TER:FR:Line::X::87000001:87000002:2:814:';
  const d = [{ ...T(8, 2), id: `${id}20270628` }], t = trip();
  const flux = (date, late, scheduleRelationship = 0) => decodeTrips(FeedMessage.encode(FeedMessage.fromObject({
    header: { gtfsRealtimeVersion: '2.0', timestamp: 1 },
    entity: [{ id: '1', tripUpdate: { trip: { tripId: `${id}20270625`, startDate: date, scheduleRelationship }, stopTimeUpdate: [
      { stopId: `StopPoint:OCETrain TER-${A}`, departure: { time: (at(8, 2) + late * 60_000) / 1000, delay: late * 60 } },
      { stopId: `StopPoint:OCETrain TER-${B}`, arrival: { time: (at(8, 14) + late * 60_000) / 1000, delay: late * 60 } }] } }],
  })).finish()).updates;
  const now = at(7, 10), list = (updates) => dayList({ direct: d, vias: [] }, { ...none, updates }, A, B, DAY, now, 3);
  const event = (updates) => decide('before', t, favDay(t, list(updates), DAY, now), undefined, now).event;

  assert.deepEqual(list(flux(DAY, 12)).map((x) => [x.live, x.delay]), [[true, 12]]);
  assert.equal(list(flux(addDays(DAY, 1), 12))[0].live, false); // même train, un autre jour
  assert.deepEqual([event(flux(DAY, 12)), event(flux(DAY, 0, 3))], ['warn', 'bad']); // les notifications aussi
  const past = new Map();
  remember(past, flux(DAY, 12), new Map(), at(8, 30));
  assert.equal(dayTrains(d, { ...none, past }, A, B, DAY, at(8, 31))[0].delay, 12);
});

test('écran du trajet : toute la journée, mais un meilleur choix proche du train habituel', () => {
  const d = [T(5, 30), ...direct, T(21, 0)], r = Object.fromEntries(direct.map((t) => [t.id, 'x'])), now = at(5, 0);
  const v = viewJson(tripDay(trip(), trains(rt(r), now, DAY, d), DAY, now), now);
  assert.deepEqual([v.trains.length, v.trains[0].dep, v.trains.at(-1).dep, v.best], [8, '05:30', '21:00', null]);
});

test('trains passés : retard et suppression restent connus une fois sortis du flux', () => {
  const now = at(8, 30), past = new Map(), before = rt({ T717: 'x', T732: 12, T832: 'x' }).updates;
  for (const id of ['T717', 'T732', 'T832']) before.get(`${id}|${DAY}`).upset = true;
  remember(past, before, new Map(), now);
  const list = trains({ ...none, past }, at(8, 31));
  assert.deepEqual(list.map((t) => [hhmm(t.plan), t.cancelled, t.delay]).slice(0, 3), [['07:17', true, 0], ['07:32', false, 12], ['07:47', false, 0]]);
  assert.equal(list.at(-1).cancelled, false); // pas encore parti : seul le flux compte
  assert.equal(past.size, 3); // les trains à l'heure ne sont pas gardés
  remember(past, new Map(), new Map(), at(8, 0, addDays(DAY, 2)));
  assert.equal(past.size, 0);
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
  const v = viewJson(tripDay(trip(), trains(none, at(18, 0), day, d), day, at(18, 0)), at(18, 0));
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
  assert.equal(currentView(trip(), board({ direct: d, vias: [] }, none, A, B, at(8, 30, fri)), at(8, 30, fri)).day, fri);
  assert.equal(currentView(trip(), board({ direct: d, vias: [] }, none, A, B, at(9, 3, fri)), at(9, 3, fri)).day, mon);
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
    const now = at(h, m), v = favDay(t, trains(r, now), DAY, now), { event, next } = decide('before', t, v, prev, now);
    if (event) out.push(compose(JSON.parse(JSON.stringify(payload(event, t, v))), t, now).title);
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
  const v = favDay(trip(), trains(r, now), DAY, now), d = decide('veille', trip(), v, undefined, now);
  assert.equal(compose(payload(d.event, trip(), v), trip(), now).title, 'Demain : 08:02 supprimé · travaux');
  assert.equal(decide('veille', trip(), v, d.next, now).event, null);
  assert.equal(decide('veille', trip(), favDay(trip(), trains(none, now), DAY, now), undefined, now).event, null);
});

test('le téléphone complète la notification avec son temps de trajet', () => {
  const now = at(7, 40), t = trip(), v = favDay(t, trains(rt({ T82: 'x' }), now), DAY, now), m = payload('bad', t, v);
  assert.equal(compose(m, t, now).body, 'Meilleur choix : 08:17 · Pars 08:03'); // 07:47 n'est plus attrapable
  assert.equal(compose(m, { ...t, before: { min: 1 } }, now).body, 'Meilleur choix : 07:47 · Pars 07:42');
  assert.equal(compose(m, undefined, now).title, '08:02 supprimé'); // réglages effacés du téléphone
});

test('une notification tient dans la limite de 4 Ko', () => {
  const now = at(7, 0), busy = Array.from({ length: 150 }, (_, i) => T(7, i));
  const v = favDay(trip(), trains(none, now, DAY, busy), DAY, now);
  v.fav.cause = 'é'.repeat(70);
  assert.ok(Buffer.byteLength(JSON.stringify(payload('bad', trip(), v))) < 2000);
});

test('copie hors ligne : on ne dit plus « à l’heure », mais un retard connu reste affiché', () => {
  const now = at(7, 10), t = trip();
  const copy = (r) => ({ ...board({ direct, vias: [] }, r, A, B, now), updatedAt: now });
  assert.equal(currentView(t, copy(rt()), now).state, 'ok');
  assert.equal(currentView(t, copy(rt()), at(7, 30)).state, 'plan');
  assert.equal(currentView(t, copy(rt({ T82: 10 })), at(7, 30)).state, 'warn');
});

test('heures de Paris sur un téléphone réglé ailleurs', () => {
  assert.equal(new Date(epoch('20270705', 8 * 3600)).toISOString(), '2027-07-05T06:00:00.000Z');
  assert.equal(dayOf(Date.UTC(2027, 0, 4, 23, 30)), DAY);
  assert.equal(weekday(DAY), 1);
});

const wire = (t = trip()) => ({ id: t.id, from: A, to: B, fav: t.fav, change: 3, notif: t.notif });
const sub = (n) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'), auth: Buffer.alloc(16, 2).toString('base64url') } });
const tmp = (state) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teraleur-'));
  if (state) fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
  return dir;
};

test('le serveur ne garde que les trains à surveiller', () => {
  assert.deepEqual(cleanTrains([{ ...wire(), label: 'Aller', before: { mode: 'velo', min: 10 }, after: { min: 5 } }]), [wire()]);
  assert.throws(() => cleanTrains([{ ...wire(), fav: '8' }]), /Horaire/);
  assert.throws(() => cleanTrains([{ ...wire(), to: A }]), /Gares/);
  assert.deepEqual(cleanTrains([{ ...wire(), change: undefined }]), [wire()]); // appli pas encore à jour
  assert.throws(() => cleanTrains([{ ...wire(), change: 0 }]), /correspondance/);
});

test('abonnement : seulement vers un vrai service push', () => {
  assert.deepEqual(cleanSub({ ...sub(1), expirationTime: null }), sub(1));
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://192.168.1.60/x', 'https://evilgoogleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x', 'https://storage.googleapis.com/x', 'https://www.google.com/x', ['https://fcm.googleapis.com/x'], 'x']) {
    assert.throws(() => cleanSub({ ...sub(1), endpoint }), /Abonnement/);
  }
});

test('abonnement : les services de chaque navigateur passent, les clés mal formées non', () => {
  for (const host of ['fcm.googleapis.com', 'jmt17.google.com', 'updates.push.services.mozilla.com', 'wns2-par02p.notify.windows.com', 'web.push.apple.com']) assert.ok(cleanSub({ ...sub(1), endpoint: `https://${host}/x` }));
  for (const keys of [undefined, { p256dh: 'x', auth: 'y' }, { ...sub(1).keys, auth: [sub(1).keys.auth] }]) assert.throws(() => cleanSub({ ...sub(1), keys }), /Abonnement/);
});

test('trajets : un champ du mauvais type est refusé, même s’il se lit comme un texte valide', () => {
  for (const id of [undefined, null, ['aller'], "a');DROP TABLE phones;--", '__proto__']) assert.throws(() => cleanTrains([{ ...wire(), id }]), /Identifiant/);
  assert.throws(() => cleanTrains([wire(trip({ pauseUntil: ['2027-01-01'] }))]), /pause/);
  assert.throws(() => cleanTrains(Array.from({ length: 5 }, (_, i) => ({ ...wire(), id: `t${i}` }))), /Trajets/);
});

test('une connexion IPv6 compte une fois, quelle que soit l’écriture de l’adresse', () => {
  assert.equal(networkOf('192.0.2.7'), '192.0.2.7');
  assert.equal(networkOf('2001:db8::1'), networkOf('2001:0DB8:0:0:ffff:1:2:3'));
  assert.equal(networkOf('2001:db8:1:2200::1'), networkOf('2001:db8:1:22ff:9::'));
  assert.notEqual(networkOf('2001:db8:1:2200::1'), networkOf('2001:db8:1:2300::1'));
});

test('serveur plein : un téléphone muet depuis une semaine cède sa place, pas les autres', () => {
  const st = new Store(tmp()), day = 86_400_000;
  for (let i = 0; i < 500; i++) st.put(hashOf(`${i}`), sub(i), [wire()], i ? 6 * day : 0);
  assert.equal(st.put(hashOf('a'), sub('a'), [wire()], 7 * day), false);
  assert.equal(st.put(hashOf('a'), sub('a'), [wire()], 8 * day), true);
  assert.equal(st.data.phones[hashOf('0')], undefined);
  assert.equal(st.put(hashOf('b'), sub('b'), [wire()], 8 * day), false);
});

test('mentions légales : ce qui manque se voit, et le texte du serveur ne peut pas injecter de HTML', () => {
  const esc = (t) => t.replaceAll('<', '&lt;');
  assert.equal(viewPrivacy({ editor: '', contact: 'x', host: '' }, false, esc).match(/À compléter/g).length, 2);
  const full = viewPrivacy({ editor: 'A\nB', contact: '<b>', host: 'H' }, false, esc);
  assert.ok(full.includes('A<br>B') && full.includes('&lt;b>') && !full.includes('À compléter'));
  assert.match(viewPrivacy(null, false, esc, true), /aria-checked="true"[^>]*data-act="uncount"/);
  assert.ok(!full.includes('data-act="erase"') && viewPrivacy(null, true, esc).includes('data-act="erase"')); // à confirmer d'abord
});

test('téléphones : mise à jour, remplacement, oubli', () => {
  const dir = tmp(), st = new Store(dir), a = hashOf('a'), b = hashOf('b');
  st.put(a, sub(1), [wire()], 0);
  st.data.phones[a].sent.x = { last: 'ok' };
  st.put(a, sub(1), [wire(trip({ lead: 90 }))], 0);
  assert.deepEqual([st.data.phones[a].trains[0].notif.lead, st.data.phones[a].sent.x.last], [90, 'ok']);
  st.put(b, sub(1), [wire()], 0); // même appareil, nouveau secret
  assert.deepEqual(Object.keys(new Store(dir).data.phones), [b]);
  st.purge(89 * 86_400_000);
  assert.equal(Object.keys(st.data.phones).length, 1);
  st.purge(91 * 86_400_000);
  assert.equal(Object.keys(st.data.phones).length, 0);
});

test('téléphone inchangé : rien n’est réécrit, sauf la date une fois par jour', () => {
  const st = new Store(tmp()), a = hashOf('a');
  let writes = 0;
  st.put(a, sub(1), [wire()], 0);
  st.save = () => { writes++; };
  st.put(a, sub(1), [wire()], 3600_000);
  st.touch(a, 3600_000);
  assert.equal(writes, 0);
  st.put(a, sub(1), [wire()], 2 * 86_400_000);
  assert.deepEqual([writes, st.data.phones[a].seen], [1, 2 * 86_400_000]);
  assert.deepEqual([st.knows(a, sub(9)), st.knows('x', sub(1)), st.knows('x', sub(9))], [true, true, false]);
});

test('reprise de la v0 : les alertes continuent, la configuration est effacée du serveur', () => {
  const dir = tmp({ code: 'c', secret: 's', vapid: { publicKey: 'pub', privateKey: 'priv' }, config: { trips: [trip()] }, subs: [sub(1)], sent: { k: { last: 'ok' } } });
  const st = new Store(dir), raw = JSON.stringify(st.data), [p] = Object.values(st.data.phones);
  assert.deepEqual([st.data.vapid.publicKey, p.trains[0].walk, p.sent.k.last], ['pub', 10, 'ok']);
  assert.doesNotMatch(raw, /"(label|mode|config|code|secret|name)"/);
  st.put(hashOf('a'), sub(1), [wire()]); // le téléphone ouvre la nouvelle version
  assert.deepEqual(Object.values(st.data.phones).map((x) => [x.trains[0].walk, x.sent.k.last]), [[undefined, 'ok']]);
});

test('passage de state.json à SQLite : clés et téléphones repris, puis sauvegarde en service', () => {
  const vapid = { publicKey: 'pub', privateKey: 'priv' }, phone = { sub: sub(1), trains: [wire()], sent: { k: { last: 'ok' } }, seen: 5 }, a = hashOf('a');
  const dir = tmp({ vapid, phones: { [a]: phone } }), st = new Store(dir);
  assert.deepEqual(st.data, { vapid, phones: { [a]: phone } });
  assert.equal(fs.existsSync(path.join(dir, 'state.json')), false);
  assert.equal(fs.statSync(path.join(dir, 'teraleur.db')).mode & 0o777, 0o600);
  assert.deepEqual(new Store(dir).data, st.data);

  const script = path.resolve(import.meta.dirname, '../server/backup.js'), copy = tmp();
  const backup = () => execFileSync(process.execPath, [script, path.join(copy, 'teraleur.db')], { env: { ...process.env, DATA_DIR: dir }, stdio: ['ignore', 'ignore', 'pipe'] });
  backup();
  st.put(hashOf('b'), sub(2), [wire()]); // le serveur continue d'écrire
  backup(); // remplace la copie précédente
  assert.deepEqual(new Store(copy).data, st.data);
});

// --- Correspondances ---
const HUB = '87000003';
const leg = (id, dep, arr) => ({ id, num: id, mode: 'train', dep: dep * 60, arr: arr * 60, dates: new Set([DAY]) });
// Le 08:02 direct arrive à 08:14. Premier train 07:50 → 07:55, second 07:58 → 08:01, puis 08:06 → 08:09.
const routes = { direct: [T(7, 17), T(8, 2), T(8, 32)], vias: [{ uic: HUB, name: 'Milieu', first: [leg('F', 470, 475)], second: [leg('S1', 478, 481), leg('S2', 486, 489)] }] };
/** Temps réel : retard en minutes par train, 'x' = supprimé. */
const live = (spec) => {
  const legs = [...routes.direct.map((t) => [t, A, B]), [routes.vias[0].first[0], A, HUB], ...routes.vias[0].second.map((t) => [t, HUB, B])];
  return { ...none, updates: new Map(legs.map(([t, x, y]) => {
    const d = spec[t.id], s = (typeof d === 'number' ? d : 0) * 60;
    return [`${t.id}|${DAY}`, { id: t.id, date: DAY, added: false, cancelled: d === 'x', stops: [{ uic: x, dep: epoch(DAY, t.dep + s), arr: null }, { uic: y, dep: null, arr: epoch(DAY, t.arr + s) }] }];
  })) };
};
const change = (spec) => {
  const c = dayList(routes, live(spec), A, B, DAY, at(7, 10)).find((t) => t.via);
  return c && [c.dep, c.via.arr, c.via.dep, c.arr].map(hhmm);
};

test('correspondance : ce sont les heures réelles qui comptent', () => {
  assert.deepEqual(change({}), ['07:50', '07:55', '07:58', '08:01']);
  assert.deepEqual(change({ F: 1, T82: 'x' }), ['07:51', '07:56', '08:06', '08:09']); // 2 min ne suffisent plus : train suivant
  assert.deepEqual(change({ F: 4, S1: 4 }), ['07:54', '07:59', '08:02', '08:05']); // le second, en retard aussi, est rattrapé
  assert.deepEqual(change({ S1: 'x', T82: 'x' }), ['07:50', '07:55', '08:06', '08:09']);
  assert.equal(change({ F: 'x' }), undefined);
});

test('correspondance : temps de changement réglable', () => {
  const via = (change) => dayList(routes, live({ T82: 'x' }), A, B, DAY, at(7, 10), change).filter((t) => t.via).map((t) => hhmm(t.via.dep));
  assert.deepEqual([via(2), via(3), via(4), via(11), via(12)], [['07:58'], ['07:58'], ['08:06'], ['08:06'], []]);
});

test('correspondance écartée si un direct fait presque aussi bien', () => {
  assert.equal(change({ S1: 'x' })[3], '08:09'); // 5 min avant le direct de 08:14
  assert.equal(change({ S1: 'x', S2: 1 }), undefined); // 4 min seulement
});

test('correspondance : proposée si ton train est supprimé, jamais prise pour ton train', () => {
  const now = at(7, 10), t = trip(), list = dayList(routes, live({ T82: 'x' }), A, B, DAY, now), v = viewJson(tripDay(t, list, DAY, now), now);
  assert.deepEqual([v.best.dep, v.best.via.name, v.best.via.arr, v.best.via.dep, v.best.via.wait], ['07:50', 'Milieu', '07:55', '07:58', 3]);
  assert.equal(favDay({ ...t, fav: 470 }, list, DAY, now).fav.absent, true);
  const f = favDay(t, list, DAY, now);
  assert.equal(compose(JSON.parse(JSON.stringify(payload('bad', t, f))), t, now).body, 'Meilleur choix : 07:50 via Milieu · Pars 07:36');
});

test('train prévu bien plus tôt mais très en retard : encore attrapable', () => {
  const d = [T(6, 30), T(8, 2)], r = rt({ T82: 'x' });
  r.updates.set(`T630|${DAY}`, { id: 'T630', added: false, cancelled: false, stops: [{ uic: A, dep: at(8, 5) }, { uic: B, arr: at(8, 17) }] });
  const v = viewJson(tripDay(trip(), trains(r, at(7, 40), DAY, d), DAY, at(7, 40)), at(7, 40));
  assert.deepEqual([v.best.plan, v.best.dep], ['06:30', '08:05']);
});

// --- Trajet habituel avec un changement : 07:50 → 07:55, puis 07:58 → 08:01 ---
const viaTrip = (more = {}) => ({ ...trip(), fav: 470, via: { uic: HUB, name: 'Milieu', dep: 478 }, change: 3, ...more });
const viaView = (spec, now = at(7, 10), t = viaTrip(), r = live(spec)) => currentView(t, { ...board(routes, r, A, B, now, t.change, routes.vias[0]), updatedAt: now }, now);
const see2 = (...args) => { const [, now = at(7, 10)] = args; return viewJson(viaView(...args), now); };

test('changement habituel : les deux trains font l’état du trajet', () => {
  const v = see2({});
  assert.deepEqual([v.state, v.fav.dep, v.fav.via.arr, v.fav.via.dep, v.fav.via.wait, v.fav.arr, v.fav.leave], ['ok', '07:50', '07:55', '07:58', 3, '08:01', '07:36']);
  assert.equal(v.trains.filter((t) => t.dep === '07:50').length, 1); // pas en double avec les alternatives
  assert.equal(see2({}, at(7, 10), viaTrip(), none).state, 'plan');
  const late = see2({ F: 4, S1: 4 }).fav; // les deux en retard : ça tient toujours
  assert.deepEqual([late.broken, late.delay, late.via.delay, late.via.wait], [null, 4, 4, 3]);
  assert.equal(see2({ S1: 6 }).state, 'warn');
});

test('changement habituel : raté, supprimé, ou absent ce jour-là', () => {
  const broken = (spec, t) => { const v = see2(spec, at(7, 10), t); return [v.state, v.fav.broken, v.best?.dep, v.best?.via?.dep]; };
  assert.deepEqual(broken({ F: 'x' }), ['bad', 'first', '08:02', undefined]);
  assert.deepEqual(broken({ S1: 'x' }), ['bad', 'second', '07:50', '08:06']); // même premier train, second suivant
  assert.deepEqual(broken({ F: 1 }).slice(0, 2), ['bad', 'missed']);
  assert.deepEqual(broken({}, viaTrip({ change: 10 })).slice(0, 2), ['ok', null]); // choisi plus court que le réglage
  assert.equal(see2({}, at(7, 10), viaTrip({ via: { uic: HUB, name: 'Milieu', dep: 600 } })).fav.absent, true);
});

test('changement habituel : une fois dans le premier train, le secours est à la gare de changement', () => {
  const now = at(7, 52), v = see2({ S1: 'x' }, now);
  assert.deepEqual([v.fav.aboard, v.gone, v.best, v.fav.via.next.dep, v.fav.via.next.arr], [true, false, null, '08:06', '08:09']);
  assert.equal(see2({ S1: 'x' }, at(8, 7)).gone, true);
  assert.equal(see2({}, at(7, 57)).fav.aboard, true);
  assert.equal(see2({}, at(7, 58)).gone, true);
});

test('correspondances non autorisées : plus aucune alternative avec changement', () => {
  const now = at(7, 10), t = { ...trip(), direct: true }, v = viaView({ T82: 'x' }, now, t);
  assert.equal(v.trains.some((x) => x.via), false);
  assert.equal(hhmm(v.best.dep), '08:32');
  const m = payload('bad', t, favDay(t, dayList(routes, live({ T82: 'x' }), A, B, DAY, now), DAY, now));
  assert.equal(compose(m, t, now).body, 'Meilleur choix : 08:32 · Pars 08:18');
  assert.equal(nextRides({ ...board(routes, live({}), A, B, now), updatedAt: now }, null, now, true).some((x) => x.via), false);
});

test('notifications d’un trajet avec changement', () => {
  const t = viaTrip(), out = [];
  let prev;
  for (const [h, m, spec] of [[7, 0, {}], [7, 10, { S1: 5 }], [7, 11, { S1: 5 }], [7, 20, { F: 1 }], [7, 21, { F: 2 }], [7, 30, {}], [7, 52, {}], [7, 53, { S1: 'x' }], [7, 54, { S1: 'x' }]]) {
    const now = at(h, m), r = live(spec), v = favDay(t, dayList(routes, r, A, B, DAY, now), DAY, now, dayLegs(routes.vias[0], r, A, B, DAY, now));
    const { event, next } = decide('before', t, v, prev, now);
    if (event) { const c = compose(JSON.parse(JSON.stringify(payload(event, t, v))), t, now); out.push([c.title, c.body]); }
    prev = next && JSON.parse(JSON.stringify(next));
  }
  assert.deepEqual(out, [
    ['07:50 à l’heure', 'Pars 07:36 · Correspondance à Milieu : 07:55 → 07:58'],
    ['Correspondance 07:58 → 08:03 · +5 min', 'Pars 07:36 · Correspondance à Milieu : 07:55 → 08:03'],
    ['Correspondance de 07:58 trop juste', 'Meilleur choix : 07:51 via Milieu · Pars 07:37'],
    ['07:50 de nouveau à l’heure', 'Pars 07:36 · Correspondance à Milieu : 07:55 → 07:58'],
    ['Correspondance de 07:58 supprimée', 'Prends le 08:06 à Milieu, arrivée 08:09'],
  ]);
});

test('le serveur garde la gare et l’heure du second train, sans son nom', () => {
  const t = { ...wire(), via: { uic: HUB, dep: 478 } };
  assert.deepEqual(cleanTrains([{ ...t, via: { ...t.via, name: 'Milieu' } }]), [t]);
  assert.throws(() => cleanTrains([{ ...t, via: { uic: A, dep: 478 } }]), /correspondance/);
});

// --- Recherche ponctuelle ---
const lookup = (r, at_, now, rts = { direct, vias: [] }) => nextRides({ ...board(rts, r, A, B, now), updatedAt: now }, at_, now);

test('recherche : un train prévu plus tôt mais encore attrapable grâce à son retard est proposé', () => {
  const r = rt({ T717: 20, T732: 1 });
  assert.deepEqual(lookup(r, null, at(7, 35)).slice(0, 2).map((t) => [t.planAt, t.depAt]), [['07:17', '07:37'], ['07:47', '07:47']]);
  assert.equal(lookup(r, at(7, 36), at(7, 0))[0].planAt, '07:17'); // de même pour une heure choisie
  assert.equal(lookup(r, null, at(7, 38))[0].planAt, '07:47'); // cette fois il est parti
});

test('recherche : la première arrivée est signalée, jamais un train supprimé', () => {
  const rides = lookup(rt({ T747: 'x', T82: 20 }), null, at(7, 40));
  assert.deepEqual(rides.map((t) => [t.planAt, t.cancelled, t.best]), [['07:47', true, false], ['08:17', false, true], ['08:02', false, false], ['08:32', false, false]]);
  const via = lookup(live({}), null, at(7, 45), routes)[0];
  assert.deepEqual([via.depAt, via.arrAt, via.best, via.via.name], ['07:50', '08:01', true, 'Milieu']);
});

test('recherche : une heure déjà passée est celle de demain', () => {
  assert.equal(nextAt('19:30', at(18, 0)), at(19, 30));
  assert.equal(nextAt('07:17', at(18, 0, '20270104')), at(7, 17));
  assert.equal(lookup(none, at(7, 17), at(18, 0, '20270104'))[0].day, 'demain');
});

test('recherche : après minuit, un train de la veille encore à venir est proposé', () => {
  const night = addDays(DAY, 1), d = [T(23, 50)];
  const r = { ...none, updates: new Map([[`T2350|${DAY}`, { id: 'T2350', added: false, cancelled: false, stops: [{ uic: A, dep: at(0, 20, night) }, { uic: B, arr: at(0, 32, night) }] }]]) };
  const [t] = lookup(r, null, at(0, 10, night), { direct: d, vias: [] });
  assert.deepEqual([t.planAt, t.depAt, t.wait], ['23:50', '00:20', 10]);
});

// --- Voies ---
const siri = (calls, num = '882') => `<Siri><EstimatedVehicleJourney><DataFrameRef>2027-01-05</DataFrameRef><TrainNumbers><TrainNumberRef>${num}</TrainNumberRef></TrainNumbers>${calls}</EstimatedVehicleJourney></Siri>`;
const call = (uic, dep) => `<EstimatedCall><StopPointRef>FR:ScheduledStopPoint::${uic}</StopPointRef><ArrivalPlatformName>9</ArrivalPlatformName>${dep ? `<DeparturePlatformName>${dep}</DeparturePlatformName>` : ''}</EstimatedCall>`;

test('voies : lecture du flux, même coupé n’importe où', async () => {
  const xml = siri(call(A, '2b') + call(HUB) + call(B, 'Zone Rose'));
  for (const size of [1, 7, 5000]) {
    assert.deepEqual([...await readPlatforms(xml.match(new RegExp(`.{1,${size}}`, 'g')))], [[platformKey('882', DAY, A), '2B'], [platformKey('882', DAY, HUB), '9']]);
  }
  assert.equal((await readPlatforms([siri(call(A, '0'))])).size, 0);
  await assert.rejects(readPlatforms([xml.slice(0, -10)]), /incomplet/);
});

test('voie affichée pour le bon train et la bonne gare, oubliée quand la copie est vieille', () => {
  const now = at(7, 50), platforms = new Map([[platformKey('882', DAY, A), '3'], [platformKey('882', DAY, B), '4'], [platformKey('8817', '20270106', A), '5']]);
  const b = { ...board({ direct, vias: [] }, { ...rt({ T82: 5 }), platforms }, A, B, now), updatedAt: now };
  const v = viewJson(currentView(trip(), b, now), now);
  assert.deepEqual(v.trains.filter((t) => t.track).map((t) => [t.plan, t.track, t.arrTrack]), [['08:02', '3', '4']]);
  const old = viewJson(currentView(trip(), b, at(8, 1)), at(8, 1));
  assert.deepEqual([old.fav.track, old.fav.delay], [undefined, 5]);
  const cut = dayTrains(direct, { ...rt({ T82: 'x' }), platforms }, A, B, DAY, now).find((t) => t.cancelled);
  assert.equal(cut.track, undefined);
});

test('correspondance : voie des deux trains', () => {
  const platforms = new Map([[platformKey('F', DAY, A), '1'], [platformKey('F', DAY, HUB), '2'], [platformKey('S1', DAY, HUB), '5'], [platformKey('S1', DAY, B), '6']]);
  const c = dayList(routes, { ...live({}), platforms }, A, B, DAY, at(7, 10)).find((t) => t.via);
  assert.deepEqual([c.track, c.via.arrTrack, c.via.track, c.arrTrack], ['1', '2', '5', '6']);
});

test('surveillance : ce qui ne va plus alors que le serveur répond', () => {
  const now = at(12, 0), min = 60_000;
  const s = { started: now - 48 * 60 * min, timetable: now - 7 * 60 * min, realtime: now - 6 * min, loop: now - min, refusals: 0, refusedAt: 0 };
  const seen = (change) => problems({ ...s, ...change }, now);
  assert.deepEqual(seen({}), []);
  assert.match(seen({ timetable: 0 })[0], /non chargés/);
  assert.match(seen({ timetable: now - 37 * 60 * min })[0], /horaires/);
  assert.match(seen({ realtime: now - 21 * min })[0], /temps réel/);
  assert.match(seen({ loop: now - 11 * min })[0], /vérifiés/);
  assert.match(seen({ refusals: 3, refusedAt: now - min })[0], /notifications/);
  assert.deepEqual(seen({ refusals: 2, refusedAt: now - min }), [], 'un refus isolé est réessayé');
  assert.deepEqual(seen({ refusals: 9, refusedAt: now - 61 * min }), [], 'refus ancien');
  assert.deepEqual(seen({ started: now - min, realtime: 0, loop: 0 }), [], 'le serveur vient de démarrer');
});

test('statistiques : des totaux par jour, gardés 25 mois', () => {
  const dir = tmp(), s = new Stats(new Store(dir).db), now = at(12, 0);
  s.add('open', now); s.add('open', now); s.flush(3, now);
  s.add('open', now); s.flush(2, now); // s'ajoute, et le dernier nombre d'inscrits reste
  s.add('install', at(12, 0, '20270106')); s.flush(2, at(12, 0, '20270106'));
  const days = new Stats(new Store(dir).db).read();
  assert.deepEqual(days, { 20270105: { open: 3, subs: 2 }, 20270106: { install: 1, subs: 2 } });
  s.flush(0, now + 800 * 86_400_000);
  assert.equal(Object.keys(s.read()).length, 1);
});

test('statistiques : un téléphone ne peut signaler que les compteurs prévus', () => {
  assert.deepEqual(cleanCounts(['open', 'device']), ['open', 'device']);
  for (const bad of [null, [], ['sent'], ['open', 'open'], [['open']], 'open', ['<b>']]) assert.throws(() => cleanCounts(bad), /Compteurs/);
});

test('statistiques : la page tient sans données, et l’échelle est ronde', () => {
  assert.match(statsPage({}, at(12, 0)), /Installations/);
  assert.match(statsPage({ [DAY]: { open: 1234 } }, at(12, 0)), /1\s234/);
  assert.deepEqual([0, 3, 6, 10, 11, 480].map(scale), [5, 5, 10, 10, 20, 500]);
});
