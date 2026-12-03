import { readFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const limit = vi.hoisted(() => ({ ok: true }));
vi.mock('@/db/client', () => ({ getDb: () => ({}) }));
vi.mock('@/server/rateLimit', () => ({
  LIMITS: { heicConvertPerIp: { bucket: 'heic:ip', limit: 60, windowSec: 3600 } },
  clientIp: async () => '203.0.113.9',
  rateLimit: async () => ({ ok: limit.ok }),
}));

import { convertHeic } from '../heic';

const heic = readFileSync(path.join(__dirname, '..', '..', '..', 'storage', '__tests__', 'fixtures', 'tiny.heic'));
const form = (b: Buffer, name = 'IMG_0001.heic') => {
  const fd = new FormData();
  fd.append('image', new File([new Uint8Array(b)], name));
  return fd;
};

describe('convertHeic — an iPhone photo turned into a JPEG the browser can show', () => {
  beforeEach(() => {
    limit.ok = true;
  });

  it('hands back a JPEG of the same picture, no EXIF/GPS', async () => {
    const res = await convertHeic(form(heic));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
    const jpeg = Buffer.from(res.dataUrl.split(',')[1]!, 'base64');
    const meta = await sharp(jpeg).metadata();
    expect([meta.format, meta.width, meta.height, !!meta.exif]).toEqual(['jpeg', 120, 80, false]);
  });

  it('decodes nothing but a HEIC: anything else is refused unread', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).png().toBuffer();
    expect(await convertHeic(form(png, 'x.heic'))).toEqual({ ok: false });
    expect(await convertHeic(form(Buffer.from('nope')))).toEqual({ ok: false });
    expect(await convertHeic(new FormData())).toEqual({ ok: false });
  });

  it('is rate limited per device', async () => {
    limit.ok = false;
    expect(await convertHeic(form(heic))).toEqual({ ok: false, tooMany: true });
  });
});
