import {test} from "node:test";
import assert from "node:assert/strict";
import {olderDays, studyComparisons} from "../scripts/build-older-days.mjs";
import {trendTarget, daySeriesKey, identifyTrend, trendProjection} from "../lib/trend-source.js";
import {studyDays, historyWithStudy, matchedTrend, extendGradedHistory, matchingMarketSales} from "../lib/market-sales.js";

import study from "../lib/study-days.json" with {type:"json"};
import auctions from "../lib/early-auctions.json" with { type:"json" };
import archiveDays from "../lib/archive-days.json" with {type:"json"};
import comparisons from "../lib/study-comparisons.json" with {type:"json"};
import archive from "../api/market-sales.js";
import {responseCache} from "../lib/response-cache.js";

const source = {currency:"USD",pokeinvest_id:"pi_1234",tcgplayer_id:"246723",
  name:"Umbreon VMAX #215",set_name:"Pokemon Evolving Skies"};
const target = identifyTrend(source);
const facts = {"english/evolving-skies":{era:"Sword & Shield",codes:["swsh7"],rarities:{215:"Secret Rare"}}};
const id = source.pokeinvest_id;
const label = "PSA 10";
const days = {id,key:daySeriesKey(target.key),series:{[label]:[["2026-01-01",25000,1]]}};
const curve = {id,key:target.key,series:{[label]:[["2026-02-01",30000,3,90,"median"]],"RAW":[["2025-02-01",30000,1,1095,"last"]]}};
const context = {name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",language:"en",
  variant:"Holofoil",identityStatus:"exact",promoType:"none",edition:"unlimited",finish:"holofoil"};
const title = "Pokemon Umbreon VMAX Alt Art 215/203 SWSH07 Evolving Skies";
const now = Date.parse("2026-12-17");
function receipt(n,price = 500,other = {}) {
  const item_id = String(100000000000+n);
  return {item_id,url:"https://www.ebay.com/itm/"+item_id+"?nordt=true",title:title+" PSA 10",
    price,units_sold:1,total_sales:price,format:"FIXED_PRICE",best_offer:false,completed:true,
    us_sale:true,last_sold:"2023-12-23T18:50:00Z",...other};
}
function build(items,options = {}) {
  const params = {q:"Umbreon",page:1,site:"US",completed:"only",item_price:1,best_offer:1,
    start:"2023-12-22",end:"2024-06-01",...options.params};
  const j = {query:params.q,page:1,site:"US",source:"ebay",ok:true,item_price_info:{applied:true},
    count:items.length,items,window:{start:params.start,end:params.end},...options.data};
  const {output:[summary],counts} = olderDays({
    files:[{params,j}],blocked:options.blocked || [],targets:[source],facts,prior:options.prior || [],
  },[days],[curve]);
  return {summary,counts};
}

test("only the reviewed archive extends history, without modifying estimates or current sales", () => {
  const {summary,counts} = build([receipt(1),receipt(1),receipt(2,501.01),receipt(3,440,{last_sold:"2023-12-22T09:01:00Z"})]);
  assert.equal(counts.repeats,1);
  assert.deepEqual(summary.older[label],[["2023-12-22",44000,1],["2023-12-23",50051,2]]);
  assert.deepEqual(summary.series,days.series);
  const projection = trendProjection(target,curve,label,summary);
  assert.deepEqual(projection.starts,["2023-12-22","2025-02-01"]);
  assert.deepEqual(projection.points,curve.series[label]);
  assert.deepEqual(projection.daily,days.series[label]);
  const result = matchedTrend(context,projection,label,now);
  assert.deepEqual(result.daily.map(a=>a.recordedAt),["2023-12-22","2023-12-23","2026-01-01"]);
  const chart = extendGradedHistory([],result.daily,now);
  assert.deepEqual(chart.map(p=>p.summarySource),["compsapi","compsapi","pokeinvest"]);
  assert.deepEqual(matchingMarketSales(context,chart),[]);
  const exact = {recordedAt:"2023-12-22",amount:200,currency:"USD",granularity:"daily_median"};
  assert.equal(extendGradedHistory([exact],result.daily,now)[0],exact);
  assert.equal(trendProjection(target,curve,"RAW",summary).older,undefined);
  assert.equal(trendProjection(target,curve,label,{...summary,id:"pi_3"}).older,undefined);
  assert.equal(trendProjection(target,curve,label,{...summary,key:summary.key+"x"}).older,undefined);
  assert.equal(matchedTrend({...context,finish:"reverse_holofoil"},projection,label,now),null);
});

