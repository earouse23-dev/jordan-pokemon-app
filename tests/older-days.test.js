import {test} from "node:test";
import assert from "node:assert/strict";
import {olderDays} from "../scripts/build-older-days.mjs";
import {daySeriesKey, identifyTrend, trendProjection} from "../lib/trend-source.js";
import {matchedTrend, extendGradedHistory, matchingMarketSales} from "../lib/market-sales.js";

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
