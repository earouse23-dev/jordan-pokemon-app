import {test} from "node:test";
import assert from "node:assert/strict";
import {catalogEntry, confirmedGrade, saleDays} from "../scripts/build-sale-days.mjs";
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
  // A later accepted offer can correct an earlier listing price. Neither
  // observation is independent, whichever version appears on the first page.
  const corrected = {...row,sale_type:"best_offer",list_price_usd:row.price_usd,price_usd:90};
  assert.equal(build([corrected]).counts.graded,1);
  for (const revision of [corrected,{...row,outlier:true},
      {...corrected,price_usd:85,list_price_usd:90}]) {
    const prior = revision.price_usd===85 ? corrected : row;
    for (const order of [[prior,revision],[revision,prior]]) {
      const conflict = build(order);
      assert.equal(conflict.counts.conflict,1);
      assert.deepEqual(conflict.output,[]);
    }
  }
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
  assert.equal(datedKey,"market-days:v11:english/evolving-skies/215/holo");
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

test("earlier receipts extend the exact grade without moving the estimate floor or other editions", () => {
  const first = "2021-11-20";
  const {output:[archive]} = build([
    receipt(1,{date:first}),receipt(2,{date:"2021-01-30"}),receipt(3,{date:"2015-04-30"})
  ]);
  const ctx = {name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",language:"en",
    variant:"Holofoil",identityStatus:"exact",promoType:"none",edition:"unlimited",finish:"holofoil"};
  assert.deepEqual(archive.series["PSA 10"],[[first,10011,1]]);
  const read = (source, grade = "PSA 10") => trendProjection(target,approved,grade,source);
  assert.equal(read({...archive,key:archive.key.replace(":v11:",":v10:")}).daily,undefined);
  const view = read(archive);
  assert.deepEqual(view.starts,[first,"2022-10-09"]);
  const other = read(archive,"CGC 10");
  assert.deepEqual(other.starts,view.starts);
  assert.equal(other.daily,undefined);
  assert.equal(other.points[0][0],"2022-10-09");
  const result = matchedTrend(ctx,view,"PSA 10",now);
  assert.equal(result.daily[0].recordedAt,first);
  assert.equal(result.points[0].recordedAt,"2022-01-09");
  assert.equal(matchedTrend(ctx,{...view,points:[[first,123,4,90,"median"]]},"PSA 10",now),null);
  for (const invalid of [{id:"pi_1"}, {key:datedKey+"-extra"},
      {series:{"PSA 10":[["2021-01-30",123,1]]}},
      {series:{"PSA 10":[[first,100,1],[first,222,1]]}}]) {
    const safe = read({...archive,...invalid});
    assert.equal(safe.starts[0],"2022-01-09");
    assert.equal(safe.daily,undefined);
  }
});

test("a CGC 9.5 receipt needs an explicit Mint+ label",()=>{
  const graded = description => confirmedGrade(receipt(1,{
    title:raw+" CGC 9.5 "+description,grader:"CGC",grade:"9.5"}));
  for (const title of ["", "Gem Mint", "Mint", "Gem Mint+", "Mint plus perfect", "Pristine"])
    assert.equal(graded(title),null);
  for (const title of ["Mint+", "Mint Plus"])
    assert.equal(graded(title),"CGC 9.5");
});

test("set names can contain Pack or Collection without admitting sealed or mixed lots",()=>{
  const cases = [
    [{name:"Sky's Rayquaza #3",set_name:"Pokemon Japanese VS",tcgplayer_id:"658363",pokeinvest_id:"pi_34396"},
      "2004 Japanese Movie Commemoration VS Pack #003 Sky's Rayquaza PSA 10",
      ["2004 Japanese Movie VS Pack #003 Sky's Rayquaza PSA 10"],[" Pack", " Sealed", " Holo", " #004", " Full Set", " Booster", " Wrapper"]],
    [{name:"Charizard [Reverse Holo] #3",set_name:"Pokemon Legendary Collection",tcgplayer_id:"84196"},
      "2002 Pokemon Legendary Collection Reverse Holo Charizard #3/110 PSA 10",
      ["Charizard 3/110 Reverse Holo Legendary (Collection) PSA 10",
       "2002 Pokemon Legendary Collection Reverse Foil Charizard #3/110 PSA 10",
       "2002 Pokemon Legendary Collection Charizard Reverse Holo Foil #3/110 PSA 10"],
      [" Collection"," Non Holo"," Reverse Holo", " #4/110", " Holo", " Signed"]],
    [{name:"Charizard [Gold Star] #100",set_name:"Pokemon Dragon Frontiers",tcgplayer_id:"84198"},
      "Pokemon 2006 Gold Star Charizard 100/101 Holo EX Dragon Frontiers PSA 10",[],
      [" Metal"," Gold Plated"," Gold Star"," #101/101"," Shadowless", " Reverse Holo"]]
  ];
  for (const [fields,base,others,forbidden] of cases) {
    const page = {...source,...fields};
    const {key,product} = identifyTrend(page);
    const meta = {[product.set]:{rarities:{[product.card]:"Gold Star"}}};
    const check = (title,ref=meta) => saleDays([{...page,count:1,sales:[receipt(1,{title})]}],
      [{key,id:page.pokeinvest_id}],now,ref).counts.graded === 1;
    for (const title of [base,...others]) {
      assert.ok(check(title),title);
      for(const bad of [...forbidden, " Lot", " x2", " Grading Case", " 1st Edition", " PSA 7", " BGS 10", " Promo"]) {
        assert.equal(check(title+bad),false,title+bad);
      }
    }
    if (fields.name.includes("Gold Star")) assert.equal(check(base,{}),false);
    if (fields.name.includes("Reverse Holo")) {
      for (const substitute of ["Holo","Non-Reverse Holo","No Reverse Holo","No Reverse Foil","Non-Reverse Foil","Reverse Foil Holo","Foil",""]) {
        assert.equal(check(base.replace("Reverse Holo",substitute)),false,substitute);
      }
    }
  }
});

