# Terraleur

Suit un trajet TER quotidien et prévient par notification en cas de retard ou de suppression.
C'est une appli web installable sur Android (PWA), avec un petit serveur Node à héberger chez soi.

- **Accueil** : le prochain trajet, son état, l'heure où partir de chez soi.
- **Trajet** : tous les trains autour de l'horaire habituel, et le meilleur choix si ça coince
  (le train encore attrapable qui arrive au plus près de l'heure habituelle).
- **Notifications** : une par événement. À l'heure, retard, suppression, retour à la normale, et la veille à partir de 18 h si le train de demain est supprimé.

## Lancer

```sh
npm ci && npm start          # http://127.0.0.1:8080
npm test
```

Au premier démarrage, le serveur télécharge les horaires SNCF (5 Mo) et affiche un **code d'accès** dans ses journaux ; l'appli le demande une fois par appareil. Avec Docker : `docker compose up -d --build`, puis `docker logs terraleur`.

Pour installer l'appli et recevoir les notifications, il faut l'ouvrir en **HTTPS**, derrière un reverse proxy qui transmet `X-Forwarded-Proto`. Le serveur doit pouvoir joindre `eu.ftp.opendatasoft.com`, `proxy.transport.data.gouv.fr` et le service push du navigateur (`fcm.googleapis.com` pour Chrome).

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT`, `HOST` | `8080`, `127.0.0.1` | Adresse d'écoute |
| `DATA_DIR` | `./data` | `state.json` : clés, configuration, abonnements. À sauvegarder, à garder privé |
| `CACHE_DIR` | `DATA_DIR` | Export des horaires, retéléchargeable |
| `ACCESS_CODE` | généré | Remplace le code d'accès. `off` le supprime : seulement si l'appli n'est joignable que par un réseau privé (LAN, VPN) |
| `VAPID_SUBJECT` | adresse du dépôt | Contact transmis au service push |

`GET /healthz` répond 200 une fois les horaires chargés.

## Déploiement continu

`main` ne change que par pull request. GitHub Actions teste, puis publie une image arm64 sur `ghcr.io/mtruel/terraleur` :

- `latest` à chaque merge dans `main` ;
- `pr-<N>` à chaque push sur une PR de ce dépôt (pas d'un fork), supprimée à sa fermeture.

Le serveur relève ces images et relance les conteneurs avec Docker Compose. La variable de dépôt `PREVIEW_URL`, avec `{number}` à la place du numéro, ajoute le lien de l'aperçu sur la PR.

## Données

Horaires (GTFS) et temps réel (GTFS-RT) de la SNCF, via [transport.data.gouv.fr](https://transport.data.gouv.fr/datasets/horaires-sncf), licence ODbL. Aucune clé n'est nécessaire.
Ces données ne donnent pas la voie. Tant qu'un train n'est pas dans le temps réel, l'appli affiche « Prévu » et non « À l'heure ».

Police : [Inter](https://rsms.me/inter/), licence OFL (`public/inter-LICENSE.txt`).
