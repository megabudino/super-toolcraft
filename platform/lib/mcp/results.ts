import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { AppToolContent } from "./app-tool-contract";
import { fileUrl, readFileById, saveFile } from "./files";
import { encodeImage } from "./images";

/** A tool result as persisted (sync calls and jobs): text plus references to saved files, no pixels. */
export type StoredItem = { type: "text"; text: string } | { type: "file"; id: string; mimeType: string; width: number; height: number; expiresAt: string };

export async function storeContent(userId: string, content: AppToolContent[]): Promise<StoredItem[]> {
  const items: StoredItem[] = [];
  for (const item of content) {
    if (item.type === "text") items.push({ type: "text", text: item.text });
    else if (item.type === "json") items.push({ type: "text", text: JSON.stringify(item.value, null, 2) });
    else {
      const { data, mimeType } = await encodeImage(item.image, item.format, item.quality);
      const saved = await saveFile(userId, Buffer.from(data, "base64"), mimeType);
      items.push({ type: "file", id: saved.id, mimeType, width: item.image.width, height: item.image.height, expiresAt: saved.expiresAt.toISOString() });
    }
  }
  return items;
}

/**
 * MCP content for stored items. Each image becomes three blocks: the inline image (clients that
 * show it), a resource_link and a text line with the download URL (clients that save files).
 */
export async function renderContent(items: StoredItem[], origin: string): Promise<CallToolResult["content"]> {
  const out: CallToolResult["content"] = [];
  let index = 0;
  for (const item of items) {
    if (item.type === "text") {
      out.push({ type: "text", text: item.text });
      continue;
    }
    index++;
    const url = fileUrl(origin, item.id, item.mimeType);
    const file = await readFileById(item.id);
    if (file) out.push({ type: "image", data: file.data.toString("base64"), mimeType: item.mimeType });
    const name = `image-${index}.${url.split(".").pop()}`;
    out.push({ type: "resource_link", uri: url, name, mimeType: item.mimeType, description: `${item.width}×${item.height}, download link valid until ${item.expiresAt}` });
    out.push({
      type: "text",
      text: file
        ? `Download ${item.width}×${item.height} ${item.mimeType}: ${url} (no login needed, expires ${item.expiresAt}). Save it with: curl -fsSL -o ${name} "${url}"`
        : `The image ${url} has expired.`,
    });
  }
  return out;
}
