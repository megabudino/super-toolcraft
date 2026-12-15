import http from "node:http";
import type { AddressInfo } from "node:net";

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db, schema } from "@/db/client";
import { profileFromClaims } from "@/lib/auth/oidc";
import { loadProviderPicture, syncUserAvatar, USER_AVATAR_SIZE, userAvatarUrl } from "@/lib/user-avatar";

const currentUser = vi.hoisted(() => ({ value: null as null | { id: string; email: string; name: string; isAdmin: boolean } }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => currentUser.value }));

const { GET } = await import("@/app/(app)/u/[user]/avatar/route");

function png(color: string, width = 300, height = 200) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.toBuffer("image/png");
}

let server: http.Server;
let base = "";
beforeAll(async () => {
  server = http.createServer((request, response) => {
    if (request.url === "/red.png") return response.writeHead(200, { "content-type": "image/png" }).end(png("#c0392b"));
    if (request.url === "/blue.png") return response.writeHead(200, { "content-type": "image/png" }).end(png("#2950c0"));
    if (request.url === "/text") return response.writeHead(200, { "content-type": "text/plain" }).end("not an image");
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function createUser() {
  const id = crypto.randomUUID();
  await db.insert(schema.users).values({ id, email: `${id}@avatar.test`, name: "Avatar", passwordHash: "" });
  return id;
}
const userRow = async (id: string) => (await db.select().from(schema.users).where(eq(schema.users.id, id)))[0];
const avatarRow = async (id: string) => (await db.select().from(schema.userAvatars).where(eq(schema.userAvatars.userId, id)))[0];

describe("user avatar", () => {
  beforeEach(() => {
    currentUser.value = null;
  });

  it("reads the picture claim", () => {
    const claims = { sub: "s", email: "a@example.com", email_verified: true, name: "A" };
    expect(profileFromClaims("https://id", { ...claims, picture: " https://id/a.png " })?.picture).toBe("https://id/a.png");
    expect(profileFromClaims("https://id", claims)).not.toHaveProperty("picture");
  });

  it("downloads and re-encodes the provider picture as a square WebP", async () => {
    const image = await loadProviderPicture(`${base}/red.png`);
    expect(image?.subarray(8, 12).toString("ascii")).toBe("WEBP");
    const decoded = await loadImage(image!);
    expect([decoded.width, decoded.height]).toEqual([USER_AVATAR_SIZE, USER_AVATAR_SIZE]);
    expect(await loadProviderPicture(`data:image/png;base64,${png("#00ff00").toString("base64")}`)).not.toBeNull();
  });

  it("returns null for anything that isn't a readable image", async () => {
    expect(await loadProviderPicture(`${base}/text`)).toBeNull();
    expect(await loadProviderPicture(`${base}/missing.png`)).toBeNull();
    expect(await loadProviderPicture("file:///etc/passwd")).toBeNull();
    expect(await loadProviderPicture("not a url")).toBeNull();
  });

  it("stores the picture at sign-in and keeps it when the provider's is unusable", async () => {
    const id = await createUser();
    await syncUserAvatar(id, undefined);
    expect((await userRow(id)).avatarUpdatedAt).toBeNull();

    await syncUserAvatar(id, `${base}/red.png`);
    const first = (await userRow(id)).avatarUpdatedAt!;
    expect(first).toBeInstanceOf(Date);
    const red = Buffer.from((await avatarRow(id)).image);

    // Same image: not rewritten, same URL version.
    await syncUserAvatar(id, `${base}/red.png`);
    expect((await userRow(id)).avatarUpdatedAt!.getTime()).toBe(first.getTime());

    // Unreadable: the current one stays.
    await syncUserAvatar(id, `${base}/missing.png`);
    expect(Buffer.from((await avatarRow(id)).image).equals(red)).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 5));
    await syncUserAvatar(id, `${base}/blue.png`);
    expect(Buffer.from((await avatarRow(id)).image).equals(red)).toBe(false);
    expect((await userRow(id)).avatarUpdatedAt!.getTime()).toBeGreaterThan(first.getTime());
  });

  it("serves the image to signed-in users only", async () => {
    const id = await createUser();
    await syncUserAvatar(id, `${base}/red.png`);
    const request = (userId: string) => GET(new Request(`http://localhost/u/${userId}/avatar`), { params: Promise.resolve({ user: userId }) });

    expect((await request(id)).status).toBe(404);
    currentUser.value = { id: "someone-else", email: "other@avatar.test", name: "Other", isAdmin: false };
    const response = await request(id);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect((await request("nobody")).status).toBe(404);

    const updatedAt = (await userRow(id)).avatarUpdatedAt!;
    expect(userAvatarUrl(id, updatedAt)).toBe(`/u/${id}/avatar?v=${updatedAt.getTime()}`);
    expect(userAvatarUrl(id, null)).toBeNull();
  });
});
