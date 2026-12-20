import test from "node:test";
import assert from "node:assert/strict";
import archive from "../api/market-sales.js";
import { cacheKey, responseCache } from "../lib/response-cache.js";
import { chartHistory, combineTrends } from "../lib/trend-cache.js";
import { identifyTrend, normalizeTrend, trendTarget, trendProjection } from "../lib/trend-source.js";
import { matchedRawStart, matchedTrend, trendLabel, validTrendLabel, matchingMarketSales } from "../lib/market-sales.js";

const context = { name:"Umbreon VMAX", set:"Evolving Skies", number:"215/203", language:"en", grade:"10",
  gradingCompany:"PSA", gradeQualifier:"", variant:"Holofoil", finish:"holofoil", promoType:"none",
  edition:"unlimited", identityStatus:"exact", cardState:"graded" };
const method = "median of verified sales in the shortest window holding three or more";
const row = { date:"2022-05-22", price_usd:100, low_usd:50, high_usd:105, window_days:90, sales:5, basis:"median" };
const latest = { ...row, date:"2023-01-01", price_usd:69, window_days:1095, sales:1, basis:"last" };
const data = { currency:"USD", method, pokeinvest_id:"pi_12345", tcgplayer_id:"246723",
  name:"Umbreon VMAX #215", set_name:"Pokemon Evolving Skies", grades:{
    "PSA 10":[row, latest], RAW:[row], "CGC 10":[row], "CGC Pristine 10":[latest], "BGS Black Label 10":[latest] } };
const { target, body } = normalizeTrend(data);

test("SKU, set, card, language, finish and edition must agree before selecting any grade", () => {
  assert.equal(target.key, "market-trends:v1:english/evolving-skies/215/holo");
  for (const k of ["t246723","m574273","d.en.swsh7-215"])
    assert.equal(trendTarget(k, "unlimited-holo")?.key, target.key);
  for (const bad of ["first-edition-holo","shadowless-holo","unlimited-reverse-holo","holofoil","../","x"])
    assert.equal(trendTarget("t246723", bad), null);
  for (const change of [{name:"Umbreon V #215"},{set_name:"Pokemon Japanese Evolving Skies"},{name:"Umbreon VMAX #218"},
    {tcgplayer_id:"42360"},{tcgplayer_id:246723},{currency:"EUR"},{name:"Umbreon VMAX [Reverse Holo] #215"},
    {name:"Umbreon VMAX [Staff] #215"},{name:"Umbreon VMAX [1st Edition] #215"},{pokeinvest_id:"pi_1?"}])
    assert.equal(identifyTrend({...data,...change}),null);
  const base = { ...data, tcgplayer_id:"106999", set_name:"Pokemon Base Set" };
  for (const [tag,finish] of [["","unlimited-holo"],[" [1st Edition]","first-edition-holo"],[" [Shadowless]","shadowless-holo"]])
    assert.equal(identifyTrend({...base,name:"Charizard"+tag+" #4"}).variant,finish);
  const jp = {...data, tcgplayer_id:"608118", name:"Charizard #92", set_name:"Pokemon Japanese Intense Fight in the Destroyed Sky"};
  assert.equal(identifyTrend(jp),null);
  assert.equal(identifyTrend({...jp,name:"Charizard [1st Edition] #92"}).variant,"first-edition-holo");
  assert.equal(identifyTrend({...base,tcgplayer_id:"42360",name:"Blastoise [1st Edition] #2"}), null);
});

test("invalid price windows and pre-release values are excluded, and duplicate dates fail closed", () => {
  const invalid = [{date:"2022-02-30"},{date:"2029-08-01"},{price_usd:0},{low_usd:0},{sales:0},
    {sales:2},{price_usd:100.005},{price_usd:110},{basis:"average"},{basis:"last"},{window_days:42}];
  for (const bad of invalid) assert.equal(normalizeTrend({...data,grades:{RAW:[{...row,...bad}]}}, Date.parse("2025-01-01")),null);
  assert.equal(normalizeTrend({...data,grades:{RAW:[row,row]}}),null);
  assert.equal(normalizeTrend({...data,grades:{RAW:[latest,row]}}),null);
  assert.equal(normalizeTrend({...data, method:"list price"}),null);
  assert.equal(normalizeTrend({...data, name:"Mew ex #151", set_name:"Pokemon Scarlet & Violet 151",
    tcgplayer_id:"516566",grades:{RAW:[row]}}),null);
});

