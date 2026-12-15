// Test fixture: a minimal app tool, bundled by scripts/build-all.mjs in tests/mcp.test.ts.
import type { AppPresets, AppTool } from "../../../../lib/mcp/app-tool-contract";

function readFormat(value: unknown): "png" | "jpeg" {
  if (value === "png" || value === "jpeg") return value;
  throw new Error('format must be "png" or "jpeg".');
}

const invertColors: AppTool = {
  name: "invert_colors",
  title: "Invert colors",
  description: "Inverts the RGB channels of an image and keeps its alpha.",
  inputSchema: {
    type: "object",
    properties: { image: { type: "string" }, format: { type: "string", enum: ["png", "jpeg"] }, preset: { type: "string" } },
    required: ["image"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  async run(args, context) {
    const preset = typeof args.preset === "string" ? await context.presets.get(args.preset) : null;
    if (typeof args.preset === "string" && !preset) throw new Error(`There's no preset named "${args.preset}".`);
    const format = readFormat(args.format ?? preset?.format ?? "png");
    const image = await context.loadImage(args.image);
    const data = new Uint8ClampedArray(image.data);
    for (let index = 0; index < data.length; index += 4) {
      data[index] = 255 - data[index];
      data[index + 1] = 255 - data[index + 1];
      data[index + 2] = 255 - data[index + 2];
    }
    return {
      content: [
        { type: "image", image: { width: image.width, height: image.height, data }, format },
        { type: "text", text: `Inverted ${image.width}×${image.height}.` },
      ],
    };
  },
};

export const tools: AppTool[] = [invertColors];

export const presets: AppPresets = {
  description: "A preset stores the output format; invert_colors accepts preset: \"<name>\".",
  argumentsSchema: { type: "object", properties: { format: { type: "string", enum: ["png", "jpeg"] } }, additionalProperties: false },
  normalize({ arguments: args, appSettings }) {
    const settings = (appSettings as { values?: Record<string, unknown> } | undefined)?.values ?? {};
    const fromSettings = settings["export.image.format"] === "jpg" ? "jpeg" : settings["export.image.format"];
    return { format: readFormat(args?.format ?? fromSettings ?? "png") };
  },
};