test("a decimal comma, a half grade or a conflicting Gem Mint title cannot verify a lower slab",()=>{
  for (const suffix of [",5",", 5"," .5"," 1/2","½"," ½"," GEM MINT"]) {
    const sale = receipt(1,{title:raw+" BGS 9"+suffix,grader:"BGS",grade:"9"});
    assert.equal(confirmedGrade(sale),null,suffix);
  }
  assert.equal(confirmedGrade(receipt(1,{title:raw+" GEM MT PSA 9", grade:"9"})),null);
  assert.equal(confirmedGrade(receipt(1,{title:raw+" BGS 9.5 GEM MINT",grader:"BGS", grade:"9.5"})),"BGS 9.5");
  assert.equal(confirmedGrade(receipt(1,{title:raw+" PSA 10, 2021 Pokémon"})),"PSA 10");
});

test("a verified collector number after the grade is distinct from a half grade",()=>{
  const check = (suffix,number="1/75") => confirmedGrade(receipt(1,{
    title:"Espeon Neo Discovery PSA 8 " + suffix,grade:"8"
  }),number);
  assert.equal(check("1/75"),"PSA 8");
  assert.equal(check("1/75","1/74"),null);
  assert.equal(check("1/2"),null);
  assert.equal(check("1/2","1/2"),null);
  assert.equal(check("1/750"),null);
  assert.equal(check("1/75 1/2","1/74"),null);
});

test("only isolated extremes with four nearby peer dates bracketing the sale are held",()=>{
  const sale = (id, amount=100, day=id) => receipt(id,{price_usd:amount,
    date:"2026-11-"+String(day).padStart(2,"0")});
  const normal = [sale(1),sale(2),sale(4),sale(5)];
  const rows = [...normal,sale(3,9),sale(6,680,3)];
  const clean = build(rows);
  assert.deepEqual(clean.counts,{graded:4,extreme:2});
  assert.deepEqual(clean.venues,{eBay:4});
  assert.deepEqual(clean.output,build(normal).output);
  assert.deepEqual(clean.output,build([...rows].reverse()).output);
  for (const keep of [[sale(3,10)], [...normal,sale(9,1000)],
    [...normal,sale(3,900),sale(7,760)], [...normal,sale(3,1800),sale(7,1800,3)],
    [sale(1),sale(2),sale(4),sale(5,100,4),sale(3,17)],
    [...normal.slice(0,3),sale(3,10),{...sale(5),date:"2026-06-01"}]]) {
    assert.equal(build(keep).counts.graded,keep.length);
  }
  const other = sale(3,15);
  assert.equal(build([...normal,{...other,grade:"9",title:raw+" PSA 9"}]).counts.graded,5);
  const loose = a => a.map(x=>({...x,grader:null,grade:null,title:raw}));
  assert.equal(build(loose([...normal,other])).counts.raw,5);
  assert.equal(build(loose([...normal,sale(3,5)])).counts.raw,4);
});