test("rejects incomplete pages, offers, ambiguous identities, repeats, conflicts and dates already covered", () => {
  assert.throws(()=>build([],{params:{completed:1}}));
  assert.throws(()=>build([],{data:{site:"UK"}}));
  assert.throws(()=>build([],{data:{item_price_info:{applied:false}}}));
  const wrong = [{completed:false},{best_offer:true},{best_offer:null},{total_sales:11},
    {us_sale:false},{units_sold:2},{url:"https://example.com"},{last_sold:"2024-02-30T01:00:00Z"},
    ...[" PSA 10?"," PSA 9"," PSA 10 CGC 9"," PSA 10 lot"," PSA 10 Japanese"," PSA 10 replica"," PSA 10 216/203",
      " PSA 10 damaged", " PSA 10 reverse holo", " PSA 10 / 20", " PSA 10 read", " PSA 10 signature"].map(text=>({title:title+text}))];
  const items = wrong.map((changes,i)=>receipt(20+i,30,changes));
  const {summary} = build([...items,receipt(1),receipt(1,501),receipt(2)],{blocked:[receipt(2).item_id]});
  assert.equal(summary.older,undefined);
  for (const date of ["2023-01-01","2024-01-08","2023-12-23"])
    assert.equal(build([receipt(1)],{prior:[[target.key,label,date]]}).summary.older,undefined);
  const {summary:filtered,counts} = build([400,425,427,490,20].map((p,i)=>receipt(i,p)));
  assert.equal(counts.extreme,1);
  assert.deepEqual(filtered.older[label],[["2023-12-23",42600,4]]);
});

test("rejects out of window, overlapping or unordered archive days without dropping the original chart", () => {
  const view = trendProjection(target,curve,label,days);
  for (const older of [[["2022-10-12",162,1]],[["2024-06-02",1000,1]],[["2023-12-22",0,1]],
        [["2024-01-10",50,1],["2024-01-09",60,1]],[["2024-02-30",50,1]]]) {
    assert.equal(matchedTrend(context,{...view,older},label,now).daily.length,1);
    assert.equal(trendProjection(target,curve,label,{...days,older:{[label]:older}}).older,undefined);
  }
  const overlap = {daily:[["2024-01-09",50,1]],older:[["2024-01-09",20,1]]};
  assert.equal(matchedTrend(context,{...view,...overlap},label,now).daily[0].amount,.5);
  assert.equal(matchedTrend(context,{...view,...overlap},label,now).daily.length,1);
  const ungraded = d=>receipt(d,220,{title,last_sold:"2024-01-0"+d+"T01:56:08Z"});
  assert.equal(build([ungraded(1)]).summary.older,undefined);
  const raw = build([ungraded(1),ungraded(2)]).summary;
  const rawView = trendProjection(target,curve,"RAW",raw);
  assert.equal(matchedTrend(context,rawView,"RAW",now).daily.length,2);
  assert.equal(matchedTrend(context,rawView,"PSA 10",now),null);
  assert.equal(rawView.daily,undefined);
});