test("grade labels isolate comparisons, an unsupported exact grade never silently becomes raw or a different grader", () => {
  for (const [company,label,want] of [["CGC","Pristine","CGC Pristine 10"],["TAG","Pristine","TAG Pristine 10"],
    ["BGS","Black Label","BGS Black Label 10"],["CGC","","CGC 10"],["PSA","OC",null],["CGC","Perfect",null],
    ["BGS",null,null],["PSA",null,null],["ACE","","ACE 10"],["SGC","","SGC 10"],["BGS","Pristine",null]])
    assert.equal(trendLabel({ ...context, gradingCompany:company, gradeQualifier:label }),want);
  assert.equal(trendLabel({ gradingCompany:"BGS", grade:"10", cardState:"graded" }),null);
  assert.equal(trendLabel({ ...context, cardState:"raw" }),"RAW");
  for (const label of ["PSA 0","CGC 9/10","PSA 9.5","__proto__","PSA 10 OC",["PSA 10"],"BGS 10 Black"])
    assert.equal(validTrendLabel(label),false);
  const view = trendProjection(target,body,"PSA 10");
  assert.deepEqual(view.points,[["2022-05-22",10000,5,90,"median"],["2023-01-01",6900,1,1095,"last"]]);
  assert.equal(view.credit, "Prices by PokeInvest");
  assert.equal(view.series, undefined);
  assert.deepEqual(matchedTrend(context,view,"PSA 10").points.map(p => p.amount),[100,69]);
  assert.equal(matchedTrend(context,view,"CGC 10"),null);
  assert.deepEqual(trendProjection(target,body,"PSA 9").points,[]);
  assert.equal(trendProjection(target,{...body,key:"other"},"PSA 10"),null);
  assert.deepEqual(matchingMarketSales(context,[view,body]),[]);
  for (const patch of [{name:"Umbreon"},{set:"Team Rocket"},{number:"215/204"},{catalogMatchPending:true},
    {language:"ja"},{edition:"first_edition"},{finish:"non_holo"},{variant:"Staff"},{identityStatus:"unknown"}])
    assert.equal(matchedTrend({...context,...patch},view,"PSA 10"),null);
  assert.equal(matchedTrend(context,{...view,points:[view.points[0],view.points[0]]},"PSA 10"),null);
});

test("cache-only GET validates parameters, projects only the requested series and never calls a provider", async t => {
  const read = t.mock.method(responseCache,"read", async ([key]) => new Map([[key,{body}]]));
  const network = t.mock.method(globalThis,"fetch",async()=>{throw new Error("No upstream expected");});
  const query = { trend:"t246723",print:"unlimited-holo",track:"CGC Pristine 10" };
  const invoke = async args => {
    const res={ setHeader(){}, status(code){this.code=code;return this;},json(value){this.result=value;} };
    await archive({ method:"GET",query:args,headers:{} },res);
    return res;
  };
  for (const args of [{trend:["t246723"]},{guide:"t246723"},{track:"BGS 11"},{track:"__proto__"},{trend:"../market"}])
    assert.equal((await invoke({...query,...args})).code,400);
  assert.equal((await invoke({...query,print:"shadowless-holo"})).code,404);
  assert.equal(read.mock.callCount(),0);
  const answer = await invoke(query);
  assert.equal(answer.code,200);
  assert.equal(answer.result.track,query.track);
  const raw = answer.result.raw;
  assert.equal(matchedRawStart(context,raw),"2021-08-31");
  assert.equal(matchedRawStart({...context,number:"215/204"},raw),null);
  assert.equal(matchedRawStart({...context,edition:"first_edition"},raw),null);
  for (const bad of [{variant:"reverse-holo"},{first:"2022-02-30"},{first:"2027-01-01"},
    {product:{...raw.product,variant:"shadowless-holo"}}])
    assert.equal(matchedRawStart(context,{...raw,...bad}),null);
  assert.deepEqual(answer.result.points,[body.series["PSA 10"][1]]);
  read.mock.mockImplementation(async()=>new Map());
  const miss = await invoke(query);
  assert.equal(miss.code,404);
  assert.deepEqual(miss.result.raw,raw);
  assert.equal((await invoke({...query,print:"shadowless-holo"})).result.raw,undefined);
  assert.equal(network.mock.callCount(),0);
});

