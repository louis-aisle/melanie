// Modèle des affaires : statuts, catégories, sections, mise en forme.

export const STATUTS = {
  def: { label: 'Définitive', aide: 'Plus aucun recours possible' },
  app: { label: 'Appel', aide: 'Appel formé ou annoncé' },
  '1re': { label: '1re instance', aide: 'Jugement non définitif' },
  mex: { label: 'Mise en examen', aide: 'Instruction en cours, pas de jugement' },
  pav: { label: 'Procès à venir', aide: 'Renvoi devant le tribunal' },
  adm: { label: 'Décision administrative', aide: 'Hors procédure pénale' },
  rel: { label: 'Relaxe', aide: 'Personne déclarée non coupable' },
} as const;
export type Statut = keyof typeof STATUTS;
export const STATUT_KEYS = Object.keys(STATUTS) as Statut[];

export const CATEGORIES = {
  condamnation: 'Condamnation',
  procedure: 'Procédure en cours',
  'jeune-garde': 'Jeune Garde',
} as const;
export type Categorie = keyof typeof CATEGORIES;
export const CATEGORIE_KEYS = Object.keys(CATEGORIES) as Categorie[];

export interface Source {
  titre: string;
  url: string;
}

export interface Personne {
  id: number;
  nom: string;
  photo: string; // adresse de l'image ('' = aucune)
  photo_credit: string; // auteur et licence, ex. « TrisHR, CC BY-SA 4.0 »
  photo_source: string; // page d'origine de l'image (ex. Wikimedia Commons)
}

export interface Affaire {
  id: number;
  slug: string;
  /** Personne visée (null = groupe non nommé). */
  personne_id: number | null;
  /** Nom de la personne (lu dans la table personnes). */
  personne: string;
  titre: string;
  fonction: string;
  categorie: Categorie;
  statut: Statut;
  date: string; // AAAA-MM-JJ ou AAAA-MM
  date_affichee: string;
  juridiction: string;
  motif: string;
  peine: string;
  details: string;
  /** Photo propre à l'affaire ('' = reprendre celle de la personne). */
  photo: string;
  photo_credit: string;
  photo_source: string;
  /** Photo de la personne et son crédit (lecture seule, lus dans la table personnes). */
  photo_personne: string;
  credit_personne: string;
  source_personne: string;
  sources: Source[];
  publie: boolean;
  maj_le: string; // AAAA-MM-JJ
}

export type Section = 'condamnations' | 'procedures';

/** Section du site public. « Jeune Garde » est réparti selon le statut. */
export function sectionOf(a: Pick<Affaire, 'categorie' | 'statut'>): Section {
  if (a.categorie === 'condamnation') return 'condamnations';
  if (a.categorie === 'procedure') return 'procedures';
  return a.statut === 'mex' || a.statut === 'pav' ? 'procedures' : 'condamnations';
}

/** Libellé de catégorie affiché sur la fiche (Condamnation / Procédure en cours). */
export function categorieLabel(a: Pick<Affaire, 'categorie' | 'statut'>): string {
  if (a.categorie !== 'jeune-garde') return CATEGORIES[a.categorie];
  return sectionOf(a) === 'procedures' ? 'Procédure en cours' : 'Décision';
}

/** Vrai pour une image servie par le site lui-même : store Vercel Blob ou fichier local (/…). */
export function photoStockee(url: string): boolean {
  return (url.startsWith('/') && !url.startsWith('//')) || /^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i.test(url);
}

/**
 * Photo à afficher : celle de l'affaire, sinon celle de la personne.
 * Seules les images du store sont affichées (une adresse externe doit d'abord être importée).
 */
export function photoDe(a: Pick<Affaire, 'photo' | 'photo_personne'>): string {
  return [a.photo, a.photo_personne].find((u) => u && photoStockee(u)) ?? '';
}

/** Crédit de la photo affichée (celle de l'affaire ou, à défaut, celle de la personne). */
export function creditDe(a: Pick<Affaire, 'photo' | 'photo_personne' | 'photo_credit' | 'photo_source' | 'credit_personne' | 'source_personne'>): { credit: string; source: string } | null {
  const u = photoDe(a);
  if (!u) return null;
  const r = u === a.photo ? { credit: a.photo_credit, source: a.photo_source } : { credit: a.credit_personne, source: a.source_personne };
  return r.credit || r.source ? r : null;
}

export function hasSource(a: Pick<Affaire, 'sources'>): boolean {
  return a.sources.some((s) => s.url.trim() !== '');
}

/** Intitulé brut, sans les crochets de mise en valeur. */
export function plainTitle(a: Pick<Affaire, 'titre' | 'personne'>): string {
  return (a.titre || a.personne).replace(/[\[\]]/g, '');
}

/**
 * Intitulé découpé en morceaux ; `hl` = partie mise en valeur (jaune).
 * Le titre peut marquer la partie à mettre en valeur entre crochets.
 * Sans titre, on met en valeur le dernier mot du nom de la personne.
 */
