import test from "node:test";
import assert from "node:assert/strict";
import {
  claimPkmnPricesCredits,
  requestCreditBound,
  pkmnPricesRequests,
} from "../lib/pkmnprices-requests.js";
import {
  fetchPkmnPricesLookup,
  fetchPkmnPricesSealedSearch,
  fetchPkmnPricesSealedProduct,
} from "../lib/providers/pkmnprices.js";

const configuredClaim = pkmnPricesRequests.claim;
const authenticate = pkmnPricesRequests.authenticate;

test("paid reads reject absent, malformed and invalid sessions without provider traffic", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ error: "invalid session" }, { status: 401 });
  });
  for (const authorization of [undefined, "malformed", "Bearer invalid"]) {
    let status;
    const headers = {};
    const response = {
      setHeader: (k, v) => (headers[k] = v),
      status: (v) => {
        status = v;
        return response;
      },
      json: () => {},
    };
    assert.equal(
      await authenticate({ headers: { authorization } }, response, {
        supabaseUrl: "https://fixture.supabase.co",
        supabaseSecretKey: "fixture",
      }),
      false,
    );
    assert.equal(status, 401);
    assert.equal(headers["Cache-Control"], "no-store");
  }
  assert.equal(calls, 1);
});

test("server requires verified Pro configuration and a private ledger before any outbound request", async () => {
  for (const config of [
    {},
    { pkmnpricesPlan: "pro" },
    {
      pkmnpricesPlan: "free",
      supabaseUrl: "https://fixture.supabase.co",
      supabaseSecretKey: "fixture",
    },
  ])
    await assert.rejects(
      configuredClaim(
        "https://api.pkmnprices.com/v1/cards/1",
        undefined,
        config,
      ),
      (e) => e.code === "provider_budget_unconfigured",
    );
});

test("provider bounds cover every paid endpoint and reject unknown or unlimited URLs", () => {
  for (const [path, expected] of [
    ["cards/123", 1],
    ["sealed/12", 1],
    ["cards?per_page=20", 20],
    ["sealed?per_page=12", 12],
    ["cards/123/prices/history?limit=365", 365],
    ...["ebay", "tcgplayer", "cardmarket"].map((s) => [
      `cards/123/listings/${s}?limit=10`,
      10,
    ]),
  ])
    assert.equal(
      requestCreditBound("https://api.pkmnprices.com/v1/" + path),
      expected,
    );
  for (const path of [
    "cards",
    "cards?per_page=21",
    "cards?per_page=-1",
    "cards/1/prices/history?limit=366",
    "unknown",
  ])
    assert.throws(() =>
      requestCreditBound("https://api.pkmnprices.com/v1/" + path),
    );
  assert.throws(() => requestCreditBound("https://hostile.example/v1/cards/1"));
});

test("separate request instances share compare-and-set pacing and the locked daily ledger", async (t) => {
  let clock = Date.parse("2026-10-04T00:00:00Z"),
    reserved = 0;
  const row = {
    updated_at: new Date(clock).toISOString(),
    rate_limit_resets_at: null,
  };
  const slots = [];
  t.mock.method(globalThis, "setTimeout", (callback, ms) => {
    clock += ms;
    queueMicrotask(callback);
    return 0;
  });
  const database = {
    async rpc(name, args) {
      assert.equal(name, "reserve_provider_daily_credits");
      assert.equal(args.p_daily_budget, 20_000);
      row.updated_at = new Date(clock).toISOString();
      const granted = Math.min(args.p_requested, 20_000 - reserved);
      reserved += granted;
      return { data: granted, error: null };
    },
    from(table) {
      assert.equal(table, "provider_sync_status");
      let patch, expected;
      const query = {
        eq(key, value) {
          if (key === "rate_limit_resets_at") expected = value;
          return query;
        },
        is(key, value) {
          assert.equal(key, "rate_limit_resets_at");
          expected = value;
          return query;
        },
        update(value) {
          patch = value;
          return query;
        },
        select() {
          if (!patch) return query;
          if (row.rate_limit_resets_at !== expected)
            return Promise.resolve({ data: [], error: null });
          Object.assign(row, patch);
          slots.push(Date.parse(patch.rate_limit_resets_at));
          return Promise.resolve({
            data: [{ provider: "pkmnprices" }],
            error: null,
          });
        },
        async single() {
          return { data: structuredClone(row), error: null };
        },
      };
      return query;
    },
  };
  await Promise.all([
    claimPkmnPricesCredits(database, 12),
    claimPkmnPricesCredits(database, 20),
  ]);
  assert.equal(reserved, 32);
  assert.equal(slots.length, 2);
  assert(slots[1] - slots[0] >= 1250);
  reserved = 19_999;
  await assert.rejects(
    claimPkmnPricesCredits(database, 10),
    (e) => e.code === "provider_daily_budget_reached",
  );
  assert.equal(reserved, 20_000);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    claimPkmnPricesCredits(database, 1, controller.signal),
    (e) => e.name === "AbortError",
  );
  await assert.rejects(
    claimPkmnPricesCredits({ rpc: async () => ({ error: true }) }, 1),
    (e) => e.code === "provider_budget_unavailable",
  );
});

test("cached and simultaneous identical reads spend once; errors stop and are not cached", async (t) => {
  pkmnPricesRequests.cache.clear();
  pkmnPricesRequests.pending.clear();
  let claims = 0,
    requests = 0,
    status = 200;
  t.mock.method(pkmnPricesRequests, "claim", async (url) => {
    assert.equal(requestCreditBound(url), 12);
    claims++;
  });
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return Response.json(
      status === 200 ? { data: [] } : { error: { code: "quota_exceeded" } },
      { status },
    );
  });
  await Promise.all(
    Array.from({ length: 8 }, () =>
      fetchPkmnPricesSealedSearch("fixture", "etb", "en"),
    ),
  );
  await fetchPkmnPricesSealedSearch("fixture", "etb", "en");
  assert.equal(requests, 1);
  assert.equal(claims, 1);
  status = 429;
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(
      fetchPkmnPricesSealedSearch("fixture", "different product", "de"),
      (e) => e.status === 429,
    );
  assert.equal(requests, 3);
  assert.equal(claims, 3);
  status = 503;
  await assert.rejects(
    fetchPkmnPricesSealedSearch("fixture", "unavailable product", "ja"),
    (e) => e.status === 503,
  );
  assert.equal(requests, 6);
  assert.equal(claims, 6);
});

