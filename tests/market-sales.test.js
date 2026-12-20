import test from "node:test";
import assert from "node:assert/strict";
import archive from "../api/market-sales.js";
import { responseCache } from "../lib/response-cache.js";
import { marketBucket, matchingMarketSales, combineSaleHistory, saleCalendar, extendGradedHistory, settlementUrl, matchingReferences, marketReferenceKey } from "../lib/market-sales.js";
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

test("gallery receipts retain the release's prefixed collector number", () => {
  const card = {...exact, canonicalId:"tcgdex:en:swsh4.5sv-SV098", name:"Oranguru",
    set:"Shining Fates Shiny Vault", year:2021, number:"SV098/122", language:"en"};
  const row = {...trade, name:card.name, set:"Shining Fates", year:2021, number:"SV098/SV122",
    language:"en", printingSource:"cardcorpus", dexId:"swsh4.5sv-SV098"};
  assert.equal(marketBucket(card), "en.sv098.cgc.9");
  assert.equal(matchingMarketSales(card, [row], now).length, 1);
  for (const edit of [{number:"SV098/SV123"}, {number:"SV098/123"}, {number:"098"}, {grade:"8.5"},
    {canonicalId:"tcgdex:en:swsh4.5sv-SV099"}, {edition:"unknown"}, {finish:"reverse_holofoil"}]) {
    assert.equal(matchingMarketSales({...card,...edit}, [row], now).length, 0, JSON.stringify(edit));
  }
});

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
  assert.equal(mica.amount,15.66); // ($9.99 + $21.00 + $15.99) / 3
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
  const single = await invoke(good);
  assert.deepEqual(single.body,{sales:[trade]});
  assert.equal(single.headers["CDN-Cache-Control"], "public, max-age=300");
  assert.equal(single.headers["Cache-Control"], single.headers["CDN-Cache-Control"]);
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

test("numbered promo receipts require the right release, label, language and local number", () => {
  const card = {...exact, canonicalId:"tcgdex:en:mep-023", name:"Mega Charizard X ex", set:"MEP Black Star Promos",
    number:"023", language:"en", year:2025, promoType:"black_star"};
  const row = {...trade, issue:"mep", name:card.name, set:"ME Black Star Promos", year:2025,
    number:"023", language:"en", printingSource:"cardcorpus", dexId:"mep-023"};
  assert.equal(marketBucket(card), "en.mep23.cgc.9");
  assert.equal(marketReferenceKey(card), null);
  assert.equal(matchingMarketSales(card, [row,row], now).length, 1);
  for (const diff of [{set:"SV Black Star Promos"}, {canonicalId:"tcgdex:en:mep-024"}, {year:2024},
    {promoType:"staff"}, {number:"023/132"}, {number:"023/"}, {qualifier:"OC"}, {cardState:"raw"},
    {variant:"Jumbo Holofoil"}, {edition:"unknown"}, {tcgplayerId:false}]) {
    assert.equal(matchingMarketSales({...card,...diff}, [row], now).length, 0, JSON.stringify(diff));
  }
  assert.equal(matchingMarketSales(card, [{...row, issue:undefined},{...row, dexId:"svp-023"}], now).length, 0);
  const jp = {...exact, canonicalId:"tcgdex:ja:SV-P-197", name:"ピカチュウ", set:"SV-P Promos", number:"197/SV-P",
    year:2022, finish:"non_holo", variant:"Normal"};
  const jpRow = {...trade, issue:"jsvp", name:"Pikachu", nativeName:jp.name, set:"Scarlet & Violet Promos",
    year:2024, number:jp.number, printingSource:"cardcorpus", dexId:"SV-P-197", finish:"non_holo"};
  assert.equal(marketBucket(jp), "ja.jsvp197.cgc.9");
  assert.equal(matchingMarketSales(jp,[jpRow],now).length,1);
  for (const number of ["197/M-P","197/165","197/025","197/SV-P/1"]) {
    assert.equal(matchingMarketSales({...jp,number},[jpRow],now).length,0);
  }
});

test("a short Gem Pack number or a different foil pattern never supplies a comp", () => {
  const card = {...exact, canonicalId:"cn-gem-2-0605", set:"Gem Pack Volume 2", name:"Umbreon", number:"06 05",
    language:"zh-cn", variant:"Stars Holo", year:2025};
  const row = {...trade, issue:"gpb", special:"stars", name:card.name, set:card.set, year:2025, language:"zh-cn",
    number:"0605/15", printingSource:"cardcorpus"};
  assert.equal(marketBucket(card), "zh-cn.gpb605.cgc.9");
  assert.equal(matchingMarketSales(card,[row],now).length,1);
  for (const diff of [{number:"06"},{number:"605"},{number:"0605/14"},{number:"0606/15"},
    {variant:"Holofoil"},{variant:"Geometric pattern holofoil"},{set:"Gem Pack Volume 1"}]) {
    assert.equal(matchingMarketSales({...card,...diff},[row],now).length,0,JSON.stringify(diff));
  }
});

