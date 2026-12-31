// Horaires théoriques : export GTFS SNCF (zip d'environ 5 Mo, 80 Mo décompressé).
// Lu une seule fois, en flux, puis gardé sous forme de tableaux compacts (une dizaine de Mo) :
// chercher les trains entre deux gares ne demande plus qu'un parcours de quelques millisecondes.
import fs from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';

export const GTFS_URL = 'https://eu.ftp.opendatasoft.com/sncf/plandata/Export_OpenData_SNCF_GTFS_NewTripId.zip';

function cells(line) {
  if (!line.includes('"')) return line.split(',');
  const out = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') cur += c;
      else if (line[i + 1] === '"') { cur += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/** Appelle onRow(...valeurs) pour chaque ligne de `name`, avec les colonnes demandées, dans l'ordre. */
function scan(zipPath, name, columns, onRow) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const fail = (e) => { zip.close(); reject(e); };
      zip.on('error', fail);
      zip.on('end', () => reject(new Error(`${name} absent de l'export GTFS`)));
      zip.on('entry', (entry) => {
        if (entry.fileName !== name) return zip.readEntry();
        zip.openReadStream(entry, (e, stream) => {
          if (e) return fail(e);
          let at = null, rest = '';
          const row = (line) => {
            if (line.endsWith('\r')) line = line.slice(0, -1);
            if (!line) return;
            const c = cells(line);
            if (at) return onRow(...at.map((i) => c[i]));
            c[0] = c[0].replace(/^\uFEFF/, '');
            at = columns.map((k) => c.indexOf(k));
            if (at.includes(-1)) throw new Error(`${name} : colonne ${columns[at.indexOf(-1)]} absente`);
          };
          stream.setEncoding('utf8');
          stream.on('error', fail);
          stream.on('data', (chunk) => {
            try {
              const lines = (rest + chunk).split('\n');
              rest = lines.pop();
              lines.forEach(row);
            } catch (e2) { stream.destroy(); fail(e2); }
          });
          stream.on('end', () => { try { row(rest); zip.close(); resolve(); } catch (e2) { fail(e2); } });
        });
      });
      zip.readEntry();
    });
  });
}

export const uicOf = (stopId) => /(\d{8})$/.exec(stopId || '')?.[1] ?? null;
const secs = (t) => { const [h, m, s] = t.split(':'); return h * 3600 + m * 60 + +s; };
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Copie : une sous-chaîne garderait en mémoire tout le bloc lu dont elle vient. */
const own = (str) => Buffer.from(str).toString();

const NO_PICKUP = 1, NO_DROP = 2, CAR = 4;
const KEPT = 40;    // recherches gardées : parcourir tous les horaires est ce qui coûte le plus au serveur
const MAX_VIAS = 3; // gares de changement gardées, les plus rapides d'abord

/** Jours de circulation d'un service : un bit par jour. Même usage qu'un Set de "YYYYMMDD". */
class Dates {
  constructor(index, service) { this.index = index; this.service = service; }
  has(day) {
    const { days, words, bits } = this.index, d = days.get(day);
    return d !== undefined && (bits[this.service * words + (d >> 5)] >>> (d & 31) & 1) === 1;
  }
}

