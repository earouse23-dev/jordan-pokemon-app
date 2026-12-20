import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import archive from "../api/market-sales.js";
import { readGuideHistory, guideTrend } from "../lib/guide-history.js";
import { editionGuideHistory, matchedRawStart, matchedGuideTracks, marketReferenceKey, matchingReferences } from "../lib/market-sales.js";
import { cardProduct, publicCardHistory, rawHistoryStart } from "../lib/cardcorpus-guide.js";

const guide = (days, series, currency = "EUR") => ({asOf:"2026-12-16T01:02:00Z",currency,
  trendHistory:gzipSync(JSON.stringify([days,series])).toString("base64")});
const dates = ["2026-11-01","2026-12-01","2026-12-10"];
const now = Date.parse("2026-12-16T14:30:00Z");
const blastoise = {identityStatus:"exact",language:"en",set:"Base Set",name:"Blastoise",number:"2/102",
  edition:"unlimited",variant:"Holofoil",finish:"holofoil",promoType:"none"};
const data = {set:"english/base-set",card:"2",through:dates.at(-1),days:dates,currency:{tcgplayer:"USD",cardmarket:"EUR"},
  copies:{"first-edition-holo":{tcgplayer:[100,null,110]}, "unlimited-holo":{tcgplayer:[20,null,16],cardmarket:[15,17,19]},
    "shadowless-holo":{tcgplayer:[70,72,null]}},unknown:"ignore"};

test("compressed tracks keep the two Cardmarket variants separate and the current feed wins", async t=>{
  t.mock.method(Date,"now",()=>now);
  const stored = await readGuideHistory(guide(dates,{"65":[[100,null,320],[260,280,450]]}));
  assert.deepEqual(guideTrend(stored,65,false).map(v=>v.amount),[1,3.2]);
  const update = {asOf:"2026-12-10T13:45:00Z",prices:{"trend-holo":9.75}};
  assert.deepEqual(guideTrend(stored,65,true,update).map(v=>v.amount),[2.6,2.8,9.75]);
  assert.deepEqual(guideTrend(stored,65,false,update).map(v=>v.amount),[1]);
  assert.deepEqual(guideTrend(stored,999,false),[]);
  assert.deepEqual(guideTrend(stored,65,false,{asOf:"2030-01-01",prices:{trend:900}}).map(v=>v.amount),[1,3.2]);
});

test("invalid guide dates, bad price arrays and corrupt compressed data fail closed", async()=>{
  for (const input of [guide(dates,{},"USD"),guide(dates.slice().reverse(),{}),guide(["2026-04-31"],{}),
      guide(["2026-12-17"],{}),{...guide(dates,{}),trendHistory:"!!!"},{currency:"EUR"}])
    assert.equal(await readGuideHistory(input),null);
  for (const amounts of [[100,200],[100,0,null],["100",1,1],[2.5,null,1],[100,Number.MAX_SAFE_INTEGER,100]])
    assert.deepEqual(guideTrend(await readGuideHistory(guide(dates,{"65":[amounts,[]]})),65,false),[]);
});

test("the catalog uses its own product IDs, keeps copies separate and refuses arbitrary URLs",()=>{
  const t = cardProduct("t246723"), m = cardProduct("m574273");
  assert.deepEqual(t,m);
  assert.deepEqual(cardProduct("d.en.swsh7-215"), t);
  assert.notDeepEqual(cardProduct("d.ja.swsh7-215"), t);
  assert.equal(cardProduct("d.en.unknown-215"), null);
  assert.equal(cardProduct("d.en.swsh7-215/../"), null);
  assert.equal(cardProduct("d.en.swsh7-215?token=test"), null);
  assert.equal(t.set,"english/evolving-skies");
  assert.equal(t.number,"215/203");
  assert.equal(cardProduct("t570557").language,"ja");
  assert.equal(cardProduct("t42360").variant,"unlimited-holo");
  for(const bad of ["t0123","t0","t-5","m123?url=x","__proto__","//example.org","t12345678901","t/2",null])
    assert.equal(cardProduct(bad),null);
});

