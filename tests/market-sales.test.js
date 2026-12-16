import test from "node:test";
import assert from "node:assert/strict";
import archive from "../api/market-sales.js";
import { responseCache } from "../lib/response-cache.js";
import { marketBucket, matchingMarketSales, combineSaleHistory, settlementUrl, matchingReferences, marketReferenceKey } from "../lib/market-sales.js";
import { micaSlabPrice, safeMarketSourceUrl } from "../lib/pricing.js";

const now = Date.parse("2026-12-12T21:00:00Z");
const exact = { canonicalId:"ja-s12a-019", identityStatus:"exact", cardState:"graded", language:"ja", name:"Entei V",
  set:"VSTAR Universe", number:"19/172", finish:"holofoil", edition:"unlimited", promoType:"none", variant:"Holofoil",
  grader:"CGC", grade:"9", qualifier:"", currency:"USD" };
const trade = { venue:"collectorcrypt", id:"a".repeat(87)+":2", mint:"b".repeat(44), soldAt:"2026-12-11T13:15:22Z",
  micros:10_000_000, currency:"USDC", usdRate:0.99945303, saleType:"purchase", name:"Entei V", set:"VSTAR Universe",
  year:2022, number:"019", language:"ja", finish:"holofoil", edition:"unlimited", special:"", grader:"CGC", grade:"9", qualifier:"" };
const second = { ...trade, id:"e".repeat(87)+":2", mint:"c".repeat(44), venue:"magiceden", micros:undefined,
  lamports:350_000_000, currency:"SOL", usdRate:60, soldAt:"2026-12-10T13:15:22Z" };

test("Japanese catalog titles accept complete translated labels only in the correct release", () => {
  const ja = {...exact, canonicalId:"tcgdex:ja:S12a-019", name:"エンテイV", set:"VSTARユニバース"};
  assert.equal(matchingMarketSales(ja, [trade], now).length, 1);
  assert.equal(matchingMarketSales(ja, [{...trade, set:"High Class Pack VSTAR Universe"}], now).length, 1);
  for (const difference of [
    {name:"エンテイ"}, {name:"エンテイVSTAR"}, {name:"かがやくエンテイV"}, {canonicalId:"tcgdex:ja:SV2a-019"},
    {number:"19/175"}, {set:"ポケモンカード151"}, {language:"en"}, {qualifier:"Pristine"}, {finish:"reverse_holofoil"},
  ]) assert.equal(matchingMarketSales({...ja, ...difference}, [trade], now).length, 0, JSON.stringify(difference));
  assert.equal(matchingMarketSales(ja, [{...trade, year:2021}], now).length, 0);
  for (const [code, year, set, local, number, name, translated] of [
    ["SV2a", 2023, "Pokemon 151", "ポケモンカード151", "168", "Charmander", "ヒトカゲ"],
    ["SV1a", 2023, "Triplet Beat", "トリプレットビート", "100", "Boss's Orders", "ボスの指令（ゲーチス）"],
    ["SV4a", 2023, "Shiny Treasure EX", "シャイニートレジャーex", "350", "Iono", "ナンジャモ"],
    ["SV9a", 2025, "Heat Wave Arena", "熱風のアリーナ", "044", "Cynthia's Garchomp EX", "シロナのガブリアスex"],
    ["M3", 2026, "Nullifying Zero", "ムニキスゼロ", "088", "Probopass", "ダイノーズ"],
    ["M2a", 2025, "Mega Dream EX", "MEGAドリームex", "246", "Mega Dragonite ex", "メガカイリューex"],
    ["SM12a", 2019, "Tag Team GX All Stars", "TAG TEAM GX タッグオールスターズ", "177", "Espeon & Deoxys GX", "エーフィ&デオキシスGX"],
  ]) {
    const context = {...ja, canonicalId:"tcgdex:ja:" + code + "-" + number, name:translated, set:local, number};
    const row = {...trade, name, number, set, year};
    assert.equal(matchingMarketSales(context, [row], now).length, 1, code);
    assert.equal(matchingMarketSales(context, [{...row, name:"N's "+name}], now).length, 0);
  }
});

