/**
 * Serveur MCP de Vadrouille (stdio, local, lecture seule).
 *
 *   node mcp/index.ts             ← lancé par le client MCP (Claude Desktop, Claude Code, Inspector)
 *
 * Il expose à un agent le MOTEUR de décision et le CATALOGUE public de Vadrouille :
 * 5 tools, 2 resources et 1 prompt. Aucune clé, aucun accès à Supabase, aucune réservation.
 * La logique est dans `vadrouille.ts` ; ce fichier ne fait que décrire les tools à l'agent
 * (nom, description, schéma des paramètres) et brancher le transport.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import {
  CADRES,
  CITY_IDS,
  COMFORT_IDS,
  CRITERIA,
  ENVIES,
  TRANSPORT_MODES,
} from '../supabase/functions/_shared/engine/index.ts';
import { searchByVibe } from './vibe.ts';
import {
  bookingLinks,
  catalogResource,
  estimateBudget,
  RULES_MARKDOWN,
  searchDestinations,
  simulateGroup,
} from './vadrouille.ts';

// Vocabulaire du moteur, réutilisé dans les schémas (une seule source de vérité).
const city = z.enum(CITY_IDS as [string, ...string[]]);
const cadre = z.enum(CADRES as [string, ...string[]]);
const envie = z.enum(ENVIES as [string, ...string[]]);
const mode = z.enum(TRANSPORT_MODES as [string, ...string[]]);
const comfort = z.enum(COMFORT_IDS as [string, ...string[]]);
const criterion = z.enum(CRITERIA as [string, ...string[]]);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date au format AAAA-MM-JJ');

/** Un membre d'une bande FICTIVE (même vocabulaire que le questionnaire de l'app). */
const member = z.object({
  name: z.string(),
  city: city,
  budgetMax: z.number().min(0).describe('budget max tout compris, € par personne'),
  maxTravelHours: z.number().optional().describe('trajet aller max (h), 4 par défaut'),
  transports: z.array(mode).optional().describe('vide = tous'),
  cadres: z.array(cadre).optional(),
  envies: z.array(envie).optional(),
  comfort: z.number().int().min(0).max(2).optional().describe('0 roots, 1 confortable, 2 premium'),
  weather: z.number().int().min(0).max(2).optional().describe('0 peu importe, 1 cool, 2 important'),
  ambiance: z.number().min(0).max(1).optional().describe('0 chill → 1 intense'),
  mustHave: z.array(criterion).optional().describe('critères indispensables (éliminatoires)'),
  flexible: z.array(criterion).optional().describe('critères négociables'),
  availability: z.record(z.string(), z.enum(['yes', 'maybe', 'no'])).optional(),
});

/** Réponse d'un tool : du JSON lisible par l'agent. */
const reply = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  isError: typeof data === 'object' && data !== null && 'error' in data,
});

