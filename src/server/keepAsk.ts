import { inArray } from 'drizzle-orm';
import { assets } from '@/db/schema';
import type { DbHandle } from './db';
import { getViewableAssetOrThrow, resolveAssetViewer } from './assets';

/** The most drawings one "keep these too?" asks about (a card pack is 10, a calendar 12). */
export const KEEP_ASK_MAX = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "Keep this drawing too?" after add to basket (founder, 3 Dec 2026): which of these drawings to ask about.
 * Only ones this person could actually keep — their own draft (this browser holds its upload claim) or a
 * drawing already filed under them — that aren't kept yet and aren't held by the safety checks. Every read
 * goes through the authz gate first (src/authz via getViewableAssetOrThrow); the answer is ids only.
 */
export async function drawingsToAskAbout(db: DbHandle, accountId: string | null, uploadClaims: string[], assetIds: unknown): Promise<string[]> {
  if (!Array.isArray(assetIds)) return [];
  const ids = [...new Set(assetIds.filter((x): x is string => typeof x === 'string' && UUID.test(x)))].slice(0, KEEP_ASK_MAX);
  if (!ids.length) return [];
  const rows = await db.select().from(assets).where(inArray(assets.id, ids));
  const out: string[] = [];
  for (const id of ids) {
    const row = rows.find((r) => r.id === id);
    if (!row || row.keptInHome) continue;
    if (row.moderationStatus === 'BLOCKED' || row.moderationStatus === 'FLAGGED') continue;
    try {
      await getViewableAssetOrThrow(db, id, await resolveAssetViewer(db, id, accountId, uploadClaims));
    } catch {
      continue;
    }
    const mine = row.ephemeralClaimId ? uploadClaims.includes(row.ephemeralClaimId) : !!accountId && row.controllerAccountId === accountId;
    if (mine) out.push(id);
  }
  return out;
}