test("English gallery numbers and expansion aliases require the same printing", () => {
  for (const [id, year, name, set, number, label, expansion, printed] of [
    ["swsh12.5gg-GG38", 2023, "Suicune V", "Crown Zenith Galarian Gallery", "GG38/70", "Suicune V", "Sword and Shield Crown Zenith", "GG38/GG70"],
    ["sma-SV46", 2019, "Leafeon-GX", "Hidden Fates Shiny Vault", "SV46/94", "Leafeon GX", "Sun & Moon Hidden Fates", "SV46/SV94"],
    ["ex15-62", 2006, "Seel δ", "Dragon Frontiers", "62/101", "Seel", "EX Dragon Frontiers", "62"],
  ]) {
    const card = {...exact, canonicalId:"tcgdex:en:"+id, language:"en", name, set, number};
    const row = {...trade, year, name:label, set:expansion, number:printed, language:"en"};
    assert.equal(matchingMarketSales(card, [row], now).length, 1, id);
    for (const patch of [{year:year-1}, {set:"Dragon"}, {name:label+" V"}, {number:"TG38/TG30"},
      {number:printed.split("/")[0]+"/99"}, {edition:"first_edition"}, {grade:"9.5"}, {micros:-10}])
      assert.deepEqual(matchingMarketSales(card,[{...row,...patch}],now), [], id+JSON.stringify(patch));
    assert.deepEqual(matchingMarketSales({...card,canonicalId:"tcgdex:en:swsh1-01"},[row],now),[]);
  }
});

test("Celebrations reprints use their original number only within the exact Classic Collection", () => {
  const card = {...exact, language:"en", name:"Blastoise", set:"Celebrations Classic Collection",
    number:"CC001/25", canonicalId:"tcgdex:en:cel25cc-CC001"};
  const row = {...trade, language:"en", name:card.name, set:card.set, year:2021, number:"2/102"};
  assert.equal(marketBucket(card), "en.2.cgc.9");
  assert.equal(matchingMarketSales(card, [row], now).length, 1);
  for (const patch of [{number:"2/130"}, {set:"Base Set"}, {year:1999}, {edition:"shadowless"}])
    assert.deepEqual(matchingMarketSales(card, [{...row, ...patch}], now), []);
  for (const patch of [{canonicalId:"tcgdex:en:cel25cc-CC002"}, {number:"CC002"}, {number:"CC001/99"},
    {canonicalId:"tcgdex:en:cel25cc-CC002",number:"2/102"}, {canonicalId:17}])
    assert.deepEqual(matchingMarketSales({...card, ...patch}, [row], now), []);
});

test("the market key only selects a bucket, never the comparable", () => {
  assert.equal(marketBucket(exact), "ja.19.cgc.9");
  assert.equal(marketBucket({...exact, qualifier:null}), null);
  assert.equal(marketBucket({...exact, identityStatus:"needs_review"}), null);
  const sales = matchingMarketSales(exact, [trade, trade, second], now);
  assert.equal(sales.length, 2);
  assert.deepEqual(sales.map(s => [s.amount,s.settledAmount,s.settledCurrency]), [[9.99,10,"USDC"], [21,0.35,"SOL"]]);
  for (const changes of [{grade:"9.5"}, {name:"Entei"}, {special:"master ball"}, {number:"19/171"}, {language:"en"},
    {number:"TG19"}, {year:2021}, {set:"Crown Zenith"}, {grader:"PSA"}, {qualifier:"pristine"}, {edition:"first_edition"},
    {finish:"non_holo"}, {micros:0}, {micros:1.1}, {soldAt:"2026-12-13T19:00:00Z"}, {saleType:"listing"},
    {id:"javascript:alert(1)"}, {currency:"USD"}, {venue:"other"}]) {
    assert.equal(matchingMarketSales({...exact,year:2022}, [{...trade,...changes}],now).length,0,JSON.stringify(changes));
  }
  assert.deepEqual(matchingMarketSales(exact,[trade,{...trade,micros:200000}],now),[]);
  assert.equal(settlementUrl("https://invalid.test"), null);
  assert.equal(safeMarketSourceUrl("https://explorer.solana.com/tx/bad","magiceden"),null);
  assert.equal(safeMarketSourceUrl(settlementUrl(second.id),"magiceden"),settlementUrl(second.id));
  assert.equal(matchingMarketSales(exact,[{...trade, usdRate:null}],now)[0].amount,null);
});

test("reverse patterns, grader labels and raw condition stay separate", () => {
  const printed = {...exact,finish:"reverse_holofoil",grade:"10",variant:"Master Ball Reverse Holo",qualifier:"Pristine"};
  const row = {...trade,grade:"10",finish:"reverse_holofoil",special:"master ball",qualifier:"pristine"};
  assert.equal(matchingMarketSales(printed,[row],now).length,1);
  for (const patch of [{variant:"Poke Ball Reverse Holo"},{variant:"Reverse Holofoil"},{qualifier:""},{qualifier:null},
    {qualifier:"Perfect"},{variant:"Master Ball Reverse Holo Stamped"},{promoType:"unknown"},{cardState:"raw"}])
    assert.deepEqual(matchingMarketSales({...printed,...patch},[row],now),[]);
});

