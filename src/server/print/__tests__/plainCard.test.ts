import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { plainCard } from '../instantContext';

/**
 * The card's plain photo (founder, 28 Nov 2026): a card's product photo is only its envelope — the drawing IS
 * the card — so before there's a drawing the tile shows a blank white card where the drawing goes.
 */
describe('the plain card photo', () => {
  it('paints a white card through the mask, shadows the envelope beside it, and leaves the rest alone', async () => {
    const kraft = { r: 170, g: 130, b: 90 };
    const blank = await sharp({ create: { width: 600, height: 600, channels: 4, background: { ...kraft, alpha: 1 } } }).png().toBuffer();
    // the card: a white rectangle on black, 200..400 across, 150..450 down
    const mask = await sharp({ create: { width: 600, height: 600, channels: 3, background: { r: 0, g: 0, b: 0 } } })
      .composite([{ input: { create: { width: 200, height: 300, channels: 3, background: { r: 255, g: 255, b: 255 } } }, left: 200, top: 150 }])
      .png()
      .toBuffer();
    const { data, info } = await sharp(await plainCard(blank, mask)).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => {
      const i = (y * info.width + x) * info.channels;
      return [data[i]!, data[i + 1]!, data[i + 2]!];
    };
    expect(info.width).toBe(600);
    for (const [x, y] of [[300, 300], [210, 160], [390, 440]] as const) for (const v of at(x, y)) expect(v).toBeGreaterThanOrEqual(250); // the card is white
    const shade = at(300, 453); // just below the card: in its shadow
    expect(shade[0]!).toBeLessThan(kraft.r - 10);
    const far = at(40, 40); // well away: the envelope as it was
    expect(Math.abs(far[0]! - kraft.r)).toBeLessThanOrEqual(3);
    expect(Math.abs(far[1]! - kraft.g)).toBeLessThanOrEqual(3);
    expect(Math.abs(far[2]! - kraft.b)).toBeLessThanOrEqual(3);
  });
});