test("a refresh cannot shorten the previous date range or cross identifiers", () => {
  const update = { ...body, series:{ "PSA 10":[["2023-01-01",7000,1,1095,"last"]] } };
  const combined = combineTrends(body,update);
  assert.equal(combined.series["PSA 10"][0][0],"2022-05-22");
  assert.equal(combined.series["PSA 10"][1][1],7000);
  assert.deepEqual(combined.series.RAW,body.series.RAW);
  const revised = normalizeTrend({...data,grades:{"PSA 10":[{...row,price_usd:87},
    {...row,date:"2022-08-17"},{...latest,date:"2023-03-01"}]}}).body;
  const sparse = combineTrends(combined,revised);
  assert.deepEqual(sparse.series["PSA 10"].map(p=>p.slice(0,2)),[
    ["2022-05-22",8700],["2022-08-17",10000],["2023-01-01",7000],["2023-03-01",6900],
  ]);
  assert.deepEqual(combineTrends(sparse,revised),sparse);
  assert.deepEqual(sparse.series["CGC 10"],body.series["CGC 10"]);
  assert.equal(combined.series["PSA 10"].length,2);
  const overLimit = Array.from({length:4001},(_,i)=>[String(i),1]);
  assert.equal(combineTrends(combined,{...revised,series:{"PSA 10":overLimit}}),null);
  assert.equal(combineTrends(body,{...update,id:"pi_9"}),null);
  assert.equal(combineTrends(body,{...update,key:"another"}),null);
});

// Minimal fake of the existing conditional Supabase lease, no keys or remote calls.
function memoryCache() {
  const records = new Map();
  return {
    records,
    auth:{getUser:async token => token === "valid" ? {data:{user:{id:"account"}}} : {error:"denied"}},
    rpc(name,{p_key:key,p_token:token}) {
      assert.equal(name,"claim_provider_cache");
      return { abortSignal() {
        const row = records.get(key) || {cache_key:key,body:{},expires_at:new Date(0).toISOString()};
        if (row.refresh_token || Date.parse(row.expires_at) > Date.now()) return {data:false};
        records.set(key, {...row,refresh_token:token});
        return {data:true};
      }};
    },
    from(name) {
      assert.equal(name,"provider_response_cache");
      const where = {};
      let fields;
      return {
        update(patch) { fields = patch; return this; },
        select() {return this;},
        eq(field,value) {where[field]=value;return this;},
        in(field,hashes) {assert.equal(field,"cache_key");where.hashes=hashes;return this;},
        abortSignal() {return where.hashes ? {data:where.hashes.map(key => records.get(key)).filter(Boolean)} : this;},
        maybeSingle() {
          const row=records.get(where.cache_key);
          if (!where.refresh_token || row?.refresh_token !== where.refresh_token) return {data:null};
          records.set(where.cache_key,{...row,...fields});
          return {data:{cache_key:where.cache_key}};
        },
      };
    },
  };
}

