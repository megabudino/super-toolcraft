import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error -- plain ESM script without types.
import { bundleAppTool } from "../../scripts/build-all.mjs";

describe("bundleAppTool", () => {
  it("leaves the platform's native canvas out of the bundle", async () => {
    const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "app-tool-"));
    fs.mkdirSync(path.join(appDir, "tool"));
    fs.writeFileSync(
      path.join(appDir, "tool", "index.ts"),
      'import { createCanvas } from "@napi-rs/canvas";\nexport const tools = [{ name: "draw", run: async () => createCanvas(1, 1) }];\n',
    );
    const outFile = path.join(appDir, "out.mjs");
    expect(await bundleAppTool(appDir, outFile)).toBe(true);
    expect(fs.readFileSync(outFile, "utf8")).toMatch(/from\s*"@napi-rs\/canvas"/);
    fs.rmSync(appDir, { recursive: true, force: true });
  });
});
