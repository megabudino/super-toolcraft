import { createCanvas, loadImage } from "@napi-rs/canvas";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { db, schema } from "@/db/client";
import { normalizeWorkspaceIcon, WORKSPACE_ICON_SIZE, WorkspaceIconError, workspaceIconUrl } from "@/lib/workspace-icon";

const currentUser = vi.hoisted(() => ({ value: null as null | { id: string; email: string; name: string; isAdmin: boolean } }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => currentUser.value }));

const { GET } = await import("@/app/(app)/w/[workspace]/icon/route");

function pngFile(width: number, height: number, type = "image/png") {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#c0392b";
  context.fillRect(0, 0, width, height);
  const bytes = canvas.toBuffer("image/png");
  return { type, size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer };
}

describe("workspace icon", () => {
  it("re-encodes any image as a square WebP", async () => {
    const icon = await normalizeWorkspaceIcon(pngFile(900, 300));
    const image = await loadImage(icon);
    expect([image.width, image.height]).toEqual([WORKSPACE_ICON_SIZE, WORKSPACE_ICON_SIZE]);
    expect(icon.subarray(8, 12).toString("ascii")).toBe("WEBP");
  });

  it("rejects other types, oversized and unreadable files", async () => {
    await expect(normalizeWorkspaceIcon({ ...pngFile(10, 10), type: "image/svg+xml" })).rejects.toBeInstanceOf(WorkspaceIconError);
    await expect(normalizeWorkspaceIcon({ ...pngFile(10, 10), size: 3 * 1024 * 1024 })).rejects.toBeInstanceOf(WorkspaceIconError);
    const junk = new TextEncoder().encode("not an image");
    await expect(normalizeWorkspaceIcon({ type: "image/png", size: junk.length, arrayBuffer: async () => junk.buffer })).rejects.toBeInstanceOf(WorkspaceIconError);
  });

  it("builds versioned URLs", () => {
    expect(workspaceIconUrl("acme", null)).toBeNull();
    expect(workspaceIconUrl("acme", new Date(1234))).toBe("/w/acme/icon?v=1234");
  });
});

describe("workspace icon route", () => {
  const workspaceId = crypto.randomUUID();
  const memberId = crypto.randomUUID();
  const outsiderId = crypto.randomUUID();
  const params = { params: Promise.resolve({ workspace: "icon-team" }) };
  const request = new Request("http://localhost/w/icon-team/icon");

  beforeEach(async () => {
    if ((await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId))).length) return;
    await db.insert(schema.workspaces).values({ id: workspaceId, slug: "icon-team", name: "Icon Team", icon: await normalizeWorkspaceIcon(pngFile(64, 64)), iconUpdatedAt: new Date() });
    await db.insert(schema.users).values([
      { id: memberId, email: "member@icon.test", name: "Member", passwordHash: "" },
      { id: outsiderId, email: "outsider@icon.test", name: "Outsider", passwordHash: "" },
    ]);
    await db.insert(schema.workspaceMembers).values({ workspaceId, userId: memberId });
  });

  it("serves the image to members and admins only", async () => {
    currentUser.value = null;
    expect((await GET(request, params)).status).toBe(404);

    currentUser.value = { id: outsiderId, email: "outsider@icon.test", name: "Outsider", isAdmin: false };
    expect((await GET(request, params)).status).toBe(404);

    currentUser.value = { id: memberId, email: "member@icon.test", name: "Member", isAdmin: false };
    const response = await GET(request, params);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");

    currentUser.value = { id: outsiderId, email: "outsider@icon.test", name: "Outsider", isAdmin: true };
    expect((await GET(request, params)).status).toBe(200);
  });
});
