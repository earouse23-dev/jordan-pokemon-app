import test from "node:test";
import assert from "node:assert/strict";
import { toMinorUnits, positionPerformance } from "../lib/portfolio.js";
import { chartSaleRows, exactSoldValuation, mergeExactSaleHistory } from "../lib/pricing.js";

const now = Date.parse("2026-09-24T12:00:00Z");
const context = {
  canonicalId: "canonical-pikachu-025",
  identityStatus: "exact",
  name: "Pikachu",
  set: "Synthetic Violet",
  number: "025/100",
  language: "en",
  variant: "Holofoil",
  finish: "holofoil",
  edition: "unlimited",
  promoType: "none",
  grader: "PSA",
  grade: "10",
  qualifier: "",
  currency: "USD",
};
const validatedContext = {
  ...context,
  clientId: context.canonicalId,
  gradeQualifier: "",
  providerCardId: "10195",
  canonicalValidated: true,
  completedSaleValidated: true,
};
const sale = (id, amount, soldAt = "2026-09-20", extra = {}) => ({
  provider: "pkmnprices",
  providerSaleId: String(id),
  source: "ebay",
  sourceUrl: `https://www.ebay.com/itm/${id}`,
  title: "Pikachu Synthetic Violet 025/100 Holofoil PSA 10",
  attribution: "exact",
  gradingCompany: "PSA",
  grade: "10",
  gradeQualifier: null,
  printing: "Holofoil",
  language: "English",
  currency: "USD",
  amount,
  soldAt,
  ingestedAt: "2026-09-23T00:00:00Z",
  ...extra,
});
const options = { now, validatedContext, retrievedAt: "2026-09-24T00:00:00Z" };
const evaluate = (rows, extra = {}) =>
  exactSoldValuation(rows, context, { ...options, ...extra });

test("refreshes keep verified older transactions but honor revisions, withdrawals and transaction aliases", () => {
  const previous = { ...options, salesStatus: "live", sales: [
    sale(1001, 100), sale(1002, 110), sale(1003, 120), sale(1004, 125),
    sale(1005, 200, "2026-09-19", { gradeQualifier: "OC" }),
  ] };
  const latest = { ...options, salesStatus: "live", retrievedAt: "2026-09-24T11:00:00Z",
    sales: [sale(1001, 108), sale(2003, 119, "2026-09-20", { sourceUrl: "https://ebay.com/itm/1003" })],
    correctedSaleIds: ["1004"], correctionsThrough: "2026-09-24T10:00:00Z" };
  const result = mergeExactSaleHistory(previous, latest, context);
  assert.deepEqual(result.sales.map(s => s.amount), [108, 119, 110]);
  assert.deepEqual(previous.sales.map(s => s.amount), [100, 110, 120, 125, 200]);
  assert.deepEqual(mergeExactSaleHistory(previous, { ...latest, sales: [] }, context).sales.map(s => s.amount),
    [100, 110, 120]);
  assert.deepEqual(mergeExactSaleHistory(result, latest, context).sales, result.sales);
});

test("full histories cannot migrate to a different label, printing, grade, provider product or unverified quote", () => {
  const previous = { ...options, salesStatus: "live", sales: [sale(1001, 100)] };
  const next = { ...options, salesStatus: "live", retrievedAt: "2026-09-24T11:00:00Z", sales: [sale(1002, 140)] };
  for (const field of [{providerCardId:"11095"}, {edition:"first_edition"}, {gradeQualifier:"OC"},
    {grade:"9"}, {grader:"CGC"}, {language:"ja"}, {completedSaleValidated:false}]) {
    const different = { validatedContext: { ...validatedContext, ...field } };
    assert.equal(mergeExactSaleHistory({ ...previous, ...different }, next, context), next);
    const incoming = { ...next, ...different };
    assert.equal(mergeExactSaleHistory(previous, incoming, context), incoming);
  }
  for (const change of [{summaryOnly:true}, {salesStatus:"error"}, {retrievedAt:"2026-09-23T10:00:00Z"}]) {
    const incoming = { ...next, ...change };
    assert.equal(mergeExactSaleHistory(previous, incoming, context), incoming);
  }
});

test("stored evidence without a confirmed context label never counts as standard", () => {
  for (const gradeQualifier of [undefined, null]) {
    const result = evaluate([sale(1001, 100)], { validatedContext: { ...validatedContext, gradeQualifier } });
    assert.equal(result.status, "unresolved_context");
    assert.equal(result.estimate, null);
  }
});

