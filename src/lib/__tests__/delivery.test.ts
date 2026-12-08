import { describe, expect, it } from 'vitest';
import { deliveryLine, isTrackedService, planShipments, shippingMethodFor, shipsTracked } from '@/lib/delivery';

describe('delivery copy never claims tracking we don’t buy', () => {
  it('tracked products say tracked; untracked-post products don’t', () => {
    expect(deliveryLine('framedPrint')).toBe('free tracked delivery');
    expect(deliveryLine('teaTowel')).toBe('free tracked delivery');
    // the mug (top-to-bottom coloured range, 28 Nov 2026) goes Royal Mail RM24 from uk5: untracked
    for (const k of ['card', 'cardPack', 'cardPack-packof10', 'wrappingPaper', 'wrappingPaper-5mroll', 'playingCards', 'mug', 'mug-11oz-blue']) {
      expect(shipsTracked(k), k).toBe(false);
      expect(deliveryLine(k)).toBe('free delivery');
    }
  });
  it('a basket is only "tracked" when every line is', () => {
    expect(deliveryLine(['framedPrint', 'teaTowel'])).toBe('free tracked delivery');
    expect(deliveryLine(['framedPrint', 'mug'])).toBe('free delivery');
    expect(deliveryLine(['framedPrint', 'card'])).toBe('free delivery');
    expect(deliveryLine([])).toBe('free tracked delivery');
  });
});

// Founder, 26 Nov 2026: "we can't have it so when we need Express for one product, all the products go Express";
// "only goes as its own Express order if Standard isn't tracked".
describe('how an order goes to Prodigi: the phone case on its own only when its Standard post is untracked', () => {
  const L = (itemId: string, productKey: string) => ({ itemId, productKey });
  const basket = [L('case', 'phoneCase-iphone16pro-tough-matte'), L('mug', 'mug'), L('tee', 'adultTee-l-white')];

  it('untracked on Standard → the case alone by Express; everything else Standard', () => {
    expect(planShipments(basket, false)).toEqual({ main: { itemIds: ['mug', 'tee'], shippingMethod: 'Standard' }, split: { itemIds: ['case'] } });
  });
  it('tracked on Standard → one Standard order, case and all', () => {
    expect(planShipments(basket, true)).toEqual({ main: { itemIds: ['case', 'mug', 'tee'], shippingMethod: 'Standard' }, split: null });
  });
  it('a case on its own: Express only if its Standard is untracked', () => {
    expect(planShipments([L('case', 'phoneCase')], false).main.shippingMethod).toBe('Express');
    expect(planShipments([L('case', 'phoneCase')], true).main.shippingMethod).toBe('Standard');
  });
  it('no case → Standard, as before; a calendar next to an untracked case no longer drags the case to untracked post', () => {
    expect(planShipments([L('mug', 'mug'), L('cal', 'calendar-a4')], false)).toEqual({ main: { itemIds: ['mug', 'cal'], shippingMethod: 'Standard' }, split: null });
    // the mug has no Express at Prodigi (uk5, 28 Nov 2026): never asked for one, even beside a phone case
    expect(shippingMethodFor(['phoneCase', 'mug-11oz-red'])).toBe('Standard');
    expect(planShipments([L('case', 'phoneCase-iphone16pro-tough-matte'), L('mug', 'mug-11oz-red')], false)).toEqual({ main: { itemIds: ['mug'], shippingMethod: 'Standard' }, split: { itemIds: ['case'] } });
    expect(planShipments([L('case', 'phoneCase'), L('cal', 'calendar-a4')], false).split).toEqual({ itemIds: ['case'] });
  });
  it('once the case has gone on its own, a retry keeps the split (never a second case), even if Standard now looks tracked', () => {
    expect(planShipments(basket, true, true).split).toEqual({ itemIds: ['case'] });
  });
  it('tracked services, from Prodigi’s real quotes (26 Nov 2026)', () => {
    expect(isTrackedService({ carrier: 'Royal Mail', service: 'Standard Tracked' })).toBe(true);
    expect(isTrackedService({ carrier: 'Royal Mail', service: 'Royal Mail Tracked 48' })).toBe(true);
    expect(isTrackedService({ carrier: 'FedEx', service: 'FedEx Economy Tracked & Signed' })).toBe(true);
    expect(isTrackedService({ carrier: 'EVRi', service: 'Evri Standard 48' })).toBe(true);
    expect(isTrackedService({ carrier: 'Royal Mail', service: 'Royal Mail RM24' })).toBe(false);
    expect(isTrackedService({ carrier: 'Guernsey Post', service: 'Guernsey Post Standard' })).toBe(false);
    expect(isTrackedService({ carrier: '', service: '' })).toBe(false); // unknown → untracked → Express
  });
  it('the basket says tracked for a phone case now (it always travels tracked)', () => {
    expect(deliveryLine(['phoneCase', 'calendar-a4'])).toBe(deliveryLine(['calendar-a4']));
  });
});

