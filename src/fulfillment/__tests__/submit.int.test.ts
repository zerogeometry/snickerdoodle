import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import sharp from 'sharp';
import * as schema from '@/db/schema';
import { assets, orderItemArtwork, orderItems, orders, productVariantProviders, productVariants, storageObjects } from '@/db/schema';
import { cleanupDemoFamilies, seedDemoFamilies, type SeededIds } from '@/db/seed';
import { resolveViewerContext } from '@/server/assets';
import { ingestOriginalAsset } from '@/server/ingest';
import { seedCatalogue } from '@/server/catalogue';
import { placeOrder } from '@/server/orders';
import { processFulfilment } from '@/fulfillment/worker';
import { assertProdigiConfigConsistent, redactUrls, releaseBlockedArtwork, resolveShippingMethod, submitReadyOrders, syncSubmittedOrders } from '@/fulfillment/submit';
import type { CreateOrderRequest, ProdigiOrder, ProdigiOrderTransport } from '@/server/prodigi/orders';
import { ProdigiError } from '@/server/prodigi/client';
import { deleteObject } from '@/storage';
import type { GateEnv } from '@/fulfillment/gate';
import type { DbHandle } from '@/server/db';

const DB = process.env.DATABASE_URL;
const S3 = process.env.S3_ENDPOINT;
const SANDBOX: GateEnv = { podMode: 'SANDBOX', lg3SignedOff: false };
const src = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 90, g: 160, b: 200 } } }).png().toBuffer();

// The shipping-method rule is pure — test it without a DB.
describe('resolveShippingMethod', () => {
  it('jigsaws go Standard too — tracked (Evri Standard 48) since 2026-10', () => {
    expect(resolveShippingMethod(['kidsTee', 'jigsaw-110pieces'])).toBe('Standard');
    expect(resolveShippingMethod(['jigsaw'])).toBe('Standard');
  });
  it('a phone case makes the whole order Express — the tracked service for cases', () => {
    expect(resolveShippingMethod(['phoneCase'])).toBe('Express');
    expect(resolveShippingMethod(['framedPrint', 'phoneCase-iphone16-tough-matte'])).toBe('Express');
    expect(resolveShippingMethod(['phoneCaseholder'])).toBe('Standard'); // only the real key
  });
  it('never Express with a calendar in the order — Prodigi has none for it and would refuse the whole order', () => {
    expect(resolveShippingMethod(['phoneCase', 'calendar-a4'])).toBe('Standard');
    expect(resolveShippingMethod(['calendar'])).toBe('Standard');
  });
  it('Standard otherwise (garments, prints, the family set)', () => {
    expect(resolveShippingMethod(['kidsTee-34years-white', 'adultTee', 'babyBodysuit'])).toBe('Standard');
    expect(resolveShippingMethod(['framedPrint'])).toBe('Standard');
  });
});

describe('redactUrls — provider text never carries a bearer URL into the DB or logs', () => {
  it('redacts whole urls, keeping the diagnostic code', () => {
    const s = 'items.assets.FailedToDownloaded https://minio.local/prints/abc.png?X-Amz-Signature=SECRET expired';
    expect(redactUrls(s)).toBe('items.assets.FailedToDownloaded [url redacted] expired');
    expect(redactUrls(s)).not.toMatch(/X-Amz|http/i);
  });
});

describe('assertProdigiConfigConsistent — POD_MODE and the transport host must agree', () => {
  const prevBase = process.env.PRODIGI_BASE_URL;
  afterAll(() => {
    if (prevBase === undefined) delete process.env.PRODIGI_BASE_URL;
    else process.env.PRODIGI_BASE_URL = prevBase;
  });

  it('SANDBOX mode + sandbox host → ok; LIVE + live host → ok', () => {
    process.env.PRODIGI_BASE_URL = 'https://api.sandbox.prodigi.com/v4.0';
    expect(() => assertProdigiConfigConsistent({ podMode: 'SANDBOX', lg3SignedOff: false })).not.toThrow();
    process.env.PRODIGI_BASE_URL = 'https://api.prodigi.com/v4.0';
    expect(() => assertProdigiConfigConsistent({ podMode: 'LIVE', lg3SignedOff: true })).not.toThrow();
  });

  it('SANDBOX mode + LIVE host → throws (would create real, billable orders)', () => {
    process.env.PRODIGI_BASE_URL = 'https://api.prodigi.com/v4.0';
    expect(() => assertProdigiConfigConsistent({ podMode: 'SANDBOX', lg3SignedOff: false })).toThrow(/split-brain/);
  });

  it('LIVE mode + sandbox host → throws (orders would never fulfil)', () => {
    process.env.PRODIGI_BASE_URL = 'https://api.sandbox.prodigi.com/v4.0';
    expect(() => assertProdigiConfigConsistent({ podMode: 'LIVE', lg3SignedOff: true })).toThrow(/split-brain/);
  });
});