test("each comparison starts with the same verified printing and grade and leaves valuation unchanged", async t => {
  const rows = new Map();
  const read = t.mock.method(responseCache,"read",async () => rows);
  const network = t.mock.method(globalThis,"fetch",async () => {throw new Error("Unexpected provider request");});
  const invoke = async query => {
    const res={setHeader(){}, status(code){this.code=code;return this;},json(data){this.data=data;}};
    await archive({method:"GET",headers:{},query},res);
    return res;
  };
  let charts=0,dates=0,sales=0;
  for (const [alias,variants] of Object.entries(study)) {
    for (const [print,card] of Object.entries(variants)) {
      const id = "t"+card.sku;
      const target = trendTarget(id,print);
      for (const track of Object.keys(card.days)) {
        const expected = comparisons[target.key]?.tracks[track];
        const projected = trendProjection(target, null, track);
        if (!expected) {
          const independent = archiveDays[target.key]?.tracks[track];
          const early = auctions[target.key]?.tracks[track];
          if (!independent && !early) assert.equal(projected,null);
          else {
            assert.equal(projected.comparison,undefined);
            assert.deepEqual(projected.archived,independent);
            assert.deepEqual(projected.early?.rows,early);
          }
          continue;
        }
        const {code,data} = await invoke({trend:id,print,track});
        assert.equal(code,200);
        assert.deepEqual(data.comparison,expected);
        assert.deepEqual(data.available,[]);
        assert.deepEqual(data.points,[]);
        assert.deepEqual(data.starts,[]);
        assert.equal(data.stale,true);
        assert.equal(data.stored,undefined);
        assert.equal(data.credit,undefined);
        assert.equal(data.daily,undefined);
        assert.equal(data.older,undefined);
        assert.doesNotMatch(JSON.stringify(data),/item_id|listing|serial|purchasePrice|seller|cert_num|\.com\/itm/);
        assert.equal(trendProjection({...target,sku:"99999999"},null,track),null);
        assert.equal(trendProjection({...target,variant:"non-holo"},null,track),null);
        // Politoed has an independently matched ungraded sale.
        const raw = trendProjection(target,null,"RAW");
        assert.equal(raw?.comparison,undefined);
        assert.deepEqual(raw?.archived,archiveDays[target.key]?.tracks.RAW);
        if (raw) assert.equal(raw.track,"RAW");
        const dex = alias.replace("ecard3-h","ecard3-H");
        assert.deepEqual(trendProjection(trendTarget("d.en."+dex,print),null,track),projected);
        const [grader,grade] = track.split(" ");
        const ctx = {...context,cardState:"graded",canonicalId:"tcgdex:en:"+dex,tcgplayerId:card.sku,year:card.year,
          set:card.set,name:card.name,number:dex.split("-")[1]+"/"+card.total,currency:"USD",grader,grade,
          edition:print.startsWith("first-") ? "first_edition" : "unlimited",qualifier:""};
        const original = studyDays(study,ctx,dex);
        assert.equal(original.at(-1)?.recordedAt,expected.last);
        const result = matchedTrend(ctx,data,track,Date.now(),original);
        assert.deepEqual(result.points,[]);
        assert.deepEqual(result.available,[]);
        assert.deepEqual(result.daily.map(r=>[r.recordedAt,Math.round(r.amount*100),r.count]),expected.days);
        assert.ok(result.daily.every(r=>r.venue==="eBay · CompsAPI"));
        const combined = historyWithStudy([],result.daily,original);
        assert.deepEqual(combined.map(r=>r.recordedAt),[...card.days[track],...expected.days].map(r=>r[0]));
        assert.equal(combined.at(-1).summarySource,"compsapi");
        assert.deepEqual(matchingMarketSales(ctx,combined),[]);
        assert.deepEqual(matchedTrend(ctx,data,track).daily,[]);
        assert.deepEqual(matchedTrend(ctx,data,track,Date.now(),[]).daily,[]);
        assert.equal(matchedTrend(ctx,data,"RAW",Date.now(),original),null);
        assert.equal(matchedTrend(ctx,data,"BGS "+grade,Date.now(),original),null);
        assert.equal(matchedTrend({...ctx,edition:"unknown"},data,track,Date.now(),original),null);
        for (const change of [{last:"2016-12-20"},{days:[["2024-02-31",145,1]]},{days:[["2024-01-17",0,1]]},
          {days:[...expected.days,...expected.days]},{days:[["2024-06-02",145,1]]}]) {
          const altered = {...data,comparison:{...expected,...change}};
          assert.deepEqual(matchedTrend(ctx,altered,track,Date.now(),original).daily,[]);
        }
        const later = {key:target.key,id:"pi_245",series:{[track]:[["2025-01-17",99900,3,30,"median"]]}};
        const fresh = trendProjection(target,later,track);
        assert.deepEqual(matchedTrend(ctx,fresh,track,Date.now(),original).daily,result.daily);
        assert.deepEqual(fresh.points,later.series[track]);
        const base = {key:daySeriesKey(target.key),id:later.id,series:{[track]:expected.days}};
        assert.equal(trendProjection(target,later,track,base).comparison,undefined);
        charts++;
        dates+=expected.days.length;
        sales+=expected.days.reduce((n,v)=>n+v[2],0);
      }
    }
  }
  assert.deepEqual([Object.keys(comparisons).length,charts,dates,sales],[17,18,20,26]);
  assert.equal(read.mock.callCount(),18);
  assert.equal(network.mock.callCount(),0);
});

