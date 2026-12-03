import type { BasketItem } from '@/lib/store';
import { defaultGroundFor, groundTag, isGroundProduct, normalizeGround } from '@/lib/patterns';
import { isWatchStrap } from '@/lib/watch-strap';
import { isGarmentKey, nearestGarmentColour } from '@/lib/garments';
import type { CatalogueProduct, CatalogueVariant } from '@/server/catalogue';

/**
 * Pure, framework-free helpers for the shopper-facing catalogue views (the
 * Most-Popular grid, the "your picks" pinned row, and the Full Catalogue modal's
 * search). Kept out of the components so the basket-counting + split logic is unit
 * tested in isolation — see __tests__/catalogue-view.test.ts.
 */

/** The basket line id for a variant sku — the SINGLE source of this scheme, shared by
 * the catalogue tile, quick-add, AND the customize page, so the id can never drift
 * between where a line is written and where it's read (the root of the qty-shows-0 bug). */
export const lineIdForSku = (sku: string) => `cat-${sku}`;

/**
 * A basket line's id: one line per variant — and, for a repeat-pattern product, per BASE COLOUR, so
 * red socks and navy socks are two lines rather than "2 × red". White (the default) keeps the plain
 * variant id, so existing lines and quick-add are unchanged.
 */
export const lineIdFor = (sku: string, ground?: string | null) =>
  groundTag(ground) ? `${lineIdForSku(sku)}~${groundTag(ground).slice(2)}` : lineIdForSku(sku);

/** Is this basket line id one of this variant's lines (any base colour)? */
export const isLineOfSku = (id: string, sku: string) => id === lineIdForSku(sku) || id.startsWith(`${lineIdForSku(sku)}~`);

/**
 * The DEFAULT artwork placement per product — the ONE place tiles, quick-add, the
 * customize preview and the positioner all read, so a product's default can never
 * disagree between surfaces.
 *  - framedPrint + jigsaw + cushion + blanket: COVER (scale 1) — a frame wants no white margins,
 *    a puzzle is printed edge-to-edge, and a cushion/blanket face is the print; the image fills
 *    the board/aperture/shape/face (founder calls 2026-07). A shaped cushion (heart/round) clips
 *    the filled image to its silhouette, exactly as the frame clips to the aperture.
 *  - mug: COVER (scale 1) too — the drawing fills the FULL WIDTH of the wide wrap print surface
 *    (209×98mm ≈ 2.14:1) by default, rather than contain-letterboxing to its own height (founder
 *    2026-07-10). Unlike a frame the mug is NOT cover-locked in the editor: the shopper can still
 *    zoom DOWN through contain to reveal the whole drawing's height (see Positioner `lockToCover`).
 *  - phoneCase + playingCards: PORTRAIT FILL (founder, 23 Oct) — treated as portrait products: a
 *    square or portrait drawing fills them (cover, no stretch); a LANDSCAPE drawing is turned a
 *    quarter turn first (see LANDSCAPE_TURN), then fills. Needs the drawing's aspect (w/h);
 *    unknown → not turned.
 *  - everything else: CONTAIN (the scale-0 sentinel) — the whole drawing visible.
 */
// + the calendar and the baubles (founder, 26 Oct): the drawing FILLS each page / the disc / the ball,
// scaled without stretching (a little of the edges may crop).
// + the coaster (founder's bundle, 27 Oct): a small square the drawing fills.
// + the placemat (founder, 29 Oct: "scaled to fill the whole placemat, as standard for most of our products").
// + the multi photo frame (5 Nov): each drawing fills its square, like a card in a pack.
const COVER_DEFAULT = new Set(['framedPrint', 'jigsaw', 'cushion', 'blanket', 'card', 'cardPack', 'mug', 'calendar', 'ceramicOrnament', 'christmasBauble', 'coaster', 'placemat', 'multiPhotoFrame']);
export const PORTRAIT_FILL = new Set(['phoneCase', 'playingCards']);
/**
 * Which way a landscape drawing turns (clockwise degrees, as the renderer's rotate): a quarter turn
 * CLOCKWISE on both (founder, 23 Oct — checked on the phone held sideways in the right hand).
 */