// Lecture seule, sur des données fermées : le client peut l'appeler sans risque.
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export function createServer(): McpServer {
  const server = new McpServer({ name: 'vadrouille', version: '1.0.0' });

  server.registerTool(
    'search_destinations',
    {
      title: 'Chercher des destinations',
      description:
        'Filtre les 40 destinations week-end du catalogue Vadrouille par cadre, envies, ville de départ, ' +
        'temps de trajet max et transports. Renvoie les plus pertinentes avec le trajet le plus rapide. ' +
        'Durées et prix sont des estimations.',
      inputSchema: {
        cadres: z.array(cadre).optional().describe('mer, montagne, campagne, ville'),
        envies: z.array(envie).optional().describe('ce que le groupe a envie de faire'),
        fromCity: city.optional().describe('ville de départ'),
        maxTravelHours: z.number().min(0.5).max(12).optional().describe('trajet aller max, en heures'),
        transports: z.array(mode).optional().describe('modes acceptés (par défaut train, bus, voiture, avion)'),
        maxPopularity: z.number().int().min(1).max(5).optional().describe('1 = confidentiel … 5 = incontournable'),
        limit: z.number().int().min(1).max(40).optional(),
      },
      annotations: readOnly,
    },
    async (args) => reply(searchDestinations(args as Parameters<typeof searchDestinations>[0])),
  );

  server.registerTool(
    'estimate_budget',
    {
      title: 'Estimer un budget',
      description:
        'Budget estimé par personne pour une destination depuis une ville : logement partagé, repas, ' +
        'activités, et transport aller-retour pour chaque mode disponible.',
      inputSchema: {
        destination: z.string().describe('id ou nom de la destination (ex. « biarritz », « Annecy »)'),
        fromCity: city,
        comfort: comfort.optional().describe('roots, confortable (défaut), premium'),
        nights: z.number().int().min(1).max(4).optional().describe('2 par défaut (vendredi → dimanche)'),
      },
      annotations: readOnly,
    },
    async (args) => reply(estimateBudget(args as Parameters<typeof estimateBudget>[0])),
  );

  server.registerTool(
    'simulate_group',
    {
      title: 'Simuler une bande',
      description:
        'Fait tourner le VRAI moteur de décision de Vadrouille sur une bande FICTIVE décrite par ' +
        "l'utilisateur, et renvoie les 3 options (Best Match, Budget Match, Wild Card) avec leur Match " +
        "Score, l'explication, et le budget de chacun. Si rien ne passe, dit quel critère bloque. " +
        'Le score est calculé de façon déterministe, sans LLM.',
      inputSchema: {
        members: z.array(member).min(2).max(15),
        weekends: z.array(isoDate).optional().describe('vendredis candidats ; par défaut les 3 prochains'),
      },
      annotations: readOnly,
    },
    async (args) => reply(simulateGroup(args as Parameters<typeof simulateGroup>[0])),
  );

  server.registerTool(
    'search_by_vibe',
    {
      title: 'Chercher par envie (embeddings)',
      description:
        "Recherche sémantique : décris l'envie en langage libre (« un week-end cosy et gourmand », " +
        '« décompresser après les partiels ») ; un modèle d’embeddings local trouve les destinations ' +
        'dont la description a le sens le plus proche (shortlist). Si une bande est fournie, le moteur ' +
        'déterministe de Vadrouille choisit ensuite les 3 options DANS cette shortlist.',
      inputSchema: {
        query: z.string().min(3).describe("l'envie, en langage naturel"),
        shortlist: z.number().int().min(3).max(20).optional().describe('taille de la shortlist (8 par défaut)'),
        members: z.array(member).min(2).max(15).optional().describe('bande fictive (optionnel)'),
        weekends: z.array(isoDate).optional(),
      },
      annotations: readOnly,
    },
    async (args) => reply(await searchByVibe(args as Parameters<typeof searchByVibe>[0])),
  );

  server.registerTool(
    'booking_links',
    {
      title: 'Liens de réservation',
      description:
        'Liens de RECHERCHE pré-remplis (Booking pour le logement, Trainline/BlaBlaCar/Google pour le ' +
        'trajet, GetYourGuide pour les activités). Vadrouille ne réserve et ne paie rien.',
      inputSchema: {
        destination: z.string(),
        weekendStart: isoDate.describe("vendredi d'arrivée"),
        people: z.number().int().min(1).max(20),
        nights: z.number().int().min(1).max(4).optional(),
        fromCity: city.optional(),
        transportMode: mode.optional(),
      },
      annotations: readOnly,
    },
    async (args) => reply(bookingLinks(args as Parameters<typeof bookingLinks>[0])),
  );

  server.registerResource(
    'catalogue',
    'vadrouille://catalogue',
    {
      title: 'Catalogue Vadrouille',
      description: 'Les 40 destinations et les 12 villes de départ (données publiques, estimées).',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(catalogResource(), null, 2) }],
    }),
  );

  server.registerResource(
    'regles',
    'vadrouille://regles',
    {
      title: 'Règles du moteur et confidentialité',
      description: 'Comment le moteur décide, ce que le MCP a le droit de voir, et ses limites.',
      mimeType: 'text/markdown',
    },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: RULES_MARKDOWN }] }),
  );

  server.registerPrompt(
    'planifier_week_end',
    {
      title: 'Planifier un week-end entre amis',
      description: 'Guide l’agent : recueillir la bande, simuler, expliquer, puis donner les liens.',
      argsSchema: { bande: z.string().describe('qui part, depuis où, budgets, envies, contraintes') },
    },
    ({ bande }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Aide-nous à choisir un week-end avec les tools Vadrouille. Notre bande : ${bande}\n\n` +
              '1. Traduis la bande en membres pour simulate_group (demande ce qui manque, sans inventer de budget).\n' +
              '2. Lance simulate_group et présente les 3 options : Match Score, pourquoi, budget de chacun.\n' +
              '3. Si rien ne passe, explique quel critère assouplir (sans désigner qui bloque).\n' +
              '4. Pour l’option qu’on préfère, donne les liens avec booking_links.\n' +
              'Rappelle que les prix sont des estimations et que rien n’est réservé.',
          },
        },
      ],
    }),
  );

  return server;
}
