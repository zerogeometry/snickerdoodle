import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '@/db/schema';
import { assets } from '@/db/schema';
import { cleanupDemoFamilies, seedDemoFamilies, type SeededIds } from '@/db/seed';
import { drawingsToAskAbout, KEEP_ASK_MAX } from '@/server/keepAsk';
import { keepUpload } from '@/server/keepsakes';
import type { DbHandle } from '@/server/db';

const DB = process.env.DATABASE_URL;

/**
 * "keep this drawing too?" after add to basket (founder, 3 Dec 2026): who is asked about what. Only drawings the
 * asker could keep — their own draft (claim held) or one filed under them — not kept yet, not held for review.
 * Ownership + visibility, so it ships with tests (CLAUDE.md).
 */
describe.skipIf(!DB)('keep question — which drawings to ask about (integration)', () => {
  let client: ReturnType<typeof postgres>;
  let db: DbHandle;
  let ids: SeededIds;
  const made: string[] = [];

  beforeAll(async () => {
    client = postgres(DB!, { prepare: false });
    db = drizzle(client, { schema });
    ids = await seedDemoFamilies(db);
  });
  afterAll(async () => {
    if (ids) {
      if (made.length) await db.delete(assets).where(inArray(assets.id, made));
      await cleanupDemoFamilies(db, ids);
    }
    await client.end();
  });

  async function draft(moderationStatus: 'CLEAR' | 'PENDING' | 'FLAGGED' | 'BLOCKED' = 'CLEAR') {
    const assetId = randomUUID(), claimId = randomUUID();
    made.push(assetId);
    await db.insert(assets).values({
      id: assetId, familyId: null, kind: 'DRAWING', uploaderAccountId: null, controllerAccountId: null, ephemeralClaimId: claimId,
      visibility: 'FAMILY', moderationStatus, keptInHome: false, purgeAfter: new Date(Date.now() + 30 * 86_400_000), termsAcceptedAt: new Date(), termsVersion: 'test-v1',
    });
    return { assetId, claimId };
  }
  async function filed(controller: string, kept = false) {
    const assetId = randomUUID();
    made.push(assetId);
    await db.insert(assets).values({
      id: assetId, familyId: ids.hartleyId, kind: 'DRAWING', uploaderAccountId: controller, controllerAccountId: controller,
      visibility: 'FAMILY', moderationStatus: 'CLEAR', keptInHome: kept, purgeAfter: kept ? null : new Date(Date.now() + 30 * 86_400_000),
    });
    return assetId;
  }

  it('asks about your own draft — signed in or not — but never someone else’s', async () => {
    const mine = await draft(), theirs = await draft();
    expect(await drawingsToAskAbout(db, null, [mine.claimId], [mine.assetId, theirs.assetId])).toEqual([mine.assetId]);
    expect(await drawingsToAskAbout(db, ids.samId, [mine.claimId], [mine.assetId, theirs.assetId])).toEqual([mine.assetId]);
    expect(await drawingsToAskAbout(db, ids.samId, [], [theirs.assetId])).toEqual([]);
  });

  it('a drawing still being checked can be asked about; one held for review or blocked never is', async () => {
    const pending = await draft('PENDING'), flagged = await draft('FLAGGED'), blocked = await draft('BLOCKED');
    const claims = [pending.claimId, flagged.claimId, blocked.claimId];
    expect(await drawingsToAskAbout(db, ids.samId, claims, [pending.assetId, flagged.assetId, blocked.assetId])).toEqual([pending.assetId]);
  });

  it('asks about a drawing filed under you but not kept; never one already kept, or filed under someone else', async () => {
    const notKept = await filed(ids.samId), kept = await filed(ids.samId, true), jos = await filed(ids.joId);
    expect(await drawingsToAskAbout(db, ids.samId, [], [notKept, kept, jos])).toEqual([notKept]);
    expect(await drawingsToAskAbout(db, ids.rosieId, [], [notKept])).toEqual([]); // a grandparent can see it, but it isn't theirs
    expect(await drawingsToAskAbout(db, null, [], [notKept])).toEqual([]);
  });

  it('once kept, it isn’t asked about again', async () => {
    const d = await draft();
    expect(await keepUpload(db, { id: ids.samId, name: 'Sam' }, [d.claimId], d.assetId)).toBe(true);
    expect(await drawingsToAskAbout(db, ids.samId, [], [d.assetId])).toEqual([]);
    const [row] = await db.select().from(assets).where(eq(assets.id, d.assetId));
    expect([row!.keptInHome, row!.controllerAccountId, row!.visibility]).toEqual([true, ids.samId, 'FAMILY']); // private by default
  });

  it('ignores junk, repeats, and anything past the limit', async () => {
    const ds = await Promise.all(Array.from({ length: KEEP_ASK_MAX + 2 }, () => draft()));
    const claims = ds.map((d) => d.claimId);
    const asked = await drawingsToAskAbout(db, null, claims, ['nope', 42, ds[0]!.assetId, ds[0]!.assetId, ...ds.map((d) => d.assetId)]);
    expect(asked).toHaveLength(KEEP_ASK_MAX);
    expect(new Set(asked).size).toBe(KEEP_ASK_MAX);
    expect(await drawingsToAskAbout(db, null, claims, 'not a list')).toEqual([]);
  });
});
