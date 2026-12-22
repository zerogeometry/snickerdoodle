import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inArray, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '@/db/schema';
import { orders } from '@/db/schema';
import { cleanupDemoFamilies, seedDemoFamilies, type SeededIds } from '@/db/seed';
import type { DbHandle } from '@/server/db';
import { GUEST_ANSWER_WINDOW_MS, setHeardFrom } from '@/server/heardFrom';

const DB = process.env.DATABASE_URL;

/** "how did you hear about us?" (src/server/heardFrom.ts): the buyer answers for their own paid order, once. */
describe.skipIf(!DB)('how did you hear about us (integration)', () => {
  let client: ReturnType<typeof postgres>;
  let db: DbHandle;
  let ids: SeededIds;
  const made: string[] = [];
  const now = new Date();
  const base = 900000 + Math.floor(Math.random() * 90000);
  let n = 0;

  const order = async (o: { accountId?: string | null; paidAt?: Date | null }) => {
    const ref = `SNK-${base + ++n}`;
    const [row] = await db
      .insert(orders)
      .values({ ref, status: o.paidAt === null ? 'PENDING' : 'PAID', subtotalPence: 100, deliveryPence: 0, totalPence: 100, accountId: o.accountId ?? null, paidAt: o.paidAt === undefined ? now : o.paidAt })
      .returning({ id: orders.id });
    made.push(row!.id);
    return ref;
  };
  const answer = async (ref: string) => (await db.select({ h: orders.heardFrom }).from(orders).where(eq(orders.ref, ref)))[0]?.h ?? null;

  beforeAll(async () => {
    client = postgres(DB!, { prepare: false });
    db = drizzle(client, { schema });
    ids = await seedDemoFamilies(db);
  }, 120_000);

  afterAll(async () => {
    if (made.length) await db.delete(orders).where(inArray(orders.id, made));
    if (ids) await cleanupDemoFamilies(db, ids);
    await client.end();
  });

  it('a signed-in buyer answers for their own paid order — once', async () => {
    const ref = await order({ accountId: ids.samId });
    expect(await setHeardFrom(db, ids.samId, ref, 'instagram', now)).toEqual({ ok: true });
    expect(await answer(ref)).toBe('instagram');
    expect(await setHeardFrom(db, ids.samId, ref, 'tiktok', now)).toEqual({ ok: false });
    expect(await answer(ref)).toBe('instagram');
  });

  it('never for someone else’s order, signed in or not', async () => {
    const ref = await order({ accountId: ids.samId });
    expect(await setHeardFrom(db, ids.joId, ref, 'friend', now)).toEqual({ ok: false });
    expect(await setHeardFrom(db, null, ref, 'friend', now)).toEqual({ ok: false });
    expect(await answer(ref)).toBeNull();
  });

  it('a guest order: within a day of paying only', async () => {
    const fresh = await order({ accountId: null });
    expect(await setHeardFrom(db, null, fresh, 'card', now)).toEqual({ ok: true });
    const old = await order({ accountId: null, paidAt: new Date(now.getTime() - GUEST_ANSWER_WINDOW_MS - 60_000) });
    expect(await setHeardFrom(db, null, old, 'card', now)).toEqual({ ok: false });
    expect(await answer(old)).toBeNull();
  });

  it('not before it’s paid, not an answer off the list, not a made-up ref', async () => {
    const unpaid = await order({ accountId: ids.samId, paidAt: null });
    expect(await setHeardFrom(db, ids.samId, unpaid, 'friend', now)).toEqual({ ok: false });
    const ref = await order({ accountId: ids.samId });
    expect(await setHeardFrom(db, ids.samId, ref, 'a billboard', now)).toEqual({ ok: false });
    expect(await setHeardFrom(db, ids.samId, ref, 42, now)).toEqual({ ok: false });
    expect(await setHeardFrom(db, ids.samId, "SNK-1' or 1=1", 'friend', now)).toEqual({ ok: false });
    expect(await answer(ref)).toBeNull();
  });
});
