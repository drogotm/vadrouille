/**
 * Serveur MCP Vadrouille : un vrai client MCP (en mémoire) liste et appelle les tools,
 * exactement comme le ferait Claude Desktop — sans réseau ni processus séparé.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { createServer } from '../mcp/server.ts';
import {
  estimateBudget,
  type FakeMember,
  findDestination,
  searchDestinations,
  simulateGroup,
} from '../mcp/vadrouille.ts';

let client: Client;

beforeAll(async () => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverSide);
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
});

async function call(name: string, args: Record<string, unknown>) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text: string }[])[0].text;
  return { isError: res.isError, data: JSON.parse(text) };
}

const BANDE: FakeMember[] = [
  { name: 'Léa', city: 'paris', budgetMax: 250, envies: ['gastronomie', 'culture'] },
  { name: 'Tom', city: 'lyon', budgetMax: 200, envies: ['nature', 'sport'] },
  { name: 'Sam', city: 'paris', budgetMax: 300, cadres: ['mer'], envies: ['fete'] },
  { name: 'Inès', city: 'lille', budgetMax: 220, envies: ['gastronomie'] },
];

describe('serveur MCP', () => {
  it('expose 5 tools en lecture seule, 2 resources et 1 prompt', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'booking_links',
      'estimate_budget',
      'search_by_vibe',
      'search_destinations',
      'simulate_group',
    ]);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual(['vadrouille://catalogue', 'vadrouille://regles']);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(['planifier_week_end']);
  });

  it('simulate_group renvoie les 3 options du vrai moteur, déterministes', async () => {
    const args = { members: BANDE, weekends: ['2027-01-15', '2027-01-22'] };
    const a = await call('simulate_group', args);
    const b = await call('simulate_group', { ...args, members: [...BANDE].reverse() });
    expect(a.isError).toBeFalsy();
    expect(a.data.status).toBe('ok');
    expect(a.data.options.map((o: { kind: string }) => o.kind)).toEqual(['best', 'budget', 'wild']);
    expect(new Set(a.data.options.map((o: { destinationId: string }) => o.destinationId)).size).toBe(3);
    // l'ordre des membres ne change rien au résultat
    expect(b.data.options.map((o: { destinationId: string }) => o.destinationId)).toEqual(
      a.data.options.map((o: { destinationId: string }) => o.destinationId),
    );
    expect(a.data.options[0].perMember).toHaveLength(4);
  });

  it('simulate_group dit quel critère bloque, sans dire qui', async () => {
    const { data } = await call('simulate_group', {
      members: [
        { name: 'Léa', city: 'paris', budgetMax: 40, mustHave: ['budget'] },
        { name: 'Tom', city: 'lyon', budgetMax: 300 },
      ],
      weekends: ['2027-01-15'],
    });
    expect(data.status).toBe('no_feasible');
    expect(data.blocking[0].criterion).toBe('budget');
    expect(JSON.stringify(data.blocking)).not.toContain('Léa');
  });

  it('booking_links renvoie des liens de recherche, pas des réservations', async () => {
    const { data } = await call('booking_links', {
      destination: 'Annecy',
      weekendStart: '2027-01-15',
      people: 5,
      fromCity: 'paris',
    });
    expect(data.lodging.url).toContain('booking.com');
    expect(data.lodging.url).toContain('checkin=2027-01-15');
    expect(data.transport?.url).toMatch(/^https:\/\//);
    expect(data.note).toContain('ne réserve rien');
  });

  it('une destination inconnue renvoie une erreur lisible par l’agent', async () => {
    const res = await call('estimate_budget', { destination: 'Atlantide', fromCity: 'paris' });
    expect(res.isError).toBe(true);
    expect(res.data.error).toContain('search_destinations');
  });

  it('la resource des règles rappelle les limites (estimations, pas de réservation)', async () => {
    const res = await client.readResource({ uri: 'vadrouille://regles' });
    const text = (res.contents[0] as { text: string }).text;
    expect(text).toContain('0,7 × moyenne + 0,3');
    expect(text).toContain('ESTIMÉS');
  });
});

describe('logique des tools', () => {
  it('retrouve une destination par id ou par nom, accents compris', () => {
    expect(findDestination('lyon')?.id).toBe('lyon');
    expect(findDestination('LYON')?.id).toBe('lyon');
    expect(findDestination('Atlantide')).toBeUndefined();
  });

  it('search_destinations respecte cadre et temps de trajet', () => {
    const r = searchDestinations({ cadres: ['mer'], fromCity: 'paris', maxTravelHours: 4 });
    expect(r.count).toBeGreaterThan(0);
    for (const d of r.destinations) {
      expect(d.cadres).toContain('mer');
      expect(d.fastestTrip!.minutes).toBeLessThanOrEqual(240);
    }
  });

  it('estimate_budget additionne logement, repas, activités et transport', () => {
    const r = estimateBudget({ destination: 'lyon', fromCity: 'paris' });
    if ('error' in r) throw new Error(r.error);
    const { lodging, food, activities, stayTotal } = r.perPerson;
    expect(stayTotal).toBe(lodging + food + activities);
    for (const t of r.byTransport) expect(t.total).toBe(stayTotal + t.transportCost);
  });

  it('simulate_group ignore un membre aux réponses invalides et le signale', () => {
    const r = simulateGroup({
      members: [...BANDE, { name: 'Bug', city: 'atlantis' as never, budgetMax: 100 }],
      weekends: ['2027-01-15'],
    });
    expect(r.rejectedMembers).toEqual(['Bug']);
    expect(r.status).toBe('ok');
  });
});
