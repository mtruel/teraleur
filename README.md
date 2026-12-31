# TERaleur

Suit un trajet TER quotidien et prévient par notification en cas de retard ou de suppression.
C'est une appli web installable sur Android (PWA), avec un petit serveur Node à héberger chez soi.

- **Accueil** : le prochain trajet, son état, l'heure où partir de chez soi.
- **Trajet** : tous les trains de la journée, ouverts sur le tien, y compris ceux déjà passés avec leur retard ou leur suppression, et le meilleur choix si ça coince
  (le train encore attrapable qui arrive au plus près de l'heure habituelle). Les trajets avec un changement
  sont proposés s'ils font arriver au moins 5 min plus tôt qu'un direct, avec le temps de changer (3 min, réglable).
  Tout est calculé sur les heures réelles, retards compris.
- **Trajet ponctuel** : les prochains trains entre deux gares, maintenant ou à partir d'une heure choisie,
  retards et changements compris. Seule la dernière recherche est retenue, sur le téléphone.
- **Pause** : en haut des réglages, coupe toutes les alertes jusqu'à demain ou jusqu'à une date choisie, incluse.
- **Correspondances** : autorisées ou non, dans la configuration, les réglages et la recherche ponctuelle. Un trajet habituel peut
  avoir un changement : l'appli suit les deux trains, montre la gare, le temps pour changer et les voies, et signale une correspondance
  ratée. Une fois dans le premier train, elle indique le prochain à prendre à la gare de changement. Un seul changement par trajet, pas à cheval sur minuit.
- **Notifications** : une par événement. À l'heure, retard, suppression, retour à la normale, et la veille à partir de 18 h si le train de demain est supprimé.

## Lancer

```sh
npm ci && npm start          # http://127.0.0.1:8080
npm test
```

Au premier démarrage, le serveur télécharge les horaires SNCF (5 Mo). Avec Docker : `docker compose up -d --build`.

Pour installer l'appli et recevoir les notifications, il faut l'ouvrir en **HTTPS**, derrière un reverse proxy. Le serveur doit pouvoir joindre `eu.ftp.opendatasoft.com`, `proxy.transport.data.gouv.fr` et le service push du navigateur (`fcm.googleapis.com` pour Chrome).

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT`, `HOST` | `8080`, `127.0.0.1` | Adresse d'écoute |
| `DATA_DIR` | `./data` | `teraleur.db` (SQLite) : clés d'envoi, abonnements et trains à surveiller. À sauvegarder, à garder privé |
| `CACHE_DIR` | `DATA_DIR` | Export des horaires, retéléchargeable |
| `VAPID_SUBJECT` | adresse du dépôt | Contact transmis au service push |
| `STATS_PORT` | vide | Port de la page de statistiques. Vide, pas de page. **Ne jamais le publier sur Internet** : elle n'a pas de mot de passe |
| `LEGAL_EDITOR`, `LEGAL_CONTACT`, `LEGAL_HOST` | vides | Mentions légales affichées par l'appli : éditeur, contact, hébergeur. `\n` pour aller à la ligne. À remplir avant d'ouvrir au public |

## Vie privée

Pas de compte ni de code. Les trajets, le temps jusqu'à la gare et les réglages sont sur le téléphone, qui calcule lui-même l'heure où partir et le meilleur choix. Effacer les données du site, ou changer de téléphone, oblige à refaire la configuration.

Une appli web fermée ne peut pas vérifier les trains de façon fiable, donc si les notifications sont activées le serveur garde, par téléphone :

- l'adresse d'envoi donnée par le navigateur ;
- pour chaque trajet : les deux gares, l'heure du train (et, s'il y a un changement, la gare et l'heure du second train), le temps minimum de correspondance, et quand prévenir (types d'alerte, délai, jours, pause) ;
- ce qui a déjà été signalé, pour ne pas le répéter.

Chaque téléphone se fait reconnaître par un secret aléatoire dont le serveur ne garde que l'empreinte (SHA-256). L'entrée est supprimée quand toutes les alertes sont coupées, quand l'abonnement expire, ou après 90 jours sans ouverture de l'appli ni notification. Le contenu des notifications est chiffré de bout en bout entre le serveur et le téléphone (Web Push).

La page « Confidentialité et mentions légales » (`public/privacy.js`, à l'adresse `/#confidentialite`) dit tout cela aux utilisateurs et permet de tout effacer, sur le téléphone et sur le serveur. Elle suppose un accès par Cloudflare et une sauvegarde chiffrée gardée 30 jours au plus, sur le serveur et chez OVHcloud : **la corriger si le code ou l'hébergement change**.

## Statistiques

Avec `STATS_PORT=8081`, le serveur ouvre un second port qui ne sert qu'une page de statistiques, à placer derrière un reverse proxy local. Le port principal n'y donne pas accès, et la page refuse les requêtes venues de Cloudflare.

Elle montre des totaux par jour : ouvertures, appareils, installations, trajets ponctuels, inscrits aux alertes, notifications envoyées et refusées. Ni identifiant, ni adresse IP, ni service tiers : c'est le téléphone qui retient s'il a déjà été compté aujourd'hui. Les totaux sont dans `teraleur.db`, gardés 25 mois.

Les chiffres sont approximatifs :

- une installation est comptée quand Chrome l'annonce, ou à la première ouverture depuis l'écran d'accueil (iPhone) ; une désinstallation ne se voit pas ;
- sur iPhone, Safari et l'appli installée ont chacun leur stockage, donc comptent comme deux appareils ;
- « Ne pas compter cet appareil », dans la page Confidentialité, coupe tout envoi depuis ce téléphone (à refaire après « Tout effacer ») ; ses alertes restent dans les totaux d'inscrits et de notifications ;
- `POST /api/count` est public : quelqu'un de mal intentionné peut gonfler les totaux, rien de plus.

## Sur Internet

L'API est ouverte à tous. L'appli est prévue pour passer par un tunnel Cloudflare : aucun port à ouvrir, et l'en-tête `CF-Connecting-IP` sert à limiter les inscriptions à 20 nouveaux téléphones par heure et par connexion (500 téléphones en tout). Ajouter une règle de limitation de débit sur `/api/` dans Cloudflare. Cloudflare déchiffre le trafic : il voit les gares demandées et ce que le téléphone envoie au serveur.

Les horaires sont gardés en mémoire sous forme compacte : compter environ 150 Mo.

`GET /healthz` répond 200 une fois les horaires chargés : c'est le contrôle du conteneur.

## Surveillance

`GET /status` répond `200 ok` quand tout marche, sinon `503` avec une ligne par problème : horaires SNCF plus mis à jour depuis 36 h, temps réel plus reçu depuis 20 min, trains plus vérifiés depuis 10 min, ou notifications refusées par le service d'envoi (au moins 3 refus de suite, dont un dans la dernière heure). Un refus ne se voit qu'au moment d'envoyer une notification. La page ne contient aucune donnée sur les utilisateurs.

À faire interroger par un outil de surveillance, dont un hors de chez soi : celui qui tourne sur le serveur ne peut pas annoncer sa propre panne.

## Sauvegarde

Si `teraleur.db` est perdue, chaque téléphone doit réactiver ses alertes. Pour la copier sans arrêter le serveur :

```sh
docker exec teraleur node server/backup.js   # écrit et vérifie /data/backup/teraleur.db
```

C'est cette copie qu'il faut sauvegarder, pas la base en service. Pour restaurer : arrêter le conteneur, remettre la copie à la place de `teraleur.db` (supprimer un éventuel `teraleur.db-journal`, propriétaire uid 1000), redémarrer.

L'ancien `state.json` est repris au premier démarrage, puis supprimé.

## Déploiement continu

`main` ne change que par pull request. GitHub Actions teste, puis publie une image arm64 sur `ghcr.io/mtruel/teraleur` :

- `latest` à chaque merge dans `main`, et chaque dimanche pour prendre les correctifs de sécurité de Node et d'Alpine ;
- `pr-<N>` à chaque push sur une PR de ce dépôt (pas d'un fork), supprimée à sa fermeture.

Le serveur relève ces images et relance les conteneurs avec Docker Compose. La variable de dépôt `PREVIEW_URL`, avec `{number}` à la place du numéro, ajoute le lien de l'aperçu sur la PR.

## Données

Horaires (GTFS) et temps réel (GTFS-RT) de la SNCF, via [transport.data.gouv.fr](https://transport.data.gouv.fr/datasets/horaires-sncf), licence ODbL. Aucune clé n'est nécessaire.
La voie vient du flux SIRI Lite du même jeu de données, seulement pendant que l'appli est ouverte. La SNCF la publie peu avant le départ, et pas pour tous les trains : l'appli n'affiche rien tant qu'elle n'est pas annoncée, ni quand l'information a plus de 10 min.
La SNCF retire les trains du temps réel une fois passés : le serveur relève le flux toutes les 5 min et garde en mémoire, jusqu'au lendemain, ceux qui étaient en retard ou supprimés. Un redémarrage efface cette mémoire.
Tant qu'un train n'est pas dans le temps réel, l'appli affiche « Prévu » et non « À l'heure ».

Police : [Inter](https://rsms.me/inter/), licence OFL (`public/inter-LICENSE.txt`).

## Licence

© 2026 mtruel. Code sous licence [AGPL-3.0](LICENSE) : tu peux l'utiliser, le modifier et le partager, à condition de publier tes modifications sous la même licence, y compris si tu en fais un service en ligne. Dans ce cas, fais pointer le lien « Code source » de l'appli vers ta version.
