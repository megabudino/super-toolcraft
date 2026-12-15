/**
 * Contract between an app's server-side tool module (apps/<slug>/tool/index.ts) and the
 * platform's MCP endpoint. Types only: apps import it with `import type`, so the bundled
 * tool (built by scripts/build-all.mjs into platform/.app-tools/<slug>.mjs) has no
 * runtime dependency on the platform.
 *
 * A tool module exports `tools: AppTool[]`. Each tool is exposed over MCP as
 * `<slug>__<name>` to every user who can open the app.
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
  /** Aborted when the request times out or the client disconnects. */
  signal: AbortSignal;
  user: { id: string; email: string; name: string };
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
  run(args: Record<string, unknown>, context: AppToolContext): Promise<AppToolResult>;
};

/** A tool that throws is reported to the agent as a tool error with the Error message. */
export type AppToolModule = { tools: AppTool[] };
