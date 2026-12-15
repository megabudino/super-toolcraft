import { consumeRateLimit } from "@/lib/auth/rate-limit";
import { clientIp } from "@/lib/auth/users";
import { authenticateClient } from "@/lib/oauth/clients";
import { jsonResponse, normalizeResource, oauthError, preflight } from "@/lib/oauth/config";
import { exchangeAuthorizationCode, refreshGrant } from "@/lib/oauth/grants";
import { originFromRequest } from "@/lib/origin";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!(await consumeRateLimit(`oauth-token:${await clientIp()}`, 120))) {
    return oauthError("slow_down", "Too many token requests. Try again later.", 429);
  }
  if (!request.headers.get("content-type")?.includes("application/x-www-form-urlencoded")) {
    return oauthError("invalid_request", "Use application/x-www-form-urlencoded.");
  }
  const form = new URLSearchParams(await request.text());
  const client = await authenticateClient(request, form);
  if (!client) {
    return oauthError("invalid_client", "Client authentication failed.", 401, { "WWW-Authenticate": 'Basic realm="oauth"' });
  }

  const origin = originFromRequest(request);
  const requestedResource = form.get("resource");
  const resource = normalizeResource(origin, requestedResource);
  if (!resource) return oauthError("invalid_target", "Unknown resource.");

  const grantType = form.get("grant_type");
  const result =
    grantType === "authorization_code"
      ? await exchangeAuthorizationCode({
          clientId: client.id,
          code: form.get("code") ?? "",
          redirectUri: form.get("redirect_uri") ?? "",
          codeVerifier: form.get("code_verifier") ?? "",
          resource,
        })
      : grantType === "refresh_token"
        ? await refreshGrant({ clientId: client.id, refreshToken: form.get("refresh_token") ?? "", resource: requestedResource ? resource : null })
        : null;

  if (!result) return oauthError("unsupported_grant_type", "Supported grants: authorization_code, refresh_token.");
  if ("error" in result) return oauthError(result.error, result.description);
  return jsonResponse(result);
}

export const OPTIONS = preflight;