test("pacing headroom covers delayed delivery within the ten-second deadline", () => {
  // Requests delivered in any 60s can only come from slots in a 70s interval.
  const maximum = Math.floor((60_000 + 10_000) / 1250) + 1;
  assert(maximum <= 60);
});

test("sealed detail requests both available currencies and preserves returned mapped links", async (t) => {
  pkmnPricesRequests.cache.clear();
  pkmnPricesRequests.pending.clear();
  t.mock.method(pkmnPricesRequests, "claim", async (url) =>
    assert.equal(requestCreditBound(url), 1),
  );
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    assert.equal(url.pathname, "/v1/sealed/42");
    assert.equal(url.searchParams.get("currency"), null);
    return Response.json({
      id: 42,
      name: "Synthetic ETB",
      cardmarket_product_id: 123,
      cardmarket_url:
        "https://www.cardmarket.com/en/Pokemon/Products/Elite-Trainer-Boxes/Synthetic-ETB",
      prices: [
        {
          source: "cardmarket",
          currency: "EUR",
          market_price: 50,
          created_at: "2026-10-01",
        },
      ],
    });
  });
  const product = await fetchPkmnPricesSealedProduct("fixture", 42);
  assert.equal(product.externalIds.cardmarket, 123);
  assert.equal(product.quotes[0].currency, "EUR");
  assert.equal(product.quotes[0].providerUrl, product.cardmarketUrl);
  assert.equal(product.quotes[0].amount, 50);
});

test("history quota exhaustion retains the validated card and stops without another paid request", async (t) => {
  t.mock.method(pkmnPricesRequests, "claim", async () => {});
  for (const includeEur of [true, false]) {
    pkmnPricesRequests.cache.clear();
    pkmnPricesRequests.pending.clear();
    let outbound = 0;
    t.mock.method(globalThis, "fetch", async () => {
      outbound++;
      return outbound === 1
        ? Response.json({
            id: 20618,
            prices: [
              {
                source: "tcgplayer",
                currency: "USD",
                condition: "Near Mint",
                variant: "Holofoil",
                market_price: 125.23,
              },
            ],
          })
        : Response.json({ error: { code: "quota_exceeded" } }, { status: 429 });
    });
    const result = await fetchPkmnPricesLookup(
      "fixture",
      { pkmnpricesId: "20618" },
      undefined,
      { includeEur, includeEurHistory: true },
    );
    assert.equal(result.card.id, 20618);
    assert.equal(result.card.prices[0].market_price, 125.23);
    assert.equal(result.historyStatus, "rate_limited");
    assert.deepEqual(result.history, []);
    assert.equal(
      outbound,
      2,
      "no retry, next currency or history page after exhaustion",
    );
  }
});

test("sealed USD and EUR history use their bounded endpoints and keeps source aggregates separate from sold evidence", async (t) => {
  pkmnPricesRequests.cache.clear();
  const bounds = [],
    urls = [];
  t.mock.method(pkmnPricesRequests, "claim", async (url) =>
    bounds.push(requestCreditBound(url)),
  );
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    urls.push(url);
    if (url.pathname.endsWith("/prices/history")) {
      const currency = url.searchParams.get("currency");
      assert.ok(["usd", "eur"].includes(currency));
      assert.equal(url.pathname, "/v1/sealed/5678/prices/history");
      assert.equal(url.searchParams.get("period"), "365d");
      assert.equal(url.searchParams.get("limit"), "365");
      const page = Number(url.searchParams.get("page"));
      return Response.json({
        data: [
          {
            date: page === 1 ? "2026-10-01" : "2026-10-02",
            avg: page * 100,
            source: currency === "eur" ? "cardmarket" : "tcgplayer",
            currency: currency.toUpperCase(),
            condition: "Near Mint",
          },
        ],
        pagination: { page, total_pages: 2 },
      });
    }
    return Response.json({ id: 5678, name: "Fixture ETB", prices: [] });
  });
  const product = await fetchPkmnPricesSealedProduct(
    "fixture",
    "5678",
    undefined,
    { includeHistory: true },
  );
  assert.deepEqual(bounds, [1, 365, 365, 365, 365]);
  assert.equal(urls.length, 5);
  assert.equal(product.historyStatus, "live");
  assert.deepEqual(
    product.history.map((point) => [
      point.amount,
      point.currency,
      point.finish,
      point.gradingCompany,
    ]),
    [
      [100, "USD", "sealed", null],
      [200, "USD", "sealed", null],
      [100, "EUR", "sealed", null],
      [200, "EUR", "sealed", null],
    ],
  );
  assert.equal(product.history[0].quality.sourceCondition, "Near Mint");
  assert.equal(product.capabilities.completedSales, "not_requested");
  assert.equal(
    product.quotes.length,
    0,
    "history does not invent a current quote",
  );
});

test("sealed optional history quota failure retains current prices and stops further paid reads", async (t) => {
  pkmnPricesRequests.cache.clear();
  pkmnPricesRequests.pending.clear();
  t.mock.method(pkmnPricesRequests, "claim", async () => {});
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return calls === 1
      ? Response.json({
          id: 88,
          name: "Fixture box",
          prices: [
            {
              source: "tcgplayer",
              currency: "USD",
              market_price: 120,
              created_at: new Date().toISOString(),
            },
          ],
        })
      : Response.json({ error: { code: "quota_exceeded" } }, { status: 429 });
  });
  const product = await fetchPkmnPricesSealedProduct("fixture", 88, undefined, {
    includeHistory: true,
  });
  assert.equal(product.quotes[0].amount, 120);
  assert.equal(product.quotes[0].currency, "USD");
  assert.equal(product.historyStatus, "rate_limited");
  assert.deepEqual(product.history, []);
  assert.equal(calls, 2);
});

