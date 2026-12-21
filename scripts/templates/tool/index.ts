// MCP tools of this app (required: see PLATFORM.md → "App tools").
// Runs on the server (Node): no DOM, WebGL or Toolcraft runtime imports. Reuse the app's
// pure modules through "@/..." and port GPU passes to the CPU so the output looks the same
// as the app's export. Check it against a real export before shipping.
//
// This scaffold renders a placeholder (a vertical two-color gradient) so the app is
// MCP-ready from day one. Replace `renderImage` with the CPU port of the app's renderer
// and extend `RenderOptions`/the schema with the app's real parameters.
import type { AppPresets, AppTool, RgbaImage } from "../../../platform/lib/mcp/app-tool-contract";

const MAX_SIDE = 4096;

type RenderOptions = { width: number; height: number; from: [number, number, number, number]; to: [number, number, number, number]; format: "png" | "jpeg" };

const DEFAULTS: RenderOptions = { width: 1024, height: 1024, from: [255, 255, 255, 0], to: [0, 0, 0, 255], format: "png" };

function readSide(value: unknown, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_SIDE) {
    throw new Error(`${name} must be an integer between 1 and ${MAX_SIDE}.`);
  }
  return value;
}

/** "#rgb", "#rrggbb" or "#rrggbbaa" → [r, g, b, a]. */
function readColor(value: unknown, name: string, fallback: RenderOptions["from"]): RenderOptions["from"] {
  if (value === undefined) return fallback;
  const match = typeof value === "string" ? value.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i) : null;
  if (!match) throw new Error(`${name} must be a hex color like "#ff8800" or "#ff880080".`);
  let hex = match[1];
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
  if (hex.length === 6) hex += "ff";
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), n(6)];
}

function readFormat(value: unknown, fallback: RenderOptions["format"]): RenderOptions["format"] {
  if (value === undefined) return fallback;
  if (value === "png" || value === "jpeg") return value;
  throw new Error('format must be "png" or "jpeg".');
}

function readOptions(args: Record<string, unknown>, base: Partial<RenderOptions> = {}): RenderOptions {
  const merged = { ...DEFAULTS, ...base };
  return {
    width: readSide(args.width, "width", merged.width),
    height: readSide(args.height, "height", merged.height),
    from: readColor(args.from, "from", merged.from),
    to: readColor(args.to, "to", merged.to),
    format: readFormat(args.format, merged.format),
  };
}

/** Pure CPU renderer: replace with the port of the app's output. */
export function renderImage({ width, height, from, to }: RenderOptions): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const t = height === 1 ? 0 : y / (height - 1);
    const pixel = from.map((start, channel) => Math.round(start + (to[channel] - start) * t));
    for (let x = 0; x < width; x += 1) data.set(pixel, (y * width + x) * 4);
  }
  return { width, height, data };
}

const colorSchema = { type: "string", pattern: "^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$" };

const render: AppTool = {
  name: "render",
  title: "Render",
  description: "Renders the app's output as an image (PNG keeps transparency). Optional preset: the name of a saved preset; explicit arguments override it.",
  inputSchema: {
    type: "object",
    properties: {
      width: { type: "integer", minimum: 1, maximum: MAX_SIDE },
      height: { type: "integer", minimum: 1, maximum: MAX_SIDE },
      from: { ...colorSchema, description: "Top color, hex with optional alpha." },
      to: { ...colorSchema, description: "Bottom color, hex with optional alpha." },
      format: { type: "string", enum: ["png", "jpeg"] },
      preset: { type: "string" },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true },
  async run(args, context) {
    const preset = typeof args.preset === "string" ? await context.presets.get(args.preset) : null;
    if (typeof args.preset === "string" && !preset) throw new Error(`There's no preset named "${args.preset}".`);
    const options = readOptions(args, preset ? readOptions(preset) : {});
    // context.mode is "async" when the agent passed async: true (background job, context.budgetMs up to
    // 15 min): render at full quality there, and call context.progress(fraction) in long loops.
    const image = renderImage(options);
    context.progress(1);
    return {
      content: [
        { type: "image", image, format: options.format },
        { type: "text", text: `Rendered ${image.width}×${image.height} ${options.format.toUpperCase()}.` },
      ],
    };
  },
};

export const tools: AppTool[] = [render];

export const presets: AppPresets = {
  description: 'A preset stores render arguments (size, colors, format); render accepts preset: "<name>".',
  argumentsSchema: {
    type: "object",
    properties: { width: render.inputSchema.properties.width, height: render.inputSchema.properties.height, from: colorSchema, to: colorSchema, format: { type: "string", enum: ["png", "jpeg"] } },
    additionalProperties: false,
  },
  normalize({ arguments: args }) {
    const { width, height, from, to, format } = readOptions(args ?? {});
    const hex = (c: RenderOptions["from"]) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    return { width, height, from: hex(from), to: hex(to), format };
  },
};
