import "./pkmnprices-fixture.mjs";
import test from "node:test";
import { pkmnPricesRequests } from "../lib/pkmnprices-requests.js";
import assert from "node:assert/strict";
import { retainedHandler as handler } from "../api/cards.js";
import {
  positionObservationRow,
  pricingCreditPlan,
} from "../api/price-sync.js";
import { retainedHandler as offersHandler } from "../api/offers.js";
import { retainedHandler as sealedHandler } from "../api/sealed.js";
import { retainedHandler as salesHandler } from "../api/sales.js";
import {
  PRICE_EVIDENCE_RULE_VERSION,
  finishForVariant,
  gradedPriceLadder,
  summarizePsaSales,
  mergePriceHistory,
  normalizePriceCapabilityStatus,
  normalizeCard,
  portfolioPriceCoverage,
  priceEvidence,
  priceFreshness,
  priceMovement,
  reviewComparableOutliers,
  safeMarketSourceUrl,
  selectCardmarketReference,
  selectReferenceQuote,
} from "../lib/pricing.js";

test("live provider identity formatting preserves exact card and set boundaries", () => {
  const base = { name: "Blastoise", number: "002", total_set_number: "102", set: { name: "Base Set" }, language: "English" };
  const lookup = { name: "Blastoise", number: "2/102", set: "Base Set", language: "en" };
  assert.equal(matchesPkmnPricesIdentity(base, lookup), true);
  for (const set of ["Base Set (Shadowless)", "Celebrations: Classic Collection"])
    assert.equal(matchesPkmnPricesIdentity({ ...base, set: { name: set } }, lookup), false);
  const mew = { name: "Mew ex - 193/165", number: "193", total_set_number: "165", set: { name: "SV: Scarlet & Violet 151" }, language: "English" };
  const wanted = { name: "Mew ex", number: "193/165", set: "151", language: "en" };
  assert.equal(matchesPkmnPricesIdentity(mew, wanted), true);
  for (const changed of [{ number: "151/165" }, { number: "193/197" }, { language: "ja" }, { set: "Celebrations" }])
    assert.equal(matchesPkmnPricesIdentity(mew, { ...wanted, ...changed }), false);
  assert.equal(matchesPkmnPricesIdentity({ ...mew, name: "Mew ex - 151/165" }, wanted), false);
  assert.equal(matchesPkmnPricesIdentity({ ...base, number: "TG002" }, lookup), false);
});

test("provider art annotation requires exact printed identity facts", () => {
  const card = { name: "Giratina V (Alternate Full Art)", number: "186", total_set_number: "196", set: { name: "SWSH11: Lost Origin" }, language: "English" };
  const lookup = { name: "Giratina V", number: "186/196", set: "Lost Origin", language: "en" };
  assert.equal(matchesPkmnPricesIdentity(card, lookup), true);
  for (const changed of [{ number: "185/196" }, { number: "186/195" }, { number: "186" }, { set: "" }, { set: "Silver Tempest" }, { language: "ja" }, { name: "Giratina V (Full Art)" }])
    assert.equal(matchesPkmnPricesIdentity(card, { ...lookup, ...changed }), false);
  assert.equal(matchesPkmnPricesIdentity({ ...card, total_set_number: null }, lookup), false);
  assert.equal(matchesPkmnPricesIdentity({ ...card, name: "Giratina V (First Edition)" }, lookup), false);
});

test("Mega scan identity matches the provider's XY set prefix and art label only with exact facts", () => {
  const card = {name:"M Charizard EX (Full Art)",number:"101",total_set_number:"108",set:{name:"XY - Evolutions"},language:"English"};
  const lookup = {name:"M Charizard EX",number:"101/108",set:"Evolutions",language:"en"};
  assert.equal(matchesPkmnPricesIdentity(card,lookup),true);
  for (const changed of [{number:"13/108"},{number:"101/106"},{set:"Flashfire"},{name:"Charizard EX"},{language:"ja"}])
    assert.equal(matchesPkmnPricesIdentity(card,{...lookup,...changed}),false);
  const normalized=normalizeTcgdexCard({id:"xy12-101",name:lookup.name,thirdParty:{tcgplayer:124114}},"en");
  assert.equal(normalized.externalIds.tcgplayer,124114);
});

test("market source links require the returned HTTPS marketplace host", () => {
  assert.equal(
    safeMarketSourceUrl("https://www.tcgplayer.com/product/123", "tcgplayer"),
    "https://www.tcgplayer.com/product/123",
  );
  assert.equal(
    safeMarketSourceUrl(
      "https://www.cardmarket.com/en/Pokemon/Products",
      "cardmarket",
    ),
    "https://www.cardmarket.com/en/Pokemon/Products",
  );
  for (const url of [
    "javascript:alert(1)",
    "https://tcgplayer.com.evil.example/product/123",
    "https://user@www.tcgplayer.com/product/123",
    "http://www.tcgplayer.com/product/123",
  ])
    assert.equal(safeMarketSourceUrl(url, "tcgplayer"), null);
});
import {
  normalizeJustTcgCard,
  normalizePrinting,
} from "../lib/providers/justtcg.js";

test("saved eBay item links keep the original sale instead of a replacement product", () => {
  for (const source of [
    "https://www.ebay.com/itm/128082935445",
    "https://www.ebay.co.uk/itm/Umbreon-PSA-10/128082935445?nordt=false&orig_cvip=false&rt=shopping",
  ]) {
    const result = new URL(safeMarketSourceUrl(source, "ebay"));
    assert.equal(result.pathname, new URL(source).pathname);
    assert.equal(result.searchParams.get("nordt"), "true");
    assert.equal(result.searchParams.get("orig_cvip"), "true");
    assert.equal(result.searchParams.get("rt"), "nc");
    assert.equal(safeMarketSourceUrl(result.href, "ebay"), result.href);
  }
  assert.equal(safeMarketSourceUrl("https://www.ebay.com/sch/i.html?_nkw=Umbreon", "ebay"), "https://www.ebay.com/sch/i.html?_nkw=Umbreon");
  for (const source of ["https://ebay.com.evil.example/itm/128082935445", "https://user@www.ebay.com/itm/128082935445", "http://www.ebay.com/itm/128082935445"])
    assert.equal(safeMarketSourceUrl(source, "ebay"), null);
});
import {
  fetchPkmnPricesOffers,
  fetchPkmnPricesSales,
  fetchPkmnPricesSealedSearch,
  fetchPkmnPricesLookup,
  searchPkmnPricesCatalog,
  matchesPkmnPricesIdentity,
  normalizePkmnPricesCard,
  normalizePkmnPricesOffer,
  normalizePkmnPricesSealedProduct,
  normalizePkmnPricesSale,
  pkmnPricesRetryDelayMs,
  saleMatchesCanonicalIdentity,
  saleMatchesLookup,
} from "../lib/providers/pkmnprices.js";
import {
  normalizeTcgdexCard,
  normalizeTcgdexPricingCard,
} from "../lib/providers/tcgdex.js";

const card = {
  id: "set-1",
  name: "Test card",
  number: "1",
  set: { name: "Test Set", releaseDate: "2026/01/02" },
  images: { small: "small.png", large: "large.png" },
  tcgplayer: {
    url: "https://example.com/us",
    updatedAt: "2026/07/10",
    prices: {
      holofoil: { low: 8, mid: 10, market: 9.5 },
      reverseHolofoil: { market: 7.25 },
    },
  },
  cardmarket: {
    url: "https://example.com/eu",
    updatedAt: "2026/07/09",
    prices: {
      trendPrice: 8.2,
      reverseHoloTrend: 6.7,
    },
  },
};

test("normalizes provider quotes without exposing provider response schemas", () => {
  const normalized = normalizeCard(card, "2026-07-12T00:00:00.000Z");
  assert.equal(normalized.providerCardId, "set-1");
  assert.equal(normalized.quotes.length, 6);
  assert.deepEqual(normalized.quotes[0].observedAt, "2026-07-10");
});

test("selects only a compatible TCGplayer finish and preferred price type", () => {
  const quotes = normalizeCard(card).quotes;
  assert.equal(selectReferenceQuote(quotes, "Holofoil").amount, 9.5);
  assert.equal(selectReferenceQuote(quotes, "Reverse Holofoil").amount, 7.25);
  assert.equal(selectReferenceQuote(quotes, "Normal"), null);
});

test("does not mix raw quotes into graded copies or substitute a different raw condition", () => {
  const rawQuotes = normalizeJustTcgCard({
    id: "card",
    name: "Card",
    variants: [
      {
        id: "nm",
        condition: "Near Mint",
        printing: "Holofoil",
        price: 100,
        lastUpdated: 1783814400,
      },
    ],
  }).quotes;
  assert.equal(
    selectReferenceQuote(rawQuotes, "Holofoil", "USD", {
      gradingCompany: "PSA",
      grade: "10",
    }),
    null,
  );
  assert.equal(
    selectReferenceQuote(rawQuotes, "Holofoil", "USD", {
      condition: "Lightly Played",
    }),
    null,
  );
  assert.equal(
    selectReferenceQuote(rawQuotes, "Holofoil", "USD", {
      condition: "Near Mint",
    }).amount,
    100,
  );
  const neutral = normalizeTcgdexPricingCard({
    id: "x",
    pricing: { tcgplayer: { unit: "USD", holofoil: { marketPrice: 80 } } },
  }).quotes;
  assert.equal(
    selectReferenceQuote(neutral, "Holofoil", "USD", {
      condition: "Lightly Played",
    }).amount,
    80,
  );
});

test("raw selection and confidence exclude graded-only evidence in every condition shape", () => {
  const gradedQuotes = [
    {
      provider: "tcgplayer",
      currency: "USD",
      finish: "holofoil",
      condition: null,
      gradingCompany: "PSA",
      grade: "10",
      priceType: "market",
      amount: 200,
      observedAt: "2026-09-16T12:00:00.000Z",
    },
    {
      provider: "tcgplayer",
      currency: "USD",
      finish: "holofoil",
      gradingCompany: "BGS",
      grade: "9.5",
      priceType: "market",
      amount: 150,
      observedAt: "2026-09-16T12:00:00.000Z",
    },
    {
      provider: "tcgplayer",
      currency: "USD",
      finish: "holofoil",
      condition: "",
      gradingCompany: "PSA",
      grade: "9",
      priceType: "market",
      amount: 120,
      observedAt: "2026-09-16T12:00:00.000Z",
    },
  ];
  const rawContext = {
    condition: "Near Mint",
    finish: "holofoil",
    edition: "unlimited",
  };
  assert.equal(
    selectReferenceQuote(gradedQuotes, "Holofoil", "USD", rawContext),
    null,
  );
  const gradedOnlyReport = priceEvidence(
    gradedQuotes,
    "Holofoil",
    "USD",
    rawContext,
    new Date("2026-09-17T12:00:00.000Z").getTime(),
  );
  assert.equal(gradedOnlyReport.level, "unavailable");
  assert.equal(gradedOnlyReport.sourceCount, 0);
  assert.deepEqual(gradedOnlyReport.evidence, []);

  const rawQuote = {
    provider: "tcgplayer",
    currency: "USD",
    finish: "holofoil",
    condition: null,
    gradingCompany: null,
    grade: null,
    priceType: "market",
    amount: 80,
    observedAt: "2026-09-16T12:00:00.000Z",
  };
  for (const quotes of [
    [...gradedQuotes, rawQuote],
    [rawQuote, ...gradedQuotes],
  ]) {
    assert.equal(
      selectReferenceQuote(quotes, "Holofoil", "USD", rawContext).amount,
      80,
    );
    assert.equal(
      selectReferenceQuote(quotes, "Holofoil", "USD", {
        gradingCompany: "PSA",
        grade: "10",
        finish: "holofoil",
        edition: "unlimited",
      }).amount,
      200,
    );
    const rawReport = priceEvidence(
      quotes,
      "Holofoil",
      "USD",
      rawContext,
      new Date("2026-09-17T12:00:00.000Z").getTime(),
    );
    assert.equal(rawReport.sourceCount, 1);
    assert.equal(rawReport.evidence[0].amount, 80);
  }
});

test("price evidence scores only exact compatible context and explains disagreement", () => {
  const quotes = [
    {
      provider: "tcgplayer",
      currency: "USD",
      finish: "holofoil",
      condition: "Near Mint",
      gradingCompany: null,
      grade: null,
      priceType: "market",
      amount: 100,
      observedAt: "2026-07-19",
    },
    {
      provider: "pkmnprices",
      currency: "USD",
      finish: "holofoil",
      condition: "Near Mint",
      gradingCompany: null,
      grade: null,
      priceType: "average",
      amount: 108,
      observedAt: "2026-07-19",
    },
    {
      provider: "ebay",
      currency: "USD",
      finish: "holofoil",
      condition: null,
      gradingCompany: "PSA",
      grade: "10",
      priceType: "average",
      amount: 400,
      observedAt: "2026-07-19",
    },
    {
      provider: "cardmarket",
      currency: "EUR",
      finish: "holofoil",
      condition: null,
      gradingCompany: null,
      grade: null,
      priceType: "trend",
      amount: 80,
      observedAt: "2026-07-19",
    },
  ];
  const report = priceEvidence(
    quotes,
    "Holofoil",
    "USD",
    { condition: "Near Mint" },
    new Date("2026-07-20T12:00:00Z").getTime(),
  );
  assert.equal(report.level, "strong");
  assert.equal(report.sourceCount, 2);
  assert.ok(report.spreadPercent > 7 && report.spreadPercent < 8);
  assert.deepEqual(
    report.evidence.map((item) => item.provider),
    ["tcgplayer", "pkmnprices"],
  );
  const graded = priceEvidence(
    quotes,
    "Holofoil",
    "USD",
    { gradingCompany: "PSA", grade: "10" },
    new Date("2026-07-20T12:00:00Z").getTime(),
  );
  assert.equal(graded.level, "limited");
  assert.equal(graded.sourceCount, 1);
  assert.equal(graded.evidence[0].amount, 400);
  const missing = priceEvidence(
    quotes,
    "Reverse Holofoil",
    "USD",
    { condition: "Near Mint" },
    new Date("2026-07-20T12:00:00Z").getTime(),
  );
  assert.equal(missing.level, "unavailable");
  assert.equal(missing.sourceCount, 0);
});

test("freshness uses the provider timestamp instead of making old data fresh when retrieved", () => {
  const now = new Date("2026-08-31T12:00:00Z").getTime();
  const market = priceFreshness(
    {
      priceType: "market",
      observedAt: "2026-08-29T10:00:00Z",
      retrievedAt: "2026-08-31T11:59:00Z",
    },
    { now },
  );
  assert.equal(market.status, "stale");
  assert.equal(market.band, "aging");
  assert.equal(market.reason, "outside_live_window");
  const sold = priceFreshness(
    { priceType: "last_sold", soldAt: "2026-08-10T12:00:00Z" },
    { now },
  );
  assert.equal(sold.status, "live");
  const undated = priceFreshness(
    { priceType: "market", retrievedAt: "2026-08-31T11:59:00Z" },
    { now },
  );
  assert.equal(undated.status, "stale");
  assert.equal(undated.reason, "source_timestamp_missing");
});

test("capability states distinguish unsupported, missing, limits, and provider failures", () => {
  assert.deepEqual(normalizePriceCapabilityStatus("plan_required"), {
    status: "unsupported",
    reason: "plan_required",
  });
  assert.equal(normalizePriceCapabilityStatus("unavailable").status, "missing");
  assert.equal(
    normalizePriceCapabilityStatus("provider_rate_limited").status,
    "rate_limited",
  );
  assert.equal(
    normalizePriceCapabilityStatus("provider_unavailable").status,
    "provider_error",
  );
});

