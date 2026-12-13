# Les affaires de LFI

Site public (diaporama des affaires, fiches) et back-office d'édition, d'après le design « Affaires judiciaires LFI ».

- **Astro 7** en rendu serveur, adaptateur **Node** (mode `standalone`)
- **SQLite** via le module `node:sqlite` intégré à Node (aucune dépendance native)
- Back-office protégé par un mot de passe unique, session en cookie signé

## Prérequis

Node.js **22.13 ou plus récent**.

## Démarrer en local

```sh
npm install
cp .env.example .env        # puis renseigner ADMIN_PASSWORD et SESSION_SECRET
npm run dev                 # http://localhost:4321
```

Au premier lancement, la base `data/affaires.db` est créée et remplie avec les 24 affaires du design, **en brouillon et sans source**.
Le site public n'affiche que les affaires **publiées et sourcées** : il est donc vide tant qu'aucune source n'a été ajoutée.

Pour prévisualiser toutes les affaires (brouillons compris) :

```sh
AFFICHER_BROUILLONS=1 npm run dev
```

## Back-office

`/admin` : connexion avec `ADMIN_PASSWORD`.

- Liste des affaires : recherche, filtres (statut, catégorie, publication), tri par colonne, interrupteur de publication.
- Fiche d'édition : personne, fonction, intitulé affiché (la partie entre `[crochets]` s'affiche en jaune), catégorie, statut, dates, juridiction, motif, peine, détails, photo, sources.
- Règle : **une affaire sans source ne peut pas être publiée**. Elle peut être enregistrée en brouillon.
- La date de mise à jour est remplie automatiquement à chaque enregistrement.

La section du site dépend de la catégorie : « Condamnation » → Condamnations, « Procédure en cours » → Procédures en cours, « Jeune Garde » → selon le statut (mise en examen ou procès à venir → Procédures, sinon Condamnations).

## Mise en production

```sh
npm ci
npm run build
HOST=0.0.0.0 PORT=8080 ADMIN_PASSWORD=… SESSION_SECRET=… CONTACT_EMAIL=… DATA_DIR=/var/lib/affaires npm start
```

| Variable | Rôle |
| --- | --- |
| `ADMIN_PASSWORD` | Mot de passe du back-office (obligatoire) |
| `SESSION_SECRET` | Secret de signature du cookie de session (obligatoire en production) |
| `CONTACT_EMAIL` | Adresse des boutons « Signaler une erreur » et « Demander une correction » |
| `DATA_DIR` | Dossier de la base SQLite ; il doit être **persistant** (volume) |
| `HOST`, `PORT` | Adresse d'écoute du serveur Node |

Il faut un hébergeur qui exécute un processus Node avec un disque persistant (VPS, Fly.io, Railway, Render avec disque, etc.).
Pensez à sauvegarder régulièrement le fichier `affaires.db`.

## Structure

```
src/
  lib/model.ts      statuts, catégories, dates, historique de procédure
  lib/db.ts         accès SQLite et données initiales (seed.json)
  lib/auth.ts       session du back-office
  middleware.ts     protection de /admin
  pages/index.astro             accueil (diaporama)
  pages/affaires/[slug].astro   fiche affaire
  pages/admin/…                 back-office
  styles/public.css, admin.css
```