/** A fake Prodigi transport: records every payload, never touches the network. */
function fakeTransport(overrides?: { getOrder?: (id: string) => ProdigiOrder }) {
  const created: CreateOrderRequest[] = [];
  const transport: ProdigiOrderTransport & { created: CreateOrderRequest[] } = {
    created,
    async createOrder(req) {
      created.push(req);
      return { outcome: 'created', order: { id: `ord_fake_${created.length}`, status: { stage: 'InProgress' } } };
    },
    async getOrder(id) {
      if (overrides?.getOrder) return overrides.getOrder(id);
      return {
        id,
        status: { stage: 'Complete' },
        shipments: [{ id: 'shp_1', carrier: { name: 'Royal Mail' }, tracking: { number: 'TRK123', url: 'https://track.example/TRK123' } }],
      };
    },
  };
  return transport;
}

describe.skipIf(!DB || !S3)('POD submission — gate → frozen spec → exactly-once → sync (integration)', () => {
  let client: ReturnType<typeof postgres>;
  let db: DbHandle;
  let ids: SeededIds;
  const orderIds: string[] = [];
  const assetIds: string[] = [];
  const keys: string[] = [];
  const prevStripeKey = process.env.STRIPE_SECRET_KEY;

  beforeAll(async () => {
    delete process.env.STRIPE_SECRET_KEY; // dev mark-paid fallback → PAID orders to claim
    client = postgres(DB!, { prepare: false });
    db = drizzle(client, { schema });
    ids = await seedDemoFamilies(db);
    await seedCatalogue(db);
  });

  afterAll(async () => {
    if (orderIds.length) await db.delete(orders).where(inArray(orders.id, orderIds));
    if (assetIds.length) {
      const objs = await db.select().from(storageObjects).where(inArray(storageObjects.assetId, assetIds));
      for (const o of objs) await deleteObject(o.key).catch(() => {});
    }
    for (const k of keys) await deleteObject(k).catch(() => {});
    if (ids) await cleanupDemoFamilies(db, ids);
    await client.end();
    if (prevStripeKey !== undefined) process.env.STRIPE_SECRET_KEY = prevStripeKey;
  });

  async function paidOrder(productKey: string, kind: 'DRAWING' | 'PHOTO' = 'DRAWING') {
    const sam = await resolveViewerContext(db, ids.samId, ids.hartleyId);
    const ing = await ingestOriginalAsset(db, sam, { familyId: ids.hartleyId, kind, buffer: await src(3000, 4200), keptInHome: true });
    // Test art: under G11 only an explicitly brand-safe fixture may reach the POD sandbox;
    // these suites use DRAWING = brand-safe test art and PHOTO = a child's image.
    if (kind === 'DRAWING') await db.update(schema.assets).set({ isBrandSafeFixture: true }).where(eq(schema.assets.id, ing.assetId));
    keys.push(ing.key);
    assetIds.push(ing.assetId);
    const res = await placeOrder(db, {
      items: [{ productKey, qty: 1, artwork: { assetId: ing.assetId, transform: { scale: 0, offsetX: 0, offsetY: 0, rotationDeg: 0 } } }],
      account: { id: ids.samId },
    });
    const [o] = await db.select({ id: orders.id, ref: orders.ref }).from(orders).where(eq(orders.ref, res.ref!));
    orderIds.push(o!.id);
    return { orderId: o!.id, ref: o!.ref, assetId: ing.assetId };
  }

  async function orderRow(orderId: string) {
    const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
    return o!;
  }

  async function artworkOf(orderId: string) {
    const [oi] = await db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, orderId));
    const [a] = await db.select().from(orderItemArtwork).where(eq(orderItemArtwork.orderItemId, oi!.id));
    return a!;
  }

  // Suites share one DB, so (a) OUR ticks are scoped to OUR order (never claim other
  // suites' work — a broad 150ms poll starves their 5s timeouts), and (b) another
  // suite's broad tick may still claim OUR artwork mid-render — whoever claimed it
  // finishes in-process, so poll until READY instead of assuming our tick did the work.
  async function renderUntilReady(orderId: string, timeoutMs = 20_000) {
    const t0 = Date.now();
    for (;;) {
      await processFulfilment(db, { env: SANDBOX, onlyOrderIds: [orderId] });
      const a = await artworkOf(orderId);
      if (a.status === 'READY' && a.printObjectId) return a;
      if (a.status === 'RENDER_FAILED') throw new Error(`render failed: ${a.renderError}`);
      if (Date.now() - t0 > timeoutMs) throw new Error(`artwork not READY in time (status ${a.status})`);
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  it('submits from the FROZEN sold-spec — a post-payment re-seed/mutation cannot change the payload — and syncs to SHIPPED', async () => {
    const { orderId } = await paidOrder('framedPrint');
    await renderUntilReady(orderId);

    // Sabotage the LIVE variant rows after payment (what a re-seed could do)…
    const [line] = await db.select({ variantId: orderItems.variantId, spec: orderItems.spec }).from(orderItems).where(eq(orderItems.orderId, orderId));
    const variantId = line!.variantId!;
    const [prevProvider] = await db.select().from(productVariantProviders).where(eq(productVariantProviders.variantId, variantId));
    await db.update(productVariantProviders).set({ providerSku: 'MUTATED-SKU-999' }).where(eq(productVariantProviders.variantId, variantId));
    await db.update(productVariants).set({ attributes: { size: 'MUTATED', colour: 'MUTATED' } }).where(eq(productVariants.id, variantId));

    try {
      const transport = fakeTransport();
      const summary = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });
      expect(summary.submitted).toBe(1);

      // …and the payload still says exactly what was SOLD.
      expect(transport.created).toHaveLength(1);
      const payload = transport.created[0]!;
      expect(payload.items[0]!.sku).toBe('GLOBAL-CFP-11X14'); // frozen providerSku, not MUTATED-SKU-999
      expect(payload.items[0]!.attributes).toEqual({ color: 'gold' }); // frozen prodigiAttrs
      expect(payload.items[0]!.sizing).toBe('fillPrintArea');
      expect(payload.items[0]!.assets[0]!.printArea).toBe('default');
      expect(payload.items[0]!.assets[0]!.url).toMatch(/^https?:\/\//); // a real provider-ingestion URL
      expect(payload.idempotencyKey).toBe(orderId);
      expect(payload.shippingMethod).toBe('Standard');
      expect(payload.recipient.address.countryCode).toBe('GB'); // sandbox placeholder (dev order has no address)

      const o = await orderRow(orderId);
      expect(o.status).toBe('FULFILLING');
      expect(o.prodigiOrderId).toBe('ord_fake_1');
      expect((await artworkOf(orderId)).status).toBe('SUBMITTED');

      // EXACTLY-ONCE: a second tick finds nothing to do (prodigiOrderId latch).
      const again = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });
      expect(again.considered).toBe(0);
      expect(transport.created).toHaveLength(1);

      // SYNC: Complete at Prodigi → SHIPPED + tracking stored; artwork follows; any
      // stale submitError is cleared on the healthy terminal state.
      const sync = await syncSubmittedOrders(db, { transport, onlyOrderIds: [orderId] });
      expect(sync.shipped).toBe(1);
      const shipped = await orderRow(orderId);
      expect(shipped.status).toBe('SHIPPED');
      expect(shipped.tracking).toMatchObject({ carrier: 'Royal Mail', number: 'TRK123' });
      expect(shipped.submitError).toBeNull();
      expect((await artworkOf(orderId)).status).toBe('SHIPPED');

      // Sync is idempotent — a SHIPPED order is no longer FULFILLING.
      const syncAgain = await syncSubmittedOrders(db, { transport, onlyOrderIds: [orderId] });
      expect(syncAgain.checked).toBe(0);
    } finally {
      // Undo the sabotage so other suites see the real catalogue.
      await db.update(productVariantProviders).set({ providerSku: prevProvider!.providerSku }).where(eq(productVariantProviders.variantId, variantId));
      await db.update(productVariants).set({ attributes: { size: '11×14″', colour: 'gold' } }).where(eq(productVariants.id, variantId));
    }
  });

  // ── the phone case on its own only when its Standard post isn't tracked (founder, 26 Nov 2026) ──
  async function paidBasket(productKeys: string[]) {
    const sam = await resolveViewerContext(db, ids.samId, ids.hartleyId);
    const ing = await ingestOriginalAsset(db, sam, { familyId: ids.hartleyId, kind: 'DRAWING', buffer: await src(3000, 4200), keptInHome: true });
    await db.update(schema.assets).set({ isBrandSafeFixture: true }).where(eq(schema.assets.id, ing.assetId));
    keys.push(ing.key);
    assetIds.push(ing.assetId);
    const art = { assetId: ing.assetId, transform: { scale: 0, offsetX: 0, offsetY: 0, rotationDeg: 0 } };
    const res = await placeOrder(db, { items: productKeys.map((productKey) => ({ productKey, qty: 1, artwork: art })), account: { id: ids.samId } });
    const [o] = await db.select({ id: orders.id, ref: orders.ref }).from(orders).where(eq(orders.ref, res.ref!));
    orderIds.push(o!.id);
    return { orderId: o!.id, ref: o!.ref };
  }
  async function renderAllReady(orderId: string, timeoutMs = 30_000) {
    const t0 = Date.now();
    for (;;) {
      await processFulfilment(db, { env: SANDBOX, onlyOrderIds: [orderId] });
      const items = await db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, orderId));
      const arts = await db.select().from(orderItemArtwork).where(inArray(orderItemArtwork.orderItemId, items.map((i) => i.id)));
      if (arts.length && arts.every((a) => a.status === 'READY' && a.printObjectId)) return;
      const failed = arts.find((a) => a.status === 'RENDER_FAILED');
      if (failed) throw new Error(`render failed: ${failed.renderError}`);
      if (Date.now() - t0 > timeoutMs) throw new Error('artwork not READY in time');
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  /** A fake Prodigi that, like the real one, returns the SAME order for a repeated idempotency key; `standard` = what
   * its quote says the case's Standard post is; `failMain` = refuse the main (non-case) order that many times. */
  function splitTransport(opts: { standard?: 'tracked' | 'untracked' | 'error' | 'none'; failMain?: number; stages?: Record<string, string> } = {}) {
    const byKey = new Map<string, string>();
    const created: CreateOrderRequest[] = [];
    let failMain = opts.failMain ?? 0;
    const t: ProdigiOrderTransport & { created: CreateOrderRequest[]; quotes: number } = {
      created,
      quotes: 0,
      async createOrder(req) {
        if (failMain > 0 && !String(req.idempotencyKey).endsWith(':case')) {
          failMain--;
          throw new ProdigiError('Prodigi createOrder failed: HTTP 400 outcome=ValidationFailed', 400);
        }
        created.push(req);
        const id = byKey.get(req.idempotencyKey!) ?? `ord_${byKey.size + 1}_${String(req.idempotencyKey).endsWith(':case') ? 'case' : 'main'}`;
        byKey.set(req.idempotencyKey!, id);
        return { outcome: 'created', order: { id, status: { stage: 'InProgress' } } };
      },
      async getOrder(id) {
        const stage = opts.stages?.[id.endsWith('case') ? 'case' : 'main'] ?? 'Complete';
        return { id, status: { stage }, shipments: [{ id: `shp_${id}`, carrier: { name: 'Royal Mail' }, tracking: { number: `TRK_${id}`, url: `https://track.example/${id}` } }] };
      },
      ...(opts.standard === 'none'
        ? {}
        : {
            async quoteShipping() {
              t.quotes++;
              if (opts.standard === 'error') throw new ProdigiError('quote failed', 500);
              return [{ lab: opts.standard === 'tracked' ? 'uk6' : 'uk8', carrier: 'Royal Mail', service: opts.standard === 'tracked' ? 'Standard Tracked' : 'Royal Mail RM24' }];
            },
          }),
    };
    return t;
  }

  it('a phone case UNTRACKED on Standard goes alone by Express; the rest goes Standard: nothing else pays Express', async () => {
    const { orderId, ref } = await paidBasket(['phoneCase', 'mug']);
    await renderAllReady(orderId);
    const t = splitTransport({ standard: 'untracked' });
    expect((await submitReadyOrders(db, { env: SANDBOX, transport: t, onlyOrderIds: [orderId] })).submitted).toBe(1);
    expect(t.created.map((c) => [c.merchantReference, c.shippingMethod, c.idempotencyKey, c.items.map((i) => (i.sku.startsWith('GLOBAL-TECH') ? 'case' : 'mug'))])).toEqual([
      [`${ref}-case`, 'Express', `${orderId}:case`, ['case']],
      [ref, 'Standard', orderId, ['mug']],
    ]);
    const o = await orderRow(orderId);
    expect([o.status, o.prodigiOrderId, o.prodigiSplitOrderId, o.shippingMethod]).toEqual(['FULFILLING', 'ord_2_main', 'ord_1_case', 'Standard + Express (phone case on its own)']);

    // shipped only when BOTH Prodigi orders are complete; every parcel's tracking kept
    await syncSubmittedOrders(db, { transport: splitTransport({ stages: { case: 'InProgress', main: 'Complete' } }), onlyOrderIds: [orderId] });
    const partway = await orderRow(orderId);
    expect(partway.status).toBe('FULFILLING');
    // parcels already sent show their tracking straight away, before the whole order has gone
    expect(partway.tracking?.parcels?.map((p) => p.number).sort()).toEqual(['TRK_ord_1_case', 'TRK_ord_2_main']);
    await syncSubmittedOrders(db, { transport: splitTransport({ stages: { case: 'Cancelled', main: 'Complete' } }), onlyOrderIds: [orderId] });
    const part = await orderRow(orderId);
    expect(part.status).toBe('FULFILLING'); // one part cancelled: a person decides, never "shipped" or "cancelled"
    expect(part.submitError).toMatch(/phone case.*cancelled at Prodigi/);
    await syncSubmittedOrders(db, { transport: splitTransport(), onlyOrderIds: [orderId] });
    const shipped = await orderRow(orderId);
    expect(shipped.status).toBe('SHIPPED');
    expect(shipped.tracking?.parcels?.map((p) => p.number).sort()).toEqual(['TRK_ord_1_case', 'TRK_ord_2_main']);
  });

  it('a phone case TRACKED on Standard goes with everything else in ONE Standard order', async () => {
    const { orderId } = await paidBasket(['phoneCase', 'mug']);
    await renderAllReady(orderId);
    const t = splitTransport({ standard: 'tracked' });
    await submitReadyOrders(db, { env: SANDBOX, transport: t, onlyOrderIds: [orderId] });
    expect(t.created).toHaveLength(1);
    expect([t.created[0]!.shippingMethod, t.created[0]!.items.length]).toEqual(['Standard', 2]);
    const o = await orderRow(orderId);
    expect([o.prodigiSplitOrderId, o.shippingMethod]).toEqual([null, 'Standard']);
  });

  it('can’t tell (no quote, or the quote fails) → the case goes on its own by Express: always tracked', async () => {
    for (const standard of ['none', 'error'] as const) {
      const { orderId } = await paidBasket(['phoneCase', 'mug']);
      await renderAllReady(orderId);
      const t = splitTransport({ standard });
      await submitReadyOrders(db, { env: SANDBOX, transport: t, onlyOrderIds: [orderId] });
      expect(t.created.map((c) => c.shippingMethod)).toEqual(['Express', 'Standard']);
    }
  });

  it('the Prodigi card declined: the order waits PAID, says why, tries again in 15 minutes (not hours), and goes once the card works', async () => {
    const { orderId } = await paidBasket(['mug']);
    await renderAllReady(orderId);
    let declines = 3; // as live, 26 Nov 2026: Prodigi answers HTTP 500 PaymentFailed while the card has no funds
    const t = splitTransport({ standard: 'tracked' });
    const create = t.createOrder.bind(t);
    t.createOrder = async (req) => {
      if (declines-- > 0) throw new ProdigiError('Prodigi createOrder failed: HTTP 500 outcome=PaymentFailed {"outcome":"PaymentFailed","message":"Your card has insufficient funds. Use a different payment method to complete this purchase."}', 500);
      return create(req);
    };
    for (let attempt = 1; attempt <= 3; attempt++) {
      const before = Date.now();
      await submitReadyOrders(db, { env: SANDBOX, transport: t, onlyOrderIds: [orderId] });
      const o = await orderRow(orderId);
      expect([o.status, o.prodigiOrderId, o.submitAttempts]).toEqual(['PAID', null, attempt]);
      expect(o.submitError).toMatch(/insufficient funds/);
      const wait = o.nextSubmitAttemptAt!.getTime() - before;
      expect(wait).toBeGreaterThanOrEqual(14 * 60_000); // the same 15 minutes every time, never the growing backoff
      expect(wait).toBeLessThanOrEqual(16 * 60_000);
      await db.update(orders).set({ nextSubmitAttemptAt: new Date() }).where(eq(orders.id, orderId)); // the 15 minutes pass
    }
    await submitReadyOrders(db, { env: SANDBOX, transport: t, onlyOrderIds: [orderId] }); // the card topped up
    const sent = await orderRow(orderId);
    expect([sent.status, sent.submitError, sent.submitAttempts]).toEqual(['FULFILLING', null, 0]);
    expect(sent.prodigiOrderId).toBeTruthy();
  });

  it('the main order refused after the case went: the order says so, and the retry never sends a second case', async () => {
    const { orderId } = await paidBasket(['phoneCase', 'mug']);
    await renderAllReady(orderId);
    const t = splitTransport({ standard: 'untracked', failMain: 1 });
    await submitReadyOrders(db, { env: SANDBOX, transport: t, onlyOrderIds: [orderId] });
    const failed = await orderRow(orderId);
    expect([failed.status, failed.prodigiOrderId, failed.prodigiSplitOrderId]).toEqual(['PAID', null, 'ord_1_case']);
    expect(failed.submitError).toMatch(/phone case already went to Prodigi as its own order \(ord_1_case\)/);
    await db.update(orders).set({ nextSubmitAttemptAt: new Date() }).where(eq(orders.id, orderId));
    await submitReadyOrders(db, { env: SANDBOX, transport: t, onlyOrderIds: [orderId] });
    const ok = await orderRow(orderId);
    expect([ok.status, ok.prodigiSplitOrderId]).toEqual(['FULFILLING', 'ord_1_case']); // the same case order, not a new one
    expect(t.created.filter((c) => String(c.idempotencyKey).endsWith(':case')).map((c) => c.idempotencyKey)).toEqual([`${orderId}:case`, `${orderId}:case`]);
    expect(t.quotes).toBe(1); // the retry kept the split without asking again
  });

  it('a DOUBLE-SIDED cushion submits ONE asset to the single "default" print area (verified vs Prodigi spec)', async () => {
    // Verified against the real sandbox product spec (2026-07-10): GLOBAL-CUSH-12X12-LIN-DUAL and
    // GLOBAL-CUSH-22X22-SUE-DUAL each expose exactly { default: { required: true } } — NOT separate
    // front/back areas — and their double-sided template is 2:1 double-wide. So the renderer's
    // double-wide [front|back] file goes to the ONE 'default' area (like single-sided). See
    // project-office/briefs/DUAL-CUSHION-fulfilment.md. This locks that contract.
    const { orderId } = await paidOrder('cushion-12square-double');
    await renderUntilReady(orderId);
    const transport = fakeTransport();
    const summary = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });
    expect(summary.submitted).toBe(1);
    const item = transport.created[0]!.items[0]!;
    expect(item.sku).toBe('GLOBAL-CUSH-12X12-LIN-DUAL'); // the DUAL SKU
    expect(item.assets).toHaveLength(1); // ONE asset…
    expect(item.assets[0]!.printArea).toBe('default'); // …to the single required 'default' area
  });

  it('a TEE prints to its required "front" area (garments have no "default" — Prodigi would reject it)', async () => {
    const { orderId } = await paidOrder('kidsTee');
    await renderUntilReady(orderId);
    const transport = fakeTransport();
    expect((await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] })).submitted).toBe(1);
    const item = transport.created[0]!.items[0]!;
    expect(item.sku).toBe('TEE-SS-STTK909');
    expect(item.assets.map((a) => a.printArea)).toEqual(['front']);
  });

  it('a JIGSAW fills BOTH required areas — the puzzle and the tin lid — with the same picture', async () => {
    const { orderId } = await paidOrder('jigsaw');
    await renderUntilReady(orderId);
    const transport = fakeTransport();
    expect((await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] })).submitted).toBe(1);
    const item = transport.created[0]!.items[0]!;
    expect(item.assets.map((a) => a.printArea)).toEqual(['jigsaw', 'lid']);
    expect(item.assets[0]!.url).toBe(item.assets[1]!.url);
  });

  it('re-asserts the GATE at the egress moment — a child image never reaches the transport', async () => {
    const { orderId, assetId } = await paidOrder('framedPrint', 'DRAWING');
    await renderUntilReady(orderId); // READY (non-child at render time)

    // The asset becomes a child image between render and submit (it's no longer a brand-safe
    // fixture — under G11 every non-fixture upload is a child's image).
    await db.update(assets).set({ isBrandSafeFixture: false }).where(eq(assets.id, assetId));

    const transport = fakeTransport();
    const summary = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });
    expect(summary.blocked).toBe(1);
    expect(transport.created).toHaveLength(0); // NOTHING left the VPC — no URL, no POST
    expect((await orderRow(orderId)).status).toBe('PAID'); // not claimed
    expect((await orderRow(orderId)).prodigiOrderId).toBeNull();
    expect((await artworkOf(orderId)).status).toBe('BLOCKED_GATE'); // the state tells the truth
  });

  it('LIVE order without a shipping address fails loudly — never fabricates one', async () => {
    const { orderId } = await paidOrder('framedPrint');
    await renderUntilReady(orderId);

    const transport = fakeTransport();
    // Non-child DRAWING passes the LIVE gate; the missing address must still stop it.
    const summary = await submitReadyOrders(db, { env: { podMode: 'LIVE', lg3SignedOff: true }, transport, onlyOrderIds: [orderId] });
    expect(summary.failed).toBe(1);
    expect(transport.created).toHaveLength(0);
    const o = await orderRow(orderId);
    expect(o.status).toBe('PAID'); // still claimable after the address is fixed
    expect(o.submitError).toMatch(/shipping address/);
  });

  it('waits (without claiming) while artwork is still rendering', async () => {
    const { orderId } = await paidOrder('framedPrint');
    // Pin an in-flight state no concurrent worker tick can advance (the claim only
    // takes PENDING rows) — 'not yet rendered' itself would be a cross-suite race.
    const art = await artworkOf(orderId);
    await db.update(orderItemArtwork).set({ status: 'RENDERING' }).where(eq(orderItemArtwork.id, art.id));

    const transport = fakeTransport();
    const summary = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });
    expect(summary.waiting).toBe(1);
    expect(transport.created).toHaveLength(0);
    expect((await orderRow(orderId)).status).toBe('PAID'); // untouched
  });

  it('a RENDER_FAILED line fails LOUDLY on the order (never an eternal "waiting")', async () => {
    const { orderId } = await paidOrder('framedPrint');
    const art = await artworkOf(orderId);
    await db.update(orderItemArtwork).set({ status: 'RENDER_FAILED', renderError: 'render exploded' }).where(eq(orderItemArtwork.id, art.id));

    const transport = fakeTransport();
    const summary = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });
    expect(summary.failed).toBe(1);
    expect(transport.created).toHaveLength(0);
    const o = await orderRow(orderId);
    expect(o.status).toBe('PAID');
    expect(o.submitError).toMatch(/render exploded/);
    expect(o.nextSubmitAttemptAt!.getTime()).toBeGreaterThan(Date.now()); // parked, not hidden
  });

  it('recovers a stale FULFILLING claim (crash mid-submit) and re-submits in the same tick', async () => {
    const { orderId } = await paidOrder('framedPrint');
    await renderUntilReady(orderId);
    // Simulate the crash window: claimed but the prodigiOrderId write never happened.
    await db
      .update(orders)
      .set({ status: 'FULFILLING', prodigiOrderId: null, claimedAt: new Date(Date.now() - 30 * 60 * 1000) })
      .where(eq(orders.id, orderId));

    const transport = fakeTransport();
    const summary = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });
    expect(summary.recovered).toBe(1);
    expect(summary.submitted).toBe(1); // swept back to PAID and submitted in one tick
    const o = await orderRow(orderId);
    expect(o.status).toBe('FULFILLING');
    expect(o.prodigiOrderId).toMatch(/^ord_fake_/);
  });

  it('a FRESH claim is NOT swept (an in-flight tick keeps its claim)', async () => {
    const { orderId } = await paidOrder('framedPrint');
    await renderUntilReady(orderId);
    await db.update(orders).set({ status: 'FULFILLING', prodigiOrderId: null, claimedAt: new Date() }).where(eq(orders.id, orderId));

    const transport = fakeTransport();
    const summary = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });
    expect(summary.recovered).toBe(0);
    expect(transport.created).toHaveLength(0);
    expect((await orderRow(orderId)).status).toBe('FULFILLING'); // left alone

    // …but the sync makes it VISIBLE while it's in this state.
    const sync = await syncSubmittedOrders(db, { transport, onlyOrderIds: [orderId] });
    expect(sync.midSubmit).toBe(1);
  });

  it('DENIES BY DEFAULT when a READY line has no resolvable source asset', async () => {
    const { orderId } = await paidOrder('framedPrint');
    await renderUntilReady(orderId);
    const art = await artworkOf(orderId);
    await db.update(orderItemArtwork).set({ assetId: null }).where(eq(orderItemArtwork.id, art.id));

    const transport = fakeTransport();
    const summary = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });
    expect(summary.blocked).toBe(1);
    expect(transport.created).toHaveLength(0); // nothing left the VPC
    const o = await orderRow(orderId);
    expect(o.status).toBe('PAID');
    expect(o.submitError).toMatch(/egress denied/);
    expect((await artworkOf(orderId)).status).toBe('BLOCKED_GATE');
  });

  it('redacts presigned URLs from provider issue text before persisting', async () => {
    const { orderId } = await paidOrder('framedPrint');
    await renderUntilReady(orderId);
    let stage = 'InProgress';
    const transport = fakeTransport({
      getOrder: (id) =>
        stage === 'InProgress'
          ? {
              id,
              status: {
                stage: 'InProgress',
                issues: [{ errorCode: 'items.assets.NotDownloaded', description: 'retrying https://minio.local/prints/a.png?X-Amz-Signature=SECRET' }],
              },
            }
          : { id, status: { stage: 'Complete' }, shipments: [] },
    });
    await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });

    const sync = await syncSubmittedOrders(db, { transport, onlyOrderIds: [orderId] });
    expect(sync.inProgress).toBe(1);
    const o = await orderRow(orderId);
    expect(o.submitError).toMatch(/NotDownloaded/); // the diagnostic survives
    expect(o.submitError).not.toMatch(/http|X-Amz/i); // the bearer URL does not

    stage = 'Complete'; // issue resolved → shipped clears the error
    await syncSubmittedOrders(db, { transport, onlyOrderIds: [orderId] });
    expect((await orderRow(orderId)).submitError).toBeNull();
  });

  it('a slow order counts as stalled after 72 hours, weekends not counted; a problem at Prodigi counts at once', async () => {
    const { orderId } = await paidOrder('framedPrint');
    await renderUntilReady(orderId);
    let status: ProdigiOrder['status'] = { stage: 'InProgress', issues: [] };
    const transport = fakeTransport({ getOrder: (id) => ({ id, status }) });
    await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] });
    const sentAt = (iso: string) => db.update(orders).set({ claimedAt: new Date(iso) }).where(eq(orders.id, orderId));
    const stalledAt = async (iso: string) => (await syncSubmittedOrders(db, { transport, onlyOrderIds: [orderId], now: new Date(iso) })).stalled;

    await sentAt('2026-11-26T21:20:00Z'); // Thursday night, as it happened
    expect(await stalledAt('2026-11-30T09:43:00Z')).toBe(0); // Monday: 84 hours on the clock, 36 without the weekend
    expect(await stalledAt('2026-12-01T21:19:00Z')).toBe(0);
    expect(await stalledAt('2026-12-01T21:21:00Z')).toBe(1);

    await sentAt('2026-11-23T09:00:00Z'); // no weekend in the way: 72 hours, as before
    expect(await stalledAt('2026-11-26T08:59:00Z')).toBe(0);
    expect(await stalledAt('2026-11-26T09:01:00Z')).toBe(1);

    // a problem Prodigi reports is never held back, even on a Saturday an hour after it was sent
    await sentAt('2026-11-28T10:00:00Z');
    expect(await stalledAt('2026-11-28T11:00:00Z')).toBe(0);
    status = { stage: 'InProgress', issues: [{ errorCode: 'items.assets.FailedToDownload', description: 'could not download' }] };
    expect(await stalledAt('2026-11-28T11:00:00Z')).toBe(1);
  });

  it('releases BLOCKED_GATE artwork when the gate turns green (the promised sweep)', async () => {
    const { orderId } = await paidOrder('framedPrint', 'DRAWING');
    await renderUntilReady(orderId);
    const art = await artworkOf(orderId);
    await db.update(orderItemArtwork).set({ status: 'BLOCKED_GATE', renderError: 'was blocked' }).where(eq(orderItemArtwork.id, art.id));

    const rel = await releaseBlockedArtwork(db, { env: SANDBOX, onlyOrderIds: [orderId] });
    expect(rel.released).toBe(1);
    const after = await artworkOf(orderId);
    expect(after.status).toBe('READY'); // already rendered → straight back to READY
    expect(after.renderError).toBeNull();
  });

  it('parks a manual-only order (gift wrap) out of the batch, loudly once', async () => {
    // Gift wrap is paused in the shop (not orderable), so build a historic manual-only order
    // directly — the worker must still park any such order rather than block the batch.
    const [o] = await db
      .insert(orders)
      .values({ ref: `SNK-manual-${ids.nonce}`, accountId: ids.samId, status: 'PAID', subtotalPence: 300, deliveryPence: 0, totalPence: 300 })
      .returning({ id: orders.id });
    await db.insert(orderItems).values({ orderId: o!.id, productKey: 'giftWrap', qty: 1, unitPricePence: 300, linePence: 300 });
    orderIds.push(o!.id);

    const transport = fakeTransport();
    const said: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation((m) => void said.push(String(m)));
    const first = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [o!.id] }).finally(() => {
      log.mockRestore();
      err.mockRestore();
    });
    expect(first.skipped).toBe(1);
    expect(said).toContain(`[fulfilment] order SNK-manual-${ids.nonce} needs packing by hand: giftWrap`);
    expect((await orderRow(o!.id)).nextSubmitAttemptAt!.getTime()).toBeGreaterThan(Date.now());

    const second = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [o!.id] });
    expect(second.considered).toBe(0); // parked — no longer occupies the batch
  });

  it('a gift-wrap line in a printed order is never dropped silently — the printer gets the print, the packer gets told', async () => {
    const { orderId } = await paidOrder('framedPrint');
    await db.insert(orderItems).values({ orderId, productKey: 'giftWrap', qty: 1, unitPricePence: 300, linePence: 300 });
    await renderUntilReady(orderId);
    const transport = fakeTransport();
    const said: string[] = [];
    const err = vi.spyOn(console, 'error').mockImplementation((m) => void said.push(String(m)));
    const res = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [orderId] }).finally(() => err.mockRestore());
    expect(res.submitted).toBe(1);
    expect(transport.created).toHaveLength(1);
    expect(transport.created[0]!.items).toHaveLength(1); // the print only — wrap isn't Prodigi's
    const ref = (await orderRow(orderId)).ref;
    expect(said).toContain(`[fulfilment] order ${ref} needs packing by hand: giftWrap`);
  });

  it('a transport failure reverts the claim and records the error for retry', async () => {
    const { orderId } = await paidOrder('framedPrint');
    await renderUntilReady(orderId);

    const failing: ProdigiOrderTransport = {
      async createOrder() {
        throw new Error('Prodigi createOrder failed: HTTP 400 outcome=validationFailed');
      },
      async getOrder() {
        throw new Error('unused');
      },
    };
    const summary = await submitReadyOrders(db, { env: SANDBOX, transport: failing, onlyOrderIds: [orderId] });
    expect(summary.failed).toBe(1);
    const o = await orderRow(orderId);
    expect(o.status).toBe('PAID'); // claim reverted → retried later
    expect(o.prodigiOrderId).toBeNull();
    expect(o.submitError).toMatch(/validationFailed/);
    expect((await artworkOf(orderId)).status).toBe('READY'); // artwork untouched

    // BACKOFF: the failure scheduled a future attempt, so an immediate tick skips it.
    expect(o.submitAttempts).toBe(1);
    expect(o.nextSubmitAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    const again = await submitReadyOrders(db, { env: SANDBOX, transport: failing, onlyOrderIds: [orderId] });
    expect(again.considered).toBe(0);
  });

  it('a 10-PACK of cards becomes 10 cards in ONE Prodigi order (one item per design, copies add up)', async () => {
    const sam = await resolveViewerContext(db, ids.samId, ids.hartleyId);
    const drawings: string[] = [];
    for (let i = 0; i < 10; i++) {
      const ing = await ingestOriginalAsset(db, sam, { familyId: ids.hartleyId, kind: 'DRAWING', buffer: await src(1200 + i, 1700), keptInHome: true });
      await db.update(schema.assets).set({ isBrandSafeFixture: true }).where(eq(schema.assets.id, ing.assetId));
      keys.push(ing.key);
      assetIds.push(ing.assetId);
      drawings.push(ing.assetId);
    }
    const t = { scale: 0, offsetX: 0, offsetY: 0, rotationDeg: 0 };
    const res = await placeOrder(db, {
      items: [{ productKey: 'cardPack-packof10', qty: 1, cards: drawings.map((assetId) => ({ assetId, transform: t })) }],
      account: { id: ids.samId },
    });
    const [o] = await db.select({ id: orders.id }).from(orders).where(eq(orders.ref, res.ref!));
    orderIds.push(o!.id);

    // render every card (10 artwork rows), then submit once
    const t0 = Date.now();
    for (;;) {
      await processFulfilment(db, { env: SANDBOX, onlyOrderIds: [o!.id] });
      const lines = await db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, o!.id));
      const arts = await db.select().from(orderItemArtwork).where(inArray(orderItemArtwork.orderItemId, lines.map((l) => l.id)));
      if (arts.some((a) => a.status === 'RENDER_FAILED')) throw new Error('a pack card failed to render');
      if (arts.length === 10 && arts.every((a) => a.status === 'READY')) break;
      if (Date.now() - t0 > 60_000) throw new Error('pack cards not READY in time');
      await new Promise((r) => setTimeout(r, 150));
    }

    const transport = fakeTransport();
    const summary = await submitReadyOrders(db, { env: SANDBOX, transport, onlyOrderIds: [o!.id] });
    expect(summary.submitted).toBe(1);
    expect(transport.created).toHaveLength(1); // ONE Prodigi order
    const items = transport.created[0]!.items;
    expect(items).toHaveLength(10);
    expect(items.every((it) => it.sku === 'CLASSIC-GRE-FEDR-7X5-BLA' && it.copies === 1)).toBe(true);
    expect(items.reduce((n, it) => n + it.copies, 0)).toBe(10);
    expect(transport.created[0]!.shippingMethod).toBe('Standard');
  }, 90_000);
});
