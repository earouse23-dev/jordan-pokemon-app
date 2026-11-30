import "./pkmnprices-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {parseLegacyPsaLabel} from "../lib/psa-label.js";
import {frenchGradedPrinting} from "../lib/providers/tcgdex.js";

test("Japanese Red Flash label matches its own printing across certs and grades", () => {
  const label = "2015 P.M. JAPANESE XY #065\nFA/MEWTWO EX-SECRET MINT\nRED FLASH-1ST EDITION 9\n12345678";
  assert.equal(parseLegacyPsaLabel(label).catalogId, 47414);
  assert.equal(parseLegacyPsaLabel(label.replace("MINT","GEM MT").replace("EDITION 9","EDITION 10").replace("12345678","98765432")).grade, 10);
  for (const changed of [label.replace("RED FLASH","BLUE SHOCK"),label.replace("EDITION 9","EDITION 10"),label.replace("MINT","MINT OC"),label.replace("#065","#066")]) assert.equal(parseLegacyPsaLabel(changed), null);
});

test("one French print requires matching localized name, number, set and explicit single-variant evidence", async t => {
  const identity = { cardState:"graded", grader:"CGC",grade:9,language:"fr",name:"Dracaufeu",setName:"Lost Origin - TG03/TG30",collectorNumber:"TG03/TG30" };
  const card = {id:"swsh11tg-TG03",localId:"TG03",name:"Dracaufeu",set:{id:"swsh11tg",name:"Origine Perdue",cardCount:{official:30}},variants:{holo:true,normal:false,reverse:false,firstEdition:false,wPromo:false},variants_detailed:[{type:"Holo",size:"Standard",variantId:"example"}]};
  t.mock.method(globalThis,"fetch", async () => Response.json(card));
  assert.equal((await frenchGradedPrinting(identity)).variantOptions[0].status,"exact");
  assert.equal(await frenchGradedPrinting({...identity,name:"Pikachu"}),null);
  assert.equal(await frenchGradedPrinting({...identity,printingHints:["Staff stamp"]}),null);
  card.variants.reverse=true;
  assert.equal(await frenchGradedPrinting(identity),null);
});

test("printing-specific Japanese comp aliases preserve campaign and set boundaries", async () => {
  const {saleMatchesCanonicalIdentity}=await import("../lib/providers/pkmnprices.js");
  const ho={id:128475,name:"Ho-Oh",number:null,set:{name:"Awakening Legends"}};
  const check=(title,c,number)=>saleMatchesCanonicalIdentity({title},c,{name:c.name,set:c.set.name,number,language:"ja"});
  assert.equal(check("Ho-Oh Pokemon 2000 Holo Neo 3 Revelation Japanese #250 PSA 9",ho,""),true);
  assert.equal(check("Ho-Oh Japanese Neo Premium File 3 #250 PSA 9",ho,""),false);
  const umbreon={id:60642,name:"Umbreon",number:"067",total_set_number:"SV-P",set:{name:"SV-P Promotional Cards"}};
  assert.equal(check("Umbreon 2023 JP SV-P Promo Yu Nagaba Holo 067/SV-P Pokemon TCG PSA 10",umbreon,"067/SV-P"),true);
  assert.equal(check("Umbreon 2023 JP SV-P Promo Yu Nagaba Holo #068 Pokemon TCG PSA 10",umbreon,"067/SV-P"),false);
});

test("rule artifacts and punctuation from the real slab uploads do not obscure issue text", () => {
  const ho = "2000 P.M. JAPANESE NEO 3 #250\nHO-OH-HOLO MINT\n\n= 9\n{000A NO 1 PA 12345678";
  assert.equal(parseLegacyPsaLabel(ho).catalogId,128475);
  assert.equal(parseLegacyPsaLabel(ho.replace("= 9","OC 9")),null);
  assert.equal(parseLegacyPsaLabel("2016 POKEMON JAPANESE #092\nFA/BLASTOISE EX MINT\nEXP 20TH ANNIV-1ST ED. 9\nIWENImNNg ~~ 28x 12345678").catalogId,54067);
});

test("the verified Neo Ho-Oh label number survives catalog and exact sale lookup", async t => {
  const {searchPkmnPricesCatalog, matchesPkmnPricesIdentity, saleMatchesCanonicalIdentity} = await import("../lib/providers/pkmnprices.js");
  const identity = parseLegacyPsaLabel("2000 P.M. JAPANESE NEO 3 #250\nHO-OH-HOLO MINT\n9\n12345678");
  const record = {id:128475,name:"Ho-Oh",language:"Japanese",number:null,set:{id:1,name:"Awakening Legends"}};
  t.mock.method(globalThis,"fetch",async () => Response.json(record));
  const [card] = await searchPkmnPricesCatalog("test",identity);
  assert.equal(card.number,"250");
  assert.equal(matchesPkmnPricesIdentity(record,card),true);
  assert.equal(matchesPkmnPricesIdentity({...record,id:2},card),false);
  assert.equal(matchesPkmnPricesIdentity(record,{...card,number:"251"}),false);
  assert.equal(saleMatchesCanonicalIdentity({title:"2000 Pokemon Neo 3 Japanese Ho-Oh Holo #250 PSA 9"},record,card),true);
});
