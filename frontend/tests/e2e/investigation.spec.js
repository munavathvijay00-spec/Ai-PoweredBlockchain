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
  await expect(page.getByRole('heading',{name:'What matters first'})).toHaveCount(1);
});

test('slow backend keeps an explicit loading state', async ({ page }) => {
  await page.route('**/api/**', async route => {
    await new Promise(resolve => setTimeout(resolve,1200));
    await route.fulfill({status:503, contentType:'application/json',body:JSON.stringify({detail:'Temporarily unavailable'})});
  });
  await openInvestigation(page);
  await page.getByRole('textbox',{name:'Ethereum wallet address'}).fill('0x1111111111111111111111111111111111111111');
  await page.getByRole('button',{name:'Investigate wallet'}).click();
  await expect(page.getByRole('button',{name:'Building intelligence…'})).toBeDisabled();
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

test('wallet sample, abstention, local answer and evidence link agree', async ({page}) => {
  const wallet = '0x' + '1'.repeat(40);
  const peer = '0x' + '2'.repeat(40);
  const hash = '0x' + 'a'.repeat(64);
  const quality = {source:'indexed_provider', accepted:1, scanned:1, missing_time:0, truncated:true};
  let question;
  await page.route('**/api/**', route => {
    const url = route.request().url();
    let json = {};
    if (url.includes('/fund-flow')) json = {directed_paths:[],token_flow:{edges:[],assets:[]},entity_exposures:[],flow_summary:{}};
    if (url.includes('/indexed-graph')) json = {root:wallet,nodes:[{id:wallet},{id:peer}],edges:[
      {source:peer,target:wallet,tx_hash:hash,value:'1',asset:'ETH',category:'external'}
    ]};
    if (url.includes('/copilot')) json = {quality,ai_used:false,claims:[],mode:'provider_not_configured',
      evidence_contract:{incoming_records:1,outgoing_records:0,unique_counterparties:1,findings:[]},
      behavior:{status:'insufficient_history',active_blocks:1,minimum_blocks:62}};
    if (url.includes('/question')) {
      question = route.request().postDataJSON();
      json = {task:'summary',mode:'local',text:'One observed incoming transfer.',hashes:[hash],quality};
    }
    return route.fulfill({json});
  });
  await openInvestigation(page);
  await page.getByRole('textbox',{name:'Ethereum wallet address'}).fill(wallet);
  await page.getByRole('button',{name:'Investigate wallet'}).click();
  const panel = page.getByRole('region',{name:'Wallet intelligence',exact:true});
  await expect(panel).toContainText('No anomaly score yet');
  await expect(panel).toContainText('Rules only');
  await panel.getByRole('button',{name:'Data quality'}).click();
  await expect(panel).toContainText('query capped');
  await panel.getByRole('button',{name:'Ask',exact:true}).click();
  await panel.getByRole('button',{name:'Summarize this wallet'}).click();
  await expect(panel).toContainText('One observed incoming transfer.');
  expect(question.use_provider).toBe(false);
  await expect(panel.getByRole('link')).toHaveAttribute('href','https://etherscan.io/tx/'+hash);
});

test('wallet lookup distinguishes transaction hashes and scopes review steps to citations', async ({page})=>{
  const hash='0x'+'a'.repeat(64);
  const wallet='0x'+'1'.repeat(40);
  const fact='Transfers reached several recipients.';
  const check='Compare amounts within the same asset.';
  await page.route('**/api/**', route=>{
    if(route.request().url().includes('/session/'))return route.fulfill({json:{}});
    if(!route.request().url().includes('/copilot'))return route.fulfill({status:503,json:{}});
    return route.fulfill({json:{
      quality:{accepted:5,scanned:5,missing_time:0},ai_used:true,model:'fixture',mode:'grounded_ai',
      claims:[{text:fact+' '+check,finding_ids:['F1']}],
      evidence_contract:{incoming_records:0,outgoing_records:5,unique_counterparties:3,
        findings:[fact,'A recipient recurred.'].map((explanation,i)=>({
          finding_id:'F'+(i+1),title:'Finding',explanation,transaction_hashes:[hash]
        }))}
    }});
  });
  await openInvestigation(page);
  const input=page.getByRole('textbox',{name:'Ethereum wallet address'});
  const submit=page.getByRole('button',{name:'Investigate wallet'});
  await input.fill(hash);
  await submit.click();
  await expect(page.getByText(/looks like a transaction hash/)).toBeVisible();
  await input.fill(wallet);
  await submit.click();
  const panel=page.getByRole('region',{name:'Wallet intelligence',exact:true});
  await expect(panel).toContainText(check);
  const progress=page.getByRole('region',{name:'Investigation requests'});
  await expect(progress).toContainText('4 / 4 requests finished');
  await expect(progress.locator('[data-state="Unavailable"]')).toHaveCount(3);
  await expect(progress.locator('[data-state="Received"]')).toContainText('Wallet analysis');
  expect((await panel.innerText()).split(fact)).toHaveLength(2);
  await panel.getByLabel('Inspect finding').selectOption('F2');
  await expect(panel).toContainText('Rules only');
  await expect(panel).not.toContainText(check);
});

test('offline notice clears and same-wallet retry reloads graph', async ({page,context})=>{
  let failed=true, graphs=0;
  await page.route('**/api/**',route=>{
    const url=route.request().url();
    if(url.includes('/indexed-graph'))graphs++;
    if(failed)return route.fulfill({status:503,json:{}});
    return route.fulfill({json:url.includes('/fund-flow')?
      {directed_paths:[],token_flow:{edges:[],assets:[]},entity_exposures:[],flow_summary:{}}:
      url.includes('/indexed-graph')?{nodes:[],edges:[]}:{}});
  });
  await openInvestigation(page);
  await context.setOffline(true);
  await expect(page.getByText(/Offline · Displayed/)).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText(/Offline · Displayed/)).toHaveCount(0);
  await page.getByRole('textbox',{name:'Ethereum wallet address'}).fill('0x'+'a'.repeat(40));
  await page.getByRole('button',{name:'Investigate wallet'}).click();
  const retry=page.getByRole('button',{name:'Retry investigation',exact:true});
  await expect(retry).toBeVisible();
  await expect.poll(()=>graphs).toBeGreaterThan(0);
  const before=graphs;
  failed=false;
  await retry.click();
  await expect.poll(()=>graphs).toBeGreaterThan(before);
  await expect(page.getByRole('region',{name:'Investigation requests'})).toContainText('Responses received');
});
