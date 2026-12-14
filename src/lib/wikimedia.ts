// Complète les photos des personnes depuis Wikipédia / Wikimedia Commons, avec leur crédit.
// Seules les images sous licence libre (Creative Commons, CC0, domaine public) sont retenues.
import { listPersonnes, updatePersonne } from './db';
import { photoStockee, slugify } from './model';
import { PhotoRefusee, importerPhoto } from './photos';

const UA = 'LesAffairesDeLFI/1.0 (https://lesaffairesdelfi.com ; complément de photos)';
const LIBRE = /^(cc[ -]|cc0|public domain|domaine public|pd[- ])/i;
// Images d'une page qui ne sont pas un portrait (tombe, signature, logo…).
const PAS_UN_PORTRAIT = /(tombe|tomb|grave|signature|logo|blason|affiche|carte|map)/i;

async function api(url: string): Promise<any> {
  const r = await fetch(url, { headers: { 'user-agent': UA, 'api-user-agent': UA }, signal: AbortSignal.timeout(15_000) });
  const t = await r.text();
  try {
    return JSON.parse(t);
  } catch {
    throw new PhotoRefusee(`Wikimedia ne répond pas correctement (${t.slice(0, 60)})`);
  }
}

const texte = (html: string | undefined) => (html ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

/** Nom de fichier Commons tiré d'une adresse upload.wikimedia.org ou commons.wikimedia.org. */
export function fichierCommons(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname === 'upload.wikimedia.org') {
      const parts = u.pathname.split('/');
      const i = parts.indexOf('thumb');
      return decodeURIComponent(i >= 0 ? parts[i + 3] : parts[parts.length - 1]);
    }
    if (u.hostname === 'commons.wikimedia.org') {
      const m = u.pathname.match(/\/wiki\/(?:File|Fichier):(.+)$/);
      return m ? decodeURIComponent(m[1]) : null;
    }
  } catch {
    /* adresse invalide */
  }
  return null;
}

export interface Resultat {
  nom: string;
  etat: 'ajoutee' | 'aucune' | 'refusee';
  detail: string;
}

/**
 * Pour chaque personne sans photo affichable : prend l'image de sa page Wikipédia (ou le fichier Commons
 * déjà saisi par adresse), vérifie la licence, copie l'image dans le store et remplit le crédit.
 * Les requêtes sont groupées : Wikimedia limite fortement les appels répétés.
 */
export async function completerDepuisWikimedia(): Promise<Resultat[]> {
  const cibles = (await listPersonnes()).filter((p) => !(p.photo && photoStockee(p.photo)));
  if (!cibles.length) return [];
  const fichiers = new Map<number, string>();
  const res: Resultat[] = [];

  // 1. Fichier déjà indiqué par une adresse Wikimedia, sinon image principale de la page Wikipédia.
  const aChercher = cibles.filter((p) => {
    const f = p.photo ? fichierCommons(p.photo) : null;
    if (f) fichiers.set(p.id, f);
    return !f;
  });
  for (let i = 0; i < aChercher.length; i += 40) {
    const lot = aChercher.slice(i, i + 40);
    const j = await api(
      'https://fr.wikipedia.org/w/api.php?action=query&format=json&prop=pageimages&piprop=name&redirects=1&titles=' +
        encodeURIComponent(lot.map((p) => p.nom).join('|')),
    );
    const vers = new Map<string, string>();
    for (const n of [...(j.query?.normalized ?? []), ...(j.query?.redirects ?? [])]) vers.set(n.from, n.to);
    const pages = new Map<string, any>(Object.values(j.query?.pages ?? {}).map((p: any) => [p.title, p]));
    for (const p of lot) {
      let t = p.nom;
      for (let k = 0; k < 3 && vers.has(t); k++) t = vers.get(t)!;
      const page = pages.get(t);
      if (page?.pageimage && PAS_UN_PORTRAIT.test(page.pageimage)) res.push({ nom: p.nom, etat: 'aucune', detail: `image de la page écartée, pas un portrait (${page.pageimage})` });
      else if (page?.pageimage) fichiers.set(p.id, page.pageimage);
      else res.push({ nom: p.nom, etat: 'aucune', detail: page && page.missing === undefined ? 'page Wikipédia sans image' : 'pas de page Wikipédia' });
    }
  }

  // 2. Licence, auteur et vignette de chaque fichier, en une requête.
  const liste = [...new Set(fichiers.values())];
  const infos = new Map<string, { url: string; credit: string; source: string; licence: string }>();
  for (let i = 0; i < liste.length; i += 40) {
    const lot = liste.slice(i, i + 40);
    const k = await api(
      'https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=960&titles=' +
        encodeURIComponent(lot.map((f) => `File:${f}`).join('|')),
    );
    const vers = new Map<string, string>();
    for (const n of k.query?.normalized ?? []) vers.set(n.to, n.from);
    for (const q of Object.values(k.query?.pages ?? {}) as any[]) {
      const ii = q.imageinfo?.[0];
      if (!ii) continue;
      const m = ii.extmetadata ?? {};
      const licence = texte(m.LicenseShortName?.value);
      const auteur = texte(m.Artist?.value) || 'Auteur inconnu';
      const f = (vers.get(q.title) ?? q.title).replace(/^File:/, '');
      infos.set(f.replace(/ /g, '_'), { url: ii.thumburl || ii.url, credit: `${auteur}, ${licence}`, source: ii.descriptionurl, licence });
    }
  }

  // 3. Copie dans le store et enregistrement.
  for (const p of cibles) {
    const f = fichiers.get(p.id);
    if (!f) continue;
    const info = infos.get(f.replace(/ /g, '_'));
    if (!info) {
      res.push({ nom: p.nom, etat: 'aucune', detail: `fichier introuvable sur Commons (${f})` });
      continue;
    }
    if (!LIBRE.test(info.licence)) {
      res.push({ nom: p.nom, etat: 'refusee', detail: `licence non libre : ${info.licence || 'inconnue'}` });
      continue;
    }
    try {
      const photo = await importerPhoto(info.url, slugify(p.nom));
      await updatePersonne(p.id, { nom: p.nom, photo, photo_credit: info.credit, photo_source: info.source });
      res.push({ nom: p.nom, etat: 'ajoutee', detail: info.credit });
    } catch (e) {
      if (!(e instanceof PhotoRefusee)) throw e;
      res.push({ nom: p.nom, etat: 'refusee', detail: e.message });
    }
  }
  return res.sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
}
