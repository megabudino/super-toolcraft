import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { db, schema } from "@/db/client";
import { validateAuthorizationRequest } from "@/lib/oauth/authorize";
import { authenticateClient, registerClient } from "@/lib/oauth/clients";
import { mcpResource, normalizeResource } from "@/lib/oauth/config";
import { createAuthorizationCode, exchangeAuthorizationCode, refreshGrant, revokeToken, validateAccessToken, type TokenResponse } from "@/lib/oauth/grants";
import { isAllowedRedirectUri, matchesRegisteredRedirectUri } from "@/lib/oauth/redirect-uris";

const ORIGIN = "https://platform.example.com";
const RESOURCE = mcpResource(ORIGIN);
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "a".repeat(20) + "-._~" + "B".repeat(30);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

let userId: string;
let clientId: string;

async function register(metadata: Record<string, unknown>) {
  const result = await registerClient(metadata);
  if (!result.ok) throw new Error(result.description);
  return result.body as { client_id: string; client_secret?: string };
}

async function issueTokens(): Promise<TokenResponse> {
  const code = await createAuthorizationCode({ clientId, userId, redirectUri: REDIRECT, codeChallenge: CHALLENGE, scope: "mcp", resource: RESOURCE });
  const result = await exchangeAuthorizationCode({ clientId, code, redirectUri: REDIRECT, codeVerifier: VERIFIER, resource: RESOURCE });
  if ("error" in result) throw new Error(result.description);
  return result;
}

beforeAll(async () => {
  userId = crypto.randomUUID();
  await db.insert(schema.users).values({ id: userId, email: "agent-owner@example.com", name: "Owner", passwordHash: "" });
  clientId = (await register({ client_name: "Claude", redirect_uris: [REDIRECT] })).client_id;
});

describe("redirect URIs", () => {
  it("allows https, loopback http and private-use schemes only", () => {
    expect(isAllowedRedirectUri("https://claude.ai/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1:33418/callback")).toBe(true);
    expect(isAllowedRedirectUri("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://evil.example.com/cb")).toBe(false);
    expect(isAllowedRedirectUri("javascript:alert(1)")).toBe(false);
    expect(isAllowedRedirectUri("https://claude.ai/cb#frag")).toBe(false);
  });

  it("matches exactly, except for the loopback port", () => {
    expect(matchesRegisteredRedirectUri(["https://a.example/cb"], "https://a.example/cb")).toBe(true);
    expect(matchesRegisteredRedirectUri(["https://a.example/cb"], "https://a.example/cb2")).toBe(false);
    expect(matchesRegisteredRedirectUri(["http://127.0.0.1:1000/cb"], "http://127.0.0.1:52000/cb")).toBe(true);
    expect(matchesRegisteredRedirectUri(["http://127.0.0.1:1000/cb"], "http://127.0.0.1:52000/other")).toBe(false);
  });
});

describe("dynamic client registration", () => {
  it("rejects unsafe redirect URIs and unsupported grants", async () => {
    expect((await registerClient({ redirect_uris: ["http://evil.example.com/cb"] })).ok).toBe(false);
    expect((await registerClient({ redirect_uris: [] })).ok).toBe(false);
    expect((await registerClient({ redirect_uris: [REDIRECT], grant_types: ["client_credentials"] })).ok).toBe(false);
  });

  it("authenticates confidential clients with the method they registered", async () => {
    const confidential = await register({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_post" });
    expect(confidential.client_secret).toBeTruthy();
    const request = new Request(`${ORIGIN}/oauth/token`, { method: "POST" });
    const form = (secret: string) => new URLSearchParams({ client_id: confidential.client_id, client_secret: secret });
    expect(await authenticateClient(request, form(confidential.client_secret!))).toBeTruthy();
    expect(await authenticateClient(request, form("wrong"))).toBeNull();
    // A confidential client can't fall back to "none".
    expect(await authenticateClient(request, new URLSearchParams({ client_id: confidential.client_id }))).toBeNull();
  });
});

describe("authorization request", () => {
  const params = (overrides: Record<string, string> = {}) =>
    new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: "S256", state: "xyz", ...overrides });

  it("accepts a valid request", async () => {
    const result = await validateAuthorizationRequest(params(), ORIGIN);
    expect(result.kind).toBe("ok");
  });

  it("never redirects to an unregistered URI", async () => {
    expect((await validateAuthorizationRequest(params({ redirect_uri: "https://evil.example/cb" }), ORIGIN)).kind).toBe("fatal");
    expect((await validateAuthorizationRequest(params({ client_id: "nope" }), ORIGIN)).kind).toBe("fatal");
  });

  it("requires PKCE S256 and the MCP resource", async () => {
    const plain = await validateAuthorizationRequest(params({ code_challenge_method: "plain" }), ORIGIN);
    expect(plain.kind === "redirect" && plain.url).toContain("error=invalid_request");
    const resource = await validateAuthorizationRequest(params({ resource: "https://other.example/mcp" }), ORIGIN);
    expect(resource.kind === "redirect" && resource.url).toContain("error=invalid_target");
    expect(normalizeResource(ORIGIN, `${RESOURCE}/`)).toBe(RESOURCE);
  });
});

