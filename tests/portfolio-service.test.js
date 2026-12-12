import test from "node:test";
import assert from "node:assert/strict";
import { portfolioService } from "../lib/portfolio-service.js";
const owner = "11111111-1111-4111-8111-111111111111";
test("first login reads only the current owner's published price preview and rejects older inventory", async () => {
  const {createClient} = await import("@supabase/supabase-js");
  const {loadPortfolioPreview} = await import("../lib/supabase-data.js");
  const preview = {inventoryRevision:7,displayPricing:[{uid:"demo",price:100}]};
  const record = {user_id:owner,inventory_revision:7,preview};
  let reads = 0;
  const db = createClient("https://portfolio-fixture.supabase.co", "fixture", {
    auth:{persistSession:false},
    global:{fetch: async (input, options) => {
      const url = new URL(input);
      assert.equal(options.method,"GET");
      assert.equal(url.pathname,"/rest/v1/portfolio_views");
      assert.equal(url.searchParams.get("user_id"),"eq." + owner);
      assert.equal(url.searchParams.get("select"),"user_id,inventory_revision,preview:view->pricePreview");
      reads++;
      return Response.json([record]);
    }},
  });
  assert.equal(await loadPortfolioPreview(db,""),null);
  assert.deepEqual(await loadPortfolioPreview(db,owner),preview);
  record.inventory_revision++;
  assert.equal(await loadPortfolioPreview(db,owner),null);
  record.inventory_revision--;
  record.user_id = "another-account";
  assert.equal(await loadPortfolioPreview(db,owner),null);
  record.user_id = owner;
  record.preview = null;
  assert.equal(await loadPortfolioPreview(db,owner),null);
  assert.equal(reads,4);
});

test("read-only collection summaries recover from dropped connections without retrying a denied read", async () => {
  const {createClient} = await import("@supabase/supabase-js");
  const {loadPortfolio, loadCollectionOrganization, loadCollectionOrganizationSummary} = await import("../lib/supabase-data.js");
  const calls = [];
  let denied = false;
  const db = createClient("https://portfolio-fixture.supabase.co", "fixture", {
    auth: {persistSession:false},
    global: {fetch: async (url, init) => {
      const u = new URL(url), name = u.pathname.split("/").at(-1);
      if (init.method === "HEAD") return new Response(null, {headers:{"content-range":"0-0/1"}});
      if (name === "collection_items") return Response.json([{
        id: owner, quantity: 1, currency:"USD", card_state:"raw", status:"owned",
        identity_snapshot:{name:"Pikachu", language:"en", number:"25", set:"Base Set"},
      }]);
      if (!u.pathname.includes("/rpc/")) return Response.json([]);
      calls.push([name, init.method]);
      if (denied) return Response.json({message:"Access denied"}, {status:403});
      if (calls.filter(([n]) => n === name).length === 1) {
        if (name === "get_portfolio_price_history") throw new TypeError("Load failed");
        return Response.json({message:"Try again"}, {status:503,headers:{"Retry-After":"0"}});
      }
      if (name === "get_portfolio_price_history") {
        assert.equal(u.searchParams.get("p_days"), "400");
        assert.equal(u.searchParams.get("p_per_position"), "60");
        return Response.json([]);
      }
      return Response.json({positionCount:1});
    }},
  });
  const [items, organization] = await Promise.all([loadPortfolio(db, owner),loadCollectionOrganization(db, owner)]);
  assert.equal(items[0].name, "Pikachu");
  assert.equal(organization.summary.positionCount, 1);
  for (const rpc of ["get_collection_organization_summary", "get_portfolio_price_history"])
    assert.deepEqual(calls.filter(([n]) => n === rpc), [[rpc,"GET"],[rpc,"GET"]]);
  denied = true;
  await assert.rejects(loadCollectionOrganizationSummary(db), {message:"Access denied"});
  assert.equal(calls.length, 5);
});

const response = () => ({
  headers: {},
  setHeader(k, v) {
    this.headers[k] = v;
  },
  status(n) {
    this.statusCode = n;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});
test("saved views are owner scoped, refresh failures preserve the published view, and cron rejects browser tokens", async (t) => {
  for (const [key, value] of Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: "https://portfolio-fixture.supabase.co",
    SUPABASE_SECRET_KEY: "fixture-service",
    CRON_SECRET: "fixture-cron",
    PORTFOLIO_DISPATCH_TOKEN: "fixture-worker",
  })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const saved = {
    version: 1,
    complete: true,
    updatedAt: "2026-01-01T00:00:00Z",
    summaries: [
      {
        currency: "USD",
        total: 400,
        history: [{ date: "2026-01-01", total: 400 }],
      },
    ],
  };
  let stored = structuredClone(saved),
    paid = 0, readFailure = true;
  t.mock.method(globalThis, "fetch", async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url || input);
    if (url.hostname !== "portfolio-fixture.supabase.co") {
      paid++;
      throw Error("Unexpected provider request");
    }
    if (url.pathname.endsWith("/auth/v1/user"))
      return Response.json({ id: owner });
    if (url.pathname.endsWith("/rpc/due_portfolio_refreshes")) {
      assert.equal(JSON.parse(init.body).p_limit,100);
      return Response.json([]);
    }
    if (url.pathname.endsWith("/rpc/publish_saved_portfolio")) {
      stored = JSON.parse(init.body).p_view;
      return Response.json(true);
    }
    if (url.pathname.endsWith("/rpc/claim_portfolio_refresh"))
      return Response.json(true);
    if (url.pathname.endsWith("/portfolio_views")) {
      assert.equal(url.searchParams.get("user_id"), "eq." + owner);
      if (init.method === "PATCH") {
        const patch = JSON.parse(init.body);
        if (patch.view) stored = patch.view;
        return new Response(null, { status: 204 });
      }
      return Response.json({ view: stored, inventory_revision: 0, attempted_at: new Date().toISOString() });
    }
    if (url.pathname.endsWith("/collection_items") && !readFailure) return Response.json([]);
    if (url.pathname.endsWith("/collection_items"))
      return Response.json(
        { message: "Fixture read failure", code: "fixture_failure" },
        { status: 503 },
      );
    throw Error("Unexpected database path " + url.pathname);
  });
  let res = response();
  await portfolioService(
    {
      method: "GET",
      headers: { authorization: "Bearer fixture-user" },
      query: { surface: "portfolio", user_id: "other" },
    },
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.view, saved);
  const today = new Date().toISOString().slice(0, 10);
  stored = { ...saved, refreshIncomplete: true, attemptDay: today, attemptRevision: 0, attemptCount: 3 };
  const summaryResponse = response();
  await portfolioService({ method: "GET", headers: { authorization: "Bearer fixture-user" }, query: { surface: "portfolio", display: "summary" } }, summaryResponse);
  assert.equal(summaryResponse.body.view.retryAt, new Date(Date.parse(today) + 86_400_000).toISOString());
  assert.deepEqual(summaryResponse.body.view.summaries, saved.summaries);
  stored = structuredClone(saved);
  res = response();
  await portfolioService(
    {
      method: "POST",
      headers: { authorization: "Bearer fixture-user" },
      query: { surface: "portfolio" },
    },
    res,
  );
  assert.equal(res.statusCode, 503);
  assert.deepEqual(stored.summaries, saved.summaries);
  assert.equal(stored.updatedAt, saved.updatedAt);
  assert.equal(stored.attemptCount, 1);
  assert.equal(stored.refreshIncomplete, true, 'A blocked retry must not present the old view as a completed update');
  assert.equal(paid, 0);
  readFailure = false;
  res = response();
  await portfolioService({method:"POST",headers:{authorization:"Bearer fixture-user"},query:{surface:"portfolio"}},res);
  assert.equal(res.statusCode,200);
  assert.equal(stored.summaries[0].total,0);
  assert.equal(stored.complete,true);
  assert.equal(stored.inventoryKey,"[]");
  assert.equal(paid,0);
  for (const request of [
    { method: "POST", headers: {}, query: { surface: "portfolio" } },
    {
      method: "GET",
      headers: { authorization: "Bearer fixture-user" },
      query: { surface: "portfolio-sync" },
    },
  ]) {
    res = response();
    await portfolioService(request, res);
    assert.equal(res.statusCode, 401);
  }
  res=response();
  await portfolioService({method:"GET",headers:{authorization:"Bearer fixture-worker"},query:{surface:"portfolio-sync"}},res);
  assert.equal(res.statusCode,200);
  assert.deepEqual(res.body,{updated:0,failed:0,pending:0,deferred:0,interrupted:false});
  assert.equal(paid,0);
});