test("public history coalesces reads, ignores caller credentials, and preserves old values on failure", async t=>{
  let time = now;
  t.mock.method(Date,"now",()=>time);
  const fetch = t.mock.method(globalThis,"fetch",async (url,init)=>{
    assert.equal(url,"https://prices.cardcorpus.com/history/english/base-set/2.json");
    assert.equal(init.credentials,"omit");
    assert.equal(init.redirect,"error");
    assert.deepEqual(init.headers,{Accept:"application/json"});
    return Response.json(data);
  });
  const [a,b] = await Promise.all([publicCardHistory("t42360"),publicCardHistory("t42360")]);
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(a.status,200);
  assert.deepEqual(a,b);
  assert.deepEqual(Object.keys(a.body.copies),["unlimited-holo"]);
  assert.equal(a.body.unknown,undefined);
  time += 86399000;
  assert.deepEqual(await publicCardHistory("t42360"),a);
  assert.equal(fetch.mock.callCount(),1);
  time += 1000;
  fetch.mock.mockImplementation(()=>Promise.resolve(Response.json({...data,card:"4"})));
  const cached = await publicCardHistory("t42360");
  assert.equal(cached.stale,true);
  assert.deepEqual(cached.body,a.body);
  assert.equal(fetch.mock.callCount(),2);
  const invoke = async query=>{
    const res={setHeader(){},status(n){this.code=n;return this;},json(body){this.body=body;}};
    await archive({method:"GET",query,headers:{authorization:"private"}},res);
    return res;
  };
  for (const query of [{guide:"../bad"},{guide:"t002"},{guide:"t42360",keys:"en.2.psa.9"},{guide:["t123"]}])
    assert.equal((await invoke(query)).code,400);
  assert.equal((await invoke({guide:"t9999999999"})).code,404);
  assert.equal(fetch.mock.callCount(),2);
  const partial = await invoke({guide:"t106997"});
  assert.equal(partial.code,200);
  assert.equal(partial.body.archive.only,true);
  const [early] = matchedGuideTracks(blastoise,partial.body,time);
  assert.equal(early.points.length,12);
  assert.equal(early.points[0].amount,165.65);
  assert.equal(early.points[1].amount,137.63);
  for (const edition of ["first_edition","shadowless","unconfirmed"])
    assert.deepEqual(matchedGuideTracks({...blastoise,edition},partial.body,time),[]);
  assert.equal(fetch.mock.callCount(),3);
  const fallback = await invoke({guide:"d.en.neo2-1"});
  assert.equal(fallback.code,200);
  assert.equal(fallback.body.archive.only,true);
  assert.deepEqual(fallback.body.copies,{});
  assert.equal(fallback.body.editionGuide.snapshots.values[0][1],12877);
  assert.equal((await invoke({guide:"d.en.base3-4"})).code,503);
  assert.equal(fetch.mock.callCount(),5);
});

test("a product with multiple copies can never price a different printing or incompatible language",()=>{
  const guide = {product:cardProduct("t106997"),copies:data.copies,days:dates};
  assert.deepEqual(matchedGuideTracks(blastoise,guide,now).map(s=>[s.currency,s.points.map(p=>p.amount)]),
    [["USD",[20,16]],["EUR",[15,17,19]]]);
  assert.deepEqual(matchedGuideTracks({...blastoise,edition:"shadowless"},guide,now)[0].points.map(p=>p.amount),[70,72]);
  assert.deepEqual(matchedGuideTracks({...blastoise,edition:"first_edition"},guide,now)[0].points.map(p=>p.amount),[100,110]);
  const limited = {...guide,product:cardProduct("t42360")};
  assert.deepEqual(matchedGuideTracks({...blastoise,edition:"first_edition"},limited,now),[]);
  for (const patch of [{name:"Dark Blastoise"},{set:"Base Set 2"},{language:"ja"},{number:"2/130"},{number:"20"},
    {finish:"reverse_holofoil"},{variant:"Staff stamp"},{edition:"unknown"},{identityStatus:"unconfirmed"},{promoType:"promo"}])
    assert.deepEqual(matchedGuideTracks({...blastoise,...patch},guide,now),[]);
});