test("frozen odd/even medians and sparse threshold keep source amounts intact", () => {
  const rows = [
    sale(1001, 100),
    sale(1002, 120, "2026-09-18"),
    sale(1003, 140, "2026-09-15"),
    sale(1004, 160, "2026-09-10"),
  ];
  for (const count of [0, 1, 2]) {
    const result = evaluate(rows.slice(0, count));
    assert.equal(result.estimate, null);
    assert.equal(result.distinctSaleCount, count);
    assert.equal(result.confidence.level, "insufficient");
  }
  assert.equal(evaluate(rows.slice(0, 3)).estimate, 120);
  const even = evaluate(rows);
  assert.equal(even.estimate, 130);
  assert.deepEqual([even.rangeLow, even.rangeHigh], [100, 160]);
  assert.deepEqual(even.contributingEvidenceIds, [
    "ebay:1001",
    "ebay:1002",
    "ebay:1003",
    "ebay:1004",
  ]);
  assert.equal(rows[0].amount, 100);
});

test("exact printing, grade, label, language and currency are independent pools", () => {
  const base = [sale(1001, 100), sale(1002, 120), sale(1003, 140)];
  const wrong = [
    sale(2001, 900, "2026-09-20", { gradingCompany: "BGS" }),
    sale(2002, 800, "2026-09-20", { gradingCompany: "BGS", grade: "9.5" }),
    sale(2003, 1100, "2026-09-20", {
      gradingCompany: "BGS",
      gradeQualifier: "Black Label",
    }),
    sale(2004, 70, "2026-09-20", { grade: "9" }),
    sale(2005, 200, "2026-09-20", { language: "Japanese" }),
    sale(2006, 300, "2026-09-20", { printing: "Reverse Holofoil" }),
    sale(2007, 400, "2026-09-20", { printing: "1st Edition Holofoil" }),
    sale(2008, 500, "2026-09-20", { attribution: "shared" }),
    sale(2009, 90, "2026-09-20", { currency: "EUR" }),
  ];
  const result = evaluate([...base, ...wrong]);
  assert.equal(result.estimate, 120);
  assert.equal(result.distinctSaleCount, 3);
  assert.equal(result.excluded.length, wrong.length);
  assert.equal(
    result.excluded.find((row) => row.id === "pkmnprices:2009")?.reason,
    "currency_mismatch",
  );
  const eur = exactSoldValuation(
    [
      sale(3001, 90, "2026-09-20", { currency: "EUR" }),
      sale(3002, 110, "2026-09-20", { currency: "EUR" }),
      sale(3003, 130, "2026-09-20", { currency: "EUR" }),
    ],
    { ...context, currency: "EUR" },
    { ...options, validatedContext: { ...validatedContext, currency: "EUR" } },
  );
  assert.equal(eur.estimate, 110);
  assert.equal(eur.currency, "EUR");
  assert.equal(
    exactSoldValuation(base, { ...context, edition: "unknown" }, options)
      .status,
    "unresolved_context",
  );
  assert.equal(evaluate(base, { validatedContext: null }).estimate, null);
  assert.equal(
    evaluate(base, {
      validatedContext: { ...validatedContext, clientId: "another-printing" },
    }).status,
    "unresolved_context",
  );
  const firstEditionContext = {
    ...context,
    variant: "1st Edition Holofoil",
    edition: "first",
  };
  const firstEditionEnvelope = {
    ...validatedContext,
    variant: firstEditionContext.variant,
    edition: "first",
  };
  assert.equal(
    exactSoldValuation(
      [
        sale(3101, 100, "2026-09-20", { printing: "firsteditionholofoil" }),
        sale(3102, 120, "2026-09-20", { printing: "1st Edition Holofoil" }),
        sale(3103, 140, "2026-09-20", { printing: "1st Edition Holofoil" }),
      ],
      firstEditionContext,
      { ...options, validatedContext: firstEditionEnvelope },
    ).estimate,
    120,
  );
  const bgsContext = { ...context, grader: "BGS", grade: "9.5", qualifier: "" };
  const bgsEnvelope = { ...validatedContext, grader: "BGS", grade: "9.5" };
  assert.equal(
    exactSoldValuation(
      [
        sale(3201, 200, "2026-09-20", { gradingCompany: "BGS", grade: "9.5" }),
        sale(3202, 220, "2026-09-20", { gradingCompany: "BGS", grade: "9.5" }),
        sale(3203, 240, "2026-09-20", { gradingCompany: "BGS", grade: "9.5" }),
      ],
      bgsContext,
      { ...options, validatedContext: bgsEnvelope },
    ).estimate,
    220,
  );
  const blackContext = { ...context, grader: "BGS", qualifier: "Black Label" };
  const blackEnvelope = {
    ...validatedContext,
    grader: "BGS",
    gradeQualifier: "Black Label",
  };
  assert.equal(
    exactSoldValuation(
      [
        sale(3301, 1000, "2026-09-20", {
          gradingCompany: "BGS",
          gradeQualifier: "Black Label",
        }),
        sale(3302, 1100, "2026-09-20", {
          gradingCompany: "BGS",
          gradeQualifier: "Black Label",
        }),
        sale(3303, 1200, "2026-09-20", {
          gradingCompany: "BGS",
          gradeQualifier: "Black Label",
        }),
      ],
      blackContext,
      { ...options, validatedContext: blackEnvelope },
    ).estimate,
    1100,
  );
});