test('service history uses an explicit owner and exhausted first refresh recovers the legacy snapshot', async t => {
 const {createClient}=await import('@supabase/supabase-js');
 const {loadPortfolio}=await import('../lib/supabase-data.js');
 const {refreshPortfolioView}=await import('../lib/portfolio-service.js');
 const {pkmnPricesRequests}=await import('../lib/pkmnprices-requests.js');
 const {hasPortfolioValue}=await import('../lib/portfolio-view.js');
 const uid='22222222-2222-4222-8222-222222222222';
 let stored={version:1,updatedAt:'2026-01-01T00:00:00Z',summaries:[{currency:'USD',total:null,knownTotal:null,history:[]}],pricing:[]},legacy=true,ownerHistoryReads=0;
 t.mock.method(pkmnPricesRequests,'claim',async()=>{throw Object.assign(Error('Daily limit'),{code:'provider_daily_budget_reached',status:429});});
 t.mock.method(globalThis,'fetch',async(input,init={})=>{
  const u=new URL(typeof input==='string'?input:input.url||input);
  assert.equal(u.hostname,'portfolio-recovery-fixture.supabase.co','No external provider network request');
  const table=u.pathname.split('/').at(-1);
  if(table==='claim_portfolio_refresh')return Response.json(true);
  if(table==='publish_saved_portfolio'){stored=JSON.parse(init.body).p_view;return Response.json(true);}
  if(table==='get_portfolio_price_history')throw Error('Service clients cannot use auth.uid() history RPC');
  if(table==='portfolio_views'){
   assert.equal(u.searchParams.get('user_id'),'eq.'+owner);
   if(init.method==='PATCH'){const p=JSON.parse(init.body);if(p.view)stored=p.view;return new Response(null,{status:204});}
   return Response.json({view:stored,inventory_revision:0});
  }
  if(table==='valuation_snapshots'){assert.equal(u.searchParams.get('user_id'),'eq.'+owner);return Response.json(legacy?[{total:400,currency:'USD',priced_items:2,unpriced_items:1,snapshot_date:'2026-01-01',observed_at:'2026-01-01T12:00:00Z'}]:[]);}
  if(table==='collection_items'){assert.equal(u.searchParams.get('user_id'),'eq.'+owner);return Response.json([{id:uid,user_id:owner,quantity:1,currency:'USD',card_state:'raw',status:'owned',raw_condition:'near_mint',identity_snapshot:{id:'fixture',name:'Fixture',set:'Fixture',number:'1',variant:'Holofoil',externalIds:{pkmnprices:'123'}}}]);}
  if(table==='position_price_observations'){assert.equal(u.searchParams.get('user_id'),'eq.'+owner);ownerHistoryReads++;return Response.json([{collection_item_id:uid,provider:'tcgplayer',currency:'USD',finish:'holofoil',provider_condition:'Near Mint',amount:100,observed_at:'2026-01-01T00:00:00Z'}]);}
  return Response.json([]);
 });
 const db=createClient('https://portfolio-recovery-fixture.supabase.co','fixture-service',{auth:{persistSession:false}});
 const items=await loadPortfolio(db,owner,{serverOwnerRead:true});assert.equal(items[0].priceHistory[0].amount,100);
 const view=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'fixture'}, {now:'2026-01-02T12:00:00Z'});
 assert.equal(view.summaries[0].knownTotal,400);assert.equal(view.summaries[0].missingUnits,1);assert.equal(view.updatedAt,'2026-01-01T12:00:00Z');assert.equal(view.refreshReason,'provider_daily_budget_reached');assert.equal(view.pendingPricing[0].priceHistory[0].amount,100);assert.equal(ownerHistoryReads,2,"Only one inventory hydration per refresh");
 legacy=false;stored=null;
 const first=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'fixture'},{now:'2026-01-02T12:00:00Z'});assert.equal(hasPortfolioValue(first),false);assert.equal(first.updatedAt,undefined,'failed first refresh is not a newly updated empty valuation');
});