test("the Japanese store key and original-language title must agree, even on the same number",()=>{
  const card={...blastoise,canonicalId:"tcgdex:ja:M4-120",cardState:"graded",grader:"PSA",grade:"10",qualifier:"",
    name:"メガゲッコウガex",set:"ニンジャスピナー",language:"ja",number:"120/083"};
  const row={source:"tokyo",code:"M4",name:card.name,number:"120",language:"ja",currency:"JPY",
    points:[["2026-12-16",39800]],asOf:"2026-12-16",buyback:28000};
  assert.equal(marketReferenceKey(card),"tokyo.m4.120");
  assert.equal(matchingReferences(card,[row],now)[0].points[0].amount,39800);
  for (const patch of [{set:"Abyss Eye"},{canonicalId:"tcgdex:ja:M5-120"},{name:"ゲッコウガex"},{language:"en"},
    {number:"120/081"},{variant:"Stamped Holofoil"},{finish:"reverse_holofoil"}])
    assert.deepEqual(matchingReferences({...card,...patch},[row],now),[]);
});

test("the May 2021 quote belongs only to its exact ungraded printing and market date", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("offline"); });
  const {body} = await publicCardHistory("t42360");
  const [usd] = matchedGuideTracks(blastoise,body,now);
  assert.deepEqual(usd.points[0],{recordedAt:"2021-05-21",amount:165.65,currency:"USD",snapshot:true});
  assert.equal(usd.points[1].recordedAt,"2021-08-31");
  assert.equal(usd.snapshotCount,12);
  for (const edition of ["first_edition","shadowless","unconfirmed"]) {
    assert.ok(!matchedGuideTracks({...blastoise,edition},body,now).some(s => s.snapshotCount));
  }
  for (const bad of ["2021-05-22","2021-08-30","2021-09-03"]) {
    const altered = structuredClone(body);
    altered.copies["unlimited-holo"].snapshots = [[bad,99999]];
    assert.ok(!matchedGuideTracks(blastoise,altered,now).some(s=>s.snapshotCount));
  }
});

