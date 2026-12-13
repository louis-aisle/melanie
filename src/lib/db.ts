// Stockage : Turso (libSQL hébergé). En local, sans TURSO_DATABASE_URL, un fichier SQLite data/affaires.db.
import { createClient, type Client, type InValue } from '@libsql/client';
import seed from './seed.json';
import { type Affaire, type Source, plainTitle, slugify, today } from './model';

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
  const n = await c.execute('SELECT COUNT(*) AS n FROM affaires');
  if (Number(n.rows[0].n) === 0) {
    for (const s of seed as Partial<Affaire>[]) {
      await insertRow(c, { ...blank(), ...s, maj_le: '2026-12-11' } as Omit<Affaire, 'id' | 'slug'>);
    }
  }
  return c;
}

export function blank(): Omit<Affaire, 'id' | 'slug'> {
  return {
    personne: '', titre: '', fonction: '', categorie: 'condamnation', statut: 'def', date: '',
    date_affichee: '', juridiction: '', motif: '', peine: '', details: '', photo: '',
    sources: [], publie: false, maj_le: today(),
  };
}

function fromRow(r: Record<string, unknown>): Affaire {
  return {
    ...(r as unknown as Affaire),
    id: Number(r.id),
    sources: JSON.parse(String(r.sources)) as Source[],
    publie: Number(r.publie) === 1,
  };
}

async function uniqueSlug(c: Client, a: Omit<Affaire, 'id' | 'slug'>, exceptId?: number): Promise<string> {
  const base = slugify(`${plainTitle(a)} ${a.date.slice(0, 4)}`) || 'affaire';
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const hit = await c.execute({ sql: 'SELECT id FROM affaires WHERE slug = ?', args: [slug] });
    if (hit.rows.length === 0 || Number(hit.rows[0].id) === exceptId) return slug;
  }
}

const COLS = [
  'personne', 'titre', 'fonction', 'categorie', 'statut', 'date', 'date_affichee',
  'juridiction', 'motif', 'peine', 'details', 'photo', 'sources', 'publie', 'maj_le',
] as const;

function values(a: Omit<Affaire, 'id' | 'slug'>): InValue[] {
  return COLS.map((k) => (k === 'sources' ? JSON.stringify(a.sources) : k === 'publie' ? (a.publie ? 1 : 0) : a[k]));
}

async function insertRow(c: Client, a: Omit<Affaire, 'id' | 'slug'>): Promise<number> {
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
  return (await c.execute('SELECT * FROM affaires ORDER BY date DESC, id ASC')).rows.map(fromRow);
}

export async function getById(id: number): Promise<Affaire | undefined> {
  const c = await conn();
  const r = await c.execute({ sql: 'SELECT * FROM affaires WHERE id = ?', args: [id] });
  return r.rows[0] ? fromRow(r.rows[0]) : undefined;
}

export async function create(a: Omit<Affaire, 'id' | 'slug'>): Promise<number> {
  return insertRow(await conn(), { ...a, maj_le: today() });
}

export async function update(id: number, a: Omit<Affaire, 'id' | 'slug'>): Promise<void> {
  const c = await conn();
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
