import { sql } from 'drizzle-orm';
import { qrScans } from '@/db/schema';
import type { DbHandle } from './db';
import { londonDay } from './admin/today';

import type { QrCode } from '@/lib/qrCodes';

export { isQrCode, QR_CODES, type QrCode } from '@/lib/qrCodes';

/** One more scan of `code` today (London). */
export async function recordQrScan(db: DbHandle, code: QrCode, now = new Date()): Promise<void> {
  await db
    .insert(qrScans)
    .values({ day: londonDay(now), code, scans: 1 })
    .onConflictDoUpdate({ target: [qrScans.day, qrScans.code], set: { scans: sql`${qrScans.scans} + 1` } });
}