const LANDSCAPE_TURN: Record<string, number> = { phoneCase: 90, playingCards: 90 };
export function defaultTransformFor(productKey: string, aspect?: number | null): { scale: number; offsetX: number; offsetY: number; rotationDeg: number } {
  if (isWatchStrap(productKey)) return { ...STRAP_DEFAULT };
  if (PORTRAIT_FILL.has(productKey)) return { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: aspect && aspect > 1 ? LANDSCAPE_TURN[productKey] ?? 90 : 0 };
  return { scale: COVER_DEFAULT.has(productKey) ? 1 : 0, offsetX: 0, offsetY: 0, rotationDeg: 0 };
}

/**
 * The WATCH STRAP's default (founder, 5 Nov: "scale to fit the watch", then "everywhere"): the drawing, upright,
 * FILLS the strap — scaled to cover the whole print file, so it runs across both printed halves end to end (the
 * strip behind the watch and the trimmed edges don't print — src/lib/watch-strap.ts — and the placement editor
 * shades them). The same everywhere: the range tile, customise, the product-page photo and the print file. The
 * parent can still move and zoom it in the editor.
 */
const STRAP_DEFAULT = { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0 } as const;

/**
 * The default placement for a product AS SHOWN, for this drawing's shape (w/h) — the range tile,
 * its enlarge view, quick-add, customize and the positioner all use it, so they always agree.
 * (`variantAttrs` is kept for callers; no product's default depends on it today.)
 */
export function defaultPlacementFor(
  productKey: string,
  _variantAttrs: Record<string, string> | undefined,
  aspect: number | undefined | null,
): { scale: number; offsetX: number; offsetY: number; rotationDeg: number } {
  return defaultTransformFor(productKey, aspect);
}

/**
 * The orientation an uploaded image suggests, from its aspect (w/h). Wide → landscape, tall/square
 * → portrait. Returns null when the aspect is unknown, so a caller falls back to the product's
 * default orientation rather than guessing. Mirrors the customize page's auto-orient so the
 * catalogue TILE shows the same orientation the shopper gets when they open the product.
 */
export function orientationForAspect(aspect: number | undefined | null): 'landscape' | 'portrait' | null {
  if (!aspect || !Number.isFinite(aspect) || aspect <= 0) return null;
  return aspect > 1 ? 'landscape' : 'portrait';
}

/**
 * The variant a catalogue surface should DISPLAY and ADD for a product — the ONE resolver shared by
 * the tile preview, the quick-add "+", and the enlarge modal, so what the shopper sees is exactly
 * what lands in the basket (never a landscape tile that quietly adds the portrait default).
 * Precedence: an explicit shopper selection wins; else, for a product with an orientation axis, the
 * variant whose orientation matches the uploaded drawing's aspect (keeping the default's size +
 * colour); else the product's plain default.
 */
export function resolveDisplayVariant(
  p: CatalogueProduct,
  opts?: { aspect?: number | null; selection?: { size?: string; colour?: string; orientation?: string } | null; bg?: string | null },
): CatalogueVariant {
  const def = garmentDefault(p, opts?.bg) ?? p.variants.find((v) => v.isDefault) ?? p.variants[0]!;
  const sel = opts?.selection;
  if (sel) {
    // a tee whose colour the parent hasn't picked takes the one nearest the drawing's background
    const selColour = sel.colour ?? garmentColourFor(p, sel.size, opts?.bg) ?? def.attributes.colour;
    const chosen = p.variants.find(
      (v) =>
        (p.sizes.length === 0 || v.attributes.size === sel.size) &&
        (p.colours.length === 0 || v.attributes.colour === selColour) &&
        (p.orientations.length === 0 || (v.attributes.orientation ?? 'portrait') === sel.orientation),
    );
    if (chosen) return chosen;
  }
  if (p.orientations.length > 0) {
    const want = orientationForAspect(opts?.aspect);
    if (want) {
      const oriented = p.variants.find(
        (v) =>
          (p.sizes.length === 0 || v.attributes.size === def.attributes.size) &&
          (p.colours.length === 0 || v.attributes.colour === def.attributes.colour) &&
          (v.attributes.orientation ?? 'portrait') === want,
      );
      if (oriented) return oriented;
    }
  }
  return def;
}