test("sale summaries use only era, rarity and printed codes supported by the specific card",()=>{
  // Synthetic titles, including the same error with a different code,
  // era, grade, variant, language or a second collector number.
  const cases = [
    ["124035","M Blastoise EX #22","Evolutions","XY","Ultra Rare",
      "XY Evolutions M Blastoise EX 22/108 PSA 10"],
    ["571749","Charizard V #211","Japanese VSTAR Universe","ソード&シールド","Special Art Rare (SAR)",
      "Charizard V 211/172 VSTAR Universe S12a Japanese PSA 10",{setCode:"S12a"}],
    ["84144","Celebi #145","Skyridge","e-Card Series","Holo Rare",
      "Skyridge Celebi Crystal Holo PSA 10 #145"],
    ["183828","Gengar & Mimikyu GX #53","Team Up","Sun & Moon","Ultra Rare",
      "Gengar & Mimikyu GX SM Team Up #53/181 PSA 10"],
    ["157767","Lillie #151","Ultra Prism","Sun & Moon","Ultra Rare",
      "Ultra Prism Lillie 151/156 Full Art Trainer PSA 10",{trainers:["151"]}],
    ["85323","Espeon #81","Undaunted","HeartGold & SoulSilver","Ultra Rare",
      "Espeon Prime Undaunted Holo #81 PSA 10"],
    ["85679","Gengar #94","Triumphant","HeartGold & SoulSilver","Ultra Rare",
      "Gengar Prime 94/102 HGSS Triumphant HeartGold SoulSilver PSA 10"],
    ["478100","Giratina VSTAR #GG69","Crown Zenith","Sword & Shield","Secret Rare",
      "Crown Zenith Giratina VSTAR Galarian Gallery #GG69/GG70 PSA 10"],
    ["183830","Gengar & Mimikyu GX #165","Team Up","Sun & Moon","Ultra Rare",
      "Gengar & Mimikyu GX Alt Art Team Up 165/181 PSA 10"],
    ["523938","Professor Turo's Scenario #257","Paradox Rift","Scarlet & Violet","Special Illustration Rare",
      "2023 Pokemon PAR EN-Paradox Rift #257 Professor Turo's Scenario PSA 10",{setCode:"PAR"}],
    ["602681","Umbreon Ex #217","Japanese Terastal Festival","スカーレット＆バイオレット","Special Art Rare (SAR)",
      "2024 Pokemon Japanese SV8A-Terastal Fest EX Special Art Rare Umbreon ex PSA 10 #217",{setCode:"SV8a"}],
    ["86658","Latias [Gold Star] #105","Deoxys","EX Ruby & Sapphire","Gold Star",
      "Pokemon Latias Gold Star EX Deoxys Shiny Ultra Rare Holo #105 PSA 10"],
    ["226434","Pikachu VMAX #188","Vivid Voltage","Sword & Shield","Rainbow Rare",
      "Pikachu VMAX 188/185 Vivid Voltage Secret Rare Full Art Holo PSA 10"],
  ];
  for (const [tcgplayer_id,name,set,era,rarity,title,extra] of cases) {
    const page = {...source, tcgplayer_id, name, set_name:"Pokemon "+set};
    const {key,product} = identifyTrend(page);
    const meta = {[product.set]:{era,...extra,rarities:{[product.card]:rarity}}};
    const matches = (value,context=meta) => saleDays([{...page,count:1,sales:[receipt(1,{title:value})]}],
      [{key,id:page.pokeinvest_id}],now,context).counts.graded === 1;
    assert.ok(matches(title),title);
    assert.equal(matches(title,{}),false,title);
    for(const bad of [" Lot", " 2x", " Collector Box", " 1st Edition", " PSA 7", " BGS 10", " Promo",
      " Reverse Holo", " Signed", " #36/84", " Shadowless", " S11a", " French", " Stamped"]) {
      assert.equal(matches(title + bad),false,title + bad);
    }
  }
});

test("older receipts need a definite grade, printing and corroborated shorthand",()=>{
  const eligible = (sku,name,set,era,rarity,title) => {
    const page={...source,tcgplayer_id:sku,name,set_name:"Pokemon "+set};
    const {key,product}=identifyTrend(page);
    const meta={[product.set]:{era,rarities:{[product.card]:rarity}}};
    const sales=[receipt(1,{title,grade:"9"})];
    return saleDays([{...page,sales,count:1}],[{key,id:page.pokeinvest_id}],now,meta).counts.graded === 1;
  };
  const gym = title => eligible("85309","Erika's Vileplume [1st Edition] #5","Gym Heroes",
    "Original Series","Holo Rare",title);
  const base = "2000 Pokemon Game 1st Edition Gym Heroes #5 Erika's Vileplume Holo PSA MINT 9";
  assert.ok(gym(base));
  for(const title of [base.replace("1st Edition",""),base.replace("#5","#6"),base.replace("Heroes","Challenge"),
    base.replace("1st Edition","Unlimited"),base+"-10?",base+"?"]) assert.equal(gym(title),false,title);
  assert.ok(eligible("42489","Gyarados #7","Base Set 2","Original Series","Holo Rare",
    "2000 Pokemon Game Base Set 2 II Holo Gyarados #7 PSA 9"));
  const regular = title => eligible("183828","Gengar & Mimikyu GX #53","Team Up","Sun & Moon","Ultra Rare",title);
  assert.ok(regular("Gengar & Mimikyu GX Team Up 53/181 PSA 9"));
  assert.equal(regular("Gengar & Mimikyu GX Team Up Alt Art 53/181 PSA 9"),false);
  for(const suffix of ["-7?", "-7", "– 7", "~ 7", "?", "+", " #12/??"]) {
    assert.equal(confirmedGrade(receipt(1,{title:raw+" PSA 6"+suffix,grade:"6"})),null,suffix);
  }
  for(const suffix of [" - 2003"," - 1/75"," + Swirl"," - 1st Edition"])
    assert.equal(confirmedGrade(receipt(1,{title:raw+" PSA 6"+suffix,grade:"6"})),"PSA 6",suffix);
});

