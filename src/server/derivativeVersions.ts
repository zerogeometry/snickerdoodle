import { eq } from 'drizzle-orm';
import { storageObjects } from '@/db/schema';
import { deleteObjectConfirmed, derivativeKey, getObjectBytes, putObject } from '@/storage';
import type { DbHandle } from './db';

export type EditKind = 'cutout' | 'design';

/** Where a set-aside version of an edit lives: under the asset's own prefix (so deleting the drawing deletes it
 * too), named by its storage row, so it's unique and never reused. */
export const retiredKey = (assetId: string, kind: EditKind, objectId: string) => derivativeKey(assetId, `${kind}-${objectId}`);

/** Is this storage key the asset's current edit of `kind`, or a set-aside version of it? */
export const isEditKey = (assetId: string, kind: EditKind, key: string) => key === derivativeKey(assetId, kind) || key.startsWith(`${derivativeKey(assetId, kind)}-`);

/**
 * An edit is never changed under something that uses it (founder, 4 Dec 2026: re-editing a drawing for another
 * product changed the mug already in the basket). Before the current cut-out / Studio design is replaced or
 * removed, it's SET ASIDE: its bytes move to their own key and its storage row — the same id a basket line, a
 * gift link or an order points at — follows them. So whatever was added keeps showing and printing exactly what
 * was chosen, and the next edit starts a new version under the usual name. Returns the set-aside row's id (or
 * null if there was nothing to set aside).
 */
export async function retireEdit(db: DbHandle, assetId: string, kind: EditKind): Promise<string | null> {
  const key = derivativeKey(assetId, kind);
  const [row] = await db.select().from(storageObjects).where(eq(storageObjects.key, key));
  if (!row) return null;
  const moved = retiredKey(assetId, kind, row.id);
  await putObject(moved, await getObjectBytes(key), row.contentType ?? 'image/png');
  await db.update(storageObjects).set({ key: moved }).where(eq(storageObjects.id, row.id));
  await deleteObjectConfirmed(key);
  return row.id;
}
