import { describe, it, expect } from 'vitest';
import sharp, { type OutputInfo } from 'sharp';
import { assembleCardPrintSpread, CARD_BACK_BADGE, CARD_SPREAD, CARD_PANEL_X } from '@/server/print/cardPrint';
import { renderCardBack } from '@/server/print/cardBranding';
import type { ScreenedCardMessage } from '@/server/textSafety';

const PANEL_W = CARD_SPREAD.widthPx / 4;
const MIDY = Math.round(CARD_SPREAD.heightPx / 2);
const green = () => sharp({ create: { width: 1500, height: 2100, channels: 3, background: { r: 40, g: 170, b: 80 } } }).png().toBuffer();
const magenta = () => sharp({ create: { width: 400, height: 400, channels: 4, background: { r: 210, g: 40, b: 180, alpha: 1 } } }).png().toBuffer();
const tf = { scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0 as const };
const message = (over: Partial<ScreenedCardMessage> = {}): ScreenedCardMessage => ({
  greeting: 'Happy Birthday, Mabel!', message: 'Hope your day is lovely.', signature: 'love, Mum x', note: 'for you', font: 'caveat', fontScale: 1, ...over,
});

async function pixels(png: Buffer) {
  return sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}
function at(buf: { data: Buffer; info: OutputInfo }, x: number, y: number): [number, number, number] {
  const i = (y * buf.info.width + x) * buf.info.channels;
  return [buf.data[i]!, buf.data[i + 1]!, buf.data[i + 2]!];
}
const isGreen = ([r, g, b]: number[]) => g! > 120 && r! < 120 && b! < 130;
const isWhite = ([r, g, b]: number[]) => r! > 240 && g! > 240 && b! > 240;
// dark ink anywhere in a vertical band (text present)
function bandInk(buf: { data: Buffer; info: OutputInfo }, x0: number, x1: number): number {
  let n = 0;
  for (let y = 40; y < buf.info.height - 40; y += 4) for (let x = x0 + 40; x < x1 - 40; x += 4) {
    const [r, g, b] = at(buf, x, y);
    if (r < 120 && g < 120 && b < 120) n++;
  }
  return n;
}
const centre = (panelX: number) => Math.round(panelX + PANEL_W / 2);

