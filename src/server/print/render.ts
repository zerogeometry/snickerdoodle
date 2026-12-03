import './sharp-init';
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import sharp from 'sharp';
import { printTemplates, productVariants, products, storageObjects } from '@/db/schema';
import { getViewableAssetOrThrow } from '@/server/assets';
import { CUSHION_BACK_MATCH, cushionBackHex, normalizeCushionBack } from '@/lib/catalogue-view';
import { isDesignedTurned, PRODIGI_NATIVE_ORIENTATION } from '@/server/catalogue';
import { groundHex, groundTag, isGroundProduct, isPatternProduct, normalizeGround } from '@/lib/patterns';
import { CARD_PACK_KEY } from '@/lib/card-packs';
import { derivativeKey, getObjectBytes, getS3, putObject } from '@/storage';
import type { ViewerContext } from '@/authz';
import type { DbHandle } from '@/server/db';
import { GALLERY_FIT, type RawTransform, artWindowOf, assessResolution, canvasSizePx, clampTransform, computeLayerRect, galleryArtGeom, galleryRect, isGalleryProduct, templateGeom } from './geometry';
import { renderRepeatPattern } from './pattern';
import { renderHeightChartFace } from './heightChart';
import { renderArtWindowFace } from './artWindow';
import { isHeightChart } from './height-chart-geometry';
import { assessPrintResolution, frameSlotGeom } from './pattern-geometry';
import { frameGridForPx, isMultiPhotoFrameKey } from '@/lib/multi-photo-frame';
import { renderFrameTile } from './frameGrid';
import { printSourceDims } from './sourceDims';
import { DTG_GARMENT_KEYS, firmEdges } from './apparel';
import { isDarkGarment } from '@/lib/garments';
import { screenCardMessage } from '@/server/textSafety';
import { assembleCardPrintSpread, CARD_SPREAD } from './cardPrint';
import { renderCardBack } from './cardBranding';
import { visibleLayerPart } from './visibleLayer';

export interface RenderResult {
  printObjectId: string;
  key: string;
  renderedDpi: number;
  effectiveDpi: number;
  upscaled: boolean;
  widthPx: number;
  heightPx: number;
}

/**
 * Render a print-ready file for an asset on a product variant (proposal/04 §4.4).
 * Server-authoritative throughout: authz-gated, the transform is clamped here, the
 * geometry comes from the template, and the output is exactly the bleed canvas at
 * the product's DPI. The ORIGINAL is never mutated — the result is a write-once
 * DERIVATIVE. (Self-hosted: no third party sees the image. Real ML super-resolution
 * for large enlargements lands in P2; P1 uses classical resampling.)
 */
