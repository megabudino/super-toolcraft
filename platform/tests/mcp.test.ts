import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createCanvas, ImageData, loadImage } from "@napi-rs/canvas";
import { beforeAll, describe, expect, it } from "vitest";

import { POST as mcpPost } from "@/app/mcp/route";
import { db, schema } from "@/db/client";
import { registerClient } from "@/lib/oauth/clients";
import { mcpResource } from "@/lib/oauth/config";
import { createAuthorizationCode, exchangeAuthorizationCode } from "@/lib/oauth/grants";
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
    expect(admin.body.result.tools.map((tool: { name: string }) => tool.name)).toEqual([TOOL, `${APP}__save_preset`, `${APP}__list_presets`, `${APP}__delete_preset`]);
    expect(admin.body.result.tools[0].inputSchema.required).toEqual(["image"]);

    // The member isn't in the "sample" workspace.
    expect((await rpc(memberToken, "tools/list")).body.result.tools).toEqual([]);
    const denied = await rpc(memberToken, "tools/call", { name: TOOL, arguments: { image: solidPng(8, 8, [0, 0, 0, 255]) } });
    expect(denied.body.result.isError).toBe(true);
  });

  it("runs the bundled app tool and returns image content", async () => {
    const response = await rpc(adminToken, "tools/call", { name: TOOL, arguments: { image: `data:image/png;base64,${solidPng(12, 6, [10, 200, 30, 255])}` } });
    const [image, text] = response.body.result.content;
    expect(response.body.result.isError).toBe(false);
    expect(image).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(text.text).toBe("Inverted 12×6.");
    const output = await decode(image.data);
    expect([output.width, output.height]).toEqual([12, 6]);
    expect([...output.data.slice(0, 4)]).toEqual([245, 55, 225, 255]);

    const jpeg = await rpc(adminToken, "tools/call", { name: TOOL, arguments: { image: solidPng(4, 4, [0, 0, 0, 255]), format: "jpeg" } });
    expect(jpeg.body.result.content[0].mimeType).toBe("image/jpeg");
  });

  it("reports thrown errors and bad images as tool errors", async () => {
    const invalid = await rpc(adminToken, "tools/call", { name: TOOL, arguments: { image: solidPng(4, 4, [0, 0, 0, 255]), format: "gif" } });
    expect(invalid.body.result).toMatchObject({ isError: true, content: [{ text: 'format must be "png" or "jpeg".' }] });
    const broken = await rpc(adminToken, "tools/call", { name: TOOL, arguments: { image: Buffer.from("not an image").toString("base64") } });
    expect(broken.body.result.isError).toBe(true);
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
