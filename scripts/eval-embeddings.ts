/**
 * Évaluation de la recherche « par envie » : un modèle d'embeddings retrouve-t-il les bonnes
 * destinations pour des requêtes en langage naturel ?
 *
 *   node scripts/eval-embeddings.ts                       (modèle retenu, voir mcp/vibe.ts)
 *   node scripts/eval-embeddings.ts Xenova/paraphrase-multilingual-MiniLM-L12-v2 q8 "" ""
 *
 * Mesures, sur 8 requêtes dont on connaît les bonnes réponses :
 * - hit@5 : part des requêtes où au moins une bonne réponse est dans le top 5 ;
 * - MRR   : moyenne de 1 / rang de la première bonne réponse (1 = toujours en tête).
 * Base de comparaison sans IA : compter les mots en commun entre requête et description.
 */
import { DESTINATIONS } from '../supabase/functions/_shared/engine/index.ts';
import { cosine, createEmbedder, destinationText, type EmbeddingModel, MODEL } from '../mcp/vibe.ts';

export const EVAL_SET: { query: string; good: string[] }[] = [
  { query: 'un week-end cosy et gourmand en hiver', good: ['strasbourg', 'colmar', 'lyon', 'lille', 'gerardmer', 'beaune'] },
  { query: 'décompresser au calme, nature et spa', good: ['gerardmer', 'deauville', 'luberon', 'annecy', 'verdon'] },
  { query: 'faire la fête jusqu’au bout de la nuit', good: ['paris', 'montpellier', 'amsterdam', 'toulouse', 'barcelone', 'lyon'] },
  { query: 'surfer et voir l’océan', good: ['biarritz', 'hossegor', 'saint-sebastien', 'lisbonne'] },
  { query: 'déguster du vin entre amis', good: ['beaune', 'bordeaux', 'reims', 'colmar', 'amboise', 'porto'] },
  { query: 'des sensations fortes en montagne', good: ['chamonix', 'verdon', 'annecy'] },
  { query: 'patrimoine médiéval et vieilles pierres', good: ['carcassonne', 'bruges', 'sarlat', 'saint-malo', 'amboise'] },
  { query: 'fruits de mer sur un petit port', good: ['arcachon', 'la-rochelle', 'saint-malo', 'collioure', 'cassis', 'marseille'] },
];

function scores(ranking: string[][]) {
  let hits = 0;
  let rr = 0;
  ranking.forEach((ids, i) => {
    const rank = ids.findIndex((id) => EVAL_SET[i].good.includes(id)) + 1;
    if (rank > 0 && rank <= 5) hits++;
    if (rank > 0) rr += 1 / rank;
  });
  return { hitAt5: hits / ranking.length, mrr: rr / ranking.length };
}

const words = (s: string) =>
  new Set(
    s
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length > 3),
  );

/** Base sans IA : nombre de mots (de plus de 3 lettres) en commun. */
function keywordRanking(): string[][] {
  const docs = DESTINATIONS.map((d) => ({ id: d.id, w: words(destinationText(d)) }));
  return EVAL_SET.map(({ query }) => {
    const q = words(query);
    return docs
      .map((d) => ({ id: d.id, s: [...q].filter((w) => d.w.has(w)).length }))
      .sort((a, b) => b.s - a.s)
      .map((d) => d.id);
  });
}

async function embeddingRanking(model: EmbeddingModel): Promise<string[][]> {
  const embed = createEmbedder(model);
  const docs = await embed(DESTINATIONS.map((d) => model.passagePrefix + destinationText(d)));
  const queries = await embed(EVAL_SET.map((e) => model.queryPrefix + e.query));
  return queries.map((q) =>
    DESTINATIONS.map((d, i) => ({ id: d.id, s: cosine(q, docs[i]) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.id),
  );
}

const [id, dtype, qp, pp] = process.argv.slice(2);
const model: EmbeddingModel = id
  ? { id, dtype: (dtype as 'q8' | 'fp32') ?? 'q8', queryPrefix: qp ?? '', passagePrefix: pp ?? '' }
  : MODEL;

const fmt = (x: { hitAt5: number; mrr: number }) => `hit@5 ${(x.hitAt5 * 100).toFixed(0)} %  ·  MRR ${x.mrr.toFixed(2)}`;
const kw = keywordRanking();
const emb = await embeddingRanking(model);
console.log(`Mots en commun (sans IA)        ${fmt(scores(kw))}`);
console.log(`${(model.id.split('/')[1] + ' ' + model.dtype).padEnd(32)}${fmt(scores(emb))}`);
console.log('\nTop 3 par requête (embeddings) :');
EVAL_SET.forEach((e, i) => {
  const top = emb[i].slice(0, 3).map((id) => (e.good.includes(id) ? `${id} ✓` : id));
  console.log(`  « ${e.query} » → ${top.join(', ')}`);
});
