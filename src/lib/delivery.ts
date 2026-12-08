import { formatShortDate } from './season';
import { addWorkingDays, ukIsoDate } from './working-days';

/**
 * What we can honestly say about delivery. Every price has free delivery baked in, but not every
 * product's standard post is TRACKED: Prodigi sends cards (and card packs) by Guernsey Post and
 * wrapping paper + playing cards by Royal Mail 24/24 — all untracked (sandbox quotes, 2026-10-21).
 * Saying "tracked" for those would be untrue. FOUNDER DECISION PENDING: accept untracked for these,
 * or pay for tracked (+£1.05 on wrapping paper) — if tracked is bought, take the key out of here.
 */
// D24 (2026-10-25): + the plastic ball (uk5, Royal Mail RM24) and the AWDis christmas jumper (Prodigi may
// route it to uk2, Royal Mail 1st Class) — both untracked on Standard.
// 28 Nov 2026: + the mug (the top-to-bottom coloured range ships from uk5 by Royal Mail RM24).
export const UNTRACKED_STANDARD_KEYS: readonly string[] = ['card', 'cardPack', 'wrappingPaper', 'playingCards', 'christmasBauble', 'christmasJumper', 'mug'];

/**
 * Products that go EXPRESS so they're tracked — Prodigi takes ONE shipping method per order, so an order with one
 * goes Express as a whole: phone cases (founder, 21 Oct: "definitely tracked" — their Standard is often untracked
 * Royal Mail 24, uk8). What that adds to the OTHER items' post (sandbox, 5 Nov): mug, ornament, jigsaw, wrapping
 * paper +£1.05 · watch strap +£1.95 · cushion +£2.15 · framed print +£2.90 · kids or adult tee +£6.45 · greetings
 * card +£7.65 · socks +£8.05 — which is why the baby + toddler clothes (uk2: tracked only on Express, DPD £10.75)
 * were NOT added (founder, 5 Nov).
 */
export const EXPRESS_FOR_TRACKING_KEYS: readonly string[] = ['phoneCase'];
/** Products Prodigi has NO Express service for — the dated calendar (lab uk15) and the mug (uk5, sandbox 28 Nov 2026:
 * Express "NotAvailable"). An order with one can't go Express. */
export const NO_EXPRESS_KEYS: readonly string[] = ['calendar', 'mug'];

const isOf = (keys: readonly string[], key: string) => keys.some((k) => key === k || key.startsWith(`${k}-`));

/**
 * The ONE shipping method an order goes by: Express when it carries anything that needs it to be tracked — unless it
 * also carries something with no Express at all (the calendar), when Prodigi would refuse the whole order: then
 * Standard, and those items go by their untracked Standard post in that order (the basket says so: {@link deliveryLine}).
 */
export function shippingMethodFor(keys: readonly string[]): 'Standard' | 'Express' {
  return keys.some((k) => isOf(EXPRESS_FOR_TRACKING_KEYS, k)) && !keys.some((k) => isOf(NO_EXPRESS_KEYS, k)) ? 'Express' : 'Standard';
}

/** Is a parcel's carrier service a TRACKED one ("Royal Mail Standard Tracked", "FedEx … Tracked & Signed", "Evri",
 * "DPD")? Untracked: "Royal Mail RM24", "Guernsey Post Standard". Unknown → untracked (the safe answer). */
export function isTrackedService(s: { carrier: string; service: string }): boolean {
  return /track|signed|evri|dpd|next day/.test(`${s.carrier} ${s.service}`.toLowerCase());
}

/** A product that must travel TRACKED, whatever the rest of the order does (the phone case). */
export const isExpressForTracking = (key: string): boolean => isOf(EXPRESS_FOR_TRACKING_KEYS, key);

/**
 * How an order goes to Prodigi (founder, 26 Nov 2026: "we can't have it so when we need Express for one product,
 * all the products go Express"; "only goes as its own Express order if Standard isn't tracked"):
 *  - no phone case → ONE order, by {@link shippingMethodFor} (Standard);
 *  - a phone case whose Standard post IS tracked (Prodigi's quote, checked at sending) → ONE order, Standard;
 *  - a phone case whose Standard post ISN'T tracked → the case alone as its OWN Express order (always tracked), the
 *    rest Standard in the main order — so nothing else pays Express. Case only → one Express order.
 * `alreadySplit`: the case's Express order already exists (an earlier attempt) — keep the split, never a second case.
 */
