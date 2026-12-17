import {test} from "node:test";
import assert from "node:assert/strict";
import {confirmedGrade, saleDays} from "../scripts/build-sale-days.mjs";
import {daySeriesKey, identifyTrend, trendProjection} from "../lib/trend-source.js";
import {chartHistory} from "../lib/trend-cache.js";
import {matchedTrend, matchingMarketSales} from "../lib/market-sales.js";
import {responseCache} from "../lib/response-cache.js";

const source = {currency:"USD",pokeinvest_id:"pi_1234",tcgplayer_id:"246723",
  name:"Umbreon VMAX #215", set_name:"Pokemon Evolving Skies"};
const now = Date.parse("2026-12-17T05:00:00Z");
const target = identifyTrend(source);
const approved = {id:source.pokeinvest_id,key:target.key,series:{
  "PSA 10":[["2022-01-09",10005,4,90,"median"]],"CGC 10":[["2022-10-09",8200,1,1095,"last"]]}};
const datedKey = daySeriesKey(target.key);
const facts = {"english/evolving-skies": {era:"Sword & Shield", codes:["swsh7"], rarities:{215:"Secret Rare"}}};
const raw = "Pokemon Umbreon VMAX Alt Art 215/203 SWSH07 Evolving Skies";
const receipt = (n,more={}) => ({
  platform:"eBay", url:"https://www.ebay.com/itm/"+(100000000000+n), sale_id:"ps_"+n,
  sale_type:"marketplace",price_usd:100.11,date:"2026-12-01",collected_at:"2026-12-02T04:00:00Z",
  title:raw+" PSA 10 GEM MINT",status:"counted",outlier:false,grader:"PSA",grade:"10",...more
});
const build = (sales, override={}) => saleDays([{...source, count:sales.length,sales,...override}],[approved],now,facts);

test("collector fractions cannot supply the grade and ambiguous 10 labels stay separate",()=>{
  for (const slash of ["/"," / ","⁄","／"]) {
    assert.equal(confirmedGrade(receipt(1,{title:"Charizard base set 4/102 PSA 4"+slash+"102",grade:"4"})),null);
  }
  assert.equal(confirmedGrade(receipt(1,{title:"Dragonite V PSA 192/203 PSA 9",grade:"9"})),"PSA 9");
  for (const grader of ["TAG","SGC","CGC"]) {
    for (const [description,eligible] of [["",false],["Pristine",false],["Gem Mint",true]]) {
      assert.equal(confirmedGrade(receipt(1,{title:raw+" "+grader+" 10 "+description,grader})),eligible?grader+" 10":null);
    }
  }
});

test("seller suffixes require a separate matching number, actual grade and no conflicting card",()=>{
  const extra = t=>build([receipt(1,{title:t})]).counts.graded||0;
  assert.equal(extra(raw+" PSA Graded 10 Q3963-7 215/203"),1);
  assert.equal(extra(raw+" Single Strike PSA 10 Q3963-7"),1);
  assert.equal(extra(raw+" Single Strike PSA 10 Q3963-7 214/203"),0);
  assert.equal(extra(raw+" PSA Grade 10 Q3963-7 & Lugia 149/147"),0);
  assert.equal(extra(raw+" Grail CGC 10"),0);
  assert.equal(extra(raw+" Reverse Foil PSA 10"),0);
  assert.equal(extra(raw+" PSA Grade 10 PSA 8"),0);
  assert.equal(extra("Umbreon VMAX Evolving Skies PSA 10 Q3963-7"),0);
});

test("daily medians use actual dates and offer prices, dedupe receipts, and emit no listing data",()=>{
  const row = receipt(1);
  const input = [row,row,receipt(2,{price_usd:110.20,sale_type:"best_offer",list_price_usd:180}),
    receipt(3,{title:raw,grader:null,grade:null,price_usd:77.27}),
    receipt(4,{title:raw+" CGC 8.5",grader:"CGC",grade:"8.5",price_usd:82.1})];
  const {output,counts} = build(input);
  assert.deepEqual(output,[{id:approved.id,key:datedKey,series:{
    "PSA 10":[["2026-12-01",10516,2]], RAW:[["2026-12-01",7727,1]],"CGC 8.5":[["2026-12-01",8210,1]]}}]);
  assert.deepEqual(counts,{repeat:1,raw:1,graded:3});
  assert.deepEqual(build(input.slice().reverse()).output,output);
  const conflict = receipt(2,{url:row.url+"?view=original"});
  assert.deepEqual(build([row,conflict]).output,[]);
  assert.deepEqual(build([row,{...row,grade:"8"}]).output,[]);
  assert.deepEqual(build([row,conflict,receipt(3,{url:row.url.replace(".com",".ca")})]).output,[]);
  for (const bad of [{currency:"GBP"},{tcgplayer_id:"42360"},{pokeinvest_id:"pi_4"},{count:7},{name:"Umbreon #215"}])
    assert.throws(()=>build(input,bad),/Unverified/);
});

