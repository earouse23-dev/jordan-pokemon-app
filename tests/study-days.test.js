import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { studyDays, historyWithStudy, matchingMarketSales, matchedTrend } from "../lib/market-sales.js";
import { cardPriceHistoryWindow, saleDayView } from "../lib/price-history.js";
import archive from "../lib/study-days.json" with { type: "json" };

const now = Date.parse("2026-12-20T15:00:00Z");
const selected = {
  canonicalId:"tcgdex:en:ex15-100", tcgplayerId:"84198", name:"Charizard ☆ δ",
  set:"Dragon Frontiers", year:2006, number:"100/101", language:"en", cardState:"graded",
  identityStatus:"exact", finish:"holofoil", variant:"Holofoil", edition:"unlimited",
  promoType:"none", grader:"PSA", grade:"10", qualifier:"", currency:"USD",
};

test("replay every reviewed historical series, retaining the exact UTC samples", () => {
  const bytes = readFileSync(new URL("../lib/study-days.json",import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"),"9316da388fedcc1bf4a40d14f4f9627fdfa379582d19b0724807979d8a52b560");
  let cards = 0, series = 0, count = 0, observations = 0;
  for (const [alias, variants] of Object.entries(archive)) {
    for (const [surface, product] of Object.entries(variants)) {
      cards++;
      assert.deepEqual(Object.keys(product).filter(k=>k!=="title"),["days","name","set","sku","total","year"]);
      const edition = surface.startsWith("first-") ? "first_edition" : surface.startsWith("shadowless") ? "shadowless" : "unlimited";
      for (const [track, table] of Object.entries(product.days)) {
        const [grader,grade] = track.split(" ");
        const context = {...selected, canonicalId:"tcgdex:en:" + alias, grader, grade,
          name:product.name, set:product.set, year:product.year, tcgplayerId:product.sku,
          number:alias.split("-")[1] + "/" + product.total, edition,
          finish:surface==="reverse-holo" ? "reverse_holofoil" : "holofoil", variant:surface.replaceAll("-", " ") + "foil"};
        const days = studyDays(archive,context,alias,now);
        assert.equal(days.length,table.length,alias + " " + track);
        assert.ok(days.length);
        assert.deepEqual(days.map(p=>[p.recordedAt,Math.round(p.amount*100),p.count]),table);
        assert.deepEqual(studyDays(archive,{...context,qualifier:null},alias,now),[]);
        assert.deepEqual(studyDays(archive,{...context,tcgplayerId:1},alias,now),[]);
        assert.deepEqual(studyDays(archive,{...context,number:"000/001"},alias,now),[]);
        assert.deepEqual(studyDays(archive,{...context,catalogMatchPending:true},alias,now),[]);
        series++;
        observations += days.length;
        count += days.reduce((sum,p)=>sum+p.count,0);
      }
    }
  }
  assert.deepEqual([Object.keys(archive).length,cards,series,observations,count],[210,218,515,1058,1138]);
});

test("grade, name, set, label, language, printing and identifiers must agree", () => {
  const get = (change,id) => studyDays(archive,{...selected,...change},id,now);
  const days = get({});
  assert.deepEqual(days[0],{recordedAt:"2015-09-28",basis:"daily",amount:665,count:1});
  assert.deepEqual(days.at(-1),{recordedAt:"2020-03-31",basis:"daily",amount:5182,count:2});
  assert.deepEqual(get({set:"EX Dragon Frontiers",qualifier:"Gem Mint",number:"100"}),days);
  assert.equal(get({grade:"9"})[0].recordedAt,"2018-03-29");
  for (const change of [
    {identityStatus:"needs_review"}, {cardState:"raw"}, {language:"ja"}, {grade:"7"},
    {grader:"CGC"}, {grader:"BGS"}, {qualifier:undefined}, {qualifier:"OC"}, {qualifier:"Black Label"},
    {promoType:"promo"}, {currency:"EUR"}, {set:"Dragon"}, {name:"Charizard"}, {name:"Charizard ☆"},
    {number:"100/102"}, {number:"100/101/101"}, {number:"100/"}, {year:2007}, {variant:"Stamped Holofoil"},
    {edition:"first_edition"}, {edition:"unknown"}, {finish:"reverse_holofoil"}, {variant:"1st Edition Holofoil"},
    {tcgplayerId:false}, {canonicalId:"tcgdex:ja:ex15-100"}, {canonicalId:"tcgdex:en:ex15-101"},
    {grade:"1e1"}, {variant:"Reverse Holofoil"},
  ]) assert.deepEqual(get(change,"ex15-100"),[],JSON.stringify(change));
  assert.deepEqual(get({},"ex15-101"),[]);
  for (const canonicalId of ["tcgdex:en:ex15-101","ex15-101","tcgdex:ja:ex15-100","tcgplayer:12123","broken"]) {
    assert.deepEqual(get({canonicalId},"ex15-100"),[]);
  }
  assert.deepEqual(get({},"constructor"),[]);
  assert.deepEqual(get({},"__proto__"),[]);
  assert.deepEqual(get({canonicalId:"canonical-42"},"ex15-100"),days);
  assert.deepEqual(get({canonicalId:"canonical-42"}),[]);
  const base = {canonicalId:"base1-6", tcgplayerId:107000, name:"Gyarados", set:"Base Set",
    year:"1999", number:"6/102", grade:"8"};
  const shadow = {...base,edition:"shadowless",variant:"Shadowless Holofoil"};
  assert.equal(get(shadow)[0].recordedAt,"2016-05-25");
  assert.equal(get({...base,edition:"first_edition",variant:"1st Edition · Holofoil"})[0].recordedAt,"2018-02-26");
  assert.deepEqual(get({...shadow,edition:"first_edition"}),[]);
  assert.deepEqual(get({...shadow,tcgplayerId:42404}),[]);
  const subset = {canonicalId:"tcgdex:en:ecard3-H01", tcgplayerId:"83498", name:"Alakazam",
    set:"Skyridge", year:2003, number:"H01/144",grade:"9"};
  assert.equal(get(subset)[0].recordedAt,"2018-02-26");
  assert.deepEqual(get(subset),get({...subset,number:"H1/H32"}));
  assert.deepEqual(get({...subset,number:"1/144"}),[]);
});

test("only Skyridge’s English H subset joins the set-wide catalog numbering to printed totals", () => {
  const card = {...selected, set:"Skyridge",year:"2003",name:"Dewgong",number:"H06/144",
    canonicalId:"tcgdex:en:ecard3-H06",tcgplayerId:84785,grade:"9"};
  const product = {set:"english/skyridge",language:"en",number:"H6/H32",card:"h6",names:["Dewgong"],sets:["Skyridge"]};
  const track = "PSA 9";
  const input = {product,variant:"holo",currency:"USD",track,available:[track],
    points:[["2026-02-01",4000,5,90,"median"]],daily:[["2026-01-22",4200,1]]};
  const daily = matchedTrend(card,input,track,now).daily;
  const merged = historyWithStudy([],daily,studyDays(archive,card,null,now),now);
  assert.ok(merged[0].recordedAt < "2021-01-01");
  assert.equal(merged.at(-1).recordedAt,"2026-01-22");
  for (const changes of [{number:"6/144"},{number:"H06/145"},{number:"H06/144/1"},{number:"H07/144"},
    {canonicalId:"tcgdex:ja:ecard3-H06"},{canonicalId:"ecard3-h07"},{year:2004}]) {
    assert.equal(matchedTrend({...card,...changes},input,track,now),null);
  }
  for (const changes of [{number:"6/H32"},{number:"H6/144"},{set:"english/aquapolis"},{card:"h7"}]) {
    assert.equal(matchedTrend(card,{...input,product:{...product,...changes}},track,now),null);
  }
});

test("reject an entire damaged block and keep single archive dates factual", () => {
  const get = table => studyDays({"ex15-100":{holo:{...archive["ex15-100"].holo,days:{"PSA 10":table}}}},
    selected,null,now);
  const one = ["2015-09-28",66500,1];
  for (const next of [one,["2021-12-08",66500,1],["2015-02-29",66500,1],["2018-02-28",66500,0],
    ["2018-04-01",0,1],["2019-01-01",66500,2,"bad"],["2021-07-01","100",1]]) {
    assert.deepEqual(get([one,next]),[]);
  }
  const points = historyWithStudy([],[],get([one]),now);
  assert.equal(points.length,1);
  assert.equal(points[0].amount,665);
  assert.equal(points[0].observations,undefined);
  assert.equal(cardPriceHistoryWindow(selected,points,"all",now).summary.change,null);
  assert.deepEqual(matchingMarketSales(selected,points),[]);
});

test("All prepends only earlier dates, keeps receipts authoritative and leaves 5Y intact", () => {
  const entries = studyDays(archive,selected,null,now);
  const stamp = "2020-03-31";
  const day = {basis:"daily",recordedAt:stamp,amount:5000,count:1};
  const actual = {recordedAt:stamp+"T13:00:00Z",currency:"USD",amount:5400,
    saleCount:1,granularity:"daily_median", observations:[{amount:5400,currency:"USD",recordedAt:stamp}]};
  const receipts = [actual];
  const latest = {...day,recordedAt:"2026-03-27",amount:65000};
  const combined = historyWithStudy(receipts,[day,latest],entries,now);
  assert.deepEqual(combined.slice(-2).map(p=>p.amount),[5400,65000]);
  assert.equal(combined.at(-2),actual);
  assert.equal(combined.length,entries.length + 1);
  assert.deepEqual(receipts,[actual]);
  assert.equal(historyWithStudy([], [latest],entries,now).length,entries.length+1);
  assert.deepEqual(historyWithStudy([], [latest], [],now),[]);
  assert.equal(historyWithStudy([], [day],entries,now).at(-1).amount,5000);
  assert.equal(historyWithStudy([], [{...day,recordedAt:"2015-01-01"},latest],entries,now).length,2);
  const five = cardPriceHistoryWindow(selected,combined,"5y",now);
  assert.deepEqual(five.points.map(p=>p.amount),[65000]);
  const all = cardPriceHistoryWindow(selected,combined,"all",now);
  assert.equal(all.summary.change,65000-665);
  assert.equal(all.observations.length,1);
  assert.ok(all.intervals.some(gap=>gap.days>1000));
  for (const changes of [{granularity:"snapshot"},{currency:"EUR"}]) {
    const other = [{...actual,...changes}];
    assert.equal(historyWithStudy(other,[day],entries,now),other);
  }
  const daily = Array.from({length:50},(_,i)=>({...day,amount:500+i,recordedAt:new Date(Date.UTC(2026,3,i+1)).toISOString().slice(0,10)}));
  const dense = historyWithStudy([],daily,entries,now);
  const model = saleDayView(cardPriceHistoryWindow(selected,dense,"all",now));
  assert.equal(model.dailyAverage?.[0].amount,665);
  assert.equal(model.dailyAverage?.[0].summarySource,"study");
  assert.equal(model.dailyAverage.at(-1).amount,546);
});
