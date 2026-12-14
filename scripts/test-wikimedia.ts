// Essai manuel : complète les photos de la base locale (data/affaires.db) depuis Wikipédia.
// npx tsx scripts/test-wikimedia.ts
import { completerDepuisWikimedia } from '../src/lib/wikimedia';
const r = await completerDepuisWikimedia();
for (const x of r) console.log(`${x.nom} | ${x.etat} | ${x.detail}`);
