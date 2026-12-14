// Stockage : Turso (libSQL hébergé). En local, sans TURSO_DATABASE_URL, un fichier SQLite data/affaires.db.
import { createClient, type Client, type InValue } from '@libsql/client';
import seed from './seed.json';
import { type Affaire, type Personne, type Source, photoStockee, plainTitle, slugify, today } from './model';

const g = globalThis as unknown as { __affaires?: Promise<Client> };

function conn(): Promise<Client> {
  return (g.__affaires ??= open().catch((e) => {
    g.__affaires = undefined;
    throw e;
  }));
}

async function open(): Promise<Client> {
  const url = process.env.TURSO_DATABASE_URL;
  if (!url && process.env.VERCEL) throw new Error('TURSO_DATABASE_URL manquant');
  if (!url) {
    const { mkdirSync } = await import('node:fs');
    mkdirSync('data', { recursive: true });
  }
  const c = createClient({ url: url || 'file:data/affaires.db', authToken: process.env.TURSO_AUTH_TOKEN });
  await c.execute(`
    CREATE TABLE IF NOT EXISTS affaires (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      personne TEXT NOT NULL DEFAULT '',
      titre TEXT NOT NULL DEFAULT '',
      fonction TEXT NOT NULL DEFAULT '',
      categorie TEXT NOT NULL,
      statut TEXT NOT NULL,
      date TEXT NOT NULL,
      date_affichee TEXT NOT NULL DEFAULT '',
      juridiction TEXT NOT NULL DEFAULT '',
      motif TEXT NOT NULL DEFAULT '',
      peine TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      photo TEXT NOT NULL DEFAULT '',
      sources TEXT NOT NULL DEFAULT '[]',
      publie INTEGER NOT NULL DEFAULT 0,
      maj_le TEXT NOT NULL
    )`);
  await c.execute(`
    CREATE TABLE IF NOT EXISTS personnes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nom TEXT NOT NULL,
      cle TEXT NOT NULL UNIQUE,
      photo TEXT NOT NULL DEFAULT ''
    )`);
  const cols = (await c.execute('PRAGMA table_info(affaires)')).rows.map((r) => String(r.name));
  if (!cols.includes('personne_id')) {
    await c.execute('ALTER TABLE affaires ADD COLUMN personne_id INTEGER REFERENCES personnes(id)');
  }
  // Crédit de la photo (auteur, licence) et page d'origine : exigés par les licences Creative Commons BY / BY-SA.
  const colsP = (await c.execute('PRAGMA table_info(personnes)')).rows.map((r) => String(r.name));
  for (const [table, existantes] of [['affaires', cols], ['personnes', colsP]] as const) {
    for (const col of ['photo_credit', 'photo_source']) {
      if (!existantes.includes(col)) await c.execute(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
    }
  }
  const n = await c.execute('SELECT COUNT(*) AS n FROM affaires');
  if (Number(n.rows[0].n) === 0) {
    for (const s of seed as Partial<Affaire>[]) {
      const a = { ...blank(), ...s, maj_le: '2026-12-11' } as Fiche;
      a.personne_id = a.personne ? await personneParNom(c, a.personne) : null;
      await insertRow(c, a);
    }
  }
  await migrerPersonnes(c);
  return c;
}

/**
 * Migration (idempotente) : chaque nom saisi dans l'ancien champ texte « personne »
 * devient une fiche de la table personnes, et l'affaire y est rattachée.
 * L'ancienne colonne texte est conservée (copie du nom), rien n'est effacé.
 */
async function migrerPersonnes(c: Client): Promise<void> {
  const r = await c.execute("SELECT id, personne FROM affaires WHERE personne_id IS NULL AND TRIM(personne) <> ''");
  for (const row of r.rows) {
    const pid = await personneParNom(c, String(row.personne));
    await c.execute({ sql: 'UPDATE affaires SET personne_id = ? WHERE id = ?', args: [pid, Number(row.id)] });
  }
}

/** Identifiant de la personne de ce nom, créée si besoin. */
async function personneParNom(c: Client, nom: string): Promise<number> {
  const n = propre(nom);
  await c.execute({ sql: 'INSERT OR IGNORE INTO personnes (nom, cle) VALUES (?, ?)', args: [n, cle(n)] });
  const r = await c.execute({ sql: 'SELECT id FROM personnes WHERE cle = ?', args: [cle(n)] });
  return Number(r.rows[0].id);
}

const propre = (nom: string) => nom.trim().replace(/\s+/g, ' ');
/** Clé d'unicité d'un nom : sans casse ni accents (« MÉLENCHON » = « Melenchon »). */
const cle = (nom: string) => propre(nom).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

type Fiche = Omit<Affaire, 'id' | 'slug'>;

export function blank(): Fiche {
  return {
    personne_id: null, personne: '', photo_personne: '', credit_personne: '', source_personne: '', photo_credit: '', photo_source: '', titre: '', fonction: '', categorie: 'condamnation', statut: 'def', date: '',
    date_affichee: '', juridiction: '', motif: '', peine: '', details: '', photo: '',
    sources: [], publie: false, maj_le: today(),
  };
}

const SELECT_AFFAIRE = `
  SELECT a.id, a.slug, a.personne_id, a.titre, a.fonction, a.categorie, a.statut, a.date, a.date_affichee,
    a.juridiction, a.motif, a.peine, a.details, a.photo, a.photo_credit, a.photo_source, a.sources, a.publie, a.maj_le,
    COALESCE(p.nom, '') AS personne, COALESCE(p.photo, '') AS photo_personne,
    COALESCE(p.photo_credit, '') AS credit_personne, COALESCE(p.photo_source, '') AS source_personne
  FROM affaires a LEFT JOIN personnes p ON p.id = a.personne_id`;

function fromRow(r: Record<string, unknown>): Affaire {
  return {
    ...(r as unknown as Affaire),
    id: Number(r.id),
    personne_id: r.personne_id == null ? null : Number(r.personne_id),
    sources: JSON.parse(String(r.sources)) as Source[],
    publie: Number(r.publie) === 1,
  };
}

async function uniqueSlug(c: Client, a: Fiche, exceptId?: number): Promise<string> {
  const base = slugify(`${plainTitle(a)} ${a.date.slice(0, 4)}`) || 'affaire';
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const hit = await c.execute({ sql: 'SELECT id FROM affaires WHERE slug = ?', args: [slug] });
    if (hit.rows.length === 0 || Number(hit.rows[0].id) === exceptId) return slug;
  }
}

