import test from "node:test";
import assert from "node:assert/strict";
import { guideChart } from "../lib/price-history.js";
import { inflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { cardProduct, publicCardHistory, rawHistoryStart } from "../lib/cardcorpus-guide.js";
import { fieldSales, editionGuideHistory, guidePrintings, historicalSales, historyWithStudy, matchedGuideTracks,
  matchedRawStart, matchedTrend, productGuideHistory } from "../lib/market-sales.js";
import { trendTarget, trendProjection } from "../lib/trend-source.js";
import eur from "../lib/raw-field-sales.json" with { type:"json" };
import study from "../lib/study-supplement.json" with { type:"json" };
import days from "../lib/archive-days.json" with { type:"json" };
import early from "../lib/raw-2021.json" with { type:"json" };
import daily from "../lib/raw-history.json" with { type:"json" };

const now = Date.parse("2026-12-20T18:00:00Z");
const base = { language:"en", identityStatus:"exact", currency:"USD", promoType:"none", qualifier:"" };
function printing(variant) {
  const non = variant.endsWith("non-holo"), reverse = variant.endsWith("reverse-holo");
  return {
    finish:non ? "non_holo" : reverse ? "reverse_holofoil" : "holofoil",
    variant:non ? "Normal" : reverse ? "Reverse Holofoil" : "Holofoil",
    edition:variant.startsWith("first-") ? "first_edition" : variant.startsWith("shadowless") ? "shadowless" : "unlimited",
  };
}
function label(track) {
  if (track === "RAW") return { cardState:"raw" };
  const parts = track.split(" ");
  return { cardState:"graded", grader:parts[0], grade:parts.at(-1), qualifier:parts.slice(1,-1).join(" ") };
}
function card(sku) {
  const p = cardProduct("t" + sku);
  return { ...base, tcgplayerId:sku, language:p.language, name:p.names[0], set:p.sets[0], number:p.number };
}
const cents = p => [p.recordedAt, Math.round(p.amount * 100)];
const recorded = p => [...cents(p),p.count];
function averages(encoded) {
  const points = [];
  if (!encoded) return points;
  const rows = JSON.parse(inflateSync(Buffer.from(encoded,"base64")));
  let day = Date.parse(daily.start);
  for (let i=0; i<rows.length; i+=2) {
    day += rows[i] * 86400000;
    points.push([new Date(day).toISOString().slice(0,10),rows[i+1]]);
  }
  return points;
}

test("all archived PWCC records survive matching with fees and uncertain editions isolated", () => {
  const counts = {days:0,premium:0,unspecified:0};
  for (const [alias, variants] of Object.entries(study)) {
    for (const [variant,r] of Object.entries(variants)) {
      const ja=alias.startsWith("ja:"), promo=/^(dpp-|swshp-)/.test(alias);
      const id = ja ? null : alias;
      for (const group of Object.keys(counts)) for (const [track,rows] of Object.entries(r[group] || {})) {
        for (const [v,sku] of Object.entries(r.skus || {[variant]:r.sku})) {
          const ctx = { ...base, ...printing(v), ...label(track), tcgplayerId:sku, language:ja?"ja":"en",
            canonicalId:ja?"canonical-test":"tcgdex:en:"+alias, year:r.year, name:r.name, set:r.set,
            number:r.printed || alias.split("-")[1]+"/"+r.total, promoType:promo?"black_star":"none" };
          const result = historicalSales(study,ctx,id,now);
          assert.deepEqual(result[group].map(recorded),rows,alias+" "+track+" "+v);
          for (const change of [{year:1989},{tcgplayerId:"1"},{name:"Other card"},{number:"0"},
            {catalogMatchPending:true},{currency:"EUR"},{cardState:"raw"},{qualifier:"signed"}]) {
            assert.deepEqual(historicalSales(study,{...ctx,...change},id,now),{days:[],premium:[],unspecified:[]});
          }
          if (promo) assert.deepEqual(historicalSales(study,{...ctx,year:r.setYear},id,now)[group].map(recorded),rows);
          if (ja && r.promo) {
            const promoCtx = {...ctx, name:r.title, promoType:"promo", variant:"Promo Holofoil"};
            assert.deepEqual(historicalSales(study,promoCtx,id,now)[group].map(recorded),rows);
            for (const patch of [{number:"043/XY-P"},{edition:"first_edition"},{promoType:"black_star"},
              {variant:"Staff Promo Holofoil"},{language:"en"},{finish:"non_holo"},{set:"Advent of Arceus"}]) {
              assert.deepEqual(historicalSales(study,{...promoCtx,...patch},id,now)[group],[]);
            }
            assert.deepEqual(historicalSales(study,promoCtx,"ja-sv1-043",now)[group],[]);
          }
          if (variant==="edition-unspecified") {
            const own = variants[v]?.days?.[track] || [];
            assert.deepEqual(result.days.map(recorded),own);
          }
          counts[group]++;
        }
      }
    }
  }
  assert.deepEqual(counts,{days:103,premium:612,unspecified:190});
});

test("an older auction fills only a missing day and never displaces an existing sale", () => {
  const rows = [ ["2017-11-30",7500,1],["2021-04-28",56000,1] ];
  const ctx = { ...base,...label("PSA 9"),...printing("holo"),canonicalId:"tcgdex:en:dpp-DP45",
    name:"Charizard G",set:"DP Black Star Promos",number:"DP45",promoType:"black_star",year:2007 };
  const { days:extra }=historicalSales(study,ctx,"dpp-DP45",now);
  assert.deepEqual(extra.map(recorded),rows);
  const before = [{...extra[0],amount:80}];
  assert.deepEqual(historyWithStudy([],[],before,now,extra).map(cents),[["2017-11-30",8000],["2021-04-28",56000]]);
  assert.deepEqual(historicalSales(study,{...ctx,grade:"10",qualifier:""},null,now).premium.map(recorded),
    study["dpp-dp45"].holo.premium["PSA 10"] || []);
  const classic = { ...base,...label("CGC Pristine 10"),...printing("holo"),name:"Luxray GL LV.X",
    set:"Celebrations: Classic Collection", number:"109/111", variant:"Holofoil 25th Anniversary Stamp" };
  const r=study["cel25cc-cc017"].holo;
  const copy={...classic,number:r.printed,set:r.set,canonicalId:"tcgdex:en:cel25cc-cc017"};
  assert.deepEqual(historicalSales(study,copy,null,now).days.map(recorded),r.days["CGC Pristine 10"]);
  assert.deepEqual(historicalSales(study,{...copy,qualifier:""},null,now).days.map(recorded),r.days["CGC 10"]||[]);
});

test("each archived catalog track resolves locally and remains on its original grade or raw guide", () => {
  const counts = {};
  for (const [key,{sku,tracks}] of Object.entries(days)) for (const [track,rows] of Object.entries(tracks)) {
    const ctx = { ...card(sku), ...printing(key.split("/").at(-1)), ...label(track) };
    const target = trendTarget("t"+sku,guidePrintings(ctx)[0]);
    assert.equal(target.key,key);
    const payload = trendProjection(target,null,track);
    const out = matchedTrend(ctx,payload,track,now);
    const points = historyWithStudy([],out.daily,[],now);
    assert.deepEqual(points.filter(p => p.recordedAt >= "2023").map(p=>[...cents(p),p.saleCount]),rows);
    assert.equal(matchedTrend({...ctx,number:"0"},payload,track,now),null);
    assert.equal(matchedTrend(ctx,payload,track==="RAW"?"PSA 9":"RAW",now),null);
    const company = track.split(" ")[0];
    counts[company] = (counts[company] || 0)+1;
  }
  assert.deepEqual(counts,{RAW:257, PSA:363, CGC:95, BGS:7});
});

test("vintage shared-edition products are readable from either edition and never price either one", async t => {
  t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:404}));
  let total=0;
  for (const [key,[alias,sku,,finish,values]] of Object.entries(early.editionPrices)) {
    const {body} = await publicCardHistory("t"+sku);
    const expected = values.flatMap((n,i)=>n==null?[]:[[early.productDays[i],n]]);
    expected.push(...averages(daily.editionAverages[key]));
    for (const edition of ["unlimited","first_edition"]) {
      const ctx={...card(sku),...printing(finish),edition,cardState:"raw",canonicalId:"tcgdex:en:"+alias};
      assert.deepEqual(editionGuideHistory(ctx,body,now).map(cents),expected);
      assert.deepEqual(matchedGuideTracks(ctx,body,now),[]);
      assert.equal(rawHistoryStart("t"+sku,guidePrintings(ctx)[0]),undefined);
      for (const change of [{edition:"shadowless"},{canonicalId:"tcgdex:en:base1-4"},{finish:"cosmos_holofoil"},
        {variant:"staff"},{tcgplayerId:12},{number:"0"},{language:"ja"},{catalogMatchPending:true}])
        assert.deepEqual(editionGuideHistory({...ctx,...change},body,now),[]);
    }
    total+=expected.length;
  }
  assert.equal(total,167304);
});

