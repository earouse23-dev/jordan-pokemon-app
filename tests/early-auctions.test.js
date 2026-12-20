import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import archive from "../api/market-sales.js";
import { responseCache } from "../lib/response-cache.js";
import { trendProjection, trendTarget, daySeriesKey } from "../lib/trend-source.js";
import { matchedTrend, matchingMarketSales, studyDays, historyWithStudy, matchingCalendar } from "../lib/market-sales.js";
import lots from "../lib/early-auctions.json" with { type:"json" };
import study from "../lib/study-days.json" with { type:"json" };

const now = Date.parse("2026-12-20");
const raw = "RAW";
function selection(target, alias) {
  const { product:p, sku, variant:v, released } = target;
  const normal = v.endsWith("non-holo"), reverse = v.endsWith("reverse-holo");
  return {
    canonicalId:"tcgdex:en:"+alias, auctionDex:alias, auctionYear:released.slice(0,4),
    language:p.language, name:p.names[0], number:p.number, set:p.sets[0], tcgplayerId:sku,
    identityStatus:"exact", promoType:"none", currency:"USD",
    edition:v.startsWith("first-") ? "first_edition" : v.startsWith("shadowless") ? "shadowless" : "unlimited",
    finish:normal ? "non_holo" : reverse ? "reverse_holofoil" : "holofoil",
    variant:normal ? "Normal" : reverse ? "Reverse Holofoil" : "Holofoil",
  };
}

test("all early auctions round-trip through the existing chart route, without contacting a provider", async t => {
  const network = t.mock.method(globalThis,"fetch",async () => { throw new Error("Unexpected network"); });
  const read = t.mock.method(responseCache,"read",async () => new Map());
  const counts = {}, levels = new Set();
  let sales=0, dates=0, series=0;
  const file = readFileSync(new URL("../lib/early-auctions.json",import.meta.url));
  assert.equal(createHash("sha256").update(file).digest("hex"), "7418868ebc52e3c839da65a191e2e914c792a6a9712b37517ac79c5a9a251a52");
  assert.equal(Object.keys(lots).length,230);
  for (const [key,{alias,sku,tracks}] of Object.entries(lots)) for (const [track,rows] of Object.entries(tracks)) {
    const print = key.split("/").at(-1);
    const target = trendTarget("t"+sku,print);
    const dex = trendTarget("d.en."+alias,print);
    assert.equal(dex.key,key);
    assert.equal(dex.sku,sku);
    assert.equal(target.key,key);
    const ctx = selection(target,alias);
    const res = { setHeader(){}, status(code){this.code=code;return this;}, json(data){this.data=data;} };
    await archive({method:"GET",headers:{},query:{trend:"t"+sku,print,track}},res);
    assert.equal(res.code,200,key);
    assert.deepEqual(res.data.early,trendProjection(dex,null,track).early);
    assert.deepEqual(res.data.early,{sku,alias,track,release:target.released,rows});
    assert.deepEqual(res.data.points,[]);
    assert.deepEqual(res.data.available,[]);
    assert.equal(res.data.stale,true);
    const out = matchedTrend(ctx,res.data,track,now);
    const chart = historyWithStudy([],out.daily,[],now);
    assert.deepEqual(chart.filter(p=>p.recordedAt<"2018").map(p=>[p.recordedAt,Math.round(p.amount*100),p.saleCount]),rows);
    assert.deepEqual(matchingMarketSales(ctx,chart),[]);
    assert.equal(matchedTrend(ctx,res.data,track===raw?"PSA 10":raw,now),null);
    assert.equal(trendProjection({...target,sku:"1000000000"},null,track),null);
    for (const [date,,count] of rows) {
      counts[track.split(" ")[0]] = (counts[track.split(" ")[0]] || 0) + count;
      levels.add(date.slice(0,4));
      sales += count;
      dates++;
    }
    series++;
  }
  assert.deepEqual([...levels].sort(),["2015","2016","2017"]);
  assert.deepEqual(counts,{PSA:298,BGS:16,SGC:2,RAW:3});
  assert.deepEqual([series,dates,sales],[259,314,319]);
  assert.equal(read.mock.callCount(),series);
  assert.equal(network.mock.callCount(),0);
});

