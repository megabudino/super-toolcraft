import { authenticateClient } from "@/lib/oauth/clients";
import { CORS_HEADERS, oauthError, preflight } from "@/lib/oauth/config";
import { revokeToken } from "@/lib/oauth/grants";

export const dynamic = "force-dynamic";

/** RFC 7009: always 200 for authenticated clients, even for unknown tokens. */
export async function POST(request: Request) {
  const form = new URLSearchParams(await request.text());
  const client = await authenticateClient(request, form);
  if (!client) return oauthError("invalid_client", "Client authentication failed.", 401);
  const token = form.get("token");
  if (token) await revokeToken(client.id, token);
  return new Response(null, { status: 200, headers: { "Cache-Control": "no-store", ...CORS_HEADERS } });
}

export const OPTIONS = preflight;