test("the reviewed Umbreon archive works offline and does not duplicate, backdate or replace modern quotes", async t=>{
  let time = now;
  t.mock.method(Date,"now",()=>time);
  const product = cardProduct("t246723");
  const selection = {...blastoise,set:"Evolving Skies",name:"Umbreon VMAX",number:"215/203"};
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new TypeError("offline"); });
  const offline = await publicCardHistory("d.en.swsh7-215");
  assert.equal(offline.status,200);
  assert.equal(offline.body.archive.only,true);
  assert.ok(offline.stale);
  const [earlier] = matchedGuideTracks(selection,offline.body,time);
  assert.equal(earlier.points[0].recordedAt,"2021-08-31");
  assert.equal(earlier.snapshotCount,11);
  assert.equal(earlier.points[0].amount,195.57);
  assert.equal(earlier.points[10].recordedAt,"2021-09-11");
  assert.equal(earlier.points[11].recordedAt,"2022-11-12");
  assert.equal(earlier.archiveCount+earlier.snapshotCount,earlier.points.length);
  assert.equal(earlier.currency,"USD");
  assert.ok(earlier.points.every(p=> (p.snapshot || p.archive) && p.amount>0 && p.recordedAt<="2024-09-24"));
  assert.ok(earlier.points.some(p=>p.recordedAt>"2024-02-08"));
  assert.equal((await publicCardHistory("t246723")),offline);
  time+=301_000;
  fetch.mock.mockImplementation(async () => Response.json({
    set:product.set, card:product.card, through:"2026-12-15", currency:data.currency,
    days:["2024-02-08","2024-02-09","2026-12-15"],
    copies:{holo:{tcgplayer:[700,null,1400],cardmarket:[651,null,1200]}},
  }));
  const {body} = await publicCardHistory("t246723");
  assert.equal(body.archive.only,false);
  const [usd,eur]=matchedGuideTracks(selection,body,time);
  assert.equal(usd.archiveCount,130);
  assert.equal(usd.points.length,143);
  assert.equal(usd.points.at(-2).amount,700);
  assert.deepEqual(usd.points.slice(141).map(p=>p.recordedAt),["2024-02-08","2026-12-15"]);
  assert.equal(usd.points.at(-1).amount,1400);
  assert.equal(earlier.points[11].amount,body.copies.holo.averages[0][1]/100);
  assert.equal(earlier.points[0].recordedAt,usd.points[0].recordedAt);
  assert.equal(earlier.points.length,new Set(earlier.points.map(p=>p.recordedAt)).size);
  assert.equal(eur.points.length,2);
  assert.ok(!eur.archiveCount);
  assert.equal(fetch.mock.callCount(),2);
  for(const patch of [{edition:"first_edition"},{edition:"unconfirmed"},{variant:"Staff stamp"},
    {finish:"reverse_holofoil"},{language:"ja"},{name:"Umbreon V"},{number:"215/204"}])
    assert.deepEqual(matchedGuideTracks({...selection,...patch},body,time),[]);
  for (const bad of [["2022-11-10",5],["2023-02-29",100],["2030-02-19",31],["2023-02-19",0],["2023-02-19",1.1]]) {
    const copy = structuredClone(body);
    copy.copies.holo.averages=[bad];
    const tracks=matchedGuideTracks(selection,copy,time);
    assert.equal(tracks[0].snapshotCount,11);
    assert.deepEqual(tracks[0].points.slice(11).map(p=>p.amount),[700,1400]);
    copy.copies.holo.snapshots=[bad];
    const [safe]=matchedGuideTracks(selection,copy,time);
    assert.deepEqual(safe.points.map(p=>p.amount),[700,1400]);
    assert.deepEqual(tracks[1],eur);
  }
  time+=86_401_000;
  fetch.mock.mockImplementation(async()=>new Response(null,{status:404}));
  const kept=await publicCardHistory("t246723");
  assert.deepEqual(kept.body,body);
  assert.ok(kept.stale);
});

test("numbered 25th anniversary raw charts separate confetti, plain, metal and classic reprints", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(null,{status:404}));
  const card = {...blastoise,name:"Pikachu",number:"25/25",set:"McDonald's Collection 2021",year:2021};
  const item = "d.en.2021swsh-25";
  const {body} = await publicCardHistory(item);
  const selection = {...card,finish:"non_holo",variant:"Normal"};
  for (const [context,variant,day] of [[card,"confetti-holo","2022-12-10"],[selection,"non-holo","2022-12-07"]]) {
    const stamp = variant + "-25th-anniversary-stamp";
    const start = rawHistoryStart(item,stamp);
    assert.equal(start.first,day);
    assert.equal(start.variant,stamp);
    const [track] = matchedGuideTracks(context,body,now);
    assert.equal(track.points[0].recordedAt, day);
    assert.equal(track.points[0].amount,body.copies[stamp].averages[0][1]/100);
  }
  assert.equal(rawHistoryStart(item,"holo"),undefined);
  for (const n of [4,5,15,16])
    assert.equal(rawHistoryStart("d.en.2021swsh-"+n,"non-holo-25th-anniversary-stamp"),undefined);
  const {body:cel} = await publicCardHistory("d.en.cel25-25");
  const mew = {...card,set:"Celebrations",name:"Mew",number:"025/025"};
  assert.equal(matchedGuideTracks(mew,cel,now)[0].points[0].recordedAt,"2022-11-12");
  for (const context of [card,{...mew,number:"25/102"},{...mew,variant:"Metal Holofoil"},{...mew,year:2022},
    {...mew,set:"Celebrations Classic Collection"},{...mew,edition:"first_edition"},{...mew,language:"ja"},
    {...mew,variant:"Reverse Holofoil"},{...mew,variant:"Holofoil · Staff"}])
    assert.deepEqual(matchedGuideTracks(context,cel,now),[]);
});

