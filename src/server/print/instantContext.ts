import 'server-only';
import './sharp-init';
import sharp from 'sharp';
import { and, eq, inArray } from 'drizzle-orm';
import { mockupViews, printTemplates, products, productVariants, templateAssets } from '@/db/schema';
import type { DbHandle } from '@/server/db';
import { isPatternProduct } from '@/lib/patterns';
import { isMultiPhotoFrameKey } from '@/lib/multi-photo-frame';
import { isBundleKey } from '@/lib/christmas-bundle';
import { isWatchStrap } from '@/lib/watch-strap';
import { getObjectBytes, presignDownload, putObject } from '@/storage';
import { isHeightChart } from './height-chart-geometry';
import { artWindowOf, artWindowFrac, isGalleryProduct } from './geometry';
import { isLayoutProduct, plainLayoutPhoto } from './bundleCompose';
import type { InstantContext, ProductPhoto } from '@/lib/instantMockup';

/** The small photo the browser composes on (a range tile's photo is ≤ 350 css px; 2× for sharp screens). */
const THUMB_EDGE = 600;
const URL_TTL_S = 900;

/**
 * Why a product's range tile can't be drawn in the browser — it waits for the server's picture (and
 * the range asks for those first). Null = the browser draws it faithfully: a FLAT print area (an
 * axis-aligned quad on the primary photo) with the drawing placed by the SAME geometry as the
 * compositor, clipped by the photo's mask, under its overlay — or the calendar's page (the whole
 * drawing in its white margin, galleryRect). The finish (fabric folds, linear-light blend) is the
 * only difference.
 */
export function serverOnlyReason(t: { key: string; quad: [number, number][] | null; materialClass: string; hasMask: boolean; extraQuads: number }): string | null {
  if (isBundleKey(t.key) || isLayoutProduct(t.key)) return 'a layout of several pieces'; // the bundle, placemats, coasters, the multi photo frame
  if (isPatternProduct(t.key)) return 'a repeat pattern (the printed face)';
  if (isHeightChart(t.key)) return 'the drawing + ruler (the printed face)';
  if (isMultiPhotoFrameKey(t.key)) return 'a grid of squares (the printed face)';
  if (isWatchStrap(t.key)) return 'laid half by half onto the strap (the printed face)';
  if (!t.quad) return 'no print area';
  if (t.extraQuads > 0) return 'several print areas';
  if (t.materialClass === 'CERAMIC' && t.hasMask) return 'wrapped round a cylinder (a mug)';
  if (!axisAligned(t.quad)) return 'an angled print area (a perspective warp)';
  return null;
}

/**
 * What the BROWSER needs while the server's photoreal mockup is made — structurally NON-child data
 * (the same brand-safe imagery every shopper sees), so no viewer gate, like the positioner's product
 * context. The child's drawing never comes here: the browser already holds it.
 *  - `contexts`: for a product the browser can draw ({@link serverOnlyReason} = null), a small copy of
 *    the product photo (+ its silhouette mask and foreground overlay) and the print area.
 *  - `photos`: the small plain product photo (+ overlay) for EVERY product — what a tile shows before
 *    there's a drawing (founder, 28 Nov 2026), and while the server's picture is made for the ones the
 *    browser can't draw: never a blank square. `views` names a tile's alternate view
 *    (the mug's centred wrap) so the stand-in is the very photo the picture is made on.
 */
