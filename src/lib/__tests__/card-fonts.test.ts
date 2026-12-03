import { describe, expect, it } from 'vitest';
import { CARD_FONT_DEFAULT, cardFontCss, normalizeCardFont, pickerFonts } from '@/lib/card-fonts';
import { newCardMessage } from '@/ui/components/CardInside';

describe('card message fonts — Gaegu, the brand’s handwriting, is the default (founder, 3 Dec 2026)', () => {
  it('a new message starts in Gaegu, and the picker offers it first, in and out of season', () => {
    expect(CARD_FONT_DEFAULT).toBe('gaegu');
    expect(newCardMessage().font).toBe('gaegu');
    expect(pickerFonts(false)[0]!.token).toBe('gaegu');
    expect(pickerFonts(true)[0]!.token).toBe('gaegu');
    expect(cardFontCss('gaegu')).toContain("'Gaegu'");
  });

  it('a message already chosen in another font keeps it; only an unknown one falls back to Gaegu', () => {
    expect(normalizeCardFont('caveat')).toBe('caveat');
    expect(normalizeCardFont('elfin')).toBe('elfin');
    expect(normalizeCardFont('comic-sans')).toBe('gaegu');
    expect(normalizeCardFont(undefined)).toBe('gaegu');
  });
});
