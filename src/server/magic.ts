import { createHash } from 'node:crypto';
import { and, eq, gte } from 'drizzle-orm';
import sharp from 'sharp';
import { assets, mlOperations, storageObjects } from '@/db/schema';
import { runImageOp } from '@/ml/client';
import { derivativeKey, getObjectBytes, getS3, putObject } from '@/storage';
import { retireEdit } from './derivativeVersions';
import { cropToSheet } from '@/ml/sheetCrop';
import type { ViewerContext } from '@/authz';
import type { DbHandle } from './db';
import { getEditableAssetOrThrow, getViewableAssetOrThrow } from './assets';

const PER_CREATION = Number(process.env.ML_BUDGET_PER_CREATION ?? 20);
const PER_ACCOUNT_30D = Number(process.env.ML_BUDGET_PER_ACCOUNT ?? 500);
const MS_30D = 30 * 86_400_000;

/** Per-creation and per-account budget caps on the self-hosted image ops. The
 * per-account cap applies only to a signed-in account; a guest op is bounded by
 * the per-creation cap alone (keyed on the asset). */
export async function assertMlBudget(db: DbHandle, accountId: string | null, assetId: string): Promise<void> {
  const perAsset = await db.select({ id: mlOperations.id }).from(mlOperations).where(eq(mlOperations.assetId, assetId));
  if (perAsset.length >= PER_CREATION) throw new Error('ml budget exceeded for this creation');
  if (accountId === null) return; // guest: per-creation cap only
  const since = new Date(Date.now() - MS_30D);
  const perAccount = await db
    .select({ id: mlOperations.id })
    .from(mlOperations)
    .where(and(eq(mlOperations.accountId, accountId), gte(mlOperations.createdAt, since)));
  if (perAccount.length >= PER_ACCOUNT_30D) throw new Error('ml budget exceeded for this account');
}

export interface MagicResult {
  objectId: string;
  key: string;
}

/**
 * "Remove background" magic edit: authz-gated + budget-capped, runs the
 * self-hosted op on the asset's ORIGINAL (single image, no EXIF), stores the
 * cutout as a DERIVATIVE, and records the op against the budget. The original is
 * never touched.
 */
export async function removeBackgroundForAsset(
  db: DbHandle,
  viewer: ViewerContext,
  assetId: string,
  opts: { keepEnclosedPaper?: boolean } = {},
): Promise<MagicResult> {
  await getEditableAssetOrThrow(db, assetId, viewer); // ← the EDIT gate (controller / CONTRIBUTE, or the draft's claim holder — 07-B2)
  await assertMlBudget(db, viewer.accountId, assetId);

  // the WORKING copy: the table-trimmed drawing when there is one, else the original
  const srcBuf = await workingBytes(db, assetId);
  const res = await runImageOp({ kind: 'BG_REMOVE', keepEnclosedPaper: opts.keepEnclosedPaper }, srcBuf); // self-hosted; one image; PNG, no EXIF

  // HONESTY GATE: if the edit didn't meaningfully change anything (no clean background
  // found) or would erase essentially the whole image (border == subject), fail here —
  // BEFORE storing a "cutout" or spending budget — so the UI never claims a fake success.
  const removed = res.removedFraction ?? 0;
  // (a fine-line drawing on a large sheet can be ~99% paper — only "nothing left" is a failure)
  if (removed < 0.02 || removed > 0.999) throw new Error('no-clean-background');

  const { objectId, key } = await storeCutout(db, assetId, res.buffer, res.sha256);
  await db.insert(mlOperations).values({ accountId: viewer.accountId, op: 'BG_REMOVE', assetId });
  return { objectId, key };
}

/**
 * "Put the background back" on the drawing IN PROGRESS (founder, 29 Oct — an old cut-out came back in a
 * later edit): the lifted copy is DELETED, not just hidden in the browser, so it can't resurface in a
 * later edit or a keepsake copy. Only for a drawing that isn't a keepsake yet (a keepsake's edits are
 * copies of their own), and only when `sourceObjectId` IS its cut-out (a Studio design stays a saved
 * edit). Same gate as lifting it. Returns whether anything was deleted.
 */
