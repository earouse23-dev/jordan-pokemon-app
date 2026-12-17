import test from "node:test";
import assert from "node:assert/strict";
import archive from "../api/market-sales.js";
import { responseCache } from "../lib/response-cache.js";
import { matchingCalendar, matchingMarketSales, matchedTrend } from "../lib/market-sales.js";
import { storedKey, storedProjection, trendTarget } from "../lib/trend-source.js";
import { classify,projectStored } from "../scripts/build-retained-days.mjs";

const example = {
  provider:"pkmnprices",source:"ebay",sourceUrl:"https://www.ebay.com/itm/123456789123",
  providerSaleId:"123",attribution:"exact",gradingCompany:"PSA",gradeQualifier:null,grade:"10",
  amount:1583.99,soldAt:"2022-01-18",title:"Espeon 1/75 Neo Discovery 1st Edition Holo PSA 10",
  currency:"USD",printing:"1st Edition Holofoil",language:"en",saleType:"auction",
};
const ctx = {name:"Espeon",set:"Neo Discovery",number:"1/75",language:"en",grade:"10",gradingCompany:"PSA",
  gradeQualifier:"",variant:"1st Edition Holofoil",finish:"holofoil",promoType:"none",edition:"first_edition",
  identityStatus:"exact",cardState:"graded"};
const query = {calendar:"t85316",print:"first-edition-holo",track:"PSA 10"};
const target=trendTarget(query.calendar,query.print), key=storedKey(target);
const body={key,through:"2026-11-30",series:{"PSA 10":[["2021-01-28",350000,2],["2024-02-21",450000,1]],RAW:[["2024-06-05",3000,1]]}};
const now=Date.parse("2026-12-16");

test("retained sale requires exact printing and title evidence, including an unambiguous grader and label",()=>{
  const view=classify("22719",example,{});
  assert.deepEqual(view,{key:target.key,label:"PSA 10",cents:158399,date:"2022-01-18"});
  for(const extra of [
    {grade:"9"},{gradingCompany:"CGC"},{gradeQualifier:"Pristine"},{printing:"Unlimited Holofoil"},{currency:"EUR"},
    {amount:0},{amount:Infinity},{soldAt:"2024-02-30"},{soldAt:"2026-12-01"},{sourceUrl:"https://example.com/itm/123456789123"},
    ...["PSA 9","PSA 10 BGS 9.5","CGC 10","PSA 10?","PSA 10 candidate","PSA 10 +","PSA 10 OC","PSA 10 lot"]
      .map(text=>({title:example.title.replace("PSA 10",text)})),
    {title:example.title.replace("1/75","20/75")},{title:example.title.replace("1st Edition","Unlimited")},
    {title:example.title.replace("1st Edition","")},{title:example.title.replace("Espeon","Umbreon")},
    {title:"Espeon 1st Edition Neo Discovery Holo PSA 1/75",grade:"1"},
    {gradingCompany:null,grade:null},{gradingCompany:"TAG",title:example.title.replace("PSA","TAG")},
  ]) assert.equal(classify("22719",{...example,...extra},{}),undefined,JSON.stringify(extra));
  assert.equal(classify("unknown",example,{}),undefined);
  assert.equal(classify("22719",{...example,title:example.title.replace("PSA 10",""),grade:null,gradingCompany:null},{}).label,"RAW");
});

test("the offline projection rejects incomplete pages, overlap, corrections, duplicated IDs and anomalous amounts before daily aggregation",()=>{
  const run=(sales,changes={},tier=[],pages=[])=>projectStored({broad:[{snapshot:{cardId:"22719",
    allGrades:true,hasMore:false,initialized:true,checkedDay:"2026-12-12",correctedSaleIds:[],correctedListingIds:[],
    sales,...changes}}],tier,pages,facts:{}});
  const other={...example,providerSaleId:"124",sourceUrl:"https://www.ebay.com/itm/123456789124",amount:1600};
  assert.throws(()=>run([example],{hasMore:true}));
  assert.throws(()=>run([example],{},[],[{sales:[],count:1}]));
  assert.deepEqual(run([example,other]).output[0].series,{"PSA 10":[["2022-01-18",159200,2]]});
  assert.deepEqual(run([example,example]).output,[]);
  assert.deepEqual(run([example],{correctedSaleIds:["123"]}).output,[]);
  assert.deepEqual(run([example],{},[{brief:{sales:[["1",example.sourceUrl]]}}]).output,[]);
  assert.deepEqual(run([example],{},[{brief:{correctedListingIds:["123456789123"]}}]).output,[]);
  assert.deepEqual(run([example],{},[],[{sales:[{platform:"eBay",url:example.sourceUrl+"?other=1"}],count:1}]).output,[]);
  const prices=[1800,1700,1600,1500,15000].map((amount,i)=>({...other,amount,sourceUrl:other.sourceUrl+i,providerSaleId:"21"+i}));
  assert.deepEqual(run(prices).counts,{graded:4,extreme:1});
});