test('daily cache skips inventory and providers; revisions reuse today’s prices and publish atomically', async t => {
  const {createClient}=await import('@supabase/supabase-js');
  const {refreshPortfolioView}=await import('../lib/portfolio-service.js');
  const {loadPortfolio}=await import('../lib/supabase-data.js');
  const {buildPortfolioView,portfolioPricingKey}=await import('../lib/portfolio-view.js');
  const uid='22222222-2222-4222-8222-222222222222',day='2026-01-03',now=day+'T12:00:00Z';
  let stored=null,revision=0,dirty=null,quantity=1,inventoryReads=0,paid=0,claims=0,race=false,attempted=null;
  t.mock.method(globalThis,'fetch',async(input,init={})=>{
    const u=new URL(typeof input==='string'?input:input.url||input),table=u.pathname.split('/').at(-1);
    if(u.hostname!=='portfolio-daily-fixture.supabase.co'){paid++;throw Error('No provider work allowed for a saved day');}
    if(table==='claim_portfolio_refresh'){claims++;return Response.json(true);}
    if(table==='publish_saved_portfolio'){
      const body=JSON.parse(init.body);
      assert.equal(body.p_user_id,owner);assert.equal(body.p_revision,revision);
      if(race){revision++;return Response.json(false);}
      stored=body.p_view;dirty=null;attempted=body.p_now;return Response.json(true);
    }
    if(table==='portfolio_views'){
      assert.equal(u.searchParams.get('user_id'),'eq.'+owner);
      if(init.method==='PATCH')return new Response(null,{status:204});
      return Response.json({view:stored,inventory_revision:revision,dirty_from:dirty,attempted_at:attempted});
    }
    if(table==='collection_items'){
      inventoryReads++;
      return Response.json([{id:uid,user_id:owner,quantity,currency:'USD',card_state:'raw',status:'owned',raw_condition:'near_mint',identity_snapshot:{id:'fixture',name:'Fixture',set:'Fixture',number:'1',variant:'Holofoil',externalIds:{pkmnprices:'123'}}}]);
    }
    if(table==='purchase_lots')return Response.json([{id:uid,user_id:owner,collection_item_id:uid,acquired_at:'2026-01-01',quantity_acquired:quantity,quantity_remaining:quantity,currency:'USD'}]);
    return Response.json([]);
  });
  const db=createClient('https://portfolio-daily-fixture.supabase.co','fixture-service',{auth:{persistSession:false}});
  const [base]=await loadPortfolio(db,owner,{serverOwnerRead:true});
  const price={uid,key:portfolioPricingKey(base),checkedDay:day,price:200,pricingStatus:'live',historyStatus:'live',priceHistory:[{provider:'tcgplayer',currency:'USD',finish:'holofoil',condition:'Near Mint',recordedAt:'2026-01-01T12:00:00Z',amount:200}]};
  stored={...buildPortfolioView([{...base,...price}],now),dailyVersion:1,checkedDay:day,inventoryRevision:0,pricing:[price]};
  inventoryReads=0;
  assert.deepEqual(await refreshPortfolioView(db,owner,{}, {now}),stored);
  assert.equal(inventoryReads,0);assert.equal(claims,0);assert.equal(paid,0);
  assert.deepEqual(await refreshPortfolioView(db,owner,{}, {now:'2026-01-04T11:59:59Z'}),stored,'UTC midnight does not expire a price checked less than 24 hours ago');
  assert.equal(inventoryReads,0);assert.equal(paid,0);
  // A v1 saved chart is rebuilt once from today's stored quotes/history, with zero provider calls.
  stored.version=2;
  const rebuilt=await refreshPortfolioView(db,owner,{}, {now});
  assert.equal(rebuilt.version,5);assert.equal(inventoryReads,1);assert.equal(paid,0);
  await refreshPortfolioView(db,owner,{}, {now});assert.equal(inventoryReads,1);
  inventoryReads=0;
  revision++;dirty='2026-01-01';quantity=2;
  const added=await refreshPortfolioView(db,owner,{}, {now});
  assert.equal(inventoryReads,1,'No second inventory hydration');
  assert.equal(added.summaries[0].total,400);assert.equal(added.inventoryRevision,1);
  assert.equal(added.pricing[0].checkedDay,day);assert.equal(paid,0);
  assert.equal(stored.pricePreview.inventoryRevision,1);
  assert.equal(stored.pricePreview.summaries[0].total,400);
  assert.equal(stored.pricePreview.displayPricing[0].price,200);
  assert.equal(stored.pricePreview.displayPricing[0].priceHistory,undefined);
  for (const field of ["pricePreview","inventoryKey","pricing","pendingPricing"]) assert.equal(stored.pricePreview[field],undefined);
  await refreshPortfolioView(db,owner,{}, {now});assert.equal(inventoryReads,1);
  const published=structuredClone(stored);revision++;race=true;
  await assert.rejects(refreshPortfolioView(db,owner,{}, {now}),/inventory_changed_during_refresh/);
  assert.deepEqual(stored,published,'A racing inventory edit cannot publish stale totals');
  race=false;
  stored={...published,refreshIncomplete:true,attemptDay:day,attemptRevision:revision,attemptCount:3};
  const reads=inventoryReads;
  attempted=now;
  const limited=await refreshPortfolioView(db,owner,{}, {now});
  assert.equal(limited.retryAt,'2026-01-04T00:00:00.000Z');
  stored={...stored,attemptCount:1};
  const waiting=await refreshPortfolioView(db,owner,{}, {now});
  assert.equal(waiting.retryAt,'2026-01-03T12:05:00.000Z');
  assert.deepEqual(waiting.summaries,published.summaries,'Retry metadata preserves saved values and history');
  assert.equal(inventoryReads,reads,'Bounded failed refresh retries');
  assert.equal(paid,0);
  revision=published.inventoryRevision;
  stored={...published,version:1,refreshIncomplete:false};
  const upgradedNextDay=await refreshPortfolioView(db,owner,{}, {now:'2026-01-04T12:00:00Z'});
  assert.equal(upgradedNextDay.version,5);
  assert.equal(upgradedNextDay.checkedDay,day,'A history repair does not falsely mark old quotes as checked today');
  assert.equal(upgradedNextDay.updatedAt,published.updatedAt);
  assert.equal(paid,0,'Old model repair is independent of new-day provider availability');
  assert.equal(upgradedNextDay.attemptDay,null,'A presentation repair does not consume the daily price retry');
  const readsBeforeDaily=inventoryReads;
  await refreshPortfolioView(db,owner,{}, {now:'2026-01-04T12:00:00Z'});
  assert.ok(inventoryReads>readsBeforeDaily,'Normal daily work starts immediately after the model repair');
  const readsAfterDaily=inventoryReads;
  await refreshPortfolioView(db,owner,{}, {now:'2026-01-04T12:00:00Z'});
  assert.equal(inventoryReads,readsAfterDaily,'An actual failed daily refresh still uses the existing backoff');
});