export function titleParts(a: Pick<Affaire, 'titre' | 'personne'>): { text: string; hl: boolean }[] {
  const t = a.titre.trim();
  if (t) {
    const parts: { text: string; hl: boolean }[] = [];
    const re = /\[([^\]]+)\]/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t))) {
      if (m.index > last) parts.push({ text: t.slice(last, m.index), hl: false });
      parts.push({ text: m[1], hl: true });
      last = m.index + m[0].length;
    }
    if (last < t.length) parts.push({ text: t.slice(last), hl: false });
    return parts;
  }
  const p = a.personne.trim();
  const i = p.lastIndexOf(' ');
  if (i < 0) return [{ text: p, hl: true }];
  return [
    { text: p.slice(0, i + 1), hl: false },
    { text: p.slice(i + 1), hl: true },
  ];
}

const MOIS_COURTS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const MOIS_LONGS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

function split(iso: string): [number, number, number | null] {
  const [y, m, d] = iso.split('-').map(Number);
  return [y, m, d || null];
}

/** 11 déc. 2026 (ou « Sept. 2021 » si le jour manque). */
export function dateCourte(iso: string): string {
  if (!iso) return '';
  const [y, m, d] = split(iso);
  const mois = MOIS_COURTS[m - 1];
  if (!d) return `${mois.charAt(0).toUpperCase()}${mois.slice(1)} ${y}`;
  return `${d} ${mois} ${y}`;
}

/** 11 décembre 2026 */
export function dateLongue(iso: string): string {
  if (!iso) return '';
  const [y, m, d] = split(iso);
  return d ? `${d} ${MOIS_LONGS[m - 1]} ${y}` : `${MOIS_LONGS[m - 1]} ${y}`;
}

/** 11/12/2026 (back-office) */
export function dateNum(iso: string): string {
  if (!iso) return '';
  const [y, m, d] = split(iso);
  const mm = String(m).padStart(2, '0');
  return d ? `${String(d).padStart(2, '0')}/${mm}/${y}` : `${mm}/${y}`;
}

/** Accepte JJ/MM/AAAA, MM/AAAA ou AAAA-MM(-JJ) ; renvoie AAAA-MM(-JJ) ou null. */
export function parseDate(input: string): string | null {
  const r = parseDateRaw(input);
  if (!r) return null;
  const [y, m, d] = r.split('-').map(Number);
  if (m < 1 || m > 12 || y < 1900 || y > 2100) return null;
  if (d !== undefined && (d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate())) return null;
  return r;
}

function parseDateRaw(input: string): string | null {
  const s = input.trim();
  let m = s.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
  if (m) return m[3] ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[2]}-${m[1].padStart(2, '0')}`;
  return null;
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function slugify(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export interface Etape {
  date: string;
  titre: string;
  texte: string;
  etat: 'passee' | 'actuelle' | 'avenir';
}

/** Historique de la procédure, déduit du statut. */
export function etapes(a: Affaire): Etape[] {
  const d = a.date_affichee || dateCourte(a.date);
  const peine = a.peine ? `Condamnation : ${a.peine}` : '';
  switch (a.statut) {
    case 'app':
      return [
        { date: d, titre: 'Jugement en 1re instance', texte: peine, etat: 'passee' },
        { date: 'Étape actuelle', titre: 'Appel formé', texte: "Audience devant la cour d'appel à venir", etat: 'actuelle' },
        { date: 'À venir', titre: 'Décision définitive', texte: "Après l'arrêt d'appel et un éventuel pourvoi", etat: 'avenir' },
      ];
    case '1re':
      return [
        { date: d, titre: 'Jugement en 1re instance', texte: peine, etat: 'actuelle' },
        { date: 'À venir', titre: 'Appel éventuel', texte: "Délai d'appel ou appel annoncé", etat: 'avenir' },
        { date: 'À venir', titre: 'Décision définitive', texte: 'Une fois les recours épuisés', etat: 'avenir' },
      ];
    case 'def':
      return [{ date: d, titre: 'Décision définitive', texte: a.peine, etat: 'actuelle' }];
    case 'mex':
      return [
        { date: d, titre: 'Mise en examen', texte: 'Instruction en cours', etat: 'actuelle' },
        { date: 'À venir', titre: 'Renvoi ou non-lieu', texte: "À l'issue de l'instruction", etat: 'avenir' },
        { date: 'À venir', titre: 'Jugement', texte: 'En cas de renvoi devant le tribunal', etat: 'avenir' },
      ];
    case 'pav':
      return [
        { date: 'Étape actuelle', titre: 'Renvoi devant le tribunal', texte: 'Procès fixé', etat: 'actuelle' },
        { date: d, titre: 'Procès', texte: 'Audience à venir', etat: 'avenir' },
      ];
    case 'adm':
      return [{ date: d, titre: 'Décision administrative', texte: a.motif, etat: 'actuelle' }];
    case 'rel':
      return [{ date: d, titre: 'Relaxe', texte: 'Personne déclarée non coupable', etat: 'actuelle' }];
  }
}

/** Mention de présomption d'innocence sous la peine, selon le statut. */
export function mention(s: Statut): string {
  switch (s) {
    case 'app':
      return "Décision frappée d'appel, donc non définitive : la personne concernée reste présumée innocente.";
    case '1re':
      return 'Décision de première instance, non définitive : la personne concernée reste présumée innocente.';
    case 'mex':
    case 'pav':
      return "Aucun jugement n'a été rendu : les personnes concernées sont présumées innocentes.";
    default:
      return '';
  }
}