/**
 * A GARMENT's default for this drawing (founder, 5 Nov): the default size in the colour nearest the drawing's
 * background (Upload.bg) — the tee the drawing looks most at home on. null = no background to match, or not a
 * garment with colours (the plain default stands).
 */
export function garmentDefault(p: CatalogueProduct, bg: string | null | undefined): CatalogueVariant | null {
  const def = p.variants.find((v) => v.isDefault) ?? p.variants[0]!;
  const colour = garmentColourFor(p, def.attributes.size, bg);
  return colour ? p.variants.find((v) => v.attributes.size === def.attributes.size && v.attributes.colour === colour) ?? null : null;
}

/** The colour (of those Prodigi makes in `size`) nearest the drawing's background — garments only; null otherwise. */
export function garmentColourFor(p: CatalogueProduct, size: string | null | undefined, bg: string | null | undefined): string | null {
  if (!bg || !isGarmentKey(p.key) || p.colours.length === 0) return null;
  const names = p.variants.filter((v) => p.sizes.length === 0 || v.attributes.size === size).map((v) => v.attributes.colour!).filter(Boolean);
  return nearestGarmentColour([...new Set(names)], bg);
}

/**
 * The BASE COLOUR a range surface shows (and quick-add prints) for a product: the parent's own pick when there is
 * one (white included), else the drawing's background on the auto-ground products (defaultGroundFor). undefined =
 * white, no base colour.
 */
export function displayGround(productKey: string, selected: string | undefined, bg: string | null | undefined): string | undefined {
  if (!isGroundProduct(productKey)) return undefined;
  if (selected !== undefined) return normalizeGround(selected) ?? undefined;
  return defaultGroundFor(productKey, bg);
}

/** Is a product's range preview still waiting on the drawing's background colour (it picks its base colour or
 * tee colour from it)? A few milliseconds after upload — holding the request saves a render on the wrong colour. */
export function awaitsBackground(productKey: string, upload: { bg?: string | null } | null | undefined): boolean {
  return !!upload && upload.bg === undefined && (defaultGroundFor(productKey, '#000001') !== undefined || isGarmentKey(productKey));
}

/**
 * CUSHION back side. The double-sided-capable squares (Prodigi DUAL SKUs) can print the
 * same IMAGE on both sides ({@link CUSHION_BACK_MATCH}) or the image on the front with a
 * plain colour back — a colour token below, in line with the site's brand palette. Heart +
 * round are single-sided (a white back), so they ignore this. It never changes the SKU or
 * the price — only what we render (preview) and print (the back file).
 */
export const CUSHION_BACK_MATCH = 'both'; // squares: the same image on both sides (a DUAL upgrade)
export const CUSHION_BACK_WHITE = 'white'; // squares: plain white back = single-sided (the default)
export const CUSHION_BACK_COLOURS: { token: string; label: string; hex: string }[] = [
  // White is NOT here — it's the single-sided default; every colour below is a DUAL upgrade.
  { token: 'oat', label: 'oat', hex: '#FBF5E9' },
  { token: 'honey', label: 'honey', hex: '#F2A640' },
  { token: 'cinnamon', label: 'cinnamon', hex: '#C8623A' },
  { token: 'sky', label: 'sky', hex: '#84BBD0' },
  { token: 'berry', label: 'berry', hex: '#E8786E' },
  { token: 'meadow', label: 'meadow', hex: '#93B97C' },
  { token: 'cocoa', label: 'cocoa', hex: '#2E2723' },
];
/** The back-colour SWATCH strip shown in the UI: white FIRST (the single-sided default, a
 * different SKU + the lower price), then the DUAL upgrade colours. White is a swatch here but
 * stays single-sided ({@link cushionSidesForBack}); it is NOT in CUSHION_BACK_COLOURS because
 * that list is the DUAL colour-back palette the print renderer fills from. 'image both sides'
 * is a separate control, not a swatch. */