export function planShipments(
  lines: ReadonlyArray<{ itemId: string; productKey: string }>,
  caseTrackedOnStandard: boolean,
  alreadySplit = false,
): { main: { itemIds: string[]; shippingMethod: 'Standard' | 'Express' }; split: { itemIds: string[] } | null } {
  const cases = lines.filter((l) => isExpressForTracking(l.productKey)).map((l) => l.itemId);
  const rest = lines.filter((l) => !isExpressForTracking(l.productKey)).map((l) => l.itemId);
  const all = lines.map((l) => l.itemId);
  if (cases.length === 0) return { main: { itemIds: all, shippingMethod: shippingMethodFor(lines.map((l) => l.productKey)) }, split: null };
  if (rest.length === 0) return { main: { itemIds: all, shippingMethod: caseTrackedOnStandard && !alreadySplit ? 'Standard' : 'Express' }, split: null };
  if (caseTrackedOnStandard && !alreadySplit) return { main: { itemIds: all, shippingMethod: 'Standard' }, split: null };
  return { main: { itemIds: rest, shippingMethod: 'Standard' }, split: { itemIds: cases } };
}

/** A product key OR a variant sku (`wrappingPaper-2mroll`). */
export const shipsTracked = (key: string): boolean => !isOf(UNTRACKED_STANDARD_KEYS, key);

/**
 * How long an order takes, in UK WORKING days (founder, 8 Dec 2026: "when is my stuff arriving?").
 *  - LEAD (handling): how long Prodigi takes to make + dispatch it — read from each product's own page on
 *    prodigi.com (8 Dec 2026), product by product, in {@link LEAD_DAYS};
 *  - TRANSIT: the post, by the order's shipping method — the founder's figures: Standard 1–4 working days,
 *    Express 1–2 ({@link TRANSIT_DAYS}).
 * One source for the checkout's arrival dates, the product pages, search engines (`shippingDetails`) and the
 * Merchant feed. Edit here, nowhere else.
 */
export const TRANSIT_DAYS = { Standard: [1, 4], Express: [1, 2] } as const satisfies Record<'Standard' | 'Express', readonly [number, number]>;

/** Make + dispatch, working days, per product we sell — each product page's "Production time" on prodigi.com (read 8 Dec
 * 2026; given in hours, 24h = one working day: the coaster page's "120 hours" also says "within five working days"). */
export const LEAD_DAYS: Record<string, readonly [number, number]> = {
  framedPrint: [3, 3], // “72 hours”, https://www.prodigi.com/products/wall-art/framed-prints/classic-frames/
  multiPhotoFrame: [3, 3], // “72 hours”, https://www.prodigi.com/products/wall-art/framed-prints/multi-photo-frames/
  mug: [3, 3], // “72 hours”, https://www.prodigi.com/products/home-and-living/drinkware/coloured-photo-mugs/
  cushion: [3, 5], // “72-120 hours”, https://www.prodigi.com/products/home-and-living/cushions-and-pillows/cushions/
  blanket: [3, 3], // “72 hours”, https://www.prodigi.com/products/home-and-living/rugs-and-blankets/fleece-blankets/
  kidsTee: [3, 5], // “72-120 hours”, https://www.prodigi.com/products/kids-clothing/kids-t-shirts/stanley-stella-mini-creator-sttk909/
  adultTee: [3, 5], // “72-120 hours”, https://www.prodigi.com/products/mens-clothing/t-shirts/classic/stanley-stella-sparker-sttm559/
  socks: [5, 5], // “120 hours”, https://www.prodigi.com/products/accessories/footwear/ankle-socks/ (+ tube-socks)
  jigsaw: [3, 3], // “72 hours”, https://www.prodigi.com/products/sport-and-games/jigsaw-puzzles/
  playingCards: [3, 3], // “72 hours”, https://www.prodigi.com/products/sport-and-games/playing-cards/
  card: [1, 1], // “24 hours”, https://www.prodigi.com/products/cards-and-stationery/greetings-cards/classic-greetings-cards/
  cardPack: [1, 1], // “24 hours” (the same card)
  calendar: [5, 5], // “120 hours”, https://www.prodigi.com/products/cards-and-stationery/calendars/calendars/
  wrappingPaper: [3, 3], // “72 hours”, https://www.prodigi.com/products/cards-and-stationery/wrapping-paper/wrapping-paper/
  ceramicOrnament: [3, 5], // “72-120 hours”, https://www.prodigi.com/products/home-and-living/christmas/ceramic-christmas-tree-ornaments/
  christmasBauble: [3, 3], // “72 hours”, https://www.prodigi.com/products/home-and-living/christmas/christmas-baubles/
  placemat: [5, 5], // “120 hours”, https://www.prodigi.com/products/home-and-living/kitchen-and-dining/wooden-placemats/
  coaster: [5, 5], // “120 hours”, https://www.prodigi.com/products/home-and-living/kitchen-and-dining/wooden-coasters/ ("within five working days")
  christmasBundle: [5, 5], // the slowest of its placemats, coasters + ornaments
  teaTowel: [3, 5], // “72-120 hours”, https://www.prodigi.com/products/home-and-living/kitchen-and-dining/tea-towels/
  heightChart: [1, 3], // “24-72 hours”, https://www.prodigi.com/products/prints-and-posters/poster-hangers/height-chart/
  phoneCase: [2, 3], // “48-72 hours”, https://www.prodigi.com/products/technology/phone-cases/tough-phone-case/ (+ snap-phone-case)
  watchStrap: [2, 3], // “48-72 hours”, https://www.prodigi.com/products/technology/watch-straps/apple-watch-strap/
};
/** A product we haven't looked up: the slowest lead time we know, so a date is never too early. */
const UNKNOWN_LEAD = (): readonly [number, number] => {
  const all = Object.values(LEAD_DAYS);
  return [Math.max(...all.map((l) => l[0])), Math.max(...all.map((l) => l[1]))] as const;
};

