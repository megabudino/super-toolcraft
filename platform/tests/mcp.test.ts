import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createCanvas, ImageData, loadImage } from "@napi-rs/canvas";
import { beforeAll, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { GET as fileRoute } from "@/app/mcp/files/[file]/route";
import { POST as mcpPost } from "@/app/mcp/route";
import { db, schema } from "@/db/client";
import { registerClient } from "@/lib/oauth/clients";
import { mcpResource } from "@/lib/oauth/config";
import { createAuthorizationCode, exchangeAuthorizationCode } from "@/lib/oauth/grants";
import { deleteExpired } from "@/lib/mcp/files";
import { decodeBase64Image, isPublicAddress, loadImageInput } from "@/lib/mcp/images";

// @ts-expect-error -- plain ESM script without types.
import { bundleAppTool } from "../../scripts/build-all.mjs";

const ORIGIN = "http://localhost";
const VERIFIER = "v".repeat(50);
const APP = "sample-app";
const TOOL = `${APP}__invert_colors`;

async function tokenFor(userId: string): Promise<string> {
  const redirectUri = "http://127.0.0.1:5000/cb";
  const client = await registerClient({ client_name: "Test agent", redirect_uris: [redirectUri] });
  if (!client.ok) throw new Error(client.description);
  const clientId = client.body.client_id as string;
  const code = await createAuthorizationCode({
    clientId,
    userId,
    redirectUri,
    codeChallenge: createHash("sha256").update(VERIFIER).digest("base64url"),
    scope: "mcp",
    resource: mcpResource(ORIGIN),
  });
  const tokens = await exchangeAuthorizationCode({ clientId, code, redirectUri, codeVerifier: VERIFIER, resource: mcpResource(ORIGIN) });
  if ("error" in tokens) throw new Error(tokens.description);
  return tokens.access_token;
}

async function rpc(token: string | null, method: string, params: Record<string, unknown> = {}) {
  const response = await mcpPost(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  return { status: response.status, headers: response.headers, body: response.status === 200 ? await response.json() : await response.text() };
}

function fileGet(uri: string) {
  const name = decodeURIComponent(uri.split("/mcp/files/")[1]);
  return fileRoute(new Request(uri), { params: Promise.resolve({ file: name }) });
}

function solidPng(width: number, height: number, rgba: [number, number, number, number]): string {
  const canvas = createCanvas(width, height);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < data.length; index += 4) data.set(rgba, index);
  canvas.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
  return canvas.toBuffer("image/png").toString("base64");
}

async function decode(base64: string) {
  const image = await loadImage(Buffer.from(base64, "base64"));
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, data: context.getImageData(0, 0, image.width, image.height).data };
}

let adminToken: string;
let memberToken: string;

beforeAll(async () => {
  expect(await bundleAppTool(path.join(import.meta.dirname, "fixtures", APP), path.join(process.env.PLATFORM_APP_TOOLS_DIR!, `${APP}.mjs`))).toBe(true);
  fs.writeFileSync(
    path.join(process.env.PLATFORM_APP_BUILDS_DIR!, "manifest.json"),
    JSON.stringify({ hash: "mcp-test", apps: [{ slug: APP, identity: APP, title: "Sample", description: "", workspaces: ["sample"] }] }),
  );
  const adminId = crypto.randomUUID();
  const memberId = crypto.randomUUID();
  await db.insert(schema.users).values([
    { id: adminId, email: "admin@mcp.test", name: "Admin", passwordHash: "", isAdmin: true },
    { id: memberId, email: "member@mcp.test", name: "Member", passwordHash: "" },
  ]);
  adminToken = await tokenFor(adminId);
  memberToken = await tokenFor(memberId);
}, 60_000);

