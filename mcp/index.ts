/**
 * Point d'entrée du serveur MCP Vadrouille : `node mcp/index.ts` (ou `npm run mcp`).
 * Transport stdio : le client MCP lance ce processus et lui parle par l'entrée / la sortie standard.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createServer } from './server.ts';

createServer()
  .connect(new StdioServerTransport())
  // stdout est réservé au protocole MCP : les messages humains vont sur stderr.
  .then(() => console.error('Serveur MCP Vadrouille prêt (stdio).'));
