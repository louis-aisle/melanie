// Stockage des photos envoyées depuis le back-office.
// En ligne : Vercel Blob (le disque de Vercel n'est pas persistant). Le jeton BLOB_READ_WRITE_TOKEN
// est ajouté automatiquement au projet quand un « Blob store » lui est connecté.
// En local, sans jeton : fichiers dans public/uploads/ (servis par `astro dev`).
import { del, put } from '@vercel/blob';
import { photoUtilisee } from './db';

export const TYPES_PHOTO = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'];
export const TAILLE_MAX = 4 * 1024 * 1024; // les fonctions Vercel refusent les requêtes de plus de 4,5 Mo

export class PhotoRefusee extends Error {}

function blobConfigure(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}

/** Vrai si un fichier a réellement été choisi dans le champ. */
export function fichierChoisi(v: FormDataEntryValue | null): v is File {
  return typeof v === 'object' && v !== null && v.size > 0;
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif' };

/** Enregistre l'image et renvoie son adresse publique. */
export async function enregistrerPhoto(f: File, nom: string): Promise<string> {
  if (!TYPES_PHOTO.includes(f.type)) throw new PhotoRefusee('Format de photo non accepté : JPEG, PNG, WebP, AVIF ou GIF.');
  if (f.size > TAILLE_MAX) throw new PhotoRefusee('Photo trop lourde (4 Mo au plus).');
  const base = `photos/${nom || 'photo'}.${EXT[f.type]}`;
  if (blobConfigure()) {
    const b = await put(base, f, { access: 'public', addRandomSuffix: true, contentType: f.type });
    return b.url;
  }
  if (process.env.VERCEL) {
    throw new PhotoRefusee("Stockage des photos non configuré : connectez un Blob store au projet Vercel (voir le README).");
  }
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { randomBytes } = await import('node:crypto');
  const fichier = base.replace(/^photos\//, '').replace(/(\.\w+)$/, `-${randomBytes(4).toString('hex')}$1`);
  await mkdir('public/uploads', { recursive: true });
  await writeFile(`public/uploads/${fichier}`, Buffer.from(await f.arrayBuffer()));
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
 * fichier envoyé > case « retirer » > adresse saisie. Renvoie la nouvelle adresse.
 */
export async function photoDuFormulaire(fd: FormData, champ: string, nomFichier: string): Promise<string> {
  const f = fd.get(`${champ}_fichier`);
  if (fichierChoisi(f)) return enregistrerPhoto(f, nomFichier);
  if (fd.get(`${champ}_retirer`) === '1') return '';
  const url = String(fd.get(champ) ?? '').trim();
  if (url && !/^(https?:\/\/|\/)\S+$/i.test(url)) throw new PhotoRefusee("L'adresse de la photo doit commencer par https:// ou /.");
  return url;
}