test("one marketplace transaction deduplicates aliases and adapters in any order", () => {
  const base = [sale(1001, 100), sale(1002, 120), sale(1003, 140)];
  assert.equal(
    evaluate([
      sale(1001, 100, "2026-09-20T23:00:00-05:00"),
      sale(1002, 120),
      sale(1003, 140),
    ]).estimate,
    120,
  );
  const alias = sale(1001, 100, "2026-09-20", {
    provider: "other-feed",
    providerSaleId: "alias",
    sourceUrl: "https://www.ebay.co.uk/itm/Pikachu-PSA-10/1001?track=1",
  });
  const rows = [...base, alias, sale(1004, 160)];
  const first = evaluate(rows);
  const reversed = evaluate([...rows].reverse());
  assert.equal(first.estimate, 130);
  assert.equal(first.distinctSaleCount, 4);
  assert.equal(first.sourceMarketCount, 1);
  assert.deepEqual(
    first.contributingEvidenceIds,
    reversed.contributingEvidenceIds,
  );
  assert.deepEqual(first.excluded, reversed.excluded);
  assert.equal(first.excluded[0].reason, "duplicate_transaction");
  assert.equal(first.confidence.level, "limited");
  const conflict = evaluate([...base, sale(1001, 999)]);
  assert.equal(conflict.estimate, null);
  assert.equal(
    conflict.excluded.filter((row) => row.reason === "conflicting_duplicate")
      .length,
    2,
  );
});

test("outlier review, zero MAD and independent marketplaces are disclosed", () => {
  const rows = [90, 100, 110, 120, 1000].map((amount, index) =>
    sale(4001 + index, amount),
  );
  const result = evaluate(rows);
  assert.equal(result.medianBeforeOutliers, 110);
  assert.equal(result.medianAfterOutliers, 105);
  assert.equal(result.estimate, 105);
  assert.deepEqual([result.rangeLow, result.rangeHigh], [90, 120]);
  assert.equal(
    result.excluded.find((row) => row.id === "pkmnprices:4005")?.reason,
    "robust_price_outlier",
  );
  assert.equal(
    evaluate(
      [100, 100, 100, 100, 1000].map((amount, index) =>
        sale(5001 + index, amount),
      ),
    ).estimate,
    100,
  );
  const independent = [100, 101, 102, 103, 104, 105, 106].map(
    (amount, index) =>
      index === 6
        ? sale(6007, amount, "2026-09-20", {
            source: "cardmarket",
            marketplaceTransactionId: "sale-6007",
            sourceUrl: "https://www.cardmarket.com/sales/sale-6007",
          })
        : sale(6001 + index, amount),
  );
  assert.equal(evaluate(independent).confidence.level, "strong");
  assert.equal(
    evaluate(independent, { hasMore: true }).confidence.level,
    "limited",
  );
  assert.equal(evaluate(independent.slice(0, 5)).sourceMarketCount, 1);
  assert.equal(evaluate(independent.slice(0, 5)).confidence.level, "limited");
});

