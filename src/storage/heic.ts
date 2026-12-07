import { crc32, deflateSync } from 'node:zlib';
import sharp, { type Metadata, type Sharp } from 'sharp';

/**
 * iPhone photos (HEIC). Apple saves photos as HEIF pictures compressed with HEVC, and neither sharp's
 * prebuilt image library (it reads only the AVIF kind of HEIF) nor Chrome/Edge/Firefox on a computer
 * can decode those — a family sending a .heic straight off their phone got "that didn't work"
 * (3 Dec 2026). Decoded here, on our own server, in-region, with libheif compiled to WebAssembly:
 * no third party ever sees the picture, and nothing is stored by the decode itself.
 *
 * libheif applies the photo's own rotation/mirror marks while decoding, so the pixels come out the
 * right way up, and only pixels come out — no EXIF/GPS survives the trip.
 */

/** sharp reads a HEIC's header fine (format "heif", compression "hevc") — it's the pixels it can't. */
export function isHevcHeif(meta: { format?: Metadata['format']; compression?: Metadata['compression'] }): boolean {
  return meta.format === 'heif' && meta.compression === 'hevc';
}

/** A quick look at the bytes: is this an HEVC HEIF (an iPhone photo)? Header only, never a decode. */
export async function looksLikeHeic(input: Buffer): Promise<boolean> {
  try {
    return isHevcHeif(await sharp(input, { failOn: 'none' }).metadata());
  } catch {
    return false;
  }
}

/**
 * The first picture in a HEIC, as a sharp pipeline over its decoded pixels (RGBA), carrying the photo's
 * own colour profile — so whatever the caller writes next comes out in ordinary (sRGB) colour. The
 * caller has already checked the header's pixel count against the upload cap — a decode is only ever
 * started for a picture we'd accept.
 *
 * COLOUR (7 Dec 2026): an iPhone shoots in WIDE colour (Display P3). The decoder hands back the
 * photo's colour NUMBERS but drops the label that says they're P3 — and P3 numbers read as ordinary
 * colour look paler and flatter. A mug ordered from a .heic (iPhone → Drive → a computer) printed
 * washed out. So the label goes back on (the photo's own ICC profile, or Display P3 when the photo
 * names P3 by number), and sharp converts to sRGB on the way out, as it does for every other upload.
 */
export async function decodeHeic(input: Buffer): Promise<Sharp> {
  const [{ default: decode }, profile] = await Promise.all([import('heic-decode'), heicColourProfile(input)]);
  const { width, height, data } = await decode({ buffer: input });
  const pixels = sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } });
  if (!profile) return pixels; // ordinary colour already
  // sharp can't label raw pixels with a profile, so: a quick, uncompressed PNG with the profile in it
  const png = await pixels.png({ compressionLevel: 0, adaptiveFiltering: false }).toBuffer();
  return sharp(withIccChunk(png, profile));
}

/** The colour profile a HEIC's pixels are in, when it isn't plain sRGB: its own ICC profile, else
 * Display P3 if its colour box names P3 by number (nclx primaries 12). Null = ordinary colour. */
export async function heicColourProfile(input: Buffer): Promise<Buffer | null> {
  const meta = await sharp(input, { failOn: 'none' }).metadata().catch(() => null);
  if (meta?.icc?.length) return meta.icc;
  return nclxPrimaries(input) === NCLX_DISPLAY_P3 ? displayP3Profile() : null;
}

/** ISO/IEC 23091-2 colour primaries 12 = SMPTE EG 432-1, i.e. Display P3 (what an iPhone shoots in). */
const NCLX_DISPLAY_P3 = 12;

/** The colour primaries a HEIF's `colr`/`nclx` box names, read from its `meta` box. Null if none. */
export function nclxPrimaries(input: Buffer): number | null {
  // walk the top-level boxes to the `meta` box (the colour box lives in there, never in the pixel data)
  let at = 0;
  while (at + 8 <= input.length) {
    let size = input.readUInt32BE(at);
    const type = input.toString('latin1', at + 4, at + 8);
    if (size === 1 && at + 16 <= input.length) size = Number(input.readBigUInt64BE(at + 8));
    else if (size === 0) size = input.length - at;
    if (size < 8) return null;
    if (type === 'meta') {
      const meta = input.subarray(at, Math.min(input.length, at + size));
      const i = meta.indexOf('colrnclx', 0, 'latin1');
      return i >= 4 && i + 10 <= meta.length ? meta.readUInt16BE(i + 8) : null;
    }
    at += size;
  }
  return null;
}

let p3: Promise<Buffer> | undefined;
/** sharp's own Display P3 profile, read once. */
function displayP3Profile(): Promise<Buffer> {
  p3 ??= sharp({ create: { width: 1, height: 1, channels: 3, background: '#808080' } })
    .withIccProfile('p3')
    .png()
    .toBuffer()
    .then(async (b) => (await sharp(b).metadata()).icc!);
  return p3;
}

/** The PNG with an `iCCP` chunk (the colour profile) straight after its header. */
function withIccChunk(png: Buffer, icc: Buffer): Buffer {
  const IHDR_END = 8 + 25; // signature, then IHDR: length + type + 13 bytes + crc
  const body = Buffer.concat([Buffer.from('ICC Profile\0\0', 'latin1'), deflateSync(icc)]); // name, NUL, method 0
  const type = Buffer.from('iCCP', 'latin1');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, body])));
  return Buffer.concat([png.subarray(0, IHDR_END), len, type, body, crc, png.subarray(IHDR_END)]);
}