test("early dates require the exact edition, label, release and product", () => {
  const target = trendTarget("t42382","unlimited-holo");
  const ctx = selection(target,"base1-4");
  const view = trendProjection(target,null,raw);
  assert.deepEqual(trendProjection(target,{},raw),view);
  assert.equal(trendProjection(target,{key:"wrong"},raw),null);
  assert.equal(trendProjection(target,[],raw),null);
  const get = (change={},early={})=>matchedTrend({...ctx,...change},{...view,early:{...view.early,...early}},raw,now)?.daily;
  assert.deepEqual(get(),[{recordedAt:"2017-06-22",amount:32.75,count:1,basis:"daily",venue:"eBay · CompsAPI"}]);
  for (const change of [{language:"ja"},{set:"Base Set 2"},{name:"Blastoise"},{number:"4/130"},
    {canonicalId:"base1-15"},{auctionDex:"base1-15"},{auctionYear:"2000"},{tcgplayerId:"106999"},
    {variant:"4th print Holofoil"},{edition:"first_edition"},{edition:"unknown"},{finish:"reverse_holofoil"},
    {promoType:"black_star"},{catalogMatchPending:true},{identityStatus:"uncertain"},
    {canonicalId:"canonical-x",auctionDex:null,tcgplayerId:null}])
    assert.ok(!get(change)?.length,JSON.stringify(change));
  for (const change of [{sku:"106999"},{alias:"base1-15"},{release:"2018-01-01"},{track:"PSA 10"},
    {rows:[["2015-03-19",500,1]]},{rows:[["2017-07-25",500,1]]},{rows:[["2016-02-31",500,1]]},
    {rows:[["2016-02-01",500,4]]},{rows:[["2016-02-01",500.2,1]]},{rows:[...view.early.rows,...view.early.rows]}])
    assert.deepEqual(get({},change),[]);
  assert.equal(trendProjection(target,null,"SGC 8.5"),null);
});

test("the earliest sale does not displace intervening dates, current receipts, or shift the estimate", () => {
  const target = trendTarget("t107006","first-edition-holo");
  const ctx = {...selection(target,"base1-11"),cardState:"graded",grader:"PSA",grade:"9",qualifier:""};
  const track="PSA 9", id="pi_12345";
  const curve = {id,key:target.key,series:{[track]:[["2026-08-01",40000,3,14,"median"]]}};
  const cache = {id,key:daySeriesKey(target.key),series:{[track]:[["2024-10-01",70000,1]]}};
  const projected = trendProjection(target,curve,track,cache);
  const out = matchedTrend(ctx,projected,track,now);
  assert.deepEqual(projected.starts,["2024-10-01"]);
  assert.equal(out.points.length,1);
  assert.equal(out.points[0].amount,400);
  const saved = matchingCalendar(ctx,{...projected,days:[["2025-06-01",72500,1]],through:"2026-11-30",
    starts:{[track]:"2025-06-01"}},track,out,now);
  const old = studyDays(study,ctx,"base1-11",now);
  assert.equal(old.length,9);
  const rows=historyWithStudy([],saved.daily,old,now);
  assert.deepEqual(rows.map(p=>p.recordedAt),["2016-12-21",...old.map(p=>p.recordedAt),"2024-10-01","2025-06-01"]);
  assert.equal(rows[0].amount,157.5);
  const receipt = {recordedAt:"2016-12-21",amount:200,currency:"USD",granularity:"daily_median"};
  const receipts=historyWithStudy([receipt],saved.daily,[],now);
  assert.equal(receipts[0],receipt);
  assert.equal(receipts.length,3);
  const collision = {...projected,daily:[["2016-12-21",11111,2],...projected.daily]};
  const result=matchedTrend(ctx,collision,track,now);
  assert.deepEqual(result.daily.map(p=>p.amount),[111.11,700]);
});
