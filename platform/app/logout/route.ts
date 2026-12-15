import { cookies } from "next/headers";
import * as client from "openid-client";

import { SESSION_COOKIE } from "@/lib/auth/constants";
import { getOidcClient, getSsoConfig } from "@/lib/auth/oidc";
import { endSession } from "@/lib/auth/session";
import { safeNextPath } from "@/lib/auth/users";
import { originFromRequest } from "@/lib/origin";

export async function POST(request: Request) {
  const origin = originFromRequest(request);
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  const { oidcIdToken } = token ? await endSession(token) : { oidcIdToken: null };
  store.delete(SESSION_COOKIE);
  const next = safeNextPath((await request.formData().catch(() => null))?.get("next"));
  const destination = new URL(next === "/" ? "/login" : next, origin);

  // A plain sign-out of an SSO session also ends it at the identity provider (RP-initiated logout).
  // Register <origin>/login as post-logout redirect URI there. "Use another account" stays local.
  const config = getSsoConfig();
  if (oidcIdToken && config && next === "/") {
    try {
      const oidc = await getOidcClient(config);
      if (oidc.serverMetadata().end_session_endpoint) {
        const url = client.buildEndSessionUrl(oidc, { id_token_hint: oidcIdToken, post_logout_redirect_uri: destination.href });
        return Response.redirect(url, 303);
      }
    } catch (error) {
      console.error("SSO logout failed", error);
    }
  }
  return Response.redirect(destination, 303);
}
