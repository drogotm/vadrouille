/**
 * Logique des tools MCP de Vadrouille — fonctions pures, testées par vitest (tests/mcp.test.ts).
 *
 * Règle d'or : ce fichier n'importe QUE le moteur et les données seed (publiques). Il ne lit
 * jamais Supabase ni la réponse d'un vrai utilisateur. Les seules « réponses » qu'il manipule
 * sont celles d'une bande fictive que l'utilisateur du MCP décrit lui-même (simulateGroup).
 *
 * Tous les prix et durées sont des ESTIMATIONS du seed, à présenter comme telles.
 */
import {
  type Cadre,
  type Catalog,
  CITIES,
  type CityId,
  type ComfortId,
  type CriterionKey,
  decide,
  DEFAULT_CONFIG,
  type Destination,
  DESTINATIONS,
  type EngineMember,
  type Envie,
  type Importance,
  parseAnswers,
  seedCatalog,
  type TransportMode,
} from '../supabase/functions/_shared/engine/index.ts';
import { activityUrl, lodgingUrl, placeName, stayDates, transportUrl } from '../src/lib/booking.ts';
import { upcomingWeekends } from '../src/lib/dates.ts';

// ---------------------------------------------------------------------------
// Petits utilitaires
// ---------------------------------------------------------------------------

/** « Saint-Émilion » → « saint-emilion » : pour retrouver une destination par son nom. */
const norm = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Retrouve une destination par son id (« biarritz ») ou son nom (« Biarritz », « annecy »). */
export function findDestination(idOrName: string): Destination | undefined {
  const q = norm(idOrName);
  return (
    DESTINATIONS.find((d) => d.id === idOrName) ??
    DESTINATIONS.find((d) => norm(d.name) === q || norm(d.id) === q) ??
    DESTINATIONS.find((d) => norm(d.name).startsWith(q))
  );
}

const cityName = (id: CityId) => CITIES.find((c) => c.id === id)?.name ?? id;

/** Modes motorisés : le vélo n'est proposé que si on le demande explicitement. */
const MOTOR_MODES: TransportMode[] = ['train', 'bus', 'car', 'plane'];

interface Trip {
  mode: TransportMode;
  /** durée aller simple (min) */
  minutes: number;
  /** coût aller-retour par personne (€) */
  cost: number;
}

/** Tous les trajets possibles d'une ville vers une destination, du plus rapide au plus lent. */
function trips(from: CityId, dest: Destination, modes: readonly TransportMode[] = MOTOR_MODES): Trip[] {
  return modes
    .map((mode) => ({ mode, r: seedCatalog.route(from, dest.id, mode) }))
    .filter((x): x is { mode: TransportMode; r: { minutes: number; cost: number } } => x.r !== null)
    .map(({ mode, r }) => ({ mode, minutes: r.minutes, cost: r.cost }))
    .sort((a, b) => a.minutes - b.minutes);
}

/** Envies vraiment couvertes par une destination (intensité ≥ 2), les plus fortes d'abord. */
function strongEnvies(dest: Destination): Envie[] {
  return (Object.entries(dest.envies) as [Envie, number][])
    .filter(([, v]) => v >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([e]) => e);
}

// ---------------------------------------------------------------------------
// Tool 1 — search_destinations
// ---------------------------------------------------------------------------

export interface SearchInput {
  cadres?: Cadre[];
  envies?: Envie[];
  fromCity?: CityId;
  maxTravelHours?: number;
  transports?: TransportMode[];
  /** 1 = confidentiel … 5 = incontournable : « hors des sentiers battus » ⇒ 2 ou 3 */
  maxPopularity?: number;
  limit?: number;
}

