// Copie cohérente de la base pendant que le serveur tourne : node server/backup.js [fichier]
// Copier directement terraleur.db pourrait tomber au milieu d'une écriture.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DB_FILE } from './store.js';

const dir = process.env.DATA_DIR || path.resolve(import.meta.dirname, '../data');
const dest = process.argv[2] || path.join(dir, 'backup', DB_FILE), tmp = dest + '.tmp';
fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
fs.writeFileSync(tmp, '', { mode: 0o600 }); // VACUUM INTO accepte un fichier vide, pas une copie précédente
new DatabaseSync(path.join(dir, DB_FILE), { readOnly: true, timeout: 5000 }).prepare('VACUUM INTO ?').run(tmp);
const check = new DatabaseSync(tmp, { readOnly: true }).prepare('SELECT (SELECT count(*) FROM vapid) AS keys, (SELECT integrity_check FROM pragma_integrity_check) AS state').get();
if (check.keys !== 1 || check.state !== 'ok') throw new Error(`Copie inutilisable : ${JSON.stringify(check)}`);
fs.renameSync(tmp, dest);
