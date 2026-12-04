import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import type Stripe from 'stripe';
import * as schema from '@/db/schema';
import { assets, memberships, orderItemArtwork, orderItems, orders, productVariants, webhookEvents } from '@/db/schema';
import { cleanupDemoFamilies, seedDemoFamilies, type SeededIds } from '@/db/seed';
import { AuthzError } from '@/authz';
import { getOrdersForAccount, markOrderPaid, placeOrder } from '@/server/orders';
import { seedCatalogue } from '@/server/catalogue';
import { handleStripeEvent } from '@/payments';
import type { DbHandle } from '@/server/db';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('orders + payments — integration', () => {
  let client: ReturnType<typeof postgres>;
  let db: DbHandle;
  let ids: SeededIds;
  const orderIds: string[] = [];
  const webhookIds: string[] = [];

  // These tests exercise the dev "mark-paid" fallback path — force Stripe UNCONFIGURED
  // so a real STRIPE_SECRET_KEY in the dev .env can't divert placeOrder to Checkout.
  const prevStripeKey = process.env.STRIPE_SECRET_KEY;
  beforeAll(async () => {
    delete process.env.STRIPE_SECRET_KEY;
    client = postgres(URL!, { prepare: false });
    db = drizzle(client, { schema });
    ids = await seedDemoFamilies(db);
    await seedCatalogue(db); // needed for variant + print template on personalised lines
  });

  afterAll(async () => {
    if (orderIds.length) await db.delete(orders).where(inArray(orders.id, orderIds)); // cascades order_items
    if (webhookIds.length) await db.delete(webhookEvents).where(inArray(webhookEvents.id, webhookIds));
    if (ids) await cleanupDemoFamilies(db, ids);
    await client.end();
    if (prevStripeKey !== undefined) process.env.STRIPE_SECRET_KEY = prevStripeKey;
  });

  async function track(res: { ref?: string }) {
    if (res.ref) {
      const [o] = await db.select({ id: orders.id }).from(orders).where(eq(orders.ref, res.ref));
      if (o) orderIds.push(o.id);
    }
  }

  it('guest order: server-priced from the catalogue, marked paid (dev fallback)', async () => {
    const res = await placeOrder(db, {
      items: [
        { productKey: 'mug', qty: 2 }, // 4000
        { productKey: 'card', qty: 1 }, // 550
        { productKey: 'totally-fake', qty: 1 }, // ignored
      ],
      account: null,
    });
    await track(res);
    expect(res.ok).toBe(true);
    const [order] = await db.select().from(orders).where(eq(orders.ref, res.ref!));
    expect(order!.subtotalPence).toBe(4550); // catalogue (2×2000 + 550), not the client
    expect(order!.joinSavingPence).toBe(0);
    expect(order!.status).toBe('PAID');
  });

  it('a family set (3+ garments) earns the 5% set saving — persisted, with the sold spec frozen on each line', async () => {
    const res = await placeOrder(db, {
      items: [
        { productKey: 'kidsTee', qty: 1 }, // 2500
        { productKey: 'adultTee', qty: 1 }, // 3200
        { productKey: 'babyBodysuit', qty: 1 }, // 2200
      ],
      account: null,
    });
    await track(res);
    expect(res.ok).toBe(true);
    const [order] = await db.select().from(orders).where(eq(orders.ref, res.ref!));
    expect(order!.subtotalPence).toBe(7900);
    expect(order!.familySetSavingPence).toBe(395); // 5% of 7900
    expect(order!.joinSavingPence).toBe(0); // guest — the two savings are independent
    expect(order!.totalPence).toBe(7900 - 395 + 0); // free delivery

    // WHAT WAS SOLD is frozen on the line — a later re-seed (price change, supplier
    // SKU swap, default move) can never change the meaning of this paid order.
    const lines = await db.select().from(orderItems).where(eq(orderItems.orderId, order!.id));
    const adult = lines.find((l) => l.productKey === 'adultTee');
    expect(adult!.spec).toMatchObject({ sku: 'adultTee', providerSku: 'TEE-SS-STTM559' });
    expect(adult!.spec!.attributes.size).toBe('M'); // the default adult tee is the unisex M
    const baby = lines.find((l) => l.productKey === 'babyBodysuit');
    expect(baby!.spec).toMatchObject({ providerSku: 'GLOBAL-BB-RS-4411' }); // GB long-sleeve white
  });

  it('things packed in the same parcel earn the same-parcel saving (D24) — persisted on the order', async () => {
    const res = await placeOrder(db, {
      items: [
        { productKey: 'ceramicOrnament', qty: 1 }, // 2100 — ceramic, uk9, alone in its parcel: no saving
        { productKey: 'mug', qty: 1 }, // 2000 — the top-to-bottom mug, uk5 (28 Nov 2026)
        { productKey: 'christmasBauble', qty: 1 }, // 1900 — the plastic ball, uk5: same parcel as the mug
        { productKey: 'card', qty: 1 }, // 550 — Guernsey, its own parcel: no saving
      ],
      account: null,
    });
    await track(res);
    expect(res.ok).toBe(true);
    const [order] = await db.select().from(orders).where(eq(orders.ref, res.ref!));
    expect(order!.subtotalPence).toBe(6550);
    expect(order!.parcelSavingPence).toBe(300); // one extra item in the uk5 parcel
    expect(order!.familySetSavingPence).toBe(0);
    expect(order!.totalPence).toBe(6550 - 300);
  });

  it('a joined member pays in full (the 5% join saving is retired) and the order is in their history', async () => {
    // Rosie is an EXTENDED member of the Hartleys from a VERIFIED invite (seed).
    const [before] = await db.select().from(memberships).where(eq(memberships.accountId, ids.rosieId));
    const res = await placeOrder(db, {
      items: [{ productKey: 'jigsaw', qty: 1 }], // 2600 (the 30-piece jigsaw; the storybook is paused — 03-B5)
      account: { id: ids.rosieId },
    });
    await track(res);
    const [order] = await db.select().from(orders).where(eq(orders.ref, res.ref!));
    expect(order!.joinSavingPence).toBe(0);
    expect(order!.totalPence).toBe(2600); // free delivery, nothing off

    // nothing is spent on the membership any more
    const [m] = await db.select().from(memberships).where(eq(memberships.id, before!.id));
    expect(m!.joinSavingConsumedAt).toEqual(before!.joinSavingConsumedAt);

    const history = await getOrdersForAccount(db, ids.rosieId);
    expect(history.some((o) => o.ref === res.ref)).toBe(true);
  });

  it('the Stripe webhook is idempotent: a replayed event fulfils once', async () => {
    const sessionId = `cs_idem_${ids.nonce}`;
    const [order] = await db
      .insert(orders)
      .values({ ref: `SNK-idem-${ids.nonce}`, status: 'PENDING', subtotalPence: 1400, deliveryPence: 399, totalPence: 1799, stripeSessionId: sessionId })
      .returning();
    orderIds.push(order!.id);

    const eventId = `evt_idem_${ids.nonce}`;
    webhookIds.push(eventId);
    const event = { id: eventId, type: 'checkout.session.completed', data: { object: { id: sessionId, payment_status: 'paid' } } } as unknown as Stripe.Event;

    const first = await handleStripeEvent(db, event);
    const second = await handleStripeEvent(db, event); // replay
    expect(first).toMatchObject({ handled: true, duplicate: false });
    expect(second).toMatchObject({ duplicate: true });

    const [paid] = await db.select().from(orders).where(eq(orders.id, order!.id));
    expect(paid!.status).toBe('PAID');
    const events = await db.select().from(webhookEvents).where(eq(webhookEvents.id, eventId));
    expect(events).toHaveLength(1); // recorded exactly once
  });

  it('the webhook captures the Stripe-collected shipping address BEFORE the paid-flip', async () => {
    const sessionId = `cs_ship_${ids.nonce}`;
    const [order] = await db
      .insert(orders)
      .values({ ref: `SNK-ship-${ids.nonce}`, status: 'PENDING', subtotalPence: 2500, deliveryPence: 0, totalPence: 2500, stripeSessionId: sessionId })
      .returning();
    orderIds.push(order!.id);

    const eventId = `evt_ship_${ids.nonce}`;
    webhookIds.push(eventId);
    const event = {
      id: eventId,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: sessionId,
          payment_status: 'paid',
          collected_information: {
            shipping_details: {
              name: 'Sam Hartley',
              address: { line1: '12 Meadow Way', line2: null, city: 'Bristol', postal_code: 'BS1 2AB', country: 'GB', state: null },
            },
          },
        },
      },
    } as unknown as Stripe.Event;

    await handleStripeEvent(db, event);
    const [paid] = await db.select().from(orders).where(eq(orders.id, order!.id));
    expect(paid!.status).toBe('PAID');
    expect(paid!.shippingAddress).toMatchObject({
      name: 'Sam Hartley',
      line1: '12 Meadow Way',
      townOrCity: 'Bristol',
      postcode: 'BS1 2AB',
      countryCode: 'GB',
    });
  });

  it('a personalised line freezes a SERVER-CLAMPED spec into order_item_artwork', async () => {
    const [asset] = await db
      .insert(assets)
      .values({ familyId: ids.hartleyId, kind: 'DRAWING', uploaderAccountId: ids.samId, controllerAccountId: ids.samId, visibility: 'FAMILY', keptInHome: true, moderationStatus: 'CLEAR' })
      .returning();
    const [variant] = await db.select().from(productVariants).where(eq(productVariants.sku, 'framedPrint'));

    const res = await placeOrder(db, {
      items: [{ productKey: 'framedPrint', qty: 1, artwork: { assetId: asset!.id, transform: { scale: 99, offsetX: 5, offsetY: -5, rotationDeg: 44 } } }],
      account: { id: ids.samId },
    });
    await track(res);

    const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.ref, res.ref!));
    const [oi] = await db.select().from(orderItems).where(eq(orderItems.orderId, order!.id));
    expect(oi!.variantId).toBe(variant!.id); // variant resolved server-side

    const [art] = await db.select().from(orderItemArtwork).where(eq(orderItemArtwork.orderItemId, oi!.id));
    expect(art!.assetId).toBe(asset!.id);
    expect(art!.controllerAccountId).toBe(ids.samId);
    // the client's wild transform was CLAMPED server-side (scale 99→MAX_ZOOM 8, offset 5→MAX_OFFSET 2, rotation 44→0)
    expect(art!.transform).toMatchObject({ scale: 8, offsetX: 2, offsetY: -2, rotationDeg: 0 });
    expect((art!.templateSnapshot as { requiredDpi: number }).requiredDpi).toBe(300); // template frozen
    expect(art!.status).toBe('PENDING'); // awaiting the fulfilment worker; the PAID order is the enqueue
  });

  it('a DUAL cushion line freezes the chosen back onto the artwork (junk → null); the SKU sets sides', async () => {
    const [asset] = await db
      .insert(assets)
      .values({ familyId: ids.hartleyId, kind: 'DRAWING', uploaderAccountId: ids.samId, controllerAccountId: ids.samId, visibility: 'FAMILY', keptInHome: true, moderationStatus: 'CLEAR' })
      .returning();
    const [dual] = await db.select().from(productVariants).where(eq(productVariants.sku, 'cushion-12square-double'));

    // The chosen back is frozen onto the artwork so the fulfilment renderer can assemble the DUAL
    // print file [front | back]. The DUAL sku itself — not the back — is what makes it two-sided.
    const backOf = async (back: string) => {
      const res = await placeOrder(db, {
        items: [{ productKey: 'cushion-12square-double', qty: 1, artwork: { assetId: asset!.id, transform: { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0 }, back } }],
        account: { id: ids.samId },
      });
      await track(res);
      const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.ref, res.ref!));
      const [oi] = await db.select().from(orderItems).where(eq(orderItems.orderId, order!.id));
      const [art] = await db.select().from(orderItemArtwork).where(eq(orderItemArtwork.orderItemId, oi!.id));
      return { variantId: art!.variantId, back: art!.back };
    };

    const berry = await backOf('berry');
    expect(berry.variantId).toBe(dual!.id); // the DUAL variant (sides = double), resolved server-side
    expect(berry.back).toBe('berry'); // a real palette token is frozen verbatim

    // A forged / unknown token is coerced to null server-side — junk can never drive the print.
    expect((await backOf('not-a-real-token')).back).toBeNull();
  });

  it('a CARD line SCREENS + freezes the inside message (abuse is rejected; junk font → default)', async () => {
    const [asset] = await db
      .insert(assets)
      .values({ familyId: ids.hartleyId, kind: 'DRAWING', uploaderAccountId: ids.samId, controllerAccountId: ids.samId, visibility: 'FAMILY', keptInHome: true, moderationStatus: 'CLEAR' })
      .returning();

    const orderCard = async (message: unknown) => {
      const res = await placeOrder(db, {
        items: [{ productKey: 'card', qty: 1, artwork: { assetId: asset!.id, transform: { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0 }, message } }],
        account: { id: ids.samId },
      });
      await track(res);
      const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.ref, res.ref!));
      const [oi] = await db.select().from(orderItems).where(eq(orderItems.orderId, order!.id));
      const [art] = await db.select().from(orderItemArtwork).where(eq(orderItemArtwork.orderItemId, oi!.id));
      return art!.message as { greeting: string; message: string; signature: string; note: string; font: string; fontScale: number } | null;
    };

    // A clean message is trimmed + frozen; the 4th (note) field rides along; an unknown font token
    // normalises to the default (Gaegu since 3 Dec 2026); an out-of-range fontScale is clamped (5 → 1.4 max).
    const frozen = await orderCard({ greeting: '  Happy Birthday!  ', message: 'Have a lovely day', signature: 'love Mabel x', note: '  for you  ', font: 'not-a-font', fontScale: 5 });
    expect(frozen).toMatchObject({ greeting: 'Happy Birthday!', message: 'Have a lovely day', signature: 'love Mabel x', note: 'for you', font: 'gaegu', fontScale: 1.4 });

    // All-empty (incl. the note) ⇒ null (blank inside, nothing to print). A note-only message survives.
    expect(await orderCard({ greeting: '', message: '   ', signature: '', note: '  ', font: 'gochi' })).toBeNull();
    expect(await orderCard({ greeting: '', message: '', signature: '', note: 'just a note', font: 'gochi' })).toMatchObject({ note: 'just a note', fontScale: 1 });

    // Abusive text in ANY field — including the note — fails the order LOUDLY; it can never be frozen or printed.
    await expect(orderCard({ greeting: 'hi', message: 'you fucking idiot', signature: '', note: '', font: 'baloo' })).rejects.toThrow(/can’t be printed/);
    await expect(orderCard({ greeting: 'hi', message: '', signature: '', note: 'you fucking idiot', font: 'baloo' })).rejects.toThrow(/can’t be printed/);
  });

  it('a CARD PACK carries ONE inside message: screened like a single card’s, frozen on every card line, front only', async () => {
    const mk = async () =>
      (await db
        .insert(assets)
        .values({ familyId: ids.hartleyId, kind: 'DRAWING', uploaderAccountId: ids.samId, controllerAccountId: ids.samId, visibility: 'FAMILY', keptInHome: true, moderationStatus: 'CLEAR' })
        .returning())[0]!;
    const [a, b] = [await mk(), await mk()];
    const t = { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0 };
    const cards = [a, a, b, b, b].map((x) => ({ assetId: x.id, transform: t }));
    const orderPack = async (message: unknown) => {
      const res = await placeOrder(db, { items: [{ productKey: 'cardPack', qty: 1, cards, message }], account: { id: ids.samId } });
      await track(res);
      const [order] = await db.select().from(orders).where(eq(orders.ref, res.ref!));
      const lines = await db.select().from(orderItems).where(eq(orderItems.orderId, order!.id));
      return db.select().from(orderItemArtwork).where(inArray(orderItemArtwork.orderItemId, lines.map((l) => l.id)));
    };

    // trimmed, the font normalised and the size clamped — the same message on BOTH card designs, front only
    const arts = await orderPack({ greeting: '  Merry Christmas!  ', message: 'love from us all', signature: 'the Hartleys x', note: '', font: 'not-a-font', fontScale: 5 });
    expect(arts).toHaveLength(2);
    for (const x of arts) {
      expect(x.message).toMatchObject({ greeting: 'Merry Christmas!', message: 'love from us all', signature: 'the Hartleys x', note: '', font: 'gaegu', fontScale: 1.4 });
      expect(x.cardSpan).toBeNull();
    }
    // all empty → blank inside
    expect((await orderPack({ greeting: ' ', message: '', signature: '', note: '', font: 'caveat' })).every((x) => x.message === null)).toBe(true);
    // abuse in any field fails the order loudly — it can never be frozen or printed
    await expect(orderPack({ greeting: 'hi', message: 'you fucking idiot', signature: '', note: '', font: 'caveat' })).rejects.toThrow(/can’t be printed/);
    await expect(orderPack({ greeting: 'hi', message: '', signature: '', note: 'you fucking idiot', font: 'caveat' })).rejects.toThrow(/can’t be printed/);
  });

  it('a CARD PACK splits into card lines: the cards say WHICH drawings, the server says the price', async () => {
    const mk = async () =>
      (await db
        .insert(assets)
        .values({ familyId: ids.hartleyId, kind: 'DRAWING', uploaderAccountId: ids.samId, controllerAccountId: ids.samId, visibility: 'FAMILY', keptInHome: true, moderationStatus: 'CLEAR' })
        .returning())[0]!;
    const [a, b, c] = [await mk(), await mk(), await mk()];
    const t = { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0 };
    const cards = [a, a, a, a, a, b, b, b, c, c].map((x) => ({ assetId: x.id, transform: t }));

    // qty 4 = FOUR packs of the same 10 cards (founder, 26 Nov 2026); a message sent as a single ARTWORK is ignored (a pack's
    // message is its own field, below): blank inside — in ONE colour
    const res = await placeOrder(db, {
      items: [{ productKey: 'cardPack-packof10', qty: 4, ground: '#C8402A', cards, artwork: { assetId: a.id, transform: t, message: { greeting: 'hi', message: 'x', signature: '', note: '', font: 'caveat' } } }],
      account: { id: ids.samId },
    });
    await track(res);
    expect(res.ok).toBe(true);
    const [order] = await db.select().from(orders).where(eq(orders.ref, res.ref!));
    expect(order!.subtotalPence).toBe(4 * 2100);
    // four packs share their postage saving like every other product (buy more & save — founder, 26 Nov 2026)
    expect(order!.multiBuySavingPence).toBeGreaterThan(0);
    expect(order!.totalPence).toBe(4 * 2100 - order!.multiBuySavingPence);

    const lines = await db.select().from(orderItems).where(eq(orderItems.orderId, order!.id));
    expect(lines.map((l) => l.qty).sort((x, y) => x - y)).toEqual([8, 12, 20]); // every card four times over
    expect(lines.every((l) => l.unitPricePence === 210 && l.productKey === 'cardPack-packof10')).toBe(true);
    expect(lines.reduce((s, l) => s + l.linePence, 0)).toBe(4 * 2100); // to the penny
    expect(lines.every((l) => l.spec?.providerSku === 'CLASSIC-GRE-FEDR-7X5-BLA')).toBe(true);
    const arts = await db.select().from(orderItemArtwork).where(inArray(orderItemArtwork.orderItemId, lines.map((l) => l.id)));
    expect(arts).toHaveLength(3);
    expect(arts.every((x) => x.message === null && x.cardSpan === null)).toBe(true); // blank inside, front only
    expect(arts.map((x) => x.ground)).toEqual(['#c8402a', '#c8402a', '#c8402a']); // every split card line carries the pack's colour

    // junk (or white) for a colour → every card line is plain white, never the client's string
    for (const junk of ['#c8402a; drop table', '#ffffff']) {
      const plain = await placeOrder(db, { items: [{ productKey: 'cardPack', qty: 1, ground: junk, cards: cards.slice(0, 5) }], account: { id: ids.samId } });
      await track(plain);
      const [po] = await db.select().from(orders).where(eq(orders.ref, plain.ref!));
      const plainLines = await db.select().from(orderItems).where(eq(orderItems.orderId, po!.id));
      const plainArts = await db.select().from(orderItemArtwork).where(inArray(orderItemArtwork.orderItemId, plainLines.map((l) => l.id)));
      expect(plainArts.length).toBeGreaterThan(0);
      expect(plainArts.every((x) => x.ground === null), junk).toBe(true);
    }

    // wrong number of cards → refused before anything is written
    await expect(placeOrder(db, { items: [{ productKey: 'cardPack', qty: 1, cards: cards.slice(0, 4) }], account: { id: ids.samId } })).rejects.toThrow(/needs 5 cards/);
    await expect(placeOrder(db, { items: [{ productKey: 'cardPack', qty: 1 }], account: { id: ids.samId } })).rejects.toThrow(/needs 5 cards/);
    // every card passes the SAME gates as any print — a stranger's drawing is denied
    await expect(
      placeOrder(db, { items: [{ productKey: 'cardPack', qty: 1, cards: [a.id, a.id, a.id, a.id, ids.assetBloomFamily].map((assetId) => ({ assetId, transform: t })) }], account: { id: ids.samId } }),
    ).rejects.toThrow(AuthzError);
  });

  it('marking paid is atomic + idempotent — the PAID order is the fulfilment enqueue', async () => {
    const [asset] = await db
      .insert(assets)
      .values({ familyId: ids.hartleyId, kind: 'DRAWING', uploaderAccountId: ids.samId, controllerAccountId: ids.samId, visibility: 'FAMILY', keptInHome: true, moderationStatus: 'CLEAR' })
      .returning();
    const res = await placeOrder(db, {
      items: [{ productKey: 'framedPrint', qty: 1, artwork: { assetId: asset!.id, transform: { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0 } } }],
      account: { id: ids.samId },
    });
    await track(res);
    const [order] = await db.select().from(orders).where(eq(orders.ref, res.ref!));
    expect(order!.status).toBe('PAID'); // dev fallback paid it → claimable by the worker
    const [oi] = await db.select().from(orderItems).where(eq(orderItems.orderId, order!.id));
    const [art1] = await db.select().from(orderItemArtwork).where(eq(orderItemArtwork.orderItemId, oi!.id));
    expect(art1!.status).toBe('PENDING'); // markOrderPaid never touches artwork

    // A duplicate trigger (e.g. a Stripe webhook retry) is a clean no-op.
    await markOrderPaid(db, order!.id);
    const [order2] = await db.select().from(orders).where(eq(orders.id, order!.id));
    expect(order2!.status).toBe('PAID');
  });

  it('refuses a personalised line for a keepsake the buyer cannot see', async () => {
    const [bloomAsset] = await db
      .insert(assets)
      .values({ familyId: ids.bloomId, kind: 'DRAWING', uploaderAccountId: ids.blakeId, controllerAccountId: ids.blakeId, visibility: 'FAMILY', keptInHome: true })
      .returning();
    // Sam (Hartley) tries to order the Blooms' keepsake → gated, nothing written
    await expect(
      placeOrder(db, {
        items: [{ productKey: 'framedPrint', qty: 1, artwork: { assetId: bloomAsset!.id, transform: { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0 } } }],
        account: { id: ids.samId },
      }),
    ).rejects.toBeInstanceOf(AuthzError);
  });

  it('refuses to fulfil a personalised line whose keepsake is not content-cleared (D8)', async () => {
    const [flagged] = await db
      .insert(assets)
      .values({ familyId: ids.hartleyId, kind: 'DRAWING', uploaderAccountId: ids.samId, controllerAccountId: ids.samId, visibility: 'FAMILY', keptInHome: true, moderationStatus: 'FLAGGED' })
      .returning();
    await expect(
      placeOrder(db, {
        items: [{ productKey: 'framedPrint', qty: 1, artwork: { assetId: flagged!.id, transform: { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0 } } }],
        account: { id: ids.samId },
      }),
    ).rejects.toThrow(/cleared for printing/);
  });

  it('paused add-ons (gift wrap) cannot be ordered, even by a hand-crafted request', async () => {
    const res = await placeOrder(db, { items: [{ productKey: 'giftWrap', qty: 1 }], account: { id: ids.samId } });
    expect(res.ok).toBe(false);
  });
});