test("confidence counts underlying markets rather than duplicate aggregators", () => {
  const now = new Date("2026-08-31T12:00:00Z").getTime();
  const base = {
    currency: "USD",
    finish: "holofoil",
    condition: "Near Mint",
    priceType: "market",
    observedAt: "2026-08-31T00:00:00Z",
  };
  const report = priceEvidence(
    [
      {
        ...base,
        provider: "tcgplayer",
        market: "tcgplayer",
        aggregator: "pkmnprices",
        amount: 100,
      },
      {
        ...base,
        provider: "tcgplayer",
        market: "tcgplayer",
        aggregator: "tcgdex",
        amount: 101,
      },
      {
        ...base,
        provider: "ebay",
        market: "ebay",
        aggregator: "pkmnprices",
        amount: 104,
      },
    ],
    "Holofoil",
    "USD",
    { condition: "Near Mint" },
    now,
  );
  assert.equal(report.sourceCount, 2);
  assert.equal(report.level, "strong");
  assert.deepEqual(
    report.evidence.map((row) => row.market),
    ["tcgplayer", "ebay"],
  );
});

test("portfolio coverage reports confidence, manual values, and excluded gaps separately", () => {
  const now = new Date("2026-08-31T12:00:00Z").getTime();
  const quote = {
    currency: "USD",
    finish: "holofoil",
    condition: "Near Mint",
    priceType: "market",
    observedAt: "2026-08-31T00:00:00Z",
  };
  const coverage = portfolioPriceCoverage(
    [
      {
        quantity: 2,
        price: 105,
        referencePrice: 105,
        pricingStatus: "live",
        variant: "Holofoil",
        currency: "USD",
        condition: "Near Mint",
        quotes: [
          {
            ...quote,
            provider: "tcgplayer",
            market: "tcgplayer",
            amount: 103,
          },
          { ...quote, provider: "ebay", market: "ebay", amount: 107 },
        ],
      },
      {
        quantity: 1,
        price: null,
        referencePrice: 90,
        pricingStatus: "stale",
      },
      { quantity: 3, price: null, pricingStatus: "unsupported" },
      { quantity: 1, price: 50, pricingStatus: "manual" },
    ],
    { now },
  );
  assert.equal(coverage.totalUnits, 7);
  assert.equal(coverage.liveAutomaticUnits, 2);
  assert.equal(coverage.pricedUnits, 3);
  assert.equal(coverage.categories.strong.units, 2);
  assert.equal(coverage.categories.stale.units, 1);
  assert.equal(coverage.categories.unsupported.units, 3);
  assert.equal(coverage.categories.manual_override.units, 1);
  assert.equal(coverage.automaticValue, 210);
  assert.equal(coverage.manualValue, 50);
  assert.equal(coverage.displayedValue, 260);
});

test("scheduled pricing declares plan capabilities; shared requests own reservations", () => {
  assert.deepEqual(pricingCreditPlan("free"), {
    dailyBudget: 100,
    expanded: false,
  });
  assert.deepEqual(pricingCreditPlan("pro"), {
    dailyBudget: 20_000,
    expanded: true,
  });
  assert.equal("upperBoundPerGroup" in pricingCreditPlan("pro"), false, "no guessed group reservation on top of actual requests");
  assert.equal(pricingCreditPlan("business").dailyBudget, 200_000);
});

test("robust outlier review flags but never silently excludes comparable evidence", () => {
  const reviewed = reviewComparableOutliers(
    [100, 101, 99, 102, 1000].map((amount) => ({ amount })),
  );
  assert.equal(reviewed.filter((row) => row.outlierReview.flagged).length, 1);
  assert.equal(reviewed.at(-1).outlierReview.flagged, true);
  assert.equal(
    reviewed.at(-1).outlierReview.ruleVersion,
    PRICE_EVIDENCE_RULE_VERSION,
  );
  assert.equal(
    reviewed.some((row) => row.outlierReview.excluded),
    false,
  );
  const small = reviewComparableOutliers([{ amount: 10 }, { amount: 1000 }]);
  assert.equal(
    small.some((row) => row.outlierReview.flagged),
    false,
  );
  assert.equal(small[0].outlierReview.reason, "insufficient_comparables");
});

test("selects compatible Cardmarket reference without mixing currencies", () => {
  const quotes = normalizeCard(card).quotes;
  assert.equal(selectCardmarketReference(quotes, "Holofoil"), null);
  assert.equal(selectCardmarketReference(quotes, "Reverse Holofoil"), null);
  assert.equal(finishForVariant("1st Edition Holofoil"), "1stEditionHolofoil");
});

test("deduplicates and orders genuine price observations without accepting zero placeholders", () => {
  const first = {
    provider: "tcgplayer",
    providerVariantId: "v",
    currency: "USD",
    condition: null,
    finish: "holofoil",
    amount: 10,
    recordedAt: "2026-07-11T00:00:00Z",
  };
  const second = { ...first, amount: 12, recordedAt: "2026-07-12T00:00:00Z" };
  const merged = mergePriceHistory(
    [second, first],
    [first],
    [{ ...first, amount: 0 }],
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].amount, 10);
  assert.equal(merged[1].amount, 12);
});

test("calculates an honest period movement only with a sufficiently old baseline", () => {
  const history = [
    { amount: 80, recordedAt: "2026-05-30T00:00:00Z" },
    { amount: 100, recordedAt: "2026-06-10T00:00:00Z" },
    { amount: 115, recordedAt: "2026-07-10T00:00:00Z" },
  ];
  assert.deepEqual(
    priceMovement(history, {
      days: 30,
      asOf: "2026-07-10T00:00:00Z",
      currentAmount: 120,
    }),
    {
      days: 30,
      fromAmount: 100,
      toAmount: 120,
      changeAmount: 20,
      changePercent: 20,
      fromDate: "2026-06-10T00:00:00.000Z",
      toDate: "2026-07-10T00:00:00.000Z",
    },
  );
  assert.equal(
    priceMovement(history.slice(1), {
      days: 31,
      asOf: "2026-07-10T00:00:00Z",
    }),
    null,
  );
  assert.equal(priceMovement([{ amount: 10, recordedAt: "bad" }]), null);
});

test("normalizes JustTCG condition, printing, timestamps, statistics and daily history", () => {
  const normalized = normalizeJustTcgCard(
    {
      id: "pokemon-test-set-test-card-1",
      uuid: "card-uuid",
      name: "Test card",
      set_name: "Test Set",
      number: "1",
      rarity: "Rare",
      tcgplayerId: "123",
      variants: [
        {
          id: "variant-slug",
          uuid: "variant-uuid",
          condition: "Near Mint",
          printing: "Holofoil",
          language: "English",
          price: 12.5,
          lastUpdated: 1783814400,
          priceChange24hr: -1.2,
          avgPrice: 11.9,
          priceHistory: [{ p: 10.25, t: 1783728000 }],
        },
      ],
    },
    "2026-07-12T00:00:00.000Z",
    "client-card",
  );
  assert.equal(normalized.providerCardId, "client-card");
  assert.equal(normalized.externalIds.tcgplayer, "123");
  assert.equal(normalized.quotes[0].finish, "holofoil");
  assert.equal(normalized.quotes[0].quality.priceChange24h, -1.2);
  assert.equal(normalized.history[0].granularity, "day");
  assert.equal(normalizePrinting("1st Edition Holofoil"), "1stEditionHolofoil");
  assert.equal(
    selectReferenceQuote(normalized.quotes, "Holofoil").amount,
    12.5,
  );
});

test("normalizes catalog variants and only preserves safe sold-listing links", () => {
  const catalogCard = normalizeTcgdexCard(
    {
      id: "base1-4",
      localId: "4",
      name: "Charizard",
      image: "https://assets.tcgdex.net/en/base/base1/4",
      set: { id: "base1", name: "Base Set" },
      variants: { normal: false, holo: true, firstEdition: true },
    },
    "en",
  );
  assert.equal(catalogCard.id, "tcgdex:en:base1-4");
  assert.deepEqual(catalogCard.variants, ["holo", "firstEdition"]);
  assert.deepEqual(
    catalogCard.variantOptions.map(
      ({ finish, edition, promoType, status }) => ({
        finish,
        edition,
        promoType,
        status,
      }),
    ),
    [
      {
        finish: "holo",
        edition: "unknown",
        promoType: "unknown",
        status: "needs_review",
      },
      {
        finish: "unknown",
        edition: "first_edition",
        promoType: "unknown",
        status: "needs_review",
      },
    ],
  );
  const sale = normalizePkmnPricesSale({
    ebay_listing_id: "123",
    title: "Charizard PSA 10",
    price: 100,
    grader: "PSA",
    grade: "10",
    sold_at: "2026-07-10",
    listing_url: "https://www.ebay.com/itm/123",
  });
  assert.equal(sale.sourceUrl, "https://www.ebay.com/itm/123");
  const unsafe = normalizePkmnPricesSale({
    id: "x",
    title: "Bad link",
    price: 1,
    sold_at: "2026-07-10",
    listing_url: "javascript:alert(1)",
  });
  assert.equal(unsafe.sourceUrl, null);
  const deceptive = normalizePkmnPricesSale({
    id: "x2",
    title: "Deceptive host",
    price: 1,
    sold_at: "2026-07-10",
    listing_url: "https://ebay.com.example.org/itm/123",
  });
  assert.equal(deceptive.sourceUrl, null);
  const german = normalizePkmnPricesSale({
    id: "de-123",
    title: "German sold listing",
    price: 20,
    sold_at: "2026-07-10",
    listing_url: "https://www.ebay.de/itm/123",
  });
  assert.equal(german.sourceUrl, "https://www.ebay.de/itm/123");
});

test("provider-normalized unknown finish cannot inherit a label-derived price", () => {
  const card = normalizeTcgdexCard(
    {
      id: "base1-4",
      name: "Charizard",
      variants: { holo: true, firstEdition: true },
    },
    "en",
  );
  const unresolved = card.variantOptions.find(
    (option) => option.edition === "first_edition",
  );
  const mappedHolo = card.variantOptions.find(
    (option) => option.finish === "holo",
  );
  const quotes = [
    {
      provider: "tcgplayer",
      currency: "USD",
      finish: "normal",
      condition: "Near Mint",
      priceType: "market",
      amount: 123,
    },
    {
      provider: "tcgplayer",
      currency: "USD",
      finish: "1stEditionNormal",
      condition: "Near Mint",
      priceType: "market",
      amount: 234,
    },
    {
      provider: "tcgplayer",
      currency: "USD",
      finish: "holofoil",
      condition: "Near Mint",
      priceType: "market",
      amount: 345,
    },
  ];
  assert.equal(
    selectReferenceQuote(quotes, unresolved.label, "USD", {
      condition: "Near Mint",
      finish: unresolved.finish,
      edition: unresolved.edition,
    }),
    null,
  );
  assert.equal(
    selectReferenceQuote(quotes, mappedHolo.label, "USD", {
      condition: "Near Mint",
      finish: mappedHolo.finish,
      edition: mappedHolo.edition,
    }).amount,
    345,
  );
});

test("normalizes PkmnPrices card quotes and daily history into the shared pricing schema", () => {
  const normalized = normalizePkmnPricesCard(
    {
      id: 4521,
      tcg_player_id: 89356,
      name: "Charizard",
      image_url: "https://images.pkmnprices.com/cards/4521.jpg",
      number: "4",
      total_set_number: "102",
      rarity: "Rare Holo",
      artist: "Mitsuhiro Arita",
      hp: 120,
      stage: "Stage 2",
      card_type: "Fire",
      weakness: "Water",
      retreat_cost: 3,
      energy_type: ["Fire"],
      ability: "Energy Burn",
      attacks: ["Fire Spin"],
      flavor_text: "Spits fire.",
      set: { id: 1, name: "Base Set" },
      prices: [
        {
          source: "tcgplayer",
          currency: "USD",
          condition: "Near Mint",
          variant: "Holofoil",
          market_price: 285,
          created_at: "2026-04-15T00:00:00Z",
        },
        {
          source: "ebay",
          currency: "USD",
          variant: "Holofoil",
          grader: "PSA",
          grade: "10",
          avg: 1200,
          created_at: "2026-04-15T00:00:00Z",
        },
      ],
    },
    [
      {
        date: "2026-04-16",
        avg: 290,
        low: 270,
        high: 310,
        source: "ebay",
        condition: "Near Mint",
        variant: "Holofoil",
        sale_count: 3,
      },
    ],
    "2026-07-15T00:00:00.000Z",
    "base1-4",
  );
  assert.equal(normalized.providerCardId, "base1-4");
  assert.equal(normalized.externalIds.pkmnprices, 4521);
  assert.equal(normalized.quotes[0].provider, "tcgplayer");
  assert.equal(
    normalized.quotes[0].attribution,
    "TCGplayer pricing via PkmnPrices",
  );
  assert.equal(
    selectReferenceQuote(normalized.quotes, "Holofoil", "USD", {
      condition: "Near Mint",
    }).amount,
    285,
  );
  assert.equal(normalized.history[0].amount, 290);
  assert.equal(normalized.history[0].saleCount, undefined);
  assert.equal(normalized.history[0].quality.saleCount, undefined);
  assert.equal(normalized.history[0].quality.sampleSize, null);
  assert.equal(normalized.history[0].low, 270);
  assert.equal(normalized.history[0].high, 310);
  assert.equal(normalized.metadata.hp, 120);
  assert.deepEqual(normalized.metadata.attacks, ["Fire Spin"]);
  assert.deepEqual(gradedPriceLadder(normalized.quotes, "Holofoil"), [
    {
      grader: "PSA",
      grade: "10",
      amount: 1200,
      currency: "USD",
      priceType: "average",
      provider: "ebay",
      observedAt: "2026-04-15T00:00:00Z",
    },
  ]);
});

test("sold evidence preserves exact context fields and rejects incompatible rows", () => {
  const row = {
    id: 1,
    title: "Japanese BGS 9.5 Gold Label",
    price: 125.5,
    currency: "EUR",
    language: "Japanese",
    grader: "BGS",
    grade: "9.5",
    grade_qualifier: "Gold Label",
    variant: "Reverse Holofoil",
    attribution: "exact",
    sold_at: "2026-09-15T00:00:00Z",
    ingested_at: "2026-09-16T04:05:06Z",
    listing_url: "https://www.ebay.de/itm/123",
  };
  const normalized = normalizePkmnPricesSale(row);
  const exact = {
    language: "ja",
    grader: "BGS",
    grade: "9.5",
    gradeQualifier: "Gold Label",
    variant: "Reverse Holofoil",
  };
  assert.equal(normalized.currency, "EUR");
  assert.equal(normalized.grade, "9.5");
  assert.equal(normalized.gradeQualifier, "Gold Label");
  assert.equal(normalized.attribution, "exact");
  assert.equal(normalized.soldAt, row.sold_at);
  assert.equal(normalized.ingestedAt, row.ingested_at);
  assert.equal(normalized.sourceUrl, row.listing_url);
  assert.equal(saleMatchesLookup(normalized, exact), true);
  assert.equal(saleMatchesLookup({ ...normalized, gradeQualifier: "gold_label" }, exact), true);
  assert.equal(saleMatchesLookup(normalized, { ...exact, gradeQualifier: null }), false);
  assert.equal(saleMatchesLookup({ ...normalized, title: "BGS 9.5 Black-Label", gradeQualifier: null },
    { ...exact, gradeQualifier: "" }), false);
  assert.equal(
    saleMatchesLookup(normalized, { ...exact, finish: "reverseHolofoil" }),
    true,
  );
  assert.equal(
    saleMatchesLookup(normalized, { ...exact, finish: "holofoil" }),
    false,
  );
  assert.equal(
    saleMatchesLookup(
      { ...normalized, title: `${normalized.title} 1st Edition` },
      { ...exact, edition: "unlimited" },
    ),
    false,
  );
  assert.equal(
    saleMatchesLookup(normalized, { ...exact, edition: "first" }),
    false,
  );
  assert.equal(
    saleMatchesLookup(normalized, { ...exact, promoType: "Stamped" }),
    false,
  );
  assert.equal(
    saleMatchesLookup(normalized, { ...exact, language: "en" }),
    false,
  );
  assert.equal(
    saleMatchesLookup(normalized, { ...exact, variant: "Holofoil" }),
    false,
  );
  assert.equal(
    saleMatchesLookup(normalized, { ...exact, grader: "PSA" }),
    false,
  );
  assert.equal(saleMatchesLookup(normalized, { ...exact, grade: "10" }), false);
  assert.equal(
    saleMatchesLookup(normalized, { ...exact, gradeQualifier: "Silver Label" }),
    false,
  );
  assert.equal(
    saleMatchesLookup({ ...normalized, attribution: "shared" }, exact),
    false,
  );
  assert.equal(
    saleMatchesLookup({ ...normalized, currency: null }, exact),
    false,
  );
  assert.equal(
    saleMatchesLookup(
      {
        ...normalized,
        gradingCompany: null,
        grade: null,
        gradeQualifier: null,
      },
      exact,
    ),
    false,
  );
  assert.equal(
    normalizePkmnPricesSale({ ...row, id: 2, currency: "USD" }).currency,
    "USD",
  );
});

