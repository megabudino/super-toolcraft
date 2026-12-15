import { authorizationServerMetadata, jsonResponse, preflight } from "@/lib/oauth/config";
import { originFromRequest } from "@/lib/origin";

export const dynamic = "force-dynamic";

// RFC 8414. The optional suffix covers clients that append the resource path (…/oauth-authorization-server/mcp).
export function GET(request: Request) {
  return jsonResponse(authorizationServerMetadata(originFromRequest(request)), 200, { "Cache-Control": "public, max-age=3600" });
}

export const OPTIONS = preflight;