test('a partial refresh keeps useful progress and does not exhaust continuation retries', async t => {
  const {createClient}=await import('@supabase/supabase-js');
  const {refreshPortfolioView}=await import('../lib/portfolio-service.js');
  const {loadPortfolio}=await import('../lib/supabase-data.js');
  const {buildPortfolioView,portfolioPricingKey}=await import('../lib/portfolio-view.js');
  const {pkmnPricesRequests}=await import('../lib/pkmnprices-requests.js');
  pkmnPricesRequests.cache.clear();pkmnPricesRequests.pending.clear();
  t.mock.method(pkmnPricesRequests,'claim',async()=>{});
  t.mock.method(pkmnPricesRequests,'claimCache',async()=>true);
  t.mock.method(pkmnPricesRequests,'readCache',async()=>null);
  t.mock.method(pkmnPricesRequests,'saveCache',async()=>{});
  t.mock.method(pkmnPricesRequests,'releaseCache',async()=>{});
  const day=new Date().toISOString().slice(0,10),now=day+'T12:00:00Z';
  let stored=null;
  const ids=['33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444'];
  t.mock.method(globalThis,'fetch',async(input,init={})=>{
    const url=new URL(typeof input==='string'?input:input.url||input),table=url.pathname.split('/').at(-1);
    if(url.hostname==='api.pkmnprices.com'){
      if(url.pathname.includes('/124'))return Response.json({error:{code:'quota_exceeded'}},{status:429});
      if(table==='history')return Response.json({data:[{date:day,source:'tcgplayer',currency:'USD',condition:'Near Mint',variant:'Holofoil',avg:100}],pagination:{page:1,total_pages:1}});
      return Response.json({id:123,image_url:'https://images.pkmnprices.com/fixture-a.jpg',name:'Fixture A',number:'1',set:{name:'Fixture'},language:'en',prices:[{source:'tcgplayer',currency:'USD',condition:'Near Mint',variant:'Holofoil',market_price:100}]});
    }
    assert.equal(url.hostname,'portfolio-progress-fixture.supabase.co');
    if(table==='portfolio_views')return Response.json({view:stored,inventory_revision:0});
    if(table==='claim_portfolio_refresh')return Response.json(true);
    if(table==='publish_saved_portfolio'){stored=JSON.parse(init.body).p_view;return Response.json(true);}
    if(table==='collection_items')return Response.json(ids.map((id,i)=>({id,user_id:owner,quantity:1,currency:'USD',card_state:'raw',status:'owned',raw_condition:'near_mint',identity_snapshot:{id:'fixture-'+i,name:'Fixture '+(i?'B':'A'),set:'Fixture',number:String(i+1),variant:'Holofoil',externalIds:{pkmnprices:String(123+i)}}})));
    if(table==='purchase_lots')return Response.json(ids.map(id=>({id,user_id:owner,collection_item_id:id,acquired_at:day,quantity_acquired:1,quantity_remaining:1,currency:'USD'})));
    return Response.json([]);
  });
  const db=createClient('https://portfolio-progress-fixture.supabase.co','fixture-service',{auth:{persistSession:false}});
  const items=await loadPortfolio(db,owner,{serverOwnerRead:true});
  const pricing=items.map(i=>({uid:i.uid,key:portfolioPricingKey(i),price:50,pricingStatus:'live',historyStatus:'live',priceHistory:[{recordedAt:day+'T00:00:00Z',amount:50,currency:'USD',finish:'holofoil',condition:'Near Mint',provider:'tcgplayer'}]}));
  stored={...buildPortfolioView(items.map((i,n)=>({...i,...pricing[n]})),now),pricing,dailyVersion:1,inventoryRevision:0,refreshIncomplete:true,attemptDay:day,attemptRevision:0,attemptCount:2};
  const old=structuredClone(stored.summaries);
  const result=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'progress-fixture'},{now});
  assert.deepEqual(result.summaries,old,'Partial provider results cannot replace the published total/chart');
  assert.equal(result.refreshIncomplete,true);
  assert.equal(result.pendingPricing.find(p=>p.uid===ids[0]).checkedDay,day);
  assert.equal(result.pendingPricing.find(p=>p.uid===ids[0]).image,'https://images.pkmnprices.com/fixture-a.jpg');
  assert.equal(result.pendingPricing.find(p=>p.uid===ids[0]).thumb,'https://images.pkmnprices.com/fixture-a.jpg');
  assert.equal(result.attemptCount,0,'Useful saved progress permits another bounded continuation');
});

