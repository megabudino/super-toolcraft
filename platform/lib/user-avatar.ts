import { eq } from "drizzle-orm";

import { db, schema } from "@/db/client";

import { encodeSquareWebp } from "./workspace-icon";

export { userAvatarUrl } from "./user-avatar-url";

export const USER_AVATAR_SIZE = 128;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 4000;

/**
 * Downloads the `picture` of an SSO profile (an http(s) or data:image URL from the identity provider)
 * and re-encodes it, so only pixels are stored and the browser never loads the provider's URL.
 * Returns null when it can't be read.
 */
export async function loadProviderPicture(picture: string): Promise<Buffer | null> {
  try {
    let bytes: Buffer;
    const data = /^data:image\/[\w.+-]+;base64,(.+)$/u.exec(picture);
    if (data) {
      bytes = Buffer.from(data[1], "base64");
    } else {
      const url = new URL(picture);
      if (url.protocol !== "https:" && url.protocol !== "http:") return null;
      const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: "image/*" } });
      if (!response.ok || !response.body) return null;
      if (Number(response.headers.get("content-length") ?? 0) > MAX_SOURCE_BYTES) return null;
      bytes = await readCapped(response.body, MAX_SOURCE_BYTES);
    }
    if (bytes.length === 0 || bytes.length > MAX_SOURCE_BYTES) return null;
    return await encodeSquareWebp(bytes, USER_AVATAR_SIZE);
  } catch {
    return null;
  }
}

async function readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new Error("image too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Best effort, at every SSO sign-in: stores the provider's picture as the user's profile image.
 * A missing or unreadable picture leaves the current image as is; an unchanged one isn't rewritten.
 */
export async function syncUserAvatar(userId: string, picture: string | undefined): Promise<void> {
  if (!picture) return;
  const image = await loadProviderPicture(picture);
  if (!image) {
    console.warn("SSO: the provider's profile picture couldn't be loaded, keeping the current one.");
    return;
  }
  const [current] = await db.select({ image: schema.userAvatars.image }).from(schema.userAvatars).where(eq(schema.userAvatars.userId, userId)).limit(1);
  if (current && Buffer.from(current.image).equals(image)) return;
  await db.insert(schema.userAvatars).values({ userId, image }).onConflictDoUpdate({ target: schema.userAvatars.userId, set: { image } });
  await db.update(schema.users).set({ avatarUpdatedAt: new Date() }).where(eq(schema.users.id, userId));
}
