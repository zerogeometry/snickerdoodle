import { readFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { hasExif, stripExif } from '../exif';
import { looksLikeHeic } from '../heic';

// A tiny synthetic iPhone-style photo (HEVC HEIF, 120×80: red left half, blue right half) carrying a
// camera make and GPS position — brand-safe, made for this test.
const HEIC = readFileSync(path.join(__dirname, 'fixtures', 'tiny.heic'));

const pixel = async (img: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i]!, data[i + 1]!, data[i + 2]!];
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
