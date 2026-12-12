import test from "node:test";
import assert from "node:assert/strict";
import cards from "../api/cards.js";

const url = "https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json";
const instant = Date.parse("2026-12-11T12:00:00Z");
const day = 86_400_000;
function feed(time, amount) {
  return Response.json({version:1, createdAt:new Date(time).toISOString(), priceGuides:[
    {idProduct:65, idCategory:51, trend:amount, avg7:0, "trend-holo":8, extra:"ignored"},
    {idProduct:66, idCategory:51, avg30:5},
    {idProduct:129, idCategory:50, trend:500},
  ]});
}
function response() {
  return { headers:{}, setHeader(k,v){this.headers[k]=v;}, status(n){this.code=n; return this;},
    json(data){this.body=data; return this;} };
}

test("guide routes only share public guide responses and download the fixed official feed once across shards", async t => {
  t.mock.method(Date, "now", () => instant);
  let count = 0;
  t.mock.method(globalThis, "fetch", async (target, options) => {
    count++;
    assert.equal(target, url);
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.deepEqual(options.headers, {Accept:"application/json"});
    return feed(instant, 12);
  });
  const invoke = async (query, headers={}) => {
    const out = response();
    await cards({method:"GET", query, headers}, out);
    return out;
  };
  for (const query of [{guideShard:"40"}, {guideShard:"1"}, {guideShard:["01"]}, {guideShard:"01",lookups:"[]"}]) {
    const invalid = await invoke(query);
    assert.equal(invalid.code, 400);
    assert.equal(invalid.headers["Cache-Control"], "no-store");
  }
  assert.equal(count,0);
  const [one,two,privateRequest] = await Promise.all([
    invoke({guideShard:"01"}), invoke({guideShard:"02"}, {origin:"capacitor://localhost"}),
    invoke({guideShard:"01"}, {cookie:"fixture", authorization:"Bearer fixture"}),
  ]);
  assert.equal(count,1);
  assert.deepEqual(one.body.products, {"65":{trend:12,"trend-holo":8}});
  assert.deepEqual(two.body.products, {"66":{avg30:5}});
  assert.equal(two.headers["Access-Control-Allow-Origin"],"capacitor://localhost");
  assert.match(one.headers["CDN-Cache-Control"], /max-age=86400/);
  assert.equal(privateRequest.headers["Cache-Control"], "no-store");
  assert.equal(privateRequest.headers["CDN-Cache-Control"], undefined);
});

test("guide downloads are bounded and back off after failure while retaining the last successful feed", async t => {
  const {publicGuideShard} = await import("../lib/cardmarket-guide.js?retry-test");
  let now = instant, count = 0;
  t.mock.method(Date,"now",() => now);
  t.mock.method(globalThis,"fetch",async () => {
    count++;
    if (count === 1) return new Response("oversize",{headers:{"content-length":String(64*1024*1024)}});
    if (count === 3) return Response.json({version:1,createdAt:"bad",priceGuides:[]});
    return feed(count === 4 ? instant-day : now, count);
  });
  assert.equal(await publicGuideShard(1),null);
  assert.equal(await publicGuideShard(2),null);
  assert.equal(count,1);
  now += 300_001;
  const saved = (await publicGuideShard(1)).body;
  assert.equal(saved.products[65].trend,2);
  now += day + 1;
  assert.deepEqual((await publicGuideShard(1)).body,saved);
  assert.equal((await publicGuideShard(1)).maxAge,300);
  assert.equal(count,3);
  now += 300_001;
  assert.deepEqual((await publicGuideShard(1)).body,saved);
  assert.equal(count,4);
  now += day + 1;
  assert.equal((await publicGuideShard(1)).body.products[65].trend,5);
});

test("an early check expires with the publication and a delayed feed gets a bounded retry", async t => {
  const {publicGuideShard} = await import("../lib/cardmarket-guide.js?publication-day");
  let now = instant, count = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async () => {
    count++;
    return feed(count < 3 ? instant - day + 7_200_000 : now, count < 3 ? 12 : 15);
  });
  assert.equal((await publicGuideShard(1)).maxAge, 7200);
  now += 7_200_000;
  const delayed = await publicGuideShard(1);
  assert.equal(delayed.maxAge, 3600);
  assert.equal(delayed.body.products[65].trend, 12);
  assert.equal((await publicGuideShard(1)).body.products[65].trend, 12);
  now += 3_600_000;
  assert.equal((await publicGuideShard(1)).body.products[65].trend, 15);
  assert.equal(count, 3);
});

test("an oversized streamed guide without Content-Length is cancelled", async t => {
  const {publicGuideShard} = await import("../lib/cardmarket-guide.js?stream-limit");
  let cancelled = false;
  const chunk = new Uint8Array(1024*1024);
  t.mock.method(globalThis,"fetch",async () => new Response(new ReadableStream({
    pull(controller) {controller.enqueue(chunk);},
    cancel() {cancelled=true;},
  })));
  assert.equal(await publicGuideShard(1), null);
  assert.equal(cancelled, true);
});
