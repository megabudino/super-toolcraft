// OAuth 2.1 authorization server for MCP clients. Kept free of DB imports.

export const OAUTH_SCOPE = "mcp";
export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const AUTHORIZATION_CODE_TTL_MS = 5 * 60 * 1000;

export const ACCESS_TOKEN_PREFIX = "stc_at_";
export const REFRESH_TOKEN_PREFIX = "stc_rt_";

export function mcpResource(origin: string): string {
  return `${origin}/mcp`;
}

/** RFC 8707: the requested resource must be this MCP endpoint (a trailing slash is tolerated). */
export function normalizeResource(origin: string, requested: string | null | undefined): string | null {
  const expected = mcpResource(origin);
  if (!requested) return expected;
  return requested.replace(/\/+$/, "") === expected ? expected : null;
}

/** Only the "mcp" scope exists; an empty request means the default. */
export function normalizeScope(requested: string | null | undefined): string | null {
  const scopes = (requested ?? "").split(" ").filter(Boolean);
  if (scopes.length === 0) return OAUTH_SCOPE;
  return scopes.every((scope) => scope === OAUTH_SCOPE) ? OAUTH_SCOPE : null;
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
    scopes_supported: [OAUTH_SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

export function protectedResourceMetadata(origin: string) {
  return {
    resource: mcpResource(origin),
    authorization_servers: [origin],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Super Toolcraft MCP",
  };
}

/** Metadata, registration, token and MCP endpoints are bearer/credential based (no cookies): open CORS. */
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, Mcp-Protocol-Version, WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

export function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", Pragma: "no-cache", ...CORS_HEADERS, ...extra },
  });
}

export function oauthError(error: string, description: string, status = 400, extra: Record<string, string> = {}): Response {
  return jsonResponse({ error, error_description: description }, status, extra);
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