test("an exact TCGplayer product uses a unique provider order ID instead of a fabricated link",()=>{
  const product="Umbreon VMAX (Alternate Art Secret)";
  const row = receipt(1718,{platform:"TCGplayer",url:null,list_price_usd:null,grader:null,grade:null,
    title:product+" · Near Mint · Holofoil · English"});
  const item = {name:product,categoryId:3,productId:246723,extendedData:[{name:"Number",value:"215/203"}]};
  const gate = catalogEntry(target,item);
  assert.ok(gate.alternate);
  const facts = {[target.product.set]:{products:{"246723":gate}}};
  const accept = (...sales) => saleDays([{...source,count:sales.length,sales}],[approved],now,facts);
  const second = {...row,sale_id:"ps_1719",price_usd:110.11};
  const resolved = accept(row,row,second);
  assert.equal(resolved.counts.repeat,1);
  assert.deepEqual(resolved.output[0].series,{RAW:[["2026-12-01",10511,2]]});
  assert.deepEqual(resolved.venues,{TCGplayer:2});
  assert.deepEqual(accept(row,{...row,price_usd:500}).output,[]);
  assert.deepEqual(accept(row,{...row,platform:"eBay"}).output,[]);
  assert.deepEqual(build([row]).output,[]);
  for (const bad of [{outlier:true},{status:"held"},{price_usd:-1},{grade:"10",grader:"PSA"},
    {url:"https://www.tcgplayer.com/product/246723"},{list_price_usd:140},{sale_type:"auction"},{sale_id:""},
    {title:"KOREAN · Near Mint · Holofoil · English"},{title:row.title+" · English"},
    {title:row.title.replace("English","Japanese")},{title:row.title.replace("Holofoil","Reverse Holofoil")},
    {title:row.title.replace("Near Mint","Unknown")},{title:row.title.replace("Secret","Fake")},
    {title:row.title.replace("Secret","Secret PSA 10")},{title:row.title.replace("Alternate Art Secret","Secret")}])
    assert.deepEqual(accept({...row,...bad}).output,[]);
  for (const patch of [{name:"Eevee"},{categoryId:85},{productId:246722},
    {extendedData:[{name:"Number",value:"215/205"}]}])
    assert.throws(()=>catalogEntry(target,{...item,...patch}),/Conflicting catalog/);
});

test("the same SKU cannot bridge first edition, unlimited and an unspecified edition",()=>{
  const page={...source,tcgplayer_id:"106520",name:"Dragonite [1st Edition] #4",set_name:"Pokemon Fossil"};
  const t=identifyTrend(page);
  assert.equal(t.variant,"first-edition-holo");
  const fact=catalogEntry(t,{categoryId:3,productId:106520,name:"Dragonite (4)",extendedData:[{name:"Number",value:"04/62"}]});
  const facts={[t.product.set]:{products:{"106520":fact}}};
  const check=finish=>saleDays([{...page,count:1,sales:[receipt(42,{platform:"TCGplayer",url:null,grade:null,grader:null,
    list_price_usd:null,title:"Dragonite (4) · Lightly Played · "+finish+" · English"})]}],[{...approved,key:t.key}],now,facts);
  assert.equal(check("1st Edition Holofoil").counts.raw,1);
  for (const name of ["1st Edition","Holofoil","Unlimited Holofoil","Reverse Holofoil"])
    assert.deepEqual(check(name).output,[]);
});

test("catalog descriptors require the same card, language, grade and printing",()=>{
  const cases=[
    ["234093","Rapid Strike Urshifu VMAX #170","Pokemon Battle Styles","Rainbow Rare",
      "BGS","9.5","BGS 9.5 2021 Pokemon RAPID STRIKE URSHIFU VMAX Alternate Art #170 Battle Styles"],
    ["570168","Lugia V #110","Pokemon Japanese Paradigm Trigger","Super Rare (SR)",
      "BGS","9","BGS 9 Mint Pokemon Card Japanese Lugia V SR Alt Art 110/098 S12 Paradigm Trigger"],
    ["86444","Kingdra #148","Pokemon Aquapolis","Holo Rare",
      "PSA","1","2003 Pokemon Aquapolis #148 Kingdra Holo w/ Swirl PSA 1 POOR"]
  ];
  for (const [sku,name,set_name,rarity,grader,grade,title] of cases) {
    const page={...source,tcgplayer_id:sku,name,set_name};
    const t=identifyTrend(page);
    const catalog={rarities:{[t.product.card]:rarity},products:{[sku]:{alternate:sku==="234093"}}};
    const match=(text,evidence=catalog)=>saleDays([{...page,count:1,sales:[receipt(20,{title:text,grader,grade})]}],
      [{...approved,key:t.key}],now,{[t.product.set]:evidence}).counts.graded===1;
    assert.ok(match(title),title);
    if (sku==="234093") assert.ok(!match(title,{rarities:catalog.rarities}));
    if (sku==="570168") assert.ok(!match(title.replace("Japanese","English")));
    for(const extra of [" Reverse Holo"," PSA 10"," 999/300"," bundle"," replica"," 1st Edition"])
      assert.ok(!match(title+extra),title+extra);
  }
});