test("a sale for another grade, edition, printing or an ambiguous closing time never supplies a second date", () => {
  const auction = (n,extra) => receipt(n,94,{title:"1999 Pokemon Jungle 1st Edition Vaporeon Holo 12/64 PSA 7",...extra});
  function review(items,blocked=[],photos={}) {
    const params={q:"Vaporeon",page:1,site:"US",completed:"only",item_price:1,best_offer:1,
      start:"2023-12-22",end:"2024-06-01"};
    const j={query:params.q,page:1,site:"US",source:"ebay",ok:true,item_price_info:{applied:true},
      count:items.length,items,window:{start:params.start,end:params.end}};
    return studyComparisons({files:[{params,j}],blocked,targets:[],facts:{"english/jungle":{era:"Base",codes:[],rarities:{12:"Holo Rare"}}}},
      {"base2-12":study["base2-12"]},{},photos);
  }
  const key = "market-trends:v1:english/jungle/12/first-edition-holo";
  const observed = auction(5);
  assert.deepEqual(review([observed,observed])[key].tracks,{"PSA 7":{last:"2018-03-29",days:[["2023-12-23",9400,1]]}});
  assert.deepEqual(review([observed],[observed.item_id]),{});
  assert.deepEqual(review([observed,auction(6)]),{});
  const other = auction(6,{price:98,total_sales:98});
  const proof = {sku:study["base2-12"]["first-edition-holo"].sku,transcript:observed.title,cert:"10000001"};
  const first = {[observed.item_id]:proof};
  const photos = {...first,[other.item_id]:{...proof,cert:"10000002"}};
  assert.deepEqual(review([observed,other],[],first),{});
  assert.deepEqual(review([observed,other],[],photos)[key].tracks["PSA 7"].days,[["2023-12-23",9600,2]]);
  assert.throws(()=>review([observed,other],[],{...first,[other.item_id]:proof}),/Conflicting/);
  assert.throws(()=>review([observed],[],photos),/Missing/);
  assert.throws(()=>review([observed],[observed.item_id],first),/Missing/);
  for (const change of [{sku:"0"},{cert:""},{cert:10000001},{transcript:proof.transcript.replace("PSA 7","PSA 8")}]) {
    assert.throws(()=>review([observed],[],{[observed.item_id]:{...proof,...change}}),/Conflicting/);
  }
  for (const [before,after] of [["12/64","12/102"],["Vaporeon","Jolteon"],["1st Edition","Unlimited"],["PSA 7","PSA 9"]]) {
    assert.throws(()=>review([{...observed,title:observed.title.replace(before,after)}],[],first),/Conflicting/);
  }
  for(const extra of [{best_offer:true},{completed:false},{units_sold:2},{total_sales:95},
    {title:observed.title.replace("1st Edition","Unlimited")},{title:observed.title.replace("PSA 7","PSA 6")},
    {title:observed.title.replace("PSA 7","CGC 7")},{title:observed.title.replace("12/64","12/102")}]) {
    assert.deepEqual(review([auction(8,extra)]),{});
  }
});
