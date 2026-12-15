import type { OAuthClient } from "@/db/schema";

import { findClient } from "./clients";
import { normalizeResource, normalizeScope } from "./config";
import { matchesRegisteredRedirectUri } from "./redirect-uris";

export type AuthorizationRequest = {
  client: OAuthClient;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource: string;
  state: string | null;
};

export type AuthorizationValidation =
  | { kind: "ok"; request: AuthorizationRequest }
  // Client or redirect URI can't be trusted: show the error, never redirect.
  | { kind: "fatal"; message: string }
  | { kind: "redirect"; url: string };

export const AUTHORIZE_PARAMS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "scope", "state", "resource"] as const;

export function authorizationRedirect(redirectUri: string, origin: string, params: Record<string, string | null>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) if (value !== null) url.searchParams.set(key, value);
  // RFC 9207: lets the client check which server answered.
  url.searchParams.set("iss", origin);
  return url.toString();
}

/** Validates an authorization request (OAuth 2.1 §4.1.1, PKCE S256 required, RFC 8707 resource). */
export async function validateAuthorizationRequest(params: URLSearchParams, origin: string): Promise<AuthorizationValidation> {
  const client = await findClient(params.get("client_id") ?? "");
  if (!client) return { kind: "fatal", message: "This agent isn't registered with the platform (unknown client_id)." };

  const requestedRedirect = params.get("redirect_uri");
  const redirectUri = requestedRedirect ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : null);
  if (!redirectUri || !matchesRegisteredRedirectUri(client.redirectUris, redirectUri)) {
    return { kind: "fatal", message: "The redirect URI doesn't match the ones this agent registered." };
  }

  const state = params.get("state");
  const fail = (error: string, description: string): AuthorizationValidation => ({
    kind: "redirect",
    url: authorizationRedirect(redirectUri, origin, { error, error_description: description, state }),
  });

  if (params.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
  const codeChallenge = params.get("code_challenge") ?? "";
  if (!/^[A-Za-z0-9\-_]{43}$/.test(codeChallenge) || params.get("code_challenge_method") !== "S256") {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  }
  const scope = normalizeScope(params.get("scope"));
  if (!scope) return fail("invalid_scope", "Only the mcp scope is available.");
  const resource = normalizeResource(origin, params.get("resource"));
  if (!resource) return fail("invalid_target", "Unknown resource.");

  return { kind: "ok", request: { client, redirectUri, codeChallenge, scope, resource, state } };
}
