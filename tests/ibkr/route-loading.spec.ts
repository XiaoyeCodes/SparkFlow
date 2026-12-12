import { expect, test } from '@playwright/test';

test('a failed deferred route keeps the shell available and can be reloaded', async ({ page }) => {
  let disconnected = true;
  await page.route('**/api/**', route => route.fulfill({ status: 503, json: {} }));
  await page.route('**/src/routes/Logs.tsx*', route => disconnected ? route.abort() : route.continue());
  await page.goto('http://127.0.0.1:5187/logs', { waitUntil: 'domcontentloaded' });
  const message = page.getByRole('alert').filter({ hasText: '页面资源加载失败' });
  await expect(message).toBeVisible();
  await expect(page.locator('a[href="/council"]').first()).toBeVisible();
  disconnected = false;
  const loaded = page.waitForResponse(res => res.url().includes('/src/routes/Logs.tsx') && res.ok());
  await message.getByRole('button', { name: '重新加载' }).click();
  await loaded;
  await expect(message).toHaveCount(0);
  await expect(page.locator('main')).toBeVisible();
});