test("sold-date freshness, provenance and provider errors remain distinct", () => {
  const old = [
    sale(7001, 100, "2026-08-20"),
    sale(7002, 120, "2026-08-19"),
    sale(7003, 140, "2026-08-18"),
  ];
  assert.equal(evaluate(old).estimate, 120);
  assert.equal(evaluate(old).status, "stale");
  assert.equal(
    evaluate(old, { retrievedAt: "2026-09-24T11:59:00Z" }).status,
    "stale",
  );
  const beyond = [
    sale(7101, 100, "2026-06-01"),
    sale(7102, 120, "2026-06-02"),
    sale(7103, 140, "2026-06-03"),
  ];
  assert.equal(evaluate(beyond).estimate, null);
  assert.ok(
    evaluate(beyond).excluded.every(
      (row) => row.reason === "outside_90_day_window",
    ),
  );
  const base = [sale(1001, 100), sale(1002, 120), sale(1003, 140)];
  const invalid = [
    sale(8001, 10, "2026-09-25"),
    sale(8002, 10, "2026-02-30"),
    sale(8003, 0),
    sale(8004, 10, "2026-09-20", {
      sourceUrl: "https://www.ebay.com/sch/i.html?q=pikachu",
    }),
    sale(8005, 10, "2026-09-20", { evidenceKind: "asking_price" }),
    sale(8006, 10, "2026-09-20", { evidenceKind: "market_index" }),
  ];
  const result = evaluate([...base, ...invalid], {
    hasMore: true,
    providerStatus: "error",
  });
  assert.equal(result.estimate, 120);
  assert.equal(result.status, "refresh_failed");
  assert.equal(result.excluded.length, invalid.length);
  assert.ok(result.confidence.factors.includes("recent_sample_truncated"));
  assert.equal(result.newestSoldAt, "2026-09-20");
  assert.equal(result.newestRetrievedAt, options.retrievedAt);
});

for (const currency of ["USD", "EUR"])
  test(
    currency +
      " real cent prices produce a cent-safe median and purchase performance",
    () => {
      const amounts = [
        225, 215, 230.2, 219, 220.46, 220, 222.5, 260, 209.99, 190,
      ];
      const rows = amounts.map((amount, index) =>
        sale(9000 + index, amount, "2026-09-20", { currency }),
      );
      const result = exactSoldValuation(
        rows,
        { ...context, currency },
        { ...options, validatedContext: { ...validatedContext, currency } },
      );
      assert.equal(result.status, "ready");
      assert.equal(result.estimate, 220.23);
      assert.equal(toMinorUnits(result.estimate), 22023);
      assert.equal(
        positionPerformance({
          quantityOwned: 1,
          remainingCostBasisMinor: 20000,
          currentUnitPrice: result.estimate,
        }).unrealizedGainMinor,
        2023,
      );
      assert.deepEqual(
        rows.map((row) => row.amount),
        amounts,
      );
    },
  );

test("last eBay slab value accepts documented sold types, one comp and exact label tiers", async () => {
  const { latestEbaySoldValuation } = await import("../lib/pricing.js");
  for (const grader of ["PSA", "CGC", "BGS"])
    for (const saleType of ["auction", "fixed_price", "best_offer_accepted"]) {
      const ctx = {
        ...context,
        grader,
        grade: grader === "BGS" ? "9.5" : "10",
        qualifier: grader === "CGC" ? "Pristine" : "",
      };
      const opts = {
        ...options,
        validatedContext: {
          ...validatedContext,
          grader,
          grade: ctx.grade,
          gradeQualifier: ctx.qualifier,
        },
      };
      const row = sale(9901, 225, "2026-09-21", {
        gradingCompany: grader,
        grade: ctx.grade,
        gradeQualifier: ctx.qualifier,
        saleType,
      });
      const result = latestEbaySoldValuation([row], ctx, opts);
      assert.equal(result.status, "ready");
      assert.equal(result.estimate, 225);
      assert.equal(result.ruleVersion, "mica-last-ebay-sale-v1");
      assert.equal(
        latestEbaySoldValuation([{ ...row, grade: "9" }], ctx, opts).estimate,
        null,
      );
      assert.equal(
        latestEbaySoldValuation(
          [{ ...row, gradeQualifier: ctx.qualifier ? "" : "Black Label" }],
          ctx,
          opts,
        ).estimate,
        null,
      );
    }
  const rows = [
    sale(9901, 100, "2026-09-18", { saleType: "auction" }),
    sale(9902, 200, "2026-09-22", { saleType: "fixed_price" }),
    sale(9903, 150, "2026-09-20", { saleType: "best_offer_accepted" }),
  ];
  assert.equal(latestEbaySoldValuation(rows, context, options).estimate, 200);
  assert.equal(
    latestEbaySoldValuation(rows, context, options).amountVerified,
    true,
  );
  const legacy = latestEbaySoldValuation(
    [{ ...rows[1], saleType: null }],
    context,
    options,
  );
  assert.equal(legacy.estimate, 200);
  assert.equal(legacy.amountVerified, false);
  assert.ok(
    legacy.confidence.factors.includes("provider_reported_amount_unverified"),
  );
  assert.equal(
    latestEbaySoldValuation(
      [{ ...rows[1], provider: "unknown", saleType: null }],
      context,
      options,
    ).estimate,
    null,
  );
  assert.equal(exactSoldValuation(rows, context, options).estimate, 150); // Historical median contract remains intact.
  for (const extra of [
    { saleType: "active" },
    { attribution: "shared" },
    { printing: "Reverse Holofoil" },
    { soldAt: "2026-09-25" },
    { sourceUrl: "https://evil.invalid/itm/9902" },
    { currency: "EUR" },
  ]) {
    assert.equal(
      latestEbaySoldValuation([{ ...rows[1], ...extra }], context, options)
        .estimate,
      null,
    );
  }
  assert.equal(
    latestEbaySoldValuation(rows, { ...context, edition: "unknown" }, options)
      .estimate,
    null,
  );
  assert.equal(
    latestEbaySoldValuation(
      [sale(9904, 90, "2026-08-01", { saleType: "auction" })],
      context,
      options,
    ).status,
    "stale",
  );
});

