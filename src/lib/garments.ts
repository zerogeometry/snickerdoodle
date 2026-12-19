/**
 * The garments — Stanley/Stella organic tees made by Prodigi's UK lab — as ONE source of truth for
 * the catalogue, the colour swatches, the derived product photos and the size-true previews.
 *
 * Kids:  Mini Creator 2.0 (STTK184, Prodigi TEE-SS-STTK909) — 100% organic ringspun cotton.
 *        Front print 260×260mm (3070×3070px @300dpi), the SAME for every size.
 * Adult: Sparker 2.0 heavy unisex (STTU171, Prodigi TEE-SS-STTM559) — 100% organic ringspun.
 *        Front print 320×500mm (3779×5905px @300dpi), the SAME for every size. Prodigi narrowed it
 *        from 396×498mm (the full 16×20″ platen); the weekly spec check caught it on 7 Dec 2026.
 * Kids re-verified against GET /v4.0/products on 2026-10-15; both quote from GB lab uk9.
 */

export interface GarmentColour {
  /** Our colour name (shown to parents, used in skus). */
  name: string;
  /** Prodigi's attribute value for it. */
  attr: string;
  /** Close to the real fabric — for swatches AND the derived product photo. Approximate until the
   * Stanley/Stella colour cards are in hand (to-do: project-office/todo/PRODIGI-APPAREL-CHECKS.md). */
  hex: string;
}

// Royal blue and bright orange came off 19 Dec 2026: Prodigi no longer makes them for UK delivery
// (the weekly spec check). Removing a colour here takes its variants off sale on the next deploy.
export const KIDS_TEE_COLOURS: GarmentColour[] = [
  { name: 'white', attr: 'white', hex: '#ffffff' },
  { name: 'heather grey', attr: 'heather grey', hex: '#a9aaad' },
  { name: 'french navy', attr: 'french navy', hex: '#232c46' },
  { name: 'black', attr: 'black', hex: '#232325' },
  { name: 'anthracite', attr: 'anthracite', hex: '#46484b' },
  { name: 'caribbean blue', attr: 'caribbean blue', hex: '#2fa3b9' },
  { name: 'cotton pink', attr: 'cotton pink', hex: '#f2c5cd' },
  { name: 'ochre', attr: 'ochre', hex: '#cc9a37' },
  { name: 'burgundy', attr: 'burgundy', hex: '#6e2232' },
];

export const ADULT_TEE_COLOURS: GarmentColour[] = [
  { name: 'white', attr: 'white', hex: '#ffffff' },
  { name: 'heather grey', attr: 'heather grey', hex: '#a9aaad' },
  { name: 'french navy', attr: 'french navy', hex: '#232c46' },
  { name: 'black', attr: 'black', hex: '#232325' },
  { name: 'khaki', attr: 'khaki', hex: '#8b8466' },
];

/** A family set is ONE colour for everyone — so only the colours every garment comes in. */
export const FAMILY_SET_COLOURS = KIDS_TEE_COLOURS.filter((c) => ADULT_TEE_COLOURS.some((a) => a.name === c.name)).map((c) => c.name);

// ── Hoodies (range expansion, 2026-10-21) — Stanley/Stella organic, Prodigi lab uk9 ──
// Every colour + size below sandbox-quoted to GB from uk9 (Royal Mail Tracked 48). The Drummer's
// OTHER colours (anthracite, khaki, red, royal blue …) quote from Poland (pl1, £25.12 + £7.20) —
// left out on purpose: UK-made only.
/** Kids: Mini Cruiser 2.0 (STSK180, Prodigi HOOD-SS-STSK911). Front 3070×3070px — same as the kids tee. */
export const KIDS_HOODIE_COLOURS: GarmentColour[] = [
  { name: 'heather grey', attr: 'heather grey', hex: '#a9aaad' },
  { name: 'french navy', attr: 'french navy', hex: '#232c46' },
  { name: 'black', attr: 'black', hex: '#232325' },
  { name: 'cotton pink', attr: 'cotton pink', hex: '#f2c5cd' },
  { name: 'burgundy', attr: 'burgundy', hex: '#6e2232' },
];
export const KIDS_HOODIE_SIZES = ['3-4 years', '5-6 years', '7-8 years', '9-11 years', '12-14 years'];
/** Adult: Drummer 2.0 (STSU168, Prodigi HOOD-SS-STSU812), 85% organic cotton. These colours also list
 * a Polish route (front 3307×4606px), but a GB order quotes from uk9, whose front is 3070×3070px. */