for (const {interrupted,withdrawn} of [{interrupted:false,withdrawn:true},{interrupted:true,withdrawn:true},{interrupted:false,withdrawn:false}]) test(withdrawn ? 'a confirmed regrade clears the published slab value' + (interrupted ? ' while interrupted work preserves untouched prices' : '') : 'an empty refresh retains the last successful slab price and its evidence',async t=>{
 const {createClient}=await import('@supabase/supabase-js');
 const {refreshPortfolioView}=await import('../lib/portfolio-service.js');
 const {loadPortfolio}=await import('../lib/supabase-data.js');
 const {buildPortfolioView,portfolioPricingKey}=await import('../lib/portfolio-view.js');
 const {pkmnPricesRequests}=await import('../lib/pkmnprices-requests.js');
 const uid='33333333-3333-4333-8333-333333333333',day=new Date().toISOString().slice(0,10),now=day+'T12:00:00Z';
 const ids=interrupted?[uid,'33333333-3333-4333-8333-333333333334','33333333-3333-4333-8333-333333333335','33333333-3333-4333-8333-333333333336']:[uid];
 const controller=new AbortController();let cacheReads=0,release;const barrier=new Promise(resolve=>{release=resolve;});
 let stored;
 pkmnPricesRequests.cache.clear();pkmnPricesRequests.pending.clear();
 t.mock.method(pkmnPricesRequests,'claim',async()=>{});
 t.mock.method(pkmnPricesRequests,'readCache',async key=>{
  if(!key.includes('ebay-archive'))return null;
  if(interrupted){if(++cacheReads===3){controller.abort();release();}await barrier;}
  return {expires:Date.now()+86400000,body:{cardId:'17262',sales:[],hasMore:false,correctedSaleIds:withdrawn?['sale-1']:[],correctionsThrough:now}};
 });
 t.mock.method(globalThis,'fetch',async(input,init={})=>{
  const u=new URL(typeof input==='string'?input:input.url||input),table=u.pathname.split('/').at(-1);
  if(u.hostname==='api.pkmnprices.com')return Response.json({id:17262,name:'Umbreon VMAX',number:'215',total_set_number:'203',language:'en',set:{name:'Evolving Skies'},prices:[{source:'tcgplayer',currency:'USD',variant:'Holofoil',condition:'Near Mint',market_price:100}]});
  assert.equal(u.hostname,'portfolio-correction-fixture.supabase.co');
  if(table==='portfolio_views')return Response.json({view:stored,inventory_revision:0});
  if(table==='claim_portfolio_refresh')return Response.json(true);
  if(table==='publish_saved_portfolio'){stored=JSON.parse(init.body).p_view;return Response.json(true);}
  if(table==='collection_items')return Response.json(ids.map((id,index)=>({id,user_id:owner,quantity:1,currency:'USD',card_state:'graded',status:'owned',grader:'PSA',grade:10-index,identity_snapshot:{id:'tcgdex:en:swsh7-215',name:'Umbreon VMAX',set:'Evolving Skies',number:'215/203',language:'en',variant:'Holofoil',finish:'holofoil',edition:'unlimited',promoType:'none',gradeQualifier:'',externalIds:{pkmnprices:'17262'}}}))); 
  if(table==='purchase_lots')return Response.json(ids.map(id=>({id,user_id:owner,collection_item_id:id,acquired_at:day,quantity_acquired:1,quantity_remaining:1,currency:'USD',total_cost:100})));
  return Response.json([]);
 });
 const db=createClient('https://portfolio-correction-fixture.supabase.co','fixture',{auth:{persistSession:false}});
 const bases=await loadPortfolio(db,owner,{serverOwnerRead:true}),base=bases[0];
 const prior={uid,key:portfolioPricingKey(base),checkedDay:'2026-01-01',price:500,pricingStatus:'live',historyStatus:'live',soldValuation:{estimate:500,status:'ready',ruleVersion:'mica-last-ebay-sale-v1',currency:'USD',contextValidated:true},exactSaleEvidence:{sales:[{providerSaleId:'sale-1'}]},matchedHistory:[{recordedAt:day+'T00:00:00Z',amount:500,currency:'USD',contextValidated:true,verifiedExactSold:true}]};
 prior.checkedDay=day;prior.exactSaleEvidence.hasMore=true;
 const priors=bases.map(item=>({...prior,uid:item.uid,key:portfolioPricingKey(item)}));
 stored={...buildPortfolioView(bases.map((item,index)=>({...item,...priors[index]})),now),pricing:priors,dailyVersion:1,checkedDay:day,inventoryRevision:0,historyBackfillPending:true};
 assert.equal(stored.summaries[0].total,500*ids.length,'the saved comp was actually included in the old total');
 const result=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'correction-server-fixture'},{now,signal:controller.signal});
 if(!withdrawn){assert.equal(result.summaries[0].total,500);assert.equal(result.pricing[0].price,500);assert.deepEqual(result.pricing[0].exactSaleEvidence.sales,[{providerSaleId:'sale-1'}]);return;}
 assert.equal(result.summaries[0].knownTotal,interrupted?500:null,'a withdrawn comp cannot remain in the published total');
 if(interrupted){assert.equal(cacheReads,3);assert.equal(result.pricing[3].price,500,'unvisited pricing survives the interrupted pass');}
 assert.equal(result.pricing[0].pricingReason,'matching_sold_price_unavailable');
 assert.equal(result.pricing[0].price,null);
 assert.equal(result.pricing[0].soldValuation.estimate,null);
 assert.deepEqual(result.pricing[0].matchedHistory,[]);
 assert.deepEqual(result.pricing[0].exactSaleEvidence.correctedSaleIds,['sale-1']);
});