test("ungraded SKU guides never change a finish chart, the start date or EUR", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("offline"); });
  const {body} = await publicCardHistory("t246906");
  const card = {...blastoise, name:"Altaria", set:"Evolving Skies", number:"106/203", finish:"non_holo", variant:"non-holo"};
  assert.deepEqual(body.productGuide.values[0],["2021-08-31",24]);
  assert.ok(body.days[0] > "2021-09-11");
  assert.equal(rawHistoryStart("t246906","non-holo").first,"2022-12-06");
  for (const selection of [card,{...card, finish:"reverse_holofoil", variant:"reverse-holo"}]) {
    const [usd] = matchedGuideTracks(selection,body,now);
    assert.equal(usd.productPrices.length,11);
    assert.equal(usd.productPrices[0].amount,0.24);
    assert.equal(usd.snapshotCount,0);
    assert.ok(usd.points.every(p=>p.recordedAt > "2021-09-11"));
    assert.deepEqual(usd.points, matchedGuideTracks(selection,{...body,productGuide:null},now)[0].points);
  }
  const copies = {"non-holo":{cardmarket:[20],tcgplayer:[25]}};
  const current = {...body,days:["2026-12-10"],copies};
  assert.equal(matchedGuideTracks(card,current,now)[1].productPrices,undefined);
  assert.deepEqual(matchedGuideTracks(card,{...current,copies:{"non-holo":{tcgplayer:[null]}}},now),[]);
  for (const patch of [{currency:"EUR"},{unit:"dollars"},{values:[["2021-09-03",10]]},{credit:"other"}])
    assert.equal(matchedGuideTracks(card,{...current,productGuide:{...body.productGuide,...patch}},now)[0].productPrices,undefined);
  for (const patch of [{number:"105/203"},{edition:"first_edition"},{name:"Altaria ex"},{set:"Base Set"}])
    assert.equal(matchedGuideTracks({...card,...patch},body,now).length,0);
});

test("reviewed EX reverse printings expose both market guides and earlier USD dates, without crossing finishes", async t => {
  t.mock.method(Date,"now",()=>now);
  const key = "t83691";
  const product = cardProduct(key);
  assert.deepEqual(product,cardProduct("d.en.ex3-23"));
  assert.deepEqual(product,cardProduct("m275900"));
  const selection = {...blastoise, set:"EX Dragon", name:"Bagon", number:"23/97", finish:"reverse_holofoil", variant:"Reverse Holofoil"};
  const copies = {
    "reverse-holo-wh7-vh0-dux":{tcgplayer:[3.4,3.8], cardmarket:[2.1,null]},
    "non-holo-wh7-vh0-dux":{tcgplayer:[0.18,0.19]},
  };
  t.mock.method(globalThis, "fetch", async () => Response.json({
    set:product.set, card:product.card, currency:data.currency, through:"2026-12-15",
    days:["2024-02-08","2026-12-15"], copies,
  }));
  const {body} = await publicCardHistory(key);
  const [tcg,market] = matchedGuideTracks(selection,body,now);
  assert.equal(tcg.points.length,4);
  assert.equal(tcg.points[0].recordedAt,"2022-12-15");
  assert.deepEqual(tcg.points.slice(-2).map(p=>p.amount),[3.4,3.8]);
  assert.equal(market.currency,"EUR");
  assert.deepEqual(market.points.map(p=>p.amount),[2.1]);
  assert.equal(rawHistoryStart(key,"unlimited-reverse-holo").first,"2022-12-15");
  assert.equal(rawHistoryStart(key,"first-edition-reverse-holo"),undefined);
  const normal = {...selection,finish:"non_holo",variant:"Normal"};
  const [standard] = matchedGuideTracks(normal,body,now);
  assert.equal(standard.points.at(0).recordedAt,"2022-12-01");
  assert.deepEqual(standard.points.slice(-2).map(p=>p.amount),[0.18,0.19]);
  assert.equal(standard.points.filter(p=>p.recordedAt>="2024-02-08").length,2);
  assert.deepEqual(matchedGuideTracks({...normal,variant:"Normal WH7-VH0-DUX"},body,now),[]);
  for (const other of [{edition:"first_edition"},{variant:"Staff"},{finish:"non_holo",variant:"Reverse Holofoil"},
      {number:"23/100"},{set:"EX Emerald"},{language:"ja"}])
    assert.deepEqual(matchedGuideTracks({...selection,...other},body,now),[]);
  // The new generic key must never inherit the old ID's price or archive.
  copies["reverse-holo"] = {tcgplayer:[12,15]};
  const conflict = await publicCardHistory("m275900");
  const [track] = matchedGuideTracks(selection,conflict.body,now);
  assert.deepEqual(track.points.map(p=>p.amount),[12,15]);
});