test("raw EX regular products and SM promos reproduce dated quotes with the guide provider offline", async t => {
  t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:404}));
  const lines = name => readFileSync(new URL("../scripts/"+name+".csv",import.meta.url),"utf8").trim().split("\n")
    .slice(1).map(line=>line.split(","));
  const promos=lines("raw-sets").filter(([alias,finish])=>alias.startsWith("smp-") && finish==="holo").map(([a,,,s])=>[a,s]);
  const serials=lines("raw-serials").map(([a,s])=>[a,s]);
  let tested = 0;
  for (const [alias,sku] of [...promos,...serials]) {
    const promo = alias.startsWith("smp-"), variant = promo ? "holo" : "non-holo";
    const p = cardProduct("t"+sku), key=p.set+"/"+p.card;
    const ctx = {...card(sku),...printing(variant),cardState:"raw",canonicalId:"tcgdex:en:"+alias,promoType:promo?"black_star":"none"};
    const {body} = await publicCardHistory("t"+sku);
    const rows = daily.blocks[key] && JSON.parse(inflateSync(Buffer.from(daily.blocks[key],"base64")))[variant];
    const expected = [...(early.blocks[key]?.[variant]||[])];
    if (rows) {
      let date = Date.parse(daily.start);
      for(let i=0; i<rows.length; i+=2) {
        date+=rows[i]*86400000;
        expected.push([new Date(date).toISOString().slice(0,10),rows[i+1]]);
      }
    }
    const tracks=matchedGuideTracks(ctx,body,now);
    assert.deepEqual(tracks[0]?.points.map(cents),expected,key);
    assert.equal(matchedRawStart(ctx,rawHistoryStart("t"+sku,guidePrintings(ctx)[0])),expected[0][0]);
    assert.deepEqual(matchedGuideTracks({...ctx,variant:"Staff"},body,now),[]);
    tested++;
  }
  assert.ok(tested>=549);
});

