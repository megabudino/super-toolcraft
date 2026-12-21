import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { checkAppTool, findAppCover, parseArgs, readAppIdentity, readPlatformConfig, SLUG_PATTERN, toTitle, validateApps } from "./platform-lib.mjs";
import { addToolScaffold, resolveTemplate } from "./new-app.mjs";

function makeApp(root, slug, { id = slug, platform, tool = "export const tools = [{ name: \"render\", run: async () => ({ content: [] }) }];\n" } = {}) {
  const dir = path.join(root, "apps", slug);
  fs.mkdirSync(path.join(dir, "src/app"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.writeFileSync(path.join(dir, "src/app/app-identity.ts"), `export const appIdentity = {\n  id: "${id}",\n  title: "T",\n} as const;\n`);
  if (platform) fs.writeFileSync(path.join(dir, "platform.json"), JSON.stringify(platform));
  if (tool !== null) {
    fs.mkdirSync(path.join(dir, "tool"), { recursive: true });
    fs.writeFileSync(path.join(dir, "tool/index.ts"), tool);
  }
  return dir;
}

test("parseArgs handles positionals, repeated and boolean options", () => {
  const { positionals, options } = parseArgs(["acme", "--workspace", "a", "--workspace=b", "--dry-run", "--title", "X Y"], {
    multiple: ["workspace"],
    boolean: ["dry-run"],
  });
  assert.deepEqual(positionals, ["acme"]);
  assert.deepEqual(options, { workspace: ["a", "b"], "dry-run": true, title: "X Y" });
});

test("slug rules and titles", () => {
  assert.ok(SLUG_PATTERN.test("acme-configurator"));
  assert.ok(!SLUG_PATTERN.test("Acme"));
  assert.ok(!SLUG_PATTERN.test("../x"));
  assert.equal(toTitle("acme-configurator"), "Acme Configurator");
});

test("reads identity and platform config, validating workspaces", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "platform-lib-"));
  const dir = makeApp(root, "acme", { platform: { title: "Acme", workspaces: ["acme"] } });
  assert.equal(readAppIdentity(dir).id, "acme");
  assert.deepEqual(readPlatformConfig(dir, "acme"), { title: "Acme", description: "", workspaces: ["acme"] });
  const bad = makeApp(root, "bad", { platform: { workspaces: ["Not Valid"] } });
  assert.throws(() => readPlatformConfig(bad, "bad"), /invalid workspace/);
});

test("validateApps warns on duplicate identities and errors on bad config", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "platform-lib-"));
  makeApp(root, "one", { id: "neon-globe-2" });
  makeApp(root, "two", { id: "neon-globe-2" });
  let result = validateApps(path.join(root, "apps"));
  assert.equal(result.errors.length, 0);
  assert.equal(result.warnings.length, 1);
  makeApp(root, "three", { platform: { workspaces: [42] } });
  result = validateApps(path.join(root, "apps"));
  assert.equal(result.errors.length, 1);
});

test("resolveTemplate finds examples and apps, rejects unknown", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "platform-lib-"));
  fs.mkdirSync(path.join(root, "examples/neon-globe"), { recursive: true });
  fs.writeFileSync(path.join(root, "examples/neon-globe/package.json"), "{}");
  assert.equal(resolveTemplate(undefined, root), undefined);
  assert.equal(resolveTemplate("starter", root), undefined);
  assert.equal(resolveTemplate("neon-globe", root), path.join(root, "examples/neon-globe"));
  assert.throws(() => resolveTemplate("missing", root), /not found/);
});

test("findAppCover picks the first cover image", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cover-"));
  assert.equal(findAppCover(dir), null);
  fs.writeFileSync(path.join(dir, "cover.png"), "x");
  assert.equal(findAppCover(dir), path.join(dir, "cover.png"));
  fs.writeFileSync(path.join(dir, "cover.webp"), "x");
  assert.equal(findAppCover(dir), path.join(dir, "cover.webp"));
});

test("MCP tools are required unless platform.json opts out with a reason", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "platform-lib-"));
  assert.equal(checkAppTool(makeApp(root, "ok"), "ok"), null);
  assert.match(checkAppTool(makeApp(root, "none", { tool: null }), "none"), /missing tool\/index\.ts/);
  assert.match(checkAppTool(makeApp(root, "empty", { tool: "export const other = 1;\n" }), "empty"), /doesn't export `tools`/);
  assert.equal(checkAppTool(makeApp(root, "braces", { tool: "const tools = [];\nexport { tools };\n" }), "braces"), null);
  const optOut = makeApp(root, "opt-out", { tool: null, platform: { mcp: false, mcpReason: "Pure UI, no output to render." } });
  assert.equal(checkAppTool(optOut, "opt-out"), null);
  assert.deepEqual(readPlatformConfig(optOut, "opt-out").mcp, false);
  const noReason = makeApp(root, "no-reason", { tool: null, platform: { mcp: false } });
  assert.throws(() => readPlatformConfig(noReason, "no-reason"), /mcpReason/);
  const badValue = makeApp(root, "bad-value", { platform: { mcp: true } });
  assert.throws(() => readPlatformConfig(badValue, "bad-value"), /can only be false/);
  const { errors } = validateApps(path.join(root, "apps"));
  assert.deepEqual(errors.map((error) => error.split(/[:/ ]/)[1]).sort(), ["bad-value", "empty", "no-reason", "none"]);
});

test("addToolScaffold copies the tool template once", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "platform-lib-"));
  const dir = makeApp(root, "fresh", { tool: null });
  assert.equal(addToolScaffold(dir), true);
  assert.ok(fs.existsSync(path.join(dir, "tool/index.ts")));
  assert.ok(fs.existsSync(path.join(dir, "tool/AGENTS.md")));
  assert.equal(checkAppTool(dir, "fresh"), null);
  const custom = makeApp(root, "custom", { tool: "export const tools = [];\n" });
  assert.equal(addToolScaffold(custom), false);
  assert.equal(fs.readFileSync(path.join(custom, "tool/index.ts"), "utf8"), "export const tools = [];\n");
});
