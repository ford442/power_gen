// @ts-check
/**
 * Home ↔ scooter link in a real page (ADR-0023): the switch, the lazy panel,
 * both Sankeys and the ledger, and a link that carries the day. The physics and
 * the conservation tolerances are scripts/tests/home-mobility.test.mjs.
 */
import { test, expect } from '@playwright/test';
import { gotoWebGL2, trackPageErrors, waitForEval } from './helpers.js';

test.use({ viewport: { width: 1000, height: 700 } });

test('the scooter charges from the house and the panel shows it', async ({ page }) => {
  const { pageErrors } = trackPageErrors(page);
  /** @type {string[]} */
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  await gotoWebGL2(page, 'quality=low');
  await waitForEval(page, () => typeof window.setHomeMobility === 'function');
  // Off by default: no bus, no controls.
  expect(await page.evaluate(() => window.multiVisualizer.session.mobility)).toBeNull();

  await page.evaluate(async () => {
    window.setMode('home-solar');
    await window.setHomeMobility(true);
    window.multiVisualizer.session.devices['e-scooter'].physicsState.scooterSoc = 0.4;
    window.multiVisualizer.session.devices['home-solar'].physicsState.homeSolarHour = 11;
    window.multiVisualizer.session.mobility.resetLedger();
  });
  await expect(page.locator('#homeMobilityToggle')).toBeChecked();
  await expect(page.locator('#homeMobilityHost button')).toHaveCount(4);

  await waitForEval(page, () => {
    const { devices } = window.multiVisualizer.session;
    return devices['home-solar'].physicsState.homeSolarScooterW > 100
      && devices['e-scooter'].physicsState.scooterLedgerChargerKwh > 0.01;
  }, { timeout: 60_000 });

  await page.evaluate(() => window.openHomeMobility());
  const panel = page.locator('#mobility-panel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('svg')).toHaveCount(2);
  await expect(panel).toContainText('Simulated, not metrology');
  await expect(panel.locator('table')).toHaveCount(2);
  await waitForEval(page, () => {
    const paths = [...document.querySelectorAll('#mobility-panel svg path')].map((p) => p.getAttribute('d') ?? '');
    return paths.some((d) => d.length > 20) && !paths.some((d) => /NaN|undefined/.test(d));
  });

  await page.evaluate(() => {
    /** @type {HTMLButtonElement} */ ([...document.querySelectorAll('#mobility-panel button')]
      .find((b) => b.textContent === 'Start the challenge')).click();
  });
  await expect(panel).toContainText('of 20 km');

  // Off: both benches back on their own clocks, and nothing on screen that looks live.
  await page.evaluate(() => window.setHomeMobility(false));
  await waitForEval(page, () => window.multiVisualizer.session.devices['e-scooter'].physicsState.scooterClockScale === null);
  await expect(page.locator('#homeMobilityHost')).toBeHidden();
  await expect(panel).toContainText('Not linked');
  await expect(panel.getByRole('button', { name: /challenge|Try again/ })).toBeDisabled();

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
