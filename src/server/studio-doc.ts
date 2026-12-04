import { retireEdit } from './derivativeVersions';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { assets, storageObjects } from '@/db/schema';
import type { ViewerContext } from '@/authz';
import { derivativeKey, getObjectBytes, getS3, putObject } from '@/storage';
import { getEditableAssetOrThrow, getViewableAssetOrThrow } from './assets';
import type { DbHandle } from './db';
import { applyCutoutMask, cutoutAlphaForAsset, workingBytes } from './magic';
import { cleanObjects, objectText, type StudioObject } from '@/lib/studio-objects';
import { renderStudioObjects } from './print/studioOverlay';
import { DESIGN_MAX_ENLARGE, type DesignPx } from './print/sourceDims';
import { cleanPlace, normAngle, placeIsIdentity, rotatedSize, type Placement } from '@/lib/studio-geometry';
import { containsAbusiveText } from './textSafety';
import { clearDesignModeration, moderateDesignAndRecord, type ModerationProviders } from './moderation';

/** Small designs are scaled up to this longest edge before added things are drawn, so text and
 * pen lines are crisp on big prints (the print path would upscale the picture anyway). */
const OVERLAY_EDGE = 3000;

/**
 * The Studio's non-destructive recipe (Studio spec §16 "always-recoverable original"). Geometry is
 * applied in a fixed order — ROTATE (any angle clockwise; the frame grows to fit) → FLIP
 * (horizontal, then vertical) → PLACE (the unlocked drawing's position / size / turn in the frame)
 * → CROP (a rectangle, 0–1 fractions of the frame) — identically here and in the browser
 * (src/lib/studio-geometry.ts), so what the parent sees is what prints.
 */
export interface StudioGeometry {
  /** Degrees clockwise, 0 ≤ r < 360, to a tenth of a degree. */
  rotate: number;
  flipH: boolean;
  flipV: boolean;
  crop: { x: number; y: number; w: number; h: number };
  /** Fill for the see-through parts (#rrggbb), or null = leave see-through. */
  background: string | null;
  /** The unlocked drawing's placement in the frame; null = as rotated into it. */
  place?: Placement | null;
}

export const IDENTITY_GEOMETRY: StudioGeometry = { rotate: 0, flipH: false, flipV: false, crop: { x: 0, y: 0, w: 1, h: 1 }, background: null, place: null };

/** Validate + clamp a client-sent geometry (never trust the client). */
export function cleanGeometry(raw: unknown): StudioGeometry {
  const g = (raw ?? {}) as Partial<StudioGeometry>;
  const rotate = typeof g.rotate === 'number' && Number.isFinite(g.rotate) ? normAngle(g.rotate) : 0;
  const c = g.crop ?? IDENTITY_GEOMETRY.crop;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  let x = Math.min(0.98, Math.max(0, num(c.x, 0)));
  let y = Math.min(0.98, Math.max(0, num(c.y, 0)));
  const w = Math.min(1 - x, Math.max(0.02, num(c.w, 1)));
  const h = Math.min(1 - y, Math.max(0.02, num(c.h, 1)));
  x = Math.min(x, 1 - w);
  y = Math.min(y, 1 - h);
  const background = typeof g.background === 'string' && /^#[0-9a-f]{6}$/i.test(g.background) ? g.background.toLowerCase() : null;
  return { rotate, flipH: g.flipH === true, flipV: g.flipV === true, crop: { x, y, w, h }, background, place: cleanPlace(g.place) };
}

export const isIdentity = (g: StudioGeometry) =>
  !g.background &&
  placeIsIdentity(g.place) &&
  g.rotate === 0 && !g.flipH && !g.flipV && g.crop.x <= 0.0005 && g.crop.y <= 0.0005 && g.crop.w >= 0.9995 && g.crop.h >= 0.9995;