const COLS = [
  'personne_id', 'personne', 'titre', 'fonction', 'categorie', 'statut', 'date', 'date_affichee',
  'juridiction', 'motif', 'peine', 'details', 'photo', 'photo_credit', 'photo_source', 'sources', 'publie', 'maj_le',
] as const;

function values(a: Fiche): InValue[] {
  return COLS.map((k) => (k === 'sources' ? JSON.stringify(a.sources) : k === 'publie' ? (a.publie ? 1 : 0) : a[k]));
}

/** Recopie le nom de la personne dans la colonne texte (lecture par l'ancien code, retour arrière possible). */
async function avecNom(c: Client, a: Fiche): Promise<Fiche> {
  if (a.personne_id == null) return { ...a, personne: '' };
  const r = await c.execute({ sql: 'SELECT nom FROM personnes WHERE id = ?', args: [a.personne_id] });
  if (!r.rows[0]) throw new Error(`Personne ${a.personne_id} introuvable`);
  return { ...a, personne: String(r.rows[0].nom) };
}

async function insertRow(c: Client, a0: Fiche): Promise<number> {
  const a = await avecNom(c, a0);
  const slug = await uniqueSlug(c, a);
  const r = await c.execute({
    sql: `INSERT INTO affaires (slug, ${COLS.join(', ')}) VALUES (?, ${COLS.map(() => '?').join(', ')})`,
    args: [slug, ...values(a)],
  });
  return Number(r.lastInsertRowid);
}

// Ordre : date décroissante, puis ordre de saisie.
export async function listAll(): Promise<Affaire[]> {
  const c = await conn();
  return (await c.execute(`${SELECT_AFFAIRE} ORDER BY a.date DESC, a.id ASC`)).rows.map(fromRow);
}

export async function getById(id: number): Promise<Affaire | undefined> {
  const c = await conn();
  const r = await c.execute({ sql: `${SELECT_AFFAIRE} WHERE a.id = ?`, args: [id] });
  return r.rows[0] ? fromRow(r.rows[0]) : undefined;
}

export async function create(a: Fiche): Promise<number> {
  return insertRow(await conn(), { ...a, maj_le: today() });
}

