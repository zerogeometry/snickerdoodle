'use client';

import { CARD_PACK_KEY, packSizeOf } from '@/lib/card-packs';
import { gbp } from '@/lib/store';
import type { CatalogueProduct } from '@/server/catalogue';
import { Select, type SelectOption } from '@/ui/primitives/Select';

/**
 * ONE card page (founder, 3 Dec 2026): a greetings card's Size is "single", "pack of 5" or "pack of 10".
 * Single is the single card's own page; a pack is the card-pack builder (a drawing per card). The two
 * stay separate products underneath (their own prices, the free first card, gift links, the shop's
 * product pages), so choosing across them moves to the other page — the drawing in progress comes too.
 */

/** A size value: the single card, or a pack of n. */
export type CardSizeValue = 'single' | `pack-${number}`;

export const cardSizeValue = (packSize: number | null): CardSizeValue => (packSize ? `pack-${packSize}` : 'single');
/** The pack size a value names, or null for the single card. */
export const packSizeFromValue = (v: string): number | null => {
  const m = /^pack-(\d+)$/.exec(v);
  return m ? Number(m[1]) : null;
};

/** Where a size lives: the single card's page, or the pack builder at that size. */
export const cardSizeHref = (v: string): string => {
  const n = packSizeFromValue(v);
  return n ? `/customize/${CARD_PACK_KEY}?size=${n}` : '/customize/card';
};

/** The options, from the catalogue's single card and pack variants (prices are the catalogue's; the server re-prices). */
export function cardSizeOptions(products: readonly CatalogueProduct[] | null, only?: 'single' | 'packs'): SelectOption<CardSizeValue>[] {
  const card = products?.find((p) => p.key === 'card');
  const pack = products?.find((p) => p.key === CARD_PACK_KEY);
  const out: SelectOption<CardSizeValue>[] = [];
  const single = card?.variants.find((v) => v.isDefault) ?? card?.variants[0];
  if (single && only !== 'packs') out.push({ value: 'single', label: 'single', note: gbp(single.pricePence) });
  if (only !== 'single') {
    const packs = (pack?.variants ?? [])
      .map((v) => ({ v, n: packSizeOf(v.attributes.size) }))
      .filter((x): x is { v: (typeof x)['v']; n: number } => x.n !== null)
      .sort((a, b) => a.n - b.n);
    for (const { v, n } of packs) out.push({ value: `pack-${n}`, label: `pack of ${n}`, note: `${gbp(v.pricePence)} · ${gbp(Math.round(v.pricePence / n))} a card` });
  }
  return out;
}

/** The Size dropdown on both card pages. `only` limits it while a basket line is being edited (a line can't change product). */
export function CardSizeSelect({
  products,
  value,
  onChange,
  only,
  className = 'mt-4',
}: {
  products: readonly CatalogueProduct[] | null;
  value: CardSizeValue;
  onChange: (v: CardSizeValue) => void;
  only?: 'single' | 'packs';
  className?: string;
}) {
  const options = cardSizeOptions(products, only);
  if (options.length < 2) return null;
  return (
    <div className={className}>
      <p className="text-[11px] font-extrabold uppercase tracking-wide text-ink-soft">Size</p>
      <Select label="card size" hideLabel value={value} options={options} onChange={onChange} className="mt-2" />
    </div>
  );
}
