import { consumeRateLimit } from "@/lib/auth/rate-limit";
import { clientIp } from "@/lib/auth/users";
import { registerClient } from "@/lib/oauth/clients";
import { jsonResponse, oauthError, preflight } from "@/lib/oauth/config";

export const dynamic = "force-dynamic";

/** RFC 7591 dynamic client registration. Registering grants nothing: a user still has to approve the agent. */
export async function POST(request: Request) {
  if (!(await consumeRateLimit(`oauth-register:${await clientIp()}`, 20))) {
    return oauthError("slow_down", "Too many registrations. Try again later.", 429);
  }
  const text = await request.text();
  if (text.length > 16_000) return oauthError("invalid_client_metadata", "Registration request is too large.");
  let metadata: unknown;
  try {
    metadata = JSON.parse(text);
  } catch {
    return oauthError("invalid_client_metadata", "Body must be JSON.");
  }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return oauthError("invalid_client_metadata", "Body must be a JSON object.");

  const result = await registerClient(metadata as Record<string, unknown>);
  if (!result.ok) return oauthError(result.error, result.description);
  return jsonResponse(result.body, 201);
}

export const OPTIONS = preflight;
