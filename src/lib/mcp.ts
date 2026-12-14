// Serveur MCP : permet à un agent IA (Claude, etc.) de gérer les affaires sans passer par le back-office.
// Mêmes règles que le back-office : une affaire sans source ne peut pas être publiée,
// et toute création par l'agent part en brouillon.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  NomPris, affairesDe, blank, create, createPersonne, ensurePersonne, getById, getPersonne, listAll, listPersonnes,
  photosExternes, remove, removePersonne, remplacerPhoto, update, updatePersonne,
} from './db';
import {
  type Affaire, type Personne, type Source, CATEGORIES, CATEGORIE_KEYS, STATUTS, STATUT_KEYS,
  hasSource, parseDate, photoDe, plainTitle, sectionOf, slugify,
} from './model';
import { PhotoRefusee, importerPhoto, supprimerPhoto } from './photos';
import { completerDepuisWikimedia } from './wikimedia';

type Fiche = Omit<Affaire, 'id' | 'slug'>;

const statut = z.enum(STATUT_KEYS as [string, ...string[]]).describe(
  'Statut : ' + STATUT_KEYS.map((k) => `${k} = ${STATUTS[k].label} (${STATUTS[k].aide})`).join(' ; '),
);
const categorie = z.enum(CATEGORIE_KEYS as [string, ...string[]]).describe(
  'Catégorie : ' + CATEGORIE_KEYS.map((k) => `${k} = ${CATEGORIES[k]}`).join(' ; ') +
    '. « jeune-garde » est rangé dans Procédures si le statut est mex ou pav, sinon dans Condamnations.',
);
const source = z.object({
  titre: z.string().describe("Titre de l'article et média, ex. « Titre de l'article — Le Monde »"),
  url: z.string().describe('Adresse https:// de la source'),
});

const champs = {
  personne: z.string().optional().describe(
    "Nom de la personne visée : rattache l'affaire à la fiche personne de ce nom (casse et accents ignorés), créée si elle n'existe pas. " +
      'Chaîne vide : aucune personne (groupe non nommé). Pour viser une fiche précise, préférez personne_id (voir lister_personnes).',
  ),
  titre: z.string().optional().describe("Intitulé affiché à la place du nom (facultatif). La partie entre [crochets] s'affiche en jaune."),
  fonction: z.string().optional().describe('Fonction au moment des faits ou de la décision'),
  categorie: categorie.optional(),
  statut: statut.optional(),
  date: z.string().optional().describe('Date de la décision ou de la mise en examen : JJ/MM/AAAA, MM/AAAA ou AAAA-MM-JJ'),
  date_affichee: z.string().optional().describe("Texte qui remplace la date à l'écran, ex. « Procès prévu le 10 févr. 2027 »"),
  juridiction: z.string().optional().describe('Ex. Tribunal correctionnel de Marseille'),
  motif: z.string().optional().describe('Infraction, en une phrase'),
  peine: z.string().optional(),
  details: z.string().optional().describe('Contexte, historique de la procédure, réaction de la personne'),
  photo: z.string().optional().describe(
    "Photo propre à cette affaire : adresse https://… d'une image, téléchargée et copiée dans le stockage du site. " +
      "Chaîne vide : l'affaire reprend la photo de la personne. " +
      'Pour la photo d’une personne, utilisez modifier_personne.',
  ),
  photo_credit: z.string().optional().describe('Crédit de la photo propre à l’affaire : auteur et licence'),
  photo_source: z.string().optional().describe("Page d'origine de la photo propre à l'affaire"),
};
type Champs = Partial<Record<keyof typeof champs, string>> & { personne_id?: number };
const personneId = z.number().int().positive().describe('Identifiant de la personne (voir lister_personnes)');
const photoUrl = /^(https?:\/\/|\/)\S+$/i;

const id = z.number().int().positive().describe("Identifiant de l'affaire (voir lister_affaires)");

class Refus extends Error {}

