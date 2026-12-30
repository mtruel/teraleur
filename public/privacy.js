// Page « Confidentialité et mentions légales ». Elle décrit ce que fait le code : à relire dès que
// le serveur garde ou transmet autre chose (server/store.js, server/index.js, sauvegardes).
const link = (url, text) => `<a href="${url}" target="_blank" rel="noreferrer">${text}</a>`;

/** `legal` : ce que le serveur sait de son éditeur (LEGAL_* dans le README), null s'il n'a pas répondu. */
export function viewPrivacy(legal, erasing, esc) {
  const missing = '<strong class="todo">À compléter avant l’ouverture au public</strong>';
  const field = (name, text) => `<dt>${name}</dt><dd>${text ? esc(text).replaceAll('\n', '<br>') : legal ? missing : 'Indisponible hors ligne'}</dd>`;
  const box = (title, body) => `<section class="box"><h3>${title}</h3>${body}</section>`;
  const erase = erasing
    ? '<p role="alert"><strong>Tout effacer ?</strong> Tes trajets, tes réglages et tes alertes seront perdus. Il faudra refaire la configuration.</p><button class="btn danger" data-act="erase">Oui, tout effacer</button><button class="btn" data-act="erase-ask">Annuler</button>'
    : '<p>Efface tes trajets, tes réglages et tes alertes, sur ce téléphone et sur le serveur.</p><button class="btn danger" data-act="erase-ask">Tout effacer</button>';

  return box('En bref', `<p>Pas de compte, pas de publicité, pas de mesure d’audience. Tes données restent sur ton téléphone. Si tu actives les alertes, le serveur garde le strict nécessaire pour te prévenir.</p>`)
  + box('Effacer mes données', erase)
  + box('Sur ton téléphone', `<p>Tes gares, tes trains, le temps jusqu’à la gare, tes réglages, ta dernière recherche, les derniers horaires reçus, et un code secret tiré au hasard qui relie ce téléphone à ses alertes.</p>
    <p>L’appli n’utilise pas de cookies. Elle range tout cela dans le stockage du navigateur, uniquement pour fonctionner.</p>`)
  + box('Sur le serveur, si les alertes sont activées', `<ul><li>l’adresse d’envoi des notifications, donnée par ton navigateur, et ses clés de chiffrement ;</li>
    <li>pour chaque trajet suivi : les gares, l’heure du train, la correspondance s’il y en a une, et quand te prévenir (types d’alerte, délai, jours, pause) ;</li>
    <li>les alertes récentes, pour ne pas les répéter ;</li>
    <li>la date du dernier signe de ton téléphone, et l’empreinte de son code secret, pas le code lui-même.</li></ul>
    <p>Ni ton nom, ni ton e-mail, ni ta position, ni ton temps jusqu’à la gare. Rien de tout cela n’est obligatoire : sans alertes, l’appli marche et le serveur ne garde rien sur toi.</p>
    <p>Quand tu consultes des trains, le serveur reçoit les gares demandées et ne les enregistre pas.</p>`)
  + box('Combien de temps', `<ul><li>Jusqu’à ce que tu effaces tout ou que tu coupes toutes les alertes.</li>
    <li>Sinon, jusqu’à 90 jours sans ouvrir l’appli ni recevoir d’alerte, ou dès que l’adresse d’envoi n’est plus valable.</li>
    <li><strong>Sauvegardes :</strong> une copie chiffrée est faite toutes les heures, sur le serveur et chez OVHcloud. Ce que tu effaces disparaît tout de suite du serveur, mais reste dans les sauvegardes déjà faites, 30 jours au plus. Elles ne servent qu’à réparer une panne.</li>
    <li>À l’inscription d’un nouveau téléphone, son adresse IP est gardée en mémoire une heure au plus, pour bloquer les abus.</li></ul>`)
  + box('Qui d’autre voit passer quoi', `<ul><li><strong>Cloudflare</strong> relie Internet au serveur. Il voit ton adresse IP et tout ce que l’appli échange avec le serveur. ${link('https://www.cloudflare.com/fr-fr/privacypolicy/', 'Sa politique')}</li>
    <li><strong>Le service de notification de ton navigateur</strong> (Google pour Chrome, Mozilla, Apple ou Microsoft) achemine les alertes. Il voit quand elles partent, pas leur contenu, qui est chiffré.</li>
    <li><strong>OVHcloud</strong> conserve la sauvegarde, déjà chiffrée, en France.</li></ul>
    <p>Cloudflare et les services de notification peuvent traiter ces données hors de l’Union européenne, notamment aux États-Unis. Cloudflare s’appuie pour cela sur le cadre de protection des données UE–États-Unis. Rien n’est vendu, ni transmis à la SNCF.</p>`)
  + box('Tes droits', `<p>Le serveur utilise tes données pour t’envoyer les alertes que tu as demandées (exécution du service, article 6.1.b du RGPD) et l’adresse IP pour se protéger des abus (intérêt légitime, article 6.1.f).</p>
    <p>Tu peux demander à consulter, corriger, récupérer, limiter ou effacer tes données, et t’opposer à l’usage de ton adresse IP. Le plus rapide est le bouton « Tout effacer » : le serveur ne sait pas à qui appartient chaque téléphone, donc une demande par message ne suffit pas toujours à retrouver le tien.</p>
    <p>Si la réponse ne te convient pas, tu peux saisir la ${link('https://www.cnil.fr/fr/plaintes', 'CNIL')}.</p>`)
  + box('Mentions légales', `<p>TERaleur est une appli personnelle, gratuite et sans publicité. Elle n’est pas liée à la SNCF.</p>
    <dl>${field('Éditeur, responsable de la publication et des données', legal?.editor)}${field('Contact', legal?.contact)}${field('Hébergeur', legal?.host)}</dl>
    <p>Horaires et temps réel : ${link('https://transport.data.gouv.fr/datasets/horaires-sncf', 'SNCF, via transport.data.gouv.fr')} (licence ODbL). Ils sont donnés à titre indicatif : en cas de doute, fie-toi aux annonces en gare.<br>Code source : ${link('https://github.com/mtruel/terraleur', 'GitHub')}.</p>`);
}
