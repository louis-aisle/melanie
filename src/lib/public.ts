import { listAll } from './db';
import { type Affaire, type Statut, STATUT_KEYS, hasSource, sectionOf } from './model';

/**
 * Affaires visibles sur le site public : publiées ET sourcées.
 * Pour prévisualiser les brouillons (en local), lancer avec AFFICHER_BROUILLONS=1.
 */
export function showDrafts(): boolean {
  return process.env.AFFICHER_BROUILLONS === '1';
}

export async function visibles(): Promise<Affaire[]> {
  const all = await listAll();
  return showDrafts() ? all : all.filter((a) => a.publie && hasSource(a));
}

export async function site() {
  const list = await visibles();
  const condamnations = list.filter((a) => sectionOf(a) === 'condamnations');
  const procedures = list.filter((a) => sectionOf(a) === 'procedures');
  const counts = Object.fromEntries(STATUT_KEYS.map((k) => [k, 0])) as Record<Statut, number>;
  for (const a of list) counts[a.statut]++;
  const maj = list.reduce((m, a) => (a.maj_le > m ? a.maj_le : m), '');
  return { list, condamnations, procedures, counts, maj };
}