// ── when it arrives (founder, 8 Dec 2026: "when is my stuff arriving?") ──
import { arrivalWindow, arrivesSeparately, deliveryDays, formatWindow, LEAD_DAYS, leadDays, lineDelivery, TRANSIT_DAYS } from '@/lib/delivery';
import { definedPriceList } from '@/server/catalogue';
import { CHRISTMAS_LAST_ORDER, routeOf } from '@/lib/season';

describe('arrival dates: Prodigi’s production time + the post, in UK working days', () => {
  const MON_7_DEC = new Date('2026-12-07T10:00:00Z');

  it('every product we sell has its own production time from Prodigi — none falls back to a guess', () => {
    const selling = new Set(definedPriceList().filter((v) => v.visibleInShop && !v.paused).map((v) => v.productKey));
    for (const k of selling) expect(LEAD_DAYS[k], k).toBeDefined();
  });

  it('the post: Standard 1–4 working days, Express 1–2 (the founder’s figures)', () => {
    expect(TRANSIT_DAYS).toEqual({ Standard: [1, 4], Express: [1, 2] });
    expect(lineDelivery('mug')).toEqual({ method: 'Standard', lead: [3, 3], transit: [1, 4] });
    expect(lineDelivery('mug-11oz-blue').lead).toEqual([3, 3]); // a variant line key finds its product
    expect(lineDelivery('cardPack-packof10').lead).toEqual([1, 1]); // …and "cardPack" isn't mistaken for "card"
  });

  it('the phone case goes Express (tracked)', () => {
    expect(lineDelivery('phoneCase')).toEqual({ method: 'Express', lead: [2, 3], transit: [1, 2] });
  });

  it('a Christmas "order by" date never promises sooner than our own arrival dates', () => {
    const selling = new Set(definedPriceList().filter((v) => v.visibleInShop && !v.paused).map((v) => v.productKey));
    for (const k of selling) {
      const last = CHRISTMAS_LAST_ORDER[2026]!.byRoute[routeOf(k)];
      expect(arrivalWindow(k, new Date(`${last}T20:00:00Z`)).to <= '2026-12-24', `${k}: order ${last}`).toBe(true);
    }
  });

  it('a product we don’t sell yet gets the slowest production time we know, never an early date', () => {
    expect(leadDays('kidsHoodie')).toEqual([5, 5]);
  });

  it('the window counts working days from the order day, skipping weekends and bank holidays', () => {
    // card: made in 1, posted in 1–4 → Mon 7 Dec + 2 = Wed 9, + 5 = Mon 14
    expect(arrivalWindow('card', MON_7_DEC)).toEqual({ method: 'Standard', from: '2026-12-09', to: '2026-12-14' });
    // calendar: 5 + 1–4 → Tue 15 … Fri 18
    expect(arrivalWindow('calendar-a4', MON_7_DEC)).toMatchObject({ from: '2026-12-15', to: '2026-12-18' });
    // ordered on Sat 19 Dec: a mug (3 + 1–4) — Christmas Day and the Boxing Day holiday (Mon 28) don’t count
    expect(arrivalWindow('mug', new Date('2026-12-19T10:00:00Z'))).toMatchObject({ from: '2026-12-24', to: '2026-12-31' });
  });

  it('the day is London’s: late on a Sunday evening UTC in summer is already Monday', () => {
    expect(arrivalWindow('card', new Date('2026-07-05T23:30:00Z')).from).toBe('2026-07-08'); // Mon 6 + 2
  });

  it('says so when the pieces arrive on different days', () => {
    expect(arrivesSeparately(['card', 'calendar'], MON_7_DEC)).toBe(true);
    expect(arrivesSeparately(['mug', 'framedPrint', 'jigsaw'], MON_7_DEC)).toBe(false); // all 3 days + standard post
    expect(arrivesSeparately([], MON_7_DEC)).toBe(false);
  });

  it('reads as a short date range', () => {
    expect(formatWindow('2026-12-09', '2026-12-14')).toBe('wed 9 – mon 14 dec');
    expect(formatWindow('2026-12-30', '2027-01-05')).toBe('wed 30 dec – tue 5 jan');
    expect(formatWindow('2026-12-09', '2026-12-09')).toBe('wed 9 dec');
  });

  it('search engines + the Merchant feed get the same numbers', () => {
    expect(deliveryDays('cushion')).toEqual({ handling: [3, 5], transit: [1, 4] });
  });
});
