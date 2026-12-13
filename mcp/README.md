# Serveur MCP Vadrouille

Donne à un agent (Claude Desktop, Claude Code…) les outils de Vadrouille : chercher une
destination, estimer un budget, **faire tourner le vrai moteur de décision sur une bande fictive**,
et obtenir des liens de recherche pour réserver.

Local (stdio), **lecture seule**, aucune clé, **aucun accès à Supabase** ni aux réponses de vrais
utilisateurs : seulement le catalogue public (40 destinations, 12 villes, prix estimés) et le
moteur (`supabase/functions/_shared/engine`), importé tel quel.

## Ce qu'il expose

| Type | Nom | Rôle |
|---|---|---|
| Tool | `search_destinations` | Filtrer par cadre, envies, ville de départ, temps de trajet, transports |
| Tool | `estimate_budget` | Budget par personne : logement, repas, activités, transport (par mode) |
| Tool | `simulate_group` | Bande fictive → 3 options (Best / Budget / Wild Card), Match Score, budget de chacun, ou critère bloquant |
| Tool | `search_by_vibe` | Recherche sémantique (embeddings locaux) : « cosy et gourmand » → shortlist, puis le moteur tranche si une bande est fournie |
| Tool | `booking_links` | Liens de recherche Booking, Trainline, BlaBlaCar, Google, GetYourGuide (rien n'est réservé) |
| Resource | `vadrouille://catalogue` | Destinations et villes |
| Resource | `vadrouille://regles` | Règles du moteur, confidentialité, limites |
| Prompt | `planifier_week_end` | Guide l'agent du recueil de la bande jusqu'aux liens |

## Lancer

```bash
npm run mcp          # démarre le serveur (il attend un client MCP sur stdin/stdout)
npx vitest run tests/mcp.test.ts tests/vibe.test.ts
npm run embeddings        # recalcule mcp/embeddings.json
npm run eval:embeddings   # hit@5 / MRR sur 8 requêtes test
```

Le premier appel de `search_by_vibe` télécharge le modèle `Xenova/multilingual-e5-small`
(~120 Mo, une seule fois) puis le garde en cache ; ensuite tout tourne en local.

**Claude Code** : le fichier `.mcp.json` à la racine déclare le serveur ; Claude Code propose de
l'activer à l'ouverture du projet.

**Claude Desktop** : Réglages → Développeur → Modifier la config, puis ajouter (chemin absolu
vers ce dépôt) et redémarrer Claude Desktop :

```json
{
  "mcpServers": {
    "vadrouille": {
      "command": "node",
      "args": ["--no-warnings", "C:\\chemin\\vers\\vadrouille\\mcp\\index.ts"]
    }
  }
}
```

Node 22.18+ requis (il exécute le TypeScript directement).

## Fichiers

- `vadrouille.ts` — la logique des tools (fonctions pures, testées).
- `server.ts` — la description des tools pour l'agent (noms, descriptions, schémas zod).
- `index.ts` — le point d'entrée stdio.
- `vibe.ts` + `embeddings.json` — la recherche par envie (vecteurs des 40 destinations).
