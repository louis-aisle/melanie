// Stockage des photos envoyées depuis le back-office.
// En ligne : Vercel Blob (le disque de Vercel n'est pas persistant). Le jeton BLOB_READ_WRITE_TOKEN
// est ajouté automatiquement au projet quand un « Blob store » lui est connecté.
// En local, sans jeton : fichiers dans public/uploads/ (servis par `astro dev`).
import { del, put } from '@vercel/blob';
import { photoUtilisee } from './db';
import { photoStockee } from './model';

export const TYPES_PHOTO = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'];
export const TAILLE_MAX = 4 * 1024 * 1024; // envoi depuis le navigateur : Vercel refuse les requêtes de plus de 4,5 Mo
const TAILLE_MAX_IMPORT = 10 * 1024 * 1024; // téléchargement par le serveur depuis une adresse

export class PhotoRefusee extends Error {}

function blobConfigure(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}

/** Vrai si un fichier a réellement été choisi dans le champ. */
export function fichierChoisi(v: FormDataEntryValue | null): v is File {
  return typeof v === 'object' && v !== null && v.size > 0;
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif' };

/** Enregistre un fichier envoyé depuis le navigateur et renvoie son adresse publique. */
export async function enregistrerPhoto(f: File, nom: string): Promise<string> {
  if (!TYPES_PHOTO.includes(f.type)) throw new PhotoRefusee('Format de photo non accepté : JPEG, PNG, WebP, AVIF ou GIF.');
  if (f.size > TAILLE_MAX) throw new PhotoRefusee('Photo trop lourde (4 Mo au plus).');
  return stocker(Buffer.from(await f.arrayBuffer()), f.type, nom);
}

function hotePrive(h: string): boolean {
  return /^(localhost|.*\.local|.*\.internal|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?|\[?f[cd])/i.test(h);
}

/**
 * Télécharge l'image d'une adresse externe et la copie dans le store ; renvoie l'adresse du store.
 * Une image déjà stockée par le site est gardée telle quelle.
 */
export async function importerPhoto(url: string, nom: string): Promise<string> {
  const u = url.trim();
  if (!u || photoStockee(u)) return u;
  let cible: URL;
  try {
    cible = new URL(u);
  } catch {
    throw new PhotoRefusee(`Adresse de photo invalide : ${u}`);
  }
  if (!/^https?:$/.test(cible.protocol)) throw new PhotoRefusee("L'adresse de la photo doit commencer par https://.");
  if (process.env.VERCEL && hotePrive(cible.hostname)) throw new PhotoRefusee('Adresse de photo non autorisée.');
  let r: Response;
  try {
    r = await fetch(cible, {
      redirect: 'follow',
      signal: AbortSignal.timeout(15_000),
      // Wikimedia et d'autres refusent les requêtes sans User-Agent identifiable.
      headers: { 'user-agent': 'LesAffairesDeLFI/1.0 (import de photo ; +https://lesaffairesdelfi.com)', accept: 'image/*' },
    });
  } catch {
    throw new PhotoRefusee(`Impossible de télécharger la photo : ${u}`);
  }
  if (!r.ok) throw new PhotoRefusee(`Téléchargement de la photo refusé (HTTP ${r.status}) : ${u}`);
  const type = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!TYPES_PHOTO.includes(type)) throw new PhotoRefusee(`Cette adresse ne renvoie pas une image JPEG, PNG, WebP, AVIF ou GIF : ${u}`);
  if (Number(r.headers.get('content-length') ?? 0) > TAILLE_MAX_IMPORT) throw new PhotoRefusee('Photo trop lourde (10 Mo au plus).');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > TAILLE_MAX_IMPORT) throw new PhotoRefusee('Photo trop lourde (10 Mo au plus).');
  return stocker(buf, type, nom);
}

async function stocker(buf: Buffer, type: string, nom: string): Promise<string> {
  const base = `photos/${nom || 'photo'}.${EXT[type]}`;
  if (blobConfigure()) {
    const b = await put(base, buf, { access: 'public', addRandomSuffix: true, contentType: type });
    return b.url;
  }
  if (process.env.VERCEL) {
    throw new PhotoRefusee("Stockage des photos non configuré : connectez un Blob store au projet Vercel (voir le README).");
  }
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { randomBytes } = await import('node:crypto');
  const fichier = base.replace(/^photos\//, '').replace(/(\.\w+)$/, `-${randomBytes(4).toString('hex')}$1`);
  await mkdir('public/uploads', { recursive: true });
  await writeFile(`public/uploads/${fichier}`, buf);
  return `/uploads/${fichier}`;
}

/** Efface une photo qui n'est plus utilisée nulle part (seulement celles que le site a lui-même stockées). */
export async function supprimerPhoto(url: string): Promise<void> {
  if (!url) return;
  try {
    if (await photoUtilisee(url)) return; // encore affichée ailleurs (affaire dupliquée, etc.)
    if (/^https:\/\/[^/]+\.blob\.vercel-storage\.com\//.test(url) && blobConfigure()) await del(url);
    else if (url.startsWith('/uploads/') && !process.env.VERCEL) {
      const { unlink } = await import('node:fs/promises');
      await unlink(`public${url}`);
    }
  } catch {
    // Sans gravité : au pire, un fichier orphelin reste dans le stockage.
  }
}

/**
 * Lit le champ photo d'un formulaire du back-office (voir PhotoField.astro) :
 * fichier envoyé > case « retirer » > adresse saisie (copiée dans le store). Renvoie la nouvelle adresse.
 */
export async function photoDuFormulaire(fd: FormData, champ: string, nomFichier: string): Promise<string> {
  const f = fd.get(`${champ}_fichier`);
  if (fichierChoisi(f)) return enregistrerPhoto(f, nomFichier);
  if (fd.get(`${champ}_retirer`) === '1') return '';
  // Une adresse externe est téléchargée et copiée dans le store : le site n'affiche que ses propres images.
  return importerPhoto(String(fd.get(champ) ?? ''), nomFichier);
}

/** Crédit et page d'origine saisis avec la photo (voir PhotoField.astro). */
export function creditDuFormulaire(fd: FormData, champ: string): { photo_credit: string; photo_source: string } {
  const source = String(fd.get(`${champ}_source`) ?? '').trim();
  if (source && !/^https?:\/\/\S+$/i.test(source)) throw new PhotoRefusee("La page d'origine de la photo doit commencer par https://.");
  return { photo_credit: String(fd.get(`${champ}_credit`) ?? '').trim(), photo_source: source };
}
