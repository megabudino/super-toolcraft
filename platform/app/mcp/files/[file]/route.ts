import { readFile } from "@/lib/mcp/files";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Downloads a file produced by an MCP tool. No login: the random id is the capability (lib/mcp/files.ts). */
export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const file = await readFile((await params).file);
  if (!file) return new Response("Not found or expired.", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  const maxAge = Math.max(0, Math.floor((file.expiresAt.getTime() - Date.now()) / 1000));
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.mimeType,
      "Content-Length": String(file.data.length),
      "Cache-Control": `private, max-age=${maxAge}, immutable`,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
