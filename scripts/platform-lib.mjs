// Shared helpers for the platform scripts (new-app, build-all).
import fs from "node:fs";
import path from "node:path";

export const SLUG_PATTERN = /^[a-z][a-z0-9-]{0,47}$/;

export function parseArgs(argv, { multiple = [], boolean = [] } = {}) {
  const positionals = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const [rawName, inlineValue] = arg.slice(2).split(/=(.*)/s);
    if (boolean.includes(rawName)) {
      options[rawName] = true;
      continue;
    }
    const value = inlineValue ?? argv[++index];
    if (value === undefined) throw new Error(`--${rawName} requires a value.`);
    if (multiple.includes(rawName)) (options[rawName] ??= []).push(value);
    else options[rawName] = value;
  }
  return { positionals, options };
}

export function toTitle(slug) {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

export function readAppIdentity(appDir) {
  const file = path.join(appDir, "src/app/app-identity.ts");
  if (!fs.existsSync(file)) return {};
  const source = fs.readFileSync(file, "utf8");
  return {
    id: source.match(/id:\s*"([^"]+)"/)?.[1],
    title: source.match(/title:\s*"([^"]+)"/)?.[1],
  };
}

export function readPlatformConfig(appDir, slug) {
  const file = path.join(appDir, "platform.json");
  const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const workspaces = Array.isArray(config.workspaces) ? config.workspaces : [];
  for (const workspace of workspaces) {
    if (typeof workspace !== "string" || !SLUG_PATTERN.test(workspace)) {
      throw new Error(`apps/${slug}/platform.json: invalid workspace slug ${JSON.stringify(workspace)}.`);
    }
  }
  if (config.mcp !== undefined && config.mcp !== false) {
    throw new Error(`apps/${slug}/platform.json: "mcp" can only be false (opt-out); omit it otherwise.`);
  }
  if (config.mcp === false && !(typeof config.mcpReason === "string" && config.mcpReason.trim())) {
    throw new Error(`apps/${slug}/platform.json: "mcp": false needs a "mcpReason" explaining why the app can't expose MCP tools.`);
  }
  return {
    title: typeof config.title === "string" && config.title ? config.title : toTitle(slug),
    description: typeof config.description === "string" ? config.description : "",
    workspaces,
    ...(config.mcp === false ? { mcp: false, mcpReason: config.mcpReason.trim() } : {}),
  };
}

export const TOOL_ENTRY = path.join("tool", "index.ts");

/**
 * MCP tools are required: an app must have tool/index.ts exporting a non-empty `tools`
 * array, unless platform.json opts out with `"mcp": false` and a `mcpReason`.
 * Static check (no bundling); build-all also loads the bundle and counts the tools.
 * Returns an error message, or null when the app is fine.
 */
export function checkAppTool(appDir, slug, config = readPlatformConfig(appDir, slug)) {
  if (config.mcp === false) return null;
  const entry = path.join(appDir, TOOL_ENTRY);
  const hint = `every app exposes its main output over MCP (PLATFORM.md → "App tools"); opt out only with "mcp": false and "mcpReason" in platform.json.`;
  if (!fs.existsSync(entry)) return `apps/${slug}: missing ${TOOL_ENTRY}: ${hint}`;
  const source = fs.readFileSync(entry, "utf8");
  if (!/export\s+(const|let|var)\s+tools\b|export\s*\{[^}]*\btools\b[^}]*\}/.test(source)) {
    return `apps/${slug}/${TOOL_ENTRY} doesn't export \`tools\`: ${hint}`;
  }
  return null;
}

const COVER_NAMES = ["cover.webp", "cover.png", "cover.jpg", "cover.jpeg", "cover.avif"];

/** Optional card image of an app: apps/<slug>/cover.{webp,png,jpg,jpeg,avif}. */
export function findAppCover(appDir) {
  return COVER_NAMES.map((name) => path.join(appDir, name)).find((file) => fs.existsSync(file)) ?? null;
}

export function listApps(appsDir) {
  if (!fs.existsSync(appsDir)) return [];
  return fs
    .readdirSync(appsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(appsDir, entry.name, "package.json")))
    .map((entry) => entry.name)
    .sort();
}

export function validateApps(appsDir) {
  const errors = [];
  const warnings = [];
  const identities = new Map();
  for (const slug of listApps(appsDir)) {
    if (!SLUG_PATTERN.test(slug)) errors.push(`apps/${slug}: folder name is not a valid slug.`);
    const { id } = readAppIdentity(path.join(appsDir, slug));
    if (id) {
      if (identities.has(id)) {
        warnings.push(`apps/${slug} and apps/${identities.get(id)} share appIdentity.id "${id}" (storage is still isolated per slug by the platform).`);
      } else identities.set(id, slug);
    }
    try {
      const appDir = path.join(appsDir, slug);
      const toolError = checkAppTool(appDir, slug, readPlatformConfig(appDir, slug));
      if (toolError) errors.push(toolError);
    } catch (error) {
      errors.push(error.message);
    }
  }
  return { errors, warnings };
}