test('expired raw prices survive empty refresh without renewing TTL, then publish a replacement once', async t => {
  const {createClient}=await import('@supabase/supabase-js');
  const {refreshPortfolioView}=await import('../lib/portfolio-service.js');
  const {loadPortfolio}=await import('../lib/supabase-data.js');
  const {buildPortfolioView,portfolioPricingKey}=await import('../lib/portfolio-view.js');
  const {pkmnPricesRequests}=await import('../lib/pkmnprices-requests.js');
  pkmnPricesRequests.cache.clear();pkmnPricesRequests.pending.clear();
  for(const method of ['claim','saveCache','releaseCache']) t.mock.method(pkmnPricesRequests,method,async()=>{});
  t.mock.method(pkmnPricesRequests,'claimCache',async()=>true);
  t.mock.method(pkmnPricesRequests,'readCache',async()=>null);
  const uid='77777777-7777-4777-8777-777777777777',day=new Date().toISOString().slice(0,10),now=day+'T12:00:00Z',previous=new Date(Date.parse(now)-86400001).toISOString();
  let stored,priced=false,paid=0;
  t.mock.method(globalThis,'fetch',async(input,init={})=>{
    const u=new URL(typeof input==='string'?input:input.url||input),table=u.pathname.split('/').at(-1);
    if(u.hostname==='api.pkmnprices.com'){
      paid++;
      if(table==='history')return Response.json({data:[],pagination:{page:1,total_pages:1}});
      return Response.json({id:123,name:'Fixture',number:'1',set:{name:'Fixture'},language:'en',prices:priced?[{source:'tcgplayer',currency:'USD',condition:'Near Mint',variant:'Holofoil',market_price:260}]:[]});
    }
    assert.equal(u.hostname,'portfolio-retention-fixture.supabase.co');
    if(table==='portfolio_views')return Response.json({view:stored,inventory_revision:0});
    if(table==='claim_portfolio_refresh')return Response.json(true);
    if(table==='publish_saved_portfolio'){stored=JSON.parse(init.body).p_view;return Response.json(true);}
    if(table==='collection_items')return Response.json([{id:uid,user_id:owner,quantity:1,currency:'USD',card_state:'raw',status:'owned',raw_condition:'near_mint',identity_snapshot:{id:'fixture',name:'Fixture',set:'Fixture',number:'1',variant:'Holofoil',externalIds:{pkmnprices:'123'}}}]);
    if(table==='purchase_lots')return Response.json([{id:uid,user_id:owner,collection_item_id:uid,acquired_at:day,quantity_acquired:1,quantity_remaining:1,currency:'USD'}]);
    return Response.json([]);
  });
  const db=createClient('https://portfolio-retention-fixture.supabase.co','fixture',{auth:{persistSession:false}});
  const [base]=await loadPortfolio(db,owner,{serverOwnerRead:true});
  const prior={uid,key:portfolioPricingKey(base),checkedAt:previous,price:240,pricingStatus:'live',historyStatus:'live',priceHistory:[{recordedAt:previous,amount:240,currency:'USD',finish:'holofoil',condition:'Near Mint',provider:'tcgplayer'}]};
  stored={...buildPortfolioView([{...base,...prior}],previous),pricing:[prior],dailyVersion:1,checkedAt:previous,inventoryRevision:0};
  const empty=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'retention-fixture'},{now});
  assert.equal(empty.pricing[0].price,240);
  assert.equal(empty.pendingPricing[0].checkedAt,previous,'empty response cannot renew a successful price TTL');
  assert.equal(empty.pendingPricing[0].pricingReason,'matching_quote_unavailable');
  assert.equal(empty.summaries[0].total,240);
  assert.deepEqual(empty.pricing[0].priceHistory,prior.priceHistory);
  assert.ok(paid>0);
  priced=true;pkmnPricesRequests.cache.clear();
  const retryTime=day+'T12:06:00Z';
  const replacement=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'retention-fixture'},{now:retryTime});
  assert.equal(replacement.pricing[0].price,260);
  assert.equal(replacement.pricing[0].checkedAt,retryTime);
  assert.equal(replacement.pricing[0].retainedPrice,true);
  assert.equal(stored.pricing[0].price,260,'replacement is durably published');
  assert.equal(stored.pricePreview.displayPricing[0].price,260);
  const requests=paid;
  await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'retention-fixture'},{now:day+'T13:00:00Z'});
  assert.equal(paid,requests,'fresh saved replacement makes zero provider requests');
});

test('current prices publish despite partial history, resume history without renewing the quote TTL and release an old history-only retry lock', async t => {
  const {createClient}=await import('@supabase/supabase-js');
  const {refreshPortfolioView}=await import('../lib/portfolio-service.js');
  const {loadPortfolio}=await import('../lib/supabase-data.js');
  const {buildPortfolioView,portfolioPricingKey}=await import('../lib/portfolio-view.js');
  const {pkmnPricesRequests}=await import('../lib/pkmnprices-requests.js');
  pkmnPricesRequests.cache.clear();pkmnPricesRequests.pending.clear();
  for(const [method,fn] of Object.entries({claim:async()=>{},claimCache:async()=>true,readCache:async()=>null,saveCache:async()=>{},releaseCache:async()=>{}})) t.mock.method(pkmnPricesRequests,method,fn);
  const day=new Date().toISOString().slice(0,10), now=day+'T12:00:00Z', uid='33333333-3333-4333-8333-333333333333';
  let stored=null, detailCalls=0, historyCalls=0;
  t.mock.method(globalThis,'fetch',async(input,init={})=>{
    const url=new URL(typeof input==='string'?input:input.url||input),table=url.pathname.split('/').at(-1);
    if(url.hostname==='api.pkmnprices.com') {
      if(table==='history') {
        historyCalls++;
        const page=Number(url.searchParams.get('page'));
        return Response.json({data:[{date:new Date(Date.parse(day)-page*86400000).toISOString().slice(0,10),source:'tcgplayer',currency:'USD',condition:'Near Mint',variant:'Holofoil',avg:70+page}],pagination:{page,total_pages:10}});
      }
      detailCalls++;
      return Response.json({id:123,name:'Fixture',number:'1',set:{name:'Fixture'},language:'en',prices:[{source:'tcgplayer',currency:'USD',condition:'Near Mint',variant:'Holofoil',market_price:100}]});
    }
    assert.equal(url.hostname,'portfolio-history-fixture.supabase.co');
    if(table==='portfolio_views')return Response.json({view:stored,inventory_revision:0,attempted_at:now});
    if(table==='claim_portfolio_refresh')return Response.json(true);
    if(table==='publish_saved_portfolio'){stored=JSON.parse(init.body).p_view;return Response.json(true);}
    if(table==='collection_items')return Response.json([{id:uid,user_id:owner,quantity:1,currency:'USD',card_state:'raw',status:'owned',raw_condition:'near_mint',identity_snapshot:{id:'fixture',name:'Fixture',set:'Fixture',number:'1',variant:'Holofoil',externalIds:{pkmnprices:'123'}}}]);
    if(table==='purchase_lots')return Response.json([{id:uid,user_id:owner,collection_item_id:uid,acquired_at:day,quantity_acquired:1,quantity_remaining:1,currency:'USD'}]);
    return Response.json([]);
  });
  const db=createClient('https://portfolio-history-fixture.supabase.co','fixture-service',{auth:{persistSession:false}});
  const [item]=await loadPortfolio(db,owner,{serverOwnerRead:true});
  const prior={uid,key:portfolioPricingKey(item),price:50,pricingStatus:'live',historyStatus:'partial',priceHistory:[]};
  stored={...buildPortfolioView([{...item,...prior}],now),pricingVersion:2,pricing:[prior],pendingPricing:[prior],dailyVersion:1,inventoryRevision:0,refreshIncomplete:true,attemptDay:day,attemptRevision:0,attemptCount:3};
  const first=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'history-isolation-fixture'},{now});
  assert.equal(first.summaries[0].total,100,'A validated current quote is published even while history pages remain');
  assert.equal(first.refreshIncomplete,false);
  assert.equal(first.historyRefreshIncomplete,true);
  assert.equal(first.historyBackfillPending,true);
  assert.equal(first.pricing[0].checkedAt,now);
  assert.equal(first.attemptCount,0);
  assert.equal(historyCalls,4,'Existing bounded page limit remains');
  const second=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'history-isolation-fixture'},{now:day+'T12:06:00Z'});
  assert.equal(second.pricing[0].checkedAt,now,'History continuation cannot slide the 24-hour quote expiry');
  assert.equal(detailCalls,1,'History continuation reuses the cached current card response');
  assert.equal(historyCalls,8,'History resumes at its saved cursor');
  const third=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'history-isolation-fixture'},{now:day+'T12:12:00Z'});
  assert.equal(third.historyBackfillPending,false);
  assert.equal(third.historyRefreshIncomplete,false);
  const calls=detailCalls+historyCalls;
  await refreshPortfolioView(db,owner,{pkmnpricesApiKey:'history-isolation-fixture'},{now:day+'T12:13:00Z'});
  assert.equal(detailCalls+historyCalls,calls,'Completed view is reused for the remainder of the quote TTL');
});

