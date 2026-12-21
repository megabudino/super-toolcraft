#!/usr/bin/env node
// Builds every apps/<slug> under the /a/<slug>/ base path, collects the output in
// platform/.app-builds/<slug>/ with a manifest.json, bundles the server-side
// MCP tools (required, unless platform.json has "mcp": false) (apps/<slug>/tool/index.ts) into platform/.app-tools/<slug>.mjs, then
// builds the platform.
//
// Usage: node scripts/build-all.mjs [--apps-only] [--only <slug>]
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as esbuild from "esbuild";

import { needsRouterBasepath, writeLegacyViteConfig } from "./legacy-router.mjs";
import { findAppCover, listApps, TOOL_ENTRY, parseArgs, readAppIdentity, readPlatformConfig, validateApps } from "./platform-lib.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appsDir = path.join(repoRoot, "apps");
const outDir = path.join(repoRoot, "platform", ".app-builds");
const toolsOutDir = path.join(repoRoot, "platform", ".app-tools");

/** Bundles apps/<slug>/tool/index.ts (if present) into a self-contained ESM module for Node. */
export async function bundleAppTool(appDir, outFile) {
  const entry = path.join(appDir, TOOL_ENTRY);
  fs.rmSync(outFile, { force: true });
  if (!fs.existsSync(entry)) return false;
  await esbuild.build({
    entryPoints: [entry],
    outfile: outFile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    // The app's "@/..." alias, so tools can reuse pure modules from src/.
    alias: { "@": path.join(appDir, "src") },
    // The platform's native canvas (prebuilt binaries, can't be bundled): tools that draw
    // vector output import it and it resolves from platform/node_modules at runtime.
    external: ["@napi-rs/canvas"],
    legalComments: "none",
    logLevel: "warning",
  });
  return true;
}

/** Loads a bundled tool module and returns how many tools it exports (throws if it's not a valid module). */
export async function countBundledTools(file) {
  const module = await import(`${pathToFileURL(file).href}?t=${Date.now()}`);
  if (!Array.isArray(module.tools)) throw new Error("`tools` is not an array.");
  for (const tool of module.tools) {
    if (!tool || typeof tool.name !== "string" || typeof tool.run !== "function") throw new Error("every tool needs a `name` and a `run` function.");
  }
  return module.tools.length;
}

/**
 * Copies apps/<slug>/cover.* next to the build, where /a/<slug>/ serves it with the app's access
 * rules. Returns the manifest field, versioned by content so browsers refetch a new cover.
 */
function copyCover(appDir, slug) {
  const source = findAppCover(appDir);
  const targetDir = path.join(outDir, slug);
  for (const file of fs.readdirSync(targetDir)) if (file.startsWith("__cover.")) fs.rmSync(path.join(targetDir, file));
  if (!source) return {};
  const name = `__cover${path.extname(source).toLowerCase()}`;
  const bytes = fs.readFileSync(source);
  fs.writeFileSync(path.join(targetDir, name), bytes);
  const version = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 10);
  return { cover: `/a/${slug}/${name}?v=${version}` };
}

function run(command, args, cwd) {
  console.log(`\n$ ${command} ${args.join(" ")}  (${path.relative(repoRoot, cwd) || "."})`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: process.env });
  if (result.status !== 0) {
    console.error(`build-all: command failed with status ${result.status}.`);
    process.exit(result.status ?? 1);
  }
}

async function main() {
  const { options } = parseArgs(process.argv.slice(2), { boolean: ["apps-only"] });
  const { errors, warnings } = validateApps(appsDir);
  warnings.forEach((warning) => console.warn(`warning: ${warning}`));
  if (errors.length) {
    errors.forEach((error) => console.error(`error: ${error}`));
    process.exit(1);
  }

  const allSlugs = listApps(appsDir);
  const slugs = options.only ? allSlugs.filter((slug) => slug === options.only) : allSlugs;
  if (options.only && slugs.length === 0) {
    console.error(`build-all: apps/${options.only} not found.`);
    process.exit(1);
  }

  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(toolsOutDir, { recursive: true });
  for (const slug of slugs) {
    const appDir = path.join(appsDir, slug);
    const buildArgs = ["--base", `/a/${slug}/`];
    if (needsRouterBasepath(appDir)) {
      // Older Toolcraft apps: add the router basepath at build time (see legacy-router.mjs).
      console.log(`legacy: apps/${slug}/src/router.tsx has no basepath, adding it at build time.`);
      buildArgs.push("--config", writeLegacyViteConfig(appDir));
    }
    run("npm", ["run", "build", "--", ...buildArgs], appDir);
    const target = path.join(outDir, slug);
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(path.join(appDir, "dist"), target, { recursive: true });
    const toolFile = path.join(toolsOutDir, `${slug}.mjs`);
    if (await bundleAppTool(appDir, toolFile)) {
      let count;
      try {
        count = await countBundledTools(toolFile);
      } catch (error) {
        console.error(`error: apps/${slug}/${TOOL_ENTRY}: ${error.message}`);
        process.exit(1);
      }
      if (count === 0 && readPlatformConfig(appDir, slug).mcp !== false) {
        console.error(`error: apps/${slug}/${TOOL_ENTRY} exports no tools: every app needs at least one (or "mcp": false with "mcpReason" in platform.json).`);
        process.exit(1);
      }
      console.log(`tools: apps/${slug}/${TOOL_ENTRY} → platform/.app-tools/${slug}.mjs (${count})`);
    }
  }

  // Drop builds and tools of apps that no longer exist.
  for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
    if (entry.isDirectory() && !allSlugs.includes(entry.name)) {
      fs.rmSync(path.join(outDir, entry.name), { recursive: true, force: true });
    }
  }
  for (const file of fs.readdirSync(toolsOutDir)) {
    if (!allSlugs.includes(file.replace(/\.mjs$/, ""))) fs.rmSync(path.join(toolsOutDir, file), { force: true });
  }

  const apps = allSlugs
    .filter((slug) => fs.existsSync(path.join(outDir, slug, "index.html")))
    .map((slug) => {
      const appDir = path.join(appsDir, slug);
      const { title, description, workspaces } = readPlatformConfig(appDir, slug);
      return { slug, identity: readAppIdentity(appDir).id ?? slug, title, description, workspaces, ...copyCover(appDir, slug) };
    });
  // Tool bundles are part of the hash, so the platform reloads them after a rebuild.
  const hasher = crypto.createHash("sha256").update(JSON.stringify(apps));
  for (const { slug } of apps) {
    const toolFile = path.join(toolsOutDir, `${slug}.mjs`);
    if (fs.existsSync(toolFile)) hasher.update(fs.readFileSync(toolFile));
  }
  const hash = hasher.digest("hex");
  fs.writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify({ hash, apps }, null, 2)}\n`);
  console.log(`\nmanifest: ${apps.length} app(s) → platform/.app-builds/manifest.json`);

  if (!options["apps-only"]) run("pnpm", ["--filter", "platform", "build"], repoRoot);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