export const ADULT_HOODIE_COLOURS: GarmentColour[] = [
  { name: 'white', attr: 'white', hex: '#ffffff' },
  { name: 'heather grey', attr: 'heather grey', hex: '#a9aaad' },
  { name: 'dark heather grey', attr: 'dark heather grey', hex: '#5d5e62' },
  { name: 'french navy', attr: 'french navy', hex: '#232c46' },
  { name: 'black', attr: 'black', hex: '#232325' },
  { name: 'burgundy', attr: 'burgundy', hex: '#6e2232' },
];
export const ADULT_HOODIE_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];
export const HOODIE_PRINT_MM = { w: 260, h: 260 } as const; // kids AND adult (GB route), 3070×3070px
/** Hoodie flat chest widths (½ chest, mm) for the size-true preview, like the tees'. APPROXIMATE —
 * Stanley/Stella's published charts run a little roomier than the tees (Mini Cruiser 2.0 / Drummer
 * 2.0); confirm against Prodigi's size guide (to-do: PRODIGI-APPAREL-CHECKS.md). Every size is
 * listed so no size falls back to a guess. */
export const KIDS_HOODIE_CHEST_MM: Record<string, number> = { '3-4 years': 340, '5-6 years': 370, '7-8 years': 400, '9-11 years': 430, '12-14 years': 460 };
export const ADULT_HOODIE_CHEST_MM: Record<string, number> = { XS: 510, S: 540, M: 570, L: 600, XL: 630, '2XL': 660, '3XL': 690 };

// ── Christmas jumpers (D24, 2026-10-25) — sweatshirts, not knitwear ──
/** Kids: Stanley/Stella Mini Changer (STSK913, Prodigi SWEAT-SS-STSK913), organic. uk9, Tracked 48 — every
 * size quoted in varsity green 2026-10-25. Front 3070×3070px, the same as the kids tee/hoodie. Varsity green
 * leads (the Christmas colour); the rest are Prodigi's other STSK913 colours. */
export const KIDS_JUMPER_COLOURS: GarmentColour[] = [
  { name: 'varsity green', attr: 'varsity green', hex: '#1f5a3d' },
  { name: 'white', attr: 'white', hex: '#ffffff' },
  { name: 'heather grey', attr: 'heather grey', hex: '#a9aaad' },
  { name: 'french navy', attr: 'french navy', hex: '#232c46' },
  { name: 'black', attr: 'black', hex: '#232325' },
];
export const KIDS_JUMPER_SIZES = KIDS_HOODIE_SIZES;
/** Adult: AWDis JH030 crew sweatshirt (Prodigi GLOBAL-SWEAT-AWD-JH030), 80% cotton / 20% polyester — NOT
 * organic. Prodigi routes it to uk2 (Royal Mail 1st Class, untracked) OR uk9 (Tracked 48) by colour + size,
 * so it is priced on the dearer uk9 postage and never joins a parcel saving. Front 4606×5787px. */
export const ADULT_JUMPER_COLOURS: GarmentColour[] = [
  { name: 'fire red', attr: 'fire red', hex: '#c8202f' },
  { name: 'bottle green', attr: 'bottle green', hex: '#1d4a32' },
];
export const ADULT_JUMPER_SIZES = ['S', 'M', 'L', 'XL', '2XL'];
export const ADULT_JUMPER_PRINT_MM = { w: 390, h: 490 } as const; // 4606×5787px @300dpi
/** Approximate ½-chest widths for the size-true preview — confirm against Prodigi's size guide. */
export const KIDS_JUMPER_CHEST_MM: Record<string, number> = { ...KIDS_HOODIE_CHEST_MM };
export const ADULT_JUMPER_CHEST_MM: Record<string, number> = { S: 510, M: 560, L: 610, XL: 660, '2XL': 710 };

/** The garment products (printed direct-to-garment). */
export const GARMENT_PRODUCT_KEYS = ['kidsTee', 'adultTee', 'babyBodysuit', 'kidsHoodie', 'adultHoodie', 'kidsJumper', 'christmasJumper'] as const;
export const isGarmentKey = (key: string | null | undefined): boolean => !!key && (GARMENT_PRODUCT_KEYS as readonly string[]).includes(key);

