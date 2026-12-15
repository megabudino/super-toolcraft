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

  try {
    return await encodeSquareWebp(Buffer.from(await file.arrayBuffer()), WORKSPACE_ICON_SIZE);
  } catch {
    throw new WorkspaceIconError("This file isn't a readable image.");
  }
}

/** Decodes any image the canvas can read and re-encodes it as a size×size WebP (center crop). Throws if unreadable. */
export async function encodeSquareWebp(bytes: Buffer, size: number): Promise<Buffer> {
  const image = await loadImage(bytes);
  if (!image.width || !image.height) throw new Error("empty image");
  const side = Math.min(image.width, image.height);
  const canvas = createCanvas(size, size);
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
  return canvas.toBuffer("image/webp", 90);
}

/** Versioned URL of a workspace image, or null when the workspace has none. */
export function workspaceIconUrl(slug: string, updatedAt: Date | null): string | null {
  return updatedAt ? `/w/${slug}/icon?v=${updatedAt.getTime()}` : null;
}