test("durable history survives cold reads and refreshes only the new day once", async (t) => {
  pkmnPricesRequests.cache.clear();
  pkmnPricesRequests.pending.clear();
  const saved = new Map();
  let calls = 0;
  const periods = [];
  t.mock.method(pkmnPricesRequests, "claim", async () => {});
  t.mock.method(pkmnPricesRequests, "claimCache", async () => true);
  t.mock.method(
    pkmnPricesRequests,
    "readCache",
    async (key) => saved.get(key) || null,
  );
  t.mock.method(pkmnPricesRequests, "saveCache", async (key, body) =>
    saved.set(key, {
      body: structuredClone(body),
      fetchedAt: Date.now(),
      expires: Date.now() + 86_400_000,
    }),
  );
  t.mock.method(globalThis, "fetch", async (input) => {
    calls++;
    const url = new URL(input);
    if (url.pathname.endsWith("/prices/history")) {
      periods.push(url.searchParams.get("period"));
      return Response.json({
        data: [
          {
            date: periods.length === 1 ? "2026-01-01" : "2026-01-03",
            source: "tcgplayer",
            currency: "USD",
            condition: "Near Mint",
            variant: "Holofoil",
            avg: 100 + periods.length,
          },
        ],
        pagination: { page: 1, total_pages: 1 },
      });
    }
    return Response.json({ id: 5678, name: "Fixture ETB", prices: [] });
  });
  const get = () =>
    fetchPkmnPricesSealedProduct("fixture", 5678, undefined, {
      includeHistory: true,
      currencies: ["usd"],
    });
  const first = await get();
  assert.equal(first.history.length, 1);
  assert.equal(calls, 2);
  pkmnPricesRequests.cache.clear();
  await get();
  assert.equal(
    calls,
    2,
    "cold instance reads the durable response without spending",
  );
  for (const [key, entry] of saved)
    if (key.includes("history-series-v1:")) {
      entry.expires = Date.now() - 1;
      entry.body.checkedDay = new Date(Date.now() - 86_400_000)
        .toISOString()
        .slice(0, 10);
    }
  pkmnPricesRequests.cache.clear();
  const next = await get();
  assert.equal(periods[0], "365d");
  assert.equal(periods[1], "1d");
  assert.equal(next.history.length, 2);
  assert.equal(calls, 3);
  pkmnPricesRequests.cache.clear();
  await get();
  assert.equal(calls, 3, "same-day reload reuses both saved days");
});

test("completed requests settle their bounded reservation against the original UTC day", async (t) => {
  for (const [key, value] of Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: "https://usage-fixture.supabase.co",
    SUPABASE_SECRET_KEY: "fixture",
  })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const rows = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(
      new URL(input).pathname,
      "/rest/v1/rpc/record_provider_request_usage",
    );
    rows.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  });
  const url =
    "https://api.pkmnprices.com/v1/cards/17262/listings/ebay?limit=20";
  await pkmnPricesRequests.recordUsage(
    url,
    200,
    { data: [{}, {}] },
    null,
    "2026-10-09",
  );
  await pkmnPricesRequests.recordUsage(
    url,
    503,
    null,
    "transport_error",
    "2026-10-09",
  );
  assert.equal(rows[0].p_reserved, 20);
  assert.equal(rows[0].p_returned, 2);
  assert.equal(rows[0].p_credit_day, "2026-10-09");
  assert.equal(rows[1].p_returned, null);
  assert.equal(rows[1].p_status, 503);
  assert.notEqual(rows[0].p_request_key, rows[1].p_request_key);
});

