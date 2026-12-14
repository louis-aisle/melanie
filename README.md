# Les affaires de LFI

Site public (diaporama des affaires, fiches) et back-office d'édition, d'après le design « Affaires judiciaires LFI ».

- **Astro 7** en rendu serveur, déployé sur **Vercel** (offre gratuite Hobby)
- Base **Turso** (SQLite hébergé, offre gratuite) ; en local, un simple fichier SQLite
- Back-office protégé par un mot de passe unique, session en cookie signé

## Prérequis

Node.js **22 ou plus récent**.

## Démarrer en local

```sh
npm install
cp .env.example .env        # puis renseigner ADMIN_PASSWORD et SESSION_SECRET
npm run dev                 # http://localhost:4321
```

Au premier lancement (sans `TURSO_DATABASE_URL`), la base locale `data/affaires.db` est créée et remplie avec les 24 affaires du design, **en brouillon et sans source**.
Le site public n'affiche que les affaires **publiées et sourcées** : il est donc vide tant qu'aucune source n'a été ajoutée.

Pour prévisualiser toutes les affaires (brouillons compris) :

```sh
AFFICHER_BROUILLONS=1 npm run dev
```

## Back-office

`/admin` : connexion avec `ADMIN_PASSWORD`.

- Liste des affaires : recherche, filtres (statut, catégorie, publication), tri par colonne, interrupteur de publication.
- Personnes (`/admin/personnes`) : nom et photo de chaque personne. Renommer une personne met à jour toutes ses affaires ; une personne n'est supprimable que si aucune affaire ne la vise.
- **Photos** : la photo d'une personne s'affiche sur toutes ses affaires, sauf si l'affaire a sa propre photo. On peut envoyer un fichier (réduit à 1200 px dans le navigateur) ou coller l'adresse d'une image : elle est alors téléchargée et copiée dans le stockage du site. Le site n'affiche que les images de son stockage, jamais une adresse externe.
- Fiche d'édition : personne (choisie dans la liste, ou « + Nouvelle personne… » pour la créer à l'enregistrement ; un nom déjà connu, casse et accents ignorés, réutilise la fiche existante), fonction, intitulé affiché (la partie entre `[crochets]` s'affiche en jaune), catégorie, statut, dates, juridiction, motif, peine, détails, photo, sources.
- Règle : **une affaire sans source ne peut pas être publiée**. Elle peut être enregistrée en brouillon.
- La date de mise à jour est remplie automatiquement à chaque enregistrement.

La section du site dépend de la catégorie : « Condamnation » → Condamnations, « Procédure en cours » → Procédures en cours, « Jeune Garde » → selon le statut (mise en examen ou procès à venir → Procédures, sinon Condamnations).

## Mise en production (gratuite) : Turso + Vercel

### 1. Créer la base Turso

Dans le tableau de bord Turso (ou avec la CLI `turso`) :

1. Créer une base, par exemple `affaires-lfi`, dans la région la plus proche (Europe).
2. Récupérer son **URL** (`libsql://affaires-lfi-<compte>.turso.io`) : `turso db show affaires-lfi --url`.
3. Créer un **jeton d'accès** pour cette base : `turso db tokens create affaires-lfi`.

Inutile de créer la table : le site la crée et la remplit avec les 24 affaires au premier affichage.

### 2. Importer le projet dans Vercel

1. *Add New… → Project*, choisir le dépôt GitHub `louis-aisle/melanie`, branche `main`.
2. Vercel détecte Astro : laisser les réglages par défaut.
3. Dans *Environment Variables*, ajouter :

| Variable | Valeur |
| --- | --- |
| `TURSO_DATABASE_URL` | URL `libsql://…` de l'étape 1 |
| `TURSO_AUTH_TOKEN` | jeton de l'étape 1 |
| `ADMIN_PASSWORD` | mot de passe du back-office |
| `SESSION_SECRET` | longue chaîne aléatoire (`openssl rand -base64 32`) |
| `CONTACT_EMAIL` | adresse des boutons « Signaler une erreur » |
| `MCP_TOKEN` | facultatif : jeton de l'agent IA (voir plus bas), `openssl rand -base64 32` |
| `BLOB_READ_WRITE_TOKEN` | ajouté automatiquement par Vercel quand un Blob store est connecté au projet (étape 3) |

4. *Deploy*. Chaque push sur `main` redéploie automatiquement.

### 3. Stockage des photos : Vercel Blob

Vercel n'a pas de disque persistant : les photos envoyées depuis le back-office sont stockées dans Vercel Blob (inclus dans l'offre Hobby).

