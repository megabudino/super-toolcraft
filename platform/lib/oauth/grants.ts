import { createHash } from "node:crypto";

import { and, desc, eq, gt, isNull, lt, or } from "drizzle-orm";

import { db, schema } from "@/db/client";
import type { SessionUser } from "@/lib/auth/session";
import { generateToken, hashToken, safeEqual } from "@/lib/auth/tokens";

import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_TTL_MS,
  AUTHORIZATION_CODE_TTL_MS,
  REFRESH_TOKEN_PREFIX,
  REFRESH_TOKEN_TTL_MS,
} from "./config";

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
};

export type GrantError = { error: "invalid_grant" | "invalid_request"; description: string };

const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!PKCE_VERIFIER.test(verifier)) return false;
  return safeEqual(createHash("sha256").update(verifier).digest("base64url"), challenge);
}

export async function createAuthorizationCode(input: {
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource: string;
}): Promise<string> {
  const code = generateToken();
  await db.insert(schema.oauthCodes).values({
    id: hashToken(code),
    ...input,
    expiresAt: new Date(Date.now() + AUTHORIZATION_CODE_TTL_MS),
  });
  if (Math.random() < 0.05) {
    await db.delete(schema.oauthCodes).where(lt(schema.oauthCodes.expiresAt, new Date(Date.now() - 24 * 60 * 60 * 1000)));
  }
  return code;
}

function newTokenPair(now: number) {
  const accessToken = ACCESS_TOKEN_PREFIX + generateToken();
  const refreshToken = REFRESH_TOKEN_PREFIX + generateToken();
  return {
    accessToken,
    refreshToken,
    columns: {
      accessTokenHash: hashToken(accessToken),
      accessExpiresAt: new Date(now + ACCESS_TOKEN_TTL_MS),
      refreshTokenHash: hashToken(refreshToken),
      refreshExpiresAt: new Date(now + REFRESH_TOKEN_TTL_MS),
    },
  };
}

function tokenResponse(pair: { accessToken: string; refreshToken: string }, scope: string): TokenResponse {
  return {
    access_token: pair.accessToken,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: pair.refreshToken,
    scope,
  };
}

async function isUserActive(userId: string): Promise<boolean> {
  const [user] = await db.select({ disabledAt: schema.users.disabledAt }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  return Boolean(user && !user.disabledAt);
}

/** authorization_code grant: single-use code bound to client, redirect URI, PKCE challenge and resource. */
export async function exchangeAuthorizationCode(input: {
  clientId: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  resource: string;
}): Promise<TokenResponse | GrantError> {
  const invalid: GrantError = { error: "invalid_grant", description: "The authorization code is invalid, expired or already used." };
  const codeHash = hashToken(input.code);
  const [code] = await db.select().from(schema.oauthCodes).where(eq(schema.oauthCodes.id, codeHash)).limit(1);
  if (!code || code.clientId !== input.clientId) return invalid;

  if (code.usedAt) {
    // A replayed code may mean it leaked: revoke what it produced (OAuth 2.1 §4.1.3).
    if (code.grantId) await db.update(schema.oauthGrants).set({ revokedAt: new Date() }).where(eq(schema.oauthGrants.id, code.grantId));
    return invalid;
  }
  if (code.expiresAt.getTime() <= Date.now()) return invalid;
  if (code.redirectUri !== input.redirectUri) return { error: "invalid_grant", description: "redirect_uri does not match the authorization request." };
  if (code.resource !== input.resource) return { error: "invalid_grant", description: "resource does not match the authorization request." };
  if (!verifyPkce(input.codeVerifier, code.codeChallenge)) return { error: "invalid_grant", description: "PKCE verification failed." };
  if (!(await isUserActive(code.userId))) return invalid;

  const now = Date.now();
  const grantId = crypto.randomUUID();
  // Claim the code atomically so two concurrent exchanges cannot both succeed.
  const claimed = await db
    .update(schema.oauthCodes)
    .set({ usedAt: new Date(now), grantId })
    .where(and(eq(schema.oauthCodes.id, codeHash), isNull(schema.oauthCodes.usedAt)))
    .returning({ id: schema.oauthCodes.id });
  if (claimed.length === 0) return invalid;

  const pair = newTokenPair(now);
  await db.insert(schema.oauthGrants).values({
    id: grantId,
    clientId: code.clientId,
    userId: code.userId,
    scope: code.scope,
    resource: code.resource,
    ...pair.columns,
    lastUsedAt: new Date(now),
  });
  return tokenResponse(pair, code.scope);
}

/** refresh_token grant with rotation; replaying a rotated refresh token revokes the grant. */
export async function refreshGrant(input: { clientId: string; refreshToken: string; resource: string | null }): Promise<TokenResponse | GrantError> {
  const invalid: GrantError = { error: "invalid_grant", description: "The refresh token is invalid, expired or revoked." };
  const tokenHash = hashToken(input.refreshToken);
  const [grant] = await db
    .select()
    .from(schema.oauthGrants)
    .where(or(eq(schema.oauthGrants.refreshTokenHash, tokenHash), eq(schema.oauthGrants.previousRefreshTokenHash, tokenHash)))
    .limit(1);
  if (!grant || grant.clientId !== input.clientId || grant.revokedAt) return invalid;

  if (grant.refreshTokenHash !== tokenHash) {
    await db.update(schema.oauthGrants).set({ revokedAt: new Date() }).where(eq(schema.oauthGrants.id, grant.id));
    return invalid;
  }
  if (grant.refreshExpiresAt.getTime() <= Date.now()) return invalid;
  if (input.resource && input.resource !== grant.resource) return { error: "invalid_grant", description: "resource does not match the grant." };
  if (!(await isUserActive(grant.userId))) return invalid;

  const now = Date.now();
  const pair = newTokenPair(now);
  const rotated = await db
    .update(schema.oauthGrants)
    .set({ ...pair.columns, previousRefreshTokenHash: tokenHash, lastUsedAt: new Date(now) })
    .where(and(eq(schema.oauthGrants.id, grant.id), eq(schema.oauthGrants.refreshTokenHash, tokenHash), isNull(schema.oauthGrants.revokedAt)))
    .returning({ id: schema.oauthGrants.id });
  if (rotated.length === 0) return invalid;
  return tokenResponse(pair, grant.scope);
}

/** RFC 7009: revokes the grant behind an access or refresh token of this client. Unknown tokens are ignored. */
export async function revokeToken(clientId: string, token: string): Promise<void> {
  const tokenHash = hashToken(token);
  await db
    .update(schema.oauthGrants)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(schema.oauthGrants.clientId, clientId),
        or(eq(schema.oauthGrants.accessTokenHash, tokenHash), eq(schema.oauthGrants.refreshTokenHash, tokenHash)),
      ),
    );
}