const ALL = [...KIDS_TEE_COLOURS, ...ADULT_TEE_COLOURS, ...ADULT_HOODIE_COLOURS, ...KIDS_JUMPER_COLOURS, ...ADULT_JUMPER_COLOURS];
export const garmentHex = (name: string): string | null => ALL.find((c) => c.name === name)?.hex ?? null;

/**
 * The garment colour (of `names`) nearest `hex` — a tee that matches the drawing's background (founder, 5 Nov:
 * "pick the closest colour in the range"). A perceptual ("redmean") RGB distance; null when none has a known hex.
 */
export function nearestGarmentColour(names: readonly string[], hex: string): string | null {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  const [r1, g1, b1] = rgb(hex);
  let best: string | null = null, bestD = Infinity;
  for (const n of names) {
    const h = garmentHex(n);
    if (!h) continue;
    const [r2, g2, b2] = rgb(h);
    const rm = (r1 + r2) / 2;
    const d = (2 + rm / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - rm) / 256) * (b1 - b2) ** 2;
    if (d < bestD) { bestD = d; best = n; }
  }
  return best;
}

/**
 * Coloured garments print with a WHITE UNDERBASE (direct-to-garment): whatever isn't fully
 * see-through prints as solid ink, paper included. White garments print ink only.
 */
export const isDarkGarment = (colour: string | null | undefined): boolean => !!colour && colour !== 'white';

/**
 * Half-chest (flat, armpit to armpit) per size in mm — how big the tee is against the print,
 * which is a FIXED size. From the published Stanley/Stella size charts, rounded; to be confirmed
 * against a sample (to-do: project-office/todo/PRODIGI-APPAREL-CHECKS.md).
 */
export const KIDS_TEE_CHEST_MM: Record<string, number> = {
  '3-4 years': 330,
  '5-6 years': 360,
  '7-8 years': 390,
  '9-11 years': 420,
  '12-14 years': 450,
};
export const ADULT_TEE_CHEST_MM: Record<string, number> = { XS: 495, S: 525, M: 555, L: 585, XL: 615, '2XL': 645 };

export const KIDS_TEE_SIZES = Object.keys(KIDS_TEE_CHEST_MM);
export const ADULT_TEE_SIZES = Object.keys(ADULT_TEE_CHEST_MM);
export const KIDS_TEE_PRINT_MM = { w: 260, h: 260 } as const;
export const ADULT_TEE_PRINT_MM = { w: 320, h: 500 } as const; // 3779×5905px @300dpi (396×498 until Dec 2026)

/** A flat garment photo's measured geometry (scripts/derive-garment-photo-blanks.mjs): the torso's
 * width and centre as fractions of the photo width, the top of the print panel as a fraction of its
 * height, and the photo's own aspect (w/h). */
export interface GarmentPhoto {
  torsoFrac: number;
  centreX: number;
  panelTop: number;
  aspect: number;
}
/**
 * Where the print sits on the flat tee photo (derived/tee-photo*.png), in photo fractions, for a
 * given size: the print at its TRUE physical ratio to that size's chest. Constants are measured
 * from the photo by scripts/derive-garment-photo-blanks.mjs (torso width, centre, the top of the
 * print panel a little below the collar — the drop below the collar is to be confirmed with
 * Prodigi; to-do: PRODIGI-APPAREL-CHECKS.md).
 */
export const TEE_PHOTO: GarmentPhoto = { torsoFrac: 0.4684, centreX: 0.4985, panelTop: 0.272, aspect: 1.0157 };
/** Where a print of `printMm` sits on a flat garment photo for a chest of `chestMm` — at its TRUE
 * physical ratio to that size's chest (photo fractions). */
export function garmentPrintRegion(photo: GarmentPhoto, printMm: { w: number; h: number }, chestMm: number): { x0: number; y0: number; x1: number; y1: number } {
  const w = (photo.torsoFrac * printMm.w) / chestMm;
  const h = w * (printMm.h / printMm.w) * photo.aspect;
  return { x0: photo.centreX - w / 2, y0: photo.panelTop, x1: photo.centreX + w / 2, y1: photo.panelTop + h };
}
export function teePrintRegion(printMm: { w: number; h: number }, chestMm: number): { x0: number; y0: number; x1: number; y1: number } {
  return garmentPrintRegion(TEE_PHOTO, printMm, chestMm);
}