test("a signed calendar can fill empty dates only and cannot enter the value or comparable-sales paths",()=>{
  const view=storedProjection(target,body,"PSA 10",now);
  assert.ok(view);
  assert.equal(view.series,undefined);
  assert.deepEqual(view.starts,{"PSA 10":"2021-01-28",RAW:"2024-06-05"});
  assert.equal(storedProjection(trendTarget(query.calendar,"unlimited-holo"),body,"PSA 10",now),null);
  assert.equal(storedProjection(target,{...body,series:{RAW:[["2026-12-03",10000,2]]}},"RAW",now),null);
  assert.equal(matchedTrend(ctx,view,"PSA 10",now),null);
  assert.deepEqual(matchingMarketSales(ctx,[view,body,...view.days]),[]);
  const base={available:["PSA 10"],points:[],daily:[{recordedAt:"2024-02-21",amount:1234,count:2}]};
  const filled=matchingCalendar(ctx,view,"PSA 10",base,now);
  assert.equal(filled.daily.length,2);
  assert.equal(filled.daily[0].amount,3500);
  assert.equal(filled.daily[0].venue,"eBay · PkmnPrices");
  assert.equal(filled.daily[1],base.daily[0]);
  assert.equal(base.daily.length,1);
  assert.equal(matchingCalendar({...ctx,edition:"unlimited",variant:"Unlimited Holofoil"},view,"PSA 10",base,now),base);
  assert.equal(matchingCalendar(ctx,view,"BGS 10",base,now),base);
  for (const patch of [{days:[...view.days,...view.days]},{currency:"EUR"},{track:"PSA 9"},
    {variant:"unlimited-holo"},{starts:{"PSA 10":"2021-02-31"}},{starts:{"PSA 10":"2021-01-02"}},
    {product:{...view.product,number:"2/75"}}]) assert.equal(matchingCalendar(ctx,{...view,...patch},"PSA 10",base,now),base);
});

test("saved history is private, requires a verified account, and has no provider refresh",async t=>{
  const old = {...process.env};
  t.after(()=>{
    for (const k of ["NEXT_PUBLIC_SUPABASE_URL","SUPABASE_SECRET_KEY"]) {
      if (old[k] === undefined) delete process.env[k]; else process.env[k]=old[k];
    }
  });
  process.env.NEXT_PUBLIC_SUPABASE_URL="https://mica-fixture.supabase.co";
  process.env.SUPABASE_SECRET_KEY="fixture-server";
  const network=t.mock.method(globalThis,"fetch",async(url,init)=>{
    if (String(url)!=="https://mica-fixture.supabase.co/auth/v1/user") throw new Error("Unexpected request");
    const auth=new Headers(init.headers).get("authorization");
    if (!["Bearer member","Bearer guest"].includes(auth))
      return Response.json({message:"expired"},{status:401});
    return Response.json({id:"fixture",is_anonymous:auth==="Bearer guest"});
  });
  const read=t.mock.method(responseCache,"read",async ([k])=>new Map([[k,{body}]]));
  const invoke=async (auth,params=query)=>{
    const headers={};
    const res={headers,setHeader(name,value){this.headers[name.toLowerCase()]=value;},
      status(code){this.code=code;return this;},json(data){this.data=data;}};
    await archive({method:"GET",query:params,headers:auth?{authorization:auth}:{}},res);
    return res;
  };
  for (const patch of [{calendar:["t85316"]},{print:null},{track:"PSA 9.5"},{trend:query.calendar}])
    assert.equal((await invoke("Bearer member",{...query,...patch})).code,400);
  assert.equal((await invoke("Bearer member",{...query,calendar:"t246723",print:"unlimited-holo"})).code,404);
  assert.equal((await invoke()).code,401);
  assert.equal(network.mock.callCount(),0);
  for (const value of ["Bearer guest","Bearer expired"]) {
    const res=await invoke(value);
    assert.equal(res.code,401);
    assert.equal(res.headers["cache-control"],"private, no-store");
    assert.equal(res.headers["cdn-cache-control"],"no-store");
  }
  assert.equal(read.mock.callCount(),0);
  const res=await invoke("Bearer member");
  assert.equal(res.code,200);
  assert.equal(res.headers["cache-control"],"private, no-store");
  assert.equal(res.headers["cdn-cache-control"],"no-store");
  assert.deepEqual(res.data.days,body.series["PSA 10"]);
  assert.equal(res.data.series,undefined);
  assert.equal(res.data.key,undefined);
  assert.equal(read.mock.calls[0].arguments[0][0],key);
  assert.equal(network.mock.callCount(),3);
  read.mock.mockImplementation(async()=>new Map());
  const missing=await invoke("Bearer member");
  assert.equal(missing.code,404);
  const preview=await invoke(null,{trend:query.calendar,print:query.print,track:query.track});
  assert.equal(preview.code,404);
  assert.equal(preview.data.stored,true);
  assert.equal(preview.data.days,undefined);
  assert.equal(network.mock.callCount(),4);
});