test("shared slab archive follows short cursor pages once, then polls only new ingestions on the next day", async (t) => {
  const { fetchPkmnPricesSalesHistory } =
    await import("../lib/providers/pkmnprices.js");
  pkmnPricesRequests.cache.clear();
  pkmnPricesRequests.pending.clear();
  const saved = new Map(),
    urls = [];
  t.mock.method(pkmnPricesRequests, "claim", async () => {});
  t.mock.method(pkmnPricesRequests, "claimCache", async (key) => {
    if (key.includes("ebay-archive") && !saved.has(key))
      saved.set(key, { body: {}, expires: 0 });
    return true;
  });
  t.mock.method(
    pkmnPricesRequests,
    "readCache",
    async (key) => saved.get(key) || null,
  );
  t.mock.method(
    pkmnPricesRequests,
    "saveCache",
    async (key, body, token, { pending = false } = {}) =>
      saved.set(key, {
        body: structuredClone(body),
        fetchedAt: Date.now(),
        expires: pending ? Date.now() - 1 : Date.now() + 86400000,
      }),
  );
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    if (url.searchParams.has("updated_since")) return Response.json({data:[],pagination:{has_more:false}});
    urls.push(url);
    if (!url.pathname.endsWith("/listings/ebay"))
      return Response.json({
        id: 22719,
        name: "Espeon",
        number: "1",
        total_set_number: "75",
        set: { name: "Neo Discovery" },
        language: "en",
      });
    assert.equal(
      url.searchParams.get("variant"),
      null,
      "edition labels must not hide exact sales",
    );
    const cursor = url.searchParams.get("cursor"),
      since = url.searchParams.get("since");
    const id = since ? "3003" : cursor ? "3001" : "3002";
    const row = {
      ebay_listing_id: id,
      title: "Espeon Neo Discovery 1/75 CGC 8.5 Unlimited Holo",
      price: since ? 632 : 260,
      currency: "USD",
      grader: "CGC",
      grade: "8.5",
      variant: "Unlimited Holofoil",
      language: "English",
      attribution: "exact",
      sold_at: since ? "2026-10-10" : "2026-08-01",
      ingested_at: since ? "2026-10-10T00:00:00Z" : "2026-10-09T00:00:00Z",
      listing_url: "https://www.ebay.com/itm/" + id,
    };
    return Response.json({
      data: [
        row,
        {
          ...row,
          ebay_listing_id: id + "9",
          variant: "1st Edition Holofoil",
          title: "1st Edition " + row.title.replace("Unlimited", ""),
        },
      ],
      pagination: {
        has_more: !since && !cursor,
        next_cursor: !since && !cursor ? "older" : null,
      },
    });
  });
  const lookup = {
    pkmnpricesId: "22719",
    name: "Espeon",
    set: "Neo Discovery",
    number: "1/75",
    language: "en",
    variant: "Holofoil",
    finish: "holofoil",
    edition: "unlimited",
    grader: "CGC",
    grade: "8.5",
    currency: "USD",
  };
  const quote = await fetchPkmnPricesSalesHistory("archive-fixture", lookup, undefined, {quoteFirst:true});
  assert.equal(quote.sales.length, 1);
  assert.equal(quote.hasMore, true);
  assert.equal(urls.filter(u => u.pathname.endsWith("/ebay")).length, 1);
  const reads = urls.length;
  const repeated = await fetchPkmnPricesSalesHistory("archive-fixture", { ...lookup, pkmnpricesId: quote.cardId }, undefined, { quoteFirst:true });
  assert.equal(repeated.retrievedAt, quote.retrievedAt);
  assert.equal(repeated.hasMore, true);
  assert.equal(urls.length, reads, "an exact archived quote paints before provider resolution or older pages");
  const first = await fetchPkmnPricesSalesHistory("archive-fixture", lookup);
  assert.equal(first.sales.length, 2);
  assert.equal(first.hasMore, false);
  assert.equal(urls.filter((u) => u.pathname.endsWith("/ebay")).length, 2);
  pkmnPricesRequests.cache.clear();
  await fetchPkmnPricesSalesHistory("archive-fixture", {
    ...lookup,
    clientId: "another-user",
  });
  assert.equal(
    urls.filter((u) => u.pathname.endsWith("/ebay")).length,
    2,
    "another visit/account reuses the shared archive",
  );
  for (const [key, entry] of saved)
    if (key.includes("ebay-archive")) {
      entry.expires = Date.now() - 1;
      entry.body.checkedDay = "2026-10-08";
    }
  pkmnPricesRequests.cache.clear();
  const next = await fetchPkmnPricesSalesHistory("archive-fixture", lookup);
  const queries = urls.filter((u) => u.pathname.endsWith("/ebay"));
  assert.equal(queries.length, 3);
  assert.equal(queries[2].searchParams.get("since"), "2026-10-09T00:00:00Z");
  assert.equal(queries[2].searchParams.get("cursor"), null);
  assert.equal(next.sales.length, 3);
  pkmnPricesRequests.cache.clear();
  await fetchPkmnPricesSalesHistory("archive-fixture", lookup);
  assert.equal(urls.filter((u) => u.pathname.endsWith("/ebay")).length, 3);
});

test("retained aggregate pages resume after quota failure without repurchasing old pages", async (t) => {
  pkmnPricesRequests.cache.clear();
  pkmnPricesRequests.pending.clear();
  const saved = new Map(),
    requested = [];
  let fail = true;
  t.mock.method(pkmnPricesRequests, "claim", async () => {});
  t.mock.method(pkmnPricesRequests, "claimCache", async () => true);
  t.mock.method(
    pkmnPricesRequests,
    "readCache",
    async (key) => saved.get(key) || null,
  );
  t.mock.method(
    pkmnPricesRequests,
    "saveCache",
    async (key, body, token, { pending = false } = {}) =>
      saved.set(key, {
        body: structuredClone(body),
        fetchedAt: Date.now(),
        expires: pending ? 0 : Date.now() + 86400000,
      }),
  );
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    if (!url.pathname.endsWith("/prices/history"))
      return Response.json({ id: 77, name: "Fixture box", prices: [] });
    const page = Number(url.searchParams.get("page"));
    requested.push(page);
    if (page === 2 && fail) {
      fail = false;
      return Response.json(
        { error: { code: "quota_exceeded" } },
        { status: 429 },
      );
    }
    return Response.json({
      data: [
        {
          date: `2026-01-0${page}`,
          avg: page * 100,
          source: "tcgplayer",
          currency: "USD",
        },
      ],
      pagination: { page, total_pages: 3 },
    });
  });
  const get = () =>
    fetchPkmnPricesSealedProduct("resume-fixture", 77, undefined, {
      includeHistory: true,
      currencies: ["usd"],
    });
  const first = await get();
  assert.equal(first.history.length, 1);
  assert.equal(first.historyStatus, "rate_limited");
  pkmnPricesRequests.cache.clear();
  const next = await get();
  assert.equal(next.history.length, 3);
  assert.equal(next.historyStatus, "live");
  assert.deepEqual(requested, [1, 2, 2, 3]);
  pkmnPricesRequests.cache.clear();
  await get();
  assert.deepEqual(requested, [1, 2, 2, 3]);
  const series = [...saved.entries()].find(([key]) =>
    key.includes("history-series-v1:"),
  )[1];
  series.expires = 0;
  series.body.checkedDay = new Date(Date.now() - 3 * 86400000)
    .toISOString()
    .slice(0, 10);
  pkmnPricesRequests.cache.clear();
  // Missed days use a bounded delta, not another full-year download.
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    assert.equal(url.searchParams.get("period"), "3d");
    return Response.json({ data: [], pagination: { page: 1, total_pages: 1 } });
  });
  assert.equal((await get()).history.length, 3);
});

test('durable cache fails closed on read failure and lost write lease', async t => {
  for (const [key, value] of Object.entries({NEXT_PUBLIC_SUPABASE_URL: 'https://cache-fixture.supabase.co', SUPABASE_SECRET_KEY: 'fixture'})) {
    const old = process.env[key]; process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json({message: 'unavailable'}, {status: 503}));
  await assert.rejects(pkmnPricesRequests.readCache('fixture'), {code: 'provider_cache_unavailable'});
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(init.method, 'PATCH');
    assert.equal(JSON.parse(init.body).refresh_token, 'lease-fixture');
    return Response.json([]); // A concurrent worker has replaced the lease.
  });
  await assert.rejects(pkmnPricesRequests.saveCache('fixture', {rows: []}, 'lease-fixture', {hold: true}), {code: 'provider_cache_write_failed'});
});

