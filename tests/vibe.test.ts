/**
 * Recherche par envie (embeddings) : on teste la mécanique avec un faux encodeur (rapide, hors
 * ligne). La qualité du vrai modèle se mesure avec `npm run eval:embeddings`.
 */
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { DESTINATIONS } from '../supabase/functions/_shared/engine/index.ts';
import { cosine, destinationText, type Embed, loadIndex, searchByVibe } from '../mcp/vibe.ts';

const index = loadIndex();
/** Faux encodeur : « la requête a exactement le sens de la description de Colmar ». */
const likeColmar: Embed = async () => [index.vectors.colmar];

describe('index des embeddings (mcp/embeddings.json)', () => {
  it('couvre les 40 destinations, vecteurs normalisés', () => {
    for (const d of DESTINATIONS) {
      const v = index.vectors[d.id];
      expect(v, d.id).toHaveLength(index.dims);
      expect(cosine(v, v)).toBeCloseTo(1, 3);
    }
  });

  it('est à jour avec les descriptions (sinon : npm run embeddings)', () => {
    const hashes = (index as unknown as { hashes: Record<string, string> }).hashes;
    for (const d of DESTINATIONS) {
      const h = createHash('sha256').update(destinationText(d)).digest('hex').slice(0, 12);
      expect(hashes[d.id], `${d.id} a changé : relancer npm run embeddings`).toBe(h);
    }
  });
});

describe('search_by_vibe', () => {
  it('classe d’abord la destination la plus proche en sens', async () => {
    const r = await searchByVibe({ query: 'peu importe', shortlist: 5 }, likeColmar);
    expect(r.shortlist).toHaveLength(5);
    expect(r.shortlist[0].id).toBe('colmar');
    expect(r.shortlist[0].similarity).toBeCloseTo(1, 2);
    const sims = r.shortlist.map((s) => s.similarity);
    expect([...sims].sort((a, b) => b - a)).toEqual(sims);
  });

  it('avec une bande, le moteur ne choisit QUE dans la shortlist', async () => {
    const r = await searchByVibe(
      {
        query: 'peu importe',
        shortlist: 8,
        weekends: ['2027-01-15'],
        members: [
          { name: 'Léa', city: 'paris', budgetMax: 300 },
          { name: 'Tom', city: 'lyon', budgetMax: 300 },
          { name: 'Inès', city: 'lille', budgetMax: 300 },
          { name: 'Sam', city: 'paris', budgetMax: 300 },
        ],
      },
      likeColmar,
    );
    if (!('decision' in r) || !r.decision) throw new Error('décision attendue');
    const allowed = new Set(r.shortlist.map((s) => s.id));
    expect(r.decision.status).toBe('ok');
    for (const o of r.decision.options) expect(allowed.has(o.destinationId), o.destinationId).toBe(true);
  });
});