test("a reused TCGplayer receipt cannot count when its evidence changes",()=>{
  const t=catalogEntry(target,{categoryId:3,productId:246723,name:"Umbreon VMAX (Alternate Art Secret)",
    extendedData:[{name:"Number",value:"215/203"}]});
  const r=receipt(200,{platform:"TCGplayer",grade:null,grader:null,url:null,list_price_usd:null,
    title:"Umbreon VMAX (Alternate Art Secret) · Near Mint · Holofoil · English"});
  for (const patch of [{status:"pending"},{date:"2026-11-30"},{grade:"10"},{price_usd:110},
    {outlier:true},{platform:"eBay"},{title:r.title.replace("Near Mint","Lightly Played")}]) {
    const data=saleDays([{...source,count:2,sales:[r,{...r,...patch}]}],[approved],now,
      {[target.product.set]:{products:{"246723":t}}});
    assert.deepEqual(data.output,[]);
    assert.equal(data.counts.conflict,1);
  }
});

test("normal, holo and reverse sales require consistent finish wording and the numbered set",()=>{
  const cases = [
    ["85670","Gengar #11","Legendary Collection","Gengar Legendary Collection Holo #11/110 PSA 10","Holo"],
    ["87419","Mewtwo #29","Legendary Collection","Mewtwo 29/110 Legendary Collection Non Holo PSA 10","Non Holo"],
    ["88718","Retro Energy [Reverse Holo] #144","Skyridge","Retro Energy Skyridge Reverse Holo 144/144 PSA 10","Reverse Holo"],
    ["90143","Umbreon #41","Aquapolis","Aquapolis Umbreon Non-Holo #41/147 PSA 10","Non-Holo"],
    ["44452","Kabuto [1st Edition] #50","Fossil","Kabuto 1st Edition Fossil Non Holo #50/62 PSA 10","Non Holo"]
  ];
  for (const [tcgplayer_id,name,set,title,mark] of cases) {
    const page={...source,tcgplayer_id,name,set_name:"Pokemon "+set}, t=identifyTrend(page);
    const check=text=>saleDays([{...page,count:1,sales:[receipt(76,{title:text})]}],
      [{...approved,key:t.key}],now,{[t.product.set]:{}}).counts.graded===1;
    assert.ok(check(title),title);
    for (const bad of [" lot"," sealed"," 1/99"," booster"," shadowless"," JP"," CGC 10"," deck",
      " error"," Pop-up collection"," firework"," stamped"," x2"," reverse foil"," staff"," not holo"])
      assert.ok(!check(title+bad),title+bad);
    for(const conflict of ["Non Holo","Holo","Reverse Holo"].filter(x=>x!==mark.replace("-"," ")))
      assert.ok(!check(title.replace(mark,conflict)),title+" as "+conflict);
    if (set==="Legendary Collection" || set==="Skyridge")
      assert.ok(!check(title.replace(mark,"")),title+" without finish");
    if (set==="Fossil") assert.ok(!check(title.replace("1st Edition","Unlimited")));
  }
});

test("Beckett denotes a BGS grade only on a matching unambiguous receipt",()=>{
  const page={...source,tcgplayer_id:"201338",name:"Arceus & Dialga & Palkia GX #221",set_name:"Pokemon Cosmic Eclipse"};
  const t=identifyTrend(page), title="Arceus & Dialga & Palkia GX 221/236 Cosmic Eclipse Beckett 9.5";
  const check=(text,grader="BGS",grade="9.5")=>saleDays([{...page,count:1,
    sales:[receipt(98,{title:text,grader,grade})]}],[{...approved,key:t.key}],now,
    {[t.product.set]:{era:"Sun & Moon",rarities:{221:"Secret Rare"}}}).counts.graded===1;
  assert.ok(check(title));
  assert.ok(check(title.replace("Beckett","Beckett Grading Services")));
  for (const wrong of ["BVG","BCCG","Beckett Vintage","Beckett Collectors Club","CGC","PSA","TAG","SGC"])
    assert.ok(!check(title.replace("Beckett",wrong)),wrong);
  for (const extra of [" BGS 9"," CGC"," PSA 10?"," Gold Label"," BVG"," Pristine"," 221/234"," lot"])
    assert.ok(!check(title+extra),extra);
  assert.ok(!check(title,"CGC"));
  assert.ok(!check(title,"BGS","9"));
});