test("an extra settled sale reweights a daily median exactly once and retains the receipt",()=>{
  const observed = [100,150].map((amount, i) => ({amount,recordedAt:"2026-12-11",currency:"USD",providerVariantId:"ebay:"+i}));
  const primary = [{ currency:"USD", observations:observed, amount:125 }];
  const days = combineSaleHistory(primary,matchingMarketSales(exact,[trade,trade,second],now));
  assert.deepEqual(days.map(p=>[p.amount,p.saleCount]), [[21,1],[100,3]]);
  assert.equal(days[0].observations[0].sourceUrl,settlementUrl(second.id));
  assert.equal(primary[0].amount,125);
  assert.equal(combineSaleHistory(primary,matchingMarketSales(exact,[{...trade,usdRate:null}],now)),primary);
});

test("MICA Price requires three independent recent exact sales and never counts the same token twice",()=>{
  const third = {...trade,id:"f".repeat(87)+":0",mint:"d".repeat(44),micros:16_000_000};
  const options = {marketSales:[third,second,trade],now};
  const mica = micaSlabPrice([],exact,options);
  assert.equal(mica.sales,3);
  assert.equal(mica.markets,2);
  assert.equal(mica.amount,15.99);
  assert.equal(micaSlabPrice([],{...exact,qualifier:"OC"},options),null);
  assert.equal(micaSlabPrice([],{...exact,currency:"EUR"},options),null);
  assert.equal(micaSlabPrice([],exact,{...options,now:now+32*86400000}),null);
  assert.equal(micaSlabPrice([],exact,{now,marketSales:[third,second,{...trade,mint:second.mint}]}),null);
});

test("reference prices require an exact product and never become settlements", () => {
  const card = { ...exact, canonicalId:"swsh7-215", name:"Umbreon VMAX", set:"Evolving Skies", number:"215/203",
    language:"en", cardState:"raw", tcgplayerId:246723, condition:"Near Mint" };
  const track = { name:card.name, set:card.set, number:card.number, language:"en", sku:"246723", finish:"holofoil",
    source:"tcgplayer", path:"/card/pokemon/evolving-skies/215-umbreon-vmax-psa-10-c0663a17", grader:"RAW",
    grade:"0", currency:"USD", condition:"Near Mint", points:[["2026-12-10",19000],["2026-12-10",19000],
      ["2026-12-09",18000],["2027-01-01",4200],["2026-02-30",600],["bad",15],["2026-12-09",-100]] };
  assert.equal(marketReferenceKey(card),"en.215.raw.0");
  assert.deepEqual(matchingReferences(card,[track],now)[0].points.map(p=>p.amount),[180,190]);
  assert.deepEqual(matchingMarketSales(card,[track],now),[]);
  for (const change of [{grade:"9"},{name:"Umbreon"},{sku:"246722"},{condition:"Lightly Played"},{language:"ja"},
      {number:"215/205"},{finish:"reverse_holofoil"},{source:"ebay"},{path:"//evil.example/"}])
    assert.deepEqual(matchingReferences(card,[{...track,...change}],now),[]);
  for (const change of [{edition:"first_edition"},{variant:"Promo"},{catalogMatchPending:true},{identityStatus:"partial"}])
    assert.deepEqual(matchingReferences({...card,...change},[track],now),[]);
  const sealed = {cardState:"sealed",tcgplayerId:644298, name:"Mega Evolution Booster Box",language:"en"};
  const retail = {sku:"644298",name:sealed.name,market:"AU",currency:"AUD",language:"en",source:"tcgprices",
    points:[["2026-12-09",35000,1]]};
  assert.equal(marketReferenceKey(sealed),"sealed.644298");
  assert.equal(matchingReferences(sealed,[retail],now)[0].points[0].amount,350);
  for (const change of [{currency:"USD"},{market:"US"},{sku:"644291"},{points:[["2026-12-10",0,2]]},
      {language:"ja"},{name:"Mega Evolution Booster Pack"}])
    assert.deepEqual(matchingReferences(sealed,[{...retail,...change}],now),[]);
});