/** Lit trips, calendar_dates et stop_times dans des tableaux typés. Un arrêt = une case ; un train = une tranche. */
async function buildIndex(zip) {
  const services = new Map(), trips = new Map(), nums = [], service = [];
  await scan(zip, 'trips.txt', ['trip_id', 'service_id', 'trip_headsign'], (id, s, num) => {
    if (!services.has(s)) services.set(own(s), services.size);
    trips.set(own(id), trips.size); nums.push(own(num)); service.push(services.get(s));
  });

  // Nombre de jours inconnu d'avance : on note les paires, puis on remplit les bits.
  const days = new Map(), pairs = [];
  await scan(zip, 'calendar_dates.txt', ['service_id', 'date', 'exception_type'], (s, day, type) => {
    const n = services.get(s);
    if (type !== '1' || n === undefined) return;
    if (!days.has(day)) days.set(own(day), days.size);
    pairs.push(n * 4096 + days.get(day));
  });
  const words = Math.ceil(days.size / 32), bits = new Uint32Array(services.size * words);
  for (const p of pairs) { const d = p % 4096; bits[Math.floor(p / 4096) * words + (d >> 5)] |= 1 << (d & 31); }

  let size = 1 << 19, n = 0;
  let trip = new Uint32Array(size), seq = new Uint16Array(size), stop = new Uint16Array(size), arr = new Uint32Array(size), dep = new Uint32Array(size), flags = new Uint8Array(size);
  const grow = (a) => { const b = new a.constructor(size); b.set(a); return b; };
  const stops = new Map();
  let sorted = true;
  await scan(zip, 'stop_times.txt', ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence', 'pickup_type', 'drop_off_type'], (id, a, d, stopId, s, pickup, drop) => {
    const t = trips.get(id), uic = uicOf(stopId);
    if (t === undefined || !uic) return;
    if (n === size) { size *= 2; [trip, seq, stop, arr, dep, flags] = [trip, seq, stop, arr, dep, flags].map(grow); }
    if (!stops.has(uic)) stops.set(own(uic), stops.size);
    trip[n] = t; seq[n] = +s; stop[n] = stops.get(uic); arr[n] = secs(a); dep[n] = secs(d);
    flags[n] = (pickup === '1' ? NO_PICKUP : 0) | (drop === '1' ? NO_DROP : 0) | (/OCE(Car|Navette)/.test(stopId) ? CAR : 0);
    if (n && (trip[n] < trip[n - 1] || (trip[n] === trip[n - 1] && seq[n] < seq[n - 1]))) sorted = false;
    n++;
  });
  const order = sorted ? null : Uint32Array.from({ length: n }, (_, i) => i).sort((x, y) => trip[x] - trip[y] || seq[x] - seq[y]);
  const pack = (a) => (order ? a.constructor.from(order, (i) => a[i]) : a.slice(0, n));
  // Identifiants dans un seul Buffer : 46 000 chaînes séparées pèseraient plus lourd que tout le reste.
  const ids = Buffer.from([...trips.keys()].join('')), idEnd = new Uint32Array(trips.size);
  let end = 0, t = 0;
  for (const id of trips.keys()) { end += Buffer.byteLength(id); idEnd[t++] = end; }
  return { days, words, bits, stops, trip: pack(trip), stop: pack(stop), arr: pack(arr), dep: pack(dep), flags: pack(flags), ids, idEnd, nums, service: Uint32Array.from(service) };
}

export class Timetable {
  constructor(dir, { url = GTFS_URL } = {}) {
    this.dir = dir;
    this.url = url;
    this.zip = path.join(dir, 'sncf-gtfs.zip');
    this.stations = new Map();
    this.index = null;
    this.recent = new Map(); // « gare-gare » → résultat de routes(), la plus ancienne d'abord
    this.at = 0; // heure (ms) du téléchargement de l'export en service
  }

  /** Charge l'export déjà présent sur le disque, ou le télécharge s'il manque ou date de plus de 12 h. */
  async init() {
    const age = fs.existsSync(this.zip) ? Date.now() - fs.statSync(this.zip).mtimeMs : Infinity;
    if (age < 12 * 3600_000) return this.#load(this.zip);
    try { await this.refresh(); }
    catch (e) {
      if (age === Infinity) throw e;
      console.warn('Horaires : téléchargement impossible, on garde l’export précédent.', e.message);
      await this.#load(this.zip);
    }
  }

  async refresh() {
    const res = await fetch(this.url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`GTFS : HTTP ${res.status}`);
    const tmp = this.zip + '.tmp';
    fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
    await this.#load(tmp); // un fichier illisible lève ici, avant de remplacer l'ancien
    fs.renameSync(tmp, this.zip);
    console.log(`Horaires à jour (${this.stations.size} gares).`);
  }