test('slab archive checkpoints each cursor and preserves conflicting transaction evidence', async t => {
  const {fetchPkmnPricesSalesHistory} = await import('../lib/providers/pkmnprices.js');
  pkmnPricesRequests.cache.clear(); pkmnPricesRequests.pending.clear();
  const saved = new Map(), cursors = []; let interrupt = true;
  t.mock.method(pkmnPricesRequests, 'claim', async () => {});
  t.mock.method(pkmnPricesRequests, 'claimCache', async () => true);
  t.mock.method(pkmnPricesRequests, 'readCache', async key => saved.get(key) || null);
  t.mock.method(pkmnPricesRequests, 'saveCache', async (key, body, token, {pending = false} = {}) => saved.set(key, {body: structuredClone(body), fetchedAt: Date.now(), expires: pending ? 0 : Date.now() + 86400000}));
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (!url.pathname.endsWith('/listings/ebay')) return Response.json({id: 22719, name: 'Espeon', number: '1', total_set_number: '75', set: {name: 'Neo Discovery'}, language: 'en'});
    if (url.searchParams.has('updated_since')) return Response.json({data:[],pagination:{has_more:false}});
    const cursor = url.searchParams.get('cursor'); cursors.push(cursor);
    if (cursor && interrupt) {interrupt = false; return Response.json({error: {code: 'quota_exceeded'}}, {status: 429});}
    const row = {ebay_listing_id: 'same-transaction', title: 'Espeon Neo Discovery 1/75 CGC 8.5 Unlimited Holo', price: cursor ? 632 : 260, currency: 'USD', grader: 'CGC', grade: '8.5', variant: 'Unlimited Holofoil', language: 'English', attribution: 'exact', sold_at: '2026-08-01', ingested_at: '2026-10-09T00:00:00Z', listing_url: 'https://www.ebay.com/itm/123456789012'};
    return Response.json({data: [row], pagination: {has_more: !cursor, next_cursor: cursor ? null : 'older'}});
  });
  const lookup = {pkmnpricesId: '22719', name: 'Espeon', set: 'Neo Discovery', number: '1/75', language: 'en', variant: 'Holofoil', finish: 'holofoil', edition: 'unlimited', grader: 'CGC', grade: '8.5', currency: 'USD'};
  await assert.rejects(fetchPkmnPricesSalesHistory('checkpoint-fixture', lookup), error => error.status === 429);
  const retained = [...saved.entries()].find(([key]) => key.includes('ebay-archive'))[1].body;
  assert.equal(retained.sales.length, 1); assert.equal(retained.backfillCursor, 'older');
  pkmnPricesRequests.cache.clear();
  const next = await fetchPkmnPricesSalesHistory('checkpoint-fixture', lookup);
  assert.deepEqual(cursors, [null, 'older', 'older']);
  assert.equal(next.sales.length, 2, 'conflicting prices survive ingestion so the valuation layer can exclude both');
  assert.equal(next.hasMore, false);
  const archive = [...saved.values()].find(entry => entry.body.initialized);
  archive.body.backfillCursor = 'older';
  archive.body.hasMore = true;
  archive.expires = 0;
  const page = [...saved.entries()].find(([key]) => key.includes('cursor=older'))[1];
  page.body.pagination = {has_more: true, next_cursor: 'older'};
  await assert.rejects(fetchPkmnPricesSalesHistory('checkpoint-fixture', lookup), /sales_cursor_repeated/);
  assert.equal(archive.body.sales.length, 2);
  assert.equal(archive.body.backfillCursor, 'older');
});

test("normalization upgrades reuse expired raw sale pages and poll only new ingestions", async (t) => {
  const { fetchPkmnPricesSalesHistory } =
    await import("../lib/providers/pkmnprices.js");
  pkmnPricesRequests.cache.clear();
  pkmnPricesRequests.pending.clear();
  const saved = new Map(),
    queries = [];
  const oldDay = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const row = {
    ebay_listing_id: "old-swirl",
    title:
      "CGC 8.5 Espeon 1st Edition Neo Discovery Holo SWIRL 1/75 Pokemon 2001",
    price: 900,
    currency: "USD",
    grader: "CGC",
    grade: "8.5",
    variant: "1st Edition Holofoil",
    language: "English",
    attribution: "exact",
    sold_at: "2026-02-24",
    ingested_at: "2026-10-09T00:00:00Z",
    listing_url: "https://www.ebay.com/itm/123456789012",
  };
  const url = new URL(
    "https://api.pkmnprices.com/v1/cards/22719/listings/ebay?limit=20&sort=date_desc&graded=true&grader=CGC&grade=8.5",
  );
  url.searchParams.sort();
  saved.set("upgrade-fixture\0" + url.href, {
    body: { data: [row], pagination: { has_more: false, next_cursor: null } },
    fetchedAt: Date.parse(oldDay),
    expires: 0,
  });
  t.mock.method(pkmnPricesRequests, "claim", async () => {});
  t.mock.method(pkmnPricesRequests, "claimCache", async () => true);
  t.mock.method(
    pkmnPricesRequests,
    "readCache",
    async (key) => saved.get(key) || null,
  );
  t.mock.method(
    pkmnPricesRequests,
    "saveCache",
    async (key, body, token, { pending = false } = {}) =>
      saved.set(key, {
        body: structuredClone(body),
        fetchedAt: Date.now(),
        expires: pending ? 0 : Date.now() + 86400000,
      }),
  );
  t.mock.method(globalThis, "fetch", async (input) => {
    const u = new URL(input);
    if (!u.pathname.endsWith("/listings/ebay"))
      return Response.json({
        id: 22719,
        name: "Espeon",
        number: "1",
        total_set_number: "75",
        set: { name: "Neo Discovery" },
        language: "en",
      });
    if (u.searchParams.has("updated_since")) return Response.json({data:[],pagination:{has_more:false}});
    queries.push(u);
    assert.equal(u.searchParams.get("since"), "2026-10-09T00:00:00Z");
    return Response.json({
      data: [],
      pagination: { has_more: false, next_cursor: null },
    });
  });
  const lookup = {
    pkmnpricesId: "22719",
    name: "Espeon",
    set: "Neo Discovery",
    number: "1/75",
    language: "en",
    variant: "Holofoil",
    finish: "holofoil",
    edition: "first_edition",
    grader: "CGC",
    grade: "8.5",
    currency: "USD",
  };
  const result = await fetchPkmnPricesSalesHistory("upgrade-fixture", lookup);
  assert.equal(result.sales.length, 1);
  assert.equal(result.sales[0].amount, 900);
  assert.equal(queries.length, 1);
  pkmnPricesRequests.cache.clear();
  await fetchPkmnPricesSalesHistory("upgrade-fixture", lookup);
  assert.equal(queries.length, 1);
});

