import { createCanvas, loadImage } from "@napi-rs/canvas";

export const WORKSPACE_ICON_SIZE = 256;
/** Uploads are already downscaled in the browser; this only stops oversized requests. */
export const WORKSPACE_ICON_MAX_BYTES = 2 * 1024 * 1024;

const ACCEPTED = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);

export class WorkspaceIconError extends Error {}

/**
 * Decodes an uploaded image and re-encodes it as a square WebP (center crop). Re-encoding means
 * only pixels are stored: no SVG, metadata or anything else from the original file.
 */
export async function normalizeWorkspaceIcon(file: { type: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }): Promise<Buffer> {
  if (!ACCEPTED.has(file.type)) throw new WorkspaceIconError("Use a PNG, JPEG, WebP, GIF or AVIF image.");
  if (file.size > WORKSPACE_ICON_MAX_BYTES) throw new WorkspaceIconError("The image is too large (max 2 MB).");

  let image: Awaited<ReturnType<typeof loadImage>>;
  try {
    image = await loadImage(Buffer.from(await file.arrayBuffer()));
  } catch {
    throw new WorkspaceIconError("This file isn't a readable image.");
  }
  if (!image.width || !image.height) throw new WorkspaceIconError("This file isn't a readable image.");

  const side = Math.min(image.width, image.height);
  const canvas = createCanvas(WORKSPACE_ICON_SIZE, WORKSPACE_ICON_SIZE);
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, WORKSPACE_ICON_SIZE, WORKSPACE_ICON_SIZE);
  return canvas.toBuffer("image/webp", 90);
}

/** Versioned URL of a workspace image, or null when the workspace has none. */
export function workspaceIconUrl(slug: string, updatedAt: Date | null): string | null {
  return updatedAt ? `/w/${slug}/icon?v=${updatedAt.getTime()}` : null;
}
