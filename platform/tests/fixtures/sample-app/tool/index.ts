// Test fixture: a minimal app tool, bundled by scripts/build-all.mjs in tests/mcp.test.ts.
import type { AppTool } from "../../../../lib/mcp/app-tool-contract";

const invertColors: AppTool = {
  name: "invert_colors",
  title: "Invert colors",
  description: "Inverts the RGB channels of an image and keeps its alpha.",
  inputSchema: {
    type: "object",
    properties: { image: { type: "string" }, format: { type: "string", enum: ["png", "jpeg"] } },
    required: ["image"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  async run(args, context) {
    const format = args.format ?? "png";
    if (format !== "png" && format !== "jpeg") throw new Error('format must be "png" or "jpeg".');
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
