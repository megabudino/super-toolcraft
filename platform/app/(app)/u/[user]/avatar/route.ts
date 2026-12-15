import { eq } from "drizzle-orm";

import { db, schema } from "@/db/client";
import { getCurrentUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** A user's profile image, for any signed-in user. URLs are versioned (?v=), so it caches forever. */
export async function GET(_request: Request, { params }: { params: Promise<{ user: string }> }) {
  if (!(await getCurrentUser())) return new Response("Not found", { status: 404 });
  const { user: userId } = await params;
  const [row] = await db.select({ image: schema.userAvatars.image }).from(schema.userAvatars).where(eq(schema.userAvatars.userId, userId)).limit(1);
  if (!row) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(row.image), {
    headers: {
      "content-type": "image/webp",
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
