import { createHash } from 'node:crypto';
import sharp, { type OutputInfo } from 'sharp';
import { decodeHeic, isHevcHeif } from './heic';

export interface SanitisedImage {
  buffer: Buffer;
  contentType: string;
  byteSize: number;
  sha256: string;
}

const FORMAT_TO_MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  tiff: 'image/tiff',
};

/**
 * Strip ALL metadata (EXIF, GPS, IPTC, XMP) from an uploaded image before it is
 * ever stored — a child-safety control (CLAUDE.md: "Strip EXIF/GPS on ingest").
 *
 * sharp re-encodes and, crucially, copies NO metadata unless explicitly asked —
 * so the output carries no location or device data. `.rotate()` first bakes in
 * the EXIF orientation so the picture still looks right after the orientation tag
 * is dropped. The re-encoded bytes become the stored "original".
 */
/** The most pixels an upload may decode to (≈ a 48MP phone photo, with room). The 25MB byte cap
 * alone doesn't bound memory: a tiny, highly compressed file can declare 30000×30000 pixels and
 * take gigabytes to decode (a "decompression bomb") — refused before any pixel is decoded. The
 * browser already shrinks uploads to 4500px, so only a hand-crafted request ever meets this. */
export const MAX_UPLOAD_PIXELS = 50_000_000;
export class ImageTooLargeError extends Error {
  constructor() {
    super('image too large');
    this.name = 'ImageTooLargeError';
  }
}

export async function stripExif(input: Buffer): Promise<SanitisedImage> {
  // header only — no decode (sharp itself refuses headers past ~268MP; anything over OUR cap too)
  const meta = await sharp(input, { failOn: 'none' }).metadata().catch(() => {
    throw new ImageTooLargeError();
  });
  if (!meta.width || !meta.height || meta.width * meta.height > MAX_UPLOAD_PIXELS) throw new ImageTooLargeError();
  // An iPhone photo (HEIC) is decoded by our own libheif (src/storage/heic.ts — sharp can't) and kept as
  // a JPEG: it's a photo, opaque, and a 20MP PNG would be ten times the bytes for nothing.
  if (isHevcHeif(meta)) return sanitised(await (await decodeHeic(input)).removeAlpha().jpeg({ quality: 92 }).toBuffer({ resolveWithObject: true }));
  const rotated = sharp(await eightBitIfLabelled(input, meta), { failOn: 'none', limitInputPixels: MAX_UPLOAD_PIXELS }).rotate(); // no withMetadata() ⇒ metadata dropped
  // A format we don't store as itself (an SVG, which is flattened; an AVIF-coded HEIF; …) is re-encoded as PNG, so
  // the stored type always says what the bytes ARE (07-B17: an SVG was labelled octet-stream).
  const keepsFormat = !!meta.format && meta.format in FORMAT_TO_MIME;
  const pipeline = keepsFormat ? rotated : rotated.png();
  return sanitised(await pipeline.toBuffer({ resolveWithObject: true }));
}

/**
 * A 16-bit colour picture that carries a colour profile (some art apps, scanners and photo editors save
 * these) is read WRONGLY by the image library when it converts the profile — duller and shifted (a
 * red 200,60,40 came out 184,70,49; 7 Dec 2026). Converting from an 8-bit copy is exact, so: first
 * an 8-bit copy, turned the right way up, still in its own colour profile (no other metadata), and
 * the normal road converts that. Anything else passes through untouched.
 */
async function eightBitIfLabelled(input: Buffer, meta: { depth?: string; icc?: Buffer; channels?: number }): Promise<Buffer> {
  if (meta.depth !== 'ushort' || !meta.icc?.length || (meta.channels ?? 0) < 3) return input;
  return sharp(input, { failOn: 'none', limitInputPixels: MAX_UPLOAD_PIXELS })
    .rotate()
    .keepIccProfile()
    .toColourspace('srgb') // 8 bits a channel, numbers unchanged — the profile still says what they mean
    .png({ compressionLevel: 0, adaptiveFiltering: false })
    .toBuffer();
}

function sanitised({ data: buffer, info }: { data: Buffer; info: OutputInfo }): SanitisedImage {
  const contentType = FORMAT_TO_MIME[info.format] ?? 'image/png';
  return {
    buffer,
    contentType,
    byteSize: buffer.byteLength,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  };
}

/** True if the bytes still carry an EXIF block — used in tests to prove stripping. */
export async function hasExif(buffer: Buffer): Promise<boolean> {
  const meta = await sharp(buffer, { failOn: 'none' }).metadata();
  return Boolean(meta.exif);
}