export async function renderPrintFile(
  db: DbHandle,
  viewer: ViewerContext,
  input: {
    assetId: string;
    variantId: string;
    transform: RawTransform;
    sourceObjectClass?: 'ORIGINAL' | 'DERIVATIVE';
    /** Render from a SPECIFIC stored object (e.g. a bg-removed cutout) — must belong to the asset. */
    sourceObjectId?: string;
    /** CUSHION back choice, honoured ONLY on a double-sided (DUAL) cushion variant: 'both' (or
     * null/unknown) = the same image on both faces; a CUSHION_BACK_COLOURS token = image front +
     * that plain-colour back. Ignored entirely on any non-DUAL variant (the SKU is authoritative). */
    back?: string;
    /** BASE COLOUR (#rrggbb) of an edge-to-edge product (GROUND_PRODUCT_KEYS): the whole file is
     * filled with it and the drawing sits (or repeats) on top — on a greetings card / pack card, the
     * outside panels the design covers (never the inside). Unknown / absent / other products ⇒ white. */
    ground?: string;
    /** GREETINGS-CARD frozen inside message (re-screened here) — the note + greeting/message/
     * signature laid into the two inside panels. null/absent ⇒ a blank (write-by-hand) inside. */
    message?: unknown;
    /** GREETINGS-CARD outer span: 'full' = the design across rear+front; else the front panel. */
    cardSpan?: string;
    /** The positioner's "preview the exact print file": written to the asset + variant's one
     * PREVIEW slot (each preview replaces the last), never to an order's print file. */
    preview?: boolean;
  },
): Promise<RenderResult> {
  await getViewableAssetOrThrow(db, input.assetId, viewer); // ← the gate

  const [tpl] = await db.select().from(printTemplates).where(eq(printTemplates.variantId, input.variantId));
  if (!tpl) throw new Error('no print template for this variant');

  const [srcObj] = input.sourceObjectId
    ? await db
        .select()
        .from(storageObjects)
        .where(and(eq(storageObjects.id, input.sourceObjectId), eq(storageObjects.assetId, input.assetId)))
    : await db
        .select()
        .from(storageObjects)
        .where(and(eq(storageObjects.assetId, input.assetId), eq(storageObjects.objectClass, input.sourceObjectClass ?? 'ORIGINAL')));
  if (!srcObj) throw new Error('no source object to render from');

  const srcBuf = await getObjectBytes(srcObj.key);
  const meta = await sharp(srcBuf).metadata();
  const src = { width: meta.width ?? 0, height: meta.height ?? 0 };
  if (!src.width || !src.height) throw new Error('unreadable source image');
  // print quality is judged on the drawing's REAL pixels (a Studio design's enlarging never counts);
  // the layout below keeps using the file's own size (the same shape)
  const judged = await printSourceDims(db, input.assetId, srcObj, src);

  const transform = clampTransform(input.transform);
  const geom = templateGeom(tpl);
  // the base colour stays readable in the name (`-g0b6623`); the identity hash is what makes it unique
  const fileKind = input.preview ? `printpreview-${input.variantId}` : `printfile-${input.variantId}${groundTag(normalizeGround(input.ground))}-${printFileIdentity(srcBuf, input, transform)}`;

  const [variantRow] = await db
    .select({ attributes: productVariants.attributes, key: products.key })
    .from(productVariants)
    .innerJoin(products, eq(productVariants.productId, products.id))
    .where(eq(productVariants.id, input.variantId));

  // A REPEAT-PATTERN product (socks, wrapping paper, tea towel) prints the drawing tiled into a
  // seamless repeat that fills the whole file — the 'pattern' magic edit, deterministic and in-VPC.
  // Resolution is judged on ONE motif (that's what's printed at size), not on the whole sheet: a
  // 5 m roll needs no bigger a photo than a pair of socks.
  if (variantRow?.key && isPatternProduct(variantRow.key)) {
    const canvas = canvasSizePx(geom);
    const motifAssess = assessPrintResolution(geom, judged, transform, variantRow.key);
    if (motifAssess.decision === 'BLOCK') {
      throw new Error(`source too low-res for this product (would need ${motifAssess.upscaleFactor.toFixed(1)}× upscale)`);
    }
    const ground = normalizeGround(input.ground);
    let { png } = await renderRepeatPattern(srcBuf, canvas, tpl.requiredDpi, transform, groundHex(ground));
    // designed on a turned canvas (the landscape tea towel) → turn the file to Prodigi's spec
    let [fileW, fileH] = [canvas.width, canvas.height];
    if (isDesignedTurned(variantRow.key, variantRow.attributes as Record<string, string> | null)) {
      png = await sharp(png).rotate(90).png().withMetadata({ density: tpl.requiredDpi }).toBuffer();
      [fileW, fileH] = [canvas.height, canvas.width];
    }
    // the colour is part of the file's name: red + navy socks of one drawing in one order are two
    // different files — never one overwriting the other
    return persistPrintFile(db, input.assetId, fileKind, png, tpl.requiredDpi, motifAssess.effectiveDpi, motifAssess.decision === 'UPSCALE', fileW, fileH);
  }

  // A HEIGHT CHART prints the drawing beside a cm + ft/in ruler drawn INTO the file at true scale
  // (Prodigi prints no markings). Placement and resolution are judged on the art area beside the
  // ruler — the same answer the positioner, the mockup and the order gate use.
  if (variantRow?.key && isHeightChart(variantRow.key)) {
    const chartAssess = assessPrintResolution(geom, judged, transform, variantRow.key);
    if (chartAssess.decision === 'BLOCK') {
      throw new Error(`source too low-res for this product (would need ${chartAssess.upscaleFactor.toFixed(1)}× upscale)`);
    }
    const chartGround = normalizeGround(input.ground);
    const face = await renderHeightChartFace(srcBuf, geom, transform, { groundHex: chartGround ? groundHex(chartGround) : undefined });
    return persistPrintFile(db, input.assetId, fileKind, face.png, tpl.requiredDpi, chartAssess.effectiveDpi, chartAssess.decision === 'UPSCALE', face.width, face.height);
  }

  // THE CALENDAR: a gallery page — the whole drawing fitted inside a 1 cm white margin (founder, 26 Oct).
  if (variantRow?.key && isGalleryProduct(variantRow.key)) {
    const galleryAssess = assessResolution(galleryArtGeom(geom), judged, GALLERY_FIT);
    if (galleryAssess.decision === 'BLOCK') {
      throw new Error(`source too low-res for this product (would need ${galleryAssess.upscaleFactor.toFixed(1)}× upscale)`);
    }
    const canvas = canvasSizePx(geom);
    const r = galleryRect(geom, src);
    const art = await sharp(srcBuf).resize(r.width, r.height, { fit: 'fill' }).png().toBuffer();
    const png = await sharp({ create: { width: canvas.width, height: canvas.height, channels: 3, background: '#ffffff' } })
      .composite([{ input: art, left: canvas.bleedPx + r.x, top: canvas.bleedPx + r.y }])
      .flatten({ background: '#ffffff' })
      .png()
      .withMetadata({ density: tpl.requiredDpi })
      .toBuffer();
    return persistPrintFile(db, input.assetId, fileKind, png, tpl.requiredDpi, galleryAssess.effectiveDpi, galleryAssess.decision === 'UPSCALE', canvas.width, canvas.height);
  }

  // THE CHRISTMAS SACK: the file is Prodigi's full 320×500 mm, but only their 28×32 cm box prints — the
  // drawing is placed inside that box (its transform resolves against the box, like the positioner and
  // the mockup), and the rest stays white: white isn't printed, so it's plain sack (geometry.ts artWindowOf).
  const win = variantRow?.key ? artWindowOf(variantRow.key, geom) : null;
  if (win) {
    const winAssess = assessResolution(win.geom, judged, transform);
    if (winAssess.decision === 'BLOCK') {
      throw new Error(`source too low-res for this product (would need ${winAssess.upscaleFactor.toFixed(1)}× upscale)`);
    }
    const winGround = isGroundProduct(variantRow!.key) ? normalizeGround(input.ground) : null;
    const f = await renderArtWindowFace(srcBuf, variantRow!.key, geom, transform, { groundHex: winGround ? groundHex(winGround) : null });
    const png = await f.pipeline.png().withMetadata({ density: tpl.requiredDpi }).toBuffer();
    return persistPrintFile(db, input.assetId, fileKind, png, tpl.requiredDpi, winAssess.effectiveDpi, winAssess.decision === 'UPSCALE', f.width, f.height);
  }

  // A MULTI PHOTO FRAME square: this drawing's TILE — its 60 mm window (+ the bleed under a mount),
  // placed exactly like any print on that square. One tile per square, each a derivative of ITS OWN
  // keepsake (so erasing a drawing erases its tile); fulfilment composes the frame's tiles into the
  // one print file Prodigi gets, at the template's exact positions (src/server/print/frameGrid.ts).
  if (variantRow?.key && isMultiPhotoFrameKey(variantRow.key)) {
    const grid = frameGridForPx(tpl.printWidthPx, tpl.printHeightPx);
    if (!grid) throw new Error(`no multi photo frame grid for a ${tpl.printWidthPx}×${tpl.printHeightPx} px print`);
    const cell = frameSlotGeom(grid, geom);
    const tileAssess = assessResolution(cell, judged, transform);
    if (tileAssess.decision === 'BLOCK') {
      throw new Error(`source too low-res for this product (would need ${tileAssess.upscaleFactor.toFixed(1)}× upscale)`);
    }
    const tile = await renderFrameTile(srcBuf, src, grid, transform, 1, tpl.requiredDpi);
    return persistPrintFile(db, input.assetId, fileKind, tile.png, tpl.requiredDpi, tileAssess.effectiveDpi, tileAssess.decision === 'UPSCALE', tile.edge, tile.edge);
  }

  const assess = assessResolution(geom, judged, transform);
  if (assess.decision === 'BLOCK') {
    throw new Error(`source too low-res for this product (would need ${assess.upscaleFactor.toFixed(1)}× upscale)`);
  }

  // Orientation is OURS: a variant in the NON-native orientation designs on a SWAPPED
  // canvas, so the finished print file rotates 90° back to Prodigi's FIXED spec. Frames are
  // fixed-portrait (rotate the landscape variant); jigsaw boards are fixed-landscape (rotate
  // the portrait variant). "Preview the exact print file" shows this same rotated file —
  // exactly what the printer receives. Unknown/no orientation ⇒ never rotate.
  const orientation = ((variantRow?.attributes as Record<string, string>) ?? {}).orientation;
  const nativeOri = (variantRow?.key ? PRODIGI_NATIVE_ORIENTATION[variantRow.key] : undefined) ?? 'portrait';
  const landscape = !!orientation && orientation !== nativeOri; // "landscape" = "needs the 90° rotate"
  // A double-sided (DUAL) cushion prints TWO square faces into one double-wide file [front | back],
  // both upright — Prodigi's single "default" print area (their template is a 2:1 artboard). The
  // SKU's `sides` attribute is authoritative here; a `back` on any other variant is ignored. Cushion
  // faces are square, so DUAL never rotates.
  const dual = ((variantRow?.attributes as Record<string, string>) ?? {}).sides === 'double';

  let out: Buffer;
  let outW: number;
  let outH: number;

  // A GREETINGS CARD prints as one flat 4-panel spread (Prodigi 'default' area), NOT the single
  // face — [ outer rear (branding) | outer front (design) | inside front (note) | inside back
  // (message) ]. The message is RE-SCREENED here (never trust the stored value) so the print can't
  // carry text the screen would reject. In-VPC like every other render; the POD egress gate is the
  // separate downstream chokepoint. A card from a PACK is the same spread, front design only, with the pack's one
  // message inside (re-screened the same way) or blank.
  if (variantRow?.key === 'card' || variantRow?.key === CARD_PACK_KEY) {
    const fromPack = variantRow.key === CARD_PACK_KEY;
    const screen = screenCardMessage(input.message as Parameters<typeof screenCardMessage>[0]);
    if (!screen.ok) throw new Error(`the card ${screen.field} can’t be printed — please reword it`);
    // the BASE COLOUR fills the outside under the design (front, + rear when full width); never the inside
    const cardGround = normalizeGround(input.ground);
    out = await assembleCardPrintSpread({
      design: srcBuf,
      transform,
      span: !fromPack && input.cardSpan === 'full' ? 'full' : 'front',
      message: screen.value,
      branding: renderCardBack(), // the founder's back-panel artwork on the outer rear (front-only cards)
      groundHex: cardGround,
    });
    outW = CARD_SPREAD.widthPx;
    outH = CARD_SPREAD.heightPx;
    // each colour its own file: a red and a blue card of one drawing never overwrite each other
    return persistPrintFile(db, input.assetId, fileKind, out, tpl.requiredDpi, assess.effectiveDpi, assess.decision === 'UPSCALE', outW, outH);
  }

  const rect = computeLayerRect(geom, src, transform);
  // rotate → scale to the drawn rect → INTERSECT with the canvas and place at its offset
  // on a white canvas. Handles both regimes: cover/zoom (layer ≥ canvas → crop, offset 0,
  // identical to the old extract) and contain/zoom-out (layer < canvas → whole image
  // placed centred with white margins — unprinted product surface).
  // (cut from the source BEFORE resizing — a big zoomed layer is never decoded whole)
  const { part, left: ox, top: oy } = await visibleLayerPart(srcBuf, src, rect);

  outW = rect.canvasWidth;
  outH = rect.canvasHeight;
  // A garment (DTG) prints from a SEE-THROUGH file — never flattened, or a coloured tee gets a white
  // rectangle — and on a coloured garment the edges are firm, exactly as the preview shows them.
  if (variantRow?.key && DTG_GARMENT_KEYS.has(variantRow.key)) {
    const colour = ((variantRow.attributes as Record<string, string>) ?? {}).colour;
    const ink = isDarkGarment(colour) ? await firmEdges(part) : part;
    out = await sharp({ create: { width: rect.canvasWidth, height: rect.canvasHeight, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: ink, left: ox, top: oy }])
      .png()
      .withMetadata({ density: tpl.requiredDpi })
      .toBuffer();
    return persistPrintFile(db, input.assetId, fileKind, out, tpl.requiredDpi, assess.effectiveDpi, assess.decision === 'UPSCALE', outW, outH);
  }

  // The child's image placed on ONE opaque face — the single-sided print file, and the FRONT (left)
  // face of a DUAL cushion. White, or the BASE COLOUR on an edge-to-edge product (the whole face).
  const ground = variantRow?.key && isGroundProduct(variantRow.key) ? normalizeGround(input.ground) : null;
  const faceHex = groundHex(ground);
  const face = await sharp({ create: { width: rect.canvasWidth, height: rect.canvasHeight, channels: 3, background: faceHex } })
    .composite([{ input: part, left: ox, top: oy }])
    .png()
    .toBuffer();

  if (dual) {
    // BACK (right) face: a known palette colour → a solid fill; 'both' / null / unknown → the same
    // image again (image-both-sides), the safe default so the customer always gets their artwork.
    const back = normalizeCushionBack(input.back);
    const backColour = back && back !== CUSHION_BACK_MATCH ? cushionBackHex(back) : null;
    const backFace = backColour
      ? await sharp({ create: { width: rect.canvasWidth, height: rect.canvasHeight, channels: 3, background: backColour } }).png().toBuffer()
      : face;
    outW = rect.canvasWidth * 2;
    out = await sharp({ create: { width: outW, height: outH, channels: 3, background: '#ffffff' } })
      .composite([{ input: face, left: 0, top: 0 }, { input: backFace, left: rect.canvasWidth, top: 0 }])
      .flatten({ background: '#ffffff' })
      .png()
      .withMetadata({ density: tpl.requiredDpi })
      .toBuffer();
  } else {
    out = await sharp(face).flatten({ background: faceHex }).png().withMetadata({ density: tpl.requiredDpi }).toBuffer();
    if (landscape) {
      out = await sharp(out).rotate(90).png().withMetadata({ density: tpl.requiredDpi }).toBuffer();
      outW = rect.canvasHeight;
      outH = rect.canvasWidth;
    }
  }

  // each base colour is its own file (two cushions of one drawing in two colours never collide)
  return persistPrintFile(db, input.assetId, fileKind, out, tpl.requiredDpi, assess.effectiveDpi, assess.decision === 'UPSCALE', outW, outH);
}

