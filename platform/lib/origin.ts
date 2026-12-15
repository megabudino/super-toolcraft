import { headers } from "next/headers";

/**
 * Public origin of the platform (OAuth issuer, OIDC redirect URI, MCP resource).
 * PLATFORM_URL pins it in production; otherwise it comes from the request host.
 */
export function originFromRequest(request: Request): string {
  const configured = configuredOrigin();
  if (configured) return configured;
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  return `${proto.split(",")[0].trim()}://${host.split(",")[0].trim()}`;
}

/** Same as originFromRequest, for server components and server actions. */
export async function currentOrigin(): Promise<string> {
  const configured = configuredOrigin();
  if (configured) return configured;
  const list = await headers();
  const host = list.get("x-forwarded-host") ?? list.get("host") ?? "localhost:3100";
  const proto = list.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  return `${proto.split(",")[0].trim()}://${host.split(",")[0].trim()}`;
}

function configuredOrigin(): string | undefined {
  const value = process.env.PLATFORM_URL?.trim();
  return value ? new URL(value).origin : undefined;
}