test("signed-in discovery coalesces visits and uses a public numeric lookup once for every grade", async () => {
  const db=memoryCache(), seen=[];
  const request=async (url,options) => {
    seen.push([url,options]);
    return Response.json(data);
  };
  for (const token of [undefined,"","Bearer invalid","Bearer invalid?key=1"])
    assert.equal(await chartHistory(target,"PSA 10",token,db,request),null);
  assert.equal(seen.length,0);
  const answers=await Promise.all(Array.from({length:6},()=>chartHistory(target,"PSA 10","Bearer valid",db,request)));
  assert.equal(answers.filter(Boolean).length,1);
  assert.deepEqual((await chartHistory(target,"RAW","Bearer valid",db,request)).points,body.series.RAW);
  assert.deepEqual((await chartHistory(target,"CGC 10",undefined,db,request)).points,body.series["CGC 10"]);
  assert.equal(seen.length,1);
  const [[url,options]]=seen;
  assert.equal(url,"https://www.pokeinvest.io/api/price-history/246723");
  assert.deepEqual(options.headers,{Accept:"application/json"});
  assert.equal(options.redirect,"error");
  assert.equal(options.credentials,"omit");
});

test("depleted quota, 429, broken ledger and refused leases fail closed, and failures preserve stale values", async () => {
  const db=memoryCache(), hash=await cacheKey("market-trends:public-rest:rolling:v1");
  const past = new Date(0).toISOString();
  const row = {cache_key:hash,expires_at:past};
  let count=0;
  const request = async () => { count++;return Response.json({error:"blocked"},{status:429}); };
  for (const value of [{calls:Array.from({length:32},(_,i)=>[Date.now(),String(i+1)])},{calls:"bad"},{calls:[[Date.now(),target.sku]]}]) {
    db.records.set(hash,{...row,body:value});
    db.records.delete(await cacheKey(target.key));
    assert.equal(await chartHistory(target,"PSA 10","Bearer valid",db,request),undefined);
  }
  assert.equal(count,0);
  db.records.clear();
  db.records.set(await cacheKey(target.key),{cache_key:await cacheKey(target.key),body,expires_at:past});
  assert.deepEqual((await chartHistory(target,"PSA 10","Bearer valid",db,request)).points,body.series["PSA 10"]);
  assert.ok(Date.parse(db.records.get(hash).expires_at)>Date.now());
  assert.equal(count,1);
  const blastoise=trendTarget("t42360","unlimited-holo");
  assert.equal(await chartHistory(blastoise,"PSA 8","Bearer valid",db,request),undefined);
  // A closed provider budget cannot hide the local auction or unlock a second request.
  const archived=await chartHistory(blastoise,"PSA 9","Bearer valid",db,request);
  assert.deepEqual(archived.early.rows,[["2017-03-28",6156,1]]);
  assert.deepEqual(archived.points,[]);
  assert.equal(archived.stale,true);
  assert.equal(count,1);
});

test("negative, stale, cross-edition and oversized upstream responses cannot erase a saved grade", async () => {
  const hash=await cacheKey(target.key);
  const verify=async response=>{
    const db=memoryCache();
    db.records.set(hash,{cache_key:hash,body,expires_at:new Date(0).toISOString()});
    const result=await chartHistory(target,"PSA 10","Bearer valid",db,async()=>response);
    assert.deepEqual(result.points,body.series["PSA 10"]);
    assert.deepEqual(db.records.get(hash).body,body);
  };
  await verify(Response.json({...data, name:"Umbreon VMAX [1st Edition] #215"}));
  await verify(Response.json({...data, grades:{}}));
  await verify(Response.json(null,{status:404}));
  await verify(Response.json(data,{headers:{"content-length":"5000000"}}));
  await verify(new Response("<html>"));
});

