// @ts-check
/**
 * Magnetic hold panel in a real page (ADR-0024): held at rest, past the release
 * speed after a start, the pole switch, the arrows, and a link that carries both.
 * The numbers are scripts/tests/seg-hold-panel.test.mjs and seg-plant.test.mjs.
 */
import { test, expect } from '@playwright/test';
import { gotoWebGL2, shareHashFields, trackPageErrors, waitForEval } from './helpers.js';

test.use({ viewport: { width: 1100, height: 700 } });

test('the panel shows the hold, its loss, and the pole switch', async ({ page }) => {
  const { pageErrors } = trackPageErrors(page);
  await gotoWebGL2(page, 'quality=low');
  await page.evaluate(() => window.setMode('seg'));

  const title = page.locator('#seg-hold [data-title]');
  const pull = page.locator('#seg-hold tbody tr').first().locator('td').first();
  const banner = page.locator('#seg-hold-banner');
  const arrows = page.locator('#seg-force-arrows');
  await expect(title).toHaveText('Held by the magnets');
  await expect(banner).toBeHidden();
  await expect(arrows).toBeHidden();
  const alternating = Number(await pull.textContent());

  await page.locator('#seg-hold [data-poles="same"]').click();
  await expect(page.locator('#seg-hold [data-poles="same"]')).toHaveAttribute('aria-pressed', 'true');
  expect(Number(await pull.textContent())).toBeLessThan(alternating / 5);
  await page.locator('#seg-hold [data-arrows]').check();
  await expect(arrows).toBeVisible();
  const url = new URL(page.url());
  expect([url.searchParams.get('segPolarity'), url.searchParams.get('segForces')]).toEqual(['same', '1']);
  const share = await page.evaluate(() => window.shareLabLink());
  expect(shareHashFields(new URL(share).hash)).toMatchObject({ segPolarity: 'same', segForces: true });

  await page.evaluate(() => window.segOperator.start());
  await waitForEval(page, () => window.segOperator.physics.segOutM[0] > 0);
  await expect(banner).toBeVisible();
  await expect(title).toContainText('Exceeds magnetic hold');
  await expect(page.locator('#seg-hold [data-why]')).toContainText('Only the assumed cage');

  // Nothing over another bench.
  await page.evaluate(() => window.setMode('heron'));
  await expect(banner).toBeHidden();
  await expect(arrows).toBeHidden();
  expect(pageErrors).toEqual([]);
});
