import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

let bundle;
const appUrl = '/app.js?v=131';
test.use({ serviceWorkers: 'block' });
test.beforeAll(async () => {
  const source = await readFile(new URL('../../app.js', import.meta.url), 'utf8');
  bundle = (await build({ stdin: {
    contents: source.replace('void bootstrap();', '') + '\nexport { state, bindEvents, bindAuthUI, routeTo, renderCollection, renderDetail, openFilterSheet, openPositionEditSheet, openSaleSheet, openSheet, closeSheet, openPasswordResetDialog, chartInstance, portfolioChartInstance, openManualSearch };',
    resolveDir: fileURLToPath(new URL('../../', import.meta.url)), sourcefile: 'app.js',
  }, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', write: false })).outputFiles[0].text;
});

async function boot(page) {
  await page.route('**/app-config.js*', r => r.fulfill({contentType:'application/javascript',body:'globalThis.__APP_CONFIG__={};'}));
  await page.route('**/app.js?v=131', r => r.fulfill({contentType:'application/javascript',body:bundle}));
  await page.route('**/api/**', r => r.fulfill({json:{}}));
  await page.goto('/');
  await page.evaluate(async url => {
    const app = await import(url); window.polishApp = app;
    Object.assign(app.state, { session: {user:{id:'11111111-1111-4111-8111-111111111111'}}, accountLoading:false, accountLoadError:null, gradingActivityStatus:'ready' });
    app.state.organization.status = 'ready';
    const card = { uid:'22222222-2222-4222-8222-222222222222', id:'base1-4', name:'Charizard', set:'Base Set', number:'4/102', cardState:'raw', status:'owned', condition:'Near Mint', variant:'Holofoil', language:'en', currency:'USD', quantity:1, price:240, referencePrice:240, pricingStatus:'live', pricingUpdatedAt:new Date().toISOString(), cost:125, costBasis:125, thumb:'/icons/icon.svg', image:'/icons/icon.svg', quotes:[], priceHistory:[], transactions:[], lots:[], tags:[] };
    card.priceHistory = [1,2,3,4,5,6,7].map((day,index)=>({recordedAt:new Date(Date.now()-day*86400000).toISOString(),amount:240-index*5,currency:'USD',finish:'holofoil',condition:'Near Mint',provider:'synthetic'}));
    card.lots = [{acquiredAt:'2026-01-01',quantityAcquired:1,quantityRemaining:1,totalCost:125,currency:'USD',costBasisKnown:true,acquisitionDateKnown:true}];
    app.state.items = [card, {...card,uid:'33333333-3333-4333-8333-333333333333',id:'base1-2',name:'Blastoise',number:'2/102',price:180}];
    app.state.portfolioHistory = [1,2,3,4,5,6,7].reverse().map((day,index)=>({date:new Date(Date.now()-day*86400000).toISOString().slice(0,10),total:380+index*7,currency:'USD',pricedItems:2,unpricedItems:0,freshItems:2}));
    app.state.detailId = card.uid; app.state.detailCard = card;
    app.state.gradingReports.set(card.uid, []);
    app.state.organization.attachments.set(card.uid,{status:'ready',items:[]});
    document.body.dataset.uiTheme='mica'; document.body.dataset.workspace='collector'; document.body.dataset.softwareMode='collector'; document.body.classList.add('authenticated');
    document.querySelector('#authGate').hidden=true;
    document.querySelector('#appShell').removeAttribute('aria-hidden');
    app.bindEvents(); app.bindAuthUI(); app.renderCollection();
  }, appUrl);
}

test('desktop Add cards opens search without covering it with the camera', async ({page}) => {
  await boot(page);
  await page.setViewportSize({width:1280,height:850});
  test.skip(!await page.evaluate(()=>matchMedia('(hover: hover) and (pointer: fine)').matches), 'Touch devices start on camera');
  await page.locator('.desktop-sidebar [data-sidebar-target="add"]').click();
  await expect(page.locator('#quickCardSearch')).toBeFocused();
  await page.locator('#quickCardSearch').pressSequentially('Mudkip 107');
  await expect(page.locator('#quickCardSearch')).toHaveValue('Mudkip 107');
  await expect(page.locator('#deviceCameraVideo')).toHaveCount(0);
  await expect(page.locator('#autoCaptureButton')).toBeVisible();
});

for (const appearance of ['light', 'dark']) {
  test(`${appearance} screen and form matrix`, async ({page}, info) => {
    // This one test visits 40 pages and 8 sheets and encodes high-DPI
    // captures. Leave each control's individual readiness checks unchanged.
    test.setTimeout(60_000);
    await boot(page);
    for (const width of [320,390,430,667,768,1024,1440,1920]) {
      await page.setViewportSize({width,height:width===667?375:width<500?844:1000});
      await page.evaluate(a=>document.body.dataset.appearance=a,appearance);
      for (const route of ['dashboard','collection','detail','scan','profile']) {
        await page.evaluate(r=>window.polishApp.routeTo(r,{instant:true}),route);
        await expect(page.locator(`#view-${route}`)).toBeVisible();
        await page.waitForFunction(r=>Number(getComputedStyle(document.querySelector(`#view-${r}`)).opacity)===1,route);
        if(route==='dashboard') await expect(page.locator('#portfolioHistoryChart')).toBeVisible();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),`${appearance} ${width} ${route} overflow`).toBeLessThanOrEqual(1);
        if (['profile','scan'].includes(route) && !process.env.MICA_UNSLOP_BASELINE) {
          const selects = route === 'profile' ? '#appearanceSelect, #profileDisplayCurrency' : '#quickSearchLanguage';
          const sizes = await page.locator(selects).evaluateAll(els => els.map(el => el.getBoundingClientRect().height));
          expect(sizes).toHaveLength(route === 'profile' ? 2 : 1);
          expect(Math.min(...sizes), `${appearance} ${width} ${route} select hit area`).toBeGreaterThanOrEqual(44);
        }
        if (width < 1024 && !process.env.MICA_UNSLOP_BASELINE) {
          const separation = await page.evaluate(route => {
            const view = document.querySelector('#view-' + route);
            const title = view.querySelector(route === 'detail' ? '#detailBack' : 'h1');
            return title.getBoundingClientRect().top - document.querySelector('.app-header').getBoundingClientRect().bottom;
          }, route);
          expect(separation, `${width} ${route} title clears the fixed header`).toBeGreaterThanOrEqual(0);
        }
        if (route === 'collection' && width < 760 && !process.env.MICA_UNSLOP_BASELINE) {
          const tabLayout = await page.locator('.view-tabs').evaluate(group => {
            const children = [...group.querySelectorAll(':scope > button:not([hidden]), :scope > details > summary')];
            const bounds = children.map(child => child.getBoundingClientRect());
            return {top: Math.max(...bounds.map(b => b.top)) - Math.min(...bounds.map(b => b.top)),
              minTarget: Math.min(...bounds.map(b => Math.min(b.width, b.height)))};
          });
          expect(tabLayout.top).toBeLessThan(3);
          expect(tabLayout.minTarget).toBeGreaterThanOrEqual(44);
        }
        if(route==='scan') {
          const contained = await page.locator('.add-cards-layout').evaluate(el=>{
            const box=el.getBoundingClientRect();
            return [...el.children].filter(child=>getComputedStyle(child).display!=='none').every(child=>{const r=child.getBoundingClientRect();return r.top>=box.top && r.bottom<=box.bottom+1;});
          });
          expect(contained, `${appearance} ${width} capture/search panels stay inside their workspace`).toBe(true);
          await expect.poll(()=>page.locator('#autoCaptureButton').evaluate(el=>getComputedStyle(el.querySelector('svg')).color===getComputedStyle(el).color)).toBe(true);
          if(width<760) {
            const spare=await page.locator('.add-cards-layout').evaluate(el=>el.clientWidth-parseFloat(getComputedStyle(el).paddingLeft)-parseFloat(getComputedStyle(el).paddingRight)-el.querySelector('.add-search-panel').getBoundingClientRect().width);
            expect(spare, 'empty search results must not create an implicit phone column').toBeLessThanOrEqual(1);
            const order = await page.locator('#view-scan').evaluate(view =>
              ['#chooseCardPhoto', '#quickCardSearch', '#addImportButton'].map(id => view.querySelector(id).getBoundingClientRect().top));
            expect(order).toEqual([...order].sort((a,b) => a-b));
          }
        }
        if(['detail','dashboard'].includes(route)) await page.waitForFunction(r=>{const c=r==='detail'?polishApp.chartInstance:polishApp.portfolioChartInstance; return !c?.$historyReveal || c.$historyReveal.progress>=1;},route);
        if ([390,1440].includes(width)) await page.screenshot({path:info.outputPath(`${process.env.MICA_UNSLOP_BASELINE?'before':'after'}-${route}-${width}.png`)});
      }
      await page.evaluate(()=>window.polishApp.openFilterSheet());
      await expect(page.locator('#bottomSheet')).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      if(width===390) await page.screenshot({path:info.outputPath('filter.png')});
      await page.locator('#bottomSheet .sheet-close').click();
      if(!process.env.MICA_UNSLOP_BASELINE) {
        const values=await page.locator('#view-profile h1').evaluate(el=>({weight:getComputedStyle(el).fontWeight,tracking:getComputedStyle(el).letterSpacing}));
        expect(Number(values.weight)).toBeLessThanOrEqual(600);
      }
    }
    await page.evaluate(()=>{document.body.classList.remove('authenticated');document.querySelector('#authGate').hidden=false; document.querySelector('#appShell').setAttribute('aria-hidden','true');});
    await expect(page.locator('#authEmail')).toBeVisible();
    if(!process.env.MICA_UNSLOP_BASELINE) await expect(page.locator('#authTitle')).toHaveText('Sign in to Mica');
    await page.screenshot({path:info.outputPath('auth.png')});
  });
}


for (const appearance of ['light', 'dark']) test(`${appearance} shared controls cover editing, recovery and account setup`, async ({page}, info) => {
  await boot(page);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(a=>document.body.dataset.appearance=a,appearance);
  for (const width of [320,402,599,844,1440]) {
    await page.setViewportSize({width,height:width===844?390:844});
    await page.evaluate(()=>polishApp.openPositionEditSheet(polishApp.state.items[0]));
    await expect(page.locator('#editNotes')).toBeVisible();
    await page.locator('#editNotes').fill('Retained draft');
    const field = await page.locator('#editNotes').evaluate(el=>({font:parseFloat(getComputedStyle(el).fontSize),radius:getComputedStyle(el).borderRadius}));
    expect(field.font).toBeGreaterThanOrEqual(16);
    expect(field.radius).toBe('10px');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await page.locator('#editNotes').scrollIntoViewIfNeeded();
    await expect(page.locator('#editNotes')).toHaveValue('Retained draft');
    if(width===402) await page.screenshot({path:info.outputPath(`edit-${appearance}.png`),animations:"disabled"});
    await page.evaluate(()=>polishApp.closeSheet({discardHistory:true}));
  }
  await page.setViewportSize({width:402,height:874});
  // Use the actual recovery dialog, not a separately styled fixture.
  await page.evaluate(()=>{document.querySelector('#authGate').hidden=false;document.body.classList.remove('authenticated');});
  await page.evaluate(()=>polishApp.openPasswordResetDialog());
  await expect(page.locator('#passwordResetDialog')).toBeVisible();
  const recovery=await page.locator('#passwordResetDialog').evaluate(el=>({animation:getComputedStyle(el).animationDuration,color:getComputedStyle(el).color}));
  expect(recovery.animation).toBe('0.16s');
  await page.screenshot({path:info.outputPath(`recovery-${appearance}.png`),animations:"disabled"});
  await page.locator('[data-close-reset-dialog]').first().click();
  await page.evaluate(()=>{document.querySelector('#authGate').hidden=true;document.body.classList.add('authenticated');polishApp.openOnboarding();});
  await expect(page.locator('#onboardingDialog')).toBeVisible();
  await expect(page.locator('#onboardingError')).toContainText('Couldn’t finish');
  const setup=await page.locator('.onboarding-card').evaluate(el=>({width:el.getBoundingClientRect().width,animation:getComputedStyle(el).animationDuration}));
  expect(setup.width).toBeLessThanOrEqual(440);
  expect(setup.animation).toBe('0.16s');
  await page.screenshot({path:info.outputPath(`setup-${appearance}.png`),animations:"disabled"});
  // Enlarged text must grow the dialog without clipping its retry action.
  await page.addStyleTag({content:'#onboardingDialog {font-size:200%} #onboardingDialog h1 {font-size:2em}'});
  await expect(page.locator('#onboardingForm button')).toBeInViewport();
  await page.emulateMedia({reducedMotion:'reduce'});
  expect(await page.locator('.onboarding-card').evaluate(el=>getComputedStyle(el).animationName)).toBe('none');
});


test('portfolio change label stays readable in both themes', async ({page}) => {
  await boot(page);
  for(const appearance of ['light','dark']) {
    await page.evaluate(a=>{document.body.dataset.appearance=a;polishApp.routeTo('dashboard',{instant:true});},appearance);
    const label = page.locator('.portfolio-pnl-picker');
    await expect(label).toBeVisible();
    const color = await label.evaluate(el => getComputedStyle(el).color);
    // The label sits over an engraved gradient. Sample its actual backdrop
    // without the glyphs instead of testing the unrelated page canvas.
    const backdrop = await label.screenshot({animations:'disabled', scale:'css',
      style:'.portfolio-pnl-picker { opacity: 0 !important; }'});
    const minimum = await page.evaluate(async ({png, color}) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image,0,0);
      const {data} = ctx.getImageData(0,0,image.width,image.height);
      const luminance = rgb => rgb.map(c => {
        c /= 255;
        return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
      }).reduce((sum,c,i) => sum + c * [.2126,.7152,.0722][i], 0);
      const foreground = luminance(color.match(/[\d.]+/g).slice(0,3).map(Number));
      let minimum = 21;
      for (let i = 0; i < data.length; i += 4) {
        const background = luminance([data[i],data[i+1],data[i+2]]);
        minimum = Math.min(minimum, (Math.max(foreground,background)+.05)/(Math.min(foreground,background)+.05));
      }
      return minimum;
    },{png:backdrop.toString('base64'),color});
    expect(minimum).toBeGreaterThanOrEqual(4.5);
  }
});


