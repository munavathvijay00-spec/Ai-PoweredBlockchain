import { test, expect } from '@playwright/test';

test('mobile search validates the address and opens a wallet', async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.route('**/workspace-status',route=>route.fulfill({status:204}));
  await page.route('**/api/**',route=>route.fulfill({status:503,json:{detail:'Unavailable'}}));
  await page.goto('/app/');
  const search=page.getByLabel('Search Ethereum wallets');
  await search.fill('invalid');
  await search.press('Enter');
  await expect(page.getByText(/Use a wallet address beginning/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  const wallet='0x'+'a'.repeat(40);
  await search.fill(wallet);
  await search.press('Enter');
  await expect(page.getByLabel('Ethereum wallet address')).toHaveValue(wallet);
  await expect(page.getByLabel('Investigation graph workspace')).toBeVisible();
});

test('static demo works when the database is unavailable', async ({page})=>{
  await page.route('**/workspace-status',route=>route.fulfill({status:503}));
  await page.route('**/api/**',route=>route.fulfill({status:503,json:{detail:'Unavailable'}}));
  await page.goto('/app/');
  await page.getByRole('button',{name:/Open synthetic demo/}).click();
  await expect(page.locator('.cs-demo-step')).toBeVisible();
});