test('current response freshness lasts 24 hours across midnight without deleting retained data', async t => {
  for (const [key,value] of Object.entries({NEXT_PUBLIC_SUPABASE_URL:'https://cache-fixture.supabase.co',SUPABASE_SECRET_KEY:'fixture'})) {
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const now=Date.parse('2026-10-14T23:59:00.000Z'),writes=[];
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async (input,init)=>{writes.push(JSON.parse(init.body));return Response.json([{cache_key:'fixture'}]);});
  const body={rows:[{date:'2025-01-01',avg:10}]};
  await pkmnPricesRequests.saveCache('fixture',body,'lease');
  assert.equal(Date.parse(writes[0].expires_at),now+86400000);
  assert.deepEqual(writes[0].body,body);
  await pkmnPricesRequests.saveCache('fixture',body,'lease',{pending:true});
  assert.equal(Date.parse(writes[1].expires_at),now);
  assert.deepEqual(writes[1].body,body);
});

test('daily corrections replace all prior prices, remove regrades, resume short pages and keep retained backfill from restoring them', async t => {
  const {fetchPkmnPricesSalesHistory,normalizePkmnPricesSale}=await import('../lib/providers/pkmnprices.js');
  pkmnPricesRequests.cache.clear();pkmnPricesRequests.pending.clear();
  const today=new Date().toISOString().slice(0,10),saved=new Map(),queries=[];
  const raw=(id,price,grade='10')=>({id,title:`Umbreon VMAX Evolving Skies 215/203 PSA ${grade} Holo`,price,currency:'USD',grader:'PSA',grade,variant:'Holofoil',attribution:'exact',sold_at:'2026-08-01',ingested_at:'2026-10-01T00:00:00Z',listing_url:`https://www.ebay.com/itm/${id}`});
  const initial={initialized:true,cardId:'17262',checkedDay:today,syncedThrough:'2026-10-01T00:00:00Z',sales:[normalizePkmnPricesSale(raw('123456789011',500)),normalizePkmnPricesSale(raw('123456789011',550)),normalizePkmnPricesSale(raw('123456789012',1000))],backfillCursor:'retained-old'};
  let interrupt=true;
  t.mock.method(pkmnPricesRequests,'claim',async()=>{});
  t.mock.method(pkmnPricesRequests,'claimCache',async()=>true);
  t.mock.method(pkmnPricesRequests,'readCache',async key=>{
    if(key.includes('ebay-archive')&&!saved.has(key))saved.set(key,{body:structuredClone(initial),expires:0});
    return saved.get(key)||null;
  });
  t.mock.method(pkmnPricesRequests,'saveCache',async(key,body,token,{pending=false}={})=>saved.set(key,{body:structuredClone(body),expires:pending?0:Date.now()+86400000}));
  t.mock.method(globalThis,'fetch',async input=>{
    const u=new URL(input);
    if(!u.pathname.endsWith('/ebay'))return Response.json({id:17262,name:'Umbreon VMAX',number:'215',total_set_number:'203',set:{name:'Evolving Skies'},language:'en'});
    queries.push(u);
    if(u.searchParams.has('updated_since')){
      for(const field of ['since','graded','grader','grade','variant'])assert.equal(u.searchParams.get(field),null,`corrections must include sales moved out of ${field}`);
      assert.equal(u.searchParams.get('updated_since'),'2026-10-19T00:00:00Z');
      if(u.searchParams.get('cursor')==='correction-2'){
        if(interrupt){interrupt=false;return Response.json({error:{code:'quota_exceeded'}},{status:429});}
        return Response.json({data:[{...raw('123456789012',800,'9'),updated_at:'2026-10-21T00:00:00Z'}],pagination:{has_more:false}});
      }
      return Response.json({data:[{...raw('123456789011',400),sale_type:'best_offer_accepted',updated_at:'2026-10-20T00:00:00Z'}],pagination:{has_more:true,next_cursor:'correction-2'}});
    }
    assert.equal(u.searchParams.get('cursor'),'retained-old');
    return Response.json({data:[raw('123456789011',500),raw('123456789012',1000)],pagination:{has_more:false}});
  });
  const lookup={pkmnpricesId:'17262',name:'Umbreon VMAX',set:'Evolving Skies',number:'215/203',language:'en',variant:'Holofoil',finish:'holofoil',edition:'unlimited',grader:'PSA',grade:'10',currency:'USD'};
  await assert.rejects(fetchPkmnPricesSalesHistory('corrections-fixture',lookup),e=>e.status===429);
  const checkpoint=[...saved.entries()].find(([key])=>key.includes('ebay-archive'))[1].body;
  assert.equal(checkpoint.correctionCursor,'correction-2');assert.equal(checkpoint.sales.filter(s=>s.providerSaleId==='123456789011').length,1);
  pkmnPricesRequests.cache.clear();
  const result=await fetchPkmnPricesSalesHistory('corrections-fixture',lookup);
  assert.equal(result.hasMore,false);assert.equal(result.sales.length,1);
  assert.equal(result.sales[0].amount,400);assert.equal(result.sales[0].saleType,'best_offer_accepted');
  assert.equal(result.sales[0].updatedAt,'2026-10-20T00:00:00Z');
  assert.equal(result.correctionsCheckedDay,today);assert.ok(Date.parse(result.correctionsThrough));
  assert.deepEqual(queries.map(u=>u.searchParams.get('cursor')),[null,'correction-2','correction-2','retained-old']);
  pkmnPricesRequests.cache.clear();
  await fetchPkmnPricesSalesHistory('corrections-fixture',{...lookup,clientId:'another-user'});
  assert.equal(queries.length,4,'same-day reopen and another account reuse corrected archive');
});

