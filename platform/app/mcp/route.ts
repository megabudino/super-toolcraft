import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { CORS_HEADERS, mcpResource, OAUTH_SCOPE, preflight } from "@/lib/oauth/config";
import { validateAccessToken } from "@/lib/oauth/grants";
import { createMcpServer } from "@/lib/mcp/server";
import { originFromRequest } from "@/lib/origin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Async jobs (lib/mcp/jobs.ts) keep running after the response via after(): on Vercel they are capped by this.
export const maxDuration = 300;

function unauthorized(origin: string, error?: "invalid_token"): Response {
  const parts = [`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`, `scope="${OAUTH_SCOPE}"`];
  if (error) parts.unshift(`error="${error}"`);
  return new Response(JSON.stringify({ error: error ?? "unauthorized", error_description: "Connect this agent with OAuth to use the tools." }), {
    status: 401,
    headers: { "Content-Type": "application/json", "WWW-Authenticate": `Bearer ${parts.join(", ")}`, ...CORS_HEADERS },
  });
}

/** Streamable HTTP MCP endpoint, stateless: every POST carries the bearer token and is handled on its own. */
export async function POST(request: Request) {
  const origin = originFromRequest(request);
  const header = request.headers.get("authorization") ?? "";
  if (!header.toLowerCase().startsWith("bearer ")) return unauthorized(origin);
  const token = header.slice(7).trim();
  const auth = await validateAccessToken(token, mcpResource(origin));
  if (!auth) return unauthorized(origin, "invalid_token");

  const server = createMcpServer(auth.user, origin);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(request, {
      authInfo: { token, clientId: auth.clientId, scopes: auth.scope.split(" "), extra: { userId: auth.user.id } },
    });
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
    return new Response(response.body, { status: response.status, headers });
  } finally {
    await server.close().catch(() => {});
  }
}

// Stateless server: no standalone SSE stream and no sessions to delete.
function methodNotAllowed(): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }), {
    status: 405,
    headers: { "Content-Type": "application/json", Allow: "POST, OPTIONS", ...CORS_HEADERS },
  });
}

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
export const OPTIONS = preflight;