test("daily snapshots cannot become completed-sale volume or confidence", () => {
  const item = {
    id: "position-1",
    user_id: "user-1",
    identity_snapshot: { language: "en" },
    card_state: "graded",
    grader: "PSA",
    grade: "10",
    currency: "USD",
  };
  const row = positionObservationRow(item, {
    provider: "ebay",
    providerVariantId: "snapshot",
    currency: "USD",
    finish: "holofoil",
    amount: 100,
    saleCount: 99,
    recordedAt: "2026-09-01T00:00:00Z",
    granularity: "day",
    quality: { aggregator: "pkmnprices" },
  });
  assert.equal(row.sales_count, null);
  assert.equal(row.confidence_reason.sampleSize, null);
  assert.equal(Object.hasOwn(row.source_metadata, "saleCount"), false);
});

test("normalizes marketplace asks without presenting them as completed sales", () => {
  assert.deepEqual(
    normalizePkmnPricesOffer(
      {
        listing_id: 123,
        printing: "Holofoil",
        condition: "Near Mint",
        language: "English",
        price: 279.99,
        shipping_price: 4.5,
        seller_name: "TopTierCards",
        seller_rating: 99.8,
        seller_sales: "50,000+",
        quantity: 3,
        listing_type: "standard",
        direct_seller: true,
        gold_seller: true,
        verified_seller: true,
        custom_title: "Pack fresh",
        updated_at: "2026-06-10T14:22:00Z",
      },
      "tcgplayer",
    ),
    {
      provider: "pkmnprices",
      marketplace: "tcgplayer",
      providerListingId: "123",
      amount: 279.99,
      shipping: 4.5,
      total: 284.49,
      currency: "USD",
      condition: "Near Mint",
      language: "English",
      printing: "Holofoil",
      seller: "TopTierCards",
      sellerRating: 99.8,
      sellerSales: "50,000+",
      quantity: 3,
      listingType: "standard",
      badges: { direct: true, gold: true, verified: true },
      note: "Pack fresh",
      updatedAt: "2026-06-10T14:22:00Z",
    },
  );
  assert.equal(normalizePkmnPricesOffer({ price: 10 }, "ebay"), null);
});

