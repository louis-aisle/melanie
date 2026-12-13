// Point d'accès MCP (Streamable HTTP, sans état) : https://<site>/api/mcp
// Protégé par le jeton MCP_TOKEN, envoyé dans l'en-tête « Authorization: Bearer <jeton> ».
import type { APIRoute } from 'astro';
import { createHash, timingSafeEqual } from 'node:crypto';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { serveurMcp } from '../../lib/mcp';

export const prerender = false;

const h = (s: string) => createHash('sha256').update(s).digest();

function autorise(req: Request): boolean {
  const attendu = process.env.MCP_TOKEN ?? '';
  const m = (req.headers.get('authorization') ?? '').match(/^Bearer\s+(.+)$/i);
  return m !== null && timingSafeEqual(h(m[1].trim()), h(attendu));
}

const json = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message }, id: null }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

export const ALL: APIRoute = async ({ request, url }) => {
  if ((process.env.MCP_TOKEN ?? '').length < 32) {
    return json(503, 'Accès agent désactivé : définissez MCP_TOKEN (32 caractères au moins).');
  }
  if (!autorise(request)) {
    return json(401, 'Jeton manquant ou invalide.');
  }
  // Serveur sans état : pas de flux SSE ouvert en GET (il resterait pendu jusqu'au délai max de Vercel).
  if (request.method !== 'POST') {
    return json(405, 'Méthode non autorisée : utilisez POST.', { allow: 'POST' });
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = serveurMcp(url.origin);
  await server.connect(transport);
  return transport.handleRequest(request);
};