test("PSA descriptors and trailing serials cannot stand in for exact evidence", () => {
  const title = raw + " PSA 10";
  const ok = (text,grade="10") => build([receipt(12,{title:text,grade})]).counts.graded===1;
  assert.ok(ok(title+" #12345678"));
  assert.ok(ok(title+" #112345678 215/203"));
  for (const t of [title+" #214",title+" #12345678 #87654321",title+" #12345678/203",
      title.replace("215/203","")+" #12345678",title+" #112345678 214/203",
      title.replace("215/203","214/203")+" #12345678",title+" #12345678 PSA 9"])
    assert.ok(!ok(t),t);
  for (const tag of ["PSA 6 NM","PSA 6 - Mint","PSA 6 Near Mint","PSA NM 6","PSA 6 2021 Mint"])
    assert.ok(!ok(raw+" "+tag,"6"),tag);
  assert.ok(ok(raw+" PSA 6 EX-MT","6"));
  assert.ok(ok(raw+" PSA 7 NM","7"));
});

function archiveMatch(sku, name, set_name, rarity, facts = {}) {
  const page = {...source,tcgplayer_id:sku,name,set_name,count:1};
  const target = identifyTrend(page);
  const meta = {[target.product.set]:{rarities:{[target.product.card]:rarity},...facts}};
  return (title,grader="PSA",grade="10") => {
    const sale = receipt(17,{title,grader,grade});
    return saleDays([{...page,sales:[sale]}],[{...approved,key:target.key}],now,meta).output.length === 1;
  };
}

test("the X in a printed LV.X name does not consume the collector number or excuse a quantity",()=>{
  const ok = archiveMatch("87433","Mewtwo LV. X #144","Pokemon Legends Awakened","Ultra Rare",{era:"Diamond & Pearl"});
  const title = "Mewtwo Lv. X 144/146 Legends Awakened PSA 9 MINT";
  for (const name of ["LV.X","Lv X","Lv. X"])
    assert.ok(ok(title.replace("Lv. X",name)+" Diamond & Pearl","PSA","9"));
  for (const bad of [title+" x2",title+" 2x",title+" 4/102",title+" BGS 9",title+" Reverse Holo",title+" PSA 10",
    title.replace("144/146","143/146"),title.replace("144/146","144/147"),title.replace("Mewtwo","Gengar"),
    title.replace("Legends Awakened","Arceus"),title.replace("Lv. X","x"),title.replace("144/146","2 144/146")])
    assert.ok(!ok(bad,"PSA","9"),bad);
});

test("grade labels with an expansion code must agree on year, rarity, set, language and card",()=>{
  const name = "Team Rocket's Mewtwo ex #231";
  const template = "2025 Pokemon DRI Special Illustration Rare "+name+" PSA 10";
  const check = code => archiveMatch("633031",name,"Pokemon Destined Rivals","Special Illustration Rare",
    {era:"Scarlet & Violet",setCode:code});
  const ok = check("DRI");
  assert.ok(ok(template));
  assert.ok(!check("PAL")(template));
  for (const bad of [template.replace("2025","2024"),template.replace("DRI","DRI JP"),template.replace("231","232"),
    template.replace("DRI","PAL"),template.replace("Special ",""),template+" CGC 10",template+" lot",template+" staff"])
    assert.ok(!ok(bad),bad);
  const pre = archiveMatch("610516","Umbreon ex #161","Pokemon Prismatic Evolutions","Special Illustration Rare",
    {era:"Scarlet & Violet",setCode:"PRE"});
  const umbrella = "2025 Pokemon PRE EN Special Illustration Rare Umbreon ex #161 PSA 10";
  assert.ok(pre(umbrella));
  assert.ok(!pre(umbrella.replace(" EN","")));
  assert.ok(!pre(umbrella.replace(" EN"," release")));
});

test("raw comparisons only relax backed spelling, HP and art punctuation on the same printing",()=>{
  const team = archiveMatch("194999","Mewtwo & Mew GX #242","Pokemon Unified Minds","Rainbow Rare",{era:"Sun & Moon"});
  const title = "Mewtwo and Mew GX Unified Minds 242/236";
  assert.ok(team(title,null,null));
  for (const bad of [title+" and Lugia",title+" 241/236",title+" bundle",title+" HP",title+" PSA 9",
    title.replace("242/236","241/236"),title.replace("Mew GX","Mewtwo GX"),title.replace("Unified Minds","Team Up")])
    assert.ok(!team(bad,null,null),bad);
  const xy = archiveMatch("91246","M Charizard EX #108","Pokemon Flashfire","Secret Rare",
    {era:"XY",products:{"91246":{hp:230}}});
  const fire = "M Charizard EX 108/106 Flashfire Secret Rare Holo 230HP";
  assert.ok(xy(fire,null,null));
  assert.ok(!xy(fire.replace("230","220"),null,null));
  assert.ok(!xy(fire.replace("108","107"),null,null));
  const entry = catalogEntry(target,{categoryId:3,productId:246723,name:"Umbreon VMAX (Alternate Art Secret)",
    extendedData:[{name:"Number",value:"215/203"}]});
  const label = "Umbreon VMAX Alternate Art Secret · Near Mint · Holofoil · English";
  const verify = title => {
    const r=receipt(12,{platform:"TCGplayer",title,grader:null,grade:null,url:null,list_price_usd:null});
    return saleDays([{...source,count:1,sales:[r]}],[approved],now,
      {[target.product.set]:{products:{246723:entry}}}).counts.raw === 1;
  };
  assert.ok(verify(label));
  assert.ok(!verify(label.replace("Holofoil","Reverse Holofoil")));
  assert.ok(!verify(label.replace("Alternate ","")));
  assert.ok(!verify(label.replace("English","Japanese")));
});