test("last eBay sale retains an older exact comp as stale evidence while the median live window stays bounded", async () => {
  const { latestEbaySoldValuation } = await import("../lib/pricing.js");
  const old = sale(9910, 90, "2025-12-01", { saleType: "auction" });
  assert.equal(evaluate([old]).estimate, null);
  const result = latestEbaySoldValuation([old], context, options);
  assert.equal(result.estimate, 90);
  assert.equal(result.status, "stale");
  assert.equal(result.newestSoldAt, "2025-12-01");
  const { compactPortfolioView } = await import("../lib/portfolio-view.js");
  const compact = compactPortfolioView({pricing:[{uid:"slab",price:90,soldValuation:result,exactSaleEvidence:{sales:[old],...options}}]}).displayPricing[0];
  assert.equal(latestEbaySoldValuation(compact.exactSaleEvidence.sales,context,{...options,...compact.exactSaleEvidence}).estimate,90,"First-paint comp still passes exact context validation");
});

test("latest exact comp keeps a market move instead of reverting to an older median, and rejects another edition", async () => {
  const { latestEbaySoldValuation } = await import("../lib/pricing.js");
  const rows = [
    sale(9001, 1000, "2026-09-01"),
    sale(9002, 1020, "2026-09-02"),
    sale(9003, 990, "2026-09-03"),
    sale(9004, 5000, "2026-09-22", { printing: "Unlimited Holofoil" }),
    sale(9005, 9000, "2026-09-23", {
      printing: "1st Edition Holofoil",
      title: "1st Edition Pikachu Synthetic Violet 025/100 PSA 10",
    }),
  ];
  const result = latestEbaySoldValuation(rows, context, options);
  assert.equal(result.estimate, 5000);
  assert.equal(result.newestSoldAt, "2026-09-22");
});

test("same-time sales select the same observation for current value and chronological history", async () => {
  const { latestEbaySoldValuation } = await import("../lib/pricing.js");
  const rows = [sale(6100, 130), sale(6101, 150), sale(6102, 170)];
  for (const input of [rows, [...rows].reverse()]) {
    const result = latestEbaySoldValuation(input, context, options);
    const history = result.evidence.filter((row) =>
      result.eligibleEvidenceIds.includes(row.transactionKey),
    );
    assert.equal(result.estimate, 130);
    assert.equal(history.at(-1).amount, result.estimate);
    const newer = latestEbaySoldValuation(
      [...input, sale(6103, 200, "2026-09-21")],
      context,
      options,
    );
    assert.equal(newer.estimate, 200);
  }
});

