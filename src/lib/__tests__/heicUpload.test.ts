import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { looksLikeHeicUpload } from '@/lib/store';

const heic = readFileSync(path.join(__dirname, '..', '..', 'storage', '__tests__', 'fixtures', 'tiny.heic'));
const asDataUrl = (b: Buffer, type: string) => `data:${type};base64,${b.toString('base64')}`;

describe('the browser spots an iPhone photo (HEIC) before it uploads', () => {
  it('by name or type', () => {
    expect(looksLikeHeicUpload('data:image/jpeg;base64,AAAA', 'IMG_8706.HEIC')).toBe(true);
    expect(looksLikeHeicUpload('data:image/heic;base64,AAAA', 'photo')).toBe(true);
    expect(looksLikeHeicUpload('data:image/heif;base64,AAAA', 'photo')).toBe(true);
  });

  it('by the file’s own brand — Windows often gives a .heic no type, and a renamed one keeps it', () => {
    expect(looksLikeHeicUpload(asDataUrl(heic, 'application/octet-stream'), 'drawing.jpg')).toBe(true);
    expect(looksLikeHeicUpload(asDataUrl(heic, ''), 'drawing')).toBe(true);
  });

  it('never mistakes an ordinary picture for one', () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    expect(looksLikeHeicUpload(asDataUrl(png, 'image/png'), 'drawing.png')).toBe(false);
    expect(looksLikeHeicUpload('data:image/jpeg;base64,/9j/4AAQSkZJRg==', 'snap.jpg')).toBe(false);
    expect(looksLikeHeicUpload('not a data url', 'x')).toBe(false);
  });
});
