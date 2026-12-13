// Serveur MCP : permet à un agent IA (Claude, etc.) de gérer les affaires sans passer par le back-office.
// Mêmes règles que le back-office : une affaire sans source ne peut pas être publiée,
// et toute création par l'agent part en brouillon.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { create, getById, listAll, remove, update } from './db';
import {
  type Affaire, type Source, CATEGORIES, CATEGORIE_KEYS, STATUTS, STATUT_KEYS,
  hasSource, parseDate, plainTitle, sectionOf,
} from './model';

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
  personne: z.string().optional().describe('Nom de la personne ; vide pour un groupe non nommé'),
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
  photo: z.string().optional().describe("Adresse d'une image (https://… ou /photos/…)"),
};

const id = z.number().int().positive().describe("Identifiant de l'affaire (voir lister_affaires)");

class Refus extends Error {}

function verifier(a: Fiche): void {
  const err: string[] = [];
  if (!a.personne.trim() && !a.titre.trim()) err.push('Indiquez une personne ou, pour un groupe, un intitulé.');
  if (!a.motif.trim()) err.push('Le motif est obligatoire.');
  if (!a.date) err.push('Date invalide : utilisez JJ/MM/AAAA, MM/AAAA ou AAAA-MM-JJ.');
  if (a.photo && !/^(https?:\/\/|\/)\S+$/i.test(a.photo)) err.push("L'adresse de la photo doit commencer par https:// ou /.");
  for (const s of a.sources) {
    if (!/^https?:\/\/\S+$/i.test(s.url)) err.push(`URL de source invalide : ${s.url}`);
  }
  if (err.length) throw new Refus(err.join(' '));
}

function appliquer(base: Fiche, p: Partial<Record<keyof typeof champs, string>>): Fiche {
  const a: Fiche = { ...base };
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined) continue;
    if (k === 'date') {
      a.date = parseDate(v) ?? '';
    } else {
      (a as unknown as Record<string, string>)[k] = v.trim();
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
    statut: a.statut,
    categorie: a.categorie,
    section: sectionOf(a),
    date: a.date,
    motif: a.motif,
    publie: a.publie && hasSource(a),
    sources: a.sources.filter((s) => s.url).length,
    maj_le: a.maj_le,
    adresse_publique: a.publie && hasSource(a) ? `${origine}/affaires/${a.slug}` : null,
  };
}

function complet(a: Affaire, origine: string) {
  return { ...a, publie: a.publie && hasSource(a), adresse_publique: resume(a, origine).adresse_publique };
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
      if (e instanceof Refus) return ko(e.message);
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
    },
    annotations: { readOnlyHint: true },
  }, sur(async (f: { recherche?: string; publie?: boolean; categorie?: string; statut?: string; sans_source?: boolean }) => {
    const q = (f.recherche ?? '').toLowerCase().trim();
    const list = (await listAll()).filter((a) => {
      const pub = a.publie && hasSource(a);
      if (f.publie !== undefined && pub !== f.publie) return false;
      if (f.categorie && a.categorie !== f.categorie) return false;
      if (f.statut && a.statut !== f.statut) return false;
      if (f.sans_source && hasSource(a)) return false;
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
    description: 'Crée une affaire, toujours en brouillon. Obligatoire : personne (ou titre pour un groupe), date, motif. Publiez ensuite avec publier_affaire.',
    inputSchema: { ...champs, sources: z.array(source).optional().describe('Sources (articles, décisions)') },
  }, sur(async (p: Partial<Record<keyof typeof champs, string>> & { sources?: Source[] }) => {
    const { sources, ...rest } = p;
    const base: Fiche = {
      personne: '', titre: '', fonction: '', categorie: 'condamnation', statut: 'def', date: '', date_affichee: '',
      juridiction: '', motif: '', peine: '', details: '', photo: '', sources: [], publie: false, maj_le: '',
    };
    const a = appliquer(base, rest);
    a.sources = propres(sources ?? []);
    a.publie = false;
    verifier(a);
    const n = await create(a);
    return { message: 'Affaire créée en brouillon.', affaire: complet(await charger(n), origine) };
  }));

  s.registerTool('modifier_affaire', {
    title: 'Modifier une affaire',
    description: "Modifie les champs indiqués d'une affaire ; les autres restent inchangés. Pour les sources, utilisez ajouter_source / retirer_source.",
    inputSchema: { id, ...champs },
  }, sur(async ({ id, ...p }: { id: number } & Partial<Record<keyof typeof champs, string>>) => {
    const { id: _i, slug: _s, ...avant } = await charger(id);
    const a = appliquer(avant, p);
    verifier(a);
    await update(id, a);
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
    return { message: `Affaire ${id} (« ${plainTitle(a)} ») supprimée.` };
  }));

  return s;
}
