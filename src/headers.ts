import { readExif, type ImageLocation } from "./exif.js";
export type { ImageLocation } from "./exif.js";

/**
 * What a sphere file's own bytes say before it is decoded: its format by
 * signature, its pixel size from the header, and any EXIF orientation. The
 * loader checks these against the manifest's declarations (§2) so a decode
 * reservation rests on the header, not on an untrusted number, and so no
 * embedded rotation is applied on top of the manifest's image pose.
 */

export type ImageKind = "image/jpeg" | "image/png";

export interface ImageHeader {
  kind: ImageKind;
  width: number;
  height: number;
  /** EXIF orientation 1–8, or null when the file carries none. */
  orientation: number | null;
  /** Present only when requested and both coordinates are valid. */
  location?: ImageLocation;
}

/** An observed size disagreement, never a classification inferred from a message. */
export class ImageDimensionMismatch extends Error {
  readonly actual: Readonly<{ width: number; height: number }>;
  readonly expected: Readonly<{ width: number; height: number }>;
  readonly observation: "header" | "decoded";
  constructor(actual: { width: number; height: number }, expected: { width: number; height: number }, observation: "header" | "decoded") {
    super(observation === "decoded"
      ? `Decoded image is ${actual.width}×${actual.height}, declared ${expected.width}×${expected.height}.`
      : `is ${actual.width}×${actual.height} pixels, declared ${expected.width}×${expected.height}`);
    this.observation = observation;
    this.name = "ImageDimensionMismatch";
    this.actual = Object.freeze({ width: actual.width, height: actual.height });
    this.expected = Object.freeze({ width: expected.width, height: expected.height });
  }
}

/** Follows typed causes/cleanup aggregates only; representation policy stays with the caller. */
export function imageDimensionMismatch(error: unknown): ImageDimensionMismatch | null {
  const seen = new Set<unknown>();
  const pending: unknown[] = [error];
  while (pending.length) {
    const current = pending.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    if (current instanceof ImageDimensionMismatch) return current;
    if (current instanceof AggregateError) pending.push(...current.errors);
    if (current instanceof Error && current.cause !== undefined) pending.push(current.cause);
  }
  return null;
}

export function sniffImageKind(bytes: Uint8Array): ImageKind | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && png.every((value, index) => bytes[index] === value)) return "image/png";
  return null;
}

export interface ImageHeaderOptions {
  includeLocation?: boolean;
  /** For a decoder that applies EXIF once. Return the displayed dimensions and identity orientation. */
  applyOrientation?: boolean;
}

function jpegHeader(bytes: Uint8Array, includeLocation: boolean): ImageHeader | null {
  let orientation: number | null = null, location: ImageLocation | undefined;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) { at += 1; continue; }
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    const body = at + 4;
    if (length < 2 || at + 2 + length > bytes.length) return null;
    if (marker === 0xe1 && length >= 8 && String.fromCharCode(...bytes.subarray(body, body + 6)) === "Exif\0\0") {
      const exif = readExif(bytes, body + 6, at + 2 + length, includeLocation);
      orientation = exif.orientation ?? orientation;
      location ??= exif.location;
    }
    // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7) return null;
      return { kind: "image/jpeg", height: (bytes[body + 1] << 8) | bytes[body + 2], width: (bytes[body + 3] << 8) | bytes[body + 4], orientation, ...(location ? { location } : {}) };
    }
    if (marker === 0xda) return null;
    at += 2 + length;
  }
  return null;
}

function pngHeader(bytes: Uint8Array, includeLocation: boolean): ImageHeader | null {
  if (bytes.length < 33 || String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR") return null;
  const u32 = (at: number) => bytes[at] * 0x1000000 + ((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]);
  if (u32(8) !== 13) return null;
  let orientation: number | null = null, location: ImageLocation | undefined;
  // An eXIf chunk may carry an orientation too.
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = u32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    // Never allocate or inspect a chunk beyond the bytes actually received.
    if (length > bytes.length - at - 12) return null;
    if (type === "eXIf") {
      const exif = readExif(bytes, at + 8, at + 8 + length, includeLocation);
      orientation = exif.orientation ?? orientation;
      location ??= exif.location;
    }
    if (type === "IDAT" || type === "IEND") break;
    at += 12 + length;
  }
  return { kind: "image/png", width: u32(16), height: u32(20), orientation, ...(location ? { location } : {}) };
}

/** The header of a JPEG or PNG, or null when the bytes are neither or are cut short. */
export function readImageHeader(bytes: Uint8Array, options: ImageHeaderOptions = {}): ImageHeader | null {
  const kind = sniffImageKind(bytes);
  const header = kind === "image/jpeg" ? jpegHeader(bytes, !!options.includeLocation)
    : kind === "image/png" ? pngHeader(bytes, !!options.includeLocation) : null;
  const turn = header?.orientation;
  if (!header || !options.applyOrientation || !turn || turn < 2 || turn > 8) return header;
  return { ...header, orientation: 1, ...(turn >= 5 ? { width: header.height, height: header.width } : {}) };
}

/**
 * Why a file cannot stand for what the manifest declares, or null when it
 * can: its signature and MIME type, its header size, and no orientation
 * other than 1, since preparation applies orientation once and the manifest's
 * pose governs every representation.
 */
export function checkImage(bytes: Uint8Array, declared: { mimeType: ImageKind; width: number; height: number }, contentType: string | null): string | null {
  return checkImageHeader(readImageHeader(bytes), declared, contentType);
}

/** Same declaration checks when the common service already inspected these bytes. */
export function checkImageHeader(header: ImageHeader | null, declared: { mimeType: ImageKind; width: number; height: number }, contentType: string | null): string | null {
  if (!header) return `is not a readable JPEG or PNG (declared ${declared.mimeType})`;
  if (header.kind !== declared.mimeType) return `is a ${header.kind} file, declared ${declared.mimeType}`;
  const served = contentType?.split(";")[0].trim().toLowerCase() ?? "";
  if (served.startsWith("image/") && served !== header.kind) return `was served as ${served} but is a ${header.kind} file`;
  if (header.width !== declared.width || header.height !== declared.height) {
    return `is ${header.width}×${header.height} pixels, declared ${declared.width}×${declared.height}`;
  }
  if (header.orientation !== null && header.orientation !== 1) {
    return `carries EXIF orientation ${header.orientation}; prepare it with scripts/prepare-panorama.mjs, which applies orientation once`;
  }
  return null;
}

/** Same retained diagnostics, with a typed size observation only for otherwise valid headers. */
export function imageHeaderError(header: ImageHeader | null, declared: { mimeType: ImageKind; width: number; height: number }, contentType: string | null): Error | null {
  const problem = checkImageHeader(header, declared, contentType);
  if (!problem) return null;
  const served = contentType?.split(";")[0].trim().toLowerCase() ?? "";
  if (header && Number.isSafeInteger(header.width) && Number.isSafeInteger(header.height) && header.width > 0 && header.height > 0
      && header.kind === declared.mimeType && (!served.startsWith("image/") || served === header.kind)
      && (header.orientation === null || header.orientation === 1)
      && (header.width !== declared.width || header.height !== declared.height)) {
    return new ImageDimensionMismatch(header, declared, "header");
  }
  return new Error(problem);
}