export function searchDestinations(input: SearchInput) {
  const modes = input.transports?.length ? input.transports : MOTOR_MODES;
  const results = DESTINATIONS.flatMap((d) => {
    if (input.cadres?.length && !input.cadres.some((c) => d.cadres.includes(c))) return [];
    if (input.maxPopularity && d.popularity > input.maxPopularity) return [];
    if (input.fromCity && d.homeCity === input.fromCity) return []; // pas un week-end « ailleurs »

    // pertinence : somme des intensités des envies demandées (0 si aucune demandée)
    const envieScore = (input.envies ?? []).reduce((s, e) => s + (d.envies[e] ?? 0), 0);
    if (input.envies?.length && envieScore === 0) return [];

    let fastest: Trip | null = null;
    if (input.fromCity) {
      fastest = trips(input.fromCity, d, modes)[0] ?? null;
      if (!fastest) return [];
      if (input.maxTravelHours && fastest.minutes > input.maxTravelHours * 60) return [];
    }
    return [{ d, envieScore, fastest }];
  });

  results.sort(
    (a, b) =>
      b.envieScore - a.envieScore ||
      (a.fastest?.minutes ?? 0) - (b.fastest?.minutes ?? 0) ||
      a.d.name.localeCompare(b.d.name),
  );

  return {
    count: results.length,
    destinations: results.slice(0, input.limit ?? 8).map(({ d, fastest }) => ({
      id: d.id,
      name: d.name,
      region: d.region,
      country: d.country,
      cadres: d.cadres,
      envies: strongEnvies(d),
      ambiance: d.ambiance < 0.4 ? 'chill' : d.ambiance > 0.65 ? 'intense' : 'entre les deux',
      popularity: d.popularity,
      pitch: d.pitch,
      fastestTrip: fastest && input.fromCity ? { from: cityName(input.fromCity), ...fastest } : null,
    })),
    note: 'Durées et prix : estimations du catalogue Vadrouille (40 destinations), pas des tarifs en temps réel.',
  };
}

// ---------------------------------------------------------------------------
// Tool 2 — estimate_budget
// ---------------------------------------------------------------------------

export interface BudgetInput {
  destination: string;
  fromCity: CityId;
  comfort?: ComfortId;
  nights?: number;
}

export function estimateBudget(input: BudgetInput) {
  const dest = findDestination(input.destination);
  if (!dest) return { error: `Destination inconnue : « ${input.destination} ». Utilise search_destinations.` };
  const comfort = input.comfort ?? 'confortable';
  const nights = input.nights ?? 2;
  const lodging = Math.round(nights * seedCatalog.lodgingPerNight(dest, comfort));
  const food = Math.round(nights * seedCatalog.foodPerDay(dest, comfort));
  const activities = Math.round(seedCatalog.activities(dest, comfort));
  const stay = lodging + food + activities;
  const atHome = dest.homeCity === input.fromCity;

  return {
    destination: dest.name,
    from: cityName(input.fromCity),
    comfort,
    nights,
    perPerson: { lodging, food, activities, stayTotal: stay },
    byTransport: atHome
      ? [{ mode: 'sur place', minutes: 0, transportCost: 0, total: stay }]
      : trips(input.fromCity, dest, [...MOTOR_MODES, 'bike']).map((t) => ({
          mode: t.mode,
          minutes: t.minutes,
          transportCost: t.cost,
          total: stay + t.cost,
        })),
    note: 'Estimation par personne (logement partagé, repas, activités, transport aller-retour). Pas un devis.',
  };
}

// ---------------------------------------------------------------------------
// Tool 3 — simulate_group : une bande FICTIVE → les 3 options du vrai moteur
// ---------------------------------------------------------------------------

export interface FakeMember {
  name: string;
  city: CityId;
  budgetMax: number;
  maxTravelHours?: number;
  transports?: TransportMode[];
  cadres?: Cadre[];
  envies?: Envie[];
  /** 0 = roots, 1 = confortable, 2 = premium */
  comfort?: number;
  /** 0 = peu importe, 1 = ce serait cool, 2 = important */
  weather?: number;
  /** 0 = chill → 1 = intense */
  ambiance?: number;
  /** critères « indispensables » (éliminatoires) */
  mustHave?: CriterionKey[];
  /** critères « négociables » (pèsent peu) */
  flexible?: CriterionKey[];
  /** dispo par week-end (vendredi ISO) ; absent = dispo partout */
  availability?: Record<string, 'yes' | 'maybe' | 'no'>;
}