export const CUSHION_BACK_SWATCHES: { token: string; label: string; hex: string }[] = [
  { token: CUSHION_BACK_WHITE, label: 'white', hex: '#FFFFFF' },
  ...CUSHION_BACK_COLOURS,
];

/** The MUG accent hexes (handle + inside) — SAMPLED from the real Prodigi photos so the colour swatches
 * match the actual product (the generic swatch map is for frames/garments and doesn't carry these).
 * Keyed per product so the mug's 'blue'/'pink' don't override a garment's caribbean/cotton shades. */
export const MUG_SWATCH: Record<string, string> = {
  'sky blue': '#298fc2', // Pantone 7689C (Prodigi's sky blue)
  blue: '#3354b9', black: '#1b1b1b', green: '#85b932', orange: '#d6701f',
  pink: '#d79792', red: '#b44238', yellow: '#dec949',
};
/** The hex for a back-colour token, or null (unknown token / the 'both' image option). */
export const cushionBackHex = (token: string | null | undefined): string | null =>
  CUSHION_BACK_COLOURS.find((c) => c.token === token)?.hex ?? null;
/** Coerce an untrusted back value to a KNOWN token (both | white | a palette colour) or null —
 * guards what we persist at order time AND what the fulfilment renderer will act on, so a forged
 * or stale value can never drive the print. The SINGLE source of "what's a valid back". */
export const normalizeCushionBack = (back: string | null | undefined): string | null => {
  if (!back) return null;
  if (back === CUSHION_BACK_MATCH || back === CUSHION_BACK_WHITE) return back;
  return CUSHION_BACK_COLOURS.some((c) => c.token === back) ? back : null;
};
/** Which SKU a square's back choice needs: white = single-sided (the default); image-both-sides
 * or a colour = the double-sided DUAL SKU (the paid upgrade). */
export const cushionSidesForBack = (back: string | null | undefined): 'single' | 'double' =>
  !back || back === CUSHION_BACK_WHITE ? 'single' : 'double';
/** Only the square cushions (the DUAL SKUs) offer a back choice; heart + round are single-sided. */
export const cushionSupportsBack = (size: string | null | undefined): boolean => !!size && /square/i.test(size);
/** The faux-suede heart + round cushions ship with a fixed STONE back (Prodigi "Single Sided
 * Stone"). Used to preview their reverse — a warm taupe sampled from Prodigi's rear shot. */
export const CUSHION_SUEDE_BACK_HEX = '#bba585';

/** The size a product is SOLD as, where its print area runs past it: Prodigi's blanket print file
 * includes a margin round the finished blanket (1000×650mm for the "60x100cm" medium), and Prodigi
 * names the blankets by their finished size, so the shopper sees that. */
const SOLD_AS_CM: Record<string, Record<string, string>> = { blanket: { medium: '60 × 100 cm', large: '100 × 150 cm' } };

/** A shopper-facing size → its physical size in cm, read from the size's variant print mm
 * (the same dimensions Prodigi lists). `min × max` so both orientations read the same nominal
 * size. Returns undefined when the size has no print mm. Used as a sub-label on word-sized size
 * buttons (e.g. the blanket's medium/large) so the shopper sees exactly how big it is. */
export function sizeDimsCm(p: CatalogueProduct, size: string): string | undefined {
  const nominal = SOLD_AS_CM[p.key]?.[size];
  if (nominal) return nominal;
  const v = p.variants.find((x) => x.attributes.size === size && x.printWmm != null && x.printHmm != null);
  if (v?.printWmm == null || v.printHmm == null) return undefined;
  const lo = Math.round(Math.min(v.printWmm, v.printHmm) / 10);
  const hi = Math.round(Math.max(v.printWmm, v.printHmm) / 10);
  return `${lo} × ${hi} cm`;
}

/** Every possible basket line id for a product (one per variant). */
export const productLineIds = (p: CatalogueProduct): string[] => p.variants.map((v) => lineIdForSku(v.sku));