test("reviewed partner and set aliases cannot transfer between products",()=>{
  const trainer={tcgplayer_id:"86073",pokeinvest_id:"pi_49058",currency:"USD",set_name:"Pokemon Team Rocket",
    name:"Here Comes Team Rocket [1st Edition] #15"};
  assert.equal(identifyTrend(trainer).variant,"first-edition-holo");
  assert.equal(identifyTrend({...trainer,name:"Here Comes Team Rocket [1st Edition] #16"}),null);
  for (const card of [
    {tcgplayer_id:"194955",pokeinvest_id:"pi_51573",name:"Psyduck & Slowpoke GX #218",set_name:"Pokemon Unified Minds"},
    {tcgplayer_id:"89611",pokeinvest_id:"pi_48928",name:"Suicune EX #94",set_name:"Pokemon Team Magma & Team Aqua"},
  ]) {
    const quote={...card,currency:"USD"};
    assert.equal(identifyTrend(quote).variant,"holo");
    for (const changed of [{pokeinvest_id:"pi_1"}, {tcgplayer_id:"246723"}, {set_name:"Pokemon Fossil"},
        {name:quote.name.replace(/\d+$/,"7")}, {name:quote.name.replace(" #"," [1st Edition] #")}])
      assert.equal(identifyTrend({...quote,...changed}),null);
  }
});

test("local catalog titles can open historical prices for the same printing", () => {
  for (const [id,name,set,number] of [
    ["ex15-8","Ninetales δ","Dragon Frontiers","8/101"],
    ["ex15-8","Ninetales","Dragon Frontiers","8/101"],
    ["swsh12.5gg-GG38","Suicune V","Crown Zenith Galarian Gallery","GG38/GG70"],
    ["swsh2-189","Boss's Orders (Giovanni)","Rebel Clash","189/192"],
    ["dp6-144","Mewtwo","Legends Awakened","144/146"],
    ["dp7-96","Dusknoir","Stormfront","96/100"],
    ["xy1-1","Venusaur EX","XY","1/146"],
    ["hgss1-9","Quagsire","HeartGold SoulSilver","9/123"],
    ["ex11-113","Metagross Star","Delta Species","113/113"],
    ["sm1-15","Lurantis GX","Sun & Moon","15/149"],
  ]) {
    const target = trendTarget("d.en." + id,"unlimited-holo");
    const card = { ...context, name, set, number, canonicalId:"tcgdex:en:" + id };
    const data = { id:"pi_1111", key:target.key, series:{ "PSA 10":[["2024-03-31",12500,1,1095,"last"]] } };
    const projection = trendProjection(target,data,"PSA 10");
    const guide = { product:target.product, variant:target.variant, first:"2023-01-08" };
    assert.equal(matchedTrend(card,projection,"PSA 10")?.points[0]?.amount,125,id);
    assert.equal(matchedRawStart(card,guide),guide.first,id);
    for (const mismatch of [{ name:"Different " + name },{number:number.split("/")[0] + "/999"},
        { language:"ja" },{ edition:"first_edition" },{ set:"Base Set" },{ finish:"reverse_holofoil" }]) {
      assert.equal(matchedTrend({ ...card,...mismatch },projection,"PSA 10"),null,id);
      assert.equal(matchedRawStart({ ...card,...mismatch },guide),null,id);
    }
  }
});

test("an omitted symbol or suffix requires corroboration", () => {
  for (const [id,name,set,number,alias] of [
    ["ex15-8","Ninetales","Dragon Frontiers","8","ex15-8"],
    ["ex15-8","Ninetales","Dragon Frontiers","8/101","ex13-8"],
    ["ex15-8","Ninetales","Dragon Frontiers","8/101","ex15-7"],
    ["swsh12.5gg-GG38","Suicune V","Crown Zenith Galarian Gallery","GG38/GG70","swsh12.5-38"],
    ["swsh12.5gg-GG38","Suicune V","Crown Zenith Galarian Gallery","38/70","swsh12.5gg-GG38"],
    ["dp6-144","Mewtwo","Legends Awakened","144/146","dp6-143"],
    ["xy1-1","Venusaur","XY","1/146","xy1-1"],
    ["ex11-113","Metagross","Delta Species","113/113","ex11-113"],
    ["sm1-15","Lurantis EX","Sun & Moon","15/149","sm1-15"],
  ]) {
    const target = trendTarget("d.en." + id,"unlimited-holo");
    const card = { ...context, name, set, number, canonicalId:"tcgdex:en:" + alias };
    assert.equal(matchedRawStart(card,{ product:target.product,variant:target.variant,first:"2023-01-08" }),null,id);
  }
});
