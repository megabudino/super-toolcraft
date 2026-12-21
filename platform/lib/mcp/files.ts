import { randomBytes } from "node:crypto";

import { and, eq, gt, lt } from "drizzle-orm";

import { db, schema } from "@/db/client";

/**
 * Files produced by MCP tools. Each one gets an unguessable id (192 random bits) and is served
 * without login at /mcp/files/<id>.<ext> until it expires: the link itself is the capability, so
 * agents, curl and design tools can download it. Stored in the platform database (libSQL/Turso),
 * so it works the same on Vercel and self-hosted, with no volume or bucket to configure.
 */

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg" };
const FILE_ID = /^[A-Za-z0-9_-]{32}$/;

export function fileTtlMs(): number {
  const hours = Number(process.env.MCP_FILE_TTL_HOURS);
  return (Number.isFinite(hours) && hours > 0 ? Math.min(hours, 24 * 30) : 24) * 3_600_000;
}

export function fileUrl(origin: string, id: string, mimeType: string): string {
  return `${origin}/mcp/files/${id}.${EXTENSIONS[mimeType] ?? "bin"}`;
}

export type SavedFile = { id: string; mimeType: string; expiresAt: Date };

export async function saveFile(userId: string, data: Buffer, mimeType: string): Promise<SavedFile> {
  await deleteExpired();
  const id = randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + fileTtlMs());
  await db.insert(schema.mcpFiles).values({ id, userId, mimeType, data, expiresAt });
  return { id, mimeType, expiresAt };
}

/** `name` is the last path segment, `<id>.<ext>`; null when unknown, expired or malformed. */
export async function readFile(name: string): Promise<{ data: Buffer; mimeType: string; expiresAt: Date } | null> {
  const match = /^([^.]+)\.([a-z]+)$/.exec(name);
  if (!match || !FILE_ID.test(match[1])) return null;
  const row = await db.query.mcpFiles.findFirst({ where: and(eq(schema.mcpFiles.id, match[1]), gt(schema.mcpFiles.expiresAt, new Date())) });
  if (!row || EXTENSIONS[row.mimeType] !== match[2]) return null;
  return { data: Buffer.from(row.data), mimeType: row.mimeType, expiresAt: row.expiresAt };
}

export async function readFileById(id: string): Promise<{ data: Buffer; mimeType: string } | null> {
  const row = await db.query.mcpFiles.findFirst({ where: and(eq(schema.mcpFiles.id, id), gt(schema.mcpFiles.expiresAt, new Date())) });
  return row ? { data: Buffer.from(row.data), mimeType: row.mimeType } : null;
}

/** Cleanup runs on every write (cheap: indexed on expires_at), so no cron is needed. */
export async function deleteExpired(now = new Date()): Promise<void> {
  await db.delete(schema.mcpFiles).where(lt(schema.mcpFiles.expiresAt, now));
  await db.delete(schema.mcpJobs).where(lt(schema.mcpJobs.expiresAt, now));
}
