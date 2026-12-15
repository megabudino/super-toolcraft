import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { addRouterBasepath, legacyRouterBasepathPlugin, needsRouterBasepath } from "./legacy-router.mjs";

const LEGACY = `import { createRouter } from "@tanstack/react-router";\n\nexport const router = createRouter({\n  routeTree,\n});\n`;
const CURRENT = `const routerBasePath = "/";\nexport const router = createRouter({\n  basepath: routerBasePath,\n  routeTree,\n});\n`;

test("adds the basepath only to legacy routers", () => {
  const patched = addRouterBasepath(LEGACY);
  assert.match(patched, /createRouter\(\{\n {2}basepath: import\.meta\.env\.BASE_URL\.replace\(\/\\\/\$\/u, ""\) \|\| "\/",\n {2}routeTree,/);
  assert.equal(addRouterBasepath(CURRENT), null);
  assert.equal(addRouterBasepath("export const x = 1;"), null);
});

test("detects legacy apps and patches only their router file", () => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-router-"));
  assert.equal(needsRouterBasepath(appDir), false);
  fs.mkdirSync(path.join(appDir, "src"));
  fs.writeFileSync(path.join(appDir, "src", "router.tsx"), LEGACY);
  assert.equal(needsRouterBasepath(appDir), true);

  const plugin = legacyRouterBasepathPlugin(appDir);
  assert.match(plugin.transform(LEGACY, path.join(appDir, "src", "router.tsx")).code, /basepath/);
  assert.equal(plugin.transform(LEGACY, path.join(appDir, "src", "other.tsx")), null);

  fs.writeFileSync(path.join(appDir, "src", "router.tsx"), CURRENT);
  assert.equal(needsRouterBasepath(appDir), false);
});