function verifier(a: Fiche): void {
  const err: string[] = [];
  if (!a.personne.trim() && !a.titre.trim()) err.push('Indiquez une personne ou, pour un groupe, un intitulé.');
  if (!a.motif.trim()) err.push('Le motif est obligatoire.');
  if (!a.date) err.push('Date invalide : utilisez JJ/MM/AAAA, MM/AAAA ou AAAA-MM-JJ.');
  if (a.photo && !photoUrl.test(a.photo)) err.push("L'adresse de la photo doit commencer par https:// ou /.");
  for (const s of a.sources) {
    if (!/^https?:\/\/\S+$/i.test(s.url)) err.push(`URL de source invalide : ${s.url}`);
  }
  if (err.length) throw new Refus(err.join(' '));
}

async function appliquer(base: Fiche, p: Champs): Promise<Fiche> {
  const a: Fiche = { ...base };
  if (p.personne_id !== undefined && p.personne !== undefined) {
    throw new Refus('Indiquez soit personne (un nom), soit personne_id, pas les deux.');
  }
  if (p.personne_id !== undefined) {
    const pers = await getPersonne(p.personne_id);
    if (!pers) throw new Refus(`Aucune personne avec l'identifiant ${p.personne_id}.`);
    a.personne_id = pers.id;
    a.personne = pers.nom;
  }
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || k === 'personne_id') continue;
    if (k === 'personne') {
      const nom = String(v).trim();
      a.personne_id = nom ? await ensurePersonne(nom) : null;
      a.personne = nom ? ((await getPersonne(a.personne_id!))?.nom ?? nom) : '';
    } else if (k === 'photo') {
      a.photo = await importerPhoto(String(v), slugify(a.personne || a.titre || 'affaire'));
    } else if (k === 'date') {

      a.date = parseDate(String(v)) ?? '';
    } else {
      (a as unknown as Record<string, string>)[k] = String(v).trim();
    }
  }
  return a;
}

function propres(sources: Source[]): Source[] {
  return sources.map((s) => ({ titre: s.titre.trim(), url: s.url.trim() })).filter((s) => s.url);
}

function resume(a: Affaire, origine: string) {
  return {
    id: a.id,
    intitule: plainTitle(a),
    personne: a.personne,
    personne_id: a.personne_id,
    statut: a.statut,
    categorie: a.categorie,
    section: sectionOf(a),
    date: a.date,
    motif: a.motif,
    publie: a.publie && hasSource(a),
    sources: a.sources.filter((s) => s.url).length,
    photo: photoDe(a) || null,
    maj_le: a.maj_le,
    adresse_publique: a.publie && hasSource(a) ? `${origine}/affaires/${a.slug}` : null,
  };
}

function complet(a: Affaire, origine: string) {
  return {
    ...a,
    photo_affichee: photoDe(a) || null,
    publie: a.publie && hasSource(a),
    adresse_publique: resume(a, origine).adresse_publique,
  };
}

function fichePersonne(p: Personne, affaires: Affaire[], origine: string) {
  return { ...p, affaires: affaires.map((a) => resume(a, origine)) };
}

async function chargerPersonne(n: number): Promise<Personne> {
  const p = await getPersonne(n);
  if (!p) throw new Refus(`Aucune personne avec l'identifiant ${n}.`);
  return p;
}

const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const ko = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

async function charger(n: number): Promise<Affaire> {
  const a = await getById(n);
  if (!a) throw new Refus(`Aucune affaire avec l'identifiant ${n}.`);
  return a;
}

function sur<A>(f: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      return ok(await f(args));
    } catch (e) {
      if (e instanceof Refus || e instanceof PhotoRefusee) return ko(e.message);
      throw e;
    }
  };
}

