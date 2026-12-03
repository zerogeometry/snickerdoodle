import { and, asc, eq, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import { assets, orderItemArtwork, orderItems, orders, storageObjects } from '@/db/schema';
import { isProdigiConfigured, isSandboxHost, ProdigiError } from '@/server/prodigi/client';
import { prodigiOrderTransport, type CreateOrderRequest, type ProdigiOrderTransport, type ProdigiRecipient, type ProdigiShipment } from '@/server/prodigi/orders';
import { isStripeConfigured, getStripe } from '@/payments/stripe';
import { deleteObject, getObjectBytes, presignProviderIngest, putObject } from '@/storage';
import { frameGridOf, isMultiPhotoFrameKey, slotIndexOf, type FrameGrid } from '@/lib/multi-photo-frame';
import { composeFrameGrid } from '@/server/print/frameGrid';
import { frameGridKey } from './frameGridKey';
import type { DbHandle, Tx } from '@/server/db';
import { assertClearedForPrint, assertPodEgressAllowed, GateError, gateEnv, HELD_FOR_SAFETY_CHECK, type GateEnv } from './gate';
import { startRetentionClockForOrder } from '@/server/retention';
import { sendOrderShipped } from '@/server/orderEmails';
import { alertHandLines } from './handLines';
import { CARD_DECLINED_RETRY_MS, isCardDeclined } from '@/lib/prodigiCard';
import { isExpressForTracking, isTrackedService, planShipments, shippingMethodFor } from '@/lib/delivery';
import { workingMsBetween } from '@/lib/workingTime';
import { giftNoteInsertKey, giftNoteInsertSlot, planGiftNoteInsert, type GiftNoteInsertRecord, type GiftNoteInsertSlot } from './giftNoteInsert';

/**
 * POD ORDER SUBMISSION — the READY → SUBMITTED step (proposal/04 §6, the last leg of
 * the money loop). An order is submitted to Prodigi when it is PAID, has no
 * prodigiOrderId yet, and EVERY personalised line is rendered + gate-cleared (READY).
 *
 * The laws of this module:
 *  1. THE GATE IS RE-ASSERTED PER ASSET, HERE, immediately before the provider-ingestion
 *     URL is minted — handing that URL to the POD IS the egress event. A line whose
 *     asset can no longer be resolved is DENIED by default, never waved through.
 *  2. THE PAYLOAD IS BUILT FROM THE FROZEN LINE SPEC (orderItems.spec — captured at
 *     placeOrder). Never a live variant lookup: a re-seed after payment must not change
 *     what the customer receives.
 *  3. EXACTLY-ONCE: orders.prodigiOrderId is the latch (set only on success) behind a
 *     PAID→FULFILLING claim; Prodigi's `idempotencyKey` (= our order id, remembered by
 *     them indefinitely) makes any re-POST return the SAME order — which is why the
 *     stale-claim recovery sweep is safe.
 *  4. NOTHING STALLS SILENTLY: crashed claims are swept back to PAID; terminal artwork
 *     states fail loudly onto the order row; failures retry with bounded backoff; the
 *     tick summary counts every state.
 */

export interface SubmitSummary {
  considered: number;
  submitted: number;
  waiting: number; // artwork still rendering — try next tick
  blocked: number; // gate refused (or asset unresolvable) at submission time
  failed: number; // transport/validation/render failure — recorded + backed off
  skipped: number; // nothing Prodigi-fulfillable (manual lines only) — parked
  recovered: number; // stale FULFILLING claims swept back to PAID this tick
  orders: { ref: string; status: string; note?: string }[];
}

/** Brand-safe placeholder recipient for the DEV loop (no Stripe → no collected address).
 * Only ever used when BOTH the gate env is SANDBOX and the transport host is the
 * Prodigi sandbox — a fabricated recipient must never reach the live API. */
const SANDBOX_RECIPIENT: ProdigiRecipient = {
  name: 'Snickerdoodle Sandbox',
  address: { line1: '1 Test Lane', townOrCity: 'London', postalOrZipCode: 'NW1 1AA', countryCode: 'GB' },
};

const STALE_CLAIM_MINUTES = 15;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000; // 6h cap for transient failures
const PERMANENT_PARK_MS = 7 * 24 * 60 * 60 * 1000; // 4xx/config failures: park a week (still visible, still eventually retried)
const MANUAL_PARK_MS = 365 * 24 * 60 * 60 * 1000; // manual-only orders never auto-submit

type LineSpec = { sku: string; attributes: Record<string, string>; provider?: string | null; providerSku: string | null; providerConfig: unknown } | null;

/** Provider-controlled/error text can quote our presigned URLs — a bearer credential to
 * a child's print file. Redact WHOLE urls before anything is persisted or returned. */
export function redactUrls(s: string): string {
  return s.replace(/\bhttps?:\/\/[^\s'"]+/gi, '[url redacted]');
}

/** POD_MODE and the transport host must agree — both mismatches are dangerous:
 * SANDBOX-mode against the live host would create REAL (billable) orders; LIVE-mode
 * against the sandbox would silently never fulfil. Checked only for the REAL transport
 * (an injected test fake has no host). */
export function assertProdigiConfigConsistent(env: GateEnv): void {
  const sandboxHost = isSandboxHost();
  if (env.podMode === 'SANDBOX' && !sandboxHost) {
    throw new Error('POD config split-brain: POD_MODE=SANDBOX but PRODIGI_BASE_URL targets a non-sandbox host — refusing to submit');
  }
  if (env.podMode === 'LIVE' && sandboxHost) {
    throw new Error('POD config split-brain: POD_MODE=LIVE but the transport targets the Prodigi sandbox — orders would never fulfil');
  }
}

/**
 * Standard for everything. It's TRACKED for every product in the shop (re-quoted 2026-10-15:
 * Royal Mail Tracked 48, FedEx Tracked & Signed, Evri, DPD) — bar the greetings card, which is
 * untracked post. Jigsaws used to go Express because their Standard service was untracked; it's
 * now Evri Standard 48, tracked (founder: Standard is fine so long as it's tracked).
 *
 * PHONE CASES opt back in (founder, 2026-10-21: "definitely tracked"): their Standard service is
 * often untracked Royal Mail 24 (lab uk8), Express is Royal Mail Tracked (lab uk6). Prodigi takes
 * ONE method per order, so an order with a case goes Express as a whole (+£1.05 to +£8.05 on the
 * other items — src/lib/delivery.ts, sandbox 5 Nov) — simpler and safer than splitting the order. An
 * order with a calendar stays Standard: Prodigi has no Express for it and would refuse the whole order.
 */
export function resolveShippingMethod(productKeys: string[]): 'Standard' | 'Express' {
  return shippingMethodFor(productKeys);
}

/**
 * Which print file goes to which Prodigi print area, for ONE order line (its artwork rows + the
 * FROZEN spec's `printTo`). A single-file line (every product but the calendar: one row, no
 * printArea) fills EVERY area with its one file — 'default' for most, 'front' for garments, both
 * 'jigsaw' + 'lid' for a jigsaw. A PER-AREA line (the dated calendar's cover + 12 months) sends each
 * row's OWN file to its own area — and must cover exactly the areas in printTo, once each, or it is
 * refused here (deny by default: a calendar with a missing month must never reach the printer).
 */
export function printAreaAssets(printTo: string[] | null | undefined, rows: Array<{ printArea: string | null; printObjectId: string }>): Array<{ printArea: string; printObjectId: string }> {
  const areas = printTo?.length ? printTo : ['default'];
  const perArea = rows.filter((r) => r.printArea !== null);
  if (perArea.length === 0) {
    if (rows.length !== 1) throw new Error(`a single-file line has ${rows.length} print files`);
    return areas.map((printArea) => ({ printArea, printObjectId: rows[0]!.printObjectId }));
  }
  if (perArea.length !== rows.length) throw new Error('a line mixes a single file with per-area files');
  const byArea = new Map(perArea.map((r) => [r.printArea!, r.printObjectId]));
  const missing = areas.filter((a) => !byArea.has(a));
  const extra = [...byArea.keys()].filter((a) => !areas.includes(a));
  if (byArea.size !== perArea.length || missing.length || extra.length) {
    throw new Error(`print areas don’t match the product (missing: ${missing.join(', ') || 'none'}; unexpected: ${extra.join(', ') || 'none'})`);
  }
  return areas.map((printArea) => ({ printArea, printObjectId: byArea.get(printArea)! }));
}

/**
 * A MULTI PHOTO FRAME line's squares, in order (square 1 = top-left): one tile per square from its
 * artwork rows (print areas `slot-1`…`slot-N`), N from the FROZEN size + orientation. null = not a frame line (no
 * slot rows). Deny by default: a missing, doubled or unexpected square, or slot rows mixed with any
 * other kind, is refused — a frame with a hole must never reach the printer. The tiles are composed
 * into the ONE file for Prodigi's 'default' area at submit (composeFrameGrid).
 */
export function frameSlotTiles(attrs: { size?: string; orientation?: string } | null | undefined, rows: Array<{ printArea: string | null; printObjectId: string }>): { grid: FrameGrid; tiles: string[] } | null {
  const slotRows = rows.filter((r) => slotIndexOf(r.printArea) !== null);
  if (slotRows.length === 0) return null;
  if (slotRows.length !== rows.length) throw new Error('a frame line mixes its squares with other print files');
  const grid = frameGridOf(attrs?.size, attrs?.orientation);
  if (!grid) throw new Error(`a frame line of an unknown size (${attrs?.size ?? 'none'})`);
  const count = grid.cols * grid.rows;
  const tiles: Array<string | undefined> = Array.from({ length: count }, () => undefined);
  for (const r of slotRows) {
    const i = slotIndexOf(r.printArea)!;
    if (i >= count || tiles[i] !== undefined) throw new Error(`a ${grid.size} frame has an unexpected or doubled square (${r.printArea})`);
    tiles[i] = r.printObjectId;
  }
  const missing = tiles.flatMap((t, i) => (t === undefined ? [i + 1] : []));
  if (missing.length) throw new Error(`a ${grid.size} frame is missing square${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`);
  return { grid, tiles: tiles as string[] };
}

/** Is this frozen line spec fulfilled by Prodigi? (Legacy specs lack `provider`; for
 * those a providerSku is the best signal.) */
function isProdigiLine(spec: LineSpec): boolean {
  if (!spec?.providerSku) return false;
  return spec.provider ? spec.provider === 'PRODIGI' : true;
}

/**
 * Sweep 1 — STALE CLAIMS: a crash between the PAID→FULFILLING claim and the
 * prodigiOrderId write would otherwise strand a paid order invisibly (submit only
 * looks at PAID; sync only at FULFILLING+id). Revert claims older than N minutes to
 * PAID; the retry re-POSTs with the same idempotencyKey and gets the SAME order back.
 */
async function recoverStaleClaims(db: DbHandle, onlyOrderIds?: string[]): Promise<{ recovered: number; refs: string[] }> {
  const cutoff = new Date(Date.now() - STALE_CLAIM_MINUTES * 60 * 1000);
  const rows = await db
    .update(orders)
    .set({ status: 'PAID', submitError: 'recovered: submission was interrupted mid-flight — retrying' })
    .where(
      and(
        eq(orders.status, 'FULFILLING'),
        isNull(orders.prodigiOrderId),
        or(isNull(orders.claimedAt), lt(orders.claimedAt, cutoff)),
        ...(onlyOrderIds ? [inArray(orders.id, onlyOrderIds)] : []),
      ),
    )
    .returning({ ref: orders.ref });
  return { recovered: rows.length, refs: rows.map((r) => r.ref) };
}

/** The order's note for held lines: a safety check outranks the egress gate (it needs a reviewer). */
function blockedReason(lineErrors: Array<string | null>): string {
  return lineErrors.some((m) => m === HELD_FOR_SAFETY_CHECK)
    ? 'held: a keepsake on this order is waiting for a safety check'
    : 'waiting on the child-image egress gate (LG3/LG6)';
}

/**
 * Sweep 2 — BLOCKED_GATE RELEASE (the sweep worker.ts always promised): when the gate
 * env flips green, blocked artwork of PAID orders is re-checked; passing rows go back
 * to READY (already rendered) or PENDING (needs a render). Refusing rows stay put.
 */
export async function releaseBlockedArtwork(db: DbHandle, opts?: { env?: GateEnv; limit?: number; onlyOrderIds?: string[] }): Promise<{ released: number }> {
  const env = opts?.env ?? gateEnv();
  const rows = await db
    .select({ artworkId: orderItemArtwork.id, assetId: orderItemArtwork.assetId, printObjectId: orderItemArtwork.printObjectId })
    .from(orderItemArtwork)
    .innerJoin(orderItems, eq(orderItems.id, orderItemArtwork.orderItemId))
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(
      and(
        eq(orders.status, 'PAID'),
        eq(orderItemArtwork.status, 'BLOCKED_GATE'),
        ...(opts?.onlyOrderIds ? [inArray(orders.id, opts.onlyOrderIds)] : []),
      ),
    )
    .limit(opts?.limit ?? 50);

  let released = 0;
  for (const row of rows) {
    if (!row.assetId) continue; // unresolvable asset stays blocked — deny by default
    const [a] = await db.select({ childSubjectId: assets.childSubjectId, kind: assets.kind, isBrandSafeFixture: assets.isBrandSafeFixture, moderationStatus: assets.moderationStatus }).from(assets).where(eq(assets.id, row.assetId));
    if (!a) continue;
    try {
      assertClearedForPrint(a); // a keepsake held for review stays held until it's CLEAR
      await assertPodEgressAllowed(db, { childSubjectId: a.childSubjectId, kind: a.kind, isBrandSafeFixture: a.isBrandSafeFixture }, env);
    } catch (e) {
      if (e instanceof GateError) continue; // still red — correctly waiting
      throw e;
    }
    await db
      .update(orderItemArtwork)
      .set({ status: row.printObjectId ? 'READY' : 'PENDING', renderError: null })
      .where(eq(orderItemArtwork.id, row.artworkId));
    released++;
  }
  return { released };
}

export async function submitReadyOrders(
  db: DbHandle,
  opts?: {
    limit?: number;
    env?: GateEnv;
    transport?: ProdigiOrderTransport;
    onlyOrderIds?: string[];
    /** The gift-note insert switch; undefined = read GIFT_NOTE_INSERT (OFF unless set). Tests pin it. */
    giftNoteSlot?: GiftNoteInsertSlot | null;
  },
): Promise<SubmitSummary> {
  const env = opts?.env ?? gateEnv();
  const transport = opts?.transport ?? prodigiOrderTransport;
  // The consistency check validates the REAL config; an injected fake has no host.
  if (!opts?.transport) assertProdigiConfigConsistent(env);
  const limit = opts?.limit ?? 25;
  const giftNoteSlot = opts?.giftNoteSlot !== undefined ? opts.giftNoteSlot : giftNoteInsertSlot();
  const summary: SubmitSummary = { considered: 0, submitted: 0, waiting: 0, blocked: 0, failed: 0, skipped: 0, recovered: 0, orders: [] };

  const swept = await recoverStaleClaims(db, opts?.onlyOrderIds);
  summary.recovered = swept.recovered;
  for (const ref of swept.refs) summary.orders.push({ ref, status: 'recovered', note: 'stale claim swept back to PAID' });

  const now = new Date();
  const candidates = await db
    .select({
      id: orders.id,
      ref: orders.ref,
      shippingAddress: orders.shippingAddress,
      stripeSessionId: orders.stripeSessionId,
      submitAttempts: orders.submitAttempts,
      isGift: orders.isGift,
      giftNote: orders.giftNote,
      giftFromName: orders.giftFromName,
      prodigiSplitOrderId: orders.prodigiSplitOrderId,
    })
    .from(orders)
    .where(
      and(
        eq(orders.status, 'PAID'),
        isNull(orders.prodigiOrderId),
        or(isNull(orders.nextSubmitAttemptAt), lte(orders.nextSubmitAttemptAt, now)),
        ...(opts?.onlyOrderIds ? [inArray(orders.id, opts.onlyOrderIds)] : []),
      ),
    )
    // Oldest first: a burst of failures can never starve a newly paid order forever.
    .orderBy(asc(orders.paidAt), asc(orders.createdAt))
    .limit(limit);

  for (const order of candidates) {
    summary.considered++;
    try {
      const note = await submitOne(db, order, env, transport, summary, giftNoteSlot);
      if (note) summary.orders.push(note);
    } catch (e) {
      // One poisoned order must never abort the tick for the rest of the batch.
      const msg = redactUrls((e as Error).message).slice(0, 500);
      summary.failed++;
      summary.orders.push({ ref: order.ref, status: 'failed', note: msg });
      await parkFailure(db, order.id, order.submitAttempts, msg, 'transient').catch(() => {});
    }
  }
  return summary;
}

/** Record a failure + schedule the next attempt (exponential backoff for transient
 * faults; a week's park for permanent-looking ones; every 15 minutes while the Prodigi card is
 * declined, so orders go within minutes of it being sorted). The order STAYS visible: PAID +
 * submitError + a future nextSubmitAttemptAt — never a hidden terminal state. */
async function parkFailure(db: DbHandle, orderId: string, attempts: number, message: string, kind: 'transient' | 'permanent' | 'card-declined'): Promise<void> {
  const nextMs = kind === 'card-declined' ? CARD_DECLINED_RETRY_MS : kind === 'permanent' ? PERMANENT_PARK_MS : Math.min(2 ** (attempts + 1) * 60 * 1000, MAX_BACKOFF_MS);
  await db
    .update(orders)
    .set({ submitError: message, submitAttempts: attempts + 1, nextSubmitAttemptAt: new Date(Date.now() + nextMs) })
    .where(eq(orders.id, orderId));
}

async function submitOne(
  db: DbHandle,
  order: {
    id: string;
    ref: string;
    shippingAddress: { name: string; line1: string; line2?: string | null; townOrCity: string; postcode: string; countryCode: string } | null;
    stripeSessionId: string | null;
    submitAttempts: number;
    isGift: boolean;
    giftNote: string | null;
    giftFromName: string | null;
    prodigiSplitOrderId?: string | null;
  },
  env: GateEnv,
  transport: ProdigiOrderTransport,
  summary: SubmitSummary,
  giftNoteSlot: GiftNoteInsertSlot | null,
): Promise<{ ref: string; status: string; note?: string }> {
  // Load the order's lines + their artwork state.
  const lines = await db
    .select({
      itemId: orderItems.id,
      productKey: orderItems.productKey,
      qty: orderItems.qty,
      spec: orderItems.spec,
      artworkId: orderItemArtwork.id,
      artworkStatus: orderItemArtwork.status,
      renderError: orderItemArtwork.renderError,
      printObjectId: orderItemArtwork.printObjectId,
      assetId: orderItemArtwork.assetId,
      printArea: orderItemArtwork.printArea,
    })
    .from(orderItems)
    .leftJoin(orderItemArtwork, eq(orderItemArtwork.orderItemId, orderItems.id))
    .where(eq(orderItems.orderId, order.id));

  // A line is Prodigi-fulfillable when its FROZEN spec says PRODIGI and it carries
  // artwork. Manual lines (gift wrap) and artless add-ons are not the POD's.
  const fulfillable = lines.filter((l) => isProdigiLine(l.spec as LineSpec) && l.artworkId);
  if (fulfillable.length === 0) {
    // Nothing for the POD — park it out of the candidate batch (a gift-wrap-only order
    // is the founder's to fulfil by hand) and say so once, loudly.
    summary.skipped++;
    await db.update(orders).set({ nextSubmitAttemptAt: new Date(Date.now() + MANUAL_PARK_MS) }).where(eq(orders.id, order.id));
    await alertHandLines(db, order, lines.map((l) => l.productKey), 'hand-only');
    return { ref: order.ref, status: 'skipped', note: 'no Prodigi-fulfillable lines — manual fulfilment' };
  }

  // TERMINAL artwork states fail LOUDLY onto the order row — they are not 'waiting'.
  const terminal = fulfillable.filter((l) => l.artworkStatus === 'RENDER_FAILED' || l.artworkStatus === 'CANCELLED');
  if (terminal.length > 0) {
    const msg = redactUrls(`artwork render failed: ${terminal.map((l) => l.renderError ?? l.artworkStatus).join('; ')}`).slice(0, 500);
    summary.failed++;
    await parkFailure(db, order.id, order.submitAttempts, msg, 'permanent');
    return { ref: order.ref, status: 'failed', note: msg };
  }
  const gateBlocked = fulfillable.filter((l) => l.artworkStatus === 'BLOCKED_GATE');
  if (gateBlocked.length > 0) {
    // Correctly waiting (LG3/LG6, or a safety check) — the release sweep owns recovery; make it visible.
    summary.blocked++;
    await db.update(orders).set({ submitError: blockedReason(gateBlocked.map((l) => l.renderError)) }).where(eq(orders.id, order.id));
    return { ref: order.ref, status: 'blocked', note: 'artwork blocked by the egress gate' };
  }

  // Anything else not yet READY is genuinely in-flight rendering — try next tick.
  if (!fulfillable.every((l) => l.artworkStatus === 'READY' && l.printObjectId)) {
    summary.waiting++;
    return { ref: order.ref, status: 'waiting', note: 'artwork not all READY' };
  }

  // DENY BY DEFAULT: every fulfillable line must resolve to a REAL asset row the gate
  // can judge. A null assetId (or a vanished row) is an egress refusal, not a pass.
  const missingAsset = fulfillable.filter((l) => !l.assetId);
  const assetIds = [...new Set(fulfillable.map((l) => l.assetId).filter((id): id is string => Boolean(id)))];
  const assetRows =
    assetIds.length > 0
      ? await db.select({ id: assets.id, childSubjectId: assets.childSubjectId, kind: assets.kind, isBrandSafeFixture: assets.isBrandSafeFixture, moderationStatus: assets.moderationStatus }).from(assets).where(inArray(assets.id, assetIds))
      : [];
  if (missingAsset.length > 0 || assetRows.length !== assetIds.length) {
    const affected = fulfillable.filter((l) => !l.assetId || !assetRows.some((a) => a.id === l.assetId)).map((l) => l.artworkId!);
    await db.update(orderItemArtwork).set({ status: 'BLOCKED_GATE', renderError: 'source asset unresolvable — egress denied' }).where(inArray(orderItemArtwork.id, affected));
    summary.blocked++;
    await parkFailure(db, order.id, order.submitAttempts, 'a line has no resolvable source asset — egress denied by default', 'permanent');
    return { ref: order.ref, status: 'blocked', note: 'unresolvable source asset — egress denied' };
  }

  // RE-ASSERT THE GATE per asset, now, at the egress moment. READY was the state at
  // render time; the env (POD_MODE / LG3) may have changed since — and so may the keepsake's
  // moderation (reported or re-screened after it rendered): content safety is re-checked too.
  for (const a of assetRows) {
    try {
      assertClearedForPrint(a);
      await assertPodEgressAllowed(db, { childSubjectId: a.childSubjectId, kind: a.kind, isBrandSafeFixture: a.isBrandSafeFixture }, env);
    } catch (e) {
      if (e instanceof GateError) {
        const blockedArtwork = fulfillable.filter((l) => l.assetId === a.id).map((l) => l.artworkId!);
        await db.update(orderItemArtwork).set({ status: 'BLOCKED_GATE', renderError: e.message }).where(inArray(orderItemArtwork.id, blockedArtwork));
        await db.update(orders).set({ submitError: blockedReason([e.message]) }).where(eq(orders.id, order.id));
        summary.blocked++;
        return { ref: order.ref, status: 'blocked', note: e.message };
      }
      throw e;
    }
  }

  // Recipient: the Stripe-collected address; else backfill from the Checkout Session
  // (webhook version drift / missed capture); else the sandbox placeholder — which may
  // NEVER travel to a non-sandbox host.
  let shippingAddress = order.shippingAddress;
  if (!shippingAddress && order.stripeSessionId && isStripeConfigured()) {
    try {
      const session = await getStripe().checkout.sessions.retrieve(order.stripeSessionId);
      const ship = session.collected_information?.shipping_details ?? null;
      if (ship?.address?.line1 && ship.address.city && ship.address.postal_code && ship.address.country) {
        shippingAddress = {
          name: ship.name,
          line1: ship.address.line1,
          line2: ship.address.line2 ?? null,
          townOrCity: ship.address.city,
          postcode: ship.address.postal_code,
          countryCode: ship.address.country,
        };
        await db.update(orders).set({ shippingAddress }).where(eq(orders.id, order.id));
      }
    } catch {
      // fall through to the loud no-address failure below
    }
  }

  let recipient: ProdigiRecipient;
  if (shippingAddress) {
    recipient = {
      name: shippingAddress.name,
      address: {
        line1: shippingAddress.line1,
        line2: shippingAddress.line2 ?? undefined,
        townOrCity: shippingAddress.townOrCity,
        postalOrZipCode: shippingAddress.postcode,
        countryCode: shippingAddress.countryCode,
      },
    };
  } else if (env.podMode === 'SANDBOX' && isSandboxHost()) {
    recipient = SANDBOX_RECIPIENT;
  } else {
    summary.failed++;
    await parkFailure(db, order.id, order.submitAttempts, 'no shipping address on a LIVE order', 'permanent');
    return { ref: order.ref, status: 'failed', note: 'no shipping address' };
  }

  // ONE Prodigi item per order line, whatever its artwork rows: a calendar's 13 pages are one item
  // with 13 assets. Its print areas are checked BEFORE the claim — a mismatch is a permanent refusal.
  const byItem = new Map<string, typeof fulfillable>();
  for (const l of fulfillable) byItem.set(l.itemId, [...(byItem.get(l.itemId) ?? []), l]);
  const itemAssets = new Map<string, Array<{ printArea: string; printObjectId: string }>>();
  // a multi photo frame: its squares' tiles, composed into the ONE file below (after the claim)
  const frameItems = new Map<string, { grid: FrameGrid; tiles: string[]; printTo: string[] }>();
  try {
    for (const [itemId, rows] of byItem) {
      const spec = rows[0]!.spec as NonNullable<LineSpec>;
      const cfg = (spec.providerConfig ?? null) as { printTo?: string[] } | null;
      const flat = rows.map((r) => ({ printArea: r.printArea, printObjectId: r.printObjectId! }));
      const frame = frameSlotTiles(spec.attributes, flat);
      if (frame) {
        if (!isMultiPhotoFrameKey(rows[0]!.productKey)) throw new Error('square print files on a line that isn’t a multi photo frame');
        frameItems.set(itemId, { ...frame, printTo: cfg?.printTo?.length ? cfg.printTo : ['default'] });
        continue;
      }
      itemAssets.set(itemId, printAreaAssets(cfg?.printTo, flat));
    }
  } catch (e) {
    const msg = redactUrls((e as Error).message).slice(0, 500);
    summary.failed++;
    await parkFailure(db, order.id, order.submitAttempts, msg, 'permanent');
    return { ref: order.ref, status: 'failed', note: msg };
  }

  // provisional — the plan below (after Prodigi's tracked check) records how it really goes
  const shippingMethod = resolveShippingMethod(fulfillable.map((l) => l.productKey));

  // CLAIM: PAID → FULFILLING (stamped), guarded on the current status so overlapping
  // ticks can't double-submit.
  const claimed = await db
    .update(orders)
    .set({ status: 'FULFILLING', shippingMethod, submitError: null, claimedAt: new Date() })
    .where(and(eq(orders.id, order.id), eq(orders.status, 'PAID')))
    .returning({ id: orders.id });
  if (claimed.length === 0) return { ref: order.ref, status: 'skipped', note: 'claimed by another tick' };

  let latched = false; // prodigiOrderId persisted — after this, NEVER revert to PAID
  let insertStored = false; // a gift-note insert file was written for this attempt
  const framesStored: string[] = []; // composed multi-photo-frame files written for this attempt
  try {
    // Mint provider-ingestion URLs (the gate above authorised this) + build the payload
    // from the FROZEN spec — sku/attributes exactly as sold, never a live lookup.
    const printObjectIds = fulfillable.map((l) => l.printObjectId!);
    const objectRows = await db
      .select({ id: storageObjects.id, key: storageObjects.key })
      .from(storageObjects)
      .where(inArray(storageObjects.id, printObjectIds));
    const keyByObjectId = new Map(objectRows.map((o) => [o.id, o.key]));

    const items: CreateOrderRequest['items'] = [];
    for (const [itemId, rows] of byItem) {
      const l = rows[0]!;
      const spec = l.spec as NonNullable<LineSpec>;
      const cfg = (spec.providerConfig ?? null) as { prodigiAttrs?: Record<string, string>; printTo?: string[] } | null;
      // one URL per distinct print file (a single-file line's one file may fill several areas)
      const urlByObject = new Map<string, string>();
      const assets: Array<{ printArea: string; url: string }> = [];
      const frame = frameItems.get(itemId);
      if (frame) {
        // A MULTI PHOTO FRAME: its squares' tiles (every one gate-cleared above) composed in-VPC into
        // the ONE print file at Prodigi's exact pixels, kept just long enough for Prodigi to fetch it.
        const tiles: Buffer[] = [];
        for (const id of frame.tiles) {
          const key = keyByObjectId.get(id);
          if (!key) throw new Error(`print object ${id} has no storage key`);
          tiles.push(await getObjectBytes(key));
        }
        const fileKey = frameGridKey(order.id, itemId);
        await putObject(fileKey, await composeFrameGrid(frame.grid, tiles), 'image/png');
        framesStored.push(fileKey);
        const url = await presignProviderIngest(fileKey);
        for (const printArea of frame.printTo) assets.push({ printArea, url });
      }
      for (const a of itemAssets.get(itemId) ?? []) {
        if (!urlByObject.has(a.printObjectId)) {
          const key = keyByObjectId.get(a.printObjectId);
          if (!key) throw new Error(`print object ${a.printObjectId} has no storage key`);
          urlByObject.set(a.printObjectId, await presignProviderIngest(key));
        }
        assets.push({ printArea: a.printArea, url: urlByObject.get(a.printObjectId)! });
      }
      items.push({
        merchantReference: itemId,
        sku: spec.providerSku!,
        copies: l.qty,
        // The print file IS the full bleed canvas (renderer output) — fill exactly.
        sizing: 'fillPrintArea',
        ...(cfg?.prodigiAttrs ? { attributes: cfg.prodigiAttrs } : {}),
        // The print areas this SKU needs, from the FROZEN spec (catalogue `printTo`): 'default' for
        // most (incl. the DUAL cushions' one 2:1 double-wide area — DUAL-CUSHION-fulfilment.md),
        // 'front' for the garments, and BOTH 'jigsaw' + 'lid' for a jigsaw (same picture; Prodigi
        // fills each). Re-verified for every SKU against the sandbox product specs, 2026-10-15; the
        // catalogue sync warns if a SKU gains a required area we don't fill. The dated CALENDAR sends
        // a DIFFERENT file to each of its 13 areas (cover + months) — printAreaAssets above.
        assets,
      });
    }

    // HOW IT SHIPS (founder, 26 Nov 2026): a phone case whose Standard post isn't tracked goes as its OWN Express order,
    // so the rest of the basket isn't sent Express; tracked on Standard (Prodigi's quote, asked now) → one Standard order.
    const productKeyOf = new Map(fulfillable.map((l) => [l.itemId, l.productKey]));
    const caseItems = items.filter((i) => isExpressForTracking(productKeyOf.get(i.merchantReference!) ?? ''));
    const alreadySplit = !!order.prodigiSplitOrderId;
    const caseTracked = caseItems.length > 0 && !alreadySplit ? await caseTrackedOnStandard(transport, caseItems, recipient.address.countryCode) : false;
    const plan = planShipments([...productKeyOf].map(([itemId, productKey]) => ({ itemId, productKey })), caseTracked, alreadySplit);
    const mainItems = items.filter((i) => plan.main.itemIds.includes(i.merchantReference!));
    const mainMethod = plan.main.shippingMethod;
    await db.update(orders).set({ shippingMethod: plan.split ? 'Standard + Express (phone case on its own)' : mainMethod }).where(eq(orders.id, order.id));
    if (plan.split) {
      // The case's own Express order FIRST, its id kept straight away: if the main order then fails, the retry sends
      // the case again with the SAME idempotency key — Prodigi returns the same order, never a second case.
      const splitItems = items.filter((i) => plan.split!.itemIds.includes(i.merchantReference!));
      const caseOrder = await transport.createOrder({ merchantReference: `${order.ref}-case`, shippingMethod: 'Express', idempotencyKey: `${order.id}:case`, recipient, items: splitItems });
      if (caseOrder.order.id !== order.prodigiSplitOrderId) await db.update(orders).set({ prodigiSplitOrderId: caseOrder.order.id }).where(eq(orders.id, order.id));
    }

    // PLAN C9 — the printed gift note, ONLY when the switch is on (GIFT_NOTE_INSERT; OFF by default).
    // Re-screened, first name only, per-lab checked; it can skip itself but never fails the order.
    const insert = await planGiftNoteInsert({
      slot: giftNoteSlot,
      order,
      quote: {
        shippingMethod: mainMethod,
        destinationCountryCode: recipient.address.countryCode,
        items: mainItems.map((i) => ({ sku: i.sku, copies: i.copies, attributes: i.attributes, printAreas: [...new Set(i.assets.map((a) => a.printArea))] })),
      },
      quoteInserts: transport.quoteInserts ? (req) => transport.quoteInserts!(req) : undefined,
      store: async (key, png) => {
        await putObject(key, png, 'image/png');
        insertStored = true;
        return presignProviderIngest(key);
      },
    });
    let insertRecord: GiftNoteInsertRecord | null = insert.record;

    const request: CreateOrderRequest = {
      merchantReference: order.ref,
      shippingMethod: mainMethod,
      idempotencyKey: order.id, // stable + complex; Prodigi returns the SAME order on retry
      recipient,
      items: mainItems,
    };
    let result: Awaited<ReturnType<ProdigiOrderTransport['createOrder']>>;
    try {
      result = await transport.createOrder(insert.branding ? { ...request, branding: insert.branding } : request);
    } catch (e) {
      // Prodigi checks insert files too. If it turned the order down WITH the insert, try once more
      // WITHOUT it: the parcel matters more than the note. A refusal that wasn't about the insert
      // fails again and goes through the normal failure path.
      if (!insert.branding || !(e instanceof ProdigiError) || e.status < 400 || e.status >= 500) throw e;
      result = await transport.createOrder(request);
      insertRecord = { ...insertRecord!, status: 'skipped', why: `Prodigi turned the order down with it, so it went without: ${redactUrls(e.message).slice(0, 200)}` };
      await deleteObject(giftNoteInsertKey(order.id)).catch(() => {});
      insertStored = false;
    }

    await db
      .update(orders)
      .set({ prodigiOrderId: result.order.id, submitError: null, submitAttempts: 0, nextSubmitAttemptAt: null, giftNoteInsert: insertRecord })
      .where(eq(orders.id, order.id));
    latched = true;
    await db
      .update(orderItemArtwork)
      .set({ status: 'SUBMITTED' })
      .where(inArray(orderItemArtwork.id, fulfillable.map((l) => l.artworkId!)));
    summary.submitted++;
    // anything the printer doesn't make (gift wrap) rode along — never drop it silently
    await alertHandLines(db, order, lines.filter((l) => !fulfillable.includes(l)).map((l) => l.productKey), 'with-printed-items');
    const issueNote =
      result.outcome === 'createdwithissues'
        ? 'created with issues — watch the status sync'
        : result.outcome === 'onhold'
          ? 'created ON HOLD at Prodigi — release it in their dashboard'
          : undefined;
    if (issueNote) await db.update(orders).set({ submitError: issueNote }).where(eq(orders.id, order.id));
    return { ref: order.ref, status: 'submitted', note: issueNote };
  } catch (e) {
    const raw = e as Error;
    const msg = redactUrls(raw.message).slice(0, 500);
    if (latched) {
      // Prodigi HAS the order — never revert; record the bookkeeping failure and let
      // the status sync own it (its branches tolerate artwork still in READY).
      await db.update(orders).set({ submitError: `post-submit bookkeeping failed: ${msg}` }).where(eq(orders.id, order.id));
      summary.failed++;
      return { ref: order.ref, status: 'failed', note: `post-submit bookkeeping failed: ${msg}` };
    }
    // This attempt's insert file goes with it (the next attempt makes a fresh one).
    if (insertStored) await deleteObject(giftNoteInsertKey(order.id)).catch(() => {});
    // …and so do its composed frame files (the next attempt composes them again).
    for (const k of framesStored) await deleteObject(k).catch(() => {});
    // Revert the claim — guarded so it can never un-claim a latched order — and back off.
    // a declined Prodigi card isn't the order's fault, whatever the HTTP status: try again soon, and the admin app
    // raises one urgent "your Prodigi card was declined" alert for every order it holds up (src/server/admin/needs.ts)
    const kind = isCardDeclined(msg) ? 'card-declined' : e instanceof ProdigiError && raw && (e as ProdigiError).status >= 400 && (e as ProdigiError).status < 500 ? 'permanent' : 'transient';
    await db
      .update(orders)
      .set({ status: 'PAID' })
      .where(and(eq(orders.id, order.id), eq(orders.status, 'FULFILLING'), isNull(orders.prodigiOrderId)));
    // a case already sent on its own is at Prodigi whatever happens next — say so, plainly, on the order
    const [split] = await db.select({ id: orders.prodigiSplitOrderId }).from(orders).where(eq(orders.id, order.id));
    const shown = split?.id ? `${msg} — NOTE: the phone case already went to Prodigi as its own order (${split.id})` : msg;
    await parkFailure(db, order.id, order.submitAttempts, shown.slice(0, 600), kind);
    summary.failed++;
    return { ref: order.ref, status: 'failed', note: shown };
  }
}

/** Would these phone-case items go TRACKED by Prodigi's Standard post (to this country)? Asked of Prodigi's own quote at
 * the moment of sending. Can't tell (no quote call, an error, an unknown service) → false: the case goes Express. */
async function caseTrackedOnStandard(transport: ProdigiOrderTransport, items: CreateOrderRequest['items'], countryCode: string): Promise<boolean> {
  if (!transport.quoteShipping) return false;
  try {
    const ships = await transport.quoteShipping({
      shippingMethod: 'Standard',
      destinationCountryCode: countryCode,
      items: items.map((i) => ({ sku: i.sku, copies: i.copies, attributes: i.attributes, printAreas: [...new Set(i.assets.map((a) => a.printArea))] })),
    });
    return ships.length > 0 && ships.every(isTrackedService);
  } catch {
    return false;
  }
}

// ── Status sync: Prodigi → our order/tracking ────────────────────────────────

export interface SyncSummary {
  checked: number;
  shipped: number;
  cancelled: number;
  inProgress: number;
  midSubmit: number; // FULFILLING without a prodigiOrderId (mid-flight or crashed — the sweep owns these)
  stalled: number; // FULFILLING for suspiciously long — surfaced loudly
  orders: { ref: string; stage: string; note?: string }[];
}

/** In progress this long is worth a look. Saturdays and Sundays aren't counted, as the labs don't print then
 * (founder, 30 Nov 2026: an order sent on a Thursday night set the alert off over the weekend). A problem Prodigi
 * reports, or a part-cancelled order, never waits for this. */
const STALL_HOURS = 72;

/**
 * Poll Prodigi for FULFILLING orders and reflect reality back: Complete → SHIPPED
 * (+ carrier/tracking stored), Cancelled → CANCELLED. Idempotent — re-running on a
 * shipped order is a no-op because it's no longer FULFILLING. One order's failure
 * never aborts the rest. (Prodigi callbacks are unsigned CloudEvents, so when we add
 * them they'll only *trigger* this sync — the source of truth is a direct GET by id.)
 */
export async function syncSubmittedOrders(
  db: DbHandle,
  opts?: { limit?: number; transport?: ProdigiOrderTransport; onlyOrderIds?: string[]; now?: Date },
): Promise<SyncSummary> {
  const now = opts?.now ?? new Date();
  const transport = opts?.transport ?? prodigiOrderTransport;
  const limit = opts?.limit ?? 50;
  const summary: SyncSummary = { checked: 0, shipped: 0, cancelled: 0, inProgress: 0, midSubmit: 0, stalled: 0, orders: [] };

  const rows = await db
    .select({ id: orders.id, ref: orders.ref, prodigiOrderId: orders.prodigiOrderId, prodigiSplitOrderId: orders.prodigiSplitOrderId, claimedAt: orders.claimedAt, giftNoteInsert: orders.giftNoteInsert })
    .from(orders)
    .where(and(eq(orders.status, 'FULFILLING'), ...(opts?.onlyOrderIds ? [inArray(orders.id, opts.onlyOrderIds)] : [])))
    .orderBy(asc(orders.claimedAt))
    .limit(limit);

  for (const row of rows) {
    if (!row.prodigiOrderId) {
      summary.midSubmit++; // visible even before the recovery sweep fires
      continue;
    }
    summary.checked++;
    try {
      // the main Prodigi order, and the phone case's own one when it went separately: the customer's order has shipped
      // only when BOTH have; either one cancelled is a person's call, never silently "cancelled" or "shipped"
      const parts = [await transport.getOrder(row.prodigiOrderId), ...(row.prodigiSplitOrderId ? [await transport.getOrder(row.prodigiSplitOrderId)] : [])];
      const stages = parts.map((p) => p.status?.stage ?? '');
      const stage = stages.every((x) => x === 'Complete') ? 'Complete' : stages.every((x) => x === 'Cancelled') ? 'Cancelled' : stages.includes('Cancelled') ? 'PartCancelled' : 'InProgress';
      const remote = parts[0]!;
      const issues = parts
        .flatMap((p, n) => (p.status?.issues ?? []).map((i) => `${n ? 'phone case: ' : ''}${redactUrls(`${i.errorCode ?? ''} ${i.description ?? ''}`.trim())}`))
        .filter((x) => x.replace('phone case: ', '').length > 0);
      if (stage === 'PartCancelled') issues.unshift(`${stages[0] === 'Cancelled' ? 'the main order' : 'the phone case’s own order'} was cancelled at Prodigi, the other wasn’t`);

      if (stage === 'Complete') {
        const shipment = remote.shipments?.[remote.shipments.length - 1];
        const carrier = typeof shipment?.carrier === 'string' ? shipment.carrier : (shipment?.carrier?.name ?? null);
        // every parcel's tracking (an order often leaves several labs; the phone case may be its own order)
        const parcels = parts.flatMap((p) => p.shipments ?? []).map(parcelOf);
        // guarded on FULFILLING: two overlapping syncs can't both ship it (or both email)
        const moved = await db.transaction(async (tx) => {
          const [m] = await tx
            .update(orders)
            .set({ status: 'SHIPPED', submitError: null, tracking: { carrier, number: shipment?.tracking?.number ?? null, url: shipment?.tracking?.url ?? null, parcels } })
            .where(and(eq(orders.id, row.id), eq(orders.status, 'FULFILLING')))
            .returning({ id: orders.id });
          if (!m) return false;
          await setArtworkStatus(tx, row.id, 'SHIPPED');
          await startRetentionClockForOrder(tx, row.id); // source upload: fulfilment + 30d unless kept
          return true;
        });
        // "it's on its way" (+ tracking) — once, after commit; a mail failure never undoes the sync
        if (moved) await sendOrderShipped(db, row.id).catch((e) => console.error('shipped email not sent', row.ref, (e as Error).message));
        await dropGiftNoteInsertFile(row);
        await dropFrameGridFiles(db, row.id);
        summary.shipped++;
        summary.orders.push({ ref: row.ref, stage });
      } else if (stage === 'Cancelled') {
        await db.transaction(async (tx) => {
          await tx.update(orders).set({ status: 'CANCELLED', submitError: issues.join('; ').slice(0, 500) || 'cancelled at provider' }).where(eq(orders.id, row.id));
          await setArtworkStatus(tx, row.id, 'CANCELLED');
          await startRetentionClockForOrder(tx, row.id);
        });
        await dropGiftNoteInsertFile(row);
        await dropFrameGridFiles(db, row.id);
        summary.cancelled++;
        summary.orders.push({ ref: row.ref, stage, note: issues.join('; ') || undefined });
      } else {
        // InProgress — reconcile issues BOTH ways (set when present, CLEAR when resolved).
        // parcels already on their way (a big order leaves several labs, days apart): their tracking shows on the
        // orders page straight away, not only once the last one has gone (founder, 26 Nov 2026)
        const sentSoFar = parts.flatMap((p) => p.shipments ?? []).filter((sh) => sh.tracking?.number || sh.tracking?.url).map(parcelOf);
        await db
          .update(orders)
          .set({ submitError: issues.length > 0 ? issues.join('; ').slice(0, 500) : null, ...(sentSoFar.length ? { tracking: { parcels: sentSoFar } } : {}) })
          .where(eq(orders.id, row.id));
        if (remote.status?.details?.inProduction === 'InProgress' || remote.status?.details?.inProduction === 'Complete') {
          // READY included: repairs artwork that missed the SUBMITTED flip (post-latch crash).
          await setArtworkStatus(db, row.id, 'IN_PRODUCTION', ['SUBMITTED', 'READY']);
        }
        const ageMs = row.claimedAt ? workingMsBetween(row.claimedAt, now) : 0;
        if (ageMs > STALL_HOURS * 60 * 60 * 1000 || issues.length > 0 || stage === 'PartCancelled') {
          summary.stalled++;
          console.error(`[fulfilment] order ${row.ref} needs attention: in progress ${Math.round(ageMs / 3_600_000)}h (weekends not counted)${issues.length ? `, issues: ${issues.join('; ')}` : ''}`);
        }
        summary.inProgress++;
        summary.orders.push({ ref: row.ref, stage, note: issues.join('; ') || undefined });
      }
    } catch (e) {
      const msg = redactUrls((e as Error).message).slice(0, 200);
      await db.update(orders).set({ submitError: `status sync failed: ${msg}` }).where(eq(orders.id, row.id)).catch(() => {});
      summary.orders.push({ ref: row.ref, stage: 'error', note: msg });
    }
  }
  return summary;
}

/** One Prodigi shipment as a parcel the customer can follow. */
function parcelOf(sh: ProdigiShipment) {
  return { carrier: typeof sh.carrier === 'string' ? sh.carrier : (sh.carrier?.name ?? null), number: sh.tracking?.number ?? null, url: sh.tracking?.url ?? null };
}

type ArtworkStatus = (typeof orderItemArtwork.status.enumValues)[number];

/** The printed note's file has done its job once the parcel has gone (or been cancelled): delete it.
 * Best effort — a failed delete never undoes the sync (account closure deletes it too). */
async function dropGiftNoteInsertFile(row: { id: string; giftNoteInsert: { status: string } | null }): Promise<void> {
  if (row.giftNoteInsert?.status !== 'sent' && row.giftNoteInsert?.status !== 'partly') return;
  await deleteObject(giftNoteInsertKey(row.id)).catch((e) => console.error('gift-note insert file not deleted', row.id, (e as Error).message));
}

/** A multi photo frame's composed file has done its job once the parcel has gone (or been cancelled):
 * delete it — it holds every square's drawing at once. Best effort, like the gift-note file (account
 * closure deletes it too); each square's own tile stays with its keepsake (retention covers those). */
async function dropFrameGridFiles(db: DbHandle, orderId: string): Promise<void> {
  const lines = await db.select({ id: orderItems.id, productKey: orderItems.productKey }).from(orderItems).where(eq(orderItems.orderId, orderId));
  for (const l of lines) {
    if (!isMultiPhotoFrameKey(l.productKey)) continue;
    await deleteObject(frameGridKey(orderId, l.id)).catch((e) => console.error('frame file not deleted', orderId, (e as Error).message));
  }
}

async function setArtworkStatus(db: DbHandle | Tx, orderId: string, status: ArtworkStatus, onlyFrom?: ArtworkStatus[]): Promise<void> {
  const itemIds = (await db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, orderId))).map((r) => r.id);
  if (itemIds.length === 0) return;
  const where = onlyFrom
    ? and(inArray(orderItemArtwork.orderItemId, itemIds), inArray(orderItemArtwork.status, onlyFrom))
    : inArray(orderItemArtwork.orderItemId, itemIds);
  await db.update(orderItemArtwork).set({ status }).where(where);
}

export { isProdigiConfigured };