export type BearerAuth = { user: SessionUser; grantId: string; clientId: string; scope: string };

/** Validates an MCP access token for the given resource (audience). */
export async function validateAccessToken(token: string, resource: string): Promise<BearerAuth | null> {
  if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return null;
  const now = Date.now();
  const [row] = await db
    .select({ grant: schema.oauthGrants, user: schema.users })
    .from(schema.oauthGrants)
    .innerJoin(schema.users, eq(schema.users.id, schema.oauthGrants.userId))
    .where(
      and(
        eq(schema.oauthGrants.accessTokenHash, hashToken(token)),
        isNull(schema.oauthGrants.revokedAt),
        gt(schema.oauthGrants.accessExpiresAt, new Date(now)),
      ),
    )
    .limit(1);
  if (!row || row.user.disabledAt || row.grant.resource !== resource) return null;

  // Throttled "last used" for the Connected agents page.
  if (!row.grant.lastUsedAt || now - row.grant.lastUsedAt.getTime() > 5 * 60 * 1000) {
    await db.update(schema.oauthGrants).set({ lastUsedAt: new Date(now) }).where(eq(schema.oauthGrants.id, row.grant.id));
  }
  const { id, email, name, isAdmin } = row.user;
  return { user: { id, email, name, isAdmin }, grantId: row.grant.id, clientId: row.grant.clientId, scope: row.grant.scope };
}

/** Active agent connections of a user, newest first. */
export async function listUserGrants(userId: string) {
  return db
    .select({
      id: schema.oauthGrants.id,
      clientName: schema.oauthClients.name,
      clientUri: schema.oauthClients.uri,
      createdAt: schema.oauthGrants.createdAt,
      lastUsedAt: schema.oauthGrants.lastUsedAt,
    })
    .from(schema.oauthGrants)
    .innerJoin(schema.oauthClients, eq(schema.oauthClients.id, schema.oauthGrants.clientId))
    .where(
      and(
        eq(schema.oauthGrants.userId, userId),
        isNull(schema.oauthGrants.revokedAt),
        gt(schema.oauthGrants.refreshExpiresAt, new Date()),
      ),
    )
    .orderBy(desc(schema.oauthGrants.createdAt));
}

export async function revokeUserGrant(userId: string, grantId: string): Promise<boolean> {
  const rows = await db
    .update(schema.oauthGrants)
    .set({ revokedAt: new Date() })
    .where(and(eq(schema.oauthGrants.id, grantId), eq(schema.oauthGrants.userId, userId)))
    .returning({ id: schema.oauthGrants.id });
  return rows.length > 0;
}

/** Disabling a user or signing out everywhere also cuts their agents off. */
export async function revokeAllUserGrants(userId: string): Promise<void> {
  await db.update(schema.oauthGrants).set({ revokedAt: new Date() }).where(and(eq(schema.oauthGrants.userId, userId), isNull(schema.oauthGrants.revokedAt)));
}