test("Japanese full art slab captions still require matching set, title, country and label",()=>{
  const check = archiveMatch("571354","Umbreon VMAX #101","Pokemon Japanese VMAX Climax","Triple Rare (RRR)",
    {era:"ソード&シールド"});
  const caption = "2021 Pokemon Japanese Sword & Shield VMAX Climax Full Art/Umbreon VMAX PSA 10 #101";
  assert.ok(check(caption));
  for (const bad of [caption.replace("Japanese","English"),caption.replace("#101","#245"),
    caption.replace("/Umbreon VMAX","/Umbreon"),caption+" pristine",caption+" 1st Edition",caption+" REPRINT"])
    assert.ok(!check(bad),bad);
});

test("an issuer's grade wording must agree with its numeric score",()=>{
  const label = (title,grade,grader="PSA")=>confirmedGrade(receipt(11,{title,grader,grade}),"215/203");
  for (const [n,term] of [["1","PR"],["2","Good"],["4","VG-EX"],["6","EX / MT"]]) {
    assert.equal(label(raw+" PSA "+term+" "+n,n),"PSA "+n);
    assert.equal(label(raw+" PSA "+n+" "+term,n),"PSA "+n);
    for (const other of [n+".5",n+"/102",n+"?",n+"–9"])
      assert.equal(label(raw+" PSA "+term+" "+other,n),null,other);
  }
  for (const ok of ["TAG 10 (950)","TAG 10 (989) 215/203","TAG 10, SCORE 967"])
    assert.equal(label(raw+" "+ok,"10","TAG"),"TAG 10",ok);
  for (const bad of ["TAG 10 (949)","TAG 10 (990)","TAG 10 (1000)","TAG 10 968","TAG 10 (950) (995)",
    "TAG 10 (958) 990","TAG 10, SCORE 958/999","TAG 10 (970) PRISTINE","TAG 10 (970) PSA 10"])
    assert.equal(label(raw+" "+bad,"10","TAG"),null,bad);
});

test("only corroborated set codes, badges and printed levels can identify an extra sale date",()=>{
  const cases=[
    ["234043","Empoleon V #146","Pokemon Battle Styles","Ultra Rare",{},
      "Empoleon V 146/163 Battle Styles Rapid Strike Holo PSA 9","PSA","9","Rapid","Single"],
    ["509879","Charizard ex #125","Pokemon Obsidian Flames","Double Rare",{},
      "Obsidian Flames Charizard ex 125/197 Tera Double Rare Holo",null,null,"125/197","228/197"],
    ["84189","Charizard #3","Pokemon Secret Wonders","Holo Rare",{},
      "Charizard LV.55 Holo Rare 3/132 Secret Wonders LP",null,null,"LV.55","LV.52"],
    ["660380","Mega Gengar ex #56","Pokemon Phantasmal Flames","Double Rare",{setCode:"PFL"},
      "Mega Gengar EX 056/094 ME02: Phantasmal Flames PSA 10","PSA","10","ME02","ME01"],
    ["517017","Charizard ex #183","Pokemon Scarlet & Violet 151","Ultra Rare",{setCode:"MEW"},
      "2023 Pokemon MEW EN Charizard ex Holo PSA 10 183/165","PSA","10","MEW EN","MEW JP"],
    ["42402","Pikachu #58","Pokemon Base Set","Common",{},
      "Pikachu #58 Base Set Unlimited Yellow Cheeks PSA 8","PSA","8","Yellow","Red"],
    ["197806","Mewtwo GX #SV59","Pokemon Hidden Fates","Shiny Rare",{},
      "Mewtwo GX Hidden Fates Full Art SV59/SV94 CGC 10 Pristine","CGC","Pristine 10","Pristine","Gem Mint"],
    ["83861","Blaine's Charizard #2","Pokemon Gym Challenge","Holo Rare",{},
      "Blaine's Charizard Gym Challenge 2/132 Unltd Holo",null,null,"Unltd","1st Edition"],
    ["90114","Tyranitar #H28","Pokemon Aquapolis","Holo Rare",{},
      "Tyranitar Aquapolis Holo #H28 PSA 7 Q0895","PSA","7","Q0895","Q1234"],
    ["89167","Shining Mewtwo [1st Edition] #109","Pokemon Neo Destiny","Shining Rare",{},
      "Neo Destiny Shining Mewtwo #109 1st Edition - EX - PSA 5","PSA","5","PSA 5","PSA 6"]
  ];
  for (const [sku,name,set,rarity,meta,title,grader,grade,left,right] of cases) {
    const ok=archiveMatch(sku,name,set,rarity,meta);
    assert.ok(ok(title,grader,grade),title);
    for (const bad of [title.replace(left,right),title+" Lot",title+" 998/999",title+" Reverse Holo",
      title+" Promo",title+" BGS 9",title+" x2",title+" Signed",title+" Reprint"])
      assert.ok(!ok(bad,grader,grade),bad);
  }
});

