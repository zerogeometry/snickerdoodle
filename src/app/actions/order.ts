'use server';

import { getDb } from '@/db/client';
import { keepAndFileCreations } from '@/server/keepsakes';
import { basketHasPrintWithoutDrawing, placeOrder, type PlaceLine } from '@/server/orders';
import { normaliseBuyerEmail, resolveCheckoutPromo, type PromoRefusal } from '@/server/promos';
import { getCreditBalance } from '@/server/referrals';
import { getCurrentAccount, getUploadClaims } from '@/server/session';
import { sampleGrantFor } from '@/server/samples';
import { sampleAskFor } from '@/server/admin/context';
import type { RawTransform } from '@/server/print/geometry';
import { CALENDAR_PAGE_COUNT } from '@/lib/calendar';
import { MAX_FRAME_SLOTS } from '@/lib/multi-photo-frame';
import { bundleSizeOf, coasterArt, normalizeBundle } from '@/lib/christmas-bundle';

/** Never more cards than the biggest pack could hold, whatever the request says. */
const MAX_PACK_CARDS = 20;

/**
 * Place an order from the client's basket. The client sends product keys +
 * quantities and (for a personalised line) the keepsake + its placement; the
 * buyer, the code, price, variant, print geometry and clamped transform
 * are ALL resolved/frozen server-side. Returns a Stripe Checkout URL when
 * configured, otherwise a placed-order ref (dev).
 *
 * A PERSONALISED line needs an account (the controlling parent): a guest is told to
 * sign up first (needsAuth). For a signed-in buyer the basket's ephemeral drafts are
 * KEPT into their family and filed under the child subject before the order — so the
 * keepsake is real + controller-owned + grows the child's corner of the home.
 */