test("daily chart refuses unsupported evidence, outliers, labels, lots, grade and identity conflicts",()=>{
  for (const bad of [{price_usd:0},{price_usd:43.777},{sale_type:"best_offer",list_price_usd:2},
    {date:"2026-11-31"},{date:"2020-04-09"},{date:"2027-01-02"},{collected_at:null},
    {url:null},{url:"https://www.ebay.com.evil.test/itm/10101010101"},{sale_id:"1"},
    {platform:"TCGplayer"},{status:"held"},{outlier:null},{outlier:true},{grader:"SGC"},
    {grade:"9"},{grade:null,grader:null},{title:raw},{title:"PSA 10 Umbreon VMAX 215/204"},
    {title:raw.replace("SWSH07","SWSH08")+" PSA 10"},
    ...["PSA 10 OC","PSA 10 lot","PSA 10 x2","PSA 10 CGC 8","PSA 10 reverse",
      "PSA 10 1st edition","Japanese PSA 10","PSA 10 Gold Label","PSA 10 promo"].map(x=>({title:raw+" "+x})),
    {grader:"CGC",grade:"10",title:raw+" CGC 10 Pristine"},
    {grader:"BGS",grade:"10",title:raw+" BGS 10 Black Label"}])
    assert.deepEqual(build([receipt(1,bad)]).output,[],JSON.stringify(bad));
});

test("one local read returns only the requested daily track and does not affect price history evidence",async t=>{
  const days = {key:datedKey,id:approved.id,series:{"PSA 10":[["2026-12-01",18001,2]],"CGC 10":[["2026-09-19",1010,1]]}};
  const read = t.mock.method(responseCache,"read",async keys=>{
    assert.deepEqual(keys,[approved.key,datedKey]);
    return new Map([[approved.key,{body:approved,expires:now}],[datedKey,{body:days}]]);
  });
  const result = await chartHistory(target,"PSA 10",undefined,{},()=>assert.fail("unexpected network"));
  assert.equal(read.mock.callCount(),1);
  assert.equal(result.series,undefined);
  assert.deepEqual(result.daily,days.series["PSA 10"]);
  const ctx = {name:"Umbreon VMAX", set:"Evolving Skies", number:"215/203", language:"en", variant:"Holofoil",
    identityStatus:"exact",promoType:"none",edition:"unlimited",finish:"holofoil"};
  assert.deepEqual(matchedTrend(ctx,result,"PSA 10",now).daily,
    [{recordedAt:"2026-12-01",amount:180.01,count:2,basis:"daily"}]);
  assert.equal(matchedTrend(ctx,result,"PSA 9",now),null);
  assert.equal(matchedTrend({...ctx,edition:"first_edition"},result,"PSA 10",now),null);
  assert.deepEqual(matchingMarketSales(ctx,[days,result]),[]);
  for (const change of [{key:approved.key},{id:"pi_1"},{series:{"PSA 9":days.series["PSA 10"]}}])
    assert.equal(trendProjection(target,approved,"PSA 10",{...days,...change}).daily,undefined);
  for (const bad of [[["2025-02-31",1,1]],[["2024-02-26",0,1]],[["2027-01-01",100,1]],
    [["2025-02-01",123,1.5]], [...result.daily,...result.daily]]) {
    const readback = matchedTrend(ctx,{...result,daily:bad},"PSA 10",now);
    assert.deepEqual(readback.daily,[]);
    assert.equal(readback.points.length,1);
  }
});