export interface SimulateInput {
  members: FakeMember[];
  /** vendredis candidats (AAAA-MM-JJ) ; par défaut les 3 prochains */
  weekends?: string[];
}

/** `catalog` : par défaut les 40 destinations ; search_by_vibe passe une shortlist. */
export function simulateGroup(input: SimulateInput, today = new Date(), catalog?: Catalog) {
  const weekends = input.weekends?.length ? input.weekends : upcomingWeekends(3, today);
  const engineMembers: EngineMember[] = [];
  const names = new Map<string, string>();
  const rejected: string[] = [];

  input.members.forEach((m, i) => {
    const importance: Partial<Record<CriterionKey, Importance>> = {};
    for (const k of m.flexible ?? []) importance[k] = 'negociable';
    for (const k of m.mustHave ?? []) importance[k] = 'indispensable';
    // Même validation que pour les vraies réponses : on ne fait jamais confiance à l'entrée.
    const answers = parseAnswers(
      {
        departureCity: m.city,
        budgetMax: m.budgetMax,
        maxTravelHours: m.maxTravelHours ?? 4,
        transports: m.transports ?? [],
        cadres: m.cadres ?? [],
        envies: m.envies ?? [],
        comfort: m.comfort ?? 1,
        weather: m.weather ?? 1,
        ambiance: m.ambiance ?? 0.5,
        importance,
        availability: Object.fromEntries(weekends.map((w) => [w, m.availability?.[w] ?? 'yes'])),
      },
      weekends,
    );
    if (!answers) {
      rejected.push(m.name);
      return;
    }
    const id = `m${String(i).padStart(2, '0')}`;
    names.set(id, m.name);
    engineMembers.push({ id, answers });
  });

  const result = decide({ weekends, members: engineMembers, catalog });

  return {
    status: result.status,
    weekend: result.summary.weekend,
    message: result.summary.message ?? null,
    /** si aucune option : quel critère bloque et quoi assouplir (jamais QUI bloque) */
    blocking: result.summary.blocking,
    aggregatesHidden: result.summary.aggregatesHidden,
    rejectedMembers: rejected,
    options: result.options.map((o) => {
      const dest = findDestination(o.destinationId)!;
      return {
        kind: o.kind,
        label: { best: 'Best Match', budget: 'Budget Match', wild: 'Wild Card' }[o.kind],
        destinationId: dest.id,
        destination: `${dest.name} (${dest.region})`,
        weekendStart: o.weekendStart,
        comfort: o.comfort,
        matchScore: o.matchScore,
        reason: o.publicData.reason,
        stats: o.publicData.statsLine,
        highlights: o.publicData.highlights,
        sunshineChance: o.publicData.sunshine,
        pitch: o.publicData.pitch,
        topActivities: o.publicData.suggestions.activities.slice(0, 3).map((a) => a.name),
        // Simulation : c'est l'utilisateur qui a saisi TOUTES les réponses, il peut donc voir le
        // détail de chacun. Dans l'app, chacun ne voit que SA ligne (RLS).
        perMember: o.memberDetails.map(({ memberId, details }) => ({
          name: names.get(memberId),
          transport: details.transport,
          total: details.total,
          budgetMax: details.budgetMax,
          withinBudget: details.withinBudget,
          satisfaction: details.score,
        })),
      };
    }),
    engine: {
      rule: 'Match Score = 100 × (0,7 × satisfaction moyenne + 0,3 × satisfaction du moins bien servi)',
      deterministic: true,
      llmInScore: false,
      privacyThreshold: DEFAULT_CONFIG.privacyThreshold,
    },
  };
}