describe("MCP endpoint", () => {
  it("asks unauthenticated clients to discover OAuth", async () => {
    const response = await rpc(null, "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
    expect((await rpc("stc_at_forged", "tools/list")).headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("initializes and lists only the tools of apps the user can open", async () => {
    const init = await rpc(adminToken, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(init.body.result.capabilities.tools).toBeDefined();

    const admin = await rpc(adminToken, "tools/list");
    expect(admin.body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["jobs__get", TOOL, `${APP}__slow_fill`, `${APP}__save_preset`, `${APP}__list_presets`, `${APP}__delete_preset`]);
    expect(admin.body.result.tools[1].inputSchema.required).toEqual(["image"]);
    expect(admin.body.result.tools[1].inputSchema.properties.async.type).toBe("boolean");
    expect(admin.body.result.tools.find((tool: { name: string }) => tool.name === `${APP}__save_preset`).inputSchema.properties.async).toBeUndefined();

    // The member isn't in the "sample" workspace.
    expect((await rpc(memberToken, "tools/list")).body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["jobs__get"]);
    const denied = await rpc(memberToken, "tools/call", { name: TOOL, arguments: { image: solidPng(8, 8, [0, 0, 0, 255]) } });
    expect(denied.body.result.isError).toBe(true);
  });

  it("runs the bundled app tool and returns image content", async () => {
    const response = await rpc(adminToken, "tools/call", { name: TOOL, arguments: { image: `data:image/png;base64,${solidPng(12, 6, [10, 200, 30, 255])}` } });
    const [image, link, linkText, text] = response.body.result.content;
    expect(response.body.result.isError).toBe(false);
    expect(image).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(link).toMatchObject({ type: "resource_link", mimeType: "image/png" });
    expect(link.uri).toMatch(/^http:\/\/localhost\/mcp\/files\/[A-Za-z0-9_-]{32}\.png$/);
    expect(linkText.text).toContain(link.uri);
    expect(text.text).toBe("Inverted 12×6.");

    // The link downloads the same PNG without any auth.
    const download = await fileGet(link.uri);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await download.arrayBuffer()).toString("base64")).toBe(image.data);
    const output = await decode(image.data);
    expect([output.width, output.height]).toEqual([12, 6]);
    expect([...output.data.slice(0, 4)]).toEqual([245, 55, 225, 255]);

    const jpeg = await rpc(adminToken, "tools/call", { name: TOOL, arguments: { image: solidPng(4, 4, [0, 0, 0, 255]), format: "jpeg" } });
    expect(jpeg.body.result.content[0].mimeType).toBe("image/jpeg");
    expect(jpeg.body.result.content[1].uri).toMatch(/\.jpg$/);
  });

  it("serves files only by exact id and extension, and not after expiry", async () => {
    const response = await rpc(adminToken, "tools/call", { name: TOOL, arguments: { image: solidPng(2, 2, [0, 0, 0, 255]) } });
    const uri: string = response.body.result.content[1].uri;
    expect((await fileGet(uri.replace(/\.png$/, ".jpg"))).status).toBe(404);
    expect((await fileGet(`${ORIGIN}/mcp/files/${"a".repeat(32)}.png`)).status).toBe(404);
    expect((await fileGet(`${ORIGIN}/mcp/files/..%2F..%2Fx.png`)).status).toBe(404);
    const id = uri.split("/").pop()!.split(".")[0];
    await db.update(schema.mcpFiles).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.mcpFiles.id, id));
    expect((await fileGet(uri)).status).toBe(404);
    await deleteExpired();
    expect(await db.query.mcpFiles.findFirst({ where: eq(schema.mcpFiles.id, id) })).toBeUndefined();
  });

  it("reports thrown errors and bad images as tool errors", async () => {
    const invalid = await rpc(adminToken, "tools/call", { name: TOOL, arguments: { image: solidPng(4, 4, [0, 0, 0, 255]), format: "gif" } });
    expect(invalid.body.result).toMatchObject({ isError: true, content: [{ text: 'format must be "png" or "jpeg".' }] });
    const broken = await rpc(adminToken, "tools/call", { name: TOOL, arguments: { image: Buffer.from("not an image").toString("base64") } });
    expect(broken.body.result.isError).toBe(true);
  });
});

describe("async jobs", () => {
  const call = (token: string, name: string, args: Record<string, unknown>) => rpc(token, "tools/call", { name, arguments: args });
  const start = async (args: Record<string, unknown>) => {
    const started = await call(adminToken, `${APP}__slow_fill`, { ...args, async: true });
    expect(started.body.result.isError).toBe(false);
    return JSON.parse(started.body.result.content[0].text) as { job_id: string; status: string; budget_seconds: number };
  };

  it("returns a job id at once, reports progress and finishes with the image and a link", async () => {
    const job = await start({ wait_ms: 1_200 });
    expect(job.job_id).toMatch(/^job_/);
    expect(job.budget_seconds).toBe(3);

    let status = JSON.parse((await call(adminToken, "jobs__get", { job_id: job.job_id })).body.result.content[0].text);
    expect(["queued", "running"]).toContain(status.status);
    // Another user can't see it.
    expect((await call(memberToken, "jobs__get", { job_id: job.job_id })).body.result.isError).toBe(true);

    const done = await call(adminToken, "jobs__get", { job_id: job.job_id, wait_seconds: 10 });
    status = JSON.parse(done.body.result.content[0].text);
    expect(status).toMatchObject({ status: "succeeded", progress: 100 });
    const [, image, link, , text] = done.body.result.content;
    expect(image).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(text.text).toBe("mode=async budget=3000");
    const download = await fileGet(link.uri);
    expect(download.status).toBe(200);
    expect((await decode(Buffer.from(await download.arrayBuffer()).toString("base64"))).width).toBe(3);
  }, 20_000);

  it("kills a job past its budget even if the tool never yields", async () => {
    const job = await start({ busy_ms: 10_000 });
    const done = await call(adminToken, "jobs__get", { job_id: job.job_id, wait_seconds: 15 });
    expect(done.body.result.isError).toBe(true);
    expect(JSON.parse(done.body.result.content[0].text)).toMatchObject({ status: "failed", message: expect.stringContaining("longer than") });
  }, 25_000);

  it("reports jobs of a dead process as interrupted, and unknown ids as errors", async () => {
    const id = "job_orphan";
    await db.insert(schema.mcpJobs).values({
      id,
      userId: (await db.query.users.findFirst({ where: eq(schema.users.email, "admin@mcp.test") }))!.id,
      tool: `${APP}__slow_fill`,
      status: "running",
      maxMs: 1_000,
      startedAt: new Date(Date.now() - 120_000),
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(JSON.parse((await call(adminToken, "jobs__get", { job_id: id })).body.result.content[0].text).status).toBe("failed");
    expect((await call(adminToken, "jobs__get", { job_id: "job_nope" })).body.result.isError).toBe(true);
  });

  it("runs platform preset tools synchronously", async () => {
    const listed = await call(adminToken, `${APP}__list_presets`, { async: true });
    expect(listed.body.result.content[0].text).not.toContain("job_id");
  });
});

describe("presets", () => {
  const call = (token: string, name: string, args: Record<string, unknown>) => rpc(token, "tools/call", { name: `${APP}__${name}`, arguments: args });

  it("saves from arguments or app settings, applies, lists and deletes per user", async () => {
    expect((await call(adminToken, "list_presets", {})).body.result.content[0].text).toContain("No presets");

    const saved = await call(adminToken, "save_preset", { name: "Print", app_settings: { values: { "export.image.format": "jpg" } } });
    expect(saved.body.result.isError).toBe(false);
    expect(saved.body.result.content[1].text).toContain('"format": "jpeg"');

    // Applied by name (case-insensitive); explicit arguments still win.
    const used = await call(adminToken, "invert_colors", { image: solidPng(4, 4, [0, 0, 0, 255]), preset: "print" });
    expect(used.body.result.content[0].mimeType).toBe("image/jpeg");
    const overridden = await call(adminToken, "invert_colors", { image: solidPng(4, 4, [0, 0, 0, 255]), preset: "Print", format: "png" });
    expect(overridden.body.result.content[0].mimeType).toBe("image/png");

    // Saving the same name replaces it; arguments override app settings.
    await call(adminToken, "save_preset", { name: "PRINT", app_settings: { values: { "export.image.format": "jpg" } }, arguments: { format: "png" } });
    const listed = JSON.parse((await call(adminToken, "list_presets", {})).body.result.content[0].text);
    expect(listed).toMatchObject([{ name: "PRINT", values: { format: "png" } }]);

    // Invalid input is rejected by the app; unknown presets are tool errors.
    expect((await call(adminToken, "save_preset", { name: "Bad", arguments: { format: "gif" } })).body.result.isError).toBe(true);
    expect((await call(adminToken, "save_preset", { name: "  ", arguments: { format: "png" } })).body.result.isError).toBe(true);
    expect((await call(adminToken, "invert_colors", { image: solidPng(4, 4, [0, 0, 0, 255]), preset: "nope" })).body.result.isError).toBe(true);

    expect((await call(adminToken, "delete_preset", { name: "print" })).body.result.content[0].text).toContain("Deleted");
    expect((await call(adminToken, "list_presets", {})).body.result.content[0].text).toContain("No presets");
  });
});

describe("image inputs", () => {
  it("blocks non-public hosts and non-https URLs", async () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "169.254.169.254", "172.16.0.1", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(isPublicAddress(address)).toBe(false);
    }
    expect(isPublicAddress("93.184.216.34")).toBe(true);
    await expect(loadImageInput("http://example.com/a.png")).rejects.toThrow("https");
    await expect(loadImageInput("https://127.0.0.1/a.png")).rejects.toThrow("public host");
  });

  it("rejects malformed base64", () => {
    expect(() => decodeBase64Image("not base64!")).toThrow();
    expect(() => decodeBase64Image("data:image/png,raw")).toThrow("base64");
  });
});