test("market snapshots covering two finishes are labeled independently even without modern quotes",async t=>{
  t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:404}));
  let count=0;
  for (const [key,[sku,standard]] of Object.entries(early.productFinishes)) {
    const values=early.productPrices[key];
    const c=values.filter(x=>x!=null).length;
    assert.ok(c>=2);
    count+=c;
    assert.ok(["non-holo","holo"].includes(standard));
    assert.equal(early.blocks[key],undefined);
    assert.equal(early.editionPrices[key],undefined);
    if (daily.blocks[key] && sku!=="246906") continue;
    const {body}=await publicCardHistory("t"+sku);
    const expected=values.flatMap((n,i)=>n==null?[]:[[early.productDays[i],n]]);
    const base={...card(sku),cardState:"raw"};
    for (const finish of [standard,"reverse-holo"]) {
      const ctx={...base,...printing(finish)};
      assert.deepEqual(productGuideHistory(ctx,body,now).map(cents),expected);
      assert.ok(!matchedGuideTracks(ctx,body,now).some(track=>track.points.some(p=>p.recordedAt.startsWith("2021"))));
    }
    for (const change of [printing(standard==="holo"?"non-holo":"holo"),{variant:"Staff"},{tcgplayerId:23},
      {edition:"first_edition"},{language:"ja"},{number:"0"},{catalogMatchPending:true}])
      assert.deepEqual(productGuideHistory({...base,...printing(standard),...change},body,now),[]);
  }
  assert.equal(count,104950);
});

test("2024 field sales require the raw printing, correct language and original EUR amounts", () => {
  let count = 0;
  for (const [key, [name, set, , number, surface, days]] of Object.entries(eur)) {
    const [language, id] = key.split(":");
    const context = { ...base, canonicalId:"tcgdex:" + key, name, set, language, number, variant:surface,
      cardState:"raw", edition:"unlimited", finish:surface === "holo" ? "holofoil" : "non_holo" };
    const prices = fieldSales(eur, context, id, now);
    assert.deepEqual(prices.map(p => [p.recordedAt, Math.round(p.amount * 100), p.condition]), days);
    assert(prices.every(p => p.currency === "EUR" && p.recordedAt.startsWith("2024-") && p.amount > 0));
    for (const override of [{cardState:"graded"}, {language:"ja"}, {edition:"first_edition"}, {variant:"Reverse Holofoil"},
        {finish:"reverse_holofoil"}, {identityStatus:"pending"}, {number:"1/999"}, {set:"Wrong"}, {name:"Other"},
        {canonicalId:"base1-99"}, {catalogMatchPending:true}, {grade:10}])
      assert.deepEqual(fieldSales(eur, {...context,...override}, id, now), []);
    assert.deepEqual(fieldSales(eur, context, "base1-99", now), []);
    assert.deepEqual(fieldSales(eur, context, id, Date.parse("2023-12-31")), []);
    count += prices.length;
  }
  assert.equal(count, 110);
  assert.equal(Object.keys(eur).length, 94);
});