1. Dans le projet Vercel : *Storage → Create Database → Blob*, nommer le store (ex. `photos-affaires`), accès **Public**.
2. Le connecter au projet (environnements Production et Preview) : Vercel ajoute la variable `BLOB_READ_WRITE_TOKEN`.
3. Redéployer (*Deployments → … → Redeploy*).

Sans ce store, l'envoi ou l'import d'une photo affiche une erreur. En local, sans jeton, les fichiers vont dans `public/uploads/`.

### Limites des offres gratuites (décembre 2026)

- **Turso Free** : 100 bases, 5 Go, 500 millions de lignes lues et 10 millions écrites par mois. Pas de dépassement payant possible : au-delà, il faut passer à une offre payante.
- **Vercel Hobby** : réservé à un usage personnel non commercial ; 1 million d'invocations de fonctions et 100 Go de transfert par mois.

Largement suffisant pour ce site (24 affaires, chaque page lit au plus quelques dizaines de lignes).

Pensez à exporter la base de temps en temps : `turso db shell affaires-lfi .dump > sauvegarde.sql`.

## Gérer les affaires avec un agent IA (MCP)

Le site expose un serveur **MCP** (Model Context Protocol) sur `https://<votre-site>/api/mcp`. Un agent IA (Claude, ou tout client MCP) peut alors gérer le contenu sans passer par le back-office.

Outils proposés : `lister_affaires`, `lire_affaire`, `creer_affaire`, `modifier_affaire`, `ajouter_source`, `retirer_source`, `publier_affaire`, `supprimer_affaire`, et pour les personnes `lister_personnes`, `lire_personne`, `creer_personne`, `modifier_personne`, `supprimer_personne`, `importer_photos_externes` (copie dans le stockage les photos saisies par adresse avant l'import automatique).

Une affaire vise une personne par son nom (`personne`, fiche créée si elle n'existe pas) ou par son identifiant (`personne_id`). La photo d'une personne se règle avec `modifier_personne` (adresse https://, copiée dans le stockage) ; le champ `photo` d'une affaire est sa photo propre, vide pour reprendre celle de la personne.

Mêmes règles que le back-office :

- toute affaire créée par l'agent part **en brouillon** ;
- la publication est **refusée sans au moins une source** ; retirer la dernière source d'une affaire publiée la repasse en brouillon ;
- seule une affaire non publiée peut être supprimée ; une personne visée par une affaire ne peut pas l'être.

### Activer l'accès

1. Générer un jeton : `openssl rand -base64 32`.
2. Dans Vercel, *Settings → Environment Variables*, ajouter `MCP_TOKEN` avec cette valeur, puis redéployer.

Sans `MCP_TOKEN` (ou s'il fait moins de 32 caractères), `/api/mcp` répond 503 : l'accès agent est désactivé. Pour couper l'accès, supprimez la variable ; pour changer de jeton, remplacez-la (et mettez à jour l'agent).

Le jeton s'envoie dans l'en-tête `Authorization: Bearer <jeton>`, jamais dans l'URL.

### Connecter Claude

- **claude.ai / Claude Desktop** : *Paramètres → Connecteurs → Ajouter un connecteur personnalisé*. URL : `https://<votre-site>/api/mcp`. Comme méthode de connexion, choisir **API key**, coller le jeton et l'envoyer en `Authorization: Bearer` (selon la version de la fenêtre : *Send as*, ou bien *Request headers* avec le nom `Authorization` et la valeur `Bearer <jeton>`).
- **Claude Code** :

  ```sh
  claude mcp add --transport http affaires-lfi https://<votre-site>/api/mcp \
    --header "Authorization: Bearer <jeton>"
  ```

Exemple de demande : « Liste les affaires sans source, puis ajoute à l'affaire Quatennens la source suivante… et publie-la. »

Vérifiez les faits dans les sources avant de publier : les personnes non définitivement condamnées sont présumées innocentes.

## Structure

```
src/
  lib/model.ts      statuts, catégories, dates, historique de procédure
  lib/db.ts         accès à la base (Turso / fichier local), personnes, données initiales (seed.json)
  lib/photos.ts     stockage des photos (Vercel Blob / public/uploads en local)
  lib/auth.ts       session du back-office
  lib/mcp.ts        outils de l'agent IA (serveur MCP)
  middleware.ts     protection de /admin
  pages/api/mcp.ts              point d'accès MCP protégé par MCP_TOKEN
  pages/index.astro             accueil (diaporama)
  pages/affaires/[slug].astro   fiche affaire
  pages/admin/…                 back-office
  styles/public.css, admin.css
```
