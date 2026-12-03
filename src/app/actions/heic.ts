'use server';

import sharp from 'sharp';
import { getDb } from '@/db/client';
import { clientIp, LIMITS, rateLimit } from '@/server/rateLimit';
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_PIXELS } from '@/storage';
import { decodeHeic, isHevcHeif } from '@/storage/heic';

/** The longest edge handed back — the same cap the browser puts on every upload (src/lib/store.ts). */
const MAX_EDGE = 4500;

export type HeicConvertResult = { ok: true; dataUrl: string } | { ok: false; tooMany?: boolean };

/**
 * An iPhone photo (HEIC) the browser can't open — Chrome, Edge and Firefox on a computer can't — turned
 * into a JPEG it can, so the instant previews and the Studio work on it like any other picture
 * (3 Dec 2026). Our own server, in-region; the picture is decoded in memory and sent straight back:
 * nothing is stored, logged or screened here — the JPEG then takes the normal upload road, with every
 * safety check. Only an HEVC HEIF is decoded; anything else is refused unread.
 */
export async function convertHeic(formData: FormData): Promise<HeicConvertResult> {
  const file = formData.get('image');
  if (!(file instanceof File) || file.size === 0 || file.size > MAX_UPLOAD_BYTES) return { ok: false };
  if (!(await rateLimit(getDb(), { ...LIMITS.heicConvertPerIp, caller: await clientIp() })).ok) return { ok: false, tooMany: true };
  const buffer = Buffer.from(await file.arrayBuffer());
  try {
    const meta = await sharp(buffer, { failOn: 'none' }).metadata(); // header only
    if (!isHevcHeif(meta) || !meta.width || !meta.height || meta.width * meta.height > MAX_UPLOAD_PIXELS) return { ok: false };
    const jpeg = await (await decodeHeic(buffer))
      .removeAlpha()
      .resize(MAX_EDGE, MAX_EDGE, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 92 })
      .toBuffer();
    return { ok: true, dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}` };
  } catch {
    return { ok: false };
  }
}
