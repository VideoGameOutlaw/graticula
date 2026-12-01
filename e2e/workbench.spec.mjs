import { expect, test } from '@playwright/test';

const SHEETS = ['country', 'projections', 'courses', 'overlay', 'routing', 'terrain'];

/** Number of distinct colours on the canvas, as a sign that something was drawn. */
const colours = page => page.locator('#stage canvas').evaluate(c => {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, s = new Set();
  for (let i = 0; i < d.length; i += 16) s.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
  return s.size;
});

for (const width of [375, 1024, 1440]) {
  test(`every sheet draws and fits at ${width} px`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.setViewportSize({ width, height: width === 375 ? 812 : 768 });
    for (const s of SHEETS) {
      await page.goto(`/#${s}`);
      await page.reload();
      await expect(page.locator('#stage canvas')).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => colours(page), { timeout: 30_000 }).toBeGreaterThan(40);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over, `${s} overflows sideways`).toBeLessThanOrEqual(0);
      const spilt = await page.evaluate(() => [...document.querySelectorAll('button, dt, dd, .choice span')].filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map(e => e.textContent));
      expect(spilt, `${s} has text wider than its box`).toEqual([]);
      await page.screenshot({ path: `e2e/output/${s}-${width}.png`, fullPage: true });
    }
    expect(errors).toEqual([]);
  });
}

test('tabs work from the keyboard', async ({ page }) => {
  await page.goto('/');
  await page.locator('#tab-country').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#tab-projections')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-projections')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.locator('#tab-terrain')).toHaveAttribute('aria-selected', 'true');
  expect(page.url()).toContain('#terrain');
});

test('the country map zooms, and the overlay identity holds while dragging', async ({ page }) => {
  await page.goto('/#country');
  const value = k => page.locator(`.readings dt:text-is("${k}") + dd`).innerText();
  await expect(page.locator('#stage canvas')).toBeVisible();
  await expect.poll(async () => Number(await value('Labels set'))).toBeGreaterThan(5);
  const before = Number(await value('Zoom'));
  await page.locator('#stage canvas').focus();
  await page.keyboard.press('+');
  await expect.poll(async () => Number(await value('Zoom'))).toBeGreaterThan(before + 0.2);
  await page.goto('/#overlay');
  const box = await page.locator('#stage canvas').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 3, { steps: 8 });
  await page.mouse.up();
  expect(Math.abs(Number(await value('A + B − union − intersection')))).toBeLessThan(1);
});

test('routing methods agree in the browser', async ({ page }) => {
  await page.goto('/#routing');
  const drive = page.locator('.readings dt:text-is("Fastest drive") + dd');
  await expect(drive).toBeVisible({ timeout: 30_000 });
  const want = await drive.innerText();
  for (const m of ['A*', 'ALT', 'Hierarchy', 'CRP']) {
    await page.getByRole('radio', { name: m, exact: true }).check();
    await expect(drive).toHaveText(want, { timeout: 30_000 });
  }
});
