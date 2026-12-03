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
 * The first picture in a HEIC, as a sharp pipeline over its decoded pixels (RGBA). The caller has
 * already checked the header's pixel count against the upload cap — a decode is only ever started
 * for a picture we'd accept.
 */
export async function decodeHeic(input: Buffer): Promise<Sharp> {
  const { default: decode } = await import('heic-decode');
  const { width, height, data } = await decode({ buffer: input });
  return sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } });
}