test("French monthly guides are local and only match the exact French holo", async t=>{
  const french = JSON.parse(readFileSync(new URL("../lib/fr-guide.json",import.meta.url)));
  const fetch = t.mock.method(globalThis,"fetch",async()=>{throw Error("Unexpected guide request")});
  let months = 0, days = 0, early = 0;
  const products = new Set(), markets = new Set();
  for (const [id,[name,set,number,release,sku,market,rows]] of Object.entries(french)) {
    const context = {...base,...printing("holo"),canonicalId:"tcgdex:fr:"+id,name,set,number,
      language:"fr",year:Number(release.slice(0,4)),tcgplayerId:sku,cardmarketId:market};
    const key = "d.fr."+id;
    assert.equal(cardProduct(key),null);
    const {status,body} = await publicCardHistory(key);
    assert.equal(status,200);
    assert.equal(body.days,undefined);
    assert.equal(body.copies,undefined);
    assert.equal(body.archived,undefined);
    assert.equal(body.frGuide.condition,"Good");
    assert.equal(body.through,rows.at(-1)[0]);
    const [track] = matchedGuideTracks(context,body,now);
    assert.equal(track.label,"eBay France · Good");
    assert.equal(track.currency,"EUR");
    assert.ok(track.points.every(row=>row.monthly && row.currency==="EUR" && row.recordedAt.endsWith("-01")));
    assert.deepEqual(track.points.map(p=>[p.recordedAt.slice(0,7),Math.round(p.amount*100),p.count]),rows);
    assert.ok(rows.at(-1)[0].startsWith("2024-"));
    assert.ok(2*Math.max(...rows.map(r=>r[1]))<=5*Math.min(...rows.map(r=>r[1])));
    months+=rows.length;
    days+=rows.reduce((sum,r)=>sum+r[2],0);
    if (rows[0][0].startsWith("2022-")) early++;
    products.add(sku);
    markets.add(market);
    assert.deepEqual(matchedGuideTracks({...context,language:"en"},body,now),[]);
    assert.deepEqual(matchedGuideTracks({...context,edition:"first_edition"},body,now),[]);
    assert.deepEqual(productGuideHistory(context,body,now),[]);
    assert.deepEqual(editionGuideHistory(context,body,now),[]);
    assert.equal(matchedTrend(context,body,"RAW",now),null);
  }
  assert.equal(fetch.mock.callCount(),0);
  assert.deepEqual([Object.keys(french).length,products.size,markets.size,months,early,days],[239,239,239,1133,159,8765]);
});

test("Noctali chart rejects mixed language, edition, currency, bad months and conflicting product IDs",async ()=>{
  const context={...base,...printing("holo"),canonicalId:"tcgdex:fr:swsh7-215",language:"fr",
    name:"Noctali VMAX",set:"Évolution Céleste",number:"215/203"};
  const {body} = await publicCardHistory("d.fr.swsh7-215");
  const [track] = matchedGuideTracks(context,body,now);
  assert.deepEqual(track.points.map(p=>[p.recordedAt.slice(0,7),p.amount]),[
    ["2022-11",664],["2022-12",701.75],["2023-01",680.69],["2024-09",722.45],
  ]);
  const chart = guideChart(track.points,false,null,"EUR");
  assert.deepEqual(chart.time.breaks,[3]);
  assert.equal(chart.time.compressed,false);
  assert.ok(chart.positions[2].x<10);
  assert.deepEqual(matchedGuideTracks({...context,canonicalId:"swsh7-215",number:"215"},body,now),[track]);
  for(const change of [{name:"Umbreon VMAX"},{set:"Evolving Skies"},{number:"215/204"},{number:"214/203"},
    {catalogMatchPending:true},{identityStatus:"needs_review"},{canonicalId:"tcgdex:en:swsh7-215"},
    {dexId:"swsh7-214"},{tcgplayerId:123},{cardmarketId:123},{year:2020},{promoType:"promo"},
    {finish:"non_holo"},{variant:"Stamped"},{variant:"Cosmos Holofoil"},{edition:"unknown"}])
    assert.deepEqual(matchedGuideTracks({...context,...change},body,now),[]);
  for(const change of [{unit:"euros"},{currency:"USD"},{dexId:"swsh7-1"},{condition:"Mint"},{months:[]},
    {months:[null]},{months:[["2023-13",123,4]]},{release:"2024-04-01"},
    {months:[["2023-01",300,7],["2024-09",500,2]]},{months:[["2023-02",300,29],["2024-09",500,5]]},
    {months:[["2023-02",300,5],["2023-02",300,5],["2024-09",500,5]]}])
    assert.deepEqual(matchedGuideTracks(context,{...body,frGuide:{...body.frGuide,...change}},now),[]);
  assert.deepEqual(matchedGuideTracks(context,body,Date.parse("2023-01-01")),[]);
});