/**
 * Total quantity of a product in the basket, summed across ALL its variants — so a
 * customized non-default size/colour still counts on the product's tile. The bug was
 * that the tile only read the DEFAULT variant's line, so a customized line (a different
 * id) was counted by the bag + subtotal but showed 0 on the tile.
 */
export function productQtyInBasket(items: BasketItem[], p: CatalogueProduct): number {
  // any base colour of any variant (red socks + navy socks both count on the socks tile)
  return items.reduce((n, i) => (p.variants.some((v) => isLineOfSku(i.id, v.sku)) ? n + i.qty : n), 0);
}

export const isPopular = (p: CatalogueProduct): boolean => p.popularRank != null;

/**
 * Products whose photo is a flat sheet lying flat. A run of them reads as "a bunch of the same flat
 * product" (founder, 2026-10-22), so the grids space them out.
 */
export const FLAT_PRODUCT_KEYS: ReadonlySet<string> = new Set(['jigsaw', 'blanket', 'wrappingPaper', 'teaTowel', 'heightChart', 'calendar']);
/** Never closer than this (in places): 2 = never side by side, at any width. A HARD rule. */
export const FLAT_MIN_GAP = 2;
/** Preferred gap: 3 also keeps them from stacking on the 2-column phone grid — where the order allows. */
export const FLAT_PREFERRED_GAP = 3;

/**
 * Keep the popularity order, but space flat products out: never side by side (a hard rule), and three
 * places apart where that only means holding one back a little. Flat products are only ever held
 * back, never pulled forward ahead of more popular ones; a non-flat product steps up to fill the gap.
 * It looks ahead so it never spends the non-flat products early and bunches the last flat ones at
 * the end. If a list simply has too many flat products, it does its best rather than drop any.
 */
/**
 * Always LAST on the range, whatever sells (founder, 5 Nov): the height chart — its preview waits on the drawing's
 * background colour and is the biggest to draw, so it's the last to load, where nobody's waiting on it.
 */
export const PINNED_LAST: readonly string[] = ['heightChart'];
/** The order with the pinned-last products moved to the end (in their pinned order). */
export const pinLast = (order: readonly string[], pinned: readonly string[] = PINNED_LAST): string[] => [...order.filter((k) => !pinned.includes(k)), ...pinned.filter((k) => order.includes(k))];

/** {@link spaceOutFlat}, with the PINNED_LAST products kept at the very end — the flat ones still never side by
 * side: when the spaced-out list ends on a flat product, the latest non-flat that can step down without bringing
 * two flats together sits between it and the pinned tail. */
export function spaceOutFlatPinned<T extends { key: string }>(list: readonly T[]): T[] {
  const tail = PINNED_LAST.flatMap((k) => list.filter((p) => p.key === k));
  const out = spaceOutFlat(list.filter((p) => !PINNED_LAST.includes(p.key)));
  const isFlat = (p: T) => FLAT_PRODUCT_KEYS.has(p.key);
  if (tail.length && isFlat(tail[0]!) && out.length && isFlat(out[out.length - 1]!)) {
    for (let i = out.length - 2; i >= 0; i--) {
      if (isFlat(out[i]!)) continue;
      const moved = [...out.slice(0, i), ...out.slice(i + 1), out[i]!];
      if (moved.every((p, j) => j === 0 || !(isFlat(p) && isFlat(moved[j - 1]!)))) return [...moved, ...tail];
    }
  }
  return [...out, ...tail];
}