export async function update(id: number, a0: Fiche): Promise<void> {
  const c = await conn();
  const a = await avecNom(c, a0);
  const slug = await uniqueSlug(c, a, id);
  await c.execute({
    sql: `UPDATE affaires SET slug = ?, ${COLS.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
    args: [slug, ...values({ ...a, maj_le: today() }), id],
  });
}

export async function setPublie(id: number, publie: boolean): Promise<void> {
  const c = await conn();
  await c.execute({ sql: 'UPDATE affaires SET publie = ?, maj_le = ? WHERE id = ?', args: [publie ? 1 : 0, today(), id] });
}

export async function remove(id: number): Promise<void> {
  const c = await conn();
  await c.execute({ sql: 'DELETE FROM affaires WHERE id = ?', args: [id] });
}

// ——— Personnes ———

export interface PersonneListee extends Personne {
  affaires: number;
}

export async function listPersonnes(): Promise<PersonneListee[]> {
  const c = await conn();
  const r = await c.execute(`
    SELECT p.id, p.nom, p.photo, p.photo_credit, p.photo_source, COUNT(a.id) AS affaires
    FROM personnes p LEFT JOIN affaires a ON a.personne_id = p.id
    GROUP BY p.id ORDER BY p.cle`);
  return r.rows.map((x) => ({ ...personneDe(x), affaires: Number(x.affaires) }));
}

export async function getPersonne(id: number): Promise<Personne | undefined> {
  const c = await conn();
  const r = await c.execute({ sql: 'SELECT id, nom, photo, photo_credit, photo_source FROM personnes WHERE id = ?', args: [id] });
  return r.rows[0] ? personneDe(r.rows[0]) : undefined;
}

export async function findPersonne(nom: string): Promise<Personne | undefined> {
  const c = await conn();
  const r = await c.execute({ sql: 'SELECT id FROM personnes WHERE cle = ?', args: [cle(nom)] });
  return r.rows[0] ? getPersonne(Number(r.rows[0].id)) : undefined;
}

/** Trouve la personne de ce nom (sans tenir compte de la casse) ou la crée. */
export async function ensurePersonne(nom: string): Promise<number> {
  return personneParNom(await conn(), nom);
}

export class NomPris extends Error {}

function personneDe(x: Record<string, unknown>): Personne {
  return {
    id: Number(x.id), nom: String(x.nom), photo: String(x.photo),
    photo_credit: String(x.photo_credit ?? ''), photo_source: String(x.photo_source ?? ''),
  };
}

type PhotoPersonne = { photo?: string; photo_credit?: string; photo_source?: string };

export async function createPersonne(nom: string, ph: PhotoPersonne = {}): Promise<number> {
  const c = await conn();
  const n = propre(nom);
  if (await findPersonne(n)) throw new NomPris(`Une personne nommée « ${n} » existe déjà.`);
  const r = await c.execute({
    sql: 'INSERT INTO personnes (nom, cle, photo, photo_credit, photo_source) VALUES (?, ?, ?, ?, ?)',
    args: [n, cle(n), ph.photo ?? '', ph.photo_credit ?? '', ph.photo_source ?? ''],
  });
  return Number(r.lastInsertRowid);
}

/** Renomme ou change la photo ; le nom recopié dans les affaires suit. */
export async function updatePersonne(id: number, p: { nom: string; photo: string; photo_credit: string; photo_source: string }): Promise<void> {
  const c = await conn();
  const n = propre(p.nom);
  const autre = await findPersonne(n);
  if (autre && autre.id !== id) throw new NomPris(`Une personne nommée « ${n} » existe déjà.`);
  await c.batch([
    {
      sql: 'UPDATE personnes SET nom = ?, cle = ?, photo = ?, photo_credit = ?, photo_source = ? WHERE id = ?',
      args: [n, cle(n), p.photo, p.photo_credit, p.photo_source, id],
    },
    { sql: 'UPDATE affaires SET personne = ? WHERE personne_id = ?', args: [n, id] },
  ], 'write');
}

export async function affairesDe(personneId: number): Promise<Affaire[]> {
  const c = await conn();
  const r = await c.execute({ sql: `${SELECT_AFFAIRE} WHERE a.personne_id = ? ORDER BY a.date DESC, a.id ASC`, args: [personneId] });
  return r.rows.map(fromRow);
}

/** Supprime une personne qui n'est visée par aucune affaire. */
export async function removePersonne(id: number): Promise<boolean> {
  const c = await conn();
  const r = await c.execute({ sql: 'SELECT COUNT(*) AS n FROM affaires WHERE personne_id = ?', args: [id] });
  if (Number(r.rows[0].n) > 0) return false;
  await c.execute({ sql: 'DELETE FROM personnes WHERE id = ?', args: [id] });
  return true;
}

/** Vrai si une affaire ou une personne utilise encore cette adresse de photo. */
export async function photoUtilisee(url: string): Promise<boolean> {
  const c = await conn();
  const r = await c.execute({
    sql: 'SELECT (SELECT COUNT(*) FROM affaires WHERE photo = ?) + (SELECT COUNT(*) FROM personnes WHERE photo = ?) AS n',
    args: [url, url],
  });
  return Number(r.rows[0].n) > 0;
}

/** Adresses de photos qui ne sont pas encore dans le store (saisies avant l'import automatique). */
export async function photosExternes(): Promise<{ table: 'affaires' | 'personnes'; id: number; nom: string; photo: string }[]> {
  const c = await conn();
  const r = await c.execute(`
    SELECT 'personnes' AS t, id, nom, photo FROM personnes WHERE photo <> ''
    UNION ALL
    SELECT 'affaires' AS t, a.id, COALESCE(p.nom, a.titre), a.photo FROM affaires a LEFT JOIN personnes p ON p.id = a.personne_id WHERE a.photo <> ''`);
  return r.rows
    .map((x) => ({ table: String(x.t) as 'affaires' | 'personnes', id: Number(x.id), nom: String(x.nom), photo: String(x.photo) }))
    .filter((x) => !photoStockee(x.photo));
}

/** Remplace une adresse de photo (après import dans le store), sans toucher à la date de mise à jour. */
export async function remplacerPhoto(table: 'affaires' | 'personnes', id: number, photo: string): Promise<void> {
  const c = await conn();
  await c.execute({ sql: `UPDATE ${table === 'affaires' ? 'affaires' : 'personnes'} SET photo = ? WHERE id = ?`, args: [photo, id] });
}
