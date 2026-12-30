// Voies. Absentes du GTFS-RT, elles sont dans l'autre format temps réel de la SNCF (SIRI Lite).
// Le flux couvre toute la France, sans compression (7 Mo et plus) : on ne le demande que si l'appli est ouverte,
// au plus toutes les 2 min, et on le lit train par train sans jamais le garder en entier.
import { uicOf } from './gtfs.js';
import { MIN } from '../public/time.js';

export const PLATFORMS_URL = 'https://proxy.transport.data.gouv.fr/resource/sncf-siri-lite-estimated-timetable';

const CACHE = 2 * MIN;
const MAX_AGE = 10 * MIN;  // une voie peut changer : trop vieille, on ne la montre plus
const PATIENCE = 3000;     // l'appli n'attend pas les voies plus longtemps ; elles viendront au passage suivant
const END = '</EstimatedVehicleJourney>';

export const platformKey = (num, service, uic) => `${num}|${service}|${uic}`;
const text = (xml, tag) => new RegExp(`<${tag}>([^<]*)<`).exec(xml)?.[1];

/** Ajoute à `out` les voies d'un train, gare par gare (une seule par gare : il repart d'où il est arrivé). */
function readJourney(xml, out) {
  if (!xml.includes('PlatformName>')) return;
  const service = text(xml, 'DataFrameRef')?.replaceAll('-', '');
  const nums = [...xml.matchAll(/<TrainNumberRef>(\d+)</g)].map((m) => m[1]);
  for (const [, call] of xml.matchAll(/<(?:Estimated|Recorded)Call>(.*?)<\/(?:Estimated|Recorded)Call>/gs)) {
    const platform = (text(call, 'DeparturePlatformName') ?? text(call, 'ArrivalPlatformName'))?.trim(), uic = uicOf(text(call, 'StopPointRef'));
    // « 0 », « Zone Rose », « Hall 1 » : pas des voies.
    if (uic && /^(?!0$)[0-9a-z]{1,4}$/i.test(platform ?? '')) for (const n of nums) out.set(platformKey(n, service, uic), platform.toUpperCase());
  }
}

/** `chunks` : le flux XML, en morceaux de texte. Renvoie une Map platformKey → voie. */
export async function readPlatforms(chunks) {
  const out = new Map();
  let rest = '';
  for await (const chunk of chunks) {
    const journeys = (rest + chunk).split(END);
    rest = journeys.pop();
    for (const j of journeys) readJourney(j, out);
  }
  if (!rest.includes('</Siri>')) throw new Error('flux incomplet');
  return out;
}

export class Platforms {
  #map = new Map();
  #at = 0;
  #checked = 0;
  #pending = null;

  async #refresh() {
    try {
      const res = await fetch(PLATFORMS_URL, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.#map = await readPlatforms(res.body.pipeThrough(new TextDecoderStream()));
      this.#at = Date.now();
    } catch (e) { console.warn('Voies indisponibles :', e.message); }
    this.#checked = Date.now();
  }

  /** Ne lève jamais : sans voies, l'appli marche comme avant. */
  async get() {
    if (Date.now() - this.#checked > CACHE) {
      this.#pending ??= this.#refresh().finally(() => { this.#pending = null; });
      let timer;
      await Promise.race([this.#pending, new Promise((done) => { timer = setTimeout(done, PATIENCE); })]);
      clearTimeout(timer);
    }
    return Date.now() - this.#at < MAX_AGE ? this.#map : new Map();
  }
}