export async function placeOrderAction(input: {
  items: {
    productKey: string;
    qty: number;
    artwork?: { assetId: string; transform: RawTransform; sourceObjectId?: string; back?: string; ground?: string; message?: unknown; cardImageSpan?: string };
    /** A card PACK line: its cards (which drawing + placement each). Count + price checked server-side. */
    cards?: { assetId: string; transform: RawTransform; sourceObjectId?: string }[];
    /** A card PACK line: its one base colour (untrusted — normalised in placeOrder). */
    ground?: string;
    /** A card PACK line: ONE inside message for every card (untrusted — screened + normalised in placeOrder). */
    message?: unknown;
    /** A CALENDAR line: its pages (cover + months; null = not chosen). Re-filled + checked server-side. */
    pages?: ({ assetId: string; transform: RawTransform; sourceObjectId?: string } | null)[];
    /** A MULTI PHOTO FRAME line: a drawing per square (null = not chosen). Re-filled + checked server-side. */
    slots?: ({ assetId: string; transform: RawTransform; sourceObjectId?: string } | null)[];
    /** The CHRISTMAS BUNDLE: its drawings. Normalised to its size (the key) + priced server-side. */
    bundle?: unknown;
  }[];
  gift?: boolean;
  subject?: string;
  /** What the customer typed; resolved + priced server-side. */
  promoCode?: string;
  /** A gift order's little note (untrusted — screened + capped in placeOrder). */
  giftNote?: string;
  /** A GUEST's email for their receipt (a signed-in buyer's is their account's). Normalised here;
   * a friend's referral code is checked against it, and Stripe shows it fixed. */
  email?: string;
  /** "order as a sample, at cost": only ASKS — placeOrder gets a grant only for an admin with two-step login. */
  sample?: boolean;
}): Promise<{ ok: boolean; needsAuth?: boolean; ref?: string; checkoutUrl?: string; reason?: 'too-small' | 'promo' | 'gift-note'; productKey?: string; promoError?: PromoRefusal }> {
  const items: PlaceLine[] = (input.items ?? []).map((i) => ({
    productKey: String(i.productKey),
    qty: Number(i.qty),
    ...(i.artwork
      ? {
          artwork: {
            assetId: String(i.artwork.assetId),
            transform: i.artwork.transform,
            sourceObjectId: i.artwork.sourceObjectId,
            back: typeof i.artwork.back === 'string' ? i.artwork.back : undefined,
            ground: typeof i.artwork.ground === 'string' ? i.artwork.ground : undefined, // untrusted — normalised in placeOrder
            message: i.artwork.message, // untrusted — screened + normalised server-side in placeOrder
            cardImageSpan: typeof i.artwork.cardImageSpan === 'string' ? i.artwork.cardImageSpan : undefined,
          },
        }
      : {}),
    // Untrusted: only WHICH drawings (+ the pack's colour). Capped well above the biggest pack;
    // placeOrder checks the exact count and normalises the colour.
    ...(Array.isArray(i.cards)
      ? {
          ...(typeof i.ground === 'string' ? { ground: i.ground } : {}),
          ...(i.message != null ? { message: i.message } : {}), // untrusted — screened in placeOrder
          cards: i.cards.slice(0, MAX_PACK_CARDS).map((c) => ({
            assetId: String(c?.assetId),
            transform: c?.transform ?? {},
            sourceObjectId: typeof c?.sourceObjectId === 'string' ? c.sourceObjectId : undefined,
          })),
        }
      : {}),
    // Untrusted: only WHICH drawing on which page — never more than a calendar's 13; placeOrder
    // fills the gaps and checks every page.
    ...(Array.isArray(i.pages)
      ? {
          pages: i.pages.slice(0, CALENDAR_PAGE_COUNT).map((p) =>
            p && typeof p === 'object' && typeof p.assetId === 'string'
              ? { assetId: p.assetId, transform: p.transform ?? {}, sourceObjectId: typeof p.sourceObjectId === 'string' ? p.sourceObjectId : undefined }
              : null,
          ),
        }
      : {}),
    // Untrusted: only WHICH drawing in which square — never more than the biggest frame's 16; placeOrder
    // fills the gaps to the frame's own size and checks every square.
    ...(Array.isArray(i.slots)
      ? {
          slots: i.slots.slice(0, MAX_FRAME_SLOTS).map((p) =>
            p && typeof p === 'object' && typeof p.assetId === 'string'
              ? { assetId: p.assetId, transform: p.transform ?? {}, sourceObjectId: typeof p.sourceObjectId === 'string' ? p.sourceObjectId : undefined }
              : null,
          ),
        }
      : {}),
    // Untrusted: WHICH drawings — normalised to the size its key names; placeOrder prices + checks them.
    ...(i.bundle !== undefined ? { bundle: bundleSizeOf(String(i.productKey)) ? normalizeBundle(i.bundle, bundleSizeOf(String(i.productKey))!) : null } : {}),
  }));

  const account = await getCurrentAccount();
  const bundleArt = (raw: unknown) => {
    const b = raw as ReturnType<typeof normalizeBundle> | undefined; // normalised just above
    return b ? [b.placemat, coasterArt(b), ...b.ornaments].map((a) => a.assetId) : [];
  };
  const hasPersonalised = items.some((i) => i.artwork || i.cards?.length || i.pages?.some(Boolean) || i.slots?.some(Boolean) || bundleArt(i.bundle).length > 0);
  // Personalised orders require the controlling parent — a guest signs up first.
  if (hasPersonalised && !account) return { ok: false, needsAuth: true };

  const db = getDb();
  // a printed item always comes with its drawing — a basket without one is refused (05-B9)
  if (await basketHasPrintWithoutDrawing(db, items)) return { ok: false };

  // File the basket's creations into the family + under the child, so the
  // personalised lines reference real, controller-owned keepsakes (placeOrder requires it).
  if (account && hasPersonalised) {
    const claims = await getUploadClaims();
    const assetIds = [...new Set(items.flatMap((i) => [i.artwork?.assetId, ...(i.cards ?? []).map((c) => c.assetId), ...(i.pages ?? []).map((p) => p?.assetId), ...(i.slots ?? []).map((p) => p?.assetId), ...bundleArt(i.bundle)]).filter((x): x is string => !!x))];
    // Filed (so the order can print it) but NOT kept: after purchase the parent chooses —
    // keep it in their keepsake box, or have it erased as soon as the order ships.
    await keepAndFileCreations(db, account, claims, assetIds, input.subject, { keep: false });
  }

  // who's buying: the account, or a guest by the email they gave (never an account wall)
  const buyerEmail = account?.email ?? normaliseBuyerEmail(input.email);
  // the code typed, or (typed nothing, signed-in first order) the shop's welcome free card by itself
  const promo = await resolveCheckoutPromo(db, input.promoCode, { accountId: account?.id ?? null, email: buyerEmail });
  const creditAvailablePence = account ? await getCreditBalance(db, account.id) : 0;
  // an admin's sample at cost: a grant only from the database + the signed step-up cookie (src/server/samples.ts)
  const sample = account && input.sample === true ? await sampleGrantFor(db, { ...(await sampleAskFor({ id: account.id })), wanted: true }) : null;
  try {
    const place = (rule: typeof promo.rule) =>
      placeOrder(db, {
        promo: rule,
        freeCardEligible: promo.cardEligible,
        creditAvailablePence,
        buyerEmail,
        items,
        gift: input.gift ?? false,
        giftNote: input.giftNote,
        account: account ? { id: account.id } : null,
        sample,
      });
    let res = await place(promo.rule);
    // the welcome card was applied by itself: if it can't be claimed after all, the order goes ahead without it
    if (!res.ok && res.reason === 'promo' && promo.auto) res = await place(null);
    if (!res.ok) {
      if (res.reason === 'too-small') return { ok: false, reason: 'too-small', productKey: res.productKey };
      if (res.reason === 'promo') return { ok: false, reason: 'promo', promoError: res.promoError };
      if (res.reason === 'gift-note') return { ok: false, reason: 'gift-note' };
      return { ok: false };
    }
    return { ok: true, ref: res.ref, checkoutUrl: res.checkoutUrl };
  } catch {
    return { ok: false }; // e.g. a personalised line the buyer may not order
  }
}