test("Japanese reference series require the actual label, grader and matching currency", () => {
  const card = {...exact, canonicalId:"tcgdex:ja:S6a-095",name:"ブラッキーVMAX",set:"イーブイヒーローズ",number:"095/069",
    grader:"BGS",grade:"10",qualifier:"Black Label"};
  const row = { name:"Umbreon VMAX",set:"Eevee Heroes",number:"95/69",language:"ja",year:2021,special:"",
    finish:"holofoil",edition:"unlimited",grader:"BGS",grade:"10",qualifier:"black label",source:"site_a",
    path:"/card/pokemon/eevee-heroes/95-umbreon-vmax-psa-10-japanese-f6aea4cc",currency:"USD",points:[["2026-12-10",123400]] };
  assert.equal(matchingReferences(card,[row],now)[0]?.points[0].amount,1234);
  for (const change of [{grader:"PSA"},{qualifier:""},{grade:"9"},{qualifier:null},{language:"en"},{year:2024}])
    assert.deepEqual(matchingReferences({...card,...change},[row],now),[]);
  assert.deepEqual(matchingReferences(card,[{...row,currency:"JPY"}],now),[]);
  assert.deepEqual(matchingReferences(card,[{...row,source:"site_s",currency:"JPY"}],now).map(s=>s.points[0].amount),[123400]);
});

test("market reads keep independent prices out of receipt buckets", async t=>{
  const marker = {source:"tcgprices",sku:"644298"};
  const read = t.mock.method(responseCache, "read", async keys => {
    assert.deepEqual(keys,["public-sales:v1:en.215.raw.0","market-references:v1:sealed.644298","market-references:v1:en.215.raw.0"]);
    return new Map([[keys[1],{body:{series:[marker]}}]]);
  });
  const res = {setHeader(){},status(n){this.code=n;return this;},json(data){this.body=data;}};
  await archive({method:"GET",query:{keys:"sealed.644298,en.215.raw.0"},headers:{}},res);
  assert.deepEqual(res.body,{buckets:{"sealed.644298":[],"en.215.raw.0":[]},references:{"sealed.644298":[marker]}});
  for (const keys of ["sealed.0","sealed.002","sealed.644298?token=x","sealed.123456789012","sealed.1.psa.9"]) {
    await archive({method:"GET",query:{keys},headers:{}},res);
    assert.equal(res.code,400);
  }
  assert.equal(read.mock.callCount(),1);
});

test("public read is isolated from paid requests on hits, misses, malformed input and errors", async t=>{
  const read = t.mock.method(responseCache, "read", async keys => {
    assert.deepEqual(keys, ["public-sales:v1:ja.19.cgc.9"]);
    return new Map([[keys[0], {body:{[trade.id]:trade, malformed: trade}}]]);
  });
  const network = t.mock.method(globalThis,"fetch",()=>{throw new Error("Unexpected network request");});
  const invoke = async query=>{
    const res = {headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},json(data){this.body=data;}};
    await archive({method:"GET",query,headers:{}},res);
    return res;
  };
  const good = {keys:"ja.19.cgc.9"};
  assert.deepEqual((await invoke(good)).body,{sales:[trade]});
  read.mock.mockImplementationOnce(async keys => {
    assert.deepEqual(keys,["public-sales:v1:ja.19.cgc.9","public-sales:v1:en.5.psa.10","market-references:v1:en.5.psa.10"]);
    return new Map([[keys[0], {body:{[trade.id]:trade}}],[keys[2],{body:{series:[{source:"site_a"}]}}]]);
  });
  assert.deepEqual((await invoke({keys:"ja.19.cgc.9,en.5.psa.10"})).body,
    {buckets:{"ja.19.cgc.9":[trade],"en.5.psa.10":[]},references:{"en.5.psa.10":[{source:"site_a"}]}});
  for (const query of ["ja.19.cgc.9,ja.19.cgc.9","ja.19.cgc.9,en.5.cgc.11",Array.from({length:17},(_,i)=>"en."+i+".psa.9").join(",")])
    assert.equal((await invoke({keys:query})).code,400);
  assert.equal(read.mock.callCount(),2);
  for (const bad of ["..","foo","en.1.psa.11",["en.1.psa.10"],"ja.001.cgc.99"]) assert.equal((await invoke({keys:bad})).code,400);
  assert.equal((await invoke({...good,lookups:"[]"})).code,400);
  read.mock.mockImplementation(async()=>new Map());
  assert.deepEqual((await invoke(good)).body,{sales:[]});
  read.mock.mockImplementation(async()=>{ throw new Error("Cache unavailable"); });
  assert.equal((await invoke(good)).code,503);
  assert.equal(read.mock.callCount(),4);
  assert.equal(network.mock.callCount(),0);
});
