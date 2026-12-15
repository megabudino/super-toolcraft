import { jsonResponse, preflight, protectedResourceMetadata } from "@/lib/oauth/config";
import { originFromRequest } from "@/lib/origin";

export const dynamic = "force-dynamic";

// RFC 9728, served both at the root and at /.well-known/oauth-protected-resource/mcp.
export function GET(request: Request) {
  return jsonResponse(protectedResourceMetadata(originFromRequest(request)), 200, { "Cache-Control": "public, max-age=3600" });
}

export const OPTIONS = preflight;