test("one-product promos with the same catalog finish name retain their own foil treatment", async t => {
  t.mock.method(Date,"now",()=>now);
  t.mock.method(globalThis,"fetch",async () => { throw new TypeError("offline"); });
  for (const [key,match,mismatch] of [["t205465","holo","non-holo"],["t151973","non-holo","holo"],
      ["t86125","holo","reverse-holo"],["t85438","reverse-holo","non-holo"]]) {
    const {body} = await publicCardHistory(key);
    assert.ok(body.copies[match].averages.length);
    assert.ok(!body.copies[mismatch]);
    assert.ok(rawHistoryStart(key,"unlimited-" + match));
    assert.equal(rawHistoryStart(key,"unlimited-" + mismatch),undefined);
  }
});

test("numbered Black Star guides keep a single product, currency and set total", async t => {
  t.mock.method(Date,"now",()=>now);
  const product = cardProduct("t227029");
  const selection = {...blastoise, canonicalId:"tcgdex:en:swshp-SWSH058", name:"Alcremie",
    set:"SWSH Black Star Promos", number:"SWSH058/307", variant:"Cosmos Holofoil · Black Star",
    finish:"cosmos_holofoil", promoType:"black_star"};
  const copies = {"cosmos-holo":{tcgplayer:[1.15,1.61],cardmarket:[0.85,null]}};
  t.mock.method(globalThis,"fetch", async () => Response.json({set:product.set,card:product.card,
    days:["2024-02-08","2026-12-15"],through:"2026-12-15",currency:data.currency,copies}));
  const {body} = await publicCardHistory("t227029");
  const [usd,eur] = matchedGuideTracks(selection,body,now);
  assert.equal(usd.snapshotCount,12);
  assert.deepEqual(usd.points[0],{recordedAt:"2021-05-21",amount:3.17,currency:"USD",snapshot:true});
  assert.equal(usd.points.at(-1).amount,1.61);
  assert.deepEqual(eur.points,[{recordedAt:"2024-02-08",amount:.85,currency:"EUR"}]);
  const preview = rawHistoryStart("d.en.swshp-SWSH058","unlimited-holo");
  assert.equal(matchedRawStart(selection,preview),"2021-05-21");
  for (const change of [{number:"SWSH058/306"},{number:"SWSH058/"},{number:"SWSH058/307/1"},
      {canonicalId:"tcgdex:en:swshp-SWSH059"},{set:"SM Black Star Promos"},{promoType:"staff"},
      {edition:"first_edition"},{variant:"Holofoil"},{variant:"Cosmos Holofoil · Staff"},
      {variant:"Prerelease · Cosmos Holofoil"},{variant:"Jumbo · Cosmos Holofoil"}]) {
    const other = {...selection,...change};
    assert.deepEqual(matchedGuideTracks(other,body,now),[]);
    assert.equal(matchedRawStart(other,preview),null);
  }
  assert.deepEqual(matchedGuideTracks(selection,{...body,printing:undefined},now),[]);
  assert.deepEqual(matchedGuideTracks(selection,{...body,printing:{...body.printing,source:"plain"}},now),[]);
  copies.holo = {tcgplayer:[12,15]};
  const conflict = await publicCardHistory("m516314");
  assert.equal(conflict.body.snapshots,undefined);
  assert.deepEqual(matchedGuideTracks(selection,conflict.body,now),[]);
});