export async function putBackgroundBack(db: DbHandle, viewer: ViewerContext, assetId: string, sourceObjectId: string): Promise<boolean> {
  await getEditableAssetOrThrow(db, assetId, viewer); // ← the EDIT gate (07-B2)
  const [a] = await db.select({ kept: assets.keptInHome }).from(assets).where(eq(assets.id, assetId));
  if (!a || a.kept) return false;
  const key = derivativeKey(assetId, 'cutout');
  const [cut] = await db.select({ id: storageObjects.id }).from(storageObjects).where(and(eq(storageObjects.key, key), eq(storageObjects.assetId, assetId)));
  if (!cut || cut.id !== sourceObjectId) return false;
  await retireEdit(db, assetId, 'cutout'); // set aside, not deleted: a basket line may still show it
  return true;
}

/** Store a new version of an asset's CUTOUT derivative and return its storage object. The cut-out it replaces is set
 * aside, never overwritten (src/server/derivativeVersions.ts) — a basket line or order using it keeps it. */
async function storeCutout(db: DbHandle, assetId: string, buffer: Buffer, sha256: string): Promise<{ objectId: string; key: string }> {
  const key = derivativeKey(assetId, 'cutout');
  const { bucket } = getS3();
  const [existing] = await db.select({ id: storageObjects.id, sha256: storageObjects.sha256 }).from(storageObjects).where(eq(storageObjects.key, key));
  if (existing?.sha256 === sha256) return { objectId: existing.id, key }; // the very same cut-out: nothing to version
  if (existing) await retireEdit(db, assetId, 'cutout');
  await putObject(key, buffer, 'image/png');
  const [row] = await db
    .insert(storageObjects)
    .values({ assetId, objectClass: 'DERIVATIVE', bucket, key, contentType: 'image/png', byteSize: buffer.byteLength, sha256, exifStripped: true, writeOnce: false })
    .returning();
  return { objectId: row!.id, key };
}

/** Longest side of the editing copy the touch-up tool works on (and of the masks it sends back). */
export const TOUCHUP_EDGE = 1600;

/**
 * The drawing every edit works from: the TABLE-TRIMMED copy when the upload was trimmed (the parent
 * hasn't undone it), else the untouched original. One rule for every edit, so a cut-out, a touch-up and
 * the Studio all line up pixel for pixel — and the table can't come back through an edit.
 */
export async function workingBytes(db: DbHandle, assetId: string): Promise<Buffer> {
  const trimmed = await trimmedObject(db, assetId);
  if (trimmed) return getObjectBytes(trimmed.key);
  const [orig] = await db
    .select()
    .from(storageObjects)
    .where(and(eq(storageObjects.assetId, assetId), eq(storageObjects.objectClass, 'ORIGINAL')));
  if (!orig) throw new Error('no original to edit');
  return getObjectBytes(orig.key);
}

async function trimmedObject(db: DbHandle, assetId: string): Promise<{ id: string; key: string } | null> {
  const key = derivativeKey(assetId, 'trimmed');
  const [row] = await db.select({ id: storageObjects.id }).from(storageObjects).where(eq(storageObjects.key, key));
  return row ? { id: row.id, key } : null;
}

/**
 * TRIM THE TABLE at upload (founder, 26 Oct): when the photo shows the sheet lying on a table, store a
 * copy cropped (and squared up) to the sheet — a DERIVATIVE under the asset, so retention and deletion
 * cover it; the original is never touched (kept, private) but no longer used — once the table's gone, it's
 * gone for good (founder, 26 Oct). Only when it's sure (src/ml/sheetCrop.ts); null otherwise.
 * Called by the upload action for the asset it has just ingested — the same request that wrote it.
 */
