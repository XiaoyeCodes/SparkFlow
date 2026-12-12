import { expect, test, type Locator, type Page } from '@playwright/test';

const cities = [
  ['china', '上证指数', 31.23824, 121.50668],
  ['hongkong', '恒生指数', 22.28389, 114.15823],
  ['japan', '日经225', 35.6826, 139.7788],
  ['korea', '韩国KOSPI', 37.5236, 126.92714],
  ['germany', '德国DAX', 50.11512, 8.67794],
  ['france', '法国CAC 40', 48.89063, 2.24669],
  ['uk', '富时100', 51.51504, -0.09908],
  ['us', '标普500', 40.70707, -74.01118],
  ['nasdaq', '纳斯达克100', 40.75628, -73.98586],
] as const;

const dot = (page: Page, id: string) => page.locator(`[data-marker-id="${id}"] .macro-marker-hit`);
const label = (page: Page, id: string) => page.locator(`.macro-marker-label[data-index-id="${id}"]`);

async function expectDownwardLabels(page: Page, required: string[]) {
  await expect.poll(() => page.locator('.macro-marker').evaluateAll((markers, ids) => {
    const missing = new Set(ids);
    const errors: string[] = [];
    const boxes: DOMRect[] = [];
    for (const marker of markers) {
      const id = marker.getAttribute('data-marker-id')!;
      const caption = marker.querySelector('.macro-marker-labels')!;
      if (getComputedStyle(caption).visibility !== 'visible') continue;
      missing.delete(id);
      const hit = marker.querySelector('.macro-marker-hit')!.getBoundingClientRect();
      const stem = marker.querySelector('.macro-marker-leader')!.getBoundingClientRect();
      const box = caption.getBoundingClientRect();
      if (box.top < hit.bottom - 0.5 || stem.width > 1.1 || stem.height < 1 ||
          Math.abs(stem.left + stem.width / 2 - (hit.left + hit.width / 2)) > 0.5 ||
          Math.abs(stem.bottom - box.top) > 0.5) errors.push(id);
      if (boxes.some(other => other.right > box.left && other.left < box.right &&
        other.bottom > box.top && other.top < box.bottom)) errors.push(`overlap: ${id}`);
      boxes.push(box);
    }
    return [...missing, ...errors];
  }, required)).toEqual([]);
}

async function clickAt(page: Page, target: Locator, title: string, dy = 0) {
  // Use screen coordinates so overlapping elements can intercept the click, as in real use.
  await expect(target).toBeVisible();
  const box = (await target.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + dy);
  await expect(page.locator('.macro-modal-panel h2')).toHaveText(title);
  await page.locator('.macro-modal-close').click();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.route(/^https:\/\/fonts\./, route => route.abort());
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'EventSource'); });
  const generatedAt = new Date().toISOString();
  const markets = cities.map(([id, name, latitude, longitude]) => ({
    id, name, latitude, longitude, symbol: id, updatedAt: generatedAt, price: 100, changePercent: -1.23,
    session: { label: '交易中', tone: 'live' }, history: [], sourceUrl: 'https://example.com/quote',
  }));
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/global-macro-quotes' || url.searchParams.get('section') === 'markets') {
      return route.fulfill({ json: { generatedAt, markets, ticker: markets } });
    }
    return route.fulfill({ status: 503, json: {} });
  });
  await page.goto('http://127.0.0.1:5187/terminal');
  await expect(dot(page, 'china')).toBeVisible();
});

test('globe selects Shanghai by point, point edge and label, and preserves globe dragging', async ({ page }) => {
  const lock = page.getByRole('button', { name: 'CN 中国' });
  await lock.click();
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  await expectDownwardLabels(page, ['china', 'hongkong', 'korea', 'japan']);
  await clickAt(page, dot(page, 'china'), '上证指数');
  await clickAt(page, dot(page, 'china'), '上证指数', -7);
  await clickAt(page, label(page, 'china'), '上证指数');
  await clickAt(page, dot(page, 'korea'), '韩国KOSPI');
  const marker = (await dot(page, 'china').boundingBox())!;
  const x = marker.x + marker.width / 2, y = marker.y + marker.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 215, y + 48, { steps: 6 });
  await page.mouse.up();
  await expect(lock).toHaveAttribute('aria-pressed', 'false');
  await expect(dot(page, 'france')).toBeVisible();
  await expectDownwardLabels(page, ['france', 'uk', 'germany']);
  await expect(page.locator('.macro-modal-panel')).toHaveCount(0);
});

test('flat map puts all labels below their dots and keeps neighbours separately clickable', async ({ page }) => {
  await page.getByRole('button', { name: '平板地图', exact: true }).click();
  for (const width of [1920, 1366, 1280, 390]) {
    await page.setViewportSize({ width, height: width === 1280 ? 720 : 940 });
    await expectDownwardLabels(page, ['france', 'uk', 'germany', 'china', 'hongkong', 'korea', 'japan']);
    for (const [id, name] of cities) {
      if (id === 'nasdaq') continue;
      await clickAt(page, dot(page, id), name);
    }
  }
  await clickAt(page, label(page, 'nasdaq'), '纳斯达克100');
  const marker = (await dot(page, 'china').boundingBox())!;
  const x = marker.x + marker.width / 2, y = marker.y + marker.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 44, y + 12, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.macro-modal-panel')).toHaveCount(0);
  await expect.poll(async () => (await dot(page, 'china').boundingBox())!.x).toBeLessThan(marker.x - 35);
  await page.getByRole('button', { name: '复位地图' }).click();
  await clickAt(page, dot(page, 'china'), '上证指数');
  await label(page, 'korea').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.macro-modal-panel h2')).toHaveText('韩国KOSPI');
});
