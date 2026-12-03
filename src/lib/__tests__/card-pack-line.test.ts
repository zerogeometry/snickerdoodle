import { beforeEach, describe, expect, it } from 'vitest';
import { cardPackLine, newPackLineId, packLineBase, packLineId } from '@/lib/card-pack-line';
import { orderItemsFor, useBasket, type BasketItem, type PackCardLine } from '@/lib/store';

/**
 * The card PACK basket line (D22): ONE line (qty = how many packs), carrying its N cards and optionally ONE inside
 * message — and the order payload sends WHICH drawings only (never a price), as `{ productKey, qty, cards, message? }`.
 */
const COVER = { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0 };
const cardOf = (assetId: string, over: Partial<PackCardLine> = {}): PackCardLine => ({ assetId, transform: COVER, ...over });
const FIVE = { id: 'var-5', sku: 'cardPack', pricePence: 1200 };
const TEN = { id: 'var-10', sku: 'cardPack-packof10', pricePence: 2100 };

beforeEach(() => useBasket.setState({ items: [] }));

describe('cardPackLine — the basket line shape', () => {
  it('is one card-pack line carrying exactly its cards, in pack order (repeats allowed)', () => {
    const cards = [cardOf('a'), cardOf('b'), cardOf('a'), cardOf('c', { sourceObjectId: 'cut-c' }), cardOf('a')];
    const line = cardPackLine({ id: 'pack-1', variant: FIVE, packSize: 5, cards, previewVariantId: 'card-var' });
    expect(line).toMatchObject({ id: 'pack-1', name: 'doodle card pack', product: 'cardPack', sku: 'cardPack', variantId: 'var-5', pricePence: 1200, sub: '5 cards · blank inside', previewVariantId: 'card-var' });
    expect(line.cards).toEqual(cards);
    expect(line).not.toHaveProperty('artwork'); // a pack is never a single-artwork line
    expect(line.message).toBeUndefined(); // blank inside — no printed message
  });

  it('carries ONE inside message for every card (founder, 3 Dec 2026), and says so on the line', () => {
    const message = { greeting: 'Merry Christmas!', message: 'love from all of us', signature: 'the Hartleys x', note: '', font: 'caveat', fontScale: 1 };
    const line = cardPackLine({ id: 'pack-1', variant: FIVE, packSize: 5, cards: ['a', 'b', 'c', 'd', 'e'].map((x) => cardOf(x)), message });
    expect(line.message).toEqual(message);
    expect(line.sub).toBe('5 cards · with a message');
    // an edit back to blank clears it (the key is always there, like the colour)
    const blank = cardPackLine({ id: 'pack-1', variant: FIVE, packSize: 5, cards: ['a', 'b', 'c', 'd', 'e'].map((x) => cardOf(x)), message: null });
    expect(blank).toHaveProperty('message', undefined);
    expect(blank.sub).toBe('5 cards · blank inside');
  });

  it('refuses a pack with the wrong number of cards', () => {
    expect(() => cardPackLine({ id: 'p', variant: TEN, packSize: 10, cards: [cardOf('a')] })).toThrow(/needs 10 cards/);
  });

  it('gives every pack its own line id, so two packs never fold into one pack × 2', () => {
    expect(newPackLineId()).toMatch(/^pack-/);
    expect(newPackLineId()).not.toBe(newPackLineId());
  });
});

describe('a pack line in the basket: its qty is how many packs (founder, 26 Nov 2026)', () => {
  const line = () => cardPackLine({ id: 'pack-1', variant: FIVE, packSize: 5, cards: ['a', 'b', 'c', 'd', 'e'].map((x) => cardOf(x)) });

  it('adds as qty 1', () => {
    useBasket.getState().add(line());
    expect(useBasket.getState().items).toHaveLength(1);
    expect(useBasket.getState().items[0]).toMatchObject({ id: 'pack-1', qty: 1 });
  });

  it('re-adding the same pack line replaces its cards (keeping how many packs) rather than adding one', () => {
    useBasket.getState().add(line());
    useBasket.getState().add({ ...line(), cards: Array.from({ length: 5 }, () => cardOf('z')) });
    expect(useBasket.getState().items[0]).toMatchObject({ qty: 1 });
    useBasket.getState().setQty('pack-1', 2);
    useBasket.getState().add({ ...line(), cards: Array.from({ length: 5 }, () => cardOf('z')) });
    expect(useBasket.getState().items).toHaveLength(1);
    expect(useBasket.getState().items[0]).toMatchObject({ qty: 2 });
    useBasket.getState().setQty('pack-1', 1);
    const [only] = useBasket.getState().items;
    expect(only).toMatchObject({ qty: 1 });
    expect(only!.cards!.every((c) => c.assetId === 'z')).toBe(true);
  });

  it('setQty counts packs up and down; 0 removes it', () => {
    useBasket.getState().add(line());
    useBasket.getState().setQty('pack-1', 3);
    expect(useBasket.getState().items[0]!.qty).toBe(3);
    useBasket.getState().setQty('pack-1', 0);
    expect(useBasket.getState().items).toHaveLength(0);
  });

  it('editing the cards keeps the line, its place and qty 1', () => {
    useBasket.setState({ items: [{ id: 'cat-mug', name: 'mug', product: 'mug', pricePence: 1500, qty: 2 } as BasketItem] });
    useBasket.getState().add(line());
    const { id, ...fields } = cardPackLine({ id: 'pack-1', variant: TEN, packSize: 10, cards: Array.from({ length: 10 }, () => cardOf('q')) });
    useBasket.getState().update(id, fields);
    const items = useBasket.getState().items;
    expect(items.map((i) => i.id)).toEqual(['cat-mug', 'pack-1']);
    expect(items[1]).toMatchObject({ qty: 1, sku: 'cardPack-packof10', sub: '10 cards · blank inside' });
    expect(items[1]!.cards).toHaveLength(10);
  });
});

