// État du serveur dans un seul fichier JSON : clés, configuration, abonnements push, alertes déjà envoyées.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as webpush from 'web-push';

export class Store {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'state.json');
    this.data = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {
      code: crypto.randomBytes(9).toString('base64url'),
      secret: crypto.randomBytes(32).toString('hex'),
      vapid: webpush.generateVAPIDKeys(),
      config: null, subs: [], sent: {},
    };
    this.save();
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

const MODES = ['pied', 'velo', 'trott'];
const int = (v, lo, hi, what) => {
  if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${what} invalide`);
  return v;
};

/** Ne garde que les champs connus, et lève une erreur lisible sinon. */
export function cleanConfig(input, stations) {
  if (!Array.isArray(input?.trips) || !input.trips.length || input.trips.length > 10) throw new Error('Trajets invalides');
  const ids = new Set();
  const leg = (l) => {
    if (!MODES.includes(l?.mode)) throw new Error('Mode invalide');
    return { mode: l.mode, min: int(l.min, 0, 120, 'Durée') };
  };
  const station = (s) => {
    const found = stations.get(String(s?.uic));
    if (!found) throw new Error('Gare inconnue');
    return { uic: found.uic, name: found.name };
  };
  return {
    trips: input.trips.map((t) => {
      if (!/^[a-z0-9-]{1,20}$/.test(t?.id) || ids.has(t.id)) throw new Error('Identifiant de trajet invalide');
      ids.add(t.id);
      const from = station(t.from), to = station(t.to), n = t.notif ?? {};
      if (from.uic === to.uic) throw new Error('Les deux gares sont identiques');
      if (!Array.isArray(n.days) || n.days.length !== 7) throw new Error('Jours invalides');
      if (n.pauseUntil && !/^\d{4}-\d\d-\d\d$/.test(n.pauseUntil)) throw new Error('Date de pause invalide');
      return {
        id: t.id, label: String(t.label).slice(0, 30), from, to, before: leg(t.before), after: leg(t.after),
        fav: int(t.fav, 0, 1439, 'Horaire'),
        notif: {
          before: !!n.before, ontime: !!n.ontime, veille: !!n.veille, lead: int(n.lead, 15, 180, 'Délai'),
          days: n.days.map(Boolean), pauseUntil: n.pauseUntil || null,
        },
      };
    }),
  };
}