test("reviewed product IDs split stamped sales from regular, staff, and oversized printings", async () => {
  const { readFile } = await import("node:fs/promises");
  const { marketProduct } = await import("../lib/market-catalog.js");
  const { specials } = JSON.parse(await readFile(new URL("../scripts/card-finishes.json", import.meta.url)));
  const surfaces = {holofoil:"Holofoil", cosmos_holofoil:"Cosmos Holofoil", reverse_holofoil:"Reverse Holofoil", non_holo:"Normal"};
  for (const [set,setYear,entries] of Object.values(specials)) {
    for (const [sku,name,number,year,finish,special] of Object.values(entries)) {
      const promoType = special === "holo-staff-prerelease" ? "staff" : special === "unlimited-holo-prerelease" ? "prerelease" : "none";
      const properties = { name,set,number,finish, language:"en" };
      const card = { ...exact,...properties,canonicalId:"canonical-" + sku,tcgplayerId:sku,promoType,variant:surfaces[finish],year:setYear };
      const row = { ...trade,...properties,printingSource:"cardcorpus",sku,special,year,setYear };
      assert.equal(marketProduct(Number(sku)),special);
      assert.equal(marketBucket(card),"en.sku"+sku+".cgc.9",sku);
      assert.equal(marketReferenceKey(card),null);
      assert.equal(matchingMarketSales(card,[row],now).length,1,sku);
      for (const diff of [{tcgplayerId:undefined},{tcgplayerId:"123456"},{tcgplayerId:false},{number:"999/999"},
        {language:"ja"},{variant:"Holofoil Jumbo"},{finish:"unknown"},{promoType:"unknown"},{year:1991}]) {
        assert.equal(matchingMarketSales({...card,...diff},[row],now).length,0,sku+" "+JSON.stringify(diff));
      }
      assert.equal(matchingMarketSales(card,[{...row, special:""},{...row, sku:undefined}],now).length,0);
    }
  }
  const base = {...exact,canonicalId:"svp-210",number:"210",language:"en",name:"Tornadus",set:"SV Black Star Promos",
    year:2025,tcgplayerId:"644835"};
  const regular = {...trade,set:base.set,issue:"svp",language:"en",number:"210",name:"Tornadus",year:2025,
    printingSource:"cardcorpus",regularProduct:"644835"};
  const stamped = {...regular,issue:undefined,sku:"644836",special:"holo-pokemon-center-stamp",setYear:2023};
  assert.equal(matchingMarketSales(base,[regular],now).length,1);
  assert.equal(matchingMarketSales(base,[stamped],now).length,0);
  assert.equal(matchingMarketSales({...base,tcgplayerId:"644836"},[regular],now).length,0);
  assert.equal(matchingMarketSales({...base,tcgplayerId:"644836"},[stamped],now).length,1);
  assert.equal(matchingMarketSales({...base,tcgplayerId:"644832"},[regular],now).length,0);
});

test("catalog ID and language anchor old Japanese names and reprints", () => {
  const card = {...exact, canonicalId:"tcgdex:ja:E2-075", name:"脱力感ガード", set:"地図にない町", year:2002,
    number:"075/92", finish:"non_holo", variant:"Normal", edition:"first_edition"};
  const row = {...trade, name:"Weakness Guard", set:"The Town on No Map", nativeName:"ウィークカバー",
    nativeSet:card.set, year:2002, number:"075/092", finish:"non_holo", edition:card.edition,
    printingSource:"cardcorpus", dexId:"E2-075"};
  assert.equal(matchingMarketSales(card,[row],now).length,1);
  for (const diff of [{canonicalId:"tcgdex:ja:E1-075"},{year:2001},{number:"075/91"},{name:"Guard"},
    {set:"Other"},{edition:"unlimited"}]) {
    assert.equal(matchingMarketSales({...card,...diff},[row],now).length,0,JSON.stringify(diff));
  }
});