describe('card 4-panel print assembly', () => {
  it('outputs the exact Prodigi artboard size', async () => {
    const out = await assembleCardPrintSpread({ design: await green(), transform: tf, span: 'front', message: null });
    const m = await sharp(out).metadata();
    expect(`${m.width}x${m.height}`).toBe('6120x2160');
  });

  it('FRONT-ONLY: design on the outer-front panel; rear white; inside white when blank', async () => {
    const p = await pixels(await assembleCardPrintSpread({ design: await green(), transform: tf, span: 'front', message: null }));
    expect(isGreen(at(p, centre(CARD_PANEL_X.outerFront), MIDY))).toBe(true); // design → outer front
    expect(isWhite(at(p, centre(CARD_PANEL_X.outerRear), MIDY))).toBe(true); // rear stays white
    expect(bandInk(p, CARD_PANEL_X.insideFront, CARD_PANEL_X.insideFront + PANEL_W)).toBe(0); // blank inside
    expect(bandInk(p, CARD_PANEL_X.insideBack, CARD_PANEL_X.insideBack + PANEL_W)).toBe(0);
  });

  it('FULL-WIDTH: the design spans outer rear AND front', async () => {
    const p = await pixels(await assembleCardPrintSpread({ design: await green(), transform: tf, span: 'full', message: null }));
    expect(isGreen(at(p, centre(CARD_PANEL_X.outerRear), MIDY))).toBe(true); // now the rear shows the design too
    expect(isGreen(at(p, centre(CARD_PANEL_X.outerFront), MIDY))).toBe(true);
  });

  it('the back artwork covers the outer-rear panel, contained and centred — its mark lands where the artwork puts it', async () => {
    // a stand-in shaped like the founder's artwork (1051×1500): a magenta mark where the real one sits, clear above
    const standIn = await sharp({ create: { width: 1051, height: 1500, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 345, height: 252, channels: 4, background: { r: 220, g: 40, b: 200, alpha: 1 } } }, left: 352, top: 1118 }])
      .png()
      .toBuffer();
    const p = await pixels(await assembleCardPrintSpread({ design: await green(), transform: tf, span: 'front', message: null, branding: standIn }));
    const [r, g, b] = at(p, Math.round(PANEL_W * CARD_BACK_BADGE.cxFrac), Math.round(CARD_SPREAD.heightPx * CARD_BACK_BADGE.cyFrac));
    expect(r > 160 && b > 130 && g < 110).toBe(true); // the mark, at the artwork's spot on the back
    expect(isWhite(at(p, centre(CARD_PANEL_X.outerRear), MIDY))).toBe(true); // the back's middle stays clear
    expect(isGreen(at(p, centre(CARD_PANEL_X.outerFront), MIDY))).toBe(true); // never over the front
  });

  it('the back artwork is the founder’s asset — a transparent PNG with real ink', async () => {
    const badge = renderCardBack();
    const m = await sharp(badge).metadata();
    expect(m.format).toBe('png');
    expect(m.hasAlpha).toBe(true); // transparent surround so it composites over any back
    // dark logo ink present (not a blank asset)
    const { data, info } = await sharp(badge).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let ink = 0;
    for (let i = 0; i < data.length; i += info.channels) if (data[i + 3]! > 40 && data[i]! < 120) ink++;
    expect(ink).toBeGreaterThan(200);
  });

  it('the back artwork prints inside the safe area, and is scaled up no more than 1.5× (≥ 200 dpi)', async () => {
    const art = renderCardBack();
    const m = await sharp(art).metadata();
    const scale = Math.min(PANEL_W / m.width!, CARD_SPREAD.heightPx / m.height!);
    expect(scale).toBeLessThanOrEqual(1.5); // a 1530×2160 export from the founder would print at a full 300 dpi
    // its ink, as printed on the panel: ≥ 15px bleed + 3mm (≈35px) from every trim edge and the fold
    const { data, info } = await sharp(art).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let x0 = info.width, y0 = info.height, x1 = 0, y1 = 0;
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * 4 + 3]! > 40) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    }
    const offX = (PANEL_W - m.width! * scale) / 2, offY = (CARD_SPREAD.heightPx - m.height! * scale) / 2;
    const SAFE = 15 + 35;
    expect(offX + x0 * scale).toBeGreaterThanOrEqual(SAFE);
    expect(offX + (x1 + 1) * scale).toBeLessThanOrEqual(PANEL_W - SAFE);
    expect(offY + y0 * scale).toBeGreaterThanOrEqual(SAFE);
    expect(offY + (y1 + 1) * scale).toBeLessThanOrEqual(CARD_SPREAD.heightPx - SAFE);
  });

  // the logo's dark cocoa ink in the logo's box on the back
  function logoInk(p: { data: Buffer; info: OutputInfo }): number {
    const w = Math.round(PANEL_W * CARD_BACK_BADGE.widthFrac);
    const x0 = Math.round(PANEL_W * CARD_BACK_BADGE.cxFrac - w / 2), y0 = Math.round(CARD_SPREAD.heightPx * CARD_BACK_BADGE.cyFrac - w / 4);
    let ink = 0;
    for (let y = y0; y < y0 + w / 2; y += 2) for (let x = x0; x < x0 + w; x += 2) {
      const [r, g, b] = at(p, x, y);
      if (r < 110 && g < 80 && b < 80) ink++;
    }
    return ink;
  }
  const seeThrough = () => // a cut-out drawing: a green blob up top of a transparent sheet, clear of the logo
    sharp({ create: { width: 1500, height: 2100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="600" fill="#28aa50"/></svg>'), left: 300, top: 200 }])
      .png()
      .toBuffer();

  it('front-only card: the real logo prints on the white back', async () => {
    const p = await pixels(await assembleCardPrintSpread({ design: await green(), transform: tf, span: 'front', message: null, branding: renderCardBack() }));
    expect(logoInk(p)).toBeGreaterThan(100);
  });

  it('full-width card: NO logo — a drawing on front and back never carries one (founder’s strict rule, 19 Nov 2026)', async () => {
    const p = await pixels(await assembleCardPrintSpread({ design: await green(), transform: tf, span: 'full', message: null, branding: renderCardBack() }));
    expect(logoInk(p)).toBe(0);
    expect(isGreen(at(p, Math.round(PANEL_W * CARD_BACK_BADGE.cxFrac), Math.round(CARD_SPREAD.heightPx * CARD_BACK_BADGE.cyFrac)))).toBe(true);
  });

  it('full-width card with a cut-out drawing: still NO logo, even where the back is bare', async () => {
    const p = await pixels(await assembleCardPrintSpread({ design: await seeThrough(), transform: tf, span: 'full', message: null, branding: renderCardBack() }));
    expect(logoInk(p)).toBe(0);
    expect(isWhite(at(p, Math.round(PANEL_W * CARD_BACK_BADGE.cxFrac), Math.round(CARD_SPREAD.heightPx * CARD_BACK_BADGE.cyFrac)))).toBe(true); // bare white back
    expect(isWhite(at(p, 60, MIDY))).toBe(true);
  });

  it('a message prints the note on inside-front and the greeting/message/signature on inside-back', async () => {
    const p = await pixels(await assembleCardPrintSpread({ design: await green(), transform: tf, span: 'front', message: message() }));
    expect(bandInk(p, CARD_PANEL_X.insideFront, CARD_PANEL_X.insideFront + PANEL_W)).toBeGreaterThan(20); // note text
    expect(bandInk(p, CARD_PANEL_X.insideBack, CARD_PANEL_X.insideBack + PANEL_W)).toBeGreaterThan(20); // message text
    // the OUTSIDE panels carry no message ink (design/white only)
    expect(bandInk(p, CARD_PANEL_X.outerFront, CARD_PANEL_X.outerFront + PANEL_W)).toBe(0);
  });
});

describe('card print — the base colour fills the OUTSIDE, never the inside', () => {
  const TOMATO = '#c8402a';
  const isTomato = ([r, g, b]: number[]) => Math.abs(r! - 0xc8) < 6 && Math.abs(g! - 0x40) < 6 && Math.abs(b! - 0x2a) < 6;
  // A see-through drawing: a green blob in the middle of a transparent sheet (a lifted-off cutout).
  const cutout = async () =>
    sharp({ create: { width: 1500, height: 2100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: await sharp({ create: { width: 300, height: 300, channels: 4, background: { r: 40, g: 170, b: 80, alpha: 1 } } }).png().toBuffer(), left: 600, top: 900 }])
      .png()
      .toBuffer();
  const near = (panelX: number) => panelX + 60; // well inside the panel, away from the drawing in its middle
  const panelSamples = (panelX: number): [number, number][] => [[near(panelX), 60], [near(panelX), MIDY], [panelX + PANEL_W - 60, CARD_SPREAD.heightPx - 60]];

  it('FRONT-ONLY: the front panel is the colour where the drawing is see-through, the drawing sits on it; rear + inside stay white', async () => {
    const p = await pixels(await assembleCardPrintSpread({ design: await cutout(), transform: tf, span: 'front', message: null, groundHex: TOMATO }));
    for (const [x, y] of panelSamples(CARD_PANEL_X.outerFront)) expect(isTomato(at(p, x, y)), `front ${x},${y}`).toBe(true);
    expect(isGreen(at(p, centre(CARD_PANEL_X.outerFront), MIDY))).toBe(true); // the drawing, on top of the colour
    for (const [x, y] of panelSamples(CARD_PANEL_X.outerRear)) expect(isWhite(at(p, x, y)), `rear ${x},${y}`).toBe(true);
    for (const panel of [CARD_PANEL_X.insideFront, CARD_PANEL_X.insideBack]) {
      for (const [x, y] of [...panelSamples(panel), [centre(panel), MIDY] as [number, number]]) expect(isWhite(at(p, x, y)), `inside ${x},${y}`).toBe(true);
    }
  });

  it('FULL-WIDTH: the rear takes the colour too, and there is no back logo', async () => {
    const p = await pixels(await assembleCardPrintSpread({ design: await cutout(), transform: tf, span: 'full', message: null, branding: await magenta(), groundHex: TOMATO }));
    // the drawing now straddles the fold, so sample the colour away from it: the outer edges + corners
    const farFront = CARD_PANEL_X.outerFront + PANEL_W - 60;
    for (const [x, y] of [[farFront, 60], [farFront, MIDY], [farFront, CARD_SPREAD.heightPx - 60]] as [number, number][]) expect(isTomato(at(p, x, y)), `front ${x},${y}`).toBe(true);
    expect(isGreen(at(p, CARD_PANEL_X.outerFront, MIDY))).toBe(true); // the drawing, across the fold
    for (const [x, y] of [[60, 60], [60, MIDY], [centre(CARD_PANEL_X.outerRear), 60]] as [number, number][]) expect(isTomato(at(p, x, y)), `rear ${x},${y}`).toBe(true);
    // the logo spot is just the colour: front-and-back cards carry no logo
    expect(isTomato(at(p, Math.round(PANEL_W * CARD_BACK_BADGE.cxFrac), Math.round(CARD_SPREAD.heightPx * CARD_BACK_BADGE.cyFrac)))).toBe(true);
    for (const panel of [CARD_PANEL_X.insideFront, CARD_PANEL_X.insideBack]) {
      for (const [x, y] of panelSamples(panel)) expect(isWhite(at(p, x, y)), `inside ${x},${y}`).toBe(true);
    }
  });

  it('with a printed message, the inside stays white paper behind the words', async () => {
    const p = await pixels(await assembleCardPrintSpread({ design: await cutout(), transform: tf, span: 'front', message: message(), groundHex: TOMATO }));
    for (const panel of [CARD_PANEL_X.insideFront, CARD_PANEL_X.insideBack]) {
      for (const [x, y] of panelSamples(panel)) expect(isWhite(at(p, x, y)), `inside ${x},${y}`).toBe(true);
    }
  });

  it('no colour (null / absent) is the card exactly as before — byte for byte', async () => {
    const design = await cutout();
    const plain = await assembleCardPrintSpread({ design, transform: tf, span: 'front', message: null });
    const nulled = await assembleCardPrintSpread({ design, transform: tf, span: 'front', message: null, groundHex: null });
    expect(nulled.equals(plain)).toBe(true);
    const p = await pixels(plain);
    for (const [x, y] of panelSamples(CARD_PANEL_X.outerFront)) expect(isWhite(at(p, x, y))).toBe(true);
  });
});