export async function instantContexts(
  db: DbHandle,
  variantIds: string[],
  views: Record<string, string> = {},
): Promise<{ contexts: Record<string, InstantContext | null>; photos: Record<string, ProductPhoto | null> }> {
  const contexts: Record<string, InstantContext | null> = {};
  const photos: Record<string, ProductPhoto | null> = {};
  if (variantIds.length === 0) return { contexts, photos };
  const [rows, viewRows] = await Promise.all([
    db
      .select({ variantId: productVariants.id, sku: productVariants.sku, key: products.key, t: printTemplates })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .leftJoin(printTemplates, eq(printTemplates.variantId, productVariants.id))
      .where(inArray(productVariants.id, variantIds)),
    Object.keys(views).length
      ? db.select().from(mockupViews).where(and(inArray(mockupViews.variantId, Object.keys(views)), inArray(mockupViews.view, [...new Set(Object.values(views))])))
      : Promise.resolve([] as (typeof mockupViews.$inferSelect)[]),
  ]);
  const viewOf = (id: string) => (views[id] ? viewRows.find((v) => v.variantId === id && v.view === views[id]) : undefined);
  const assetIds = [
    ...new Set(
      [...rows.flatMap((r) => [r.t?.blankObjectId, r.t?.maskObjectId, r.t?.lightingObjectId]), ...viewRows.flatMap((v) => [v.blankObjectId, v.overlayObjectId])].filter((x): x is string => !!x),
    ),
  ];
  const assets = assetIds.length ? await db.select().from(templateAssets).where(inArray(templateAssets.id, assetIds)) : [];
  const byId = new Map(assets.map((a) => [a.id, a]));

  await Promise.all(
    variantIds.map(async (id) => {
      contexts[id] = null;
      photos[id] = null;
      const r = rows.find((x) => x.variantId === id);
      if (!r) return;
      const t = r.t;
      try {
        const view = viewOf(id);
        if (views[id]) {
          // an alternate view (the mug's centred wrap): its photo stands in; never drawn here
          const blank = view?.blankObjectId ? byId.get(view.blankObjectId) : undefined;
          const overlay = view?.overlayObjectId ? byId.get(view.overlayObjectId) : undefined;
          if (blank?.widthPx && blank.heightPx) photos[id] = { url: await thumbUrl(blank.key), overlayUrl: overlay ? await thumbUrl(overlay.key) : null, w: blank.widthPx, h: blank.heightPx };
          return;
        }
        const blank = t?.blankObjectId ? byId.get(t.blankObjectId) : undefined;
        const mask = t?.maskObjectId ? byId.get(t.maskObjectId) : undefined;
        const overlay = t?.lightingObjectId ? byId.get(t.lightingObjectId) : undefined;
        const why = serverOnlyReason({ key: r.key, quad: t?.printQuad ?? null, materialClass: t?.materialClass ?? '', hasMask: !!mask, extraQuads: t?.extraQuads?.length ?? 0 });
        if (!why && t && t.printQuad && blank?.widthPx && blank.heightPx) {
          // the christmas sack: the drawing goes inside Prodigi's print box, not the whole file — the
          // browser places it on that box (the same artWindowOf geometry the server uses)
          const geom = { printWidthPx: t.printWidthPx, printHeightPx: t.printHeightPx, bleedMm: t.bleedMm, requiredDpi: t.requiredDpi };
          const win = artWindowOf(r.key, geom);
          const f = artWindowFrac(r.key, geom);
          const q = t.printQuad;
          const quad: [number, number][] = f
            ? (() => {
                const [x0, y0, x1, y1] = [q[0]![0], q[0]![1], q[2]![0], q[2]![1]];
                const X = (u: number) => x0 + u * (x1 - x0), Y = (v: number) => y0 + v * (y1 - y0);
                return [[X(f.x0), Y(f.y0)], [X(f.x1), Y(f.y0)], [X(f.x1), Y(f.y1)], [X(f.x0), Y(f.y1)]];
              })()
            : q;
          const blankUrl = await thumbUrl(blank.key);
          const overlayUrl = overlay ? await thumbUrl(overlay.key) : null;
          // with no drawing yet, the plain product is the tile's picture (founder, 28 Nov 2026); a flat card would
          // get its blank white card on top, as below
          const plainUrl = PLAIN_CARD_KEYS.has(r.key) && mask ? await plainCardUrl(blank.key, mask.key) : blankUrl;
          photos[id] = { url: plainUrl, overlayUrl, w: blank.widthPx, h: blank.heightPx };
          contexts[id] = {
            blankUrl,
            maskUrl: mask ? await thumbUrl(mask.key) : null,
            overlayUrl,
            quad,
            blankW: blank.widthPx,
            blankH: blank.heightPx,
            material: t.materialClass,
            print: win ? win.geom : geom,
            ...(isGalleryProduct(r.key) ? { face: 'gallery' as const } : {}),
          };
          return;
        }
        // the picture is the server's: the plain product photo stands in meanwhile. A layout of pieces is
        // authored with its print areas BLACK (the regions the drawings go in), so its stand-in is made:
        // the same layout with every piece left white, as it comes (founder, 28 Nov 2026)
        if (isBundleKey(r.key) || isLayoutProduct(r.key)) {
          const plain = await plainLayoutPhoto(db, r.key, r.sku);
          if (plain?.width && plain.height) photos[id] = { url: await presignDownload(plain.key, URL_TTL_S), overlayUrl: null, w: plain.width, h: plain.height };
          return;
        }
        if (blank?.widthPx && blank.heightPx) {
          // a card's photo is only its envelope (the drawing IS the card): its plain photo has a blank white card on top
          const url = PLAIN_CARD_KEYS.has(r.key) && mask ? await plainCardUrl(blank.key, mask.key) : await thumbUrl(blank.key);
          photos[id] = { url, overlayUrl: overlay ? await thumbUrl(overlay.key) : null, w: blank.widthPx, h: blank.heightPx };
        }
      } catch {
        // a nicety either way — the server's picture still comes
      }
    }),
  );
  return { contexts, photos };
}