test("an exact PkmnPrices eBay comp and two independent graded receipts can form one MICA Price", () => {
  const card = {...exact, canonicalId:"mep-024", number:"024", name:"Oricorio ex", set:"ME Black Star Promos",
    year:2025, grade:"9", grader:"PSA", language:"en"};
  const validatedContext = {...card, clientId:card.canonicalId, gradeQualifier:"", providerCardId:"10195",
    canonicalValidated:true, completedSaleValidated:true};
  const ebay = {provider:"pkmnprices", providerSaleId:"123456789012", source:"ebay",
    sourceUrl:"https://www.ebay.com/itm/123456789012", title:"Oricorio ex ME Black Star Promos 024 Holofoil PSA 9",
    attribution:"exact", gradingCompany:"PSA", grade:"9", gradeQualifier:null, printing:"Holofoil", language:"English",
    currency:"USD", amount:17, soldAt:"2026-12-09", ingestedAt:"2026-12-11T00:00:00Z", saleType:"auction"};
  const marketSales = [trade,second].map(t => ({...t, name:card.name, set:card.set, year:2025, issue:"mep", language:"en",
    number:"024", grader:"PSA", dexId:"mep-024", printingSource:"cardcorpus"}));
  const options = {now,validatedContext,marketSales,retrievedAt:"2026-12-12T00:00:00Z"};
  const estimate = micaSlabPrice([ebay],card,options);
  assert.equal(estimate?.sales,3);
  assert.equal(estimate.markets,3);
  assert.equal(estimate.amount,16); // ($9.99 + $21.00 + $17.00) / 3
  assert.equal(micaSlabPrice([],card,options),null);
  assert.equal(micaSlabPrice([ebay],{...card,grade:"10"},options),null);
  assert.equal(micaSlabPrice([ebay],card,{...options,marketSales:[marketSales[0],marketSales[0]]}),null);
});

test("historical catalog transliterations and abbreviated LV.X titles are local to their exact release", () => {
  for (const [language, dexId, year, number, name, set, nativeName, nativeSet, display, group] of [
    ["en","dp7-98",2008,"98/100","Machamp LV.X","Stormfront",null,null,"Machamp","Stormfront"],
    ["ja","E5-011",2002,"011/088","Venonat","Mysterious Mountains","コンパン","神秘なる山","ヴェノナト","神秘なる山"],
    ["ja","E1-019",2001,"019/128","Gastly","Expedition Expansion","ゴース","第1弾 基本拡張パック","ガストリー","基本拡張パック"],
  ]) {
    const edition = language === "ja" ? "first_edition" : "unlimited";
    const finish = language === "ja" ? "non_holo" : "holofoil";
    const row = {...trade, language, dexId, year, number, name, set, nativeName, nativeSet, edition, finish,
      printingSource:"cardcorpus"};
    const card = {...exact, language, number, year, edition, finish, name:display, set:group,
      canonicalId:"tcgdex:"+language+":"+dexId, variant:language === "ja" ? "Normal" : "Holofoil"};
    assert.equal(matchingMarketSales(card, [row], now).length, 1, dexId);
    for (const patch of [{dexId:dexId+"0"}, {year:year+1}, {number:"122/150"}, {edition:"shadowless"},
      {name:"Unrelated"}, {printingSource:""}])
      assert.deepEqual(matchingMarketSales(card, [{...row, ...patch}], now), [], dexId + JSON.stringify(patch));
  }
});