/** Apply the recipe's geometry to an image (any size) — the server half of the shared contract. */
export async function applyGeometry(input: Buffer, g: StudioGeometry): Promise<{ buffer: Buffer; width: number; height: number }> {
  const src = await sharp(input).metadata();
  const [fw, fh] = rotatedSize(src.width!, src.height!, g.rotate);
  const W = Math.max(1, Math.round(fw)), H = Math.max(1, Math.round(fh));
  const clear = { r: 0, g: 0, b: 0, alpha: 0 };
  let buf = input;
  if (g.rotate) {
    buf = await sharp(input).ensureAlpha().rotate(g.rotate, { background: clear }).png().toBuffer();
    // a free turn's bounding box can land a pixel off the shared maths — pin it to the frame size
    const m = await sharp(buf).metadata();
    if (m.width !== W || m.height !== H) buf = await sharp(buf).resize(W, H, { fit: 'fill' }).png().toBuffer();
  }
  if (g.flipH) buf = await sharp(buf).flop().png().toBuffer();
  if (g.flipV) buf = await sharp(buf).flip().png().toBuffer();
  if (!placeIsIdentity(g.place)) buf = await placeInFrame(buf, W, H, g.place!);
  const left = Math.round(g.crop.x * W), top = Math.round(g.crop.y * H);
  const width = Math.max(1, Math.min(W - left, Math.round(g.crop.w * W)));
  const height = Math.max(1, Math.min(H - top, Math.round(g.crop.h * H)));
  const out = await sharp(buf).extract({ left, top, width, height }).png({ compressionLevel: 6 }).toBuffer();
  return { buffer: out, width, height };
}

/** The unlocked drawing, sized + turned about its centre and set at its place on a clear W×H frame. */
async function placeInFrame(drawing: Buffer, W: number, H: number, p: Placement): Promise<Buffer> {
  const clear = { r: 0, g: 0, b: 0, alpha: 0 };
  const sw = Math.max(1, Math.round(W * p.scale)), sh = Math.max(1, Math.round(H * p.scale));
  let layer = await sharp(drawing).ensureAlpha().resize(sw, sh, { fit: 'fill' }).png().toBuffer();
  if (p.angle) layer = await sharp(layer).rotate(p.angle, { background: clear }).png().toBuffer();
  const m = await sharp(layer).metadata();
  const lw = m.width!, lh = m.height!;
  const left = Math.round(p.x * W - lw / 2), top = Math.round(p.y * H - lh / 2);
  // only the part inside the frame
  const x0 = Math.max(0, left), y0 = Math.max(0, top), x1 = Math.min(W, left + lw), y1 = Math.min(H, top + lh);
  const frame = sharp({ create: { width: W, height: H, channels: 4, background: clear } });
  if (x1 <= x0 || y1 <= y0) return frame.png().toBuffer();
  const part = await sharp(layer).extract({ left: x0 - left, top: y0 - top, width: x1 - x0, height: y1 - y0 }).png().toBuffer();
  return frame.composite([{ input: part, left: x0, top: y0 }]).png().toBuffer();
}

async function bytesOf(db: DbHandle, assetId: string, which: 'ORIGINAL' | 'cutout'): Promise<Buffer | null> {
  if (which === 'ORIGINAL') {
    // the drawing the Studio edits: the table-trimmed copy when there is one (src/server/magic.ts)
    return workingBytes(db, assetId).catch(() => null);
  }
  const key = derivativeKey(assetId, 'cutout');
  const [o] = await db.select({ id: storageObjects.id }).from(storageObjects).where(eq(storageObjects.key, key));
  return o ? getObjectBytes(key) : null;
}

/** Reopen the Studio where the parent left it: the recipe + the current transparency mask. */
export async function studioStateForAsset(
  db: DbHandle,
  viewer: ViewerContext,
  assetId: string,
): Promise<{ geometry: StudioGeometry; objects: StudioObject[]; mask: Buffer | null }> {
  await getViewableAssetOrThrow(db, assetId, viewer); // ← the gate
  const [row] = await db.select({ doc: assets.studioDoc }).from(assets).where(eq(assets.id, assetId));
  const geometry = row?.doc ? cleanGeometry(row.doc) : IDENTITY_GEOMETRY;
  const objects = row?.doc ? cleanObjects((row.doc as { objects?: unknown }).objects) : [];
  return { geometry, objects, mask: await cutoutAlphaForAsset(db, viewer, assetId) };
}

