/**
 * Calcule les embeddings des 40 destinations et les écrit dans mcp/embeddings.json.
 *
 *   npm run embeddings
 *
 * À relancer quand une description change dans supabase/functions/_shared/data/destinations.ts :
 * tests/vibe.test.ts échoue si le fichier n'est plus à jour (empreinte du texte de chaque destination).
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

import { DESTINATIONS } from '../supabase/functions/_shared/engine/index.ts';
import { createEmbedder, destinationText, MODEL } from '../mcp/vibe.ts';

const embed = createEmbedder(MODEL);
const vectors = await embed(DESTINATIONS.map((d) => MODEL.passagePrefix + destinationText(d)));
const round = (x: number) => Math.round(x * 1e5) / 1e5;

const index = {
  model: `${MODEL.id} (${MODEL.dtype})`,
  dims: vectors[0].length,
  hashes: Object.fromEntries(
    DESTINATIONS.map((d) => [d.id, createHash('sha256').update(destinationText(d)).digest('hex').slice(0, 12)]),
  ),
  vectors: Object.fromEntries(DESTINATIONS.map((d, i) => [d.id, vectors[i].map(round)])),
};
writeFileSync(new URL('../mcp/embeddings.json', import.meta.url), JSON.stringify(index) + '\n');
console.log(`${DESTINATIONS.length} destinations × ${index.dims} dimensions → mcp/embeddings.json`);