test("MICA Price needs recent exact transactions and breaks ties deterministically at seven sales", async () => {
  const { micaSlabPrice } = await import("../lib/pricing.js");
  const rows = Array.from({length: 8}, (_, index) => sale(5000 + index, 100 + index, "2026-09-20", { saleType: "auction" }));
  const rowsWithNoise = [...rows, rows[0], sale(5010, 5000, "2026-09-01", {saleType: "fixed_price"}),
    sale(5011, 9000), sale(5012, 10000, "2026-09-22", { grade: "9", saleType: "auction" })];
  const result = micaSlabPrice(rowsWithNoise, context, options);
  assert.equal(result.sales, 7);
  assert.deepEqual(result.supportingSales.map(row => row.amount), rows.slice(0, 7).map(row => row.amount));
  assert.ok(result.supportingSales.every(row => row.soldAt.startsWith("2026-09-20") && row.currency === "USD"));
  assert.equal(result.amount, 103);
  const newer = sale(5013, 174.44, "2026-09-21", {saleType: "auction"});
  const mean = micaSlabPrice([...rowsWithNoise, newer], context, options);
  assert.equal(mean.sales, 7);
  assert.equal(mean.amount, 112.78);
  assert.equal(mean.supportingSales[0].amount, 174.44);
  assert.deepEqual(result, micaSlabPrice(rowsWithNoise.reverse(), context, options));
  assert.equal(micaSlabPrice([rows[0], rows[0], rows[1]], context, options), null);
  assert.equal(micaSlabPrice(rows, context, { ...options, now: Date.parse("2026-11-05") }), null);
  assert.equal(micaSlabPrice(rows, { ...context, qualifier: "OC" }, options), null);
});

test("saved sales before the first provider page extend the chart without changing the latest quote", () => {
  const page = (retrievedAt, sales, correction = {}) => ({...options, salesStatus:"live", retrievedAt, sales, ...correction});
  const saved = saleEvidence => ({contextValidated:true, verifiedExactSold:true, saleEvidence});
  const oldest = saved(page("2023-06-02T00:00:00Z",[
    sale(1001, 80, "2022-03-05"), sale(1002, 120, "2023-02-01"),
    sale(1003, 122, "2023-02-03"), sale(1004, 123, "2023-02-04"),
    sale(1005, 121, "2023-02-04"), sale(1006, 124, "2023-03-01"),
    sale(1007, 300, "2023-02-04", {gradeQualifier:"OC"}),
  ]));
  const mid = saved(page("2024-01-01T00:00:00Z",[sale(1002, 115,"2023-02-01")],{
    correctedSaleIds:["1003"], correctionsThrough:"2023-12-29T00:00:00Z",
  }));
  const latest = page("2026-09-24T11:00:00Z",[
    sale(1004, 112), sale(3005, 150, "2023-02-04", {sourceUrl:"https://ebay.com/itm/1005"}),
  ],{correctedSaleIds:["1006"], correctionsThrough:"2026-09-24T10:00:00Z"});
  const original = structuredClone([oldest,mid,latest]);
  const chart = chartSaleRows(latest, [oldest,mid,oldest,saved(latest)], context);
  assert.deepEqual(chart.map(s=>s.amount),[112,150,115,80]);
  assert.deepEqual([oldest,mid,latest],original);
  assert.equal(chartSaleRows(latest, [], context),latest.sales);
  assert.equal(chartSaleRows(latest, [saved(latest)], context),latest.sales);
});

test("chart restoration rejects untrusted, stale-context and incomplete snapshots", () => {
  const current = { ...options, salesStatus:"live", sales:[sale(5123, 110)] };
  const page = { ...current, retrievedAt:"2024-06-01T00:00:00Z", sales:[sale(5422, 106, "2023-05-05")] };
  const point = {contextValidated:true, verifiedExactSold:true, saleEvidence:page};
  for (const change of [{contextValidated:false},{verifiedExactSold:false},{saleEvidence:null}])
    assert.equal(chartSaleRows(current,[{...point,...change}],context),current.sales);
  for (const patch of [
    {validatedContext:{ ...validatedContext, grade:"9" }},
    {validatedContext:{ ...validatedContext, gradeQualifier:"OC" }},
    {validatedContext:{ ...validatedContext, providerCardId:"111" }},
    {validatedContext:{ ...validatedContext, edition:"first_edition" }},
    {salesStatus:"error"}, {summaryOnly:true}, {quoteOnly:true}, {retrievedAt:"invalid"}
  ]) {
    assert.equal(chartSaleRows(current,[{...point,saleEvidence:{...page,...patch}}],context),current.sales);
    assert.equal(chartSaleRows({...current,...patch},[point],context),current.sales);
  }
  for (const later of ["2026-09-24T00:00:00Z","2026-09-25T00:00:00Z"])
    assert.equal(chartSaleRows(current,[{...point,saleEvidence:{...page,retrievedAt:later}}],context),current.sales);
});
