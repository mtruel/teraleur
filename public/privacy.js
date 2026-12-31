// Page « Confidentialité et mentions légales ». Elle décrit ce que fait le code : à relire dès que
// le serveur garde ou transmet autre chose (server/store.js, server/index.js, server/stats.js, sauvegardes).
const link = (url, text) => `<a href="${url}" target="_blank" rel="noreferrer">${text}</a>`;

/** `legal` : ce que le serveur sait de son éditeur (LEGAL_* dans le README), null s'il n'a pas répondu. */
export function viewPrivacy(legal, erasing, esc, uncounted = false) {
  const missing = '<strong class="todo">À compléter avant l’ouverture au public</strong>';
  const field = (name, text) => `<dt>${name}</dt><dd>${text ? esc(text).replaceAll('\n', '<br>') : legal ? missing : 'Indisponible hors ligne'}</dd>`;
  const box = (title, body) => `<section class="box"><h3>${title}</h3>${body}</section>`;
  const erase = erasing
    ? '<p role="alert">Vos trajets, vos réglages et vos alertes seront perdus. Confirmez-vous l’effacement ?</p><button class="btn danger" data-act="erase">Oui, tout effacer</button><button class="btn" data-act="erase-ask">Annuler</button>'
    : '<p>Vous pouvez effacer à tout moment vos données, sur ce téléphone et sur le serveur.</p><button class="btn danger" data-act="erase-ask">Tout effacer</button>';

  return box('Vos données', `<p>Le serveur enregistre votre trajet uniquement pour vous envoyer des notifications. Il ne connaît ni votre nom, ni votre e-mail, ni votre position.</p>
    <p>Sans notifications, il n’enregistre rien sur vous. Vos autres réglages restent sur votre téléphone.</p>${erase}`)
  + box('Conservation', `<p>Le serveur conserve l’adresse de notification de votre navigateur, vos gares, l’heure de vos trains, vos choix d’alerte, les dernières alertes envoyées et la date de votre dernière activité. Un code aléatoire identifie votre téléphone.</p>
    <p>Ces données sont supprimées lorsque vous les effacez, lorsque vous coupez toutes les alertes, ou après 90 jours d’inactivité. Les sauvegardes, chiffrées, sont supprimées au bout de 30 jours au plus.</p>
    <p>Lors de l’inscription aux notifications, votre adresse IP est conservée une heure au plus, afin d’éviter les abus.</p>
    <p>L’application n’utilise ni cookies, ni publicité. Le stockage du navigateur sert à son fonctionnement et aux statistiques ci-dessous.</p>`)
  + box('Statistiques', `<p>Le serveur compte les ouvertures, les appareils, les installations, les recherches et les notifications. Il ne garde que des totaux par jour, pendant 25 mois au plus, sans savoir qui a fait quoi.</p>
    <p>Pour ne pas être compté deux fois, votre téléphone retient la date de votre dernière ouverture. Cette date n’est pas envoyée au serveur.</p>
    <div class="tg"><span class="col"><span class="semi">Ne pas compter cet appareil</span><span class="muted small">Ouvertures, installation et recherches</span></span><button class="sw" role="switch" aria-checked="${uncounted}" aria-label="Ne pas compter cet appareil" data-act="uncount"><span></span></button></div>`)
  + box('Prestataires', `<p>Cloudflare achemine les échanges avec le serveur : il a accès à votre adresse IP et au contenu de ces échanges. Le service de votre navigateur (Google, Mozilla, Apple ou Microsoft) transmet les notifications, sans pouvoir les lire. OVHcloud héberge une sauvegarde chiffrée, en France.</p>
    <p>Cloudflare et ces services peuvent traiter des données hors de l’Union européenne, notamment aux États-Unis. ${link('https://www.cloudflare.com/fr-fr/privacypolicy/', 'Politique de Cloudflare')}</p>
    <p>Vos données ne sont ni vendues, ni transmises à la SNCF.</p>`)
  + box('Vos droits', `<p>Vous pouvez demander l’accès à vos données, leur rectification, leur effacement, leur limitation ou leur portabilité. Vous pouvez aussi vous opposer à l’usage de votre adresse IP. Écrivez au contact ci-dessous.</p>
    <p>Le serveur ne connaissant pas votre identité, le bouton « Tout effacer » reste le moyen le plus sûr.</p>
    <p>Le traitement repose sur le service que vous demandez (article 6.1.b du RGPD) et, pour l’adresse IP, sur l’intérêt légitime (article 6.1.f). Vous pouvez adresser une réclamation à la ${link('https://www.cnil.fr/fr/plaintes', 'CNIL')}.</p>`)
  + box('Mentions légales', `<p>TERaleur est une application personnelle, gratuite et indépendante de la SNCF.</p>
    <dl>${field('Éditeur et responsable des données', legal?.editor)}${field('Contact', legal?.contact)}${field('Hébergeur', legal?.host)}</dl>
    <p>Les horaires proviennent de la ${link('https://transport.data.gouv.fr/datasets/horaires-sncf', 'SNCF, via transport.data.gouv.fr')} (licence ODbL). Ils sont donnés à titre indicatif : en cas de doute, veuillez suivre les annonces en gare. Le ${link('https://github.com/mtruel/teraleur', 'code source')} est public.</p>`);
}
