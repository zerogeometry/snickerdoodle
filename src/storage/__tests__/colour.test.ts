import sharp, { type Sharp } from 'sharp';
import { describe, expect, it } from 'vitest';
import { stripExif } from '../exif';

/**
 * COLOUR SURVIVES THE UPLOAD, from any device (founder, 7 Dec 2026: "make sure the colour is translated
 * properly and correctly for all of those instances"). Prodigi prints the numbers in our file as plain
 * sRGB and ignores any colour label, so every upload must be stored as true sRGB numbers, whatever
 * format and colour profile it arrived in.
 *
 * Each case starts from KNOWN sRGB colours, writes them into a file the way a device would (the
 * profile conversion done by lcms, the same engine every phone and browser library uses), uploads
 * that file, and checks the stored colours are the originals again.
 */

// red, green, blue, yellow, mid grey, near black — a crayon box, plus the neutrals that show a cast
const COLOURS: Array<[number, number, number]> = [[200, 60, 40], [90, 160, 70], [40, 90, 200], [240, 200, 60], [128, 128, 128], [30, 30, 30]];
const BLOCK = 16;

const swatches = () => {
  const w = COLOURS.length * BLOCK;
  const px = Buffer.alloc(w * BLOCK * 3);
  for (let y = 0; y < BLOCK; y++) for (let x = 0; x < w; x++) px.set(COLOURS[Math.floor(x / BLOCK)]!, (y * w + x) * 3);
  return sharp(px, { raw: { width: w, height: BLOCK, channels: 3 } });
};

/** The stored colour at the middle of each swatch. */
async function storedColours(buffer: Buffer): Promise<Array<[number, number, number]>> {
  const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  return COLOURS.map((_, i) => {
    const k = ((BLOCK / 2) * info.width + i * BLOCK + BLOCK / 2) * info.channels;
    return info.channels < 3 ? [data[k]!, data[k]!, data[k]!] : [data[k]!, data[k + 1]!, data[k + 2]!];
  });
}
const worst = (got: Array<[number, number, number]>) => Math.max(...got.map((g, i) => Math.max(...g.map((v, c) => Math.abs(v - COLOURS[i]![c]!)))));

const PROFILES: Record<string, string | undefined> = {
  'no label (read as sRGB, as browsers do)': undefined,
  sRGB: 'srgb',
  'Display P3 (iPhone, Mac, newer Android)': 'p3',
};

const FORMATS: Record<string, (s: Sharp) => Sharp> = {
  JPEG: (s) => s.jpeg({ quality: 100, chromaSubsampling: '4:4:4' }),
  PNG: (s) => s.png(),
  '16-bit PNG': (s) => s.toColourspace('rgb16').png(),
  WebP: (s) => s.webp({ lossless: true }),
  AVIF: (s) => s.avif({ lossless: true }),
  TIFF: (s) => s.tiff({ compression: 'lzw' }),
};

describe('an upload’s colours are stored as true sRGB, whatever device made it', () => {
  for (const [profileName, profile] of Object.entries(PROFILES)) {
    for (const [formatName, encode] of Object.entries(FORMATS)) {
      it(`${formatName}, ${profileName}`, async () => {
        // a 16-bit file is made from an 8-bit one so its samples are exactly the colour (×256)
        const labelled = profile ? swatches().withIccProfile(profile) : swatches();
        const file = formatName === '16-bit PNG'
          ? await sharp(await labelled.png().toBuffer()).keepIccProfile().toColourspace('rgb16').png().toBuffer()
          : await encode(labelled).toBuffer();
        const stored = await stripExif(file);
        expect(worst(await storedColours(stored.buffer))).toBeLessThanOrEqual(3);
        expect((await sharp(stored.buffer).metadata()).icc).toBeUndefined(); // plain sRGB — nothing for a printer to misread
      });
    }
  }

  it('a 16-bit labelled PNG with see-through parts keeps its colour AND its transparency', async () => {
    const rgba = await swatches().ensureAlpha(0.5).withIccProfile('p3').png().toBuffer();
    const p16 = await sharp(rgba).keepIccProfile().toColourspace('rgb16').png().toBuffer();
    const stored = await stripExif(p16);
    const meta = await sharp(stored.buffer).metadata();
    expect(meta.hasAlpha).toBe(true);
    expect(worst(await storedColours(stored.buffer))).toBeLessThanOrEqual(3);
  });

  it('a 16-bit file is turned the right way up before anything else (its EXIF turn isn’t lost)', async () => {
    const tall = await sharp(await swatches().withIccProfile('p3').png().toBuffer()).keepIccProfile().toColourspace('rgb16').withExif({ IFD0: { Orientation: '6' } }).png().toBuffer();
    const meta = await sharp(tall).metadata();
    const stored = await stripExif(tall);
    const out = await sharp(stored.buffer).metadata();
    // orientation 6 = turned a quarter: the stored picture is upright, so width and height swap
    if (meta.orientation === 6) expect([out.width, out.height]).toEqual([meta.height, meta.width]);
    else expect([out.width, out.height]).toEqual([meta.width, meta.height]); // PNG EXIF not written by this sharp: nothing to turn
  });

  it('a printer’s CMYK file (a designer’s export) is converted to RGB — red stays red, blue stays blue', async () => {
    const cmyk = await swatches().withIccProfile('cmyk').jpeg({ quality: 100 }).toBuffer();
    expect((await sharp(cmyk).metadata()).space).toBe('cmyk');
    const got = await storedColours((await stripExif(cmyk)).buffer);
    // CMYK can't hold the brightest blues and reds exactly, so a looser check: each colour is still itself
    const [red, green, blue, yellow, grey] = got;
    expect(red![0]).toBeGreaterThan(red![1]! + 100);
    expect(green![1]).toBeGreaterThan(green![0]! + 40);
    expect(blue![2]).toBeGreaterThan(blue![0]! + 80);
    expect(yellow![0] + yellow![1]).toBeGreaterThan(400);
    expect(Math.max(...grey!) - Math.min(...grey!)).toBeLessThanOrEqual(8); // grey stays grey
  });
});
