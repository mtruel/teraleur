// Horaires théoriques : export GTFS SNCF (zip d'environ 5 Mo, 80 Mo décompressé).
// On relit le zip en flux pour chaque paire de gares, afin de rester léger en mémoire.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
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

/** Appelle onRow({colonne: valeur}) pour chaque ligne de `name` qui passe `keep`. */
function scan(zipPath, name, onRow, keep = () => true) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      zip.on('error', reject);
      zip.on('end', () => reject(new Error(`${name} absent de l'export GTFS`)));
      zip.on('entry', (entry) => {
        if (entry.fileName !== name) return zip.readEntry();
        zip.openReadStream(entry, (e, stream) => {
          if (e) return reject(e);
          stream.on('error', reject);
          let head = null;
          const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
          rl.on('line', (line) => {
            if (!head) { head = cells(line.replace(/^\uFEFF/, '')); return; }
            if (!line || !keep(line)) return;
            const c = cells(line), row = {};
            for (let i = 0; i < head.length; i++) row[head[i]] = c[i];
            onRow(row);
          });
          rl.on('close', () => { zip.close(); resolve(); });
        });
      });
      zip.readEntry();
    });
  });
}

export const uicOf = (stopId) => /(\d{8})$/.exec(stopId || '')?.[1] ?? null;
const secs = (t) => { const [h, m, s] = t.split(':').map(Number); return h * 3600 + m * 60 + s; };
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export class Timetable {
  constructor(dir, { url = GTFS_URL } = {}) {
    this.dir = dir;
    this.url = url;
    this.zip = path.join(dir, 'sncf-gtfs.zip');
    this.stations = new Map();
    this.pairs = new Map();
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
    await scan(file, 'stops.txt', (r) => {
      const uic = uicOf(r.stop_id);
      if (r.location_type === '1' && uic) stations.set(uic, { uic, name: r.stop_name, key: fold(r.stop_name) });
    });
    if (!stations.size) throw new Error('GTFS : aucune gare trouvée');
    this.stations = stations;
    this.pairs = new Map();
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

  /** Trains directs de `from` vers `to` : [{id, num, mode, dep, arr, dates:Set}] (dep/arr en secondes). */
  async direct(from, to) {
    const key = [from, to].sort().join('-');
    if (!this.pairs.has(key)) {
      const pairs = this.pairs;
      const p = this.#readPair(from, to);
      pairs.set(key, p);
      p.catch(() => pairs.delete(key));
    }
    return (await this.pairs.get(key)).filter((t) => t.from === from && t.to === to);
  }

  async #readPair(a, b) {
    const stops = new Map();
    await scan(this.zip, 'stop_times.txt', (r) => {
      const uic = uicOf(r.stop_id);
      if (uic !== a && uic !== b) return;
      if (!stops.has(r.trip_id)) stops.set(r.trip_id, []);
      stops.get(r.trip_id).push({ uic, seq: +r.stop_sequence, ...r });
    }, (line) => line.includes(a) || line.includes(b));

    const trips = new Map();
    for (const [id, list] of stops) {
      list.sort((x, y) => x.seq - y.seq);
      const from = list[0], to = list.find((s) => s.uic !== from.uic);
      if (!to || from.pickup_type === '1' || to.drop_off_type === '1') continue;
      trips.set(id, {
        id, from: from.uic, to: to.uic, dep: secs(from.departure_time), arr: secs(to.arrival_time),
        mode: /OCE(Car|Navette)/.test(from.stop_id) ? 'car' : 'train', num: '', dates: new Set(),
      });
    }

    const services = new Map();
    await scan(this.zip, 'trips.txt', (r) => {
      const t = trips.get(r.trip_id);
      if (!t) return;
      t.num = r.trip_headsign;
      if (!services.has(r.service_id)) services.set(r.service_id, []);
      services.get(r.service_id).push(t);
    });
    await scan(this.zip, 'calendar_dates.txt', (r) => {
      if (r.exception_type === '1') for (const t of services.get(r.service_id) ?? []) t.dates.add(r.date);
    });
    return [...trips.values()];
  }
}