test('a second tab serves the saved portfolio while another refresh holds the lease', async t => {
  const {createClient}=await import('@supabase/supabase-js');
  const {refreshPortfolioView}=await import('../lib/portfolio-service.js');
  const saved={version:4,updatedAt:'2026-11-14T12:00:00Z',summaries:[{currency:'USD',total:240}],pricing:[]};
  let claims=0,reads=0;
  t.mock.method(globalThis,'fetch',async(input,init={})=>{
    const url=new URL(typeof input==='string'?input:input.url||input);
    assert.equal(url.hostname,'portfolio-tab-fixture.supabase.co','A waiting tab must not contact a provider');
    const table=url.pathname.split('/').at(-1);
    if(table==='claim_portfolio_refresh') {
      assert.equal(JSON.parse(init.body).p_user_id,owner); claims++;
      return Response.json(false);
    }
    assert.equal(table,'portfolio_views','A waiting tab must not reload inventory or publish');
    assert.equal(url.searchParams.get('user_id'),'eq.'+owner);reads++;
    return Response.json({view:saved,inventory_revision:1,attempted_at:null});
  });
  const db=createClient('https://portfolio-tab-fixture.supabase.co','fixture-service',{auth:{persistSession:false}});
  const result=await refreshPortfolioView(db,owner,{}, {now:'2026-11-16T12:00:00Z'});
  assert.equal(result.summaries[0].total,240);
  assert.equal(result.updatedAt,saved.updatedAt);
  assert.equal(claims,1);assert.equal(reads,2);
});

test("a missing-label retry cannot replace an existing exact price or make another provider call inside 24 hours", async t => {
  const {createClient}=await import("@supabase/supabase-js");
  const {loadPortfolio}=await import("../lib/supabase-data.js");
  const {refreshPortfolioView}=await import("../lib/portfolio-service.js");
  const {buildPortfolioView,portfolioPricingKey}=await import("../lib/portfolio-view.js");
  const {latestEbaySoldValuation}=await import("../lib/pricing.js");
  const {pkmnPricesRequests}=await import("../lib/pkmnprices-requests.js");
  const uid="33333333-3333-4333-8333-333333333333",now="2026-09-24T12:00:00Z",checkedAt="2026-09-23T12:01:00Z";
  const identity={providerCardId:"tcgdex:en:sv-25",name:"Pikachu",set:"Synthetic Violet",number:"025/100",
    language:"en",variant:"Holofoil",finish:"holofoil",edition:"unlimited",promoType:"none"};
  const position={id:uid,user_id:owner,quantity:1,currency:"USD",card_state:"graded",status:"owned",grader:"PSA",grade:10,identity_snapshot:identity};
  let stored, calls=0;
  t.mock.method(pkmnPricesRequests,"claim",async()=>{calls++;throw Error("No external quote authorized");});
  t.mock.method(globalThis,"fetch",async(input,init={})=>{
    const url=new URL(typeof input==="string"?input:input.url||input),table=url.pathname.split("/").at(-1);
    assert.equal(url.hostname,"portfolio-legacy-label-fixture.supabase.co");
    if(table==="portfolio_views")return Response.json({view:stored,inventory_revision:2});
    if(table==="claim_portfolio_refresh")return Response.json(true);
    if(table==="publish_saved_portfolio"){stored=JSON.parse(init.body).p_view;return Response.json(true);}
    if(table==="collection_items")return Response.json([position]);
    if(table==="purchase_lots")return Response.json([{id:uid,user_id:owner,collection_item_id:uid,acquired_at:"2026-09-20",quantity_acquired:1,quantity_remaining:1,currency:"USD",total_cost:100}]);
    return Response.json([]);
  });
  const db=createClient("https://portfolio-legacy-label-fixture.supabase.co","fixture",{auth:{persistSession:false}});
  const [unlabeled]=await loadPortfolio(db,owner,{serverOwnerRead:true});
  const ordinary={...unlabeled,gradeQualifier:""};
  const context={...identity,canonicalId:ordinary.id,identityStatus:"exact",grader:"PSA",grade:10,qualifier:"",currency:"USD"};
  const validatedContext={...context,clientId:ordinary.id,providerCardId:"10195",canonicalValidated:true,completedSaleValidated:true,gradeQualifier:""};
  const sale={provider:"pkmnprices",providerSaleId:"20001",source:"ebay",sourceUrl:"https://www.ebay.com/itm/20001",
    title:"Pikachu Synthetic Violet 025/100 Holofoil PSA 10",attribution:"exact",gradingCompany:"PSA",
    grade:10,gradeQualifier:null,printing:"Holofoil",language:"English",currency:"USD",amount:410,soldAt:"2026-09-22"};
  const result=latestEbaySoldValuation([sale],context,{validatedContext,retrievedAt:checkedAt,now:Date.parse(now)});
  assert.equal(result.estimate,410);
  const published={uid,key:portfolioPricingKey(ordinary),gradeQualifier:"",checkedAt,price:410,pricingStatus:"live",
    finish:"holofoil",edition:"unlimited",promoType:"none",identityStatus:"exact",soldValuation:{...result,contextValidated:true},
    exactSaleEvidence:{validatedContext,retrievedAt:checkedAt,sales:[sale]},
    matchedHistory:[{verifiedExactSold:true,contextValidated:true,amount:410,currency:"USD",recordedAt:sale.soldAt}]};
  stored={...buildPortfolioView([{...ordinary,...published}],checkedAt),updatedAt:checkedAt,dailyVersion:1,pricing:[published],
    inventoryRevision:1,refreshIncomplete:true,pendingPricing:[{uid,key:portfolioPricingKey(unlabeled),price:null,pricingReason:"printing_confirmation_required"}]};
  const healed=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:"fixture"},{now});
  assert.equal(calls,0);
  assert.equal(healed.pricing[0].price,410);
  assert.equal(healed.pricing[0].checkedAt,checkedAt);
  assert.equal(healed.summaries[0].total,410);
  assert.equal(healed.refreshIncomplete,false);
  assert.equal(healed.pendingPricing,undefined);
  assert.equal(Object.hasOwn(identity,"gradeQualifier"),false);
  const failed=await refreshPortfolioView(db,owner,{pkmnpricesApiKey:"fixture"},{now:"2026-09-24T12:01:00Z"});
  assert.ok(calls>0);
  assert.equal(failed.pricing[0].price,410);
  assert.equal(failed.pricing[0].checkedAt,checkedAt);
  assert.equal(failed.summaries[0].total,410);
});

