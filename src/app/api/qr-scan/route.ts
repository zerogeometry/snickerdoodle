import { getDb } from '@/db/client';
import { isQrCode, recordQrScan } from '@/server/qrScans';
import { clientIp, LIMITS, rateLimit } from '@/server/rateLimit';

export const dynamic = 'force-dynamic';

/**
 * A printed QR code was scanned (src/server/qrScans.ts): the landing page sends `{ code }` once, then tidies the
 * address so a refresh doesn't count again. Adds one to the day's total — nothing about the person is kept. Always
 * answers 204 (an unknown code, too many from one device, or a database hiccup is simply not counted), so it can
 * never get in the way of the page.
 */
export async function POST(req: Request): Promise<Response> {
  const done = new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  try {
    const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
    if (!isQrCode(body?.code)) return done;
    const db = getDb();
    if (!(await rateLimit(db, { ...LIMITS.qrScanPerIp, caller: await clientIp() })).ok) return done;
    await recordQrScan(db, body.code);
  } catch (e) {
    console.warn('[qr-scan] not counted:', (e as Error).message);
  }
  return done;
}