// ---------------------------------------------------------------------------
// Tool 4 — booking_links : liens de RECHERCHE pré-remplis, rien n'est réservé
// ---------------------------------------------------------------------------

export interface BookingInput {
  destination: string;
  /** vendredi d'arrivée (AAAA-MM-JJ) */
  weekendStart: string;
  people: number;
  nights?: number;
  fromCity?: CityId;
  transportMode?: TransportMode;
}

export function bookingLinks(input: BookingInput) {
  const dest = findDestination(input.destination);
  if (!dest) return { error: `Destination inconnue : « ${input.destination} ». Utilise search_destinations.` };
  const dates = stayDates(input.weekendStart, input.nights ?? 2);
  const place = placeName(dest.name);

  let transport: { site: string; url: string } | null = null;
  if (input.fromCity) {
    const mode = input.transportMode ?? trips(input.fromCity, dest)[0]?.mode;
    if (mode) transport = transportUrl(mode, cityName(input.fromCity), place, dates);
  }

  return {
    destination: dest.name,
    dates,
    lodging: { site: 'Booking', url: lodgingUrl(place, dates, input.people) },
    transport,
    activities: dest.activities.slice(0, 3).map((a) => ({
      name: a.name,
      site: 'GetYourGuide',
      url: activityUrl(a.name, place, dates),
    })),
    note: 'Liens de recherche pré-remplis : Vadrouille ne réserve rien et ne paie rien.',
  };
}

// ---------------------------------------------------------------------------
// Resources — le catalogue et les règles, lisibles par l'agent
// ---------------------------------------------------------------------------

export function catalogResource() {
  return {
    cities: CITIES.map((c) => ({ id: c.id, name: c.name })),
    destinations: DESTINATIONS.map((d) => ({
      id: d.id,
      name: d.name,
      region: d.region,
      country: d.country,
      cadres: d.cadres,
      envies: strongEnvies(d),
      popularity: d.popularity,
      pitch: d.pitch,
    })),
  };
}

export const RULES_MARKDOWN = `# Vadrouille — règles du moteur de décision

Le moteur aide un groupe d'amis à DÉCIDER où partir en week-end. Il est déterministe (mêmes
entrées → mêmes sorties), sans hasard et sans LLM dans le score.

1. **Week-end** : celui qui maximise la présence (dispo = 1, peut-être = 0,5).
2. **Filtre dur** : une option (destination × confort × week-end) est éliminée si elle viole un
   critère « indispensable » d'au moins un membre.
3. **Score individuel** (0–1) : satisfaction pondérée sur 8 critères (budget ×3, envies ×3,
   temps de trajet ×2,5, cadre ×2, transports ×1,5, ambiance ×1,5, confort ×1, météo ×1),
   × 1,5 si indispensable, × 0,4 si négociable. Budget calculé depuis la ville de chacun.
4. **Match Score** = 100 × (0,7 × moyenne + 0,3 × satisfaction du moins bien servi) : on ne
   sacrifie personne pour gonfler la moyenne.
5. **3 options** : Best Match (meilleur score) ; Budget Match (la moins chère au-dessus de
   max(50, best − 15)) ; Wild Card (la plus originale au-dessus de max(40, best − 30)).
6. **Blocage** : si rien ne passe, le moteur dit QUEL critère bloque et combien de destinations
   se débloquent en l'assouplissant — jamais QUI bloque.

## Confidentialité (ce que ce serveur MCP respecte)
- Il ne lit jamais la base Supabase ni les réponses de vrais utilisateurs : seulement les
  données publiques du catalogue et des bandes fictives décrites dans la conversation.
- Dans l'app, sous 4 membres présents, aucun agrégat n'est publié (règle K = 4).

## Limites honnêtes
- 40 destinations et 12 villes de départ, prix et durées ESTIMÉS (pas de scraping, pas de
  tarifs en temps réel).
- Aucune réservation : seulement des liens de recherche pré-remplis (Booking, Trainline…).
`;
