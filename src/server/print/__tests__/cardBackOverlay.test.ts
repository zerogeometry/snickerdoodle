import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { cardBackBadgeOverlay } from '@/server/print/seedMockups';
import { CARD_BACK_BADGE } from '@/server/print/cardPrint';

// The on-screen "opened out" card carries the SAME back artwork the print does, placed the same way over the
// back panel — so the picture a parent sees is the card they get (not the folder's old logo overlay).
describe('card "opened out" picture — the back artwork matches the print', () => {
  const W = 2000, H = 2000;
  const back = { x0: 223 / W, y0: 456 / H, x1: 1000 / W, y1: 1544 / H }; // the founder's back panel

  it('is a see-through W×H overlay with the back artwork over the back panel, as the print places it, nothing elsewhere', async () => {
    const png = await cardBackBadgeOverlay(W, H, back);
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([W, H]);
    const alpha = (x: number, y: number) => data[(Math.round(y) * W + Math.round(x)) * 4 + 3]!;
    const pw = (back.x1 - back.x0) * W, ph = (back.y1 - back.y0) * H;
    const cx = back.x0 * W + pw * CARD_BACK_BADGE.cxFrac, cy = back.y0 * H + ph * CARD_BACK_BADGE.cyFrac;
    const r = (pw * CARD_BACK_BADGE.widthFrac) / 2;
    let ink = 0; // the mark's ink (logo, "keep the magic", the web address) in its box at the foot of the back panel
    for (let y = cy - ph * 0.09; y < cy + ph * 0.09; y += 2) for (let x = cx - r; x < cx + r; x += 2) if (alpha(x, y) > 200) ink++;
    expect(ink).toBeGreaterThan(200);
    expect(alpha(cx - r * 1.3, cy)).toBe(0); // just beyond it, either side: clear
    expect(alpha(cx + r * 1.3, cy)).toBe(0);
    expect(alpha(W / 2 + 200, H / 2)).toBe(0); // beyond the back panel (the front): clear
    // the card's own QR code (→ /?card) sits mid-panel; the top of the panel stays clear
    let qr = 0;
    for (let y = back.y0 * H + ph * 0.42; y < back.y0 * H + ph * 0.58; y += 2) for (let x = back.x0 * W + pw * 0.39; x < back.x0 * W + pw * 0.61; x += 2) if (alpha(x, y) > 200) qr++;
    expect(qr).toBeGreaterThan(200);
    expect(alpha(back.x0 * W + pw / 2, back.y0 * H + ph * 0.2)).toBe(0);
  });
});