export function serveurMcp(origine: string): McpServer {
  const s = new McpServer(
    { name: 'affaires-lfi', version: '1.0.0' },
    {
      instructions:
        "Gestion des affaires du site « Les affaires de LFI ». Règles : toute affaire créée part en brouillon ; " +
        "une affaire ne peut être publiée qu'avec au moins une source (URL d'un article ou d'une décision). " +
        "Le site public n'affiche que les affaires publiées et sourcées. Vérifiez les faits dans les sources avant de publier : " +
        "les personnes non définitivement condamnées sont présumées innocentes.",
    },
  );

  s.registerTool('lister_affaires', {
    title: 'Lister les affaires',
    description: 'Liste les affaires (brouillons compris), par date décroissante, avec filtres facultatifs.',
    inputSchema: {
      recherche: z.string().optional().describe('Texte cherché dans le nom, l\'intitulé, la fonction, le motif et la juridiction'),
      publie: z.boolean().optional().describe('true : seulement les publiées ; false : seulement les brouillons'),
      categorie: categorie.optional(),
      statut: statut.optional(),
      sans_source: z.boolean().optional().describe('true : seulement les affaires sans aucune source'),
      personne_id: personneId.optional(),
    },
    annotations: { readOnlyHint: true },
  }, sur(async (f: { recherche?: string; publie?: boolean; categorie?: string; statut?: string; sans_source?: boolean; personne_id?: number }) => {
    const q = (f.recherche ?? '').toLowerCase().trim();
    const list = (await listAll()).filter((a) => {
      const pub = a.publie && hasSource(a);
      if (f.publie !== undefined && pub !== f.publie) return false;
      if (f.categorie && a.categorie !== f.categorie) return false;
      if (f.statut && a.statut !== f.statut) return false;
      if (f.sans_source && hasSource(a)) return false;
      if (f.personne_id !== undefined && a.personne_id !== f.personne_id) return false;
      if (q && ![a.personne, a.titre, a.fonction, a.motif, a.juridiction].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
    return { nombre: list.length, affaires: list.map((a) => resume(a, origine)) };
  }));

  s.registerTool('lire_affaire', {
    title: 'Lire une affaire',
    description: "Renvoie tous les champs d'une affaire, sources comprises.",
    inputSchema: { id },
    annotations: { readOnlyHint: true },
  }, sur(async ({ id }: { id: number }) => complet(await charger(id), origine)));

  s.registerTool('creer_affaire', {
    title: 'Créer une affaire',
    description: 'Crée une affaire, toujours en brouillon. Obligatoire : personne ou personne_id (ou titre pour un groupe), date, motif. Publiez ensuite avec publier_affaire.',
    inputSchema: { ...champs, personne_id: personneId.optional(), sources: z.array(source).optional().describe('Sources (articles, décisions)') },
  }, sur(async (p: Champs & { sources?: Source[] }) => {
    const { sources, ...rest } = p;
    const a = await appliquer(blank(), rest);
    a.sources = propres(sources ?? []);
    a.publie = false;
    verifier(a);
    const n = await create(a);
    return { message: 'Affaire créée en brouillon.', affaire: complet(await charger(n), origine) };
  }));

  s.registerTool('modifier_affaire', {
    title: 'Modifier une affaire',
    description: "Modifie les champs indiqués d'une affaire ; les autres restent inchangés. Pour les sources, utilisez ajouter_source / retirer_source.",
    inputSchema: { id, ...champs, personne_id: personneId.optional() },
  }, sur(async ({ id, ...p }: { id: number } & Champs) => {
    const { id: _i, slug: _s, ...avant } = await charger(id);
    const a = await appliquer(avant, p);
    verifier(a);
    await update(id, a);
    if (avant.photo !== a.photo) await supprimerPhoto(avant.photo);
    return { message: 'Affaire modifiée.', affaire: complet(await charger(id), origine) };
  }));

  s.registerTool('ajouter_source', {
    title: 'Ajouter une source',
    description: 'Ajoute une source (article, décision) à une affaire.',
    inputSchema: { id, ...source.shape },
  }, sur(async ({ id, titre, url }: { id: number; titre: string; url: string }) => {
    const { id: _i, slug: _s, ...a } = await charger(id);
    if (a.sources.some((x) => x.url === url.trim())) throw new Refus('Cette source est déjà présente.');
    a.sources = propres([...a.sources, { titre, url }]);
    verifier(a);
    await update(id, a);
    return { message: 'Source ajoutée.', affaire: complet(await charger(id), origine) };
  }));

  s.registerTool('retirer_source', {
    title: 'Retirer une source',
    description: "Retire une source d'une affaire, par son URL. Si plus aucune source ne reste, l'affaire repasse en brouillon.",
    inputSchema: { id, url: z.string().describe('URL exacte de la source à retirer') },
  }, sur(async ({ id, url }: { id: number; url: string }) => {
    const { id: _i, slug: _s, ...a } = await charger(id);
    const reste = a.sources.filter((x) => x.url !== url.trim());
    if (reste.length === a.sources.length) throw new Refus("Aucune source avec cette URL sur cette affaire.");
    a.sources = reste;
    let message = 'Source retirée.';
    if (!hasSource(a) && a.publie) {
      a.publie = false;
      message += " Plus aucune source : l'affaire repasse en brouillon.";
    }
    await update(id, a);
    return { message, affaire: complet(await charger(id), origine) };
  }));

  s.registerTool('publier_affaire', {
    title: 'Publier ou dépublier',
    description: "Publie une affaire sur le site (publie=true) ou la repasse en brouillon (publie=false). La publication est refusée sans au moins une source.",
    inputSchema: { id, publie: z.boolean() },
    annotations: { openWorldHint: true },
  }, sur(async ({ id, publie }: { id: number; publie: boolean }) => {
    const { id: _i, slug: _s, ...a } = await charger(id);
    if (publie && !hasSource(a)) throw new Refus('Publication refusée : ajoutez au moins une source (ajouter_source).');
    a.publie = publie;
    await update(id, a);
    return { message: publie ? 'Affaire publiée.' : 'Affaire repassée en brouillon.', affaire: complet(await charger(id), origine) };
  }));

  s.registerTool('supprimer_affaire', {
    title: 'Supprimer un brouillon',
    description: 'Supprime définitivement une affaire. Refusé pour une affaire publiée : dépubliez-la d\'abord.',
    inputSchema: { id },
    annotations: { destructiveHint: true },
  }, sur(async ({ id }: { id: number }) => {
    const a = await charger(id);
    if (a.publie && hasSource(a)) throw new Refus('Suppression refusée : cette affaire est publiée. Dépubliez-la d\'abord.');
    await remove(id);
    await supprimerPhoto(a.photo);
    return { message: `Affaire ${id} (« ${plainTitle(a)} ») supprimée.` };
  }));

  // ——— Personnes ———

  s.registerTool('lister_personnes', {
    title: 'Lister les personnes',
    description: "Liste les personnes (fiches réutilisées par les affaires), avec leur photo et leur nombre d'affaires.",
    inputSchema: { recherche: z.string().optional().describe('Texte cherché dans le nom') },
    annotations: { readOnlyHint: true },
  }, sur(async ({ recherche }: { recherche?: string }) => {
    const q = (recherche ?? '').toLowerCase().trim();
    const list = (await listPersonnes()).filter((p) => !q || p.nom.toLowerCase().includes(q));
    return { nombre: list.length, personnes: list };
  }));

  s.registerTool('lire_personne', {
    title: 'Lire une personne',
    description: 'Renvoie une personne et la liste de ses affaires.',
    inputSchema: { personne_id: personneId },
    annotations: { readOnlyHint: true },
  }, sur(async ({ personne_id }: { personne_id: number }) => {
    const p = await chargerPersonne(personne_id);
    return fichePersonne(p, await affairesDe(p.id), origine);
  }));

  s.registerTool('creer_personne', {
    title: 'Créer une personne',
    description: "Crée une fiche personne. Refusé si une personne du même nom existe (casse et accents ignorés). Les affaires s'y rattachent ensuite par personne_id ou par son nom.",
    inputSchema: {
      nom: z.string().describe('Prénom et nom'),
      photo: z.string().optional().describe('Adresse https:// de son portrait (téléchargé et copié dans le stockage du site), reprise par toutes ses affaires'),
      photo_credit: z.string().optional().describe('Crédit de la photo : auteur et licence, ex. « TrisHR, CC BY-SA 4.0 » (obligatoire pour une image sous licence CC BY ou BY-SA)'),
      photo_source: z.string().optional().describe("Page d'origine de la photo, ex. https://commons.wikimedia.org/wiki/File:…"),
    },
  }, sur(async ({ nom, photo, photo_credit, photo_source }: { nom: string; photo?: string; photo_credit?: string; photo_source?: string }) => {
    if (!nom.trim()) throw new Refus('Le nom est obligatoire.');
    try {
      const n = await createPersonne(nom, {
        photo: await importerPhoto(photo ?? '', slugify(nom)),
        photo_credit: (photo_credit ?? '').trim(),
        photo_source: (photo_source ?? '').trim(),
      });
      return { message: 'Personne créée.', personne: await chargerPersonne(n) };
    } catch (e) {
      if (e instanceof NomPris) throw new Refus(e.message);
      throw e;
    }
  }));

  s.registerTool('modifier_personne', {
    title: 'Modifier une personne',
    description: "Renomme une personne et/ou change sa photo. Le nouveau nom et la photo s'appliquent à toutes ses affaires (sauf celles qui ont leur propre photo).",
    inputSchema: {
      personne_id: personneId,
      nom: z.string().optional(),
      photo: z.string().optional().describe('Adresse https:// du portrait (téléchargé et copié dans le stockage du site) ; chaîne vide pour retirer la photo'),
      photo_credit: z.string().optional().describe('Crédit de la photo : auteur et licence, ex. « TrisHR, CC BY-SA 4.0 » (obligatoire pour une image sous licence CC BY ou BY-SA)'),
      photo_source: z.string().optional().describe("Page d'origine de la photo, ex. https://commons.wikimedia.org/wiki/File:…"),
    },
  }, sur(async ({ personne_id, nom, photo, photo_credit, photo_source }: { personne_id: number; nom?: string; photo?: string; photo_credit?: string; photo_source?: string }) => {
    const avant = await chargerPersonne(personne_id);
    const n = nom?.trim() || avant.nom;
    const p = {
      nom: n,
      photo: photo === undefined ? avant.photo : await importerPhoto(photo, slugify(n)),
      photo_credit: photo_credit === undefined ? avant.photo_credit : photo_credit.trim(),
      photo_source: photo_source === undefined ? avant.photo_source : photo_source.trim(),
    };
    try {
      await updatePersonne(personne_id, p);
    } catch (e) {
      if (e instanceof NomPris) throw new Refus(e.message);
      throw e;
    }
    if (avant.photo !== p.photo) await supprimerPhoto(avant.photo);
    return { message: 'Personne modifiée.', personne: await chargerPersonne(personne_id) };
  }));

  s.registerTool('importer_photos_externes', {
    title: 'Importer les photos externes',
    description:
      "Télécharge dans le stockage du site toutes les photos (personnes et affaires) encore enregistrées sous une adresse externe. " +
      "Le site n'affiche que les images de son stockage : tant qu'elle n'est pas importée, une photo externe n'apparaît pas. Sans effet si tout est déjà importé.",
    inputSchema: {},
    annotations: { idempotentHint: true, openWorldHint: true },
  }, sur(async () => {
    const liste = await photosExternes();
    const importees: unknown[] = [];
    const echecs: unknown[] = [];
    for (const x of liste) {
      try {
        const url = await importerPhoto(x.photo, slugify(x.nom || 'photo'));
        await remplacerPhoto(x.table, x.id, url);
        importees.push({ ...x, nouvelle_adresse: url });
      } catch (e) {
        if (!(e instanceof PhotoRefusee)) throw e;
        echecs.push({ ...x, erreur: e.message });
      }
    }
    return { a_importer: liste.length, importees, echecs };
  }));

  s.registerTool('completer_photos_wikipedia', {
    title: 'Compléter les photos depuis Wikipédia',
    description:
      "Pour chaque personne sans photo affichée : prend le portrait de sa page Wikipédia (ou le fichier Wikimedia déjà indiqué), " +
      "seulement s'il est sous licence libre (CC, CC0, domaine public), le copie dans le stockage du site et remplit le crédit (auteur, licence, page d'origine).",
    inputSchema: {},
    annotations: { openWorldHint: true },
  }, sur(async () => ({ resultats: await completerDepuisWikimedia() })));

  s.registerTool('supprimer_personne', {
    title: 'Supprimer une personne',
    description: "Supprime une fiche personne. Refusé tant qu'une affaire la vise.",
    inputSchema: { personne_id: personneId },
    annotations: { destructiveHint: true },
  }, sur(async ({ personne_id }: { personne_id: number }) => {
    const p = await chargerPersonne(personne_id);
    if (!(await removePersonne(personne_id))) throw new Refus('Suppression refusée : des affaires visent cette personne.');
    await supprimerPhoto(p.photo);
    return { message: `Personne ${personne_id} (« ${p.nom} ») supprimée.` };
  }));

  return s;
}
