import { eq } from "drizzle-orm";

import { db, schema } from "@/db/client";
import type { OAuthClient } from "@/db/schema";
import { generateToken, hashToken, safeEqual } from "@/lib/auth/tokens";

import { isAllowedRedirectUri } from "./redirect-uris";

type AuthMethod = OAuthClient["authMethod"];
const AUTH_METHODS: AuthMethod[] = ["none", "client_secret_basic", "client_secret_post"];

export type RegistrationResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; error: "invalid_redirect_uri" | "invalid_client_metadata"; description: string };

function optionalString(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

/** RFC 7591 dynamic client registration (open, like every MCP authorization server). */
export async function registerClient(metadata: Record<string, unknown>): Promise<RegistrationResult> {
  const redirectUris = metadata.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 10) {
    return { ok: false, error: "invalid_redirect_uri", description: "redirect_uris must list 1 to 10 URIs." };
  }
  for (const uri of redirectUris) {
    if (typeof uri !== "string" || !isAllowedRedirectUri(uri)) {
      return { ok: false, error: "invalid_redirect_uri", description: `Redirect URI not allowed: ${String(uri).slice(0, 200)}` };
    }
  }

  const authMethod = (metadata.token_endpoint_auth_method ?? "none") as AuthMethod;
  if (!AUTH_METHODS.includes(authMethod)) {
    return { ok: false, error: "invalid_client_metadata", description: "Unsupported token_endpoint_auth_method." };
  }
  const grantTypes = metadata.grant_types ?? ["authorization_code", "refresh_token"];
  if (!Array.isArray(grantTypes) || grantTypes.some((type) => type !== "authorization_code" && type !== "refresh_token")) {
    return { ok: false, error: "invalid_client_metadata", description: "Only authorization_code and refresh_token grants are supported." };
  }
  const responseTypes = metadata.response_types ?? ["code"];
  if (!Array.isArray(responseTypes) || responseTypes.some((type) => type !== "code")) {
    return { ok: false, error: "invalid_client_metadata", description: "Only the code response type is supported." };
  }

  const id = `stc_client_${generateToken(18)}`;
  const secret = authMethod === "none" ? undefined : generateToken();
  const name = optionalString(metadata.client_name, 100) ?? "Unnamed agent";
  const uri = optionalString(metadata.client_uri, 500);
  const createdAt = new Date();
  await db.insert(schema.oauthClients).values({
    id,
    secretHash: secret ? hashToken(secret) : null,
    authMethod,
    name,
    uri: uri && /^https:\/\//.test(uri) ? uri : null,
    redirectUris: redirectUris as string[],
    createdAt,
  });

  return {
    ok: true,
    body: {
      client_id: id,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(createdAt.getTime() / 1000),
      client_name: name,
      ...(uri ? { client_uri: uri } : {}),
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: authMethod,
    },
  };
}

export async function findClient(clientId: string): Promise<OAuthClient | undefined> {
  if (!clientId || clientId.length > 100) return undefined;
  const [client] = await db.select().from(schema.oauthClients).where(eq(schema.oauthClients.id, clientId)).limit(1);
  return client;
}

/**
 * Authenticates the client at the token/revocation endpoints with the method it registered.
 * Public clients (method "none") only identify themselves: PKCE protects their codes.
 */
export async function authenticateClient(request: Request, form: URLSearchParams): Promise<OAuthClient | null> {
  let clientId = form.get("client_id") ?? "";
  let secret: string | undefined;
  let method: AuthMethod = "none";

  const header = request.headers.get("authorization");
  if (header?.toLowerCase().startsWith("basic ")) {
    const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0) return null;
    clientId = decodeURIComponent(decoded.slice(0, separator));
    secret = decodeURIComponent(decoded.slice(separator + 1));
    method = "client_secret_basic";
  } else if (form.get("client_secret")) {
    secret = form.get("client_secret") ?? undefined;
    method = "client_secret_post";
  }

  const client = await findClient(clientId);
  if (!client) return null;
  if (client.authMethod === "none") return method === "none" ? client : null;
  if (method !== client.authMethod || !secret || !client.secretHash) return null;
  return safeEqual(hashToken(secret), client.secretHash) ? client : null;
}
