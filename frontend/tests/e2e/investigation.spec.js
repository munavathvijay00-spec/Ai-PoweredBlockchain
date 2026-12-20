import { test, expect } from '@playwright/test';

async function openInvestigation(page) {
  await page.goto('/app/');
  await page.getByRole('button', { name: /Wallet investigation/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Start an investigation' })).toBeVisible();
}

test('workstation navigation, investigation validation and monitor views', async ({ page }) => {
  await openInvestigation(page);
  await expect(page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: /Wallet investigation/ }).or(page.getByRole('button', { name: 'Wallet investigation', exact: true })).first()).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'Investigate wallet' }).click();
  await expect(page.getByRole('alert')).toContainText('valid Ethereum address');
  await page.getByRole('button', { name: /Network monitor/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Network monitor' }).first()).toBeVisible();
  await page.getByRole('navigation', { name: 'Monitor views' }).getByRole('button', { name: 'System coverage' }).click();
  await expect(page.getByRole('heading', { name: 'System Coverage' })).toBeVisible();
  await page.getByRole('button', { name: /Wallet investigation/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Start an investigation' })).toBeVisible();
});

test('graceful investigation failure never claims completed evidence', async ({ page }) => {
  await page.route('**/api/**', async route => {
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'Investigation capacity is busy' }) });
  });
  await openInvestigation(page);
  await page.getByRole('textbox', { name: 'Ethereum wallet address' }).fill('0x1111111111111111111111111111111111111111');
  await page.getByRole('button', { name: 'Investigate wallet' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible({ timeout: 20000 });
});

test('rate limiting surfaces an error rather than a success report', async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({
    status: 429, headers: {'retry-after':'15'},
    contentType: 'application/json', body: JSON.stringify({detail:'Rate limit exceeded'})
  }));
  await openInvestigation(page);
  await page.getByRole('textbox',{name:'Ethereum wallet address'}).fill('0x1111111111111111111111111111111111111111');
  await page.getByRole('button',{name:'Investigate wallet'}).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.getByRole('heading',{name:'Evidence overview'})).toHaveCount(1);
});

test('slow backend keeps an explicit loading state', async ({ page }) => {
  await page.route('**/api/**', async route => {
    await new Promise(resolve => setTimeout(resolve,1200));
    await route.fulfill({status:503, contentType:'application/json',body:JSON.stringify({detail:'Temporarily unavailable'})});
  });
  await openInvestigation(page);
  await page.getByRole('textbox',{name:'Ethereum wallet address'}).fill('0x1111111111111111111111111111111111111111');
  await page.getByRole('button',{name:'Investigate wallet'}).click();
  await expect(page.getByRole('button',{name:'Loading sources…'})).toBeDisabled();
  await expect(page.getByRole('alert').first()).toBeVisible({timeout:20000});
});

test('bounded empty evidence remains an explicit empty state', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const url=route.request().url();
    if(url.includes('/indexed-graph'))return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({root:'0x1111111111111111111111111111111111111111',edges:[],nodes:[]})});
    if(url.includes('/fund-flow'))return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({directed_paths:[],token_flow:{available:false,assets:[],edges:[]},entity_exposures:[],flow_summary:{observed_incoming_wei:'0',observed_outgoing_wei:'0'}})});
    if(url.includes('/coverage-summary'))return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({coverage_grade:'bounded',coverage_statement:'Synthetic empty evidence fixture'})});
    return route.fulfill({status:200,contentType:'application/json',body:'{}'});
  });
  await openInvestigation(page);
  await page.getByRole('textbox',{name:'Ethereum wallet address'}).fill('0x1111111111111111111111111111111111111111');
  await page.getByRole('button',{name:'Investigate wallet'}).click();
  await expect(page.getByText('No graphable indexed transfers are currently available for this wallet.')).toBeVisible({timeout:30000});
});

test('summary renders progressively and retries only the failed source', async ({ page }) => {
  let reports = 0;
  let flows = 0;
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  await page.route('**/api/**', async route => {
    const url = route.request().url();
    if (url.includes('/fund-flow?')) {
      flows++;
      return route.fulfill({ json: { flow_summary: { observed_incoming_wei: '7000000000000000000' } } });
    }
    if (url.includes('/investigation-report?')) {
      reports++;
      if (reports === 1) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: { behavioral_signals: [] } });
    }
    if (url.includes('/coverage-summary')) {
      await delayed;
      return route.fulfill({ json: { coverage_grade: 'partial' } });
    }
    return route.fulfill({ status: 503, json: {} });
  });
  await openInvestigation(page);
  await page.getByLabel('Ethereum wallet address').fill('0x' + 'a'.repeat(40));
  await page.getByRole('button', { name: 'Investigate wallet' }).click();
  const summary = page.getByLabel('Investigation summary');
  await expect(summary.getByText('7 ETH', { exact: true })).toBeVisible();
  await expect(page.getByText('Coverage unknown')).toBeVisible();
  await page.getByRole('button', { name: 'Retry Wallet report' }).click();
  await expect(page.getByText(/Review signals: 0/)).toBeVisible();
  release();
  await expect(page.getByText('partial', { exact: true })).toBeVisible();
  expect(reports).toBe(2);
  expect(flows).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('a late response cannot replace a newer wallet', async ({ page }) => {
  const first = '0x' + '1'.repeat(40);
  const second = '0x' + '2'.repeat(40);
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  await page.route('**/api/**', async route => {
    const url = route.request().url();
    if (url.includes('/coverage-summary')) {
      if (url.includes(first)) await pending;
      return route.fulfill({ json: { coverage_grade: url.includes(first) ? 'first' : 'second' } });
    }
    return route.fulfill({ status: 503, json: {} });
  });
  await openInvestigation(page);
  const input = page.getByLabel('Ethereum wallet address');
  await input.fill(first);
  const started = page.waitForRequest('**/coverage-summary');
  await input.press('Enter');
  await started;
  await input.fill(second);
  await input.press('Enter');
  const current = page.getByText('second', { exact: true });
  await expect(current).toBeVisible();
  const late = page.waitForResponse(response => response.url().includes(first + '/coverage-summary'));
  finish();
  await (await late).finished();
  await expect(current).toBeVisible();
});
