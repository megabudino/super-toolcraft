import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { createCanvas, ImageData, loadImage } from "@napi-rs/canvas";

import type { RgbaImage } from "./app-tool-contract";

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_PIXELS = 40_000_000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

export class ImageInputError extends Error {}

/** Private, loopback, link-local, CGNAT, multicast and reserved ranges: never fetched (SSRF). */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || b === 0)) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicAddress(mapped[1]);
    if (lower === "::" || lower === "::1") return false;
    if (/^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || lower.startsWith("ff")) return false;
    if (lower.startsWith("64:ff9b:") || lower.startsWith("2001:db8")) return false;
    return true;
  }
  return false;
}

async function assertPublicHost(url: URL): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((entry) => entry.address);
  if (addresses.length === 0) throw new ImageInputError(`Could not resolve ${url.hostname}.`);
  if (!addresses.every(isPublicAddress)) throw new ImageInputError("Image URLs must point to a public host.");
}

async function readLimited(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_IMAGE_BYTES) throw new ImageInputError(`The image is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_IMAGE_BYTES) {
      await reader.cancel();
      throw new ImageInputError(`The image is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Downloads an image from a public https URL, re-checking the host on every redirect. */
export async function fetchImageBytes(input: string, signal?: AbortSignal): Promise<Buffer> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new ImageInputError("Invalid image URL.");
  }
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (url.protocol !== "https:") throw new ImageInputError("Image URLs must use https.");
    if (url.username || url.password) throw new ImageInputError("Image URLs can't contain credentials.");
    await assertPublicHost(url);
    const response = await fetch(url, { redirect: "manual", signal: combined, headers: { Accept: "image/*" } }).catch((error: unknown) => {
      throw new ImageInputError(`Could not download the image: ${(error as Error).message}`);
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new ImageInputError("The image URL redirected without a location.");
      url = new URL(location, url);
      continue;
    }
    if (!response.ok) throw new ImageInputError(`Downloading the image failed with HTTP ${response.status}.`);
    return readLimited(response);
  }
  throw new ImageInputError("Too many redirects while downloading the image.");
}

/** Accepts `data:image/...;base64,...` or bare base64. */
export function decodeBase64Image(input: string): Buffer {
  const match = input.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  if (match && !match[2]) throw new ImageInputError("Data URIs must be base64 encoded.");
  const payload = (match ? match[3] : input).replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(payload)) throw new ImageInputError("The image must be an https URL, a data URI or base64.");
  if (payload.length * 0.75 > MAX_IMAGE_BYTES) throw new ImageInputError(`The image is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
  return Buffer.from(payload, "base64");
}

export async function decodeImage(bytes: Buffer, maxPixels = DEFAULT_MAX_PIXELS): Promise<RgbaImage> {
  if (bytes.length === 0) throw new ImageInputError("The image is empty.");
  const image = await loadImage(bytes).catch(() => {
    throw new ImageInputError("The file isn't a supported image (PNG, JPEG, WebP, GIF, AVIF).");
  });
  const { width, height } = image;
  if (!width || !height) throw new ImageInputError("The image has no pixels.");
  if (width * height > maxPixels) throw new ImageInputError(`The image is too large (${width}×${height}); the limit is ${maxPixels} pixels.`);
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, width, height);
  return { width, height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
}

export async function loadImageInput(input: unknown, options: { maxPixels?: number; signal?: AbortSignal } = {}): Promise<RgbaImage> {
  if (typeof input !== "string" || !input.trim()) throw new ImageInputError("Provide the image as an https URL, a data URI or base64.");
  const value = input.trim();
  const bytes = /^https?:\/\//i.test(value) ? await fetchImageBytes(value, options.signal) : decodeBase64Image(value);
  return decodeImage(bytes, options.maxPixels);
}

export async function encodeImage(image: RgbaImage, format: "png" | "jpeg" = "png", quality = 90): Promise<{ data: string; mimeType: string }> {
  if (image.data.length !== image.width * image.height * 4) throw new Error("Tool returned an image with a wrong buffer size.");
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  const buffer = format === "jpeg" ? await canvas.encode("jpeg", quality) : await canvas.encode("png");
  return { data: buffer.toString("base64"), mimeType: format === "jpeg" ? "image/jpeg" : "image/png" };
}