export async function trimTableOnUpload(db: DbHandle, assetId: string, original?: Buffer): Promise<{ objectId: string; buffer: Buffer } | null> {
  const [orig] = await db
    .select()
    .from(storageObjects)
    .where(and(eq(storageObjects.assetId, assetId), eq(storageObjects.objectClass, 'ORIGINAL')));
  if (!orig) return null;
  // (the upload's own bytes when the caller has them in hand — no round trip to storage)
  const crop = await cropToSheet(original ?? (await getObjectBytes(orig.key)));
  if (!crop) return null;
  const key = derivativeKey(assetId, 'trimmed');
  await putObject(key, crop.buffer, 'image/jpeg');
  const { bucket } = getS3();
  const sha256 = createHash('sha256').update(crop.buffer).digest('hex');
  const [row] = await db
    .insert(storageObjects)
    .values({ assetId, objectClass: 'DERIVATIVE', bucket, key, contentType: 'image/jpeg', byteSize: crop.buffer.byteLength, sha256, exifStripped: true, writeOnce: false })
    .onConflictDoUpdate({ target: storageObjects.key, set: { byteSize: crop.buffer.byteLength, sha256, contentType: 'image/jpeg' } })
    .returning({ id: storageObjects.id });
  return { objectId: row!.id, buffer: crop.buffer };
}


async function cutoutBytes(db: DbHandle, assetId: string): Promise<Buffer | null> {
  const key = derivativeKey(assetId, 'cutout');
  const [row] = await db.select({ id: storageObjects.id }).from(storageObjects).where(eq(storageObjects.key, key));
  return row ? getObjectBytes(key) : null;
}

/**
 * The touch-up tool's starting point: the current cutout's transparency as a greyscale PNG at the
 * editing size (white = kept). Null when there's no cutout yet (the tool starts fully kept).
 */
export async function cutoutAlphaForAsset(db: DbHandle, viewer: ViewerContext, assetId: string): Promise<Buffer | null> {
  await getViewableAssetOrThrow(db, assetId, viewer); // ← the gate
  const cut = await cutoutBytes(db, assetId);
  if (!cut) return null;
  return sharp(cut)
    .ensureAlpha()
    .extractChannel(3)
    .resize(TOUCHUP_EDGE, TOUCHUP_EDGE, { fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer();
}

/**
 * Save the parent's touch-up: a greyscale MASK (white = keep, black = gone, greys = soft) at the
 * editing size. It's scaled to the original and becomes the cutout's transparency; colour comes
 * from the auto cutout where it kept ink (its un-mixed colours) and from the original elsewhere
 * (so "restore" brings back exactly what was there). The original is never touched.
 */
export async function applyCutoutMask(db: DbHandle, viewer: ViewerContext, assetId: string, maskPng: Buffer): Promise<MagicResult> {
  await getEditableAssetOrThrow(db, assetId, viewer); // ← the EDIT gate (07-B2)
  const orig = sharp(await workingBytes(db, assetId)).rotate();
  const { data: rgb, info } = await orig.clone().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;

  const mm = await sharp(maskPng).metadata();
  if (!mm.width || !mm.height || Math.max(mm.width, mm.height) > TOUCHUP_EDGE * 1.05) throw new Error('bad-mask');
  if (Math.abs(mm.width / mm.height - W / H) > 0.02 * (W / H)) throw new Error('bad-mask');
  const alpha = await sharp(maskPng).removeAlpha().greyscale().resize(W, H, { fit: 'fill', kernel: 'cubic' }).raw().toBuffer();

  const cut = await cutoutBytes(db, assetId);
  const cutRaw = cut ? await sharp(cut).ensureAlpha().resize(W, H, { fit: 'fill' }).raw().toBuffer() : null;

  const out = Buffer.alloc(W * H * 4);
  for (let k = 0; k < W * H; k++) {
    const i = k * 3, o = k * 4;
    let r = rgb[i]!, g = rgb[i + 1]!, b = rgb[i + 2]!;
    if (cutRaw) {
      const ca = cutRaw[o + 3]! / 255;
      if (ca > 0) {
        r = Math.round(r * (1 - ca) + cutRaw[o]! * ca);
        g = Math.round(g * (1 - ca) + cutRaw[o + 1]! * ca);
        b = Math.round(b * (1 - ca) + cutRaw[o + 2]! * ca);
      }
    }
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = alpha[k]!;
  }
  const png = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
  return storeCutout(db, assetId, png, createHash('sha256').update(png).digest('hex'));
}
