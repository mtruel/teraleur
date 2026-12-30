// Ce qui ne va plus alors que le serveur répond encore. Lu par une surveillance extérieure sur /status.
import { MIN } from '../public/time.js';

const TIMETABLE = 36 * 60 * MIN; // téléchargés deux fois par jour : au moins deux échecs de suite
const REALTIME = 20 * MIN;       // relevé toutes les 5 min
const LOOP = 10 * MIN;           // passage toutes les minutes
const PUSH = 60 * MIN;           // un refus plus ancien ne dit plus rien de l'état présent
const REFUSALS = 3;              // un refus isolé est réessayé à la minute suivante

/** `s` : heures (ms) du dernier succès de chaque tâche, et refus d'envoi depuis la dernière notification acceptée. */
export function problems(s, now) {
  const out = [];
  if (!s.timetable) out.push('horaires SNCF non chargés');
  else if (now - s.timetable > TIMETABLE) out.push('horaires SNCF plus mis à jour depuis plus de 36 h');
  if (now - Math.max(s.realtime, s.started) > REALTIME) out.push('temps réel SNCF plus reçu depuis plus de 20 min');
  if (now - Math.max(s.loop, s.started) > LOOP) out.push('trains plus vérifiés depuis plus de 10 min');
  if (s.refusals >= REFUSALS && now - s.refusedAt < PUSH) out.push('notifications refusées par le service d’envoi');
  return out;
}