/** Typed words that fail the abuse screen (user text is screened before it can print). */
export class StudioTextError extends Error {}

export interface StudioSaveResult {
  /** The design to render products from (null = the untouched original). */
  sourceObjectId: string | null;
  objectKey: string | null;
  /** The design's width/height, for auto-orienting product tiles. */
  aspect: number;
  /** A design's REAL pixel size (what print quality is judged on) — absent for the original / a cutout. */
  realPx?: { width: number; height: number };
}

/**
 * Save the Studio: the transparency mask (if the parent removed / erased / brought back anything)
 * becomes the cutout, then the geometry is applied to the cutout (or the original) at FULL
 * resolution and stored as the 'design' derivative products are made from. The original is never
 * changed; the recipe is stored so the Studio reopens exactly as it was left.
 */
export async function saveStudio(
  db: DbHandle,
  viewer: ViewerContext,
  assetId: string,
  input: { mask: Buffer | null; geometry: StudioGeometry; objects?: unknown; clearCutout?: boolean },
  deps: { moderation?: ModerationProviders } = {},
): Promise<StudioSaveResult> {
  const ref = await getEditableAssetOrThrow(db, assetId, viewer); // ← the EDIT gate: seeing it isn't enough (07-B2)
  const g = cleanGeometry(input.geometry);
  const objects = cleanObjects(input.objects);
  if (objectText(objects).some((t) => containsAbusiveText(t))) throw new StudioTextError('text not allowed');
  // earlier designs' real-size records survive this save (a set-aside design is still judged on its own size)
  const [priorRow] = await db.select({ doc: assets.studioDoc }).from(assets).where(eq(assets.id, assetId));
  const history = keepDesignPxHistory(priorRow?.doc, null);
  if (input.mask) await applyCutoutMask(db, viewer, assetId, input.mask);
  if (input.clearCutout) await dropDerivative(db, assetId, 'cutout');
  await db.update(assets).set({ studioDoc: { ...g, objects, designPxHistory: history } }).where(eq(assets.id, assetId));

  const cut = input.clearCutout ? null : await bytesOf(db, assetId, 'cutout');
  const source = cut ?? (await bytesOf(db, assetId, 'ORIGINAL'));
  if (!source) throw new Error('no original to edit');

  if (!cut && isIdentity(g) && objects.length === 0) {
    await dropDerivative(db, assetId, 'design'); // back to the plain original — no stale design left behind
    await clearDesignModeration(db, assetId);
    const meta = await sharp(source).rotate().metadata();
    return { sourceObjectId: null, objectKey: null, aspect: (meta.width ?? 1) / (meta.height ?? 1) };
  }
  if (cut && isIdentity(g) && objects.length === 0) {
    await dropDerivative(db, assetId, 'design'); // the cutout IS the design now
    await clearDesignModeration(db, assetId);
    const key = derivativeKey(assetId, 'cutout');
    const [o] = await db.select({ id: storageObjects.id }).from(storageObjects).where(eq(storageObjects.key, key));
    const meta = await sharp(cut).metadata();
    return { sourceObjectId: o!.id, objectKey: key, aspect: (meta.width ?? 1) / (meta.height ?? 1) };
  }

  const base = cut ?? (await sharp(source).rotate().png().toBuffer()); // originals: honour orientation first
  const baseMeta = await sharp(base).metadata();
  const [gwF, ghF] = rotatedSize(baseMeta.width!, baseMeta.height!, g.rotate);
  const GW = Math.max(1, Math.round(gwF)), GH = Math.max(1, Math.round(ghF));
  let designed = await applyGeometry(base, g);
  // the drawing's own detail across the design (a drawing scaled up in its frame spreads it thinner) —
  // what print quality is judged on (src/server/print/sourceDims.ts), never the enlarged file below
  const spread = Math.max(1, g.place?.scale ?? 1);
  const real = { width: Math.max(1, Math.round(designed.width / spread)), height: Math.max(1, Math.round(designed.height / spread)) };
  // Added things: draw them at a resolution that stays crisp in print.
  let k = 1;
  if (objects.length) {
    k = Math.min(DESIGN_MAX_ENLARGE, Math.max(1, OVERLAY_EDGE / Math.max(designed.width, designed.height)));
    if (k > 1) {
      const w = Math.round(designed.width * k), h = Math.round(designed.height * k);
      designed = { buffer: await sharp(designed.buffer).resize(w, h, { kernel: 'lanczos3' }).png().toBuffer(), width: w, height: h };
    }
  }
  if (g.background) {
    // a filled background: the see-through parts become that colour, at full resolution
    const filled = await sharp(designed.buffer).flatten({ background: g.background }).png({ compressionLevel: 6 }).toBuffer();
    designed = { ...designed, buffer: filled };
  }
  if (objects.length) {
    const gw = GW * k, gh = GH * k;
    const buffer = await renderStudioObjects(designed.buffer, { gw, gh, cropX: Math.round(g.crop.x * GW) * k, cropY: Math.round(g.crop.y * GH) * k }, objects);
    designed = { ...designed, buffer };
  }
  const key = derivativeKey(assetId, 'design');
  const sha256 = createHash('sha256').update(designed.buffer).digest('hex');
  const [existing] = await db.select({ id: storageObjects.id, sha256: storageObjects.sha256 }).from(storageObjects).where(eq(storageObjects.key, key));
  let objectId: string;
  if (existing?.sha256 === sha256) {
    objectId = existing.id; // the very same design: nothing new to keep
  } else {
    // a NEW version: the design it replaces is set aside, never overwritten — a basket line or an order made
    // from it keeps showing and printing exactly that (founder, 4 Dec 2026; src/server/derivativeVersions.ts)
    if (existing) await retireEdit(db, assetId, 'design');
    await putObject(key, designed.buffer, 'image/png');
    const [row] = await db
      .insert(storageObjects)
      .values({ assetId, objectClass: 'DERIVATIVE', bucket: getS3().bucket, key, contentType: 'image/png', byteSize: designed.buffer.byteLength, sha256, exifStripped: true, writeOnce: false })
      .returning();
    objectId = row!.id;
  }
  // the real pixel size goes with THIS design's hash — a stale record can never vouch for new bytes. Earlier
  // versions' records are kept too (by hash), so a set-aside design is still judged on its own real size.
  const designPx: DesignPx = { ...real, sha256 };
  const designPxHistory = history.filter((p) => p.sha256 !== designPx.sha256);
  await db.update(assets).set({ studioDoc: { ...g, objects, designPx, designPxHistory } }).where(eq(assets.id, assetId));
  // Anything drawn or added is new content: screen it before it can reach a print order.
  // (Rotate / crop / background / removals only ever show less of the screened upload.)
  if (objects.length) await moderateDesignAndRecord(db, { assetId, familyId: ref.familyId, buffer: designed.buffer }, deps.moderation);
  else await clearDesignModeration(db, assetId);
  return { sourceObjectId: objectId, objectKey: key, aspect: designed.width / designed.height, realPx: { width: real.width, height: real.height } };
}

/** Take a derivative out of use: SET ASIDE (src/server/derivativeVersions.ts), never deleted — a basket line, gift
 * link or order may still point at it. It goes with the drawing when the drawing is deleted. */
async function dropDerivative(db: DbHandle, assetId: string, kind: 'cutout' | 'design'): Promise<void> {
  await retireEdit(db, assetId, kind);
}

/** The real-size records of a drawing's earlier designs, by hash (the newest few), plus the one being replaced. */
const DESIGN_PX_HISTORY = 24;
function keepDesignPxHistory(doc: unknown, next: DesignPx | null): DesignPx[] {
  const d = (doc ?? {}) as { designPx?: DesignPx; designPxHistory?: DesignPx[] };
  const all = [...(Array.isArray(d.designPxHistory) ? d.designPxHistory : []), ...(d.designPx ? [d.designPx] : [])].filter((p) => p && typeof p.sha256 === 'string' && p.sha256 !== next?.sha256);
  return all.slice(-DESIGN_PX_HISTORY);
}
