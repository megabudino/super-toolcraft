/**
 * Contract between an app's server-side tool module (apps/<slug>/tool/index.ts) and the
 * platform's MCP endpoint. Types only: apps import it with `import type`, so the bundled
 * tool (built by scripts/build-all.mjs into platform/.app-tools/<slug>.mjs) has no
 * runtime dependency on the platform.
 *
 * A tool module exports `tools: AppTool[]`. Each tool is exposed over MCP as
 * `<slug>__<name>` to every user who can open the app. It may also export `presets`:
 * the platform then stores named presets per user and adds `<slug>__save_preset`,
 * `<slug>__list_presets` and `<slug>__delete_preset`.
 *
 * Every image in a result is also saved by the platform and returned as a download link
 * (resource_link + text URL, valid 24 h), so agents can save it to disk.
 */

/** JSON Schema (draft 2020-12 subset) describing the tool arguments; must be `type: "object"`. */
export type JsonSchema = { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };

/** Straight (non-premultiplied) RGBA pixels, row-major, 4 bytes per pixel. */
export type RgbaImage = { width: number; height: number; data: Uint8ClampedArray };

export type AppToolContent =
  | { type: "text"; text: string }
  | { type: "image"; image: RgbaImage; format?: "png" | "jpeg"; quality?: number }
  | { type: "json"; value: unknown };

export type AppToolResult = { content: AppToolContent[]; isError?: boolean };

export type AppToolContext = {
  /**
   * Decodes an image argument: an https URL, a data URI or raw base64 (PNG, JPEG, WebP,
   * GIF, AVIF). Throws an Error with a user-facing message on invalid input.
   */
  loadImage(input: unknown, options?: { maxPixels?: number }): Promise<RgbaImage>;
  /** Aborted when the time budget runs out or (sync calls) the client disconnects. */
  signal: AbortSignal;
  /**
   * "sync": a normal tools/call, answered in the same HTTP request (50 s budget).
   * "async": the agent passed `async: true`; the call runs as a background job in a worker
   * thread and the agent polls `jobs__get`. Use it to render at full quality (more samples/passes).
   */
  mode: "sync" | "async";
  /** Milliseconds this call may run before `signal` aborts it. Scale quality to it. */
  budgetMs: number;
  /** Reports progress (0–1) and an optional short status; shown by `jobs__get`. No-op in sync mode. */
  progress(fraction: number, message?: string): void;
  user: { id: string; email: string; name: string };
  /** The user's saved presets for this app (see `AppPresets`). */
  presets: { get(name: string): Promise<AppPresetValues | null> };
};

/** Canonical preset content: tool arguments (no input images), as returned by `AppPresets.normalize`. */
export type AppPresetValues = Record<string, unknown>;

export type AppPresets = {
  /** What a preset holds and which tools accept `preset: "<name>"`: agents read it. */
  description: string;
  /** JSON Schema of the `arguments` a preset stores (usually the tool's schema without the image). */
  argumentsSchema: JsonSchema;
  /**
   * Validates and canonicalizes a preset from tool-style `arguments` and/or `appSettings`
   * (the JSON downloaded with the app's "Export Settings"); `arguments` win over `appSettings`.
   * Throws an Error with a user-facing message when the input is invalid.
   */
  normalize(input: { arguments?: Record<string, unknown>; appSettings?: unknown }): AppPresetValues;
};

export type AppTool = {
  /** snake_case, unique within the app (letters, digits, underscores; max 40 chars). */
  name: string;
  title?: string;
  /** What the tool does and when to use it: agents read this to decide. */
  description: string;
  inputSchema: JsonSchema;
  /** MCP tool annotations (hints for clients). */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  /**
   * Async mode (`async: true`, polled with `jobs__get`): every app tool supports it. `maxMs`
   * caps this tool's job budget below the platform's (MCP_JOB_MAX_MINUTES, default 15 min).
   */
  async?: { maxMs?: number };
  run(args: Record<string, unknown>, context: AppToolContext): Promise<AppToolResult>;
};

/** A tool that throws is reported to the agent as a tool error with the Error message. */
export type AppToolModule = { tools: AppTool[]; presets?: AppPresets };