/** Bump to give every print file a new key (a render change that must not reuse old files). */
// 2: the card's new back artwork (founder, 3 Dec 2026) — no order may reuse a file with the old back logo
// 3: the back with the card's own QR code → /?card (founder, 3 Dec 2026), at a full 300 dpi
const PRINT_FILE_REV = 3;

/**
 * The identity of an ORDER's print file: a hash of everything that changes the output — the source
 * bytes (the original, a cutout or a Studio design, so a replaced design is a new file), the variant,
 * the clamped placement, the cushion back, the base colour, the card's message and span. Two lines
 * that print differently can never share a file, and a later render (another line, another order)
 * can never overwrite a paid order's file (sweep 03-B1); two lines that print the SAME (a calendar's
 * pages of one drawing, the same gift ordered twice) share one. Over-inclusive on purpose: a field a
 * product ignores only ever makes an extra file, never a wrong one.
 */
function printFileIdentity(
  srcBuf: Buffer,
  input: { variantId: string; back?: string; ground?: string; message?: unknown; cardSpan?: string },
  transform: ReturnType<typeof clampTransform>,
): string {
  const source = createHash('sha256').update(srcBuf).digest('hex');
  return createHash('sha256')
    .update(JSON.stringify({
      rev: PRINT_FILE_REV,
      source,
      variant: input.variantId,
      t: [transform.scale, transform.offsetX, transform.offsetY, transform.rotationDeg],
      back: normalizeCushionBack(input.back) ?? null,
      ground: normalizeGround(input.ground) ?? null,
      message: input.message ?? null,
      span: input.cardSpan === 'full' ? 'full' : null,
    }))
    .digest('hex')
    .slice(0, 32);
}