test("reverse snapshots require a checked printing and do not leak to ordinary holos", async t => {
  t.mock.method(Date,"now",()=>now);
  t.mock.method(globalThis,"fetch",async () => { throw new TypeError("offline"); });
  const selection = {...blastoise,set:"Southern Islands",name:"Mew",number:"1/18",
    canonicalId:"tcgdex:en:si1-1",finish:"reverse_holofoil",variant:"Reverse Holofoil"};
  const {body} = await publicCardHistory("t46466");
  const [usd] = matchedGuideTracks(selection,body,now);
  assert.equal(usd.points[0].recordedAt,"2021-05-21");
  assert.equal(usd.points[0].amount,128.42);
  assert.ok(!matchedGuideTracks(selection,{...body,printing:undefined},now).some(t => t.snapshotCount));
  for (const patch of [{finish:"holofoil",variant:"Holofoil"},{variant:"Holofoil"},{number:"1/17"},
      {set:"Base Set"},{variant:"Reverse Holofoil · Promo"}])
    assert.deepEqual(matchedGuideTracks({...selection,...patch},body,now),[]);
  const issued = rawHistoryStart("t247295","unlimited-holo");
  assert.equal(issued.first,"2021-09-04");
  for (const key of ["t110406","t89378"]) {
    const {body} = await publicCardHistory(key);
    const {sets,names,number,set} = body.product;
    const card = {...blastoise,name:names[0],number,set:"McDonald's Collection " + set.slice(-4)};
    assert.notEqual(card.set,sets[0]);
    assert.equal(matchedGuideTracks(card,body,now)[0].points[0].recordedAt,"2021-05-21");
    assert.deepEqual(matchedGuideTracks({...card,set:"McDonald's Collection 2019"},body,now),[]);
  }
});

test("Jungle prices for the combined SKU stay separate from either exact edition", async t => {
  t.mock.method(Date,"now",()=>now);
  const key = "d.en.base2-34", product = cardProduct(key);
  const selected = {...blastoise,canonicalId:"tcgdex:en:base2-34",tcgplayerId:"45137",
    name:"Dodrio",number:"34/64",set:"Jungle",finish:"non_holo",variant:"Normal"};
  const copies = {"first-edition-non-holo":{tcgplayer:[7,8]}, "unlimited-non-holo":{tcgplayer:[2,3]}};
  t.mock.method(globalThis,"fetch",async()=>Response.json({set:product.set,card:product.card,
    currency:data.currency,through:"2026-12-15",days:["2024-02-08","2026-12-15"],copies}));
  const {body} = await publicCardHistory(key);
  const broad = editionGuideHistory(selected,body,now);
  assert.deepEqual(broad[0],{recordedAt:"2021-05-21",amount:.83,currency:"USD",snapshot:true});
  assert.ok(broad.length>12 && broad[12].archive);
  assert.deepEqual(body.days,["2024-02-08","2026-12-15"]);
  assert.deepEqual(body.copies,copies);
  for (const edition of ["unlimited","first_edition"]) {
    const context = {...selected,edition};
    assert.deepEqual(editionGuideHistory(context,body,now),broad);
    const [exact] = matchedGuideTracks(context,body,now);
    assert.deepEqual(exact.points.map(p=>p.amount),edition==="unlimited"?[2,3]:[7,8]);
    assert.equal(rawHistoryStart(key,edition.replace("_","-")+"-non-holo"),undefined);
  }
  for (const bad of [{identityStatus:"uncertain"},{catalogMatchPending:true},{tcgplayerId:false},
      {edition:"shadowless"},{variant:"1st edition normal"},{variant:"normal staff"},{language:"ja"},
      {canonicalId:"tcgdex:en:base3-34"},{set:"Base Set"},{number:"34/65"},{name:"Doduo"},
      {finish:"holofoil",variant:"Holofoil"},{tcgplayerId:"45138"}])
    assert.deepEqual(editionGuideHistory({...selected,...bad},body,now),[]);
  assert.deepEqual(editionGuideHistory(selected,{...body,product:{...product,variant:"unlimited-non-holo"}},now),[]);
});