test('saved preview trends show true direction in collection and both catalog surfaces without price requests', async ({page}, info) => {
  await boot(page);
  const requests=[];
  page.on('request',request=>{if(/\/api\/(cards|sales|graded-valuation)(?:[?]|$)/.test(request.url())) requests.push(request.url());});
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>{
    const app=polishApp, base=app.state.items[0];
    const rows=(values)=>values.map((amount,index)=>({recordedAt:new Date(Date.now()-(4-index)*86400000).toISOString(),amount,currency:'USD',finish:'holofoil',condition:'Near Mint',provider:'fixture'}));
    app.state.items=[{...base,name:'Rising card',priceHistory:rows([100,110,120])},{...base,uid:'33333333-3333-4333-8333-333333333333',name:'Falling card',priceHistory:rows([120,110,100])},{...base,uid:'44444444-4444-4444-8444-444444444444',name:'No history',priceHistory:[]},{...base,uid:'55555555-5555-4555-8555-555555555555',name:'PSA 9 card',cardState:'graded',gradingCompany:'PSA',grade:'9',gradeQualifier:'',gradedValuations:[...rows([100,110,120]).map(point=>({...point,contextValidated:true,verifiedExactSold:true,gradingCompany:'PSA',grade:'9',gradeQualifier:''})),...rows([900,800,700]).map(point=>({...point,contextValidated:true,verifiedExactSold:true,gradingCompany:'PSA',grade:'10',gradeQualifier:''})),...rows([600,500,400]).map(point=>({...point,contextValidated:true,verifiedExactSold:true,gradingCompany:'PSA',grade:'9',gradeQualifier:'OC'}))]}];
    app.renderCollection(); app.routeTo('collection',{instant:true});
  });
  await expect(page.locator('#cardLedger .card-preview-trend.up svg')).toHaveCount(2);
  await expect(page.locator('#cardLedger .card-preview-trend.down svg')).toHaveCount(1);
  await expect(page.locator('#cardLedger .card-preview-trend.empty svg')).toHaveCount(0);
  await expect(page.locator('#cardLedger .card-preview-trend.up')).toHaveText(['+20.0%2d','+20.0%2d']);
  await expect(page.locator('#cardLedger .card-preview-trend.down')).toContainText('-16.7%');
  await expect(page.locator('#cardLedger .card-preview-trend.up').first()).toHaveAttribute('aria-label',/Up 20.0 percent/);
  expect(await page.locator('#cardLedger .card-preview-trend.up>small').first().evaluate(el=>getComputedStyle(el).display)).toBe('flex');
  for(const appearance of ['light','dark']) {
    await page.evaluate(a=>document.body.dataset.appearance=a,appearance);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({path:info.outputPath('preview-trends-'+appearance+'.png'),animations:'disabled'});
  }
  await page.route('**/api/catalog?**', route=>route.fulfill({json:{cards:[{id:'fixture-card',name:'Preview Pikachu',set:'Base Set',number:'58/102',language:'en',variant:'Holofoil',variants:['Holofoil'],currency:'USD',thumb:'/icons/icon.svg',priceHistory:[2,1].map((day)=>({recordedAt:new Date(Date.now()-day*86400000).toISOString(),amount:100-day*10,currency:'USD',finish:'holofoil',condition:'Near Mint',provider:'fixture'}))}]}}));
  await page.evaluate(()=>polishApp.routeTo('scan',{instant:true}));
  await page.locator('#quickCardSearch').fill('Pikachu'); await page.locator('#quickCardSearch').press('Enter');
  await expect(page.locator('#quickSearchResults .card-preview-trend.up svg')).toHaveCount(1);
  await expect(page.locator('#quickSearchResults .card-preview-trend')).toContainText('NM · 1d');
  await expect(page.locator('#quickSearchResults [data-quick-card]')).toHaveAccessibleDescription(/Near Mint reference. Up/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(()=>{polishApp.routeTo('collection',{instant:true});polishApp.routeTo('scan',{instant:true});});
  await expect(page.locator('#quickSearchResults .card-preview-trend.up svg')).toHaveCount(1);
  await page.evaluate(()=>polishApp.openManualSearch());
  await page.locator('#catalogQuery').fill('Pikachu'); await page.locator('#catalogQuery').press('Enter');
  await expect(page.locator('#manualResults .card-preview-trend.up svg')).toHaveCount(1);
  await expect(page.locator('#manualResults [data-catalog-id]')).toHaveAccessibleDescription(/Near Mint reference. Up/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(requests).toEqual([]);
});


test('portfolio rows retain the trend for a slab with only older sales', async ({page}, info) => {
  await boot(page);
  await page.evaluate(() => {
    const app = polishApp, card = app.state.items[0];
    card.cardState = "graded";
    card.gradingCompany = "PSA";
    card.grade = "9";
    card.gradeQualifier = "";
    card.gradedValuations = [220, 120].map((ago,i) => ({
      recordedAt:new Date(Date.now()-ago*86400000).toISOString(), amount:200-i*50, currency:"USD",
      gradingCompany:"PSA",grade:"9",gradeQualifier:"",verifiedExactSold:true,contextValidated:true
    }));
    app.state.items = [card];
    app.renderCollection();
    app.routeTo("dashboard",{instant:true});
  });
  const row = page.locator("#dashboardHighestCards .dashboard-card-row").first();
  await expect(row.locator(".card-preview-trend.down")).toHaveAccessibleName(/Down 25.0 percent/);
  await expect(row.locator(".card-preview-trend.down")).toContainText("All");
  await expect(row).toContainText("PSA 9");
  await row.screenshot({path:info.outputPath("portfolio-preview.png")});
  for (const gradeQualifier of [null, "OC"]) {
    await page.evaluate(label => {
      polishApp.state.items[0].gradeQualifier = label;
      polishApp.renderCollection();
    },gradeQualifier);
    await expect(row.locator(".card-preview-trend svg")).toHaveCount(0);
  }
});

test('catalog previews use a matching shared cached summary and reject another printing',async({page})=>{
  await boot(page);
  const option={id:'holo',label:'Holofoil',finish:'holofoil',edition:'unlimited',promoType:'none',language:'en',status:'exact'};
  const context={language:'en',variantId:'holo',finish:'holofoil',edition:'unlimited',promoType:'none',currency:'USD',condition:'Near Mint'};
  const trend={line:'0,36 100,4',change:25,percent:25,direction:'up',firstDate:new Date(Date.now()-2*86400000).toISOString().slice(0,10),lastDate:new Date(Date.now()-86400000).toISOString().slice(0,10),days:2,context};
  const card={id:'shared-fixture',name:'Shared Pikachu',set:'Base Set',number:'58/102',language:'en',variant:'Holofoil',variantOptions:[option],currency:'USD',thumb:'/icons/icon.svg',referenceTrend:trend};
  await page.route('**/api/catalog?**',route=>route.fulfill({json:{cards:[card,{...card,id:'wrong-fixture',name:'Other printing',referenceTrend:{...trend,context:{...context,edition:'first_edition'}}}]}}));
  await page.evaluate(()=>polishApp.routeTo('scan',{instant:true}));
  await page.locator('#quickCardSearch').fill('Pikachu');await page.locator('#quickCardSearch').press('Enter');
  await expect(page.locator('#quickSearchResults .card-preview-trend.up')).toHaveCount(1);
  await expect(page.locator('#quickSearchResults .card-preview-trend.up')).toContainText('+25.0%');
  await expect(page.locator('#quickSearchResults .card-preview-trend.empty')).toHaveCount(1);
});

test('individual holdings retain native money without FX and communicate favorite state by shape', async ({page}) => {
  await boot(page);
  await page.evaluate(() => {
    const app = window.polishApp;
    app.state.profile = { displayCurrency: 'EUR' };
    app.state.displayFxStatus = 'error';
    app.state.items[0].tags = ['favorites'];
    app.routeTo('collection', {instant:true});
    app.renderCollection();
  });
  const row = page.locator('.ledger-row').filter({hasText:'Charizard'});
  await expect(row.locator('.holding-amount strong')).toHaveText('$240.00');
  await expect(row.locator('.row-move')).toHaveText('Your gain +$115.00');
  const selected = row.getByRole('button',{name:'Remove from favorites'});
  const other = page.locator('.ledger-row').filter({hasText:'Blastoise'}).getByRole('button',{name:'Add to favorites'});
  await expect(selected.locator('svg')).not.toHaveCSS('fill','none');
  await expect(other.locator('svg')).toHaveCSS('fill','none');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await expect(selected.locator('svg')).toHaveCSS('transition-property','transform');
  await page.emulateMedia({reducedMotion:'reduce'});
  await expect(selected.locator('svg')).toHaveCSS('transition-duration','0s');
  await page.evaluate(() => window.polishApp.routeTo('dashboard', {instant:true}));
  await expect(page.locator('.dashboard-card-row').filter({hasText:'Charizard'})).toContainText('$240.00');
});

for(const appearance of ['light','dark'])test(`${appearance} empty, filtered and unusually long identity/value states remain usable`,async({page},info)=>{
  await boot(page);await page.evaluate(a=>document.body.dataset.appearance=a,appearance);
  await page.evaluate(()=>{const app=polishApp;app.state.items=[];app.routeTo('collection',{instant:true});app.renderCollection();});
  await expect(page.getByRole('button',{name:'Add your first item',exact:true})).toBeVisible();
  await page.evaluate(()=>{
    const app=polishApp;
    app.state.items=[{uid:'11111111-1111-4111-8111-111111111111',id:'long-fixture',name:'ポケモンカード サンダース InternationalSammleredition',set:'Japanese international anniversary special collection',number:'999/999',language:'ja',variant:'Holofoil',cardState:'raw',condition:'Near Mint',status:'owned',currency:'USD',quantity:1,price:123456789.12,referencePrice:123456789.12,retainedPrice:true,pricingStatus:'stale',cost:0,costBasis:0,quotes:[],priceHistory:[],lots:[],transactions:[],tags:[],thumb:'/icons/icon.svg'}];
    app.state.query='No matching fixture';app.renderCollection();
  });
  await expect(page.locator('#collectionEmptyTitle')).toHaveText('No items match this view');
  await expect(page.getByRole('button',{name:'Clear filters',exact:true})).toBeVisible();
  await page.evaluate(()=>{polishApp.state.query='';polishApp.renderCollection();});
  for(const width of [320,402,768,1440]){
    await page.setViewportSize({width,height:844});
    await expect(page.locator('.ledger-row').first()).toContainText('$123,456,789.12');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await page.evaluate(()=>polishApp.routeTo('dashboard',{instant:true}));
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await page.evaluate(()=>polishApp.routeTo('collection',{instant:true}));
  }
  await page.screenshot({path:info.outputPath(`unusual-states-${appearance}.png`),animations:'disabled'});
});

test('skip navigation keeps the selected workspace and history entry in both themes', async ({page}) => {
  await boot(page);
  const link = page.locator('#skipLink');
  await link.evaluate(el => el.setAttribute('href','#main'));
  for (const [route, theme] of [['collection','dark'], ['detail','light'], ['scan','dark'], ['profile','light']]) {
    await page.evaluate(([route, theme]) => {
      document.body.dataset.appearance = theme;
      polishApp.routeTo(route, {instant:true,focus:false});
    }, [route,theme]);
    const url = page.url();
    const count = await page.evaluate(() => history.length);
    await link.focus();
    await expect(link).toBeInViewport({ratio:1});
    expect(await link.evaluate(node => {
      const luminance = rgb => rgb.match(/\d+/g).slice(0,3).reduce((sum,n,i) => {
        const s = Number(n)/255;
        return sum + [0.2126,0.7152,0.0722][i]*(s<=.04045?s/12.92:((s+.055)/1.055)**2.4);
      }, 0);
      const style = getComputedStyle(node);
      const a = luminance(style.color), b = luminance(style.backgroundColor);
      return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    })).toBeGreaterThanOrEqual(4.5);
    await link.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
    await expect(page.locator('#view-' + route)).toBeVisible();
    expect(page.url()).toBe(url);
    expect(await page.evaluate(() => history.length)).toBe(count);
  }
});

test('collection sort, individual filters and More preserve a keyboard path through the list', async ({page}) => {
  await boot(page);
  await page.evaluate(() => polishApp.routeTo('collection',{instant:true}));
  const sort = page.locator('#sortButton');
  await expect(sort).toHaveAccessibleName(/sort/i);
  await sort.selectOption('name');
  await expect(page.locator('.ledger-row').first()).toContainText('Blastoise');
  await sort.selectOption('updated-desc');
  await expect(sort).toHaveValue('updated-desc');
  await sort.selectOption('value-desc');
  await expect(page.locator('.ledger-row').first()).toContainText('Charizard');
  const more = page.locator('.collection-more > summary');
  await more.press('Enter');
  await expect(page.locator('.collection-more')).toHaveAttribute('open', '');
  const trigger = await more.boundingBox();
  const menu = await page.locator('.collection-more > div').boundingBox();
  expect(menu.y - (trigger.y + trigger.height)).toBeLessThan(12);
  expect(menu.y).toBeGreaterThanOrEqual(trigger.y + trigger.height);
  expect(menu.x).toBeGreaterThanOrEqual(0);
  await expect(page.locator('.collection-more [data-ledger-view="favorites"]')).toBeInViewport();
  if (page.viewportSize().width < 1250) {
    const search = await page.locator('#collectionSearch').boundingBox();
    expect(menu.y + menu.height).toBeLessThanOrEqual(search.y);
  }
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await expect(page.locator('.collection-more')).not.toHaveAttribute('open', '');
  if (page.viewportSize().width < 1250) await more.click();
  await page.locator('#filterButton').click();
  await expect(page.locator('.collection-more')).not.toHaveAttribute('open', '');
  await expect(page.locator('#sheetSort')).toHaveValue('value-desc');
  await page.locator('#sheetLanguage').selectOption('en');
  await page.locator('#applySheet').click();
  const chip = page.locator('#appliedFilters button').first();
  await expect(chip).toHaveAccessibleName(/Remove filter.*English/i);
  await expect(page.locator('#filterButton')).toContainText('1');
  await expect(page.locator('#filterButton')).toHaveAccessibleName(/Filter · 1/);
  await chip.press('Enter');
  await expect(page.locator('#appliedFilters')).toBeHidden();
  await expect(page.locator('#filterButton')).toBeFocused();
  await expect(sort).toHaveValue('value-desc');
  await expect(page.locator('.ledger-row')).toHaveCount(2);
  const field = page.locator('#collectionSearch');
  await field.focus();
  await expect(field.locator('..')).toHaveCSS('outline-style', 'solid');
  await expect(field).toHaveCSS('outline-style', 'none');
  await field.fill('Blast');
  await expect(page.locator('.ledger-row')).toHaveCount(1);
  await expect(field).toBeFocused();
});

test('theme changes repaint both charts without losing the selected prices', async ({page}) => {
  await page.emulateMedia({colorScheme:'dark'});
  await boot(page);
  const chartColors = async key => page.evaluate(key => {
    const chart = polishApp[key];
    const styles = getComputedStyle(document.body);
    return {
      line: chart?.data.datasets[0]?.borderColor,
      target: styles.getPropertyValue('--history-stroke').trim(),
      labels: chart?.options.scales.y.ticks.color,
      expectedLabels: styles.getPropertyValue('--muted').trim(),
    };
  }, key);
  const verify = async key => {
    await expect.poll(async () => {
      const colors = await chartColors(key);
      return !!colors.line && colors.line === colors.target && colors.labels === colors.expectedLabels;
    }).toBe(true);
    return (await chartColors(key)).line;
  };
  await page.evaluate(() => polishApp.routeTo('dashboard'));
  const dark = await verify('portfolioChartInstance');
  await page.evaluate(() => polishApp.routeTo('profile'));
  await page.selectOption('#appearanceSelect','light');
  await page.evaluate(() => polishApp.routeTo('dashboard'));
  expect(await verify('portfolioChartInstance')).not.toBe(dark);
  await page.evaluate(() => polishApp.routeTo('profile'));
  await page.selectOption('#appearanceSelect','auto');
  await page.evaluate(() => polishApp.routeTo('detail'));
  expect(await verify('chartInstance')).toBe(dark);
  const values = () => page.evaluate(() => polishApp.chartInstance.data.datasets[0].data.map(p => [p.x,p.y]));
  const selected = await values();
  expect(selected.length).toBeGreaterThan(1);
  // The parent card can be a different grade with no price series.
  await page.evaluate(()=>{polishApp.state.detailCard={...polishApp.state.detailCard,priceHistory:[]};});
  await page.emulateMedia({colorScheme:'light'});
  await expect(page.locator('body')).toHaveAttribute('data-appearance','light');
  expect(await verify('chartInstance')).not.toBe(dark);
  expect(await values()).toEqual(selected);
  await expect(page.locator('#positionChart ~ [role=status]')).toHaveCount(1);
});

test('card and portfolio ranges, values and dates are inspectable without a pointer', async ({page}) => {
  await boot(page);
  for (const [route, picker, chart] of [
    ['dashboard', '#portfolioChartRange', '#portfolioHistoryChart'],
    ['detail', '#cardHistoryRange', '#positionChart'],
  ]) {
    await page.evaluate(r => polishApp.routeTo(r, {instant:true}), route);
    const range = page.locator(picker);
    const start = range.locator('button').first();
    const end = range.locator('button').last();
    await start.focus();
    await page.keyboard.press('End');
    await expect(end).toHaveAttribute('aria-pressed','true');
    await expect(end).toBeFocused();
    await end.press('ArrowLeft');
    await expect(range.locator('[data-range="1y"]')).toBeFocused();
    await expect(range.locator('[data-range="1y"]')).toHaveAttribute('aria-pressed','true');
    await page.keyboard.press('Home');
    await expect(start).toBeFocused();
    await expect(start).toHaveAttribute('aria-pressed','true');
    await page.keyboard.press('End');
    await expect(end).toBeFocused();
    const canvas = page.locator(chart);
    const status = page.locator(chart + ' + [role="status"]');
    await expect(canvas).toHaveAttribute('tabindex', '0');
    await canvas.press('Home');
    await expect(status).toContainText('$');
    const first = await status.textContent();
    await canvas.press('End');
    await expect(status).not.toHaveText(first);
    const last = await status.textContent();
    expect(last).toContain('$');
    await canvas.press('ArrowLeft');
    await expect(status).not.toHaveText(last);
    await canvas.press('ArrowRight');
    await expect(status).toHaveText(last);
    await canvas.press('Escape');
    await expect(status).toBeEmpty();
    await canvas.press('ArrowRight');
    await expect(status).toContainText('$');
    await end.focus();
    await expect(status).toBeEmpty();
    await expect(page.locator(chart + ' ~ [role="status"]')).toHaveCount(1);
  }
});

for (const reduced of [false,true]) test(`card opens from its source, inspects only the decoded art and returns to the same row · ${reduced ? 'reduced' : 'normal'} motion`, async ({page}) => {
  await page.emulateMedia({reducedMotion:reduced ? 'reduce':'no-preference'});
  let requests=0;
  await page.route('**/icons/local-preview.svg',r=>{
    requests++;
    return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="140"><rect width="100" height="140" fill="teal"/></svg>'});
  });
  await boot(page);
  await page.evaluate(() => {
    const app=polishApp;
    app.state.items[0].image=app.state.items[0].thumb='/icons/local-preview.svg';
    app.routeTo('collection',{instant:true});
    app.renderCollection();
    window.arrivals=[];
    const nativeAnimation=Element.prototype.animate;
    Element.prototype.animate = function(frames,options){
      const animation=nativeAnimation.call(this,frames,options);
      if (options?.id==='mica-card-arrival') window.arrivals.push(animation);
      return animation;
    };
  });
  const origin = page.locator('.ledger-row').filter({hasText:'Charizard'}).locator('.ledger-open-overlay');
  await expect(origin).toBeVisible();
  await origin.click();
  const expand=page.locator('#inspectArtwork');
  await expect(expand).toBeVisible();
  expect(await page.evaluate(()=>arrivals.length)).toBe(reduced?0:1);
  await page.evaluate(()=>polishApp.renderDetail());
  expect(await page.evaluate(()=>arrivals.length)).toBe(reduced?0:1);
  const viewer=page.locator('#cardViewer');
  const image=viewer.locator('canvas');
  await expand.focus();
  await expand.press('Enter');
  await expect(viewer).toBeVisible();
  await expect(viewer).toHaveAccessibleName(/Charizard/);
  await expect(image).toHaveAccessibleName(/Charizard/);
  const before=requests;
  const fitted=await image.boundingBox();
  expect(fitted.width).toBeGreaterThan(200);
  const zoom=page.locator('#viewerZoom');
  await zoom.press('Enter');
  await expect(zoom).toHaveText('Zoom out');
  await expect(viewer.locator('.artwork-viewport')).toBeFocused();
  expect((await image.boundingBox()).width).toBeGreaterThan(fitted.width*1.8);
  await page.keyboard.press('Escape');
  await expect(viewer).not.toBeVisible();
  await expect(expand).toBeFocused();
  await expect(image).toHaveAttribute('width','0');
  expect(requests).toBe(before);
  await page.locator('#detailBack').click();
  await expect(origin).toBeFocused();
  await origin.click();
  await expand.click();
  await expect(viewer).toBeVisible();
  await page.evaluate(()=>polishApp.routeTo('profile',{instant:true}));
  await expect(viewer).not.toHaveAttribute('open','');
  await expect(image).toHaveAttribute('width','0');
});

test('empty collection presents all add choices before requesting camera access', async ({page})=>{
  await boot(page);
  await page.evaluate(()=>{
    const app=polishApp;
    window.cameraRequests=0;
    Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{
      getUserMedia:()=>{window.cameraRequests++;return Promise.reject(new Error('Unexpected camera request'));},
    }});
    app.state.items=[];
    app.routeTo('collection',{instant:true});
    app.renderCollection();
  });
  await page.locator('#emptyAddCard').click();
  await expect(page.locator('#autoCaptureButton')).toBeVisible();
  await expect(page.locator('#quickCardSearch')).toBeVisible();
  await expect(page.locator('#bottomSheet')).toBeHidden();
  expect(await page.evaluate(()=>window.cameraRequests)).toBe(0);
});