test("daily history covers only active products, resumes older pages and protects interactive quota", async t => {
  const { pkmnPricesRequests: gateway } = await import("../lib/pkmnprices-requests.js");
  for (const [key, value] of Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: "https://market-cycle.supabase.co", SUPABASE_SECRET_KEY: "test-service",
    CRON_SECRET: "cron-test", PORTFOLIO_DISPATCH_TOKEN: "manual-test",
    PKMNPRICES_API_KEY: "test-cycle", PKMNPRICES_PLAN: "pro",
  })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => old == null ? delete process.env[key] : (process.env[key] = old));
  }
  gateway.cache.clear();
  t.after(() => gateway.cache.clear());
  const saved = new Map(), calls = [], ledger = [], claimed = [];
  let used = 9900, leases = 0, halted = false;
  const day = new Date().toISOString().slice(0, 10);
  t.mock.method(gateway, "claim", async url => claimed.push(String(url)));
  t.mock.method(gateway, "readCache", async key => saved.get(key));
  t.mock.method(gateway, "claimCache", async () => { leases++; return "lease"; });
  t.mock.method(gateway, "saveCache", async (key, body, token, options) => {
    assert.equal(token, "lease");
    saved.set(key, { body: structuredClone(body), expires: options.pending ? 0 : Date.now() + 86400000 });
  });
  t.mock.method(gateway, "releaseCache", async () => {});
  t.mock.method(gateway, "recordUsage", async () => {});
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input.url || input);
    if (url.hostname === "api.pkmnprices.com") {
      calls.push(url);
      if (halted) return Response.json({}, {status: 429});
      const cursor = url.searchParams.get("cursor");
      const more = url.pathname.includes("/51/") && !url.searchParams.has("updated_since") &&
        !url.searchParams.has("since") && !cursor;
      const data = more ? [{id: 51, price: 45, currency: "USD", sold_at: "2026-01-05",
        attribution: "exact", variant: "Holofoil", ingested_at: "2026-01-10T00:00:00Z",
        listing_url: "https://www.ebay.com/itm/100000000051"}] : [];
      return Response.json({data, pagination: {has_more: more, next_cursor: more ? "next" : null}});
    }
    assert.equal(url.hostname, "market-cycle.supabase.co");
    if (url.pathname.endsWith("/rpc/due_portfolio_refreshes")) return Response.json([]);
    if (url.pathname.endsWith("/provider_sync_status")) return Response.json({
      enabled: true, daily_credit_budget: 20000, daily_credit_day: day, daily_credit_reserved: used,
    });
    if (url.pathname.endsWith("/provider_request_usage")) {
      ledger.push(url);
      const events = ["/v1/sealed/3", "/v1/cards/4/listings/ebay", "/v1/cards/0000", "/v1/cards",
        "/v1/cards/51/population", "/v1/cards/53/prices/history", "/v1/cards/51", "/v1/cards/52",
        ...Array.from({length: 7}, (_, n) => "/v1/cards/" + (53 + n))];
      return Response.json(events.map(endpoint => ({endpoint})));
    }
    throw Error("Unexpected query");
  });
  const run = async (secret = "cron-test") => {
    const res = {setHeader(){},status(code) { this.statusCode = code; return this; },json(body) { this.body = body; }};
    await portfolioService({method:"GET",headers:{authorization:"Bearer " + secret},query:{surface:"portfolio-sync"}},res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.failed, 0);
    return res.body.coverage;
  };
  assert.equal(await run("manual-test"), undefined);
  assert.equal(await run(), undefined);
  assert.equal(leases, 0);
  used = 1200;
  assert.deepEqual(await run(), {day, attempted: 8, complete: 7, pages: 16});
  assert.equal(ledger[0].searchParams.get("select"), "endpoint");
  assert.equal(ledger[0].searchParams.get("limit"), "1000");
  assert.equal(claimed.length, 16);
  assert.equal(calls.length, 16);
  assert(calls.every(url => /^\/v1\/cards\/5[1-8]\/listings\/ebay$/.test(url.pathname) &&
    !url.searchParams.has("grader") && !url.searchParams.has("graded") && url.searchParams.get("limit") === "20"));
  assert.equal(await run(), undefined, "A retry must not spend a second daily batch");
  const nextDay = () => {
    for (const value of saved.values()) {
      if (value.body.day) value.body.day = "2020-01-01";
      if (value.body.day || value.body.allGrades && value.body.hasMore) {
        value.expires = 0;
        value.body.checkedDay = value.body.correctionsCheckedDay = "2020-01-01";
      }
    }
  };
  nextDay();
  const continued = await run();
  assert.equal(continued.attempted, 8);
  assert.equal(continued.complete, 7);
  assert.equal(calls[16].pathname, "/v1/cards/59/listings/ebay", "Rotation must include products outside batch one");
  assert.equal(calls[18].searchParams.get("cursor"), "next", "A day boundary must not starve historical pages");
  assert.equal(calls.length, 20, "Completed fresh cards cost nothing");
  nextDay();
  halted = true;
  assert.deepEqual(await run(), {interrupted: true});
  assert.equal(calls.length, 21, "Throttling must not trigger retries");
});
