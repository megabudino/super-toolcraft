import { and, eq } from "drizzle-orm";

import { db, schema } from "@/db/client";
import { getCurrentUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** The workspace image, for its members and for administrators. URLs are versioned (?v=), so it caches forever. */
export async function GET(_request: Request, { params }: { params: Promise<{ workspace: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("Not found", { status: 404 });
  const { workspace: slug } = await params;

  const [row] = await db
    .select({ id: schema.workspaces.id, icon: schema.workspaces.icon })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, slug))
    .limit(1);
  if (!row?.icon) return new Response("Not found", { status: 404 });

  if (!user.isAdmin) {
    const [member] = await db
      .select({ userId: schema.workspaceMembers.userId })
      .from(schema.workspaceMembers)
      .where(and(eq(schema.workspaceMembers.workspaceId, row.id), eq(schema.workspaceMembers.userId, user.id)))
      .limit(1);
    if (!member) return new Response("Not found", { status: 404 });
  }

  return new Response(new Uint8Array(row.icon), {
    headers: {
      "content-type": "image/webp",
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
