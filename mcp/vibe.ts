/**
 * Recherche « par envie » (embeddings) — bonus Advanced AI.
 *
 * Idée : chaque destination devient un point sur une « carte du sens » (un vecteur de nombres
 * calculé par un petit modèle de langage local). La phrase de l'utilisateur devient un point sur
 * la même carte ; les destinations les plus proches forment une SHORTLIST.
 * Ensuite, si une bande est fournie, c'est le MOTEUR DÉTERMINISTE qui classe cette shortlist :
 * les embeddings cherchent, le moteur tranche.
 *
 * - Les vecteurs des 40 destinations sont calculés une fois (`npm run embeddings`) et versionnés
 *   dans `mcp/embeddings.json` ; seule la phrase de l'utilisateur est encodée à la volée.
 * - Le modèle tourne en local (aucune clé, rien n'est envoyé en ligne pendant l'usage) ; il est
 *   téléchargé une fois depuis Hugging Face puis gardé en cache.
 */
import { readFileSync } from 'node:fs';

import { createSeedCatalog, type Destination, DESTINATIONS } from '../supabase/functions/_shared/engine/index.ts';
import { type FakeMember, simulateGroup } from './vadrouille.ts';

export interface EmbeddingModel {
  /** identifiant Hugging Face */
  id: string;
  dtype: 'fp32' | 'q8';
  /** préfixes demandés par certains modèles (famille e5) pour distinguer requête et document */
  queryPrefix: string;
  passagePrefix: string;
}

/** Modèle retenu après évaluation (voir `scripts/eval-embeddings.ts` et mcp/NOTES.md). */
export const MODEL: EmbeddingModel = {
  id: 'Xenova/multilingual-e5-small',
  dtype: 'q8',
  queryPrefix: 'query: ',
  passagePrefix: 'passage: ',
};

/** Le texte qui décrit une destination : accroche, cadre, activités et restos du seed. */
export function destinationText(d: Destination): string {
  const acts = d.activities.map((a) => `${a.name} : ${a.description}`).join('. ');
  const restos = d.restaurants.map((r) => `${r.name} : ${r.description}`).join('. ');
  return `${d.name} (${d.region}, ${d.country}). ${d.pitch} Cadre : ${d.cadres.join(', ')}. ${acts}. À table : ${restos}.`;
}

export type Embed = (texts: string[]) => Promise<number[][]>;

/** Charge le modèle local une seule fois (premier appel ≈ 1 s depuis le cache). */
export function createEmbedder(model: EmbeddingModel = MODEL): Embed {
  let pipe: Promise<(t: string[], o: object) => Promise<{ tolist(): number[][] }>> | null = null;
  return async (texts) => {
    pipe ??= import('@huggingface/transformers').then(
      ({ pipeline }) => pipeline('feature-extraction', model.id, { dtype: model.dtype }) as never,
    );
    const out = await (await pipe)(texts, { pooling: 'mean', normalize: true });
    return out.tolist();
  };
}

/** Similarité cosinus ; les vecteurs sont normalisés, c'est donc un simple produit scalaire. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export interface EmbeddingIndex {
  model: string;
  dims: number;
  /** id de destination → vecteur */
  vectors: Record<string, number[]>;
}

let cachedIndex: EmbeddingIndex | null = null;
export function loadIndex(): EmbeddingIndex {
  cachedIndex ??= JSON.parse(readFileSync(new URL('./embeddings.json', import.meta.url), 'utf8'));
  return cachedIndex!;
}

/** Classe les destinations par proximité de sens avec la requête. */
export function rankByVector(query: readonly number[], index: EmbeddingIndex) {
  return DESTINATIONS.map((d) => ({ d, similarity: cosine(query, index.vectors[d.id]) })).sort(
    (a, b) => b.similarity - a.similarity,
  );
}

export interface VibeInput {
  query: string;
  /** taille de la shortlist (8 par défaut) */
  shortlist?: number;
  /** bande fictive : si fournie, le moteur classe la shortlist pour le groupe */
  members?: FakeMember[];
  weekends?: string[];
}

const defaultEmbed = createEmbedder();

export async function searchByVibe(input: VibeInput, embed: Embed = defaultEmbed, index = loadIndex()) {
  const [q] = await embed([MODEL.queryPrefix + input.query]);
  const ranked = rankByVector(q, index).slice(0, input.shortlist ?? 8);
  const shortlist = ranked.map(({ d, similarity }) => ({
    id: d.id,
    name: d.name,
    region: d.region,
    pitch: d.pitch,
    similarity: Math.round(similarity * 1000) / 1000,
  }));

  if (!input.members?.length) {
    return {
      query: input.query,
      shortlist,
      note: 'Shortlist par proximité de sens (embeddings locaux). Ajoute une bande (members) pour que le moteur tranche.',
    };
  }

  // Étape 2 : le moteur déterministe ne voit QUE la shortlist.
  const base = createSeedCatalog();
  const ids = new Set(ranked.map((r) => r.d.id));
  const catalog = { ...base, destinations: base.destinations.filter((d) => ids.has(d.id)) };
  const decision = simulateGroup({ members: input.members, weekends: input.weekends }, new Date(), catalog);
  return {
    query: input.query,
    shortlist,
    decision,
    note: 'Les embeddings ont présélectionné la shortlist ; le moteur déterministe a choisi les 3 options dedans.',
  };
}