/** Write the finished print file as a DERIVATIVE and return the render result. An order file's key
 * is its identity (above), so re-rendering the same line rewrites the same bytes and nothing else
 * ever writes there; the preview slot is the one key that is overwritten. Shared by every product
 * path, so the card's 4-panel spread persists identically to a single-face print. */
async function persistPrintFile(
  db: DbHandle,
  assetId: string,
  /** the key's last part: an order file's `printfile-<variant>-<identity>`, or the preview slot */
  fileKind: string,
  out: Buffer,
  renderedDpi: number,
  effectiveDpi: number,
  upscaled: boolean,
  widthPx: number,
  heightPx: number,
): Promise<RenderResult> {
  const key = derivativeKey(assetId, fileKind);
  await putObject(key, out, 'image/png');
  const sha256 = createHash('sha256').update(out).digest('hex');
  const { bucket } = getS3();

  // Deterministic key → a re-render of the same inputs overwrites the same DERIVATIVE.
  const [existing] = await db.select({ id: storageObjects.id }).from(storageObjects).where(eq(storageObjects.key, key));
  let printObjectId: string;
  if (existing) {
    await db.update(storageObjects).set({ byteSize: out.byteLength, sha256 }).where(eq(storageObjects.id, existing.id));
    printObjectId = existing.id;
  } else {
    // Conflict-safe under the unique index on key: a concurrent racer that also saw no
    // existing row can't double-insert — the loser no-ops and we re-read the winner.
    const [row] = await db
      .insert(storageObjects)
      .values({ assetId, objectClass: 'DERIVATIVE', bucket, key, contentType: 'image/png', byteSize: out.byteLength, sha256, exifStripped: true, writeOnce: true })
      .onConflictDoNothing({ target: storageObjects.key })
      .returning();
    printObjectId = row?.id ?? (await db.select({ id: storageObjects.id }).from(storageObjects).where(eq(storageObjects.key, key)))[0]!.id;
  }

  return { printObjectId, key, renderedDpi, effectiveDpi, upscaled, widthPx, heightPx };
}
