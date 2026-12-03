import { test, expect, type Page } from './test';
import { quietCookies, uploadAndOpenRange, customizeReady } from './helpers';
import { hasDb, signInByEmailLink, sql, testEmail } from './harness';
import { goClient, basketLines } from './shop-db';

/**
 * "keep this drawing too?" right after add to basket (founder, 3 Dec 2026): a drawing on its own is a draft that
 * goes after 30 days; kept, it's in the keepsake box with its edits, ready to make more from. Asked once per drawing.
 */

const toast = (page: Page, text: string | RegExp) => page.getByRole('status').filter({ hasText: text });
const dialog = (page: Page) => page.getByRole('dialog', { name: /keep (this drawing|these \d+ drawings) too\?/ });
const assetRow = async (id: string) => (await sql()`select kept_in_home, visibility, ephemeral_claim_id is not null as draft from assets where id = ${id}`)[0];

async function addMug(page: Page) {
  await goClient(page, '/customize/mug');
  await expect(page.getByRole('heading', { level: 1, name: 'doodle mug' })).toBeVisible({ timeout: 30_000 });
  await customizeReady(page);
  await page.getByRole('button', { name: /^(add to basket|update basket) · / }).click();
  await expect(page).toHaveURL(/\/start-creating/);
  const line = (await basketLines(page)).find((l) => l.product === 'mug');
  return line!.artwork!.assetId;
}

test.describe('keep this drawing too?', () => {
  test.skip(!hasDb, 'needs the local database');

  test('phone, signed in: asked once after add to basket; "keep it" keeps it, with its edits, privately', async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await quietCookies(page);
    await signInByEmailLink(page, testEmail('keepask'), '/home');
    await uploadAndOpenRange(page);
    const assetId = await addMug(page);

    await expect(dialog(page)).toBeVisible({ timeout: 30_000 });
    await expect(dialog(page)).toContainText('with your edits');
    await expect(dialog(page)).not.toContainText('sign in at checkout'); // signed in already
    // the answer sits in the thumb zone: the sheet's buttons in the bottom third
    const yes = page.getByTestId('keep-ask-yes');
    expect((await yes.boundingBox())!.y).toBeGreaterThan(844 * 0.6);
    await page.waitForTimeout(1200); // the sheet has risen
    await page.screenshot({ path: 'test-results/keep-ask-phone.png' });
    await yes.click();
    await expect(toast(page, 'kept in your keepsake box ♥')).toBeVisible({ timeout: 30_000 });
    await expect(dialog(page)).toBeHidden();
    expect(await assetRow(assetId)).toMatchObject({ kept_in_home: true, visibility: 'FAMILY', draft: false });

    // the same drawing again on another product: not asked twice
    await goClient(page, '/customize/teaTowel');
    await customizeReady(page);
    await page.getByRole('button', { name: /^(add to basket|update basket) · / }).click();
    await expect(page).toHaveURL(/\/start-creating/);
    await page.waitForTimeout(1500);
    await expect(dialog(page)).toBeHidden();
  });

  test('computer, guest: "keep it" waits for sign-in, then keeps it', async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await quietCookies(page);
    await uploadAndOpenRange(page);
    const assetId = await addMug(page);

    await expect(dialog(page)).toBeVisible({ timeout: 30_000 });
    await expect(dialog(page)).toContainText('sign in at checkout');
    await page.waitForTimeout(1200);
    await page.screenshot({ path: 'test-results/keep-ask-desktop-guest.png' });
    await page.getByTestId('keep-ask-yes').click();
    await expect(toast(page, 'we’ll keep it once you sign in ♥')).toBeVisible();
    expect(await assetRow(assetId)).toMatchObject({ kept_in_home: false, draft: true }); // nothing yet: no account

    await signInByEmailLink(page, testEmail('keepask-guest'), '/home');
    await expect(toast(page, 'kept in your keepsake box ♥')).toBeVisible({ timeout: 30_000 });
    expect(await assetRow(assetId)).toMatchObject({ kept_in_home: true, visibility: 'FAMILY', draft: false });
  });

  test('"not now" is remembered: never asked about that drawing again, and nothing is kept', async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await quietCookies(page);
    await uploadAndOpenRange(page);
    const assetId = await addMug(page);
    await expect(dialog(page)).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'not now' }).click();
    await expect(dialog(page)).toBeHidden();
    await goClient(page, '/customize/teaTowel');
    await customizeReady(page);
    await page.getByRole('button', { name: /^(add to basket|update basket) · / }).click();
    await expect(page).toHaveURL(/\/start-creating/);
    await page.waitForTimeout(1500);
    await expect(dialog(page)).toBeHidden();
    expect(await assetRow(assetId)).toMatchObject({ kept_in_home: false, draft: true });
  });
});
