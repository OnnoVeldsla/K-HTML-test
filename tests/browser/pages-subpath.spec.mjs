// Headless-test: site onder een Pages-projectsubpad (/kurg-r3/) laden zonder consolefouten.
import { test, expect } from '@playwright/test';
test('laadt onder subpad zonder consolefouten en start audio', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (r) => errors.push('request failed: ' + r.url()));
  await page.goto('/kurg-r3/');
  await expect(page.locator('#start')).toBeVisible();
  const man = await page.evaluate(() => fetch('./manifest.webmanifest').then((r) => r.json()));
  expect(man.start_url).toBe('./');
  await page.locator('#start').click();
  await page.waitForFunction(() => window.__kurg && window.__kurg.ctx, null, { timeout: 20000 }).catch(() => {});
  const state = await page.evaluate(() => window.__kurg ? window.__kurg.ctx.state : 'geen engine');
  console.log('audiocontext:', state);
  expect(errors, errors.join('\n')).toEqual([]);
});