test("older half-grade descriptors must agree across the exact card, grade and venue", () => {
  const leg = "Pokemon Cosmic Eclipse Full Art Secret Rare #241 Pikachu";
  const page = {...source,name:"Pikachu #241",set_name:"Pokemon Cosmic Eclipse",tcgplayer_id:"201352"};
  const {key,product} = identifyTrend(page);
  const metadata = {[product.set]:{era:"Sun & Moon",rarities:{241:"Secret Rare"}}};
  const testReceipt = (title,extra={}) => {
    const row=receipt(1,{title,platform:"Goldin",sale_type:"auction",url:"https://goldin.co/item/test-card-reference",
      date:"2022-11-18",grader:"CGC",grade:"8.5",...extra});
    const result=saleDays([{...page,sales:[row],count:1}],[{key,id:page.pokeinvest_id}],now,metadata);
    assert.equal(row.title,title);
    return result.output[0]?.series;
  };
  const title = leg + " CGC NM/MINT+ 8.5";
  assert.deepEqual(testReceipt(title),{"CGC 8.5":[["2022-11-18",10011,1]]});
  assert.deepEqual(testReceipt(leg + " BGS NM-MT+ 8.5",{grader:"BGS"}),{"BGS 8.5":[["2022-11-18",10011,1]]});
  for (const change of [{grade:"8"},{grader:"BGS"},{date:"2025-01-12"},{outlier:true},{status:"rejected"}])
    assert.equal(testReceipt(title,change),undefined);
  for (const bad of [title.replace("241","242"),title.replace("8.5","9"),title.replace("+",""),title+" OC",
    "PSA 8 "+title, "Other "+title, "Japanese "+title, "Reverse Holo "+title, "Reprint "+title])
    assert.equal(testReceipt(bad),undefined,bad);
});

test("legacy seller shorthand preserves grade, condition, edition and set constraints", () => {
  const accepts = (sku,name,set,rarity,title,grader,grade,extra={}) => {
    const card={...source,tcgplayer_id:sku,name,set_name:"Pokemon "+set};
    const {key,product:p}=identifyTrend(card);
    const meta={[p.set]:{rarities:{[p.card]:rarity},products:{[sku]:{alternate:sku==="246707"}}}};
    const sale = receipt(1,{title,date:"2023-01-01",grader,grade,...extra});
    const res = saleDays([{...card,count:1,sales:[sale]}],[{id:card.pokeinvest_id,key}],now,meta);
    return res.output[0]?.series;
  };
  for (const [sku,name,set,rarity,title,grader,grade] of [
    ["87418","Mewtwo #20","Expedition","Holo Rare","2002 Expedition Mewtwo Holo 20/165 Gem Mint BGS 9.5 Huge Swirl","BGS","9.5"],
    ["84190","Charizard #103","Stormfront","Ultra Rare","PSA 3 Charizard 103/100 DP Stormfront Holo","PSA","3"],
    ["44422","Muk [1st Edition] #13","Fossil","Holo Rare","Fossil 1st Edition #13 Muk Holo Rare R BGS 9.5 Gem Mint","BGS","9.5"],
    ["84568","Dark Blastoise [1st Edition] #3","Team Rocket","Holo Rare","1st Edit Dark Blastoise Holo Team Rocket 3/82 BGS 9.5","BGS","9.5"],
    ["90472","Warp Energy #147","Aquapolis","Uncommon","Old Uncommon Non Holo Set Aquapolis ENG 147/147 Warp Energy",null,null],
    ["246707","Medicham V #186","Evolving Skies","Ultra Rare","Medicham V 186/203 Evolving Skies TCG Chase NM Pack Fresh",null,null],
    ["157767","Lillie #151","Ultra Prism","Ultra Rare","Lillie 151/156 Ultra Prism Full Art Ultra Rare Card PL",null,null],
  ]) {
    const read = (text,extra={}) => accepts(sku,name,set,rarity,text,grader,grade,extra);
    const label = grader ? grader+" "+grade : "RAW";
    assert.deepEqual(read(title),{[label]:[["2023-01-01",10011,1]]},title);
    for (const prefix of ["Japanese ", "Reverse Holo ", "Lot ", "999/999 ", "CGC 9 ", "Proxy "])
      assert.equal(read(prefix+title),undefined,prefix+title);
    if (name.includes("1st Edition")) assert.equal(read(title.replace(/1st Edit(?:ion)?/,""),{date:"2022-01-01"}),undefined);
    assert.equal(read(title,{outlier:true}),undefined);
  }
});
