import { test, expect } from '@playwright/test';
const ROOT = '0x' + '1'.repeat(40);
const addr = i => '0x' + i.toString(16).padStart(40,'0');
function graph(n) {
  const addresses = [ROOT, ...Array.from({length:n-1},(_,i)=>addr(i+2))];
  return {root:ROOT, nodes:addresses.map((id,i)=>({id,verified_entities:i===1?[{entity_name:'Synthetic exchange',entity_type:'exchange'}]:i===2?[{entity_name:'Synthetic bridge',entity_type:'bridge'}]:[]})), edges:addresses.slice(1).map((target,i)=>({
    source:ROOT,target,tx_hash:'0x'+(i+1).toString(16).padStart(64,'0'),
    value:'0.1',asset:'ETH',category:'external'
  })),scope:'Synthetic test evidence',next_page_keys:{incoming:null,outgoing:null}};
}
for(const count of [100,500,1000]) {
  test('canonical Investigate can render '+count+' synthetic wallet nodes',async ({page},testInfo)=>{
    await page.addInitScript(()=>{
      for(const [type,method] of [[WebGLRenderingContext,'clear'],[CanvasRenderingContext2D,'clearRect']]){
        const original=type.prototype[method];
        type.prototype[method]=function(...args){
          const times=this.canvas.times??=[];
          if(times.length<100)times.push(performance.now());
          this.canvas.renderer=method;
          this.canvas.frames=(this.canvas.frames||0)+1;
          return original.apply(this,args);
        };
      }
      const createProgram=WebGLRenderingContext.prototype.createProgram;
      WebGLRenderingContext.prototype.createProgram=function(){
        this.canvas.programCount=(this.canvas.programCount||0)+1;
        return createProgram.call(this);
      };
      const bufferData=WebGLRenderingContext.prototype.bufferData;
      WebGLRenderingContext.prototype.bufferData=function(target,data,usage){
        if(usage===this.STATIC_DRAW)this.canvas.staticUploads=(this.canvas.staticUploads||0)+1;
        return bufferData.call(this,target,data,usage);
      };
    });
    await page.route('**/api/**',route=>{
      const url=route.request().url();
      let body={};
      if(url.includes('/indexed-graph'))body=graph(count);
      else if(url.includes('/fund-flow'))body={directed_paths:[],token_flow:{available:false,edges:[],assets:[]},entity_exposures:[],flow_summary:{observed_incoming_wei:'0',observed_outgoing_wei:'0'}};
      else if(url.includes('/coverage-summary'))body={coverage_grade:'bounded',coverage_statement:'Synthetic fixture'};
      return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
    });
    await page.goto('/app/');
    await page.getByRole('button', { name: /Wallet investigation/ }).first().click();
    await page.getByRole('textbox',{name:'Ethereum wallet address'}).fill(ROOT);
    await page.getByRole('button',{name:'Investigate wallet'}).click();
    await expect(page.getByText(count+' wallets', {exact:false})).toBeVisible({timeout:30000});
    const colorKey=page.getByText('Wallet color key · 4 categories',{exact:true});
    await expect(colorKey).toBeVisible();
    if(count===100){
      await colorKey.click();
      const categories=page.getByLabel('Wallet color categories');
      await expect(categories).toContainText('Exchange');
      await expect(categories).toContainText('Bridge');
      await expect(categories).toContainText('Send only');
      await expect(categories).toContainText('Receive only');
      await colorKey.click();
    }
    const canvas=page.getByLabel('Interactive 3D wallet bubbles');
    await canvas.scrollIntoViewIfNeeded();
    const frames=()=>canvas.evaluate(el=>el.frames||0);
    await expect.poll(frames).toBeGreaterThan(1);
    await expect.poll(frames,{timeout:20000}).toBeGreaterThan(10);
    const stats=await canvas.evaluate(el=>{
      const t=el.times.slice(-10);
      return {renderer:el.renderer,fps:Math.round(9000/(t[9]-t[0])),
        largestGap:Math.round(Math.max(...t.slice(1).map((v,i)=>v-t[i]))),
        pixels:el.width*el.height};
    });
    console.log('Graph sample',testInfo.project.name,count,JSON.stringify(stats));
    expect(stats.pixels).toBeGreaterThan(0);
    const zoom=page.getByRole('button',{name:'Zoom in',exact:true});
    const box=await zoom.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize().width+1);
    if(count===1000&&stats.renderer==='clear'){
      await page.mouse.move(0,0);
      await expect.poll(frames,{timeout:20000}).toBeGreaterThan(45);
      const before=await canvas.evaluate(el=>({frames:el.frames,uploads:el.staticUploads}));
      await expect.poll(frames).toBeGreaterThan(before.frames+5);
      expect(await canvas.evaluate(el=>el.staticUploads)).toBe(before.uploads);
      console.log('Graph steady state', testInfo.project.name, JSON.stringify(await canvas.evaluate(el=>{
        const times=el.times.slice(-10);
        return {fps:Math.round(9000/(times[9]-times[0])),pixels:el.width*el.height,staticUploads:el.staticUploads};
      })));
      const supported=await canvas.evaluate(el=>{
        const gl=el.getContext('webgl');
        const ext=gl.getExtension('WEBGL_lose_context');
        if(!ext)return false;
        el.addEventListener('webglcontextlost',()=>setTimeout(()=>ext.restoreContext(),100),{once:true});
        el.addEventListener('webglcontextrestored',()=>{el.restoredAt=el.frames;},{once:true});
        ext.loseContext();
        return true;
      });
      if(supported){
        await expect.poll(()=>canvas.evaluate(el=>el.restoredAt&&el.frames-el.restoredAt)).toBeGreaterThan(2);
        expect(await canvas.evaluate(el=>el.getContext('webgl').getError())).toBe(0);
      }
    }
    if(count===100){
      const initialPrograms=await canvas.evaluate(el=>el.programCount);
      const errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      await page.getByRole('button',{name:'Group by category'}).click();
      await page.getByLabel('Wallet color categories').getByRole('button',{name:'Bridge'}).click();
      await expect(page.getByText(/2 wallets · 1 observed transfers/)).toBeVisible();
      await page.getByLabel('Graph asset').selectOption('ETH');
      await page.getByLabel('Minimum transfer amount').fill('1');
      await expect(page.getByText('No transfers in this view')).toBeVisible();
      await canvas.scrollIntoViewIfNeeded();
      const start=await frames();
      await expect.poll(frames).toBeGreaterThan(start+2);
      await page.getByLabel('Minimum transfer amount').fill('0.1');
      await page.getByLabel('Transfer review score').selectOption('0');
      await expect(page.getByText('No transfers in this view')).toBeVisible();
      await page.getByLabel('Transfer review score').selectOption('unknown');
      await expect(page.getByText(/2 wallets · 1 observed transfers/)).toBeVisible();
      await page.getByRole('button',{name:'Clear graph filters'}).click();
      await expect(page.getByText(/100 wallets · 99 observed transfers/)).toBeVisible();
      await page.getByRole('button',{name:/Collapse Bridge/}).click();
      await expect(page.getByText(/99 wallets · 98 observed transfers/)).toBeVisible();
      await page.getByRole('button',{name:/Expand Bridge/}).click();
      await page.getByLabel('Graph asset').selectOption('ETH');
      await page.getByLabel('Maximum transfer amount').fill('0.05');
      await expect(page.getByText('No transfers in this view')).toBeVisible();
      await page.getByRole('button',{name:'Clear graph filters'}).click();
      await page.getByLabel('Find graph wallet').fill(addr(2));
      await page.getByLabel('Find graph wallet').press('Enter');
      await expect(page.getByText('Asset mix · transfer count')).toBeVisible();
      await page.getByRole('button',{name:'Evidence copilot',exact:true}).click();
      await expect(page.getByTestId('copilot-subject')).toContainText(addr(2));
      await page.getByRole('button',{name:'Jump to transfer 99',exact:true}).click();
      await expect(page.getByTestId('copilot-subject')).toContainText(ROOT);
      if(stats.renderer==='clear'){
        expect(initialPrograms).toBeGreaterThan(0);
        expect(await canvas.evaluate(el=>el.programCount)).toBe(initialPrograms);
      }
      expect(errors).toEqual([]);
    }
    if(count!==500)return;
    await page.getByRole('button',{name:'Pause motion',exact:true}).click();
    await canvas.scrollIntoViewIfNeeded();
    await page.waitForTimeout(450);
    const paused=await frames();
    await page.waitForTimeout(350);
    expect(await frames()).toBe(paused);
    await page.getByRole('button',{name:'Zoom in',exact:true}).click();
    await expect.poll(frames).toBeGreaterThan(paused);
    await page.getByRole('button',{name:'Animate graph',exact:true}).click();
    await canvas.scrollIntoViewIfNeeded();
    await expect.poll(frames).toBeGreaterThan(paused+3);
  });
}