test("catalog-backed archival descriptors never erase another printing, year or grade",()=>{
  const samples = [
    ["84199","Charizard EX #105","Fire Red & Leaf Green","Ultra Rare",
     "2004 Pokemon Charizard EX 105/112 Fire Red & Leaf Green Holo PSA 9",
     "Charizard EX 105/112 Fire Red Leaf Green World Championships PSA 9"],
    ["138497","Charizard GX #150","Burning Shadows","Rainbow Rare",
     "2017 Charizard GX (Secret) SM Burning Shadows 150/147 Full Art PSA 9",
     "2017 Charizard GX (Secret) SM Burning Shadows 150/145 Full Art PSA 9"],
    ["84193","Charizard #136","Plasma Storm","Ultra Rare",
     "2013 Black & White Shiny Charizard Plasma Storm 136/135 Secret Rare PSA 9",
     "2012 Black & White Shiny Charizard Plasma Storm 136/135 Secret Rare PSA 9"]
  ];
  for (const [tcgplayer_id,name,set,rarity,title,wrong] of samples) {
    const base = {...source, tcgplayer_id, name, set_name:"Pokemon "+set};
    const {key,product} = identifyTrend(base);
    const metadata = {[product.set]:{rarities:{[product.card]:rarity}}};
    const sales = [title,wrong,title+" CGC 8",title+" Reverse Holo",title+" Japanese",
      title+" #789",title+" Shadowless",title.replace("PSA 9","PSA 9.5")].map((s,i)=>
        receipt(i+1,{title:s,grade:"9"}));
    const {output} = saleDays([{...base,sales,count:sales.length}], [{id:base.pokeinvest_id,key}], now, metadata);
    assert.deepEqual(output[0]?.series,{"PSA 9":[["2026-12-01",10011,1]]},name);
  }
});

test("sale-day archives require the exact release, labels and edition despite printing shorthand", () => {
  const card={...source,name:"Charizard [1st Edition] #4",tcgplayer_id:"106999",set_name:"Pokemon Base Set"};
  const target=identifyTrend(card);
  const facts={"english/base-set":{era:"Original Series", rarities:{4:"Holo Rare"},
    cards:{4:{name:"Charizard",stage:"Stage2",hp:120}}}};
  const base="1999 Pokemon Charizard Base Set 1st Edition Shadowless Holo 4/102";
  const accepts=(title,extra={})=>{
    const row=receipt(1,{title,...extra});
    const {counts}=saleDays([{...card,count:1,sales:[row]}],[{...approved,key:target.key}],now,facts);
    return Boolean(counts.graded || counts.raw);
  };
  assert.equal(target.variant,"first-edition-holo");
  assert.ok(accepts(base+" PSA 10"));
  assert.ok(accepts(base+" Stage 2 120 HP PSA 10"));
  assert.ok(accepts(base+" 120HP Ungraded",{grade:null,grader:null}));
  for (const title of [base.replace("1st Edition",""),base.replace("1st Edition","Unlimited"),
      base.replace("Base Set","Base Set 2"),base.replace("4/102","4/130"),
      base.replace("1999","2000"),base+" 90HP",base+" Stage 1",base+" Unlimited",
      base+" Japanese",base+" Reprint",base+" Signed",base+" BGS 10",base+" RAW"]) {
    assert.equal(accepts(title+" PSA 10"),false,title);
  }
  assert.equal(accepts(base+" 120HP PSA 9"),false);
  assert.equal(accepts(base+" PSA 10",{grade:null,grader:null}),false);
  assert.equal(accepts(base+" 120HP PSA 10"),true);
  facts["english/base-set"].cards[4].name="Blastoise";
  assert.equal(accepts(base+" 120HP PSA 10"),false);
  assert.equal(datedKey,"market-days:v3:english/evolving-skies/215/holo");
});

test("retail descriptors do not erase mismatched numbers, grades or prints",()=>{
  for (const title of ["Pokémon Company Umbreon VMAX Alt FA Evolving Skies 215/203",
      "Nintendo Umbreon VMAX Evolving Skies Alternative Art 215/203", raw+" Pokemon Card Game"]) {
    const accepts=text=>build([receipt(1,{title:text+" PSA 10"})]).counts.graded===1;
    assert.ok(accepts(title),title);
    for(const extra of [" 215/210"," JP"," PSA 9"," Lot"," Gold"," Reverse Holo"," Replica"])
      assert.equal(accepts(title+extra),false,extra);
  }
});