/** The product a line key belongs to (`mug-11oz-blue` → `mug`; a key we sell as-is stays itself). */
const productOf = (key: string): string => Object.keys(LEAD_DAYS).filter((k) => isOf([k], key)).sort((a, b) => b.length - a.length)[0] ?? key.split('-')[0]!;

/** Make + dispatch working days for a product or line key. */
export function leadDays(key: string): readonly [number, number] {
  return LEAD_DAYS[productOf(key)] ?? UNKNOWN_LEAD();
}

/**
 * How ONE line travels, as the customer should hear it: the phone case goes Express (tracked — {@link planShipments}),
 * everything else Standard. (When Prodigi's Standard post for a case is already tracked it goes Standard instead — the
 * founder's rule, 26 Nov — Royal Mail Tracked 48, near enough the same.)
 */
export function lineDelivery(key: string): { method: 'Standard' | 'Express'; lead: readonly [number, number]; transit: readonly [number, number] } {
  const method = isExpressForTracking(key) ? 'Express' : 'Standard';
  return { method, lead: leadDays(key), transit: TRANSIT_DAYS[method] };
}

/** Handling + transit working days for a product — for search engines + the Merchant feed. */
export const deliveryDays = (productKey: string): { handling: [number, number]; transit: [number, number] } => {
  const d = lineDelivery(productKey);
  return { handling: [d.lead[0], d.lead[1]], transit: [d.transit[0], d.transit[1]] };
};

/** When a line should arrive, ordered on `now`: UK dates (YYYY-MM-DD), working days only. */
export function arrivalWindow(key: string, now: Date): { method: 'Standard' | 'Express'; from: string; to: string } {
  const d = lineDelivery(key);
  const today = ukIsoDate(now);
  return { method: d.method, from: addWorkingDays(today, d.lead[0] + d.transit[0]), to: addWorkingDays(today, d.lead[1] + d.transit[1]) };
}

/** Do these lines arrive in different windows (made in different places, by different post)? */
export function arrivesSeparately(keys: readonly string[], now: Date): boolean {
  return new Set(keys.map((k) => { const w = arrivalWindow(k, now); return `${w.from}|${w.to}`; })).size > 1;
}

/** "thu 10 – tue 15 dec" (the same month once), "wed 30 dec – mon 4 jan", or one day. */
export function formatWindow(from: string, to: string): string {
  if (from === to) return formatShortDate(from);
  const [a, b] = [formatShortDate(from), formatShortDate(to)];
  return from.slice(0, 7) === to.slice(0, 7) ? `${a.replace(/ [a-z]+$/, '')} – ${b}` : `${a} – ${b}`;
}

/** The delivery line for one product, or for a basket of them (tracked only if EVERY line is). */
export function deliveryLine(keys: string | readonly string[]): string {
  const list = typeof keys === 'string' ? [keys] : keys;
  // a phone case always travels tracked now (its own Express order when its Standard isn't — planShipments)
  return list.every(shipsTracked) ? 'free tracked delivery' : 'free delivery';
}
