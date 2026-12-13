// Stockage SQLite (module node:sqlite intégré à Node 22, sans dépendance native).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import seed from './seed.json';
import { type Affaire, type Source, plainTitle, slugify, today } from './model';

const dir = process.env.DATA_DIR || path.resolve('data');
mkdirSync(dir, { recursive: true });

const g = globalThis as unknown as { __affairesDb?: DatabaseSync };
function conn(): DatabaseSync {
  return (g.__affairesDb ??= open());
}

function open(): DatabaseSync {
  const d = new DatabaseSync(path.join(dir, 'affaires.db'));
  d.exec(`
    PRAGMA journal_mode = WAL;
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
    );
  `);
  const n = d.prepare('SELECT COUNT(*) AS n FROM affaires').get() as { n: number };
  if (n.n === 0) {
    const maj = '2026-12-11';
    for (const s of seed as Partial<Affaire>[]) {
      insertRow(d, { ...blank(), ...s, maj_le: maj } as Omit<Affaire, 'id' | 'slug'>);
    }
  }
  return d;
}

export function blank(): Omit<Affaire, 'id' | 'slug'> {
  return {
    personne: '',
    titre: '',
    fonction: '',
    categorie: 'condamnation',
    statut: 'def',
    date: '',
    date_affichee: '',
    juridiction: '',
    motif: '',
    peine: '',
    details: '',
    photo: '',
    sources: [],
    publie: false,
    maj_le: today(),
  };
}

type Row = Omit<Affaire, 'sources' | 'publie'> & { sources: string; publie: number };

function fromRow(r: Row): Affaire {
  return { ...r, sources: JSON.parse(r.sources) as Source[], publie: r.publie === 1 };
}

function uniqueSlug(d: DatabaseSync, a: Omit<Affaire, 'id' | 'slug'>, exceptId?: number): string {
  const base = slugify(`${plainTitle(a)} ${a.date.slice(0, 4)}`) || 'affaire';
  let slug = base;
  let i = 2;
  const q = d.prepare('SELECT id FROM affaires WHERE slug = ?');
  for (;;) {
    const hit = q.get(slug) as { id: number } | undefined;
    if (!hit || hit.id === exceptId) return slug;
    slug = `${base}-${i++}`;
  }
}

const COLS = [
  'personne', 'titre', 'fonction', 'categorie', 'statut', 'date', 'date_affichee',
  'juridiction', 'motif', 'peine', 'details', 'photo', 'sources', 'publie', 'maj_le',
] as const;

function values(a: Omit<Affaire, 'id' | 'slug'>) {
  return COLS.map((c) =>
    c === 'sources' ? JSON.stringify(a.sources) : c === 'publie' ? (a.publie ? 1 : 0) : (a[c] as string),
  );
}

function insertRow(d: DatabaseSync, a: Omit<Affaire, 'id' | 'slug'>): number {
  const slug = uniqueSlug(d, a);
  const r = d
    .prepare(`INSERT INTO affaires (slug, ${COLS.join(', ')}) VALUES (?, ${COLS.map(() => '?').join(', ')})`)
    .run(slug, ...values(a));
  return Number(r.lastInsertRowid);
}

// Ordre : date décroissante, puis ordre de saisie.
const ORDER = 'ORDER BY date DESC, id ASC';

export function listAll(): Affaire[] {
  return (conn().prepare(`SELECT * FROM affaires ${ORDER}`).all() as Row[]).map(fromRow);
}

export function getById(id: number): Affaire | undefined {
  const r = conn().prepare('SELECT * FROM affaires WHERE id = ?').get(id) as Row | undefined;
  return r && fromRow(r);
}

export function getBySlug(slug: string): Affaire | undefined {
  const r = conn().prepare('SELECT * FROM affaires WHERE slug = ?').get(slug) as Row | undefined;
  return r && fromRow(r);
}

export function create(a: Omit<Affaire, 'id' | 'slug'>): number {
  return insertRow(conn(), { ...a, maj_le: today() });
}

export function update(id: number, a: Omit<Affaire, 'id' | 'slug'>): void {
  const slug = uniqueSlug(conn(), a, id);
  conn().prepare(`UPDATE affaires SET slug = ?, ${COLS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(
    slug,
    ...values({ ...a, maj_le: today() }),
    id,
  );
}

export function setPublie(id: number, publie: boolean): void {
  conn().prepare('UPDATE affaires SET publie = ?, maj_le = ? WHERE id = ?').run(publie ? 1 : 0, today(), id);
}

export function remove(id: number): void {
  conn().prepare('DELETE FROM affaires WHERE id = ?').run(id);
}