  async #load(file) {
    const stations = new Map();
    await scan(file, 'stops.txt', ['stop_id', 'stop_name', 'location_type'], (id, name, type) => {
      const uic = uicOf(id);
      if (type === '1' && uic) stations.set(own(uic), { uic: own(uic), name: own(name), key: fold(name) });
    });
    if (!stations.size) throw new Error('GTFS : aucune gare trouvée');
    const index = await buildIndex(file);
    if (!index.trip.length) throw new Error('GTFS : aucun train trouvé');
    this.stations = stations;
    this.index = index;
    this.recent.clear();
    this.at = fs.statSync(file).mtimeMs;
  }

  search(q, limit = 8) {
    const words = fold(q).split(' ').filter(Boolean);
    if (!words.length) return [];
    return [...this.stations.values()]
      .filter((s) => words.every((w) => (' ' + s.key).includes(' ' + w)))
      .sort((a, b) => a.key.startsWith(words[0]) === b.key.startsWith(words[0]) ? a.name.length - b.name.length : a.key.startsWith(words[0]) ? -1 : 1)
      .slice(0, limit)
      .map(({ uic, name }) => ({ uic, name }));
  }

  /**
   * De quoi aller de `from` à `to` : {direct, vias}, en un seul parcours des horaires.
   * Un train : {id, num, mode, dep, arr, dates} (dep/arr en secondes, dates.has("YYYYMMDD")).
   * `vias` : les gares où changer, [{uic, name, first, second}], sans les trains qui font déjà tout le trajet.
   */
  routes(from, to) {
    const key = `${from}-${to}`, found = this.recent.get(key) ?? this.#routes(from, to);
    this.recent.delete(key);
    this.recent.set(key, found);
    if (this.recent.size > KEPT) this.recent.delete(this.recent.keys().next().value);
    return found;
  }

  #routes(from, to) {
    const x = this.index, a = x.stops.get(from), b = x.stops.get(to), direct = [], firsts = [], seconds = [];
    if (a === undefined || b === undefined || a === b) return { direct, vias: [] };
    const { trip, stop, dep, arr, flags } = x, n = stop.length;
    const usable = (i, j) => !(flags[i] & NO_PICKUP) && !(flags[j] & NO_DROP);
    const train = (i, j) => {
      const t = trip[i];
      return {
        id: x.ids.toString('utf8', t ? x.idEnd[t - 1] : 0, x.idEnd[t]), num: x.nums[t],
        mode: flags[i] & CAR ? 'car' : 'train', dep: dep[i], arr: arr[j], dates: new Dates(x, x.service[t]),
      };
    };
    for (let i = 0; i < n; i++) {
      if (stop[i] !== a && stop[i] !== b) continue;
      // Premier passage à l'une des deux gares : c'est le sens du train. On cherche ensuite l'autre.
      const at = i, t = trip[at];
      let start = at, other = -1;
      while (i + 1 < n && trip[i + 1] === t) if (stop[++i] === b && other < 0) other = i;
      if (stop[at] === b) {
        while (start && trip[start - 1] === t) start--;
        seconds.push([start, at]);
      } else if (other < 0) firsts.push([at, i]);
      else if (usable(at, other)) direct.push(train(at, other));
    }

    // Gares desservies par les deux moitiés, et le temps de train le plus court de chaque côté.
    const rideTo = new Map(), rideFrom = new Map();
    const note = (map, s, ride) => { if (!(map.get(s) <= ride)) map.set(s, ride); };
    for (const [i, end] of firsts) for (let j = i + 1; j <= end; j++) if (usable(i, j)) note(rideTo, stop[j], arr[j] - dep[i]);
    for (const [start, j] of seconds) for (let i = start; i < j; i++) if (usable(i, j)) note(rideFrom, stop[i], arr[j] - dep[i]);
    const ride = (s) => rideTo.get(s) + rideFrom.get(s);
    const hubs = [...rideTo.keys()].filter((s) => rideFrom.has(s)).sort((p, q) => ride(p) - ride(q)).slice(0, MAX_VIAS);
    const uics = hubs.length ? [...x.stops.keys()] : [];
    return { direct, vias: hubs.map((s) => {
      const via = { uic: uics[s], name: this.stations.get(uics[s])?.name ?? '', first: [], second: [] };
      for (const [i, end] of firsts) for (let j = i + 1; j <= end; j++) if (stop[j] === s) { if (usable(i, j)) via.first.push(train(i, j)); break; }
      for (const [start, j] of seconds) for (let i = start; i < j; i++) if (stop[i] === s) { if (usable(i, j)) via.second.push(train(i, j)); break; }
      return via;
    }) };
  }
}