export function spaceOutFlat<T extends { key: string }>(list: readonly T[]): T[] {
  const isFlat = (p: T) => FLAT_PRODUCT_KEYS.has(p.key);
  const pending = [...list];
  const out: T[] = [];
  let lastFlat = -Infinity;
  // can `f` flats still be placed >= FLAT_MIN_GAP apart with `n` others, the next place `d` after the last flat?
  const feasible = (f: number, n: number, d: number) => f === 0 || Math.max(0, FLAT_MIN_GAP - d) + (FLAT_MIN_GAP - 1) * (f - 1) <= n;
  const take = (i: number) => {
    const [p] = pending.splice(i, 1);
    if (isFlat(p!)) lastFlat = out.length;
    out.push(p!);
  };
  while (pending.length) {
    const d = out.length - lastFlat; // places since the last flat, counting this one
    const flatsLeft = pending.filter(isFlat).length;
    const othersLeft = pending.length - flatsLeft;
    const firstOther = pending.findIndex((p) => !isFlat(p));
    const head = pending[0]!;
    if (!isFlat(head)) {
      // a non-flat in its turn — unless the flats still to come would then run out of spacers
      const firstFlat = pending.findIndex(isFlat);
      // (only when bringing that flat forward actually rescues the spacing — never just to shuffle)
      if (firstFlat >= 0 && d >= FLAT_MIN_GAP && !feasible(flatsLeft, othersLeft - 1, d + 1) && feasible(flatsLeft - 1, othersLeft, 1)) take(firstFlat);
      else take(0);
      continue;
    }
    // a flat in its turn: placed at the preferred gap; at the minimum gap only if holding it back
    // would leave the rest unplaceable; too close -> the next non-flat steps up
    const canHold = firstOther >= 0 && feasible(flatsLeft, othersLeft - 1, d + 1);
    if (d >= FLAT_PREFERRED_GAP || (d >= FLAT_MIN_GAP && !canHold)) take(0);
    else if (firstOther >= 0) take(firstOther);
    else take(0); // only flats left: best effort
  }
  return out;
}

/**
 * Split the catalogue for the start-creating front-of-shop: the curated Most-Popular
 * grid (sorted by rank), plus "your picks" — products the shopper added (basket qty > 0)
 * that AREN'T already in Most Popular, pinned above it on return from the Full Catalogue.
 * ADDONs are excluded from both (they're upsells, not browse tiles).
 */
export function splitCatalogue(
  products: CatalogueProduct[],
  items: BasketItem[],
): { picks: CatalogueProduct[]; popular: CatalogueProduct[] } {
  const sellable = products.filter(showsAsTile);
  const popular = spaceOutFlatPinned(sellable.filter(isPopular).sort((a, b) => a.popularRank! - b.popularRank!));
  const popularKeys = new Set(popular.map((p) => p.key));
  const picks = sellable.filter((p) => !popularKeys.has(p.key) && productQtyInBasket(items, p) > 0);
  return { picks, popular };
}

// Friendly filter groups (the product category enum → a shopper-facing label).
const GROUP: Record<string, string> = {
  CARD: 'cards & prints', PRINT: 'cards & prints', MUG: 'home', CUSHION: 'home', BLANKET: 'home',
  APPAREL: 'wear', BOOK: 'books', PUZZLE: 'gifts', BAG: 'gifts', FESTIVE: 'festive',
};
export const groupOf = (category: string): string => GROUP[category] ?? 'gifts';

/**
 * Products with no tile of their own: the card PACK is chosen from the greetings card's Size dropdown (one card
 * page, founder 3 Dec 2026), so the range shows ONE card tile. Still a product: its own page, price and basket line.
 */
export const NO_TILE: ReadonlySet<string> = new Set(['cardPack']);
/** A product the catalogue shows as a tile (sellable, and not folded into another product's page). */
export const showsAsTile = (p: { key: string; category: string }): boolean => p.category !== 'ADDON' && !NO_TILE.has(p.key);

/** Case-insensitive AND-search over a product's shopper-visible text. */
export function matchesQuery(p: CatalogueProduct, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [p.label, p.blurb ?? '', p.category, groupOf(p.category), ...p.sizes, ...p.colours].join(' ').toLowerCase();
  return q.split(/\s+/).every((term) => hay.includes(term));
}

/** The full browsable catalogue (all sellable products), filtered by the search query. */
export function filterCatalogue(products: CatalogueProduct[], query: string): CatalogueProduct[] {
  return spaceOutFlat(products.filter((p) => showsAsTile(p) && matchesQuery(p, query)));
}