test("retained title review recovers only eligible transactions without a listings fetch or a cursor reset", async t => {
  const { fetchPkmnPricesSalesHistory, normalizePkmnPricesSale } = await import("../lib/providers/pkmnprices.js");
  const card = { id: 12933, name: "Blastoise", number: "002", total_set_number: "102", set: { name: "Base Set" }, language: "en" };
  const lookup = { name: card.name, number: "2/102", set: "Base Set", language: "en",
    pkmnpricesId: "12933", grader: "PSA", grade: "9", gradeQualifier: "", variant: "Holofoil",
    finish: "holofoil", edition: "unlimited", promoType: "none", currency: "USD" };
  const raw = (id, extra) => ({ id, title: "1999 Pokemon Game #2 Blastoise-Holo PSA 9",
    price: 1000, grader: "PSA", grade: "9", variant: "Holofoil", currency: "USD",
    listing_url: "https://www.ebay.com/itm/12345678901" + id, attribution: "exact",
    sold_at: "2026-09-07", ingested_at: "2026-09-08T00:00:00Z", ...extra });
  const original = {
    cardId: "12933", initialized: true, retrievedAt: "2026-12-09T02:30:00Z",
    syncedThrough: "2026-12-06T02:30:00Z", correctionsThrough: "2026-12-09T02:29:00Z",
    correctedSaleIds: ["3", "4"], sales: [normalizePkmnPricesSale(raw(1))],
    upstreamExclusions: [2,3,4,5,6,7].map(id => ({ id: "pkmnprices:" + id,
      reason: id === 7 ? "context_mismatch" : "canonical_identity_mismatch" })),
    exclusions: { canonicalIdentityMismatch: 5, contextMismatch: 1 },
    reviewCandidates: [raw(1), raw(2), raw(3), raw(4, { updated_at: "2026-11-16T00:00:00Z" }),
      raw(5, { title: "PSA 9 Blastoise 2/102 Base Set 1st Edition" }), raw(6, { grade: "10" }), raw(7), raw(8)],
  };
  const cache = { body: original, expires: Date.now() + 60000 };
  t.mock.method(pkmnPricesRequests, "readCache", async key =>
    key.includes("ebay-archive") ? cache : { body: card, expires: cache.expires });
  t.mock.method(globalThis, "fetch", async () => assert.fail("No new provider request is needed"));
  t.mock.method(pkmnPricesRequests, "saveCache", async () => assert.fail("Freshness cannot be extended by a replay"));
  const quote = await fetchPkmnPricesSalesHistory("review-fixture", lookup, null, { quoteFirst: true });
  assert.equal(quote.hasMore, true);
  assert.equal(quote.sales.length, 1);
  for (let i = 0; i < 2; i++) {
    const result = await fetchPkmnPricesSalesHistory("review-fixture", lookup);
    assert.deepEqual(result.sales.map(row => row.providerSaleId), ["1","2","4"]);
    assert.equal(result.acceptedCount, 3);
    assert.equal(result.receivedCount, 7);
    assert.equal(result.excludedCount, 4);
    assert.equal(result.exclusions.canonicalIdentityMismatch, 3);
    assert.equal(result.reviewCandidates, undefined);
    for (const key of ["retrievedAt","syncedThrough","correctionsThrough","correctedSaleIds"])
      assert.deepEqual(result[key], original[key]);
  }
  assert.equal(original.sales.length, 1);
  original.reviewCandidates = [raw(2, {updated_at: "2026-12-10T00:00:00Z"}),
    raw(3, {updated_at: "2026-12-09T02:30:01Z"}), raw(4)];
  const stale = await fetchPkmnPricesSalesHistory("review-fixture", lookup);
  assert.deepEqual(stale.sales.map(row => row.providerSaleId), ["1"]);
});

