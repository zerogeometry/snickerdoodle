import { test, expect, type Page } from './test';
import { createHash } from 'node:crypto';
import { quietCookies } from './helpers';

/**
 * Drawing keeps up with the pen (4 Dec 2026: on a blank canvas the line lagged further behind with
 * every line drawn — each pointer move rebuilt the whole 1600px picture pixel by pixel, re-rendered
 * the Studio and repainted every earlier crayon line across the whole screen).
 *
 * Timing is too noisy to test directly, so this checks the WORK instead: while a line is being drawn
 * the picture's pixels are never rebuilt and the picture canvas is never repainted — the live line
 * goes on its own canvas over the top — however many lines are already there. On lift it lands on the
 * picture, exactly once, and the live canvas is clear again.
 */
const PICTURE = 'canvas[aria-label^="your drawing"]';
const LIVE = 'canvas[data-testid="studio-live-line"]';

async function openBlankStudio(page: Page) {
  await quietCookies(page);
  await page.goto('/start-creating');
  await page.getByRole('button', { name: /design from scratch/i }).first().click();
  await page.getByRole('group', { name: 'canvas shape' }).getByRole('button').first().click();
  await expect(page).toHaveURL(/\/studio$/);
  await page.waitForFunction((sel) => {
    const c = document.querySelector(sel) as HTMLCanvasElement | null;
    return !!c && c.width > 0 && c.height > 0;
  }, PICTURE);
  await page.waitForTimeout(800);
  await page.getByRole('toolbar', { name: 'studio tools' }).getByRole('button', { name: 'draw', exact: true }).click();
}

/** A finger line across the picture, with real touch input. `lift: false` leaves the finger down. */
async function fingerLine(page: Page, dy: number, opts: { lift?: boolean; moves?: number } = {}) {
  const r = (await page.locator(PICTURE).boundingBox())!;
  const y = r.y + r.height * 0.3 + dy;
  const n = opts.moves ?? 16;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width * 0.15, y }] });
  for (let i = 1; i <= n; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: r.x + r.width * (0.15 + (0.7 * i) / n), y: y + Math.sin(i / 2) * 12 }] });
  }
  if (opts.lift !== false) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  return cdp;
}

const picture = async (page: Page) => createHash('sha1').update(await page.locator(PICTURE).screenshot()).digest('hex');

/** Count the heavy canvas work on the PICTURE canvas: a pixel rebuild (putImageData on any canvas)
 * and a full repaint (clearRect on the picture canvas). */
async function countWork(page: Page) {
  await page.evaluate((sel) => {
    const w = window as unknown as { __work: { put: number; repaint: number } };
    w.__work = { put: 0, repaint: 0 };
    const pic = document.querySelector(sel) as HTMLCanvasElement;
    const P = CanvasRenderingContext2D.prototype;
    const put = P.putImageData, clear = P.clearRect;
    P.putImageData = function (this: CanvasRenderingContext2D, ...a: Parameters<typeof put>) {
      w.__work.put++;
      return put.apply(this, a);
    } as typeof put;
    P.clearRect = function (this: CanvasRenderingContext2D, ...a: Parameters<typeof clear>) {
      if (this.canvas === pic) w.__work.repaint++;
      return clear.apply(this, a);
    } as typeof clear;
  }, PICTURE);
}
const work = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { __work: { put: number; repaint: number } }).__work }));
const liveInk = (page: Page) =>
  page.evaluate((sel) => {
    const c = document.querySelector(sel) as HTMLCanvasElement;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
    return n;
  }, LIVE);

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('drawing: the live line never rebuilds or repaints the picture, however many lines are there', async ({ page }) => {
    test.setTimeout(180_000);
    await openBlankStudio(page);

    // a picture that's already got plenty on it (each line its own crayon layer)
    for (let i = 0; i < 10; i++) (await fingerLine(page, i * 14)).detach();
    await page.waitForTimeout(300);
    const before = await picture(page);

    await countWork(page);
    const cdp = await fingerLine(page, 190, { lift: false, moves: 24 });
    await page.waitForTimeout(150); // a frame or two for the live line to paint
    // mid-line: the line shows (on its own canvas), and nothing heavy happened to the picture
    expect(await liveInk(page)).toBeGreaterThan(200);
    expect(await work(page)).toEqual({ put: 0, repaint: 0 });

    // lift: the line lands on the picture without a full repaint, and the live canvas is clear
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await expect.poll(() => liveInk(page)).toBe(0);
    await expect.poll(() => picture(page)).not.toBe(before);
    expect(await work(page)).toEqual({ put: 0, repaint: 0 });

    // and undo takes it straight off again
    await page.getByRole('button', { name: 'undo' }).click();
    await expect.poll(() => picture(page)).toBe(before);
  });
});