test("loads exact-printing TCGplayer and Cardmarket asks independently", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url, options) => {
    const value = String(url);
    requested.push(value);
    assert.equal(options.headers["X-API-Key"], "offer-secret");
    if (value.includes("/listings/tcgplayer"))
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 1,
              price: 25,
              shipping_price: 1,
              condition: "Near Mint",
              printing: "Holofoil",
            },
          ],
        }),
        { status: 200 },
      );
    return new Response(
      JSON.stringify({ error: { message: "Permission required" } }),
      { status: 403 },
    );
  };
  try {
    const result = await fetchPkmnPricesOffers("offer-secret", {
      pkmnpricesId: "4521",
      language: "ja",
      condition: "Near Mint",
      variant: "Unlimited Holofoil",
    });
    assert.equal(result.offers.length, 1);
    assert.deepEqual(result.statuses, {
      tcgplayer: "live",
      cardmarket: "plan_required",
    });
    assert.equal(
      requested.every(
        (url) =>
          url.includes("language=Japanese") &&
          url.includes("sort=price_asc") &&
          url.includes("limit=5"),
      ),
      true,
    );
    assert.equal(
      requested.some((url) => url.includes("printing=Holofoil")),
      true,
    );
    assert.equal(
      requested.some((url) => url.includes("variant=Holofoil")),
      true,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("offers endpoint reports missing provider configuration without exposing keys", async () => {
  const originalKey = process.env.PKMNPRICES_API_KEY;
  delete process.env.PKMNPRICES_API_KEY;
  let body;
  const response = {
    setHeader() {},
    status(status) {
      this.statusCode = status;
      return this;
    },
    json(value) {
      body = value;
      return value;
    },
  };
  try {
    const lookup = JSON.stringify({
      clientId: "base1-4",
      name: "Charizard",
      set: "Base Set",
      number: "4/102",
      condition: "Near Mint",
      variant: "Holofoil",
    });
    await offersHandler(
      { method: "GET", query: { lookup }, headers: {}, socket: {} },
      response,
    );
    assert.equal(response.statusCode, 503);
    assert.equal(body.provider, "pkmnprices");
  } finally {
    if (originalKey === undefined) delete process.env.PKMNPRICES_API_KEY;
    else process.env.PKMNPRICES_API_KEY = originalKey;
  }
});

test("normalizes sealed products into the shared pricing model", () => {
  const product = normalizePkmnPricesSealedProduct(
    {
      id: 5678,
      tcg_player_id: 45123,
      name: "Crown Zenith Elite Trainer Box",
      image_url: "https://images.pkmnprices.com/sealed/5678.jpg",
      set: { id: 284, name: "Crown Zenith" },
      prices: [
        {
          source: "tcgplayer",
          market_price: 189.99,
          created_at: "2026-04-15T00:00:00Z",
        },
      ],
    },
    "2026-07-20T00:00:00Z",
  );
  assert.equal(product.id, "sealed:5678");
  assert.equal(product.cardState, "sealed");
  assert.equal(product.externalIds.pkmnpricesSealed, 5678);
  assert.equal(product.quotes[0].finish, "sealed");
  assert.equal(
    selectReferenceQuote(product.quotes, "Sealed product", "USD", {}).amount,
    189.99,
  );
  assert.equal(finishForVariant("Sealed product"), "sealed");
});

test("sealed search preserves the requested Pro language contract", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url, options) => {
    requested.push(String(url));
    assert.equal(options.headers["X-API-Key"], "sealed-secret");
    return new Response(
      JSON.stringify({
        data: [
          {
            id: 9,
            name: "151 Booster Box",
            set: { id: 1, name: "Pokemon Card 151" },
          },
        ],
      }),
      { status: 200 },
    );
  };
  try {
    const japanese = await fetchPkmnPricesSealedSearch(
      "sealed-secret",
      "151 booster",
      "ja",
      undefined,
      12,
    );
    const german = await fetchPkmnPricesSealedSearch(
      "sealed-secret",
      "display",
      "de",
      undefined,
      1,
    );
    assert.equal(japanese[0].id, "sealed:9");
    assert.equal(japanese[0].language, "jp");
    assert.equal(german[0].language, "de");
    assert.match(requested[0], /\/sealed\?/);
    assert.match(requested[0], /language=jp/);
    assert.match(requested[0], /per_page=12/);
    assert.match(requested[1], /language=de/);
    assert.match(requested[1], /per_page=1/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("PkmnPrices bounds server Retry-After and aborts an in-flight retry delay", async () => {
  const originalFetch = globalThis.fetch;
  const now = Date.parse("2026-08-19T12:00:00.000Z");
  assert.equal(pkmnPricesRetryDelayMs({ retryAfter: "120" }, 0, now), 2_000);
  assert.equal(
    pkmnPricesRetryDelayMs(
      { retryAfter: "Wed, 19 Aug 2026 12:00:02 GMT" },
      0,
      now,
    ),
    2_000,
  );
  assert.equal(pkmnPricesRetryDelayMs({ retryAfter: "invalid" }, 0, now), 250);

  const controller = new AbortController();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { message: "Slow down" } }), {
      status: 503,
      headers: { "Retry-After": "120" },
    });
  };
  try {
    const pending = fetchPkmnPricesSealedSearch(
      "retry-secret",
      "booster box",
      "en",
      controller.signal,
    );
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(pending, (error) => error?.name === "AbortError");
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("PkmnPrices applies bounded server retry delay before retrying", async () => {
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const delays = [];
  let calls = 0;
  globalThis.setTimeout = (callback, delay, ...args) => {
    delays.push(delay);
    queueMicrotask(() => callback(...args));
    return { delay };
  };
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1)
      return new Response(JSON.stringify({ error: { message: "Slow down" } }), {
        status: 503,
        headers: { "Retry-After": "120" },
      });
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  try {
    await fetchPkmnPricesSealedSearch("retry-secret", "booster box", "en");
    assert.equal(calls, 2);
    assert.deepEqual(delays, [2_000]);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
  }
});

test("sealed endpoint exposes honest unconfigured state without a provider key", async () => {
  const originalKey = process.env.PKMNPRICES_API_KEY;
  delete process.env.PKMNPRICES_API_KEY;
  let body;
  const response = {
    setHeader() {},
    status(status) {
      this.statusCode = status;
      return this;
    },
    json(value) {
      body = value;
      return value;
    },
  };
  try {
    await sealedHandler(
      {
        method: "GET",
        query: { q: "Crown Zenith", language: "en" },
        headers: {},
        socket: {},
      },
      response,
    );
    assert.equal(response.statusCode, 503);
    assert.equal(body.code, "provider_unconfigured");
    assert.equal(JSON.stringify(body).includes("PKMNPRICES_API_KEY"), false);
  } finally {
    if (originalKey === undefined) delete process.env.PKMNPRICES_API_KEY;
    else process.env.PKMNPRICES_API_KEY = originalKey;
  }
});

test("reports PkmnPrices history plan limits without fabricating observations", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.equal(options.headers["X-API-Key"], "history-test-secret");
    if (String(url).includes("/prices/history"))
      return new Response(
        JSON.stringify({ error: { message: "Upgrade plan for history" } }),
        { status: 403 },
      );
    return new Response(
      JSON.stringify({
        id: 4521,
        name: "Charizard",
        number: "4",
        set: { name: "Base Set" },
        prices: [],
      }),
      { status: 200 },
    );
  };
  try {
    const result = await fetchPkmnPricesLookup("history-test-secret", {
      pkmnpricesId: "4521",
    });
    assert.equal(result.historyStatus, "plan_required");
    assert.deepEqual(result.history, []);
    assert.equal(JSON.stringify(result).includes("history-test-secret"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("skips history on current-price refreshes to preserve provider credits", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    return new Response(
      JSON.stringify({
        id: 4521,
        name: "Charizard",
        number: "4",
        set: { name: "Base Set" },
        prices: [],
      }),
      { status: 200 },
    );
  };
  try {
    const result = await fetchPkmnPricesLookup(
      "current-price-secret",
      { pkmnpricesId: "4521" },
      undefined,
      { includeHistory: false },
    );
    assert.equal(result.historyStatus, "not_requested");
    assert.deepEqual(result.history, []);
    assert.equal(
      requested.some((url) => url.includes("/prices/history")),
      false,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects a stale PkmnPrices ID and retries the exact card identity", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    const value = String(url);
    requested.push(value);
    if (value.includes("/cards/16909"))
      return new Response(
        JSON.stringify({
          id: 16909,
          name: "Charizard",
          number: "4",
          set: { name: "Celebrations: Classic Collection" },
          prices: [{ source: "TCGPlayer", market_price: 80 }],
        }),
        { status: 200 },
      );
    if (value.includes("/cards?"))
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 4521,
              name: "Charizard",
              number: "4",
              set: { name: "Base Set" },
            },
          ],
        }),
        { status: 200 },
      );
    return new Response(
      JSON.stringify({
        id: 4521,
        name: "Charizard",
        number: "4",
        set: { name: "Base Set" },
        prices: [],
      }),
      { status: 200 },
    );
  };
  try {
    const result = await fetchPkmnPricesLookup(
      "identity-secret",
      {
        pkmnpricesId: "16909",
        name: "Charizard",
        set: "Base Set",
        number: "4/102",
      },
      undefined,
      { includeHistory: false },
    );
    assert.equal(result.card.id, 4521);
    assert.equal(
      matchesPkmnPricesIdentity(result.card, {
        name: "Charizard",
        set: "Base Set",
        number: "4/102",
      }),
      true,
    );
    assert.equal(
      requested.some((url) => url.includes("name=Charizard")),
      true,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("requests Japanese search, USD and EUR prices, and 365-day Pro history", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    const value = String(url);
    requested.push(value);
    if (value.includes("/cards?"))
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 99,
              name: "リザードン",
              number: "6",
              set: { name: "Expansion Pack" },
            },
          ],
        }),
        { status: 200 },
      );
    if (value.includes("/prices/history"))
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    return new Response(
      JSON.stringify({
        id: 99,
        name: "リザードン",
        number: "6",
        set: { name: "Expansion Pack" },
        prices: [],
      }),
      { status: 200 },
    );
  };
  try {
    await fetchPkmnPricesLookup(
      "pro-secret",
      {
        clientId: "jp-99",
        name: "リザードン",
        set: "Expansion Pack",
        number: "6",
        language: "ja",
      },
      undefined,
      {
        includeHistory: true,
        historyPeriod: "365d",
        historyLimit: 365,
        includeEur: true,
        includeEurHistory: true,
      },
    );
    assert.equal(
      requested.some((url) => url.includes("language=Japanese")),
      true,
    );
    assert.equal(
      requested.some(
        (url) =>
          url.includes("currency=usd") &&
          url.includes("period=365d") &&
          url.includes("limit=365"),
      ),
      true,
    );
    assert.equal(
      requested.some(
        (url) =>
          url.includes("currency=eur") && url.includes("/prices/history"),
      ),
      true,
    );
    assert.equal(
      requested.filter((url) => new URL(url).pathname === "/v1/cards/99").length,
      1,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("requests German pricing identity and preserves the language context", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    const value = String(url);
    requested.push(value);
    if (value.includes("/cards?"))
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 144,
              name: "Glurak",
              number: "4",
              set: { name: "Grundset" },
            },
          ],
        }),
        { status: 200 },
      );
    return new Response(
      JSON.stringify({
        id: 144,
        name: "Glurak",
        number: "4",
        set: { name: "Grundset" },
        prices: [
          {
            source: "cardmarket",
            currency: "EUR",
            condition: "Near Mint",
            variant: "Holofoil",
            market_price: 250,
            created_at: "2026-08-30T00:00:00Z",
          },
        ],
      }),
      { status: 200 },
    );
  };
  try {
    const result = await fetchPkmnPricesLookup(
      "pro-secret",
      {
        clientId: "de-144",
        name: "Glurak",
        set: "Grundset",
        number: "4",
        language: "de",
      },
      undefined,
      { includeHistory: false },
    );
    assert.equal(
      requested.some((url) => url.includes("language=German")),
      true,
    );
    assert.equal(result.card.language, "German");
    const normalized = normalizePkmnPricesCard(result.card, [], undefined);
    assert.equal(normalized.language, "German");
    assert.equal(normalized.quotes[0].language, "German");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("normalizes public TCGdex TCGplayer and Cardmarket price fields", () => {
  const normalized = normalizeTcgdexPricingCard(
    {
      id: "base1-4",
      localId: "4",
      name: "Charizard",
      set: { name: "Base Set" },
      pricing: {
        tcgplayer: {
          updated: "2026-07-12T10:00:00Z",
          unit: "USD",
          "unlimited-holofoil": { marketPrice: 350, lowPrice: 300 },
        },
        cardmarket: {
          updated: "2026-07-12T00:00:00Z",
          unit: "EUR",
          idProduct: 273699,
          "trend-holo": 275,
          "avg7-holo": 270,
          "avg-holo": 0,
        },
      },
    },
    "2026-07-12T12:00:00Z",
    "client-base",
  );
  assert.equal(normalized.providerCardId, "client-base");
  assert.equal(normalized.externalIds.cardmarket, 273699);
  assert.equal(
    normalized.quotes.find(
      (quote) => quote.provider === "tcgplayer" && quote.priceType === "market",
    ).finish,
    "holofoil",
  );
  assert.equal(
    normalized.quotes.find(
      (quote) => quote.provider === "cardmarket" && quote.priceType === "trend",
    ).amount,
    275,
  );
  assert.equal(
    normalized.quotes.find((quote) => quote.quality.windowDays === 7).amount,
    270,
  );
  assert.equal(
    selectCardmarketReference(normalized.quotes, "Holofoil").amount,
    275,
  );
  assert.equal(
    normalized.quotes.some((quote) => quote.quality.field === "idProduct"),
    false,
  );
  assert.equal(
    normalized.quotes.some((quote) => quote.amount === 0),
    false,
  );
});

test("server endpoint keeps the JustTCG key in the upstream header and returns normalized data", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.JUSTTCG_API_KEY;
  const originalLicense = process.env.JUSTTCG_COMMERCIAL_LICENSE_APPROVED;
  process.env.JUSTTCG_API_KEY = "test-server-secret";
  process.env.JUSTTCG_COMMERCIAL_LICENSE_APPROVED = "true";
  let body;
  const headers = {};
  const response = {
    setHeader(name, value) {
      headers[name] = value;
    },
    status(status) {
      this.statusCode = status;
      return this;
    },
    json(value) {
      body = value;
      return value;
    },
  };
  globalThis.fetch = async (url, options) => {
    assert.equal(options.headers["x-api-key"], "test-server-secret");
    assert.match(String(url), /q=Test\+card/);
    return new Response(
      JSON.stringify({
        data: [
          {
            id: "pokemon-test-set-test-card-1",
            uuid: "just-card",
            name: "Test card",
            set_name: "Test Set",
            number: "1",
            rarity: "Rare",
            tcgplayerId: "123",
            variants: [
              {
                id: "v",
                uuid: "variant",
                condition: "Near Mint",
                printing: "Holofoil",
                language: "English",
                price: 9.5,
                lastUpdated: 1783814400,
                priceHistory: [],
              },
            ],
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  try {
    const lookups = JSON.stringify([
      {
        clientId: "set-1",
        name: "Test card",
        set: "Test Set",
        number: "1/100",
      },
    ]);
    await handler(
      { method: "GET", query: { lookups }, headers: {}, socket: {} },
      response,
    );
    assert.equal(response.statusCode, 200);
    assert.equal(body.cards[0].providerCardId, "set-1");
    assert.deepEqual(body.providers, ["justtcg"]);
    assert.equal(JSON.stringify(body).includes("test-server-secret"), false);
    assert.match(headers["Cache-Control"], /s-maxage=900/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.JUSTTCG_API_KEY;
    else process.env.JUSTTCG_API_KEY = originalKey;
    if (originalLicense === undefined)
      delete process.env.JUSTTCG_COMMERCIAL_LICENSE_APPROVED;
    else process.env.JUSTTCG_COMMERCIAL_LICENSE_APPROVED = originalLicense;
  }
});

test("server endpoint ignores JustTCG until a commercial license is approved", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.JUSTTCG_API_KEY;
  const originalLicense = process.env.JUSTTCG_COMMERCIAL_LICENSE_APPROVED;
  const originalPkmnKey = process.env.PKMNPRICES_API_KEY;
  process.env.JUSTTCG_API_KEY = "must-not-be-used";
  delete process.env.JUSTTCG_COMMERCIAL_LICENSE_APPROVED;
  delete process.env.PKMNPRICES_API_KEY;
  let justTcgCalled = false;
  let body;
  const response = {
    setHeader() {},
    status(status) {
      this.statusCode = status;
      return this;
    },
    json(value) {
      body = value;
      return value;
    },
  };
  globalThis.fetch = async (url) => {
    if (String(url).includes("justtcg")) justTcgCalled = true;
    return new Response(
      JSON.stringify({
        id: "base-set-1",
        name: "Test card",
        set: { id: "base", name: "Test Set" },
        localId: "1",
        variants: { normal: true },
        pricing: {},
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  try {
    const lookups = JSON.stringify([
      {
        clientId: "set-1",
        tcgdexId: "base-set-1",
        name: "Test card",
        set: "Test Set",
        number: "1/100",
      },
    ]);
    await handler(
      { method: "GET", query: { lookups }, headers: {}, socket: {} },
      response,
    );
    assert.equal(response.statusCode, 200);
    assert.equal(justTcgCalled, false);
    assert.deepEqual(body.providers, ["tcgdex"]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.JUSTTCG_API_KEY;
    else process.env.JUSTTCG_API_KEY = originalKey;
    if (originalLicense === undefined)
      delete process.env.JUSTTCG_COMMERCIAL_LICENSE_APPROVED;
    else process.env.JUSTTCG_COMMERCIAL_LICENSE_APPROVED = originalLicense;
    if (originalPkmnKey === undefined) delete process.env.PKMNPRICES_API_KEY;
    else process.env.PKMNPRICES_API_KEY = originalPkmnKey;
  }
});

test("server endpoint prefers PkmnPrices when its key is configured", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.PKMNPRICES_API_KEY;
  const originalJustKey = process.env.JUSTTCG_API_KEY;
  process.env.PKMNPRICES_API_KEY = "test-pkmnprices-secret";
  delete process.env.JUSTTCG_API_KEY;
  const requested = [];
  let body;
  const response = {
    setHeader() {},
    status(status) {
      this.statusCode = status;
      return this;
    },
    json(value) {
      body = value;
      return value;
    },
  };
  globalThis.fetch = async (url, options) => {
    requested.push(String(url));
    assert.equal(options.headers["X-API-Key"], "test-pkmnprices-secret");
    if (String(url).includes("/cards?"))
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 4521,
              name: "Charizard",
              number: "4",
              set: { name: "Base Set" },
            },
          ],
        }),
        { status: 200 },
      );
    if (String(url).includes("/prices/history"))
      return new Response(
        JSON.stringify({
          data: [
            {
              date: "2026-04-16",
              avg: 290,
              source: "ebay",
              condition: "Near Mint",
              variant: "Holofoil",
              sale_count: 3,
            },
          ],
        }),
        { status: 200 },
      );
    return new Response(
      JSON.stringify({
        id: 4521,
        tcg_player_id: 89356,
        name: "Charizard",
        number: "4",
        set: { name: "Base Set" },
        prices: [
          {
            source: "tcgplayer",
            currency: "USD",
            condition: "Near Mint",
            variant: "Holofoil",
            market_price: 285,
            created_at: "2026-04-15T00:00:00Z",
          },
        ],
      }),
      { status: 200 },
    );
  };
  try {
    const lookups = JSON.stringify([
      {
        clientId: "base1-4",
        name: "Charizard",
        set: "Base Set",
        number: "4/102",
      },
    ]);
    await handler(
      {
        method: "GET",
        query: { lookups, history: "full" },
        headers: {},
        socket: {},
      },
      response,
    );
    assert.equal(response.statusCode, 200);
    assert.deepEqual(body.providers, ["pkmnprices"]);
    assert.equal(body.cards[0].quotes[0].amount, 285);
    assert.equal(body.cards[0].history[0].amount, 290);
    assert.equal(
      JSON.stringify(body).includes("test-pkmnprices-secret"),
      false,
    );
    assert.equal(
      requested.some((url) => /api\.tcgdex/.test(url)),
      false,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.PKMNPRICES_API_KEY;
    else process.env.PKMNPRICES_API_KEY = originalKey;
    if (originalJustKey === undefined) delete process.env.JUSTTCG_API_KEY;
    else process.env.JUSTTCG_API_KEY = originalJustKey;
  }
});

test("a PkmnPrices timeout does not abort the TCGdex fallback tier", async () => {
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const originalPkmnKey = process.env.PKMNPRICES_API_KEY;
  const originalJustKey = process.env.JUSTTCG_API_KEY;
  const originalProvider = process.env.PRICING_PROVIDER;
  process.env.PKMNPRICES_API_KEY = "timeout-secret";
  delete process.env.JUSTTCG_API_KEY;
  process.env.PRICING_PROVIDER = "pkmnprices";
  let paidSignal;
  let fallbackSignal;
  let body;
  const response = {
    setHeader() {},
    status(status) {
      this.statusCode = status;
      return this;
    },
    json(value) {
      body = value;
      return value;
    },
  };
  globalThis.setTimeout = (callback, delay, ...args) =>
    originalSetTimeout(callback, delay === 45_000 ? 5 : delay, ...args);
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("api.pkmnprices.com")) {
      paidSignal = options.signal;
      return new Promise((resolve, reject) => {
        const rejectAbort = () => reject(options.signal.reason);
        if (options.signal.aborted) rejectAbort();
        else
          options.signal.addEventListener("abort", rejectAbort, { once: true });
      });
    }
    assert.match(String(url), /api\.tcgdex\.net\/v2\/en\/cards\/base1-4/);
    fallbackSignal = options.signal;
    assert.equal(fallbackSignal.aborted, false);
    return new Response(
      JSON.stringify({
        id: "base1-4",
        localId: "4",
        name: "Charizard",
        set: { name: "Base Set" },
        pricing: {
          tcgplayer: {
            updated: "2026-07-12T10:00:00Z",
            unit: "USD",
            holofoil: { marketPrice: 350 },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  try {
    const lookups = JSON.stringify([
      {
        clientId: "base1-4",
        name: "Charizard",
        set: "Base Set",
        number: "4/102",
      },
    ]);
    await handler(
      {
        method: "GET",
        query: { lookups },
        headers: {},
        socket: { remoteAddress: "timeout-fallback-test" },
      },
      response,
    );
    assert.equal(response.statusCode, 200);
    assert.deepEqual(body.providers, ["tcgdex"]);
    assert.equal(body.cards[0].quotes[0].amount, 350);
    assert.equal(paidSignal.aborted, true);
    assert.equal(fallbackSignal.aborted, false);
    assert.notEqual(paidSignal, fallbackSignal);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
    if (originalPkmnKey === undefined) delete process.env.PKMNPRICES_API_KEY;
    else process.env.PKMNPRICES_API_KEY = originalPkmnKey;
    if (originalJustKey === undefined) delete process.env.JUSTTCG_API_KEY;
    else process.env.JUSTTCG_API_KEY = originalJustKey;
    if (originalProvider === undefined) delete process.env.PRICING_PROVIDER;
    else process.env.PRICING_PROVIDER = originalProvider;
  }
});

test("server endpoint returns public TCGdex market pricing when no paid key is configured", async () => {
  const originalFetch = globalThis.fetch;
  const originalPkmnKey = process.env.PKMNPRICES_API_KEY;
  const originalJustKey = process.env.JUSTTCG_API_KEY;
  const originalPricingKey = process.env.PRICING_PROVIDER_API_KEY;
  delete process.env.PKMNPRICES_API_KEY;
  delete process.env.JUSTTCG_API_KEY;
  delete process.env.PRICING_PROVIDER_API_KEY;
  let body;
  const response = {
    setHeader() {},
    status(status) {
      this.statusCode = status;
      return this;
    },
    json(value) {
      body = value;
      return value;
    },
  };
  globalThis.fetch = async (url) => {
    assert.match(String(url), /api\.tcgdex\.net\/v2\/en\/cards\/base1-4/);
    return new Response(
      JSON.stringify({
        id: "base1-4",
        localId: "4",
        name: "Charizard",
        set: { name: "Base Set" },
        pricing: {
          tcgplayer: {
            updated: "2026-07-12T10:00:00Z",
            unit: "USD",
            holofoil: { marketPrice: 350 },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  try {
    const lookups = JSON.stringify([
      {
        clientId: "base1-4",
        name: "Charizard",
        set: "Base Set",
        number: "4/102",
      },
    ]);
    await handler(
      { method: "GET", query: { lookups }, headers: {}, socket: {} },
      response,
    );
    assert.equal(response.statusCode, 200);
    assert.deepEqual(body.providers, ["tcgdex"]);
    assert.equal(body.cards[0].quotes[0].amount, 350);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalPkmnKey === undefined) delete process.env.PKMNPRICES_API_KEY;
    else process.env.PKMNPRICES_API_KEY = originalPkmnKey;
    if (originalJustKey === undefined) delete process.env.JUSTTCG_API_KEY;
    else process.env.JUSTTCG_API_KEY = originalJustKey;
    if (originalPricingKey === undefined)
      delete process.env.PRICING_PROVIDER_API_KEY;
    else process.env.PRICING_PROVIDER_API_KEY = originalPricingKey;
  }
});

test("sold evidence preserves printing attribution and excludes unrelated raw comps", async () => {
  const originalFetch = globalThis.fetch;
  const base = {
    id: 1,
    title: "Test card",
    price: 12,
    currency: "USD",
    sold_at: "2026-09-01",
    ingested_at: "2026-09-02T00:00:00Z",
    listing_url: "https://www.ebay.com/itm/123",
    variant: "Reverse Holofoil",
    attribution: "exact",
  };
  const rows = [
    base,
    { ...base, id: 2, attribution: "shared" },
    { ...base, id: 3, attribution: "unknown" },
    { ...base, id: 4, attribution: undefined },
    { ...base, id: 5, variant: "Normal" },
    { ...base, id: 6, variant: null },
    { ...base, id: 7, grader: "PSA", grade: "10" },
    { ...base, id: 8, variant: "Staff Reverse Holofoil" },
    { ...base, id: 9, listing_url: "https://ebay.com.evil.test/sale" },
  ];
  const requests = [];
  globalThis.fetch = async (input) => {
    requests.push(new URL(input));
    return new Response(
      JSON.stringify({ data: rows, pagination: { has_more: true, next_cursor: "fixture-next" } }),
    );
  };
  try {
    const result = await fetchPkmnPricesSales("key", {
      pkmnpricesId: "123",
      variant: "reverse_holofoil",
      condition: "Near Mint",
    });
    assert.deepEqual(
      result.sales.map((sale) => sale.providerSaleId),
      ["1"],
    );
    assert.equal(result.sales[0].printing, "Reverse Holofoil");
    assert.equal(result.sales[0].attribution, "exact");
    assert.equal(result.sales[0].ingestedAt, base.ingested_at);
    assert.equal(result.conditionScope, "not_provided");
    assert.equal(result.excludedCount, 8);
    assert.equal(result.hasMore, true);
    assert.equal(result.nextCursor, "fixture-next");
    assert.equal(result.highestIngestedAt, base.ingested_at);
    await fetchPkmnPricesSales("key", { pkmnpricesId: "123", variant: "reverse_holofoil" }, undefined, {limit:99,cursor:"fixture-cursor",since:"2026-09-01T00:00:00Z"});
    assert.equal(requests[1].searchParams.get("limit"), "20");
    assert.equal(requests[1].searchParams.get("cursor"), "fixture-cursor");
    assert.equal(requests[1].searchParams.get("since"), "2026-09-01T00:00:00Z");
    assert.equal(requests[0].searchParams.get("graded"), "false");
    assert.equal(requests[0].searchParams.get("variant"), "Reverse Holofoil");
    assert.equal(requests[0].searchParams.has("condition"), false);
    const unknown = await fetchPkmnPricesSales("key", { pkmnpricesId: "123" });
    assert.equal(unknown.sales.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("sold evidence never mixes grader, grade, or named grade tiers", async () => {
  const originalFetch = globalThis.fetch;
  const base = {
    id: 1,
    title: "CGC 10 Test card",
    price: 100,
    currency: "USD",
    grader: "CGC",
    grade: "10",
    variant: "Holofoil",
    attribution: "exact",
    sold_at: "2026-09-01",
    listing_url: "https://www.ebay.com/itm/123",
  };
  const requestedTiers = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.searchParams.get("graded"), "true");
    assert.equal(url.searchParams.get("grader"), "CGC");
    assert.equal(url.searchParams.get("grade"), "10");
    requestedTiers.push(url.searchParams.get("grade_qualifier"));
    return new Response(
      JSON.stringify({
        data: [
          base,
          { ...base, id: 2, grade_qualifier: "Pristine" },
          { ...base, id: 3, grader: "PSA" },
          { ...base, id: 4, grade: "9" },
          { ...base, id: 5, grader: null, grade: null },
        ],
      }),
    );
  };
  try {
    const lookup = {
      pkmnpricesId: "123",
      variant: "Holofoil",
      grader: "CGC",
      grade: "10",
    };
    const standard = await fetchPkmnPricesSales("key", lookup);
    assert.deepEqual(
      standard.sales.map((sale) => sale.providerSaleId),
      ["1"],
    );
    const pristine = await fetchPkmnPricesSales("key", {
      ...lookup,
      gradeQualifier: "Pristine",
    });
    assert.deepEqual(
      pristine.sales.map((sale) => sale.providerSaleId),
      ["2"],
    );
    assert.equal(pristine.sales[0].gradeQualifier, "Pristine");
    assert.deepEqual(requestedTiers, [null, "pristine"], "premium label is filtered upstream; ordinary legacy labels remain locally matched");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("direct sold lookups reject a provider card from another language", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input) => {
    requests.push(new URL(input));
    return new Response(JSON.stringify({ id: 123, language: "English" }));
  };
  try {
    const result = await fetchPkmnPricesSales("key", {
      pkmnpricesId: "123",
      language: "ja",
      variant: "Holofoil",
      grader: "PSA",
      grade: "10",
    });
    assert.equal(result.cardId, null);
    assert.deepEqual(result.sales, []);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].pathname, "/v1/cards/123");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("sold evidence rejects an exact-attributed row for a different canonical printing", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (!url.pathname.endsWith("/listings/ebay"))
      return new Response(
        JSON.stringify({
          id: 10195,
          name: "Pikachu",
          number: "006",
          total_set_number: 15,
          language: "English",
          set: { id: 426, name: "McDonald's Promos 2023" },
        }),
      );
    return new Response(
      JSON.stringify({
        data: [
          {
            id: 1,
            title:
              "Flying Pikachu V #006/025 | 2021 Pokemon Celebrations | PSA 10",
            price: 70,
            currency: "USD",
            grader: "PSA",
            grade: "10",
            variant: "Holofoil",
            attribution: "exact",
            sold_at: "2026-09-16",
            ingested_at: "2026-09-17T01:00:00Z",
            listing_url: "https://www.ebay.com/itm/1001",
          },
          {
            id: 2,
            title: "PSA 10 McDonald's Pikachu Holo 2023 Pokemon 006/015",
            price: 45,
            currency: "USD",
            grader: "PSA",
            grade: "10",
            variant: "Holofoil",
            attribution: "exact",
            sold_at: "2026-08-24",
            ingested_at: "2026-09-17T01:00:00Z",
            listing_url: "https://www.ebay.com/itm/1002",
          },
          {
            id: 3,
            title: "Pikachu Holo PSA 10",
            price: 50,
            currency: "USD",
            grader: "PSA",
            grade: "10",
            variant: "Holofoil",
            attribution: "exact",
            sold_at: "2026-08-20",
            ingested_at: "2026-09-17T01:00:00Z",
            listing_url: "https://www.ebay.com/itm/1003",
          },
          {
            id: 4,
            title: "Pikachu 006/015 and Flying Pikachu 006/025 bundle PSA 10",
            price: 80,
            currency: "USD",
            grader: "PSA",
            grade: "10",
            variant: "Holofoil",
            attribution: "exact",
            sold_at: "2026-08-19",
            ingested_at: "2026-09-17T01:00:00Z",
            listing_url: "https://www.ebay.com/itm/1004",
          },
          {
            id: 5,
            title: "Pikachu 006/015 McDonalds 2022 PSA 10",
            price: 40,
            currency: "USD",
            grader: "PSA",
            grade: "10",
            variant: "Holofoil",
            attribution: "exact",
            sold_at: "2026-08-18",
            ingested_at: "2026-09-17T01:00:00Z",
            listing_url: "https://www.ebay.com/itm/1005",
          },
          {
            id: 6,
            title: "Pikachu 006/015 Celebrations 2023 PSA 10",
            price: 41,
            currency: "USD",
            grader: "PSA",
            grade: "10",
            variant: "Holofoil",
            attribution: "exact",
            sold_at: "2026-08-17",
            ingested_at: "2026-09-17T01:00:00Z",
            listing_url: "https://www.ebay.com/itm/1006",
          },
        ],
      }),
    );
  };
  try {
    const result = await fetchPkmnPricesSales("synthetic-key", {
      clientId: "mcdonalds-2023-006",
      pkmnpricesId: "10195",
      name: "Pikachu",
      set: "McDonald's Promos 2023",
      number: "006/015",
      language: "en",
      variant: "Holofoil",
      grader: "PSA",
      grade: "10",
    });
    assert.deepEqual(
      result.sales.map((sale) => sale.providerSaleId),
      ["2"],
    );
    assert.deepEqual(result.exclusions, {
      normalizationRejected: 0,
      contextMismatch: 0,
      canonicalIdentityMismatch: 5,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("canonical sale identity preserves Japanese text and rejects contradictions", () => {
  const card = {
    id: 200,
    name: "ピカチュウ",
    number: "025",
    total_set_number: "165",
    set: { name: "ポケモンカード151" },
  };
  const lookup = {
    name: "ピカチュウ",
    set: "ポケモンカード151",
    number: "025/165",
    language: "ja",
  };
  assert.equal(
    saleMatchesCanonicalIdentity(
      { title: "ピカチュウ 025/165 PSA 10" },
      card,
      lookup,
    ),
    true,
  );
  assert.equal(
    saleMatchesCanonicalIdentity(
      { title: "ミュウ 025/165 PSA 10" },
      card,
      lookup,
    ),
    false,
  );
  assert.equal(
    saleMatchesCanonicalIdentity(
      { title: "ピカチュウ 151/165 PSA 10" },
      card,
      lookup,
    ),
    false,
  );
  assert.equal(
    saleMatchesCanonicalIdentity(
      { title: "ピカチュウ 025/165 黒炎の支配者 PSA 10" },
      card,
      lookup,
    ),
    false,
  );
});

test("sold API passes exact context and validates it even with direct provider IDs", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.PKMNPRICES_API_KEY;
  process.env.PKMNPRICES_API_KEY = "test-sales-secret";
  let body;
  let calls = 0;
  const response = {
    setHeader() {},
    status(status) {
      this.statusCode = status;
      return this;
    },
    json(value) {
      body = value;
      return value;
    },
  };
  globalThis.fetch = async (input) => {
    calls += 1;
    const url = new URL(input);
    if (!url.pathname.endsWith("/listings/ebay"))
      return new Response(
        JSON.stringify({
          id: 123,
          name: "Pikachu",
          number: "1",
          total_set_number: 10,
          language: "English",
          set: { name: "Test Set" },
        }),
      );
    if (url.searchParams.has("updated_since")) return Response.json({ data: [] });
    const older = url.searchParams.has("cursor");
    assert.equal(url.searchParams.get("variant"), "Reverse Holofoil");
    assert.equal(url.searchParams.get("graded"), "false");
    return new Response(
      JSON.stringify({
        pagination: { has_more: !older, next_cursor: older ? null : "older" },
        data: [
          {
            id: older ? 2 : 1,
            price: 8,
            title: "Pikachu 1/10 Reverse Holo",
            currency: "USD",
            variant: "Reverse Holofoil",
            attribution: "exact",
            sold_at: "2026-09-01",
            listing_url: "https://www.ebay.com/itm/1",
          },
        ],
      }),
    );
  };
  try {
    const lookup = {
      clientId: "card",
      pkmnpricesId: "123",
      name: "Pikachu",
      set: "Test Set",
      number: "1/10",
      variant: "reverse_holofoil",
      finish: "reverse_holofoil",
    };
    await salesHandler(
      { method: "GET", query: { lookup: JSON.stringify(lookup) } },
      response,
    );
    assert.equal(response.statusCode, 200);
    assert.equal(body.sales.length, 1);
    assert.equal(body.conditionScope, "not_provided");
    assert.equal(body.historyScope, "recent");
    assert.equal(body.sales[0].printing, "Reverse Holofoil");
    assert.deepEqual(
      {
        canonicalValidated: body.validatedContext.canonicalValidated,
        completedSaleValidated: body.validatedContext.completedSaleValidated,
        providerCardId: body.validatedContext.providerCardId,
        variant: body.validatedContext.variant,
      },
      {
        canonicalValidated: true,
        completedSaleValidated: true,
        providerCardId: "123",
        variant: "reverse_holofoil",
      },
    );
    await salesHandler(
      {
        method: "GET",
        query: { lookup: JSON.stringify({ ...lookup, grader: "<script>" }) },
      },
      response,
    );
    assert.equal(response.statusCode, 400);
    assert.equal(calls, 2);
    await salesHandler({ method: "GET", query: { phase: "archive", lookup: JSON.stringify(lookup) } }, response);
    assert.equal(response.statusCode, 400);
    await salesHandler({ method: "GET", query: { phase: "archive", lookup: JSON.stringify({ ...lookup, edition: "unlimited", promoType: "none" }) } }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(body.historyScope, "archive");
    assert.equal(body.hasMore, false);
    assert.deepEqual(body.sales.map(row => row.providerSaleId).sort(), ["1", "2"]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.PKMNPRICES_API_KEY;
    else process.env.PKMNPRICES_API_KEY = originalKey;
  }
});

test("sold endpoint reports a missing PkmnPrices plan entitlement honestly", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.PKMNPRICES_API_KEY;
  process.env.PKMNPRICES_API_KEY = "test-sales-secret";
  let body;
  const response = {
    setHeader() {},
    status(status) {
      this.statusCode = status;
      return this;
    },
    json(value) {
      body = value;
      return value;
    },
  };
  globalThis.fetch = async (url) => {
    if (String(url).includes("/cards?"))
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 10571,
              name: "Charizard",
              number: "4",
              set: { name: "Base Set" },
            },
          ],
        }),
        { status: 200 },
      );
    return new Response(
      JSON.stringify({
        error: { code: "forbidden", message: "Listings require Pro or higher" },
      }),
      { status: 403 },
    );
  };
  try {
    const lookup = JSON.stringify({
      clientId: "base1-4",
      name: "Charizard",
      set: "Base Set",
      number: "4/102",
    });
    await salesHandler({ method: "GET", query: { lookup } }, response);
    assert.equal(response.statusCode, 403);
    assert.equal(body.code, "provider_plan_required");
    assert.equal(JSON.stringify(body).includes("test-sales-secret"), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.PKMNPRICES_API_KEY;
    else process.env.PKMNPRICES_API_KEY = originalKey;
  }
});

test("sold API distinguishes empty, invalid-key, and rate-limited states", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.PKMNPRICES_API_KEY;
  const originalError = console.error;
  process.env.PKMNPRICES_API_KEY = "synthetic-sales-secret";
  console.error = () => {};
  const lookup = JSON.stringify({
    clientId: "card-123",
    pkmnpricesId: "123",
    language: "en",
    variant: "Holofoil",
    grader: "PSA",
    grade: "10",
  });
  const invoke = async () => {
    let body;
    const response = {
      setHeader() {},
      status(status) {
        this.statusCode = status;
        return this;
      },
      json(value) {
        body = value;
        return value;
      },
    };
    await salesHandler({ method: "GET", query: { lookup } }, response);
    return { status: response.statusCode, body };
  };
  try {
    let listingResponse = () =>
      new Response(JSON.stringify({ data: [] }), { status: 200 });
    globalThis.fetch = async (input) => {
      const url = new URL(input);
      if (!url.pathname.endsWith("/listings/ebay"))
        return new Response(JSON.stringify({ id: 123, language: "English" }));
      return listingResponse();
    };
    const empty = await invoke();
    assert.equal(empty.status, 200);
    assert.equal(empty.body.capabilityStatus, "missing");
    assert.deepEqual(empty.body.sales, []);

    // Each error scenario represents an uncached read, rather than a cached success.
    pkmnPricesRequests.cache.clear();
    listingResponse = () =>
      new Response(JSON.stringify({ error: { code: "invalid_key" } }), {
        status: 403,
      });
    const invalid = await invoke();
    assert.equal(invalid.status, 502);
    assert.equal(invalid.body.code, "provider_authentication_failed");

    pkmnPricesRequests.cache.clear();
    listingResponse = () =>
      new Response(JSON.stringify({ error: { code: "rate_limited" } }), {
        status: 429,
      });
    const limited = await invoke();
    assert.equal(limited.status, 429);
    assert.equal(limited.body.code, "provider_rate_limited");
    assert.equal(
      JSON.stringify(limited.body).includes("synthetic-sales-secret"),
      false,
    );
  } finally {
    console.error = originalError;
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.PKMNPRICES_API_KEY;
    else process.env.PKMNPRICES_API_KEY = originalKey;
  }
});

test("history follows scoped pagination instead of treating row limit as days", async () => {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    requests.push(u);
    if (!u.pathname.endsWith("/prices/history"))
      return new Response(JSON.stringify({ id: 99, prices: [] }));
    const page = Number(u.searchParams.get("page"));
    return new Response(
      JSON.stringify({
        data: [
          {
            date: `2026-09-0${page}`,
            source: "tcgplayer",
            currency: "USD",
            condition: "Near Mint",
            variant: "Holofoil",
            avg: 10 + page,
          },
        ],
        pagination: { page, total_pages: 3 },
      }),
    );
  };
  try {
    const result = await fetchPkmnPricesLookup(
      "fixture",
      { pkmnpricesId: "99", variant: "Holofoil", condition: "Near Mint" },
      undefined,
      { historyPeriod: "365d", historyLimit: 365 },
    );
    const pages = requests.filter((u) =>
      u.pathname.endsWith("/prices/history"),
    );
    assert.equal(pages.length, 3);
    assert.equal(result.history.length, 3);
    assert.equal(result.historyStatus, "live");
    for (const u of pages) {
      assert.equal(u.searchParams.get("variant"), "Holofoil");
      assert.equal(u.searchParams.get("condition"), "Near Mint");
      assert.equal(u.searchParams.get("period"), "365d");
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("history retains current prices and collected rows when a later page is unavailable", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (!u.pathname.endsWith("/prices/history"))
      return new Response(
        JSON.stringify({ id: 99, prices: [{ market_price: 12 }] }),
      );
    if (u.searchParams.get("page") === "2")
      return new Response("{}", { status: 403 });
    return new Response(
      JSON.stringify({
        data: [{ date: "2026-09-01", avg: 10 }],
        pagination: { page: 1, total_pages: 2 },
      }),
    );
  };
  try {
    const result = await fetchPkmnPricesLookup("fixture", {
      pkmnpricesId: "99",
    });
    assert.equal(result.card.prices[0].market_price, 12);
    assert.equal(result.history.length, 1);
    assert.equal(result.historyStatus, "partial");
  } finally {
    globalThis.fetch = original;
  }
});

test("history bounds excessive pagination and rejects impossible dates without losing a card", async () => {
  const original = globalThis.fetch;
  let pages = 0;
  globalThis.fetch = async (url) => {
    if (!String(url).includes("/prices/history"))
      return new Response(JSON.stringify({ id: 99, prices: [] }));
    pages++;
    return new Response(
      JSON.stringify({
        data: [{ date: `2026-09-0${pages}`, avg: 10 }],
        pagination: { page: pages, total_pages: 99999 },
      }),
    );
  };
  try {
    const result = await fetchPkmnPricesLookup("fixture", {
      pkmnpricesId: "99",
    });
    assert.equal(pages, 4);
    assert.equal(result.historyStatus, "partial");
    const normalized = normalizePkmnPricesCard(
      result.card,
      [
        { date: "garbage", avg: 10 },
        { date: "2026-02-30", avg: 10 },
        { date: "2026-09-01", avg: 12 },
      ],
      new Date().toISOString(),
      "99",
    );
    assert.equal(normalized.history.length, 1);
    assert.equal(normalized.history[0].amount, 12);
  } finally {
    globalThis.fetch = original;
  }
});

test("PSA sale summaries retain evidence but exclude wrong grades, duplicates and flagged prices", () => {
  const sale = {
    gradingCompany: "PSA",
    grade: "10",
    attribution: "exact",
    printing: "Holofoil",
    amount: 100,
    currency: "USD",
    soldAt: "2026-09-01",
    sourceUrl: "https://www.ebay.com/itm/123",
    providerSaleId: "1",
  };
  const rows = [
    sale,
    { ...sale },
    {
      ...sale,
      amount: 200,
      providerSaleId: "2",
      sourceUrl: "https://www.ebay.com/itm/456",
    },
    {
      ...sale,
      amount: 9999,
      providerSaleId: "3",
      sourceUrl: "https://www.ebay.com/itm/789",
      outlierReview: { flagged: true },
    },
    { ...sale, grade: "9" },
    { ...sale, gradeQualifier: "Pristine" },
    { ...sale, attribution: "shared" },
    { ...sale, sourceUrl: "javascript:alert(1)" },
    { ...sale, soldAt: "2035-01-01" },
  ];
  const result = summarizePsaSales(rows, 10, Date.parse("2026-09-06"));
  assert.equal(result.median, 150);
  assert.equal(result.count, 2);
  assert.equal(result.excluded, 1);
  assert.equal(result.rows.length, 3);
  assert.equal(summarizePsaSales([], 9).median, null);
});

test("PSA sale samples count one listing across title and regional URLs", () => {
  const sale = {
    gradingCompany: "PSA",
    grade: "10",
    attribution: "exact",
    amount: 100,
    currency: "USD",
    soldAt: "2026-09-01",
    sourceUrl: "https://www.ebay.com/itm/123456789012",
    providerSaleId: "first",
  };
  const rows = [
    sale,
    {
      ...sale,
      amount: 999,
      providerSaleId: "second",
      sourceUrl:
        "https://www.ebay.com/itm/Pikachu-PSA-10/123456789012?tracking=abc",
    },
    {
      ...sale,
      amount: 999,
      providerSaleId: "third",
      sourceUrl: "https://www.ebay.co.uk/itm/123456789012/",
    },
    {
      ...sale,
      amount: 200,
      providerSaleId: "fourth",
      sourceUrl: "https://www.ebay.com/itm/Pikachu/123456789013",
    },
  ];
  const result = summarizePsaSales(rows, 10, Date.parse("2026-09-06"));
  assert.equal(result.count, 2);
  assert.equal(result.median, 150);
  assert.equal(result.rows.length, 2);
});

test("PSA sale samples require direct identifiable listing links", () => {
  const urls = [
    "https://www.ebay.com/",
    "https://www.ebay.com/sch/i.html?_nkw=pikachu",
    "https://www.ebay.com/itm/unknown",
    "https://www.ebay.com/itm/123/extra",
    "https://user:password@www.ebay.com/itm/123",
    "https://www.ebay.com:8443/itm/123",
  ];
  const rows = urls.map((sourceUrl, index) => ({
    gradingCompany: "PSA",
    grade: "10",
    attribution: "exact",
    amount: 100,
    currency: "USD",
    soldAt: "2026-09-01",
    sourceUrl,
    providerSaleId: String(index),
  }));
  const result = summarizePsaSales(rows, 10, Date.parse("2026-09-06"));
  assert.equal(result.count, 0);
  assert.equal(result.median, null);
});

for (const [language, name, set] of [["en", "Mewtwo GX", "Shining Legends"], ["ja", "ミュウツーGX", "ひかる伝説"], ["de", "Mewtu GX", "Schimmernde Legenden"]]) test(`confirmed ${language} card current prices use one detail request for USD and EUR`, async () => {
  const original = globalThis.fetch, calls = [];
  const prices = [{ currency: "USD", market_price: 100 }, { currency: "EUR", market_price: 90 }];
  globalThis.fetch = async url => { calls.push(new URL(url)); return new Response(JSON.stringify({ id: 76, name, number: "76", total_set_number: "73", set: { name: set }, language: ({ en: "English", ja: "Japanese", de: "German" })[language], prices })); };
  try {
    const result = await fetchPkmnPricesLookup("single-detail-" + language, { pkmnpricesId: "76", name, set, number: "76/73", language }, undefined, { includeEur: true, includeHistory: false });
    assert.equal(calls.length, 1); assert.equal(calls[0].pathname, "/v1/cards/76");
    assert.equal(calls[0].searchParams.has("currency"), false);
    assert.deepEqual(result.card.prices, prices); assert.deepEqual(result.history, []);
  } finally { globalThis.fetch = original; }
});

test("exact identity search never prices ambiguous candidates and preserves Japanese names", async () => {
  assert.equal(matchesPkmnPricesIdentity({ name: "ミュウツーGX", number: "76", language: "Japanese" }, { name: "リザードンGX", number: "76", language: "ja" }), false);
  assert.equal(matchesPkmnPricesIdentity({ name: "Mewtwo GX", number: "76", total_set_number: "100" }, { name: "Mewtwo GX", number: "76/73" }), false);
  const original = globalThis.fetch, calls = [];
  globalThis.fetch = async url => { calls.push(new URL(url)); return new Response(JSON.stringify({ data: [1,2].map(id => ({ id, name: "Mewtwo GX", number: "76", total_set_number: "73", set: { name: "Shining Legends" }, language: "English" })) })); };
  try {
    const result = await fetchPkmnPricesLookup("ambiguous-only", { name: "Mewtwo GX", set: "Shining Legends", number: "76/73", language: "en" }, undefined, { includeEur: true, includeHistory: false });
    assert.equal(result.card, null); assert.equal(calls.length, 1);
    assert.equal(calls[0].pathname, "/v1/cards");
    assert.equal(calls[0].searchParams.get("number"), "76"); assert.equal(calls[0].searchParams.get("total_set_number"), "73");
  } finally { globalThis.fetch = original; }
});

test("EUR raw references select exact Cardmarket condition without USD or graded substitution", () => {
  const quote = { provider:"cardmarket",currency:"EUR",finish:"holofoil",condition:"Near Mint",priceType:"market",amount:6,gradingCompany:null,grade:null };
  const context = { finish:"holofoil",edition:"unlimited",condition:"Near Mint" };
  assert.equal(selectReferenceQuote([quote],"Holofoil","EUR",context)?.amount,6);
  assert.equal(selectReferenceQuote([quote],"Holofoil","USD",context),null);
  assert.equal(selectReferenceQuote([quote],"Holofoil","EUR",{...context,condition:"Excellent"}),null);
  assert.equal(selectReferenceQuote([{...quote,gradingCompany:"PSA",grade:"10"}],"Holofoil","EUR",context),null);
  assert.equal(selectReferenceQuote([quote],"Holofoil","EUR",{...context,finish:"unknown"}),null);
});

test("history uses the exact provider printing label for a known display alias", async () => {
  const original = globalThis.fetch, requests = [];
  globalThis.fetch = async input => {
    const url = new URL(input); requests.push(url);
    return new Response(JSON.stringify(url.pathname.endsWith('/prices/history')
      ? {data:[{date:"2026-10-06",source:"tcgplayer",currency:"USD",condition:"Near Mint",variant:"Holofoil",avg:6.41}],pagination:{page:1,total_pages:1}}
      : {id:30269,name:"Mew ex",number:"151",total_set_number:"165",set:{name:"151"},language:"English",prices:[{currency:"USD",source:"tcgplayer",condition:"Near Mint",variant:"Holofoil",market_price:6.41}]}),{status:200});
  };
  try {
    const result = await fetchPkmnPricesLookup("printing-label-fixture",{pkmnpricesId:"30269",name:"Mew ex",set:"151",number:"151/165",language:"en",variant:"holo",condition:"Near Mint"},undefined,{includeHistory:true,historyLimit:7,currencies:["usd"]});
    assert.equal(result.history.length,1);
    const history=requests.find(url=>url.pathname.endsWith('/prices/history'));
    assert.equal(history.searchParams.get('variant'),'Holofoil');
    assert.equal(history.searchParams.get('condition'),'Near Mint');
    assert.equal(requests.length,2);
  } finally { globalThis.fetch = original; }
});

test("resolved provider set and rarity explain real PSA titles without admitting conflicting identities", () => {
  const card={id:30485,name:"Mew ex - 193/165",number:"193",total_set_number:"165",set:{name:"SV: Scarlet & Violet 151"},rarity:"Ultra Rare",language:"English"};
  const lookup={name:"Mew ex",set:"151",number:"193/165",language:"en",edition:"unlimited"};
  for(const title of ["2023 Pokemon Scarlet & Violet 151 Mew ex Ultra Rare Holo #193 PSA 10","Pokemon PSA 10 Mew ex Full Art 193/165 Scarlet & Violet 151","Pokemon TCG PSA 10 Mew ex Sv: Scarlet & Violet 151 193/165 Ultra Rare Holo ENG 193/165"])
    assert.equal(saleMatchesCanonicalIdentity({title},card,lookup),true,title);
  for(const title of ["Pokemon Mew ex Ultra Rare 151/165 PSA 10","Pokemon Mew ex 193/165 Celebrations PSA 10","Pokemon Mew ex 193/165 151 Metal PSA 10","Pokemon Mew ex 193/165 Japanese 151 PSA 10"])
    assert.equal(saleMatchesCanonicalIdentity({title},card,lookup),false,title);
});

test("scan condition enums cross the cards boundary as provider labels without loosening validation", async () => {
  const originalFetch = globalThis.fetch, originalKey = process.env.PKMNPRICES_API_KEY;
  process.env.PKMNPRICES_API_KEY = "scan-condition-fixture";
  pkmnPricesRequests.cache.clear();
  const requests = [];
  globalThis.fetch = async input => {
    const url = new URL(input); requests.push(url);
    assert.equal(url.hostname, "api.pkmnprices.com");
    return new Response(JSON.stringify(url.pathname.endsWith("/history")
      ? {data:[{date:"2026-10-08",source:"tcgplayer",currency:"USD",condition:url.searchParams.get("condition"),variant:"Holofoil",avg:7}],pagination:{page:1,total_pages:1}}
      : {id:19484,name:"Zoroark GX",number:"53",total_set_number:"73",set:{name:"Shining Legends"},language:"English",image_url:"https://images.pkmnprices.com/cards/public-fixture.webp",prices:[{source:"tcgplayer",currency:"USD",condition:"Near Mint",variant:"Holofoil",market_price:7}]}), {status:200});
  };
  try {
    for (const [condition, expected] of [["near_mint","Near Mint"],["lightly_played","Lightly Played"],["moderately_played","Moderately Played"],["heavily_played","Heavily Played"],["damaged","Damaged"],["Near Mint","Near Mint"]]) {
      let body;
      const response = {setHeader(){},status(value){this.statusCode=value;return this;},json(value){body=value;return value;}};
      await handler({method:"GET",headers:{},socket:{remoteAddress:condition},query:{history:"full",lookups:JSON.stringify([{clientId:"scan-zoroark",pkmnpricesId:"19484",name:"Zoroark GX",set:"Shining Legends",number:"53/73",language:"en",condition,currency:"USD"}])}},response);
      assert.equal(response.statusCode,200,condition);
      assert(body.cards[0].images.large);
      assert(body.cards[0].quotes.length);
      assert(body.cards[0].history.length);
      assert(requests.some(url=>url.searchParams.get("condition")===expected));
    }
    for (const condition of ["near_mint<script>","not_a_condition"]) {
      const before=requests.length;
      const response={setHeader(){},status(value){this.statusCode=value;return this;},json(){}};
      await handler({method:"GET",headers:{},socket:{remoteAddress:condition},query:{lookups:JSON.stringify([{clientId:"bad",pkmnpricesId:"19484",condition}])}},response);
      assert.equal(response.statusCode,400);assert.equal(requests.length,before);
    }
  } finally {globalThis.fetch=originalFetch;pkmnPricesRequests.cache.clear();if(originalKey===undefined)delete process.env.PKMNPRICES_API_KEY;else process.env.PKMNPRICES_API_KEY=originalKey;}
});

test("exhausted shared daily allowance remains explicit and never falls through to another provider", async t => {
  const key = process.env.PKMNPRICES_API_KEY;
  process.env.PKMNPRICES_API_KEY = "quota-contract-fixture";
  t.mock.method(pkmnPricesRequests, "claim", async () => { throw Object.assign(new Error("allowance"), { status: 429, code: "provider_daily_budget_reached" }); });
  let outbound = 0;
  t.mock.method(globalThis, "fetch", async () => { outbound++; throw new Error("must not fetch"); });
  const lookup = { clientId: "quota-contract", pkmnpricesId: "19484", variant: "Holofoil", condition: "Near Mint", currency: "USD" };
  try {
    for (const [operation, query] of [[handler, { lookups: JSON.stringify([lookup]), history: "full" }], [salesHandler, { lookup: JSON.stringify({ ...lookup, grader: "PSA", grade: "10" }) }]]) {
      let body; const response = { setHeader() {}, status(value) { this.statusCode = value; return this; }, json(value) { body = value; } };
      await operation({ method: "GET", headers: {}, socket: { remoteAddress: "quota-contract" }, query }, response);
      assert.equal(response.statusCode, 429);
      assert.equal(body.code, "provider_daily_budget_reached");
    }
    assert.equal(outbound, 0);
  } finally { if (key === undefined) delete process.env.PKMNPRICES_API_KEY; else process.env.PKMNPRICES_API_KEY = key; }
});

 test("documented provider card annotations resolve exact Umbreon and Espeon printings", () => {
 for (const [name, providerName, number, total, set] of [["Umbreon VMAX", "Umbreon VMAX (Alternate Art Secret)", "215", "203", "Evolving Skies"], ["Espeon", "Espeon (1)", "01", "75", "Neo Discovery"]]) {
 const card={id:17262,name:providerName,number,total_set_number:total,set:{name:set},language:"English",prices:[{variant:"Holofoil"}]};
 const lookup={name,number:Number(number)+"/"+total,set,language:"en"};
 assert.equal(matchesPkmnPricesIdentity(card,lookup),true);
 assert.equal(matchesPkmnPricesIdentity(card,{...lookup,number:"2/"+total}),false);
 const printing=normalizePkmnPricesCard(card).variantOptions[0];
 assert.equal(printing.finish,"holofoil"); assert.equal(printing.edition,"unlimited"); assert.equal(printing.promoType,"none");
 }
 });

test("realistic SWSH slab titles accept art annotations but reject other cards and printings",()=>{
const card={name:"Lugia V (Alternate Full Art)",number:"186",total_set_number:"195",set:{name:"SWSH12: Silver Tempest"},rarity:"Ultra Rare"};
const lookup={name:"Lugia V",set:"Silver Tempest",number:"186/195",language:"en",variant:"Holofoil",grader:"PSA",grade:"10",edition:"unlimited",promoType:"none"};
for(const title of ["2022 Pokémon Lugia V #186/195 SWSH Silver Tempest FA PSA 10 GEM MINT","Lugia V (Alternate Full Art) 186/195 Swsh12: Sword & Shield-Silver Tempest PSA10","Pokémon TCG Lugia v Alternate Art 186/195 Gem Mint PSA 10 English"]) assert.equal(saleMatchesCanonicalIdentity({title},card,lookup),true,title);
for(const title of ["Charizard V 186/195 Silver Tempest PSA 10","Lugia V 186/196 Silver Tempest PSA 10","Lugia V 186/195 Silver Tempest 1st edition PSA 10","Lugia V 186/195 Silver Tempest Japanese PSA 10"]) assert.equal(saleMatchesCanonicalIdentity({title},card,lookup),false,title);
});

test('exact Espeon comps accept seller inventory tags and NM annotations without accepting another card or edition', async () => {
 const {saleMatchesCanonicalIdentity,saleMatchesPrinting}=await import('../lib/providers/pkmnprices.js');
 const card={name:'Espeon',number:'1',total_set_number:'75',set:{name:'Neo Discovery'}};
 const lookup={name:'Espeon',set:'Neo Discovery',number:'1/75',language:'en',variant:'Holofoil',edition:'unlimited'};
 for(const title of ['Pokemon Espeon Neo Discovery Unlimited 1/75 Holo CGC 8.5 #Jan-75 [eBay]','CGC 8.5 Espeon 2001 Neo Discovery 1/75 Holo Pokemon Card NM+ 1/75 [eBay]']){
  const sale={title,printing:'Unlimited Holofoil',language:'English'};
  assert.equal(saleMatchesCanonicalIdentity(sale,card,lookup),true);
  assert.equal(saleMatchesPrinting(sale,lookup),true);
  assert.equal(saleMatchesCanonicalIdentity({...sale,title:title.replaceAll('1/75','2/75')},card,lookup),false);
  assert.equal(saleMatchesPrinting({...sale,printing:'1st Edition Holofoil'},lookup),false);
 }
});

test('Blastoise title annotations retain the newest exact comp while shadowless and XY stay separate',async()=>{
 const {saleMatchesCanonicalIdentity,saleMatchesPrinting}=await import('../lib/providers/pkmnprices.js');
 const card={name:'Blastoise',number:'2',total_set_number:'102',set:{name:'Base Set'}};
 const lookup={name:'Blastoise',set:'Base Set',number:'2/102',language:'en',variant:'Holofoil',edition:'unlimited'};
 for(const title of ['1999 Pokemon Base Set #2 Blastoise Holo PSA 9 Mint Clean Card OG Set 💎 #2 [eBay]','Wizards of the Coast Pokémon Blastoise Base Set Holo PSA 9 2/102 100 HP EN 002/102 [eBay]']) assert.equal(saleMatchesCanonicalIdentity({title},card,lookup),true);
 assert.equal(saleMatchesCanonicalIdentity({title:'Blastoise EX #142/146 - 2014 Pokemon XY Base Set - PSA 9 - Low Pop 318!! #142 [eBay]'},card,lookup),false);
 const shadow={title:'1999 Pokemon Base Set Shadowless Blastoise Holo 2/102 PSA 9',printing:'Holofoil'};
 assert.equal(saleMatchesPrinting(shadow,lookup),false);
 assert.equal(saleMatchesPrinting(shadow,{...lookup,edition:'shadowless'}),true);
 assert.equal(saleMatchesCanonicalIdentity(shadow,card,{...lookup,edition:'shadowless'}),true);
});

test("exact first-edition Espeon accepts a cosmetic swirl annotation while rejecting different printings and numbers", async () => {
  const { saleMatchesPrinting } =
    await import("../lib/providers/pkmnprices.js");
  const card = {
    name: "Espeon",
    number: "1",
    total_set_number: "75",
    set: { name: "Neo Discovery" },
  };
  const lookup = {
    name: "Espeon",
    set: "Neo Discovery",
    number: "1/75",
    language: "en",
    variant: "Holofoil",
    edition: "first_edition",
  };
  const sale = {
    title:
      "CGC 8.5 Espeon 1st Edition Neo Discovery Holo 🌀 SWIRL 1/75 Pokemon 2001 1/75 [eBay]",
    printing: "1st Edition Holofoil",
  };
  assert.equal(saleMatchesCanonicalIdentity(sale, card, lookup), true);
  assert.equal(
    saleMatchesCanonicalIdentity(
      { ...sale, title: sale.title.replaceAll("1/75", "2/75") },
      card,
      lookup,
    ),
    false,
  );
  assert.equal(
    saleMatchesPrinting(sale, { ...lookup, edition: "unlimited" }),
    false,
  );
});


test("slab catalog recovery is bounded, cached, language-specific and requires confirmation", async t => {
 const urls=[];
 t.mock.method(globalThis,"fetch",async input=>{urls.push(new URL(input));return Response.json({data:[{id:99991,name:"Charizard",number:"092",total_set_number:"092",language:"Japanese",set:{name:"Intense Fight in the Destroyed Sky"},image_url:"https://example.com/card.jpg"},{id:99992,name:"Charizard",number:"092",language:"English",set:{name:"Stormfront"}}]});});
 const identity={name:"リザードン",labelName:"Charizard-Holo",collectorNumber:"092/092",language:"ja",setName:"Stormfront"};
 const first=await searchPkmnPricesCatalog("catalog-fixture",identity);
 const second=await searchPkmnPricesCatalog("catalog-fixture",identity);
 assert.equal(urls.length,1);assert.equal(urls[0].searchParams.get("per_page"),"8");
 assert.equal(urls[0].searchParams.get("language"),"Japanese");
 assert.equal(first.length,1);assert.equal(first[0].externalIds.pkmnprices,"99991");
 assert.equal(first[0].identityStatus,"needs_review");assert.equal(first[0].number,"092/092");
 assert.deepEqual(second,first);assert.equal(urls[0].pathname,"/v1/cards");
});


test("delta species label and provider title normalize only within exact printing boundaries", () => {
 const card={name:"Ninetales (Delta Species)",number:"8",total_set_number:"101",set:{name:"Dragon Frontiers"},language:"English"};
 const lookup={name:"Ninetales δ",number:"8/101",set:"Dragon Frontiers",language:"en"};
 assert.equal(matchesPkmnPricesIdentity(card,lookup),true);
 assert.equal(matchesPkmnPricesIdentity({...card,number:"9"},lookup),false);
 assert.equal(matchesPkmnPricesIdentity({...card,set:{name:"Power Keepers"}},lookup),false);
});


test("delta species sold title can omit the symbol without changing the printing",()=>{
 const card={name:"Ninetales (Delta Species)",number:"8",total_set_number:"101",set:{name:"Dragon Frontiers"},language:"English"};
 const lookup={name:"Ninetales δ",number:"8/101",set:"Dragon Frontiers",language:"en"};
 assert.equal(saleMatchesCanonicalIdentity({title:"2006 Pokemon Ninetales 8/101 Dragon Frontiers Holo PSA 9"},card,lookup),true);
 assert.equal(saleMatchesCanonicalIdentity({title:"2006 Pokemon Ninetales Delta Species 8/101 Dragon Frontiers Holo PSA 9"},card,lookup),true);
 assert.equal(saleMatchesCanonicalIdentity({title:"2006 Pokemon Ninetales 9/101 Dragon Frontiers Holo PSA 9"},card,lookup),false);
});


test("canonical non-holo and reverse-holo finishes match without collapsing printings",()=>{
 for(const [printing,finish] of [["Normal","non_holo"],["Reverse Holofoil","reverse_holofoil"]]){
  const sale={sourceUrl:"https://www.ebay.com/itm/123456789010",currency:"USD",attribution:"exact",printing,title:`Pikachu 1/10 ${printing}`,language:"English"};
  assert.equal(saleMatchesLookup(sale,{variant:printing,finish,language:"en"}),true);
  assert.equal(saleMatchesLookup(sale,{variant:printing,finish:"holofoil",language:"en"}),false);
  assert.equal(saleMatchesLookup({...sale,attribution:"unknown"},{variant:printing,finish,language:"en"}),false);
 }
});


test("provider Unlimited non-holo sales stay separate from holo and first edition",()=>{
 const sale={printing:"Unlimited",title:"2004 POKEMON JAPANESE MOVIE COMMEMORATION VS PACK #003 SKY'S RAYQUAZA PSA 10",sourceUrl:"https://www.ebay.com/itm/123456789010",currency:"USD",attribution:"exact",gradingCompany:"PSA",grade:"10",gradeQualifier:"",language:"Japanese"};
 const lookup={name:"Sky's Rayquaza",set:"Movie Commemoration VS Pack: Sky-Splitting Deoxys",number:"003/019",language:"ja",variant:"Normal",finish:"non_holo",edition:"unlimited",grader:"PSA",grade:"10",gradeQualifier:""};
 assert.equal(saleMatchesLookup(sale,lookup),true);
 assert.equal(saleMatchesCanonicalIdentity(sale,{name:lookup.name,number:"003",total_set_number:"019",set:{name:lookup.set}},lookup),true);
 assert.equal(saleMatchesLookup(sale,{...lookup,variant:"Holofoil",finish:"holofoil"}),false);
 assert.equal(saleMatchesLookup(sale,{...lookup,edition:"first_edition"}),false);
 assert.equal(saleMatchesLookup({...sale,attribution:"unknown"},lookup),false);
});


test("provider slab recovery normalizes a full PSA header without losing language or number", async t => {
  const urls=[];
  t.mock.method(globalThis,"fetch",async input=>{urls.push(new URL(input));return Response.json({data:[{id:99993,name:"Charizard",number:"092",total_set_number:"092",language:"Japanese",set:{name:"Intense Fight in the Destroyed Sky"}},{id:99994,name:"Charizard",number:"092",language:"English",set:{name:"Stormfront"}},{id:99995,name:"Charizard",number:"001",language:"Japanese",set:{name:"Other"}}]});});
  const cards=await searchPkmnPricesCatalog("header-recovery-fixture",{name:"2008 POKEMON JAPANESE CHARIZARD-HOLO STORMFRONT-1ST ED.",labelName:"2008 POKEMON JAPANESE CHARIZARD-HOLO STORMFRONT-1ST ED.",setName:"STORMFRONT-1ST ED.",collectorNumber:"092",language:"ja"});
  assert.equal(urls.length,1);assert.equal(urls[0].searchParams.get("name"),"CHARIZARD");
  assert.equal(urls[0].searchParams.get("language"),"Japanese");assert.equal(urls[0].searchParams.get("per_page"),"8");
  assert.deepEqual(cards.map(card=>card.externalIds.pkmnprices),["99993"]);
  assert.equal(cards[0].identityStatus,"needs_review");
});

test("modern Mega Evolution provider prefixes preserve the exact expansion, number and language", () => {
  for (const [name, set, providerSet, number] of [
    ["Team Rocket's Mimikyu", "Ascended Heroes", "ME: Ascended Heroes", "238/217"],
    ["Snover", "Mega Evolution", "ME01: Mega Evolution", "140/132"],
  ]) {
    const [local, total] = number.split("/");
    const card = { name, set: {name: providerSet}, number: local, total_set_number: total, language: "English" };
    const lookup = { name, set, number, language: "en" };
    assert.equal(matchesPkmnPricesIdentity(card, lookup), true);
    assert.equal(matchesPkmnPricesIdentity(card, {...lookup, set: "Prismatic Evolutions"}), false);
    assert.equal(matchesPkmnPricesIdentity(card, {...lookup, number: local + "/190"}), false);
    assert.equal(matchesPkmnPricesIdentity(card, {...lookup, language: "ja"}), false);
  }
});

test("population uses one card-wide request, isolates graders and editions, and preserves unreported and zero", async t => {
  const { fetchGradedPopulation } = await import("../lib/providers/pkmnprices.js");
  const { requestCreditBound } = await import("../lib/pkmnprices-requests.js");
  let reads = 0;
  const report = {card_id:123, variants:[
    {variant:"Holofoil", grades:{"10":9999}, graders:{PSA:{grades:{"10":81,"9":107,"8.5":0}},
      CGC:{grades:{"10":11},pristine:3,black_label:2}, BGS:{grades:{"9.5":21},pristine:4,black_label:0}}},
    {variant:"1st Edition Holofoil", graders:{PSA:{grades:{"10":7}}}}
  ]};
  t.mock.method(globalThis, "fetch", async input => {
    if (new URL(input).pathname.endsWith("/population")) {
      assert.equal(requestCreditBound(input), 1);
      reads++;
      return Response.json(report);
    }
    return Response.json({id:123,name:"Pikachu",set:{name:"Sample"},number:"1",total_set_number:"10",language:"English"});
  });
  const lookup = {pkmnpricesId:"123",name:"Pikachu",set:"Sample",number:"1/10",language:"en",edition:"unlimited",
    finish:"holofoil",variant:"Holofoil",promoType:"none",grader:"PSA",grade:"10",gradeQualifier:""};
  const get = changes => fetchGradedPopulation("test-key", {...lookup,...changes});
  const [psa,cgc] = await Promise.all([get({}),get({grader:"CGC",gradeQualifier:"Pristine"})]);
  assert.equal(psa.selectedCount,81);
  assert.deepEqual(psa.grades.map(row => row.label),["10","9","8.5"]);
  assert.equal(cgc.selectedCount,3);
  assert.equal((await get({grader:"CGC",gradeQualifier:null})).selectedCount,null);
  assert.equal((await get({grader:"CGC",gradeQualifier:""})).selectedCount,11);
  assert.equal((await get({grader:"BGS",gradeQualifier:"Black Label"})).selectedCount,0);
  assert.equal((await get({grade:"9.5"})).selectedCount,null);
  assert.equal((await get({gradeQualifier:"OC"})).selectedCount,null);
  assert.equal((await get({edition:"first_edition",variant:"1st Edition Holofoil"})).selectedCount,7);
  assert.equal(await get({finish:"reverse_holofoil"}),null);
  assert.equal(await get({variant:"Reverse Holofoil",finish:"reverse_holofoil"}),null);
  assert.equal(await get({grader:"TAG"}),null);
  assert.equal(reads,1);
});
test("slab reference prices require matching labels for the selected grade", () => {
  const context = { gradingCompany: "CGC", grade: "10", finish: "holofoil" };
  const base = { ...context, currency: "USD" };
  const quotes = [
    { ...base, amount: 6000 },
    { ...base, gradeQualifier: "", amount: 500 },
    { ...base, gradeQualifier: "Pristine", amount: 900 },
  ];
  const select = gradeQualifier => selectReferenceQuote(quotes, "Holofoil", "USD", { ...context, gradeQualifier });
  assert.equal(select(null), null);
  assert.equal(select("Black Label"), null);
  assert.equal(select("pristine").amount, 900);
  assert.equal(select("").amount, 500);
});

test("sales accepts Gold Star names and Black Label aliases, and requires an explicit tier for ambiguous 10s", async (t) => {
  const previous = process.env.PKMNPRICES_API_KEY;
  delete process.env.PKMNPRICES_API_KEY;
  t.after(() => {
    if (previous !== undefined) process.env.PKMNPRICES_API_KEY = previous;
  });
  const check = async (fields) => {
    const lookup = {clientId:"test",name:"Mudkip ☆",set:"Team Rocket Returns",number:"107/109",grader:"BGS",grade:"10",...fields};
    const response = {
      setHeader() {},
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; },
    };
    await salesHandler({method:"GET",query:{lookup:JSON.stringify(lookup)}}, response);
    return response;
  };
  for (const fields of [{gradeQualifier:"black_label"}, {name:"Rayquaza ★",gradeQualifier:""}, {grader:"PSA"}]) {
    const response = await check(fields);
    assert.equal(response.statusCode, 503);
    assert.equal(response.body.code, "provider_unconfigured");
  }
  for (const fields of [{}, {grader:"CGC"}, {gradeQualifier:null}, {gradeQualifier:"<script>"}, {name:"<img>", gradeQualifier:""}])
    assert.equal((await check(fields)).statusCode, 400);
});

test("seller language never replaces a Base Set card, version, or slab match", () => {
  const card = { id: 12933, name: "Blastoise", number: "002", total_set_number: "102",
    set: { name: "Base Set" }, rarity: "Holo Rare" };
  const lookup = { name: card.name, number: "2/102", set: "Base Set", language: "en",
    grader: "PSA", grade: "9", gradeQualifier: "", edition: "unlimited", variant: "Holofoil" };
  const accepted = title => {
    const sale = { title, printing: "Holofoil", currency: "USD", gradingCompany: "PSA",
      grade: "9", attribution: "exact", sourceUrl: "https://www.ebay.com/itm/123456789012" };
    return saleMatchesCanonicalIdentity(sale, card, lookup) && saleMatchesLookup(sale, lookup);
  };
  for (const title of [
    "Pokemon Cards PSA 9 MINT Blastoise Holo Base Set Unlimited 1999 WotC 2/102",
    "PSA 9 1999 Pokemon Blastoise Holo 2/102 Base Set Unlimited Vintage NO RESERVE",
    "Blastoise 002/102 PSA 9 Mint Base Set Holo *NEW CERT",
    "1999 Pokemon Game #2 Blastoise-Holo PSA MINT 9",
    "PSA 9 1999 Pokemon Game Base Set 2/102 Blastoise",
  ]) assert.ok(accepted(title), title);
  for (const title of [
    "2000 Pokemon Base Set 2 Blastoise PSA 9 WOTC #2",
    "1999-2000 Pokemon Game Blastoise 2/102 Base Set PSA 9 4th Print UK",
    "1999 Pokemon Game #2 Blastoise PSA 9 first ed",
    "1999 Pokemon Game #2 Blastoise PSA 9 shadowless",
    "1999 Pokemon Game #2 Blastoise PSA MINT 8",
    "1999 Pokemon Game #2 Blastoise PSA 9 CGC",
    "1999 Pokemon Game #2 Blastoise PSA 9 reverse holo",
    "1999 Pokemon Game #2 Blastoise PSA 9 JP",
    "Blastoise 002/102 Base Set 2 II Mint Swirl PSA 9",
    "1999 Pokemon Game Blastoise PSA 9 WOTC",
    "Blastoise EX XY Base Set 142/146 PSA 9",
    "Blastoise 2/102 PSA 9 Base Set WOTC No Stage",
    "Blastoise 2/102 PSA 9 Base Set WOTC lot",
  ]) assert.equal(accepted(title), false, title);
  assert.equal(saleMatchesCanonicalIdentity({ title: "Base Set Magneton PSA 9" },
    { ...card, name: "Magneton", number: "9" }, { ...lookup, name: "Magneton", number: "9/102" }), false);
});

test("printed set codes and label abbreviations are constrained by the resolved set", () => {
  const examples = [
    ["Charizard ex", "SV: Scarlet & Violet 151", "199/165", "Special Illustration Rare", "2023 POKEMON MEW EN-151 SPECIAL ILLUSTRATION RARE #199 CHARIZARD EX PSA 10", "MEW", "SSP"],
    ["Pikachu ex", "SV08: Surging Sparks", "238/191", "Special Illustration Rare", "2024 Pokemon SSP EN-Surging Sparks Pikachu ex SIR #238 PSA GEM MT 10", "SSP", "OBF"],
    ["Charizard", "Intense Fight in the Destroyed Sky", "092/092", "Ultra Rare", "2008 Pokemon Japanese Stormfront-1st Ed Charizard Holo #092 PSA 10", "Stormfront", "Evolutions"],
    ["Ninetales", "Dragon Frontiers", "8/101", "Holo Rare", "2006 Pokemon EX Dragon Frontiers #8 Ninetales-Holo PSA 9", "#8", "#9"],
    ["Sky's Rayquaza", "Movie Commemoration VS Pack: Sky-Splitting Deoxys", "003/019", "Common", "2004 Pokemon Japanese Movie Comm VS Pack Sky's Rayquaza #003 PSA 10", "#003", "#004"],
  ];
  for (const [name, set, number, rarity, title, word, wrong] of examples) {
    const [no, total] = number.split("/");
    const card = { name, set: { name: set }, number: no, total_set_number: total, rarity };
    const lookup = { name, set, number, language: title.includes("Japanese") ? "ja" : "en",
      edition: title.includes("1st") ? "first_edition" : "unlimited" };
    assert.ok(saleMatchesCanonicalIdentity({ title }, card, lookup), title);
    assert.equal(saleMatchesCanonicalIdentity({ title: title.replace(word, wrong) }, card, lookup), false, title);
  }
});

test("printed series survive zero padding, tags and subset fractions without cross-series matches", () => {
  const lookup = { name: "Flareon", set: "Brilliant Stars Trainer Gallery", number: "TG01/TG30", language: "en" };
  const card = { name: lookup.name, set: { name: lookup.set }, number: "TG1", total_set_number: "30", language: "English" };
  assert.equal(matchesPkmnPricesIdentity(card, lookup), true);
  assert.equal(matchesPkmnPricesIdentity({ ...card, total_set_number: "TG030" }, lookup), true);
  for (const wrong of [{ number: "1" }, { number: "GG01" }, { total_set_number: "GG30" }])
    assert.equal(matchesPkmnPricesIdentity({ ...card, ...wrong }, lookup), false);
  const matches = number => saleMatchesCanonicalIdentity({title: "Flareon Brilliant Stars " + number + " PSA 10"}, card, lookup);
  for (const good of ["TG01/TG30", "TG1/30", "#tg1", "TG01"]) assert.ok(matches(good), good);
  for (const bad of ["1/30", "#1", "#GG01", "#TG02", "TG01/GG30", "TG01/TG30 #GG01", "TG01/TG31"])
    assert.equal(matches(bad), false, bad);
  assert.equal(saleMatchesCanonicalIdentity({ title: "Flareon TG01/TG30" }, card, lookup), false);
  for (const [name, set, number, titleNumber] of [
    ["Grookey", "SWSH Black Star Promos", "SWSH001", "SWSH1"],
    ["Ninetales", "Aquapolis", "H19", "H019"],
    ["Pikachu", "Base Set", "12a", "012A"],
  ]) {
    const promo = {name, set:{name:set}, number};
    const matches = token => saleMatchesCanonicalIdentity({title: name + " " + set + " #" + token},
      promo, { name, set, number, language:"en" });
    assert.equal(matches(titleNumber), true, number);
    assert.equal(matches(titleNumber.replace(/[a-z]/gi, "")), false);
  }
});

test("grader, grade and finish stay exact across smaller grading services", () => {
  for (const [grader, grade, name, set, number, rarity, title, variant = "Holofoil", providerName = name] of [
    ["PGS", "9.5", "Lugia V", "SWSH12: Silver Tempest", "186/195", "Ultra Rare", "Pokemon PGS 9.5 Lugia V 186/195 Alternate Full Art Ultra Rare Silver Tempest EN", "Holofoil", "Lugia V (Alternate Full Art)"],
    ["ACE", "10", "Venusaur ex", "SV: Scarlet & Violet 151", "198/165", "Special Illustration Rare", "ACE 10 Venusaur ex 198/165 SV 151 English Pokemon Card"],
    ["KSA", "8", "Ninetales", "Dragon Frontiers", "8/101", "Holo Rare", "2006 Pokemon EX Dragon Frontiers #8 Ninetales Reverse Holo KSA 8 NMM", "Reverse Holofoil", "Ninetales (Delta Species)"],
    ["TAG", "10", "Giratina V", "SWSH11: Lost Origin", "186/196", "Ultra Rare", "TAG 10 GIRATINA V 186/196 LOST ORIGIN POKEMON", "Holofoil", "Giratina V (Alternate Full Art)"],
    ["SGC", "7.5", "Blastoise", "Base Set", "2/102", "Holo Rare", "Blastoise 2/102 Base Set Holo SGC7.5"],
    ["DSG", "6", "Blastoise", "Base Set", "2/102", "Holo Rare", "1999 Pokémon Base BLASTOISE #2/102 Holo DSG 6 EX/NM"],
    ["GSG", "2", "Blastoise", "Base Set", "2/102", "Holo Rare", "BLASTOISE POKEMON BASE SET HOLO ENG 2/102 1999 GSG 2"],
  ]) {
    const card = { name: providerName, set: { name: set }, number: number.split("/")[0], total_set_number: number.split("/")[1], rarity };
    const lookup = { grader, grade, name, set, number, language:"en", variant, gradeQualifier:"" };
    const sale = normalizePkmnPricesSale({ title, price:15, sold_at:"2026-11-01", currency:"USD",
      listing_url:"https://www.ebay.com/itm/123456789010", attribution:"exact", variant, grader, grade });
    assert.ok(saleMatchesLookup(sale, lookup), title);
    assert.ok(saleMatchesCanonicalIdentity(sale, card, lookup), title);
    assert.equal(saleMatchesLookup(sale, { ...lookup, grade:"1" }), false);
    assert.equal(saleMatchesLookup({ ...sale, title:title + " PSA" }, lookup), false);
    assert.equal(saleMatchesLookup({ ...sale, grade:null, gradingCompany:null }, { ...lookup, grader:"", grade:"" }), false);
  }
});

test("raw ACE SPEC and TAG TEAM cards are not treated as a grader, and Spanish sales require a matching language", () => {
  const lookup = { name:"Prime Catcher", set:"Temporal Forces", number:"157/162", language:"en", variant:"Holofoil" };
  const raw = normalizePkmnPricesSale({ title:"Prime Catcher ACE SPEC 157/162 Temporal Forces", price:15,
    sold_at:"2026-11-01", currency:"USD", listing_url:"https://www.ebay.com/itm/123456789010",
    attribution:"exact", variant:lookup.variant, language:"English" });
  const card = { name:lookup.name, number:"157", total_set_number:"162", set:{ name:lookup.set }, rarity:"ACE SPEC Rare" };
  assert.ok(saleMatchesLookup(raw, lookup));
  assert.ok(saleMatchesCanonicalIdentity(raw, card, lookup));
  for (const word of ["ACE 8", "ACE8", "ACE Grading", "PGS", "SLABBED", "graded", "BGS", "TAG10"]) {
    assert.equal(saleMatchesLookup({ ...raw, title:raw.title+" "+word }, lookup), false, word);
  }
  const tagTeam = { ...raw, title:"Pikachu & Zekrom GX Tag Team 33/181 Team Up" };
  const context = { ...lookup, name:"Pikachu & Zekrom GX", number:"33/181", set:"Team Up" };
  assert.ok(saleMatchesLookup(tagTeam, context));
  assert.ok(saleMatchesCanonicalIdentity(tagTeam, { name:context.name, number:"33", total_set_number:"181", set:{ name:"Team Up" } }, context));
  const spanish = { ...raw, title:raw.title+" Español", language:"Spanish" };
  assert.ok(saleMatchesLookup(spanish, { ...lookup, language:"es" }));
  assert.ok(saleMatchesCanonicalIdentity(spanish, card, { ...lookup, language:"es" }));
  assert.equal(saleMatchesLookup(spanish, lookup), false);
  assert.equal(saleMatchesCanonicalIdentity(spanish, card, lookup), false);
});

test("post-grade descriptions and raw wear do not override the card, number, grade, or company", () => {
  const card = { name:"Blastoise", number:"2", set:{ name:"Base Set" }, total_set_number:"102", rarity:"Holo Rare" };
  const accepts = (title, grader = "", grade = "") => {
    const sale = { title, gradingCompany:grader, grade, currency:"USD", printing:"Holofoil",
      sourceUrl:"https://www.ebay.com/itm/123456789010", attribution:"exact" };
    const lookup = { name:card.name, number:"2/102", set:card.set.name, language:"en", variant:"Holofoil", edition:"unlimited",
      grader, grade, gradeQualifier:"" };
    return saleMatchesLookup(sale,lookup) && saleMatchesCanonicalIdentity(sale,card,lookup);
  };
  for (const condition of ["LP", "Heavily Played", "Moderately Played", "NM-/LP+ Condition", "HP / DMG", "VG/Excellent"])
    assert.ok(accepts("1999 Pokemon Blastoise Holo 2/102 Base Set " + condition), condition);
  assert.ok(accepts("1999 Pokemon Blastoise Holo 2/102 Base Set PSA 8.5 NM-MT+","PSA","8.5"));
  assert.ok(accepts("Graded Blastoise Holo 2/102 Base Set Beckett 8 NM-MT","BGS","8"));
  assert.ok(accepts("1999 Pokemon Blastoise Holo 2/102 Base Set PSA 5 EX","PSA","5"));
  assert.equal(accepts("1999 Blastoise EX Holo 2/102 Base Set PSA 5 EX","PSA","5"), false);
  assert.equal(accepts("1999 Blastoise Holo 2/102 Base Set Beckett 7 NM","BGS","8"), false);
  assert.equal(accepts("1999 Blastoise Holo 2/102 Base Set ACE Grading 8 NM","ACE","9"), false);
  assert.equal(accepts("1999 Blastoise Holo 2/102 Base Set Beckett 7 NM"), false);
  for (const extra of ["No Stage", "First Edition", "Reverse Holo", "Base Set 2", "2/130", "JP", "PSA 9", "graded", "reprint"])
    assert.equal(accepts("1999 Blastoise 2/102 Base Set LP " + extra), false, extra);
});

test("slab descriptions stay separate from the card name, grade, and number", () => {
  const card = {name:"Pikachu", number:"25", set:{name:"Base Set"}, total_set_number:"102"};
  for (const [label, grade] of [["POOR",1],["GOOD",2],["VG",3],["VG-EX",4],["EX",5],["EX-MT",6],["NM",7],["NM-MT",8],["MINT",9],["GEM MT",10]]) {
    const lookup = {name:card.name, set:"Base Set", number:"25/102", language:"en", variant:"Normal", grade:String(grade), grader:"PSA", gradeQualifier:""};
    const sale = normalizePkmnPricesSale({ title:"Pikachu Base Set #25 PSA " + label + " " + grade,
      price:15, sold_at:"2026-11-01", currency:"USD", listing_url:"https://www.ebay.com/itm/123456789010",
      attribution:"exact", variant:"Normal", grader:"PSA", grade:grade + ".0" });
    assert.equal(sale.grade,String(grade));
    assert.equal(saleMatchesLookup(sale,lookup),true,label);
    assert.equal(saleMatchesCanonicalIdentity(sale,card,lookup),true,label);
    assert.equal(saleMatchesLookup({...sale,grade:"9.5"},lookup),false);
    assert.equal(saleMatchesLookup({...sale,title:sale.title+" CGC 10"},lookup),false);
    assert.equal(saleMatchesCanonicalIdentity({...sale,title:sale.title.replace("#25 ","")},card,lookup),false);
    assert.equal(saleMatchesCanonicalIdentity(sale,card,{...lookup,name:"Pikachu ex"}),false);
  }
});
