import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { AppToolContext, AppToolModule, RgbaImage } from "../lib/mcp/app-tool-contract";
// @ts-expect-error -- plain ESM script without types.
import { bundleAppTool, countBundledTools } from "../../scripts/build-all.mjs";

const templateDir = path.resolve(__dirname, "../../scripts/templates/tool");

async function loadTemplate(): Promise<AppToolModule> {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "tool-template-"));
  fs.cpSync(templateDir, path.join(appDir, "tool"), { recursive: true });
  const outFile = path.join(appDir, "out.mjs");
  expect(await bundleAppTool(appDir, outFile)).toBe(true);
  expect(await countBundledTools(outFile)).toBeGreaterThan(0);
  return (await import(outFile)) as AppToolModule;
}

function context(presets: Record<string, Record<string, unknown>> = {}): AppToolContext {
  return {
    loadImage: async () => {
      throw new Error("unused");
    },
    signal: new AbortController().signal,
    mode: "sync",
    budgetMs: 50_000,
    progress: () => {},
    user: { id: "u", email: "u@example.com", name: "U" },
    presets: { get: async (name) => presets[name] ?? null },
  };
}

describe("new-app tool scaffold (scripts/templates/tool)", () => {
  it("bundles for Node and renders a transparent PNG with the requested size", async () => {
    const { tools } = await loadTemplate();
    const render = tools.find((tool) => tool.name === "render")!;
    const result = await render.run({ width: 4, height: 3, from: "#ff000000", to: "#0000ff" }, context());
    const image = result.content.find((item) => item.type === "image") as { image: RgbaImage; format: string };
    expect(image.format).toBe("png");
    expect([image.image.width, image.image.height, image.image.data.length]).toEqual([4, 3, 48]);
    expect([...image.image.data.slice(0, 4)]).toEqual([255, 0, 0, 0]);
    expect([...image.image.data.slice(44, 48)]).toEqual([0, 0, 255, 255]);
  });

  it("validates arguments and applies presets, with explicit arguments winning", async () => {
    const { tools, presets } = await loadTemplate();
    const render = tools[0];
    await expect(render.run({ width: 0 }, context())).rejects.toThrow(/width/);
    await expect(render.run({ preset: "missing" }, context())).rejects.toThrow(/no preset/);
    const saved = presets!.normalize({ arguments: { width: 8, height: 2, format: "jpeg" } });
    expect(saved).toMatchObject({ width: 8, height: 2, format: "jpeg" });
    const result = await render.run({ preset: "wide", height: 5 }, context({ wide: saved }));
    const image = result.content.find((item) => item.type === "image") as { image: RgbaImage; format: string };
    expect([image.image.width, image.image.height, image.format]).toEqual([8, 5, "jpeg"]);
  });
});