describe('orderItemsFor — what the order action receives', () => {
  it('sends a pack as its sku + how many packs + its cards, without price, artwork or display-only fields', () => {
    const pack = { ...cardPackLine({ id: 'pack-1', variant: FIVE, packSize: 5, cards: [cardOf('a', { sourceObjectId: 'cut' }), ...['b', 'c', 'd', 'e'].map((x) => cardOf(x))], previewVariantId: 'card-var' }), qty: 1 };
    // four packs in the basket (its − / +): the checkout quotes four, so the order asks for four, not one
    const [sent] = orderItemsFor([{ ...pack, qty: 4 }]);
    expect(sent).toEqual({
      productKey: 'cardPack',
      qty: 4,
      cards: [{ assetId: 'a', transform: COVER, sourceObjectId: 'cut' }, ...['b', 'c', 'd', 'e'].map((x) => ({ assetId: x, transform: COVER }))],
    });
  });

  it('sends a pack’s ONE inside message with its cards (never as a single artwork), and none when it is blank', () => {
    const message = { greeting: 'hi', message: 'x', signature: '', note: '', font: 'caveat', fontScale: 1 };
    const cards = ['a', 'b', 'c', 'd', 'e'].map((x) => cardOf(x));
    const [sent] = orderItemsFor([{ ...cardPackLine({ id: 'pack-1', variant: FIVE, packSize: 5, cards, message }), qty: 2 }]);
    expect(sent).toMatchObject({ productKey: 'cardPack', qty: 2, message });
    expect(sent).not.toHaveProperty('artwork');
    const [blank] = orderItemsFor([{ ...cardPackLine({ id: 'pack-2', variant: FIVE, packSize: 5, cards }), qty: 1 }]);
    expect(blank).not.toHaveProperty('message');
  });

  it('leaves an ordinary personalised line as it was (artwork + per-print details)', () => {
    const tee: BasketItem = { id: 'cat-kidsTee', name: 'kids tee', product: 'kidsTee', pricePence: 2500, qty: 2, sku: 'kidsTee-5-6', artwork: { assetId: 'x', transform: COVER } };
    expect(orderItemsFor([tee])).toEqual([{ productKey: 'kidsTee-5-6', qty: 2, artwork: { assetId: 'x', transform: COVER, back: undefined, message: undefined, cardImageSpan: undefined } }]);
  });
});

describe('a pack’s base colour — one per pack line', () => {
  const five = () => ['a', 'b', 'c', 'd', 'e'].map((x) => cardOf(x));

  it('the colour is part of the line id and the line (normalised), and named in its sub line', () => {
    const line = cardPackLine({ id: 'pack-1', variant: FIVE, packSize: 5, cards: five(), ground: '#C8402A' });
    expect(line).toMatchObject({ id: 'pack-1~c8402a', ground: '#c8402a', sub: '5 cards · on red · blank inside' });
  });

  it('junk or white means no colour: the plain id, no ground, the plain sub line', () => {
    for (const none of [undefined, null, '', '#ffffff', 'white', '#fff', 'c8402a', '#12345g']) {
      const line = cardPackLine({ id: 'pack-1', variant: FIVE, packSize: 5, cards: five(), ground: none });
      expect(line.id, String(none)).toBe('pack-1');
      expect(line.ground).toBeUndefined();
      expect(line.sub).toBe('5 cards · blank inside');
    }
  });

  it('re-colouring keeps the pack’s own base id (never a different pack)', () => {
    expect(packLineId('pack-1~c8402a', '#26334f')).toBe('pack-1~26334f');
    expect(packLineId('pack-1~c8402a', '#ffffff')).toBe('pack-1');
    expect(packLineBase('pack-1~c8402a')).toBe('pack-1');
    expect(packLineBase('pack-1')).toBe('pack-1');
  });

  it('editing a pack’s colour re-keys the same line in place — still qty 1, still one line', () => {
    useBasket.setState({ items: [{ id: 'cat-mug', name: 'mug', product: 'mug', pricePence: 1500, qty: 2 } as BasketItem] });
    useBasket.getState().add(cardPackLine({ id: 'pack-1', variant: FIVE, packSize: 5, cards: five(), ground: '#c8402a' }));
    const { id, ...fields } = cardPackLine({ id: 'pack-1~c8402a', variant: FIVE, packSize: 5, cards: five() }); // back to white
    useBasket.getState().update('pack-1~c8402a', fields, id);
    const items = useBasket.getState().items;
    expect(items.map((i) => i.id)).toEqual(['cat-mug', 'pack-1']);
    expect(items[1]).toMatchObject({ qty: 1, sub: '5 cards · blank inside' });
    expect(items[1]!.ground).toBeUndefined();
  });

  it('the order payload carries the pack’s colour once, beside its cards', () => {
    const pack = { ...cardPackLine({ id: 'pack-1', variant: FIVE, packSize: 5, cards: five(), ground: '#0b6623' }), qty: 1 };
    const [sent] = orderItemsFor([pack]);
    expect(sent).toEqual({ productKey: 'cardPack', qty: 1, ground: '#0b6623', cards: five().map((c) => ({ assetId: c.assetId, transform: COVER })) });
  });
});
