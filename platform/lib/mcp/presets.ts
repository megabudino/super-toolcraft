import { and, asc, eq } from "drizzle-orm";

import { db, schema } from "@/db/client";

import type { AppPresets, AppPresetValues, AppTool } from "./app-tool-contract";

/**
 * Named presets of an app's tools, per user and app. The app decides what a preset holds
 * (`AppPresets.normalize`); the platform stores it and exposes save/list/delete over MCP.
 */
export const PRESET_TOOL_NAMES = ["save_preset", "list_presets", "delete_preset"] as const;
export const MAX_PRESETS_PER_APP = 100;
const MAX_PRESET_BYTES = 16 * 1024;
const NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,59}$/u;

export class PresetError extends Error {}

export function normalizePresetName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!NAME_PATTERN.test(name)) {
    throw new PresetError("Preset names are 1-60 characters: letters, digits, spaces, dots, dashes and underscores, starting with a letter or digit.");
  }
  return name;
}

/** Preset names are matched case-insensitively, but stored and listed as saved. */
async function findPreset(userId: string, appSlug: string, name: string) {
  const rows = await db
    .select()
    .from(schema.appPresets)
    .where(and(eq(schema.appPresets.userId, userId), eq(schema.appPresets.appSlug, appSlug)));
  return rows.find((row) => row.name.toLowerCase() === name.toLowerCase()) ?? null;
}

export async function getPreset(userId: string, appSlug: string, name: string): Promise<AppPresetValues | null> {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) return null;
  return (await findPreset(userId, appSlug, trimmed))?.values ?? null;
}

export async function listPresets(userId: string, appSlug: string) {
  return db
    .select({ name: schema.appPresets.name, values: schema.appPresets.values, updatedAt: schema.appPresets.updatedAt })
    .from(schema.appPresets)
    .where(and(eq(schema.appPresets.userId, userId), eq(schema.appPresets.appSlug, appSlug)))
    .orderBy(asc(schema.appPresets.name));
}

export async function savePreset(userId: string, appSlug: string, rawName: unknown, values: AppPresetValues): Promise<{ name: string; replaced: boolean }> {
  const name = normalizePresetName(rawName);
  if (JSON.stringify(values).length > MAX_PRESET_BYTES) throw new PresetError("This preset is too large.");
  const existing = await findPreset(userId, appSlug, name);
  if (existing) {
    await db
      .update(schema.appPresets)
      .set({ name, values, updatedAt: new Date() })
      .where(and(eq(schema.appPresets.userId, userId), eq(schema.appPresets.appSlug, appSlug), eq(schema.appPresets.name, existing.name)));
    return { name, replaced: true };
  }
  if ((await listPresets(userId, appSlug)).length >= MAX_PRESETS_PER_APP) {
    throw new PresetError(`You already have ${MAX_PRESETS_PER_APP} presets for this app: delete one first.`);
  }
  await db.insert(schema.appPresets).values({ userId, appSlug, name, values });
  return { name, replaced: false };
}

export async function deletePreset(userId: string, appSlug: string, rawName: unknown): Promise<boolean> {
  const existing = await findPreset(userId, appSlug, normalizePresetName(rawName));
  if (!existing) return false;
  await db
    .delete(schema.appPresets)
    .where(and(eq(schema.appPresets.userId, userId), eq(schema.appPresets.appSlug, appSlug), eq(schema.appPresets.name, existing.name)));
  return true;
}

/** The save/list/delete tools the platform adds to an app that exports `presets`. */
export function presetTools(appSlug: string, appTitle: string, presets: AppPresets): AppTool[] {
  return [
    {
      name: "save_preset",
      title: "Save preset",
      description: `Saves (or replaces) a named preset for ${appTitle}, private to the signed-in user. ${presets.description} Pass \`arguments\` (tool arguments to store), \`app_settings\` (the JSON file from the app's "Export Settings" button), or both: arguments override app settings.`,
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Preset name, e.g. \"poster red\". Saving an existing name replaces it." },
          arguments: { ...presets.argumentsSchema, description: "Tool arguments to store in the preset." },
          app_settings: { type: "object", description: "Content of the JSON file downloaded with the app's \"Export Settings\" button." },
        },
        required: ["name"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      async run(args, context) {
        if (args.arguments === undefined && args.app_settings === undefined) throw new PresetError("Pass `arguments`, `app_settings` or both.");
        if (args.arguments !== undefined && (typeof args.arguments !== "object" || args.arguments === null || Array.isArray(args.arguments))) {
          throw new PresetError("`arguments` must be an object.");
        }
        const values = presets.normalize({ arguments: args.arguments as Record<string, unknown> | undefined, appSettings: args.app_settings });
        const saved = await savePreset(context.user.id, appSlug, args.name, values);
        return {
          content: [
            { type: "text", text: `${saved.replaced ? "Replaced" : "Saved"} preset "${saved.name}". Use it with preset: "${saved.name}".` },
            { type: "json", value: { name: saved.name, values } },
          ],
        };
      },
    },
    {
      name: "list_presets",
      title: "List presets",
      description: `Lists the signed-in user's saved presets for ${appTitle}, with their values.`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      async run(_args, context) {
        const rows = await listPresets(context.user.id, appSlug);
        if (rows.length === 0) return { content: [{ type: "text", text: "No presets saved yet. Create one with save_preset." }] };
        return { content: [{ type: "json", value: rows.map((row) => ({ name: row.name, values: row.values, updatedAt: row.updatedAt.toISOString() })) }] };
      },
    },
    {
      name: "delete_preset",
      title: "Delete preset",
      description: `Deletes one of the signed-in user's presets for ${appTitle}.`,
      inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      async run(args, context) {
        const deleted = await deletePreset(context.user.id, appSlug, args.name);
        return { content: [{ type: "text", text: deleted ? `Deleted preset "${String(args.name).trim()}".` : `There's no preset named "${String(args.name).trim()}".` }] };
      },
    },
  ];
}
