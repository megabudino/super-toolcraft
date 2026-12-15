import { cookies } from "next/headers";
import * as client from "openid-client";

import { adminFromGroups, decodeLoginState, getOidcClient, getSsoConfig, groupsFromClaims, OIDC_COOKIE, profileFromClaims, type SsoProfile } from "@/lib/auth/oidc";
import { consumeRateLimit } from "@/lib/auth/rate-limit";
import { createSession, setSessionCookie } from "@/lib/auth/session";
import { acceptInviteWithSso, signInWithSso } from "@/lib/auth/sso-accounts";
import { clientIp } from "@/lib/auth/users";
import { syncUserAvatar } from "@/lib/user-avatar";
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
    let merged = claims;
    // Some providers only put the email, the groups or the picture in userinfo.
    const needsUserInfo = !claims.email || !claims.picture || (config.adminGroups.length > 0 && groupsFromClaims(claims, config.groupsClaim) === null);
    if (needsUserInfo && typeof claims.sub === "string") {
      const info = await client.fetchUserInfo(oidc, tokens.access_token, claims.sub);
      // The validated ID token wins; userinfo only fills what it lacks.
      merged = { ...info, ...claims };
    }
    profile = profileFromClaims(oidc.serverMetadata().issuer, merged);
    if (profile) {
      const groups = groupsFromClaims(merged, config.groupsClaim);
      if (config.adminGroups.length > 0 && groups === null) console.warn(`SSO: no "${config.groupsClaim}" claim from the provider, admin role left unchanged.`);
      profile.isAdmin = adminFromGroups(config, groups);
    }
  } catch (error) {
    console.error("SSO callback failed", error);
    return fail("sso_failed");
  }
  if (!profile) return fail("sso_email");

  const result = saved.invite ? await acceptInviteWithSso(profile, saved.invite) : await signInWithSso(profile);
  if (!result.ok) return fail(result.error);
  await syncUserAvatar(result.userId, profile.picture).catch((error) => console.error("SSO avatar sync failed", error));

  await setSessionCookie(await createSession(result.userId, { oidcIdToken: idToken }));
  return Response.redirect(new URL(result.destination ?? saved.next, origin), 303);
}
