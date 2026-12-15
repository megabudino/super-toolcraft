import { cookies } from "next/headers";
import * as client from "openid-client";

import { decodeLoginState, getOidcClient, getSsoConfig, OIDC_COOKIE, profileFromClaims, type SsoProfile } from "@/lib/auth/oidc";
import { consumeRateLimit } from "@/lib/auth/rate-limit";
import { createSession, setSessionCookie } from "@/lib/auth/session";
import { acceptInviteWithSso, signInWithSso } from "@/lib/auth/sso-accounts";
import { clientIp } from "@/lib/auth/users";
import { originFromRequest } from "@/lib/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const origin = originFromRequest(request);
  const store = await cookies();
  const saved = decodeLoginState(store.get(OIDC_COOKIE)?.value);
  store.delete({ name: OIDC_COOKIE, path: "/auth/oidc" });

  const fail = (error: string) => {
    const path = saved?.invite ? `/invite/${encodeURIComponent(saved.invite)}` : "/login";
    return Response.redirect(new URL(`${path}?error=${error}`, origin), 303);
  };

  const config = getSsoConfig();
  if (!config || !saved) return fail("sso_expired");
  if (!(await consumeRateLimit(`sso:${await clientIp()}`, 40))) return fail("rate_limited");

  let profile: SsoProfile | null;
  let idToken: string | undefined;
  try {
    const oidc = await getOidcClient(config);
    // Rebuild the callback URL on the public origin, so the redirect_uri matches the one sent at start.
    const current = new URL(request.url);
    const callbackUrl = new URL(`/auth/oidc/callback${current.search}`, origin);
    const tokens = await client.authorizationCodeGrant(oidc, callbackUrl, {
      pkceCodeVerifier: saved.codeVerifier,
      expectedState: saved.state,
      expectedNonce: saved.nonce,
      idTokenExpected: true,
    });
    const claims: Record<string, unknown> = tokens.claims() ?? {};
    idToken = tokens.id_token;
    profile = profileFromClaims(oidc.serverMetadata().issuer, claims);
    // Some providers only put email claims in userinfo.
    if (!profile && typeof claims.sub === "string" && !claims.email) {
      const info = await client.fetchUserInfo(oidc, tokens.access_token, claims.sub);
      profile = profileFromClaims(oidc.serverMetadata().issuer, { ...info, sub: claims.sub });
    }
  } catch (error) {
    console.error("SSO callback failed", error);
    return fail("sso_failed");
  }
  if (!profile) return fail("sso_email");

  const result = saved.invite ? await acceptInviteWithSso(profile, saved.invite) : await signInWithSso(profile);
  if (!result.ok) return fail(result.error);

  await setSessionCookie(await createSession(result.userId, { oidcIdToken: idToken }));
  return Response.redirect(new URL(result.destination ?? saved.next, origin), 303);
}
