import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { readManifest, type AppEntry } from "@/lib/apps";

import type { AppPresets, AppTool, AppToolModule } from "./app-tool-contract";
import { PRESET_TOOL_NAMES, presetTools } from "./presets";

// Bundled tool modules (scripts/build-all.mjs): kept out of .app-builds so /a/<slug>/ never serves them.
export const APP_TOOLS_DIR = process.env.PLATFORM_APP_TOOLS_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), ".app-tools");

const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/;

/** `moduleUrl`: the bundled module that exports this tool (null for platform-provided preset tools); async jobs import it in a worker. */
export type LoadedTool = { app: AppEntry; tool: AppTool; mcpName: string; moduleUrl: string | null };

export function appToolModuleUrl(slug: string, version: string): string {
  return `${pathToFileURL(path.join(APP_TOOLS_DIR, `${slug}.mjs`)).href}?v=${version}`;
}

/** MCP tool name: `<slug>__<name>`, within the 64-char limit common MCP clients enforce. */
export function mcpToolName(slug: string, name: string): string {
  return `${slug}__${name}`;
}

type ValidModule = { tools: AppTool[]; presets: AppPresets | null };

function validateModule(slug: string, mod: unknown): ValidModule {
  const tools = (mod as Partial<AppToolModule> | undefined)?.tools;
  const presets = (mod as Partial<AppToolModule> | undefined)?.presets ?? null;
  if (!Array.isArray(tools)) throw new Error(`apps/${slug}/tool: the module must export \`tools: AppTool[]\`.`);
  const seen = new Set<string>();
  for (const tool of tools) {
    if (!tool || typeof tool.name !== "string" || !TOOL_NAME.test(tool.name)) throw new Error(`apps/${slug}/tool: invalid tool name ${JSON.stringify(tool?.name)}.`);
    if (seen.has(tool.name)) throw new Error(`apps/${slug}/tool: duplicate tool name "${tool.name}".`);
    if (typeof tool.description !== "string" || typeof tool.run !== "function" || tool.inputSchema?.type !== "object") {
      throw new Error(`apps/${slug}/tool: tool "${tool.name}" needs a description, an object inputSchema and run().`);
    }
    if (mcpToolName(slug, tool.name).length > 64) throw new Error(`apps/${slug}/tool: "${mcpToolName(slug, tool.name)}" is longer than 64 characters.`);
    if (presets && (PRESET_TOOL_NAMES as readonly string[]).includes(tool.name)) {
      throw new Error(`apps/${slug}/tool: "${tool.name}" is reserved for the platform's preset tools.`);
    }
    seen.add(tool.name);
  }
  if (presets && (typeof presets.description !== "string" || typeof presets.normalize !== "function" || presets.argumentsSchema?.type !== "object")) {
    throw new Error(`apps/${slug}/tool: \`presets\` needs a description, an object argumentsSchema and normalize().`);
  }
  return { tools, presets };
}

const cache = new Map<string, Promise<ValidModule>>();

async function loadAppTools(slug: string, version: string): Promise<ValidModule> {
  const file = path.join(APP_TOOLS_DIR, `${slug}.mjs`);
  if (!fs.existsSync(file)) return { tools: [], presets: null };
  const key = `${slug}@${version}`;
  let pending = cache.get(key);
  if (!pending) {
    // The query string busts Node's module cache when a rebuild changes the manifest.
    const url = appToolModuleUrl(slug, version);
    pending = import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url).then((mod) => validateModule(slug, mod));
    pending.catch(() => cache.delete(key));
    cache.set(key, pending);
  }
  return pending;
}

/** Every tool of every deployed app. Broken modules are logged and skipped, never fatal for the others. */
export async function listAllTools(): Promise<LoadedTool[]> {
  const manifest = await readManifest();
  const loaded = await Promise.all(
    manifest.apps.map(async (app) => {
      try {
        const { tools, presets } = await loadAppTools(app.slug, manifest.hash);
        const moduleUrl = appToolModuleUrl(app.slug, manifest.hash);
        const own = tools.map((tool) => ({ app, tool, mcpName: mcpToolName(app.slug, tool.name), moduleUrl }));
        const extra = presets ? presetTools(app.slug, app.title, presets).map((tool) => ({ app, tool, mcpName: mcpToolName(app.slug, tool.name), moduleUrl: null })) : [];
        return [...own, ...extra];
      } catch (error) {
        console.error(`Could not load tools of app "${app.slug}"`, error);
        return [];
      }
    }),
  );
  return loaded.flat();
}