function axisAligned(q: [number, number][]): boolean {
  const [tl, tr, br, bl] = q as [[number, number], [number, number], [number, number], [number, number]];
  const tol = 0.004;
  return Math.abs(tl[0] - bl[0]) < tol && Math.abs(tr[0] - br[0]) < tol && Math.abs(tl[1] - tr[1]) < tol && Math.abs(bl[1] - br[1]) < tol;
}

/** Products whose photo shows no card until the drawing is laid on: the card's outline is its mask. */
const PLAIN_CARD_KEYS: ReadonlySet<string> = new Set(['card', 'cardPack']);

/**
 * The card's plain photo (founder, 28 Nov 2026): the small product photo with a blank white card where the
 * drawing goes (the mask's outline), casting a soft shadow on the envelope. Made once beside the template.
 */
async function plainCardUrl(blankKey: string, maskKey: string): Promise<string> {
  const small = `${blankKey}.plain-card1.t${THUMB_EDGE}.webp`;
  if (!made.has(small)) {
    try {
      await getObjectBytes(small);
    } catch {
      await putObject(small, await plainCard(await getObjectBytes(blankKey), await getObjectBytes(maskKey)), 'image/webp');
    }
    made.add(small);
  }
  return presignDownload(small, URL_TTL_S);
}

/** Paint a white card through `maskBytes` (white = the card) onto the photo, with a soft drop shadow. */
export async function plainCard(blankBytes: Buffer, maskBytes: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(blankBytes, { limitInputPixels: 50_000_000 })
    .resize(THUMB_EDGE, THUMB_EDGE, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const grey = (blur?: number) => {
    const img = sharp(maskBytes, { limitInputPixels: 50_000_000 }).resize(W, H, { fit: 'fill' }).removeAlpha().greyscale();
    return (blur ? img.blur(blur) : img).raw().toBuffer();
  };
  const [mask, shadow] = await Promise.all([grey(), grey(Math.max(1, W / 120))]);
  const dx = Math.round(W / 200), dy = Math.round(W / 120);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const sx = x - dx, sy = y - dy;
      const s = sx >= 0 && sy >= 0 ? (shadow[sy * W + sx]! / 255) * 0.28 : 0;
      const m = mask[i]! / 255;
      for (let c = 0; c < 3; c++) {
        const v = data[i * 4 + c]! * (1 - s);
        data[i * 4 + c] = Math.round(v * (1 - m) + 255 * m);
      }
    }
  }
  return sharp(data, { raw: { width: W, height: H, channels: 4 } }).webp({ quality: 82, alphaQuality: 90 }).toBuffer();
}

// A template layer's small copy lives beside it (template keys are versioned → immutable, so the
// copy never goes stale). Made once, on first ask; remembered per process.
const made = new Set<string>();
async function thumbUrl(key: string): Promise<string> {
  const small = `${key}.t${THUMB_EDGE}.webp`;
  if (!made.has(small)) {
    try {
      await getObjectBytes(small);
    } catch {
      const buf = await sharp(await getObjectBytes(key), { limitInputPixels: 50_000_000 })
        .resize(THUMB_EDGE, THUMB_EDGE, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82, alphaQuality: 90 })
        .toBuffer();
      await putObject(small, buf, 'image/webp');
    }
    made.add(small);
  }
  return presignDownload(small, URL_TTL_S);
}