describe("tokens", () => {
  it("exchanges a code once, with the right PKCE verifier", async () => {
    const code = await createAuthorizationCode({ clientId, userId, redirectUri: REDIRECT, codeChallenge: CHALLENGE, scope: "mcp", resource: RESOURCE });
    const wrong = await exchangeAuthorizationCode({ clientId, code, redirectUri: REDIRECT, codeVerifier: "x".repeat(43), resource: RESOURCE });
    expect(wrong).toMatchObject({ error: "invalid_grant" });

    const tokens = await exchangeAuthorizationCode({ clientId, code, redirectUri: REDIRECT, codeVerifier: VERIFIER, resource: RESOURCE });
    if ("error" in tokens) throw new Error(tokens.description);
    expect(await validateAccessToken(tokens.access_token, RESOURCE)).toMatchObject({ user: { id: userId } });

    // Replaying the code fails and revokes the grant it produced.
    const replay = await exchangeAuthorizationCode({ clientId, code, redirectUri: REDIRECT, codeVerifier: VERIFIER, resource: RESOURCE });
    expect(replay).toMatchObject({ error: "invalid_grant" });
    expect(await validateAccessToken(tokens.access_token, RESOURCE)).toBeNull();
  });

  it("binds access tokens to the MCP resource", async () => {
    const tokens = await issueTokens();
    expect(await validateAccessToken(tokens.access_token, "https://other.example/mcp")).toBeNull();
    expect(await validateAccessToken(tokens.refresh_token, RESOURCE)).toBeNull();
  });

  it("rotates refresh tokens and revokes the grant when an old one is replayed", async () => {
    const first = await issueTokens();
    const second = await refreshGrant({ clientId, refreshToken: first.refresh_token, resource: null });
    if ("error" in second) throw new Error(second.description);
    expect(await validateAccessToken(first.access_token, RESOURCE)).toBeNull();
    expect(await validateAccessToken(second.access_token, RESOURCE)).toBeTruthy();

    expect(await refreshGrant({ clientId, refreshToken: first.refresh_token, resource: null })).toMatchObject({ error: "invalid_grant" });
    expect(await validateAccessToken(second.access_token, RESOURCE)).toBeNull();
  });

  it("rejects refresh by another client, revocation and disabled users", async () => {
    const other = (await register({ redirect_uris: [REDIRECT] })).client_id;
    const tokens = await issueTokens();
    expect(await refreshGrant({ clientId: other, refreshToken: tokens.refresh_token, resource: null })).toMatchObject({ error: "invalid_grant" });

    await revokeToken(clientId, tokens.refresh_token);
    expect(await validateAccessToken(tokens.access_token, RESOURCE)).toBeNull();

    const fresh = await issueTokens();
    await db.update(schema.users).set({ disabledAt: new Date() }).where(eq(schema.users.id, userId));
    expect(await validateAccessToken(fresh.access_token, RESOURCE)).toBeNull();
    expect(await refreshGrant({ clientId, refreshToken: fresh.refresh_token, resource: null })).toMatchObject({ error: "invalid_grant" });
    await db.update(schema.users).set({ disabledAt: null }).where(eq(schema.users.id, userId));
  });
});
