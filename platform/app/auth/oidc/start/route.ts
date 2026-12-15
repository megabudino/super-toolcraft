import { cookies } from "next/headers";
import * as client from "openid-client";

import { encodeLoginState, getOidcClient, getSsoConfig, OIDC_COOKIE, OIDC_COOKIE_MAX_AGE, oidcScopes } from "@/lib/auth/oidc";
import { safeNextPath } from "@/lib/auth/users";
import { originFromRequest } from "@/lib/origin";

export const dynamic = "force-dynamic";

/** Starts the SSO login: /auth/oidc/start?next=/w/acme or ?invite=<token>. */
export async function GET(request: Request) {
  const origin = originFromRequest(request);
  const config = getSsoConfig();
  if (!config) return Response.redirect(new URL("/login", origin), 303);

  const params = new URL(request.url).searchParams;
  const invite = params.get("invite") ?? undefined;
  const next = safeNextPath(params.get("next"));
  const failure = invite ? `/invite/${encodeURIComponent(invite)}?error=sso_unavailable` : "/login?error=sso_unavailable";

  let oidc: client.Configuration;
  try {
    oidc = await getOidcClient(config);
  } catch (error) {
    console.error("SSO discovery failed", error);
    return Response.redirect(new URL(failure, origin), 303);
  }

  const codeVerifier = client.randomPKCECodeVerifier();
  const state = client.randomState();
  const nonce = client.randomNonce();
  (await cookies()).set(OIDC_COOKIE, encodeLoginState({ state, nonce, codeVerifier, next, invite }), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/auth/oidc",
    maxAge: OIDC_COOKIE_MAX_AGE,
  });

  const url = client.buildAuthorizationUrl(oidc, {
    redirect_uri: `${origin}/auth/oidc/callback`,
    scope: oidcScopes(config),
    code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
    code_challenge_method: "S256",
    state,
    nonce,
  });
  return Response.redirect(url, 303);
}
