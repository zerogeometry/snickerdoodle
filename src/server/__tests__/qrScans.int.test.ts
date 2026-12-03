import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '@/db/schema';
import { qrScans } from '@/db/schema';
import { recordQrScan } from '@/server/qrScans';
import type { DbHandle } from '@/server/db';

const DB = process.env.DATABASE_URL;
// days long gone, so the test never touches a real count
const DAYS = ['2001-06-30', '2001-07-01', '2001-12-31'];

describe.skipIf(!DB)('card QR scans — a daily total per code, nothing about the person (integration)', () => {
  let client: ReturnType<typeof postgres>;
  let db: DbHandle;
  const clear = () => db.delete(qrScans).where(inArray(qrScans.day, DAYS));
  const total = async (day: string) => (await db.select().from(qrScans).where(and(eq(qrScans.day, day), eq(qrScans.code, 'card'))))[0]?.scans ?? 0;

  beforeAll(async () => {
    client = postgres(DB!, { prepare: false });
    db = drizzle(client, { schema });
    await clear();
  });
  afterAll(async () => {
    await clear();
    await client.end();
  });

  it('each scan adds one to the day’s total — and the row holds only the day, the code and the count', async () => {
    const at = new Date('2001-12-31T12:00:00Z');
    await Promise.all(Array.from({ length: 5 }, () => recordQrScan(db, 'card', at)));
    expect(await total('2001-12-31')).toBe(5);
    const [row] = await db.select().from(qrScans).where(eq(qrScans.day, '2001-12-31'));
    expect(Object.keys(row!).sort()).toEqual(['code', 'day', 'scans']);
  });

  it('days are London days: 23:30 UTC in summer is already tomorrow', async () => {
    await recordQrScan(db, 'card', new Date('2001-06-30T22:30:00Z')); // 23:30 BST, 30 June
    await recordQrScan(db, 'card', new Date('2001-06-30T23:30:00Z')); // 00:30 BST, 1 July
    expect(await total('2001-06-30')).toBe(1);
    expect(await total('2001-07-01')).toBe(1);
  });
});