test("one mixed card archive serves raw, half grades and label-specific sales only after completion", async t => {
  const { fetchPkmnPricesCoverage, fetchPkmnPricesSalesHistory, fetchPkmnPricesSales, normalizePkmnPricesSale } =
    await import("../lib/providers/pkmnprices.js");
  const cache = new Map(), reads = [], savedBatches = [], apiKey = "mixed-card-archive";
  const identity = { name: "Blastoise", number: "2/102", set: "Base Set", language: "en",
    pkmnpricesId: "12933", variant: "Holofoil", finish: "holofoil", edition: "unlimited",
    promoType: "none", currency: "USD", grader: "PSA", grade: "9", gradeQualifier: "" };
  const raw = (id, grader, grade, price, overrides = {}) => ({
    id, grader, grade, price, currency: "USD", variant: "Holofoil", attribution: "exact",
    title: "1999 Pokémon Base Set Blastoise #2/102 Holo " + [grader, grade].filter(Boolean).join(" "),
    listing_url: "https://www.ebay.com/itm/" + (100000000000 + id), sold_at: "2026-01-09",
    ingested_at: "2026-01-10T00:00:00Z", ...overrides,
  });
  t.mock.method(pkmnPricesRequests, "claim", async () => {});
  t.mock.method(pkmnPricesRequests, "claimCache", async () => true);
  t.mock.method(pkmnPricesRequests, "readCache", async k => cache.get(k));
  t.mock.method(pkmnPricesRequests, "saveCache", async (k, body, _, opts) => {
    if (body.allGrades) savedBatches.push([body.pagesRead, opts.hold, opts.pending]);
    cache.set(k, {body: structuredClone(body), fetchedAt: Date.now(), expires: opts.pending ? 0 : Date.now() + 86400000});
  });
  let round = 1;
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input), query = url.searchParams;
    if (!url.pathname.endsWith("ebay")) return Response.json({ id: 12933, name: "Blastoise",
      number: "2", total_set_number: "102", language: "en", set: { name: "Base Set" } });
    reads.push(query.toString());
    if (query.has("graded")) {
      assert.equal(query.get("grader"), "SGC");
      return Response.json({data: [raw(23, "SGC", "8", 74)], pagination: {has_more: false}});
    }
    for (const k of ["grade", "grader", "variant", "grade_qualifier"]) assert.equal(query.has(k), false);
    if (query.has("updated_since")) return Response.json({data: round === 1 ? [] :
      [raw(1, "PSA", "8", 70), raw(3,"BGS","9.5", 82, {attribution: "shared"})], pagination: {has_more: false}});
    if (query.has("since")) return Response.json({data: [raw(14, "PSA", "9", 90)], pagination: {has_more: false}});
    if (query.has("cursor")) {
      assert.equal(query.get("cursor"), "later");
      return Response.json({data: [
        raw(4, "CGC","10",400), raw(5, "CGC","10",800, {grade_qualifier: "Pristine",
          title:"1999 Blastoise Base Set 2/102 Holo CGC Pristine 10"}),
        raw(6,"PSA","9",900, {title:"1st Edition Base Set Blastoise 2/102 PSA 9"}),
        raw(7,"PSA","9",90,{attribution:"shared"}),
        raw(8,"PSA","9",100,{listing_url:"https://www.ebay.com/itm/100000000001"}),
        raw(9,"PSA","9",130,{sold_at:"2025-11-08"}),
        raw(10,"PSA","9",400,{title:"Blastoise Base Set 2/102 PSA 9 CGC 10"}),
        raw(11,"PSA","9",250,{sale_type:"listed"}),
        raw(12,"PSA","9",121,{listing_url:"https://www.ebay.com/itm/100000000013"}),
        raw(13,"PSA","10",1000), raw(15,"PSA","9",107,{currency:"EUR"}),
      ], pagination:{has_more:false}});
    }
    return Response.json({data:[raw(1,"PSA","9",100),raw(2,null,null,23),raw(3,"BGS","9.5",82)],
      pagination:{has_more:true,next_cursor:"later"}});
  });
  const initial = await fetchPkmnPricesCoverage(apiKey, identity);
  assert.equal(initial.hasMore, true);
  assert.equal(initial.pagesRead, 2);
  assert.equal(initial.sales, undefined);
  assert.deepEqual((await fetchPkmnPricesSales(apiKey, {...identity, grader:"SGC", grade:"8"})).sales.map(s => s.amount), [74]);
  const full = await fetchPkmnPricesCoverage(apiKey, {...identity, grader:"CGC",grade:"10"});
  assert.equal(full.hasMore, false);
  assert.equal(full.pagesRead, 3);
  assert.deepEqual(savedBatches, [[1, true, true], [2, false, true], [3, false, false]]);
  const group = full.groups.find(g => g.grader === "PSA" && g.currency === "USD");
  assert.deepEqual([group.sales,group.days,group.longestIntervalDays], [2,2,62]);
  assert.equal(full.groups.length, 6);
  assert.equal(JSON.stringify(full).includes("listing_url"), false);
  for (const [grader, grade, gradeQualifier, amounts] of [["PSA","9","",[100,130,107]],["CGC","10","",[400]],
    ["CGC","10","Pristine",[800]],["BGS","9.5","",[82]],["PSA","10","",[]],["","","",[23]]]) {
    const out = await fetchPkmnPricesSalesHistory(apiKey, {...identity, grader, grade, gradeQualifier});
    assert.equal(out.hasMore,false);
    assert.deepEqual(out.sales.map(s => s.amount), amounts);
  }
  const otherEdition = await fetchPkmnPricesSalesHistory(apiKey, {...identity, edition:"first_edition"});
  assert.deepEqual(otherEdition.sales.map(s => s.amount), [900]);
  assert.equal(reads.length, 4);
  // A new day should poll ingestions and revisions only, including regrades.
  round = 2;
  const shared = [...cache.values()].find(v => v.body.allGrades);
  Object.assign(shared.body, {checkedDay:"2026-01-01", correctionsCheckedDay:"2026-01-01",
    correctionsThrough:"2026-01-01T00:00:00Z"});
  shared.expires = 0;
  await fetchPkmnPricesCoverage(apiKey, identity);
  // A targeted grade cache from earlier today can still be fresh when a
  // later correction moves one of those listings into another grade.
  const gradeKey = apiKey + "\0ebay-archive-v6:" + JSON.stringify([
    identity.pkmnpricesId, identity.name, identity.set, identity.number, identity.language, identity.variant,
    identity.finish, identity.edition, identity.promoType, identity.grader, identity.grade, identity.gradeQualifier, identity.currency,
  ]);
  cache.set(gradeKey, { expires:Date.now()+60000, body:{ cardId:"12933", initialized:true, retrievedAt:"2026-01-01T00:00:00Z",
    sales:[normalizePkmnPricesSale(raw(1,"PSA","9",100)), normalizePkmnPricesSale(raw(26,"PSA","9",110))] } });
  const updated = await fetchPkmnPricesSalesHistory(apiKey, identity);
  assert.equal(updated.sales.some(x => x.providerSaleId === "1"), false);
  assert.equal(updated.sales.some(x => x.providerSaleId === "26"), true);
  assert.equal(updated.sales.some(x => x.providerSaleId === "14"), true);
  assert.deepEqual((await fetchPkmnPricesSalesHistory(apiKey, {...identity, grade:"8"})).sales.map(s => s.amount), [70]);
  assert.equal((await fetchPkmnPricesSalesHistory(apiKey, {...identity, grader:"BGS",grade:"9.5"})).sales.length, 0);
  assert.equal(reads.length, 6);
});
