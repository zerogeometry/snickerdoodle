import { readFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { hasExif, stripExif } from '../exif';
import { decodeHeic, heicColourProfile, looksLikeHeic, nclxPrimaries } from '../heic';

// A tiny synthetic iPhone-style photo (HEVC HEIF, 120×80: red left half, blue right half) carrying a
// camera make and GPS position — brand-safe, made for this test.
const HEIC = readFileSync(path.join(__dirname, 'fixtures', 'tiny.heic'));

const pixel = async (img: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i]!, data[i + 1]!, data[i + 2]!] as [number, number, number];
};

describe('iPhone photos (HEIC) — 3 Dec 2026: a .heic upload was refused as "unreadable"', () => {
  it('the fixture really is the kind sharp alone can’t open', async () => {
    const meta = await sharp(HEIC).metadata();
    expect([meta.format, meta.compression]).toEqual(['heif', 'hevc']);
    expect(meta.exif).toBeTruthy(); // it carries a GPS block to be stripped
    await expect(sharp(HEIC).png().toBuffer()).rejects.toThrow();
  });

  it('is recognised from its header, and nothing else is', async () => {
    expect(await looksLikeHeic(HEIC)).toBe(true);
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).png().toBuffer();
    expect(await looksLikeHeic(png)).toBe(false);
    expect(await looksLikeHeic(Buffer.from('not a picture'))).toBe(false);
  });

  it('ingest reads it: stored as a JPEG, same size, the picture intact, no EXIF/GPS', async () => {
    const out = await stripExif(HEIC);
    expect(out.contentType).toBe('image/jpeg');
    const meta = await sharp(out.buffer).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 120, 80]);
    expect(await hasExif(out.buffer)).toBe(false);
    const [lr, , lb] = await pixel(out.buffer, 15, 40);
    const [rr, , rb] = await pixel(out.buffer, 105, 40);
    expect(lr).toBeGreaterThan(150); // red on the left
    expect(lb).toBeLessThan(90);
    expect(rb).toBeGreaterThan(150); // blue on the right
    expect(rr).toBeLessThan(90);
  });
});

// Three 64×16 photos made for these tests (pillow-heif), four blocks of the SAME colour numbers —
// red, green, blue, orange (240,140,20) — labelled three ways: Display P3 by an ICC profile (what an
// iPhone writes), Display P3 by number only (an nclx box, primaries 12), and plain sRGB (primaries 1).
const fixture = (name: string) => readFileSync(path.join(__dirname, 'fixtures', `${name}.heic`));
const ORANGE_X = 56;

describe('iPhone photos keep their colour — 7 Dec 2026: a mug from a .heic printed washed out', () => {
  it('reads how each photo names its colour', async () => {
    expect(nclxPrimaries(fixture('p3-nclx'))).toBe(12);
    expect(nclxPrimaries(fixture('srgb'))).toBe(1);
    expect(nclxPrimaries(Buffer.from('not a picture'))).toBeNull();
    expect((await heicColourProfile(fixture('p3-icc')))?.length).toBeGreaterThan(0);
    expect((await heicColourProfile(fixture('p3-nclx')))?.length).toBeGreaterThan(0);
    expect(await heicColourProfile(fixture('srgb'))).toBeNull();
    expect(await heicColourProfile(HEIC)).toBeNull();
  });

  it('a wide-colour (P3) photo is stored in true sRGB colour — richer than its raw numbers, never paler', async () => {
    for (const name of ['p3-icc', 'p3-nclx']) {
      const out = await stripExif(fixture(name));
      const [r, g, b] = await pixel(out.buffer, ORANGE_X, 8);
      // P3 (240,140,20) is a deeper orange than sRGB (240,140,20): about (255,134,0) in sRGB
      expect(r, name).toBeGreaterThanOrEqual(250);
      expect(g, name).toBeLessThan(140);
      expect(b, name).toBeLessThanOrEqual(8);
      expect((await sharp(out.buffer).metadata()).icc, name).toBeUndefined(); // stored as plain sRGB, no label needed
    }
  });

  it('an ordinary (sRGB) photo is left exactly as it was', async () => {
    const out = await stripExif(fixture('srgb'));
    const [r, g, b] = await pixel(out.buffer, ORANGE_X, 8);
    expect(Math.abs(r - 240) + Math.abs(g - 140) + Math.abs(b - 20)).toBeLessThanOrEqual(3);
  });

  it('the computer-browser conversion (decodeHeic → JPEG, as convertHeic does) gives the same true colour', async () => {
    const jpeg = await (await decodeHeic(fixture('p3-icc'))).removeAlpha().resize(4500, 4500, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
    const [r, , b] = await pixel(jpeg, ORANGE_X, 8);
    expect(r).toBeGreaterThanOrEqual(250);
    expect(b).toBeLessThanOrEqual(8);
    expect(await sharp(jpeg).metadata()).toMatchObject({ width: 64, height: 16 });
  });
});
