import { getCurrentUser } from "@/lib/auth/session";
import { authorizationRedirect, AUTHORIZE_PARAMS, validateAuthorizationRequest } from "@/lib/oauth/authorize";
import { createAuthorizationCode } from "@/lib/oauth/grants";
import { originFromRequest } from "@/lib/origin";

export const dynamic = "force-dynamic";

/**
 * Consent form target. A plain form POST + 303 (not a server action) so redirects to
 * private-use schemes (cursor://, vscode://) work. The session cookie is SameSite=Lax, so
 * cross-site POSTs arrive unauthenticated; the Origin check is a second layer.
 */
export async function POST(request: Request) {
  const origin = originFromRequest(request);
  const requestOrigin = request.headers.get("origin");
  if (requestOrigin && requestOrigin !== origin) return new Response("Cross-origin request blocked.", { status: 403 });

  const user = await getCurrentUser();
  const form = await request.formData();
  const params = new URLSearchParams();
  for (const key of AUTHORIZE_PARAMS) {
    const value = form.get(key);
    if (typeof value === "string") params.set(key, value);
  }
  if (!user) return Response.redirect(new URL(`/login?next=${encodeURIComponent(`/oauth/authorize?${params}`)}`, origin), 303);

  const result = await validateAuthorizationRequest(params, origin);
  if (result.kind === "fatal") return new Response(result.message, { status: 400 });
  if (result.kind === "redirect") return redirectTo(result.url);

  const { client, redirectUri, codeChallenge, scope, resource, state } = result.request;
  if (form.get("decision") !== "approve") {
    return redirectTo(authorizationRedirect(redirectUri, origin, { error: "access_denied", error_description: "The user declined the request.", state }));
  }
  const code = await createAuthorizationCode({ clientId: client.id, userId: user.id, redirectUri, codeChallenge, scope, resource });
  return redirectTo(authorizationRedirect(redirectUri, origin, { code, state }));
}

function redirectTo(url: string): Response {
  // Response.redirect rejects some private-use schemes in older runtimes: set Location directly.
  return new Response(null, { status: 303, headers: { Location: url, "Cache-Control": "no-store" } });
}