test("abbreviated titles are pinned to an exact slot, year and catalog release", () => {
  const check = (row, card, conflicts) => {
    const matches = (sale, item) => matchingMarketSales(item,[sale],now).length;
    assert.equal(matches(row,card),1,row.dexId);
    for (const bad of [{grade:"7"}, {finish:row.finish === "non_holo" ? "holofoil" : "non_holo"}, {edition:"shadowless"},
      {dexId:row.dexId+"a"}, {printingSource:""}, ...conflicts]) {
      assert.equal(matches({...row,...bad},card),0,row.dexId+" "+JSON.stringify(bad));
    }
    assert.equal(matches(row,{...card,canonicalId:"other"}),0);
    assert.equal(matches(row,{...card,number:"1/100"}),0);
    assert.equal(matches(row,{...card,set:"Other"}),0);
    assert.equal(matches({...row,year:2004},{...card,year:2004}),0);
  };
  for (const [release,set,first,names] of [
    ["dp6","Legends Awakened",140,["Azelf","Gliscor","Magnezone","Mesprit","Mewtwo","Rhyperior","Uxie"]],
    ["dp7","Stormfront",96,["Dusknoir","Heatran","Machamp","Raichu","Regigigas"]],
  ]) {
    for (const [i,name] of names.entries()) {
      const dexId = release+"-"+(first+i);
      const shared = {number:(first+i)+"/"+(first+names.length-1),year:2008,language:"en",set};
      check({...trade,...shared,dexId,printingSource:"cardcorpus",name:name+" LV.X"},
        {...exact,...shared,name,canonicalId:"tcgdex:en:"+dexId},[{name:name+" ex"}, {name:"Machoke LV.X"}]);
    }
  }
  for (const [dexId,name,display,nativeName,set,nativeSet,catalogSet,year,number] of [
    ["E1-012","Magikarp","Magikarp","コイキング","Expedition Expansion","第1弾 基本拡張パック","基本拡張パック",2001,"012/128"],
    ["E1-086","Mewtwo","mewtwo","ミュウツー","Expedition Expansion","第1弾 基本拡張パック","基本拡張パック",2001,"086/128"],
    ["E5-067","Ursaring","ウルサリング","リングマ","Mysterious Mountains","神秘なる山","神秘なる山",2002,"067/088"]
  ]) {
    const info = {edition:"first_edition",finish:"non_holo",year,number};
    check({...trade,...info,name,set,dexId,nativeName,nativeSet,printingSource:"cardcorpus"},
      {...exact,...info,name:display,set:catalogSet,variant:"Normal",canonicalId:"tcgdex:ja:"+dexId},
      [{nativeName:"ピカチュウ"}, {nativeSet:"別のセット"}, {set:"Other"}, {name:"Wrong"}]);
  }
  const row = {...trade,name:"Togetic",set:"The Town on No Map",year:2002,number:"062/092",edition:"first_edition",
    dexId:"E2-062",nativeName:"トゲチック",nativeSet:"地図にない町",printingSource:"cardcorpus"};
  check(row,{...exact,name:"togetic -062/092",set:"地図にない町",edition:"first_edition",year:2002,
    number:"062/92",canonicalId:"tcgdex:ja:E2-062"},[{nativeName:"トゲピー"}, {nativeSet:"基本拡張パック"}]);
});

test("daily market calendar adds missing USD dates without mixing or recounting overlapping medians", () => {
  const days = Object.freeze([Object.freeze({recordedAt:"2026-04-12",amount:218,count:3,basis:"daily"})]);
  const receipt = (id, day, amount, sourceMarket="collectorcrypt") => ({
    transactionKey:id, sourceMarket, amount, currency:"USD", soldAt:day+"T02:22:00Z"
  });
  const extra = receipt("c","2026-05-15",83);
  const timeline = saleCalendar(days, [
    receipt("a","2026-04-12",931),receipt("b","2026-05-15",29), extra, extra,
    receipt("d","2026-02-02",96,"magiceden"),receipt("e","2026-02-01",5,"ebay"),
    receipt("f","2026-03-03",null),
  ]);
  assert.deepEqual(timeline,[
    {recordedAt:"2026-02-02",amount:96,count:1,basis:"daily",venue:"Magic Eden"},
    days[0],
    {recordedAt:"2026-05-15",amount:56,count:2,basis:"daily",venue:"Collector Crypt"},
  ]);
  assert.equal(days.length,1);
  assert.equal(saleCalendar(days,[receipt("a","2026-04-12",931)]),days);
  assert.deepEqual(saleCalendar([], [extra]),[]);
});

test("a daily median fills a missing UTC sale date without duplicating or changing any receipt", () => {
  const day = {recordedAt:"2026-02-20", basis:"daily", amount:900, count:4};
  const receipts = [{recordedAt:"2026-02-22T00:00:00Z", granularity:"daily_median", amount:1000,
    saleCount:1, currency:"USD", observations:[{amount:1000}]}];
  const copy = structuredClone(receipts);
  const result = extendGradedHistory(receipts, [day, {...day,recordedAt:"2026-02-22"}], now);
  assert.deepEqual(receipts, copy);
  assert.equal(result.length, 2);
  assert.equal(result[1], receipts[0]);
  assert.equal(result[0].amount, 900);
  assert.equal(result[0].saleCount, 4);
  assert.equal(result[0].summarySource, "pokeinvest");
  assert.equal(result[0].observations, undefined);
  assert.equal(extendGradedHistory(result, [day], now), result);
  assert.deepEqual(extendGradedHistory([], [day], now), []);
  for (const change of [{amount:0},{amount:NaN},{basis:"last"},{basis:"median"},{count:0},
    {recordedAt:"2026-02-30"},{recordedAt:"2027-03-01"},{recordedAt:"2026-02-20T00:00:00Z"},{venue:"Tensor"}]) {
    assert.equal(extendGradedHistory(receipts, [{...day, ...change}], now),receipts);
  }
  assert.equal(extendGradedHistory(receipts,[day,day],now),receipts);
  for (const change of [{currency:"EUR"}, {granularity:"snapshot"}]) {
    const other = [{...receipts[0], ...change}];
    assert.equal(extendGradedHistory(other, [day], now),other);
  }
});
