import test from "node:test";
import assert from "node:assert/strict";
import { AltProvider } from "../lib/providers/alt.js";
import { CardLadderProvider } from "../lib/providers/cardladder.js";
import {
  canonicalCardFingerprint,
  detectPriceAnomaly,
  gradedCopyContextKey,
  gradedCopyGroup,
  graderCertificationLookup,
  isCompatibleObservation,
  normalizeGrade,
  normalizeGrader,
  normalizeRawCondition,
  observationKey,
  selectValuation,
} from "../lib/domain.js";
import {
  acquisitionFromTotal,
  acquisitionTotal,
  allocateFifo,
  batchAcquisitionPlan,
  gradingEstimate,
  gradingDecision,
  gradingBatchPlan,
  tradeAnalysis,
  tradeSummary,
  salePlan,
  buyOfferPlan,
  listingReadiness,
  listingReviewItems,
  holdingDays,
  inventoryHealth,
  insuranceDocumentation,
  positionPerformance,
  portfolioReview,
  portfolioActions,
  purchaseEntryPoints,
  rebasePortfolioSnapshots,
  businessSummary,
  liquidationPlan,
  marketAdjustedPortfolioHistory,
  blendedPosition,
  targetAlertChanges,
  toMinorUnits,
  validateAcquisition,
  watchPerformance,
} from "../lib/portfolio.js";
import {
  bulkOrganizePositions,
  createPosition,
  createImportedPosition,
  createWatchlistEntry,
  deleteGradingOutcomeProof,
  deletePosition,
  hydratePosition,
  hydrateWatchlistEntry,
  loadCollectionPositionCount,
  loadCollectionSearchPage,
  loadRowsInChunks,
  loadRowsInPages,
  loadIdentityCorrections,
  loadPortfolioValuationHistory,
  recordGradingResult,
  recordGradingSubmission,
  recordPurchaseLot,
  recordPortfolioValuationSnapshot,
  recordSale,
  remapCollectionPosition,
  revertIdentityCorrection,
  saveDigitalGradeAssessment,
  splitCollectionPosition,
  updateGradingSubmission,
  updatePosition,
  uploadGradingOutcomeProof,
} from "../lib/supabase-data.js";

test("normalizes provider raw conditions while retaining the original label", () => {
  assert.deepEqual(normalizeRawCondition("NM"), {
    normalized: "near_mint",
    original: "NM",
  });
  assert.deepEqual(normalizeRawCondition("Lightly Played"), {
    normalized: "lightly_played",
    original: "Lightly Played",
  });
  assert.deepEqual(normalizeRawCondition("unknown"), {
    normalized: "unknown",
    original: "unknown",
  });
});

test("grader certification lookups use only official fixed destinations", () => {
  assert.deepEqual(graderCertificationLookup("PSA", " 12345678 "), {
    grader: "PSA",
    graderName: "PSA",
    certification: "12345678",
    lookupUrl: "https://www.psacard.com/cert/12345678",
    direct: true,
    supported: true,
    formatRecognized: true,
    expectedFormat: "numbers printed beneath the barcode",
  });
  assert.equal(
    graderCertificationLookup("CGC", "1234567890").lookupUrl,
    "https://www.cgccards.com/certlookup/1234567890/",
  );
  assert.equal(
    graderCertificationLookup("TAG", "t1234567").lookupUrl,
    "https://tagd.co/T1234567",
  );
  assert.deepEqual(graderCertificationLookup("SGC", "1234567-ABC"), {
    grader: "SGC",
    graderName: "SGC",
    certification: "1234567-ABC",
    lookupUrl: "https://www.gosgc.com/auth-code",
    direct: false,
    supported: true,
    formatRecognized: true,
    expectedFormat:
      "seven digits for black labels or all 11 characters for older labels",
  });
});

test("grader certification lookup never places unrecognized input in a URL", () => {
  const unsafe = graderCertificationLookup("PSA", '123\"><script>');
  assert.equal(unsafe.lookupUrl, "https://www.psacard.com/cert");
  assert.equal(unsafe.direct, false);
  assert.equal(unsafe.formatRecognized, false);
  assert.doesNotMatch(unsafe.lookupUrl, /script|123/);
  const unsupported = graderCertificationLookup("Other", "private-cert");
  assert.equal(unsupported.lookupUrl, null);
  assert.equal(unsupported.supported, false);
});

test("normalizes graders and decimal grades without merging distinct grades", () => {
  assert.equal(normalizeGrader("Beckett").normalized, "BGS");
  assert.equal(normalizeGrader("SGC").normalized, "SGC");
  assert.equal(normalizeGrader("TAG").normalized, "TAG");
  assert.equal(normalizeGrade("9.5"), "9.5");
  assert.equal(normalizeGrade("9"), "9");
  assert.equal(normalizeGrade("9.25"), null);
});

test("portfolio history separates market movement from purchases and sales", () => {
  const history = marketAdjustedPortfolioHistory(
    [
      {
        date: "2026-07-01",
        total: 1000,
        currency: "USD",
        pricedItems: 1,
        unpricedItems: 0,
        freshItems: 1,
      },
      {
        date: "2026-07-10",
        total: 1650,
        currency: "USD",
        pricedItems: 2,
        unpricedItems: 0,
        freshItems: 2,
      },
      {
        date: "2026-07-20",
        total: 1200,
        currency: "USD",
        pricedItems: 1,
        unpricedItems: 0,
        freshItems: 1,
      },
    ],
    [
      {
        type: "purchase",
        date: "2026-07-05",
        totalCost: 500,
        currency: "USD",
      },
      {
        type: "sale",
        date: "2026-07-15",
        netProceeds: 500,
        currency: "USD",
      },
    ],
  );
  assert.equal(history.status, "ready");
  assert.equal(history.latest.netContributionMinor, 0);
  assert.equal(history.latest.marketChangeMinor, 20000);
  assert.ok(history.latest.returnPercent > 15);
  assert.ok(history.latest.returnPercent < 16);
});

test("showcase history can reconcile its latest value without changing its shape", () => {
  const original = [
    { date: "2026-07-01", total: 6000, currency: "USD" },
    { date: "2026-06-01", total: 5000, currency: "USD" },
  ];
  const rebased = rebasePortfolioSnapshots(original, 6906.150000000001);

  assert.equal(rebased[0].total, 6906.15);
  assert.equal(rebased[1].total, 5755.13);
  assert.equal(original[0].total, 6000);
});

test("portfolio snapshot rebasing leaves unusable input untouched", () => {
  const rows = [{ date: "2026-07-01", total: 0, currency: "USD" }];
  assert.equal(rebasePortfolioSnapshots(rows, 100), rows);
  assert.equal(rebasePortfolioSnapshots(rows, null), rows);
});

test("position splits preserve portfolio history without creating cash flow", () => {
  const history = marketAdjustedPortfolioHistory(
    [
      {
        date: "2026-07-01",
        total: 1000,
        currency: "USD",
        pricedItems: 1,
        unpricedItems: 0,
        freshItems: 1,
      },
      {
        date: "2026-07-20",
        total: 1100,
        currency: "USD",
        pricedItems: 2,
        unpricedItems: 0,
        freshItems: 2,
      },
    ],
    [
      {
        type: "position_split",
        date: "2026-07-10",
        totalCost: 0,
        currency: "USD",
      },
    ],
  );
  assert.equal(history.status, "ready");
  assert.equal(history.latest.netContributionMinor, 0);
  assert.equal(history.latest.marketChangeMinor, 10000);
  assert.equal(history.latest.unknownFlow, false);
});

test("portfolio history withholds returns when coverage or cash flow is incomplete", () => {
  const history = marketAdjustedPortfolioHistory(
    [
      {
        date: "2026-07-01",
        total: 1000,
        currency: "USD",
        pricedItems: 1,
        unpricedItems: 0,
        freshItems: 1,
      },
      {
        date: "2026-07-20",
        total: 1400,
        currency: "USD",
        pricedItems: 1,
        unpricedItems: 1,
        freshItems: 1,
      },
    ],
    [
      {
        type: "purchase",
        date: "2026-07-10",
        totalCost: null,
        currency: "USD",
      },
    ],
  );
  assert.equal(history.status, "incomplete");
  assert.equal(history.latest.marketChangeMinor, null);
  assert.equal(history.latest.returnPercent, null);
});

test("portfolio chart stays cash-flow correct across the complete position lifecycle", () => {
  const readyCase = ({ start, end, transaction }) =>
    marketAdjustedPortfolioHistory(
      [
        {
          date: "2026-07-01",
          total: start,
          currency: "USD",
          pricedItems: 1,
          unpricedItems: 0,
          freshItems: 1,
        },
        {
          date: "2026-07-20",
          total: end,
          currency: "USD",
          pricedItems: end === 0 ? 0 : 1,
          unpricedItems: 0,
          freshItems: end === 0 ? 0 : 1,
        },
      ],
      [transaction],
    );

  const addedCard = readyCase({
    start: 1000,
    end: 1500,
    transaction: {
      type: "purchase",
      date: "2026-07-10",
      totalCost: 500,
      currency: "USD",
    },
  });
  assert.equal(addedCard.status, "ready");
  assert.equal(addedCard.latest.marketChangeMinor, 0);

  const additionalLot = readyCase({
    start: 1000,
    end: 1250,
    transaction: {
      type: "purchase",
      date: "2026-07-10",
      totalCost: 250,
      currency: "USD",
    },
  });
  assert.equal(additionalLot.latest.marketChangeMinor, 0);

  const partialSale = readyCase({
    start: 1000,
    end: 600,
    transaction: {
      type: "sale",
      date: "2026-07-10",
      netProceeds: 400,
      currency: "USD",
    },
  });
  assert.equal(partialSale.latest.marketChangeMinor, 0);

  const completeSale = readyCase({
    start: 1000,
    end: 0,
    transaction: {
      type: "sale",
      date: "2026-07-10",
      netProceeds: 1000,
      currency: "USD",
    },
  });
  assert.equal(completeSale.latest.marketChangeMinor, 0);

  const gradingReturn = readyCase({
    start: 1000,
    end: 1050,
    transaction: {
      type: "grading_return",
      date: "2026-07-10",
      totalCost: 50,
      currency: "USD",
    },
  });
  assert.equal(gradingReturn.latest.marketChangeMinor, 0);

  const incompletePricing = marketAdjustedPortfolioHistory(
    [
      {
        date: "2026-07-01",
        total: 1000,
        currency: "USD",
        pricedItems: 1,
        unpricedItems: 0,
        freshItems: 1,
      },
      {
        date: "2026-07-20",
        total: 1000,
        currency: "USD",
        pricedItems: 1,
        unpricedItems: 1,
        freshItems: 0,
      },
    ],
    [],
  );
  assert.equal(incompletePricing.status, "incomplete");
  assert.equal(incompletePricing.latest.marketChangeMinor, null);
  assert.equal(incompletePricing.latest.returnPercent, null);
});

test("digital grading confirmation uses one atomic owner-scoped RPC", async () => {
  let call;
  const client = {
    async rpc(name, input) {
      call = { name, input };
      return { data: "assessment-1", error: null };
    },
  };
  const result = await saveDigitalGradeAssessment(client, {
    collectionItemId: "position-1",
    predictedGrade: 8.5,
    predictedGradeLow: 8,
    predictedGradeHigh: 9,
    derivedRawCondition: "near_mint",
    subscores: { centering: 8.5 },
    defects: ["corner whitening"],
    confidence: 0.82,
    photoQuality: { usable: true },
    modelVersion: "gateway:model",
  });
  assert.equal(result, "assessment-1");
  assert.equal(call.name, "confirm_digital_grade_assessment");
  assert.deepEqual(call.input, {
    p_collection_item_id: "position-1",
    p_predicted_grade: 8.5,
    p_predicted_grade_low: 8,
    p_predicted_grade_high: 9,
    p_derived_raw_condition: "near_mint",
    p_subscores: { centering: 8.5 },
    p_defects: ["corner whitening"],
    p_confidence: 0.82,
    p_photo_quality: { usable: true },
    p_model_version: "gateway:model",
  });
});

test("additional purchases preserve unknown cost and date flags through the RPC", async () => {
  let call;
  const client = {
    async rpc(name, input) {
      call = { name, input };
      return { data: "purchase-1", error: null };
    },
  };
  const result = await recordPurchaseLot(client, {
    collectionItemId: "position-1",
    transactionDate: "2026-07-29",
    quantity: 2,
    unitPrice: 0,
    acquisitionMethod: "unknown",
    acquisitionCostKnown: false,
    acquisitionDateKnown: false,
    idempotencyKey: "stable-retry-key",
  });
  assert.equal(result, "purchase-1");
  assert.equal(call.name, "record_collection_purchase");
  assert.equal(call.input.p_cost_basis_known, false);
  assert.equal(call.input.p_acquisition_date_known, false);
  assert.equal(call.input.p_idempotency_key, "stable-retry-key");
});

test("batch raw intake validates every row without merging exact variants or costs", () => {
  const plan = batchAcquisitionPlan(
    [
      {
        id: "one",
        variant: "Holofoil",
        quantity: "2",
        totalAcquisitionCost: "10.01",
      },
      {
        id: "two",
        variant: "Reverse Holofoil",
        quantity: "1",
        totalAcquisitionCost: "4.25",
      },
    ],
    { rawCondition: "near_mint", transactionDate: "2026-07-20" },
    "2026-07-20",
  );
  assert.equal(plan.errors.length, 0);
  assert.equal(plan.ready.length, 2);
  assert.equal(plan.ready[0].variant, "Holofoil");
  assert.equal(plan.ready[0].totalMinor, 1001);
  assert.equal(plan.ready[1].variant, "Reverse Holofoil");
  assert.equal(plan.ready[1].totalMinor, 425);
  const invalid = batchAcquisitionPlan(
    [{ id: "bad", variant: "", quantity: "0", totalAcquisitionCost: "" }],
    { rawCondition: "near_mint", transactionDate: "2026-07-21" },
    "2026-07-20",
  );
  assert.equal(invalid.ready.length, 0);
  assert.ok(invalid.errors.length >= 1);
});

test("watchlist hydration preserves the exact raw or graded target context", () => {
  const watched = hydrateWatchlistEntry({
    id: "watch-1",
    card_id: null,
    provider_card_id: "sv3pt5-199",
    identity_snapshot: {
      providerCardId: "sv3pt5-199",
      name: "Charizard ex",
      set: "151",
      number: "199/165",
      variant: "Holofoil",
    },
    variant_key: "Holofoil",
    card_state: "graded",
    raw_condition: null,
    grader: "PSA",
    grade: 10,
    target_price: 250,
    starting_market_price: 275,
    currency: "USD",
    notes: "Wait for a clean copy",
    created_at: "2026-07-17T12:00:00Z",
    updated_at: "2026-07-17T12:00:00Z",
  });
  assert.equal(watched.id, "sv3pt5-199");
  assert.equal(watched.watchlistId, "watch-1");
  assert.equal(watched.collectibleId, null);
  assert.equal(watched.cardState, "graded");
  assert.equal(watched.gradingCompany, "PSA");
  assert.equal(watched.grade, "10");
  assert.equal(watched.targetPrice, 250);
  assert.equal(watched.currentPrice, null);
});

test("watchlist writes preserve a stable catalog variant UUID", async () => {
  const variantId = "12345678-1234-4234-8234-123456789abc";
  let inserted;
  const row = {
    id: "watch-identity",
    collectible_id: variantId,
    card_id: "card-id",
    provider_card_id: "base1-4",
    variant_key: "Holofoil",
    identity_snapshot: {
      providerCardId: "base1-4",
      name: "Charizard",
      variant: "Holofoil",
      variantId,
    },
    card_state: "raw",
    raw_condition: "near_mint",
    grader: null,
    grade: null,
    target_price: null,
    starting_market_price: null,
    currency: "USD",
  };
  const client = {
    from() {
      return {
        insert(value) {
          inserted = value;
          return {
            select() {
              return { single: async () => ({ data: row, error: null }) };
            },
          };
        },
      };
    },
  };
  const watched = await createWatchlistEntry(client, {
    userId: "owner-id",
    cardId: "card-id",
    identity: row.identity_snapshot,
    cardState: "raw",
    rawCondition: "near_mint",
  });
  assert.equal(inserted.variant_id, variantId);
  assert.equal(watched.collectibleId, variantId);
});

test("watchlist hydration preserves an exact sealed product target", () => {
  const watched = hydrateWatchlistEntry({
    id: "sealed-watch",
    card_id: null,
    provider_card_id: "sealed:5678",
    identity_snapshot: {
      providerCardId: "sealed:5678",
      name: "Crown Zenith Elite Trainer Box",
      set: "Crown Zenith",
      variant: "Sealed product",
      productType: "elite_trainer_box",
      externalIds: { pkmnpricesSealed: 5678 },
    },
    variant_key: "Sealed product",
    card_state: "sealed",
    raw_condition: null,
    grader: null,
    grade: null,
    target_price: 70,
    starting_market_price: 85,
    currency: "USD",
    created_at: "2026-07-20T12:00:00Z",
    updated_at: "2026-07-20T12:00:00Z",
  });
  assert.equal(watched.id, "sealed:5678");
  assert.equal(watched.cardState, "sealed");
  assert.equal(watched.condition, "Sealed");
  assert.equal(watched.productType, "elite_trainer_box");
  assert.deepEqual(watched.externalIds, { pkmnpricesSealed: 5678 });
});

test("position hydration attaches FIFO basis and realized gain to each sale", () => {
  const position = hydratePosition(
    {
      id: "position-1",
      identity_snapshot: { name: "Charizard" },
      card_state: "raw",
      raw_condition: "near_mint",
      quantity: 0,
      currency: "USD",
      tags: ["Favorites"],
    },
    [
      {
        id: "sale-1",
        transaction_type: "sale",
        transaction_date: "2026-07-01",
        quantity: 1,
        subtotal: 150,
        net_proceeds: 135,
        currency: "USD",
      },
    ],
    [],
    [
      {
        sale_transaction_id: "sale-1",
        allocated_cost: 80,
      },
    ],
  );
  assert.equal(position.transactions[0].allocatedCost, 80);
  assert.equal(position.transactions[0].realizedGain, 55);
  assert.deepEqual(position.tags, ["Favorites"]);
});

test("unknown imported basis and dates remain unknown through hydration and sales", () => {
  const position = hydratePosition(
    {
      id: "position-unknown",
      identity_snapshot: { name: "Diglett" },
      card_state: "raw",
      raw_condition: "lightly_played",
      quantity: 1,
      currency: "USD",
      tags: [],
    },
    [
      {
        id: "purchase-unknown",
        transaction_type: "purchase",
        transaction_date: "2026-07-20",
        quantity: 2,
        unit_price: 0,
        total_cost: 0,
        currency: "USD",
      },
      {
        id: "sale-unknown",
        transaction_type: "sale",
        transaction_date: "2026-07-21",
        quantity: 1,
        net_proceeds: 10,
        currency: "USD",
      },
    ],
    [
      {
        id: "lot-unknown",
        purchase_transaction_id: "purchase-unknown",
        acquired_at: "2026-07-20",
        acquired_at_known: false,
        quantity_acquired: 2,
        quantity_remaining: 1,
        total_cost: 0,
        remaining_cost: 0,
        cost_basis_known: false,
        currency: "USD",
      },
    ],
    [
      {
        sale_transaction_id: "sale-unknown",
        purchase_lot_id: "lot-unknown",
        allocated_cost: 0,
        cost_basis_known: false,
      },
    ],
  );
  assert.equal(position.costBasis, null);
  assert.equal(position.cost, null);
  assert.equal(position.purchaseDate, "");
  assert.equal(position.realizedGain, null);
  assert.equal(position.allocatedSoldCost, null);
  assert.equal(position.transactions[0].date, "");
  assert.equal(position.transactions[0].totalCost, null);
  assert.equal(position.transactions[1].realizedGain, null);
  assert.equal(position.lots[0].remainingCost, null);
  assert.equal(position.lots[0].costBasisKnown, false);
});

test("position hydration restores durable exact-series price history", () => {
  const position = hydratePosition(
    {
      id: "position-history",
      identity_snapshot: { name: "Charizard", variant: "Holofoil" },
      card_state: "graded",
      raw_condition: null,
      grader: "PSA",
      grade: 10,
      quantity: 1,
      currency: "USD",
      tags: [],
    },
    [],
    [],
    [],
    [
      {
        provider: "ebay",
        provider_variant_id: "4521:ebay:holo:PSA:10",
        currency: "USD",
        provider_condition: null,
        finish: "holofoil",
        grader: "PSA",
        grade: 10,
        grade_label: "10",
        amount: "1200.50",
        price_low: "1100",
        price_high: "1300",
        sales_count: 4,
        observed_at: "2026-07-01T00:00:00Z",
        granularity: "day",
        quality: { aggregator: "pkmnprices" },
      },
    ],
  );
  assert.deepEqual(position.priceHistory, [
    {
      provider: "ebay",
      providerVariantId: "4521:ebay:holo:PSA:10",
      currency: "USD",
      condition: null,
      finish: "holofoil",
      gradingCompany: "PSA",
      grade: "10",
      amount: 1200.5,
      low: 1100,
      high: 1300,
      saleCount: 4,
      recordedAt: "2026-07-01T00:00:00Z",
      granularity: "day",
      quality: { aggregator: "pkmnprices" },
    },
  ]);
});

test("sealed positions hydrate from the same private FIFO portfolio model", () => {
  const position = hydratePosition(
    {
      id: "sealed-position",
      identity_snapshot: {
        providerCardId: "sealed:5678",
        name: "Crown Zenith Elite Trainer Box",
        set: "Crown Zenith",
        variant: "Sealed product",
        productType: "elite_trainer_box",
        externalIds: { pkmnpricesSealed: 5678 },
      },
      card_state: "sealed",
      raw_condition: null,
      grader: null,
      grade: null,
      quantity: 2,
      currency: "USD",
      tags: [],
    },
    [],
    [
      {
        id: "sealed-lot",
        acquired_at: "2026-07-01",
        quantity_acquired: 2,
        quantity_remaining: 2,
        total_cost: 160,
        remaining_cost: 160,
        currency: "USD",
      },
    ],
    [],
  );
  assert.equal(position.id, "sealed:5678");
  assert.equal(position.cardState, "sealed");
  assert.equal(position.condition, "Sealed");
  assert.equal(position.productType, "elite_trainer_box");
  assert.equal(position.costBasis, 160);
});

test("manual account values never replace provider prices or purchase cost", () => {
  const position = hydratePosition(
    {
      id: "manual-position",
      identity_snapshot: {
        providerCardId: "card-1",
        name: "Umbreon VMAX",
        set: "Evolving Skies",
        variant: "Holofoil",
        showcasePrice: 1700,
      },
      card_state: "graded",
      raw_condition: null,
      grader: "PSA",
      grade: 10,
      quantity: 1,
      valuation_basis: "manual",
      manual_value: 2600,
      currency: "USD",
      tags: [],
    },
    [],
    [
      {
        id: "manual-lot",
        acquired_at: "2025-06-25",
        quantity_acquired: 1,
        quantity_remaining: 1,
        total_cost: 1500,
        remaining_cost: 1500,
        currency: "USD",
        market_unit_price_at_purchase: 1246,
        market_price_currency: "USD",
        market_price_provider: "tcgplayer via pkmnprices",
        market_price_observed_at: "2025-06-25T00:00:00Z",
      },
    ],
  );
  assert.equal("manualPrice" in position, false);
  assert.equal(position.price, null);
  assert.equal(position.pricingStatus, "loading");
  assert.equal(position.costBasis, 1500);
  assert.equal(position.purchaseDate, "2025-06-25");
  assert.equal(position.marketPriceAtPurchase, 1246);
  assert.equal(
    position.marketPriceAtPurchaseProvider,
    "tcgplayer via pkmnprices",
  );
});

test("position updates only send fields the user changed", async () => {
  let updated;
  let matchedId;
  const client = {
    from(table) {
      assert.equal(table, "collection_items");
      return {
        update(payload) {
          updated = payload;
          return {
            async eq(column, id) {
              assert.equal(column, "id");
              matchedId = id;
              return { error: null };
            },
          };
        },
      };
    },
  };
  await updatePosition(client, "position-1", { tags: ["Favorites"] });
  assert.deepEqual(updated, { tags: ["Favorites"] });
  assert.equal(matchedId, "position-1");
});

test("catalog correction uses one atomic owner-scoped remap RPC", async () => {
  let call;
  const client = {
    async rpc(name, input) {
      call = { name, input };
      return { data: "position-1", error: null };
    },
  };
  const identity = {
    providerCardId: "tcgdex:en:base1-4",
    name: "Charizard",
    set: "Base Set",
    number: "4/102",
    language: "en",
    variant: "1st Edition Holofoil",
    externalIds: { tcgdex: "base1-4" },
  };
  const result = await remapCollectionPosition(client, {
    collectionItemId: "position-1",
    identity,
  });
  assert.equal(result, "position-1");
  assert.deepEqual(call, {
    name: "remap_collection_position",
    input: {
      p_collection_item_id: "position-1",
      p_identity: identity,
      p_card_id: null,
      p_variant_id: null,
    },
  });
});

test("identity correction history is owner-scoped and reversal uses one RPC", async () => {
  let filter;
  let rpcCall;
  const history = [{ id: "correction-1", event_type: "correction" }];
  const client = {
    from(table) {
      assert.equal(table, "identity_corrections");
      return {
        select() {
          return {
            eq(column, value) {
              filter = { column, value };
              return {
                order: async () => ({ data: history, error: null }),
              };
            },
          };
        },
      };
    },
    async rpc(name, input) {
      rpcCall = { name, input };
      return { data: "position-1", error: null };
    },
  };
  assert.deepEqual(
    await loadIdentityCorrections(client, "position-1"),
    history,
  );
  assert.deepEqual(filter, {
    column: "collection_item_id",
    value: "position-1",
  });
  assert.equal(
    await revertIdentityCorrection(client, "correction-1"),
    "position-1",
  );
  assert.deepEqual(rpcCall, {
    name: "revert_collection_identity_correction",
    input: { p_correction_id: "correction-1" },
  });
});

test("recording a returned grade uses one atomic ledger RPC", async () => {
  let call;
  const client = {
    async rpc(name, input) {
      call = { name, input };
      return { data: "position-1", error: null };
    },
  };
  const result = await recordGradingResult(client, {
    collectionItemId: "position-1",
    transactionDate: "2026-07-20",
    grader: "PSA",
    grade: "10",
    totalGradingCost: 34.99,
    certificationNumber: "12345678",
    notes: "Value service",
    idempotencyKey: "grading-1",
  });
  assert.equal(result, "position-1");
  assert.deepEqual(call, {
    name: "record_grading_result",
    input: {
      p_collection_item_id: "position-1",
      p_transaction_date: "2026-07-20",
      p_grader: "PSA",
      p_grade: "10",
      p_total_grading_cost: 34.99,
      p_certification_number: "12345678",
      p_notes: "Value service",
      p_idempotency_key: "grading-1",
    },
  });
});

test("PSA return proof is hashed locally and uploaded to an owner path", async () => {
  const uploads = [];
  const client = {
    auth: {
      getUser: async () => ({ data: { user: { id: "owner-1" } }, error: null }),
    },
    storage: {
      from(bucket) {
        return {
          async upload(path, file, options) {
            uploads.push({ bucket, path, file, options });
            return { error: null };
          },
        };
      },
    },
  };
  const proof = new File(["official-return"], "return.pdf", {
    type: "application/pdf",
  });
  const result = await uploadGradingOutcomeProof(client, {
    scanSessionId: "scan-1",
    file: proof,
  });
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.path, `owner-1/scan-1/${result.sha256}.pdf`);
  assert.equal(uploads[0].bucket, "grading-outcome-proofs");
  assert.equal(uploads[0].options.upsert, false);
});

test("PSA proof cleanup is owner scoped and rejects a foreign storage path", async () => {
  const removals = [];
  const client = {
    auth: {
      getUser: async () => ({ data: { user: { id: "owner-1" } }, error: null }),
    },
    storage: {
      from(bucket) {
        return {
          async remove(paths) {
            removals.push({ bucket, paths });
            return { error: null };
          },
        };
      },
    },
  };
  await deleteGradingOutcomeProof(client, {
    scanSessionId: "scan-1",
    path: "owner-1/scan-1/proof.pdf",
  });
  assert.deepEqual(removals, [
    {
      bucket: "grading-outcome-proofs",
      paths: ["owner-1/scan-1/proof.pdf"],
    },
  ]);
  await assert.rejects(
    deleteGradingOutcomeProof(client, {
      scanSessionId: "scan-1",
      path: "another-owner/scan-1/proof.pdf",
    }),
    /Invalid private proof path/,
  );
});

test("separating copies uses one idempotent FIFO RPC", async () => {
  let call;
  const client = {
    async rpc(name, input) {
      call = { name, input };
      return { data: "position-2", error: null };
    },
  };
  const result = await splitCollectionPosition(client, {
    collectionItemId: "position-1",
    quantity: 2,
    lotOrder: "newest",
    idempotencyKey: "split-1",
  });
  assert.equal(result, "position-2");
  assert.deepEqual(call, {
    name: "split_collection_position",
    input: {
      p_collection_item_id: "position-1",
      p_quantity: 2,
      p_lot_order: "newest",
      p_idempotency_key: "split-1",
    },
  });
});

test("grading ledger details remain visible after hydration", () => {
  const position = hydratePosition(
    {
      id: "position-1",
      identity_snapshot: { name: "Pikachu", set: "Base", number: "58" },
      card_state: "graded",
      raw_condition: null,
      grader: "PSA",
      grade: 10,
      quantity: 1,
      currency: "USD",
      tags: [],
    },
    [
      {
        id: "grading-1",
        transaction_type: "grading_return",
        transaction_date: "2026-07-20",
        quantity: 1,
        unit_price: 0,
        subtotal: 0,
        tax: 0,
        shipping: 0,
        marketplace_fees: 0,
        grading_fees: 34.99,
        other_costs: 0,
        total_cost: 34.99,
        net_proceeds: null,
        currency: "USD",
        grading_company: "PSA",
        grade: 10,
        certification_number: "12345678",
        previous_raw_condition: "near_mint",
      },
    ],
  );
  assert.deepEqual(position.transactions[0], {
    id: "grading-1",
    type: "grading_return",
    date: "2026-07-20",
    quantity: 1,
    unitPrice: 0,
    subtotal: 0,
    tax: 0,
    shipping: 0,
    marketplaceFees: 0,
    gradingFees: 34.99,
    otherCosts: 0,
    totalCost: 34.99,
    netProceeds: null,
    allocatedCost: null,
    realizedGain: null,
    currency: "USD",
    marketplace: undefined,
    notes: undefined,
    gradingCompany: "PSA",
    grade: "10",
    certificationNumber: "12345678",
    previousRawCondition: "near_mint",
    costBasisKnown: true,
    acquisitionDateKnown: true,
    acquisitionMethod: null,
    acquisitionContext: {},
    marketUnitPriceAtPurchase: null,
    marketPriceProvider: "",
    marketPriceObservedAt: null,
  });
});

test("active grading submissions hydrate without changing raw card identity", () => {
  const position = hydratePosition(
    {
      id: "position-1",
      identity_snapshot: { name: "Pikachu", set: "Base", number: "58" },
      card_state: "raw",
      raw_condition: "near_mint",
      grader: null,
      grade: null,
      quantity: 2,
      currency: "USD",
      tags: [],
    },
    [],
    [],
    [],
    [],
    [
      {
        id: "submission-1",
        quantity: 2,
        grader: "PSA",
        submitted_at: "2026-07-18",
        expected_return_date: "2026-09-01",
        status: "received",
        status_updated_at: "2026-07-20",
        submission_reference: "PSA-123",
        estimated_total_cost: "49.99",
        notes: "Value tier",
        returned_at: null,
      },
    ],
  );
  assert.equal(position.cardState, "raw");
  assert.equal(position.gradingCompany, "");
  assert.equal(position.activeGradingSubmission.status, "received");
  assert.equal(position.activeGradingSubmission.estimatedTotalCost, 49.99);
  assert.equal(position.gradingSubmissions.length, 1);
});

test("submission create and status update use owner-scoped RPCs", async () => {
  const calls = [];
  const client = {
    async rpc(name, input) {
      calls.push({ name, input });
      return {
        data: name === "record_grading_submission" ? "sub-1" : "sub-1",
        error: null,
      };
    },
  };
  await recordGradingSubmission(client, {
    collectionItemId: "position-1",
    submittedAt: "2026-07-18",
    grader: "PSA",
    expectedReturnDate: "2026-09-01",
    submissionReference: "PSA-123",
    estimatedTotalCost: 49.99,
    notes: "Value tier",
    idempotencyKey: "submission-key",
  });
  await updateGradingSubmission(client, {
    submissionId: "sub-1",
    status: "received",
    statusUpdatedAt: "2026-07-20",
    expectedReturnDate: "2026-09-01",
    submissionReference: "PSA-123",
    notes: "Arrived",
  });
  assert.deepEqual(calls, [
    {
      name: "record_grading_submission",
      input: {
        p_collection_item_id: "position-1",
        p_submitted_at: "2026-07-18",
        p_grader: "PSA",
        p_expected_return_date: "2026-09-01",
        p_submission_reference: "PSA-123",
        p_estimated_total_cost: 49.99,
        p_notes: "Value tier",
        p_idempotency_key: "submission-key",
      },
    },
    {
      name: "update_grading_submission",
      input: {
        p_submission_id: "sub-1",
        p_status: "received",
        p_status_updated_at: "2026-07-20",
        p_expected_return_date: "2026-09-01",
        p_submission_reference: "PSA-123",
        p_notes: "Arrived",
      },
    },
  ]);
});

test("portfolio valuation history is normalized and recorded through its owner RPC", async () => {
  const calls = [];
  const rows = [
    {
      id: 2,
      total: "1250.50",
      currency: "USD",
      priced_items: 8,
      unpriced_items: 1,
      fresh_items: 8,
      snapshot_date: "2026-07-20",
      observed_at: "2026-07-20T12:00:00Z",
    },
    {
      id: 1,
      total: "1000.00",
      currency: "USD",
      priced_items: 7,
      unpriced_items: 0,
      fresh_items: 7,
      snapshot_date: "2026-07-19",
      observed_at: "2026-07-19T12:00:00Z",
    },
  ];
  const query = {
    select() {
      return this;
    },
    order() {
      return this;
    },
    async limit() {
      return { data: rows, error: null };
    },
  };
  const client = {
    from(table) {
      assert.equal(table, "valuation_snapshots");
      return query;
    },
    async rpc(name, input) {
      calls.push({ name, input });
      return { data: 2, error: null };
    },
  };
  const history = await loadPortfolioValuationHistory(client);
  await recordPortfolioValuationSnapshot(client, {
    total: 1250.5,
    currency: "USD",
    pricedItems: 8,
    unpricedItems: 1,
    freshItems: 8,
  });
  await deletePosition(client, "position-1");
  assert.equal(history[0].date, "2026-07-19");
  assert.equal(history[1].total, 1250.5);
  assert.deepEqual(calls[0], {
    name: "record_portfolio_valuation_snapshot",
    input: {
      p_total: 1250.5,
      p_currency: "USD",
      p_priced_items: 8,
      p_unpriced_items: 1,
      p_fresh_items: 8,
    },
  });
  assert.deepEqual(calls[1], {
    name: "delete_collection_position",
    input: { p_collection_item_id: "position-1" },
  });
});

test("CSV retries recover the existing owner-visible position after an idempotency conflict", async () => {
  const client = {
    async rpc() {
      return { data: null, error: { code: "23505", message: "duplicate key" } };
    },
    from(table) {
      assert.equal(table, "collection_transactions");
      return {
        select(columns) {
          assert.equal(columns, "collection_item_id");
          return this;
        },
        eq(column, value) {
          assert.equal(column, "idempotency_key");
          assert.equal(value, "mica-csv-v1-test");
          return this;
        },
        async maybeSingle() {
          return { data: { collection_item_id: "position-1" }, error: null };
        },
      };
    },
  };
  assert.deepEqual(
    await createImportedPosition(client, {
      identity: {},
      cardState: "raw",
      rawCondition: "near_mint",
      quantity: 1,
      unitPrice: 10,
      transactionDate: "2026-07-20",
      idempotencyKey: "mica-csv-v1-test",
    }),
    { id: "position-1", reused: true },
  );
});

test("bulk organization only calls the owner-scoped RPC with allowed fields", async () => {
  let called;
  const client = {
    async rpc(name, values) {
      called = { name, values };
      return {
        data: "operation-1",
        error: null,
      };
    },
  };
  const result = await bulkOrganizePositions(client, {
    ids: ["position-1", "position-2", "position-1"],
    labelMode: "add",
    label: "Trade binder",
    locationMode: "set",
    location: "Case A",
    status: "owned",
    quantity: 999,
  });
  assert.deepEqual(result, {
    operationId: "operation-1",
    updatedIds: ["position-1", "position-2"],
  });
  assert.deepEqual(called, {
    name: "bulk_organize_collection_items_v2",
    values: {
      p_ids: ["position-1", "position-2"],
      p_label: "Trade binder",
      p_label_mode: "add",
      p_location: "Case A",
      p_location_mode: "set",
      p_status: "owned",
      p_collection_id: null,
      p_collection_mode: "keep",
      p_custom_field_key: null,
      p_custom_field_value: null,
      p_custom_field_mode: "keep",
    },
  });
});

test("bulk organization rejects empty, oversized, and no-op requests", async () => {
  const client = {
    rpc: () => assert.fail("invalid requests must not reach Supabase"),
  };
  await assert.rejects(
    () => bulkOrganizePositions(client, { ids: [] }),
    /between 1 and 500/,
  );
  await assert.rejects(
    () => bulkOrganizePositions(client, { ids: ["position-1"] }),
    /at least one change/,
  );
  await assert.rejects(
    () =>
      bulkOrganizePositions(client, {
        ids: ["position-1"],
        labelMode: "add",
        label: "x".repeat(41),
      }),
    /40 characters/,
  );
});

test("large owned-row lookups use bounded filters and preserve every result", async () => {
  const calls = [];
  const client = {
    from(table) {
      const builder = {
        rows: [],
        select(columns) {
          assert.equal(table, "purchase_lots");
          assert.equal(columns, "*");
          return this;
        },
        in(key, ids) {
          assert.equal(key, "collection_item_id");
          assert.ok(ids.length <= 100);
          calls.push([...ids]);
          this.rows = ids.map((id) => ({ collection_item_id: id }));
          return this;
        },
        order(column) {
          assert.ok(["acquired_at", "id"].includes(column));
          return this;
        },
        async range(from, to) {
          return { data: this.rows.slice(from, to + 1), error: null };
        },
      };
      return builder;
    },
  };
  const ids = Array.from({ length: 450 }, (_, index) => `position-${index}`);
  const rows = await loadRowsInChunks(client, {
    table: "purchase_lots",
    key: "collection_item_id",
    ids,
    order: "acquired_at",
  });
  assert.equal(calls.length, 5);
  assert.equal(rows.length, 450);
  assert.equal(new Set(rows.map((row) => row.collection_item_id)).size, 450);
});

test("large portfolios page past the API row limit with stable ordering", async () => {
  const ranges = [];
  const allRows = Array.from({ length: 2050 }, (_, index) => ({ id: index }));
  const client = {
    from(table) {
      assert.equal(table, "collection_items");
      return {
        select() {
          return this;
        },
        order(column, options) {
          assert.ok(["created_at", "id"].includes(column));
          assert.equal(options.ascending, false);
          return this;
        },
        async range(from, to) {
          ranges.push([from, to]);
          return { data: allRows.slice(from, to + 1), error: null };
        },
      };
    },
  };
  const rows = await loadRowsInPages(client, {
    table: "collection_items",
    order: "created_at",
    secondaryOrder: "id",
    ascending: false,
  });
  assert.equal(rows.length, 2050);
  assert.deepEqual(ranges, [
    [0, 999],
    [1000, 1999],
    [2000, 2999],
  ]);
});

test("related history pages preserve more than 1,000 rows without oversized UUID filters", async () => {
  const ids = Array.from(
      { length: 101 },
      (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`,
    ),
    calls = [];
  const all = ids.flatMap((owner, i) =>
    Array.from({ length: 11 }, (_, j) => ({
      id: i * 11 + j,
      collection_item_id: owner,
    })),
  );
  const client = {
    from() {
      let selected;
      return {
        select() {
          return this;
        },
        order() {
          return this;
        },
        contains(column, value) {
          assert.equal(column, "quality");
          assert.deepEqual(value, { producer: "exact" });
          return this;
        },
        in(_column, values) {
          assert(values.length <= 100);
          selected = new Set(values);
          return this;
        },
        async range(from, to) {
          calls.push([selected.size, from, to]);
          return {
            data: all
              .filter((row) => selected.has(row.collection_item_id))
              .slice(from, to + 1),
            error: null,
          };
        },
      };
    },
  };
  const rows = await loadRowsInChunks(client, {
    table: "position_price_observations",
    key: "collection_item_id",
    ids,
    chunkSize: 500,
    order: "observed_at",
    contains: { column: "quality", value: { producer: "exact" } },
  });
  assert.equal(rows.length, 1111);
  assert.equal(new Set(rows.map((row) => row.id)).size, 1111);
  assert(calls.some(([size, start]) => size === 100 && start === 1000));
});

test("server collection pages hydrate only returned positions and retain the cursor", async () => {
  const rpcCalls = [];
  const relatedTables = [];
  const positionRow = {
    id: "11111111-1111-4111-8111-111111111111",
    identity_snapshot: { name: "Pikachu", language: "ja" },
    card_state: "raw",
    raw_condition: "near_mint",
    quantity: 1,
    status: "owned",
    currency: "USD",
    custom_fields: {},
    tags: [],
  };
  const client = {
    async rpc(name, values) {
      rpcCalls.push([name, values]);
      if (name === "get_portfolio_price_history")
        assert.fail("a bounded page must not load whole-portfolio history");
      assert.equal(name, "search_collection_positions");
      return {
        data: Array.from({ length: 100 }, (_, index) => ({
          position_row: {
            ...positionRow,
            id: `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
            identity_snapshot: { name: `Card ${index}`, language: "ja" },
          },
          total_count: 250,
          sort_value: `card ${String(index).padStart(3, "0")}`,
        })),
        error: null,
      };
    },
    from(table) {
      relatedTables.push(table);
      return {
        select() {
          return this;
        },
        in(_key, ids) {
          assert.ok(ids.length <= 200);
          return this;
        },
        order() {
          return this;
        },
        async range() {
          return { data: [], error: null };
        },
      };
    },
  };
  const result = await loadCollectionSearchPage(client, {
    query: "pikachu",
    filters: { language: "ja" },
    sort: "name",
    limit: 100,
  });
  assert.equal(result.positions.length, 100);
  assert.equal(result.positions[0].name, "Card 0");
  assert.equal(result.positions[0].costBasis, null);
  assert.equal(result.totalCount, 250);
  assert.deepEqual(result.nextCursor, {
    value: "card 099",
    id: "11111111-1111-4111-8111-000000000099",
  });
  assert.deepEqual(rpcCalls, [
    [
      "search_collection_positions",
      {
        p_query: "pikachu",
        p_filters: { language: "ja" },
        p_sort: "name",
        p_limit: 100,
        p_after_value: null,
        p_after_id: null,
      },
    ],
  ]);
  assert.deepEqual(
    new Set(relatedTables),
    new Set([
      "collection_transactions",
      "purchase_lots",
      "grading_submissions",
      "digital_grade_assessments",
      "grading_predictions",
      "grading_lifecycle_events",
    ]),
  );
});

test("owned portfolio pages add an explicit owner filter as defense in depth", async () => {
  const filters = [];
  const client = {
    from(table) {
      assert.equal(table, "collection_items");
      return {
        select() {
          return this;
        },
        order() {
          return this;
        },
        eq(column, value) {
          filters.push([column, value]);
          return this;
        },
        async range() {
          return { data: [], error: null };
        },
      };
    },
  };
  await loadRowsInPages(client, {
    table: "collection_items",
    equals: { user_id: "owner-1" },
  });
  assert.deepEqual(filters, [["user_id", "owner-1"]]);
});

test("large-inventory selection counts historical positions with an owner filter", async () => {
  const filters = [];
  const client = {
    from(table) {
      assert.equal(table, "collection_items");
      return {
        select(columns, options) {
          assert.equal(columns, "id");
          assert.deepEqual(options, { count: "exact", head: true });
          return this;
        },
        async eq(column, value) {
          filters.push([column, value]);
          return { count: 10_501, error: null };
        },
      };
    },
  };
  assert.equal(await loadCollectionPositionCount(client, "owner-1"), 10_501);
  assert.deepEqual(filters, [["user_id", "owner-1"]]);
});

test("seller listing fields hydrate and update without leaking into unrelated writes", async () => {
  const position = hydratePosition({
    id: "listing-1",
    identity_snapshot: { name: "Pikachu" },
    card_state: "raw",
    raw_condition: "near_mint",
    quantity: 1,
    status: "listed",
    asking_price: "125.50",
    listing_venue: "Card show",
    listed_at: "2026-07-18",
    price_reviewed_at: "2026-07-20",
    currency: "USD",
  });
  assert.equal(position.askingPrice, 125.5);
  assert.equal(position.listingVenue, "Card show");
  assert.equal(position.listedAt, "2026-07-18");
  assert.equal(position.priceReviewedAt, "2026-07-20");

  let updated;
  const client = {
    from() {
      return {
        update(payload) {
          updated = payload;
          return {
            async eq() {
              return { error: null };
            },
          };
        },
      };
    },
  };
  await updatePosition(client, "listing-1", {
    status: "listed",
    askingPrice: "130.00",
    listingVenue: "eBay",
    listedAt: "2026-07-19",
    priceReviewedAt: "2026-07-20",
  });
  assert.deepEqual(updated, {
    status: "listed",
    asking_price: "130.00",
    listing_venue: "eBay",
    listed_at: "2026-07-19",
    price_reviewed_at: "2026-07-20",
  });
});

test("graded physical copies group by exact printing, grader, grade, and qualifier", () => {
  const base = {
    collectibleId: "printing-1",
    cardState: "graded",
    gradingCompany: "PSA",
    grade: "10",
    gradeQualifier: "",
    quantity: 1,
  };
  const copies = [
    {
      ...base,
      uid: "copy-a",
      certificationNumber: "000001",
      createdAt: "2026-01-01",
    },
    {
      ...base,
      uid: "copy-b",
      certificationNumber: "000002",
      createdAt: "2026-01-02",
    },
    {
      ...base,
      uid: "copy-c",
      certificationNumber: "000003",
      createdAt: "2026-01-03",
      quantity: 0,
    },
    { ...base, uid: "qualified", gradeQualifier: "OC" },
    { ...base, uid: "unknown-label", gradeQualifier: null },
    { ...base, uid: "other-printing", collectibleId: "printing-2" },
    { ...base, uid: "other-language", language: "ja" },
    { ...base, uid: "other-variant", variant: "Reverse Holo" },
    { ...base, uid: "half-grade", gradingCompany: "BGS", grade: "9.5" },
  ];

  const group = gradedCopyGroup(copies, copies[1]);
  assert.deepEqual(
    group.copies.map((copy) => copy.uid),
    ["copy-a", "copy-b", "copy-c"],
  );
  assert.equal(group.activeCount, 2);
  assert.equal(group.selectedIndex, 1);
  assert.equal(gradedCopyContextKey(copies[3]) === group.key, false);
  assert.equal(gradedCopyContextKey(copies[4]) === group.key, false);
  assert.equal(gradedCopyContextKey(copies[5]) === group.key, false);
  assert.equal(gradedCopyContextKey(copies[6]) === group.key, false);
  assert.equal(gradedCopyContextKey(copies[7]) === group.key, false);
  assert.equal(
    gradedCopyContextKey({ ...base, uid: "bulk", quantity: 2 }),
    null,
  );
  const noCertCopies = [
    { ...base, uid: "no-cert-a", certificationNumber: "" },
    { ...base, uid: "no-cert-b", certificationNumber: "" },
  ];
  assert.deepEqual(
    gradedCopyGroup(noCertCopies, noCertCopies[0]).copies.map(
      (copy) => copy.uid,
    ),
    ["no-cert-a", "no-cert-b"],
  );
});

test("saved and watched slabs preserve unknown, ordinary and qualified labels", () => {
  const base = { card_state: "graded", grader: "PSA", grade: 10, quantity: 1 };
  for (const qualifier of [undefined, null, "", "OC"]) {
    const row = { ...base, identity_snapshot: { gradeQualifier: qualifier } };
    assert.equal(hydratePosition(row).gradeQualifier, qualifier ?? null);
    assert.equal(hydrateWatchlistEntry(row).gradeQualifier, qualifier ?? null);
  }
});

test("graded-copy hydration preserves exact identity and honest per-copy money", () => {
  const position = hydratePosition(
    {
      id: "copy-b",
      identity_snapshot: {
        name: "Pikachu",
        gradeQualifier: "Black Label",
        gradeClaimSource: "user",
      },
      card_state: "graded",
      grader: "BGS",
      grade: 9.5,
      certification_number: "001234",
      quantity: 0,
      status: "owned",
      currency: "USD",
    },
    [
      {
        id: "purchase-b",
        transaction_type: "purchase",
        transaction_date: "2026-01-10",
        quantity: 1,
        unit_price: 0,
        total_cost: 0,
        currency: "USD",
      },
      {
        id: "sale-b",
        transaction_type: "sale",
        transaction_date: "2026-02-10",
        quantity: 1,
        unit_price: 100,
        marketplace_fees: 10,
        shipping: 5,
        net_proceeds: 85,
        currency: "USD",
      },
    ],
    [
      {
        id: "lot-b",
        purchase_transaction_id: "purchase-b",
        acquired_at: "2026-01-10",
        quantity_acquired: 1,
        quantity_remaining: 0,
        total_cost: 0,
        remaining_cost: 0,
        cost_basis_known: true,
        currency: "USD",
      },
    ],
    [
      {
        sale_transaction_id: "sale-b",
        purchase_lot_id: "lot-b",
        allocated_cost: 0,
        cost_basis_known: true,
      },
    ],
  );

  assert.equal(position.certificationNumber, "001234");
  assert.equal(position.grade, "9.5");
  assert.equal(position.gradeQualifier, "Black Label");
  assert.equal(position.gradeClaimSource, "user");
  assert.equal(position.transactions[0].totalCost, 0);
  assert.equal(position.transactions[1].allocatedCost, 0);
  assert.equal(position.transactions[1].realizedGain, 85);
});

test("sale gain stays unknown when a copy's purchase and sale currencies differ", () => {
  const position = hydratePosition(
    {
      id: "copy-currency",
      identity_snapshot: { name: "Pikachu" },
      card_state: "graded",
      grader: "PSA",
      grade: 10,
      quantity: 0,
      currency: "USD",
    },
    [
      {
        id: "sale-currency",
        transaction_type: "sale",
        transaction_date: "2026-02-10",
        quantity: 1,
        net_proceeds: 90,
        currency: "USD",
      },
    ],
    [
      {
        id: "lot-currency",
        quantity_acquired: 1,
        quantity_remaining: 0,
        cost_basis_known: true,
        currency: "EUR",
      },
    ],
    [
      {
        sale_transaction_id: "sale-currency",
        purchase_lot_id: "lot-currency",
        allocated_cost: 50,
        cost_basis_known: true,
      },
    ],
  );

  assert.equal(position.allocatedSoldCost, null);
  assert.equal(position.realizedGain, null);
  assert.equal(position.transactions[0].allocatedCost, null);
  assert.equal(position.transactions[0].realizedGain, null);
});

test("graded create and sale calls use the quantity-one copy RPCs", async () => {
  const calls = [];
  const client = {
    async rpc(name, input) {
      calls.push({ name, input });
      return { data: `${name}-result`, error: null };
    },
  };
  const createInput = {
    identity: { name: "Pikachu", gradeClaimSource: "user" },
    cardState: "graded",
    grader: "PSA",
    grade: "10",
    certificationNumber: "000123",
    quantity: 3,
    transactionDate: "2026-01-01",
    unitPrice: 25,
    currency: "USD",
    idempotencyKey: "create-copy-1",
  };

  await createPosition(client, createInput);
  await recordSale(client, {
    collectionItemId: "copy-b",
    cardState: "graded",
    transactionDate: "2026-02-01",
    quantity: 1,
    unitPrice: 100,
    currency: "USD",
    idempotencyKey: "sale-copy-b",
  });

  assert.equal(calls[0].name, "create_graded_copy_position");
  assert.equal(calls[0].input.p_quantity, 1);
  assert.equal(calls[0].input.p_certification_number, "000123");
  assert.equal(calls[0].input.p_idempotency_key, "create-copy-1");
  assert.equal(calls[1].name, "record_graded_copy_sale");
  assert.equal(calls[1].input.p_collection_item_id, "copy-b");
  assert.equal(calls[1].input.p_quantity, 1);
  assert.equal(calls[1].input.p_idempotency_key, "sale-copy-b");
});

test("canonical identity separates same-name cards by set, language, number, and variant", () => {
  const base = {
    name: "Charizard",
    set: "Base Set",
    number: "4/102",
    language: "en",
    variant: "Unlimited Holofoil",
  };
  assert.notEqual(
    canonicalCardFingerprint(base),
    canonicalCardFingerprint({ ...base, set: "Base Set 2" }),
  );
  assert.notEqual(
    canonicalCardFingerprint(base),
    canonicalCardFingerprint({ ...base, language: "ja" }),
  );
  assert.notEqual(
    canonicalCardFingerprint(base),
    canonicalCardFingerprint({ ...base, variant: "1st Edition Holofoil" }),
  );
});

test("different companies, grades and slab labels never share observations", () => {
  const standard = { cardState:"graded", currency:"USD", grade:"10", gradeQualifier:"", amount:100 };
  const companies = ["PSA", "BGS", "CGC", "TAG", "SGC", "ACE", "DSG", "GSG", "KSA", "PGS"];
  const observations = companies.map(gradingCompany => ({ ...standard, gradingCompany }));
  assert.equal(new Set(observations.map(observationKey)).size, companies.length);
  for (const row of observations) {
    for (const grader of companies) {
      assert.equal(isCompatibleObservation(row, { ...standard, grader, grade:"10.0" }), row.gradingCompany === grader);
    }
    assert.equal(isCompatibleObservation(row, { ...row, grade:"9.5" }), false);
    assert.equal(isCompatibleObservation({ ...row, amount:undefined }, row), false);
    assert.equal(isCompatibleObservation({ ...row, amount:Infinity }, row), false);
  }
  for (const [grader, label] of [["BGS","Black Label"],["CGC","Pristine"]]) {
    const base = { ...standard, grader };
    const special = { ...base, gradeQualifier:label };
    const unknown = { ...base, gradeQualifier:null };
    assert.equal(new Set([base, special, unknown].map(observationKey)).size, 3);
    assert.ok(isCompatibleObservation({ ...special, gradeQualifier:label.toLowerCase().replace(" ","_") }, special));
    assert.equal(isCompatibleObservation(base, special), false);
    assert.equal(isCompatibleObservation(special, base), false);
    assert.equal(isCompatibleObservation(unknown, unknown), false);
  }
  assert.ok(isCompatibleObservation({ ...standard, grader:"ACE Grading" }, { ...standard, grader:"ACE" }));
  assert.equal(isCompatibleObservation({ ...standard, grader:"Unknown1" }, { ...standard, grader:"Unknown2" }), false);
  assert.notEqual(observationKey({ ...standard, grader:"Unknown1" }), observationKey({ ...standard, grader:"Unknown2" }));
  assert.ok(observationKey({ cardId:"x", variant:"y", rawCondition:"nm", amount:1 }).startsWith("x|y|raw|near_mint|||USD|"));
});

test("compatible observations never cross raw and graded state, grader, grade, condition, or currency", () => {
  const psa10 = {
    cardState: "graded",
    gradingCompany: "PSA",
    grade: "10",
    finish: "holofoil",
    currency: "USD",
    amount: 100,
  };
  assert.equal(
    isCompatibleObservation(psa10, {
      cardState: "graded",
      grader: "PSA",
      grade: "10",
      finish: "holofoil",
      currency: "USD",
    }),
    true,
  );
  assert.equal(
    isCompatibleObservation(psa10, {
      cardState: "graded",
      grader: "PSA",
      grade: "9",
      finish: "holofoil",
      currency: "USD",
    }),
    false,
  );
  assert.equal(
    isCompatibleObservation(psa10, {
      cardState: "graded",
      grader: "BGS",
      grade: "10",
      finish: "holofoil",
      currency: "USD",
    }),
    false,
  );
  assert.equal(
    isCompatibleObservation(psa10, {
      cardState: "raw",
      rawCondition: "near_mint",
      finish: "holofoil",
      currency: "USD",
    }),
    false,
  );
  assert.equal(
    isCompatibleObservation(
      { ...psa10, currency: "EUR" },
      {
        cardState: "graded",
        grader: "PSA",
        grade: "10",
        finish: "holofoil",
        currency: "USD",
      },
    ),
    false,
  );
});

test("deterministic valuation prefers PkmnPrices and reports stale and missing values", () => {
  const position = {
    cardState: "graded",
    grader: "PSA",
    grade: "10",
    currency: "USD",
  };
  const now = new Date("2026-07-16T12:00:00Z").getTime();
  const observations = [
    {
      provider: "cardladder",
      cardState: "graded",
      grader: "PSA",
      grade: "10",
      currency: "USD",
      amount: 120,
      observedAt: "2026-07-16T10:00:00Z",
    },
    {
      provider: "pkmnprices",
      cardState: "graded",
      grader: "PSA",
      grade: "10",
      currency: "USD",
      amount: 110,
      observedAt: "2026-07-10T10:00:00Z",
    },
  ];
  const result = selectValuation(observations, position, {
    now,
    staleAfterHours: 72,
  });
  assert.equal(result.selected.provider, "pkmnprices");
  assert.equal(result.stale, true);
  assert.equal(
    selectValuation(observations, { ...position, grade: "9" }).selected,
    null,
  );
});

test("observation dedupe key and anomaly checks are deterministic", () => {
  const row = {
    cardId: "a",
    variant: "holo",
    cardState: "raw",
    rawCondition: "near_mint",
    currency: "USD",
    provider: "pkmnprices",
    market: "tcgplayer",
    priceType: "market",
    observedAt: "2026-07-16",
    amount: 100,
  };
  assert.equal(observationKey(row), observationKey({ ...row }));
  assert.equal(
    detectPriceAnomaly({ amount: 100 }, { amount: 145 }, 40).type,
    "price_jump",
  );
  assert.equal(detectPriceAnomaly({ amount: 100 }, { amount: 120 }, 40), null);
});

test("money parsing and acquisition totals use exact minor units", () => {
  assert.equal(toMinorUnits("1000.05"), 100005);
  assert.equal(
    acquisitionTotal({
      quantity: 2,
      unitPrice: "1000.05",
      tax: "1.10",
      shipping: "2.20",
      marketplaceFees: "3.30",
      gradingFees: "4.40",
      otherCosts: "5.50",
    }),
    201660,
  );
});

test("one total acquisition input preserves every cent across multiple cards", () => {
  assert.deepEqual(acquisitionFromTotal("1000.00", 3), {
    unitPrice: "333.33",
    tax: "0.00",
    shipping: "0.00",
    marketplaceFees: "0.00",
    gradingFees: "0.00",
    otherCosts: "0.01",
    totalMinor: 100000,
  });
  assert.equal(acquisitionFromTotal("-1", 1), null);
});

test("additional purchases preview the blended remaining position", () => {
  assert.deepEqual(
    blendedPosition({
      currentQuantity: 2,
      currentCostBasis: "200.00",
      newQuantity: 1,
      newTotalCost: "70.00",
      currentUnitPrice: "120.00",
    }),
    {
      quantity: 3,
      costBasisMinor: 27000,
      averageCostMinor: 9000,
      currentAverageCostMinor: 10000,
      averageChangeMinor: -1000,
      marketValueMinor: 36000,
      unrealizedGainMinor: 9000,
    },
  );
  assert.equal(
    blendedPosition({
      currentQuantity: 2,
      currentCostBasis: null,
      newQuantity: 1,
      newTotalCost: "70.00",
    }),
    null,
  );
});

test("purchase entry points compare each lot with the current exact price", () => {
  assert.deepEqual(
    purchaseEntryPoints(
      [
        {
          type: "purchase",
          date: "2026-06-25",
          quantity: 2,
          totalCost: 1000,
          marketUnitPriceAtPurchase: 540,
          marketPriceProvider: "tcgplayer via pkmnprices",
          marketPriceObservedAt: "2026-06-25T00:00:00Z",
        },
        {
          type: "sale",
          date: "2026-07-01",
          quantity: 1,
          totalCost: 1,
        },
        {
          type: "purchase",
          date: "2026-05-01",
          quantity: 1,
          unitPrice: 400,
        },
      ],
      600,
    ),
    [
      {
        date: "2026-05-01",
        quantity: 1,
        totalCostMinor: 40000,
        unitCostMinor: 40000,
        currentUnitPriceMinor: 60000,
        marketAtPurchaseMinor: null,
        marketPriceProvider: "",
        marketPriceObservedAt: null,
        changeMinor: 20000,
        returnPercent: 50,
      },
      {
        date: "2026-06-25",
        quantity: 2,
        totalCostMinor: 100000,
        unitCostMinor: 50000,
        currentUnitPriceMinor: 60000,
        marketAtPurchaseMinor: 54000,
        marketPriceProvider: "tcgplayer via pkmnprices",
        marketPriceObservedAt: "2026-06-25T00:00:00Z",
        changeMinor: 10000,
        returnPercent: 20,
      },
    ],
  );
});

test("grading estimate combines per-card service fees with trip costs", () => {
  assert.equal(
    gradingEstimate({
      serviceFee: "32.99",
      quantity: 2,
      shipping: "18",
      insurance: "7.50",
    }),
    9148,
  );
});

test("grading decision reports incremental value, break-even, and owned profit", () => {
  assert.deepEqual(
    gradingDecision({
      rawValue: "100.00",
      expectedGradedValue: "180.00",
      quantity: 2,
      gradingCost: 8098,
      sellingCosts: "20.00",
      acquisitionCostPerCard: "70.00",
    }),
    {
      rawValueTotalMinor: 20000,
      expectedGradedValueTotalMinor: 36000,
      valueAddedMinor: 5902,
      breakEvenGradedValuePerCardMinor: 15049,
      potentialProfitMinor: 11902,
    },
  );
});

test("batch grading planner shares trip costs across selected raw cards", () => {
  assert.deepEqual(
    gradingBatchPlan({
      items: [
        {
          quantity: 2,
          rawValue: "40.00",
          expectedGradedValue: "90.00",
          acquisitionCost: "25.00",
        },
        {
          quantity: 1,
          rawValue: "100.00",
          expectedGradedValue: "175.00",
          acquisitionCost: "70.00",
        },
      ],
      serviceFee: "20.00",
      shipping: "18.00",
      insurance: "7.00",
      sellingCosts: "15.00",
    }),
    {
      cardCount: 3,
      rawValueTotalMinor: 18000,
      expectedGradedValueTotalMinor: 35500,
      serviceFeesMinor: 6000,
      gradingCostMinor: 8500,
      valueAddedMinor: 7500,
      breakEvenAverageMinor: 9334,
      potentialProfitMinor: 13500,
    },
  );
  assert.equal(gradingBatchPlan({ items: [], serviceFee: "20.00" }), null);
  assert.equal(
    gradingBatchPlan({
      items: [
        {
          quantity: 2,
          availableQuantity: 1,
          rawValue: "10",
          expectedGradedValue: "30",
        },
      ],
      serviceFee: "20.00",
    }),
    null,
  );
});

test("trade analysis totals both sides and recommends balancing cash", () => {
  assert.deepEqual(
    tradeAnalysis({
      giveItems: [{ quantity: 2, valuePerCard: "50.00" }],
      receiveItems: [{ quantity: 1, valuePerCard: "125.00" }],
      giveCash: "5.00",
      receiveCash: "0.00",
    }),
    {
      giveTotalMinor: 10500,
      receiveTotalMinor: 12500,
      differenceMinor: 2000,
      differencePercent: 16,
      verdict: "in_your_favor",
      cashToBalanceMinor: 2000,
      cashGoesTo: "them",
    },
  );
  assert.equal(
    tradeAnalysis({
      giveItems: [{ quantity: 1, valuePerCard: "100" }],
      receiveItems: [{ quantity: 1, valuePerCard: "103" }],
    }).verdict,
    "balanced",
  );
});

test("trade summary shares deal terms without private portfolio fields", () => {
  const text = tradeSummary(
    {
      giveItems: [
        {
          name: "Charizard",
          set: "Base Set",
          number: "4/102",
          quantity: 1,
          valuePerCard: "100.00",
          context: "PSA 10",
          notes: "private note",
          location: "Safe A1",
          costBasis: 25,
        },
      ],
      receiveItems: [
        {
          name: "Blastoise",
          set: "Base Set",
          number: "2/102",
          quantity: 1,
          valuePerCard: "120.00",
          context: "Raw · Near Mint",
        },
      ],
      giveCash: "5.00",
      receiveCash: "0.00",
    },
    { date: "2026-07-17" },
  );
  assert.match(
    text,
    /Charizard[\s\S]+PSA 10[\s\S]+Blastoise[\s\S]+receive \$15\.00 more/i,
  );
  assert.doesNotMatch(text, /private note|Safe A1|cost basis/i);
});

test("sale planner reports fees, net proceeds, profit, and break-even price", () => {
  assert.deepEqual(
    salePlan({
      quantity: 2,
      salePriceEach: "100.00",
      feePercent: "10",
      shipping: "5.00",
      otherCosts: "2.50",
      costBasisMinor: 12000,
      targetProfit: "50.00",
    }),
    {
      grossMinor: 20000,
      marketplaceFeesMinor: 2000,
      netProceedsMinor: 17250,
      costBasisMinor: 12000,
      profitMinor: 5250,
      roiPercent: 43.75,
      breakEvenPriceEachMinor: 7084,
      targetPriceEachMinor: 9862,
    },
  );
  assert.equal(
    salePlan({ quantity: 1, salePriceEach: "10", feePercent: 100 }),
    null,
  );
});

test("buy offer planner protects a target ROI and previews a proposed deal", () => {
  assert.deepEqual(
    buyOfferPlan({
      quantity: 2,
      expectedResaleEach: "100.00",
      feePercent: "10",
      otherSellingCosts: "10.00",
      targetRoiPercent: "25",
      plannedOfferEach: "60.00",
    }),
    {
      grossMinor: 20000,
      marketplaceFeesMinor: 2000,
      otherSellingCostsMinor: 1000,
      netBeforeAcquisitionMinor: 17000,
      maxAcquisitionMinor: 13600,
      maxOfferEachMinor: 6800,
      plannedOfferTotalMinor: 12000,
      projectedProfitMinor: 5000,
      projectedRoiPercent: 41.66666666666667,
    },
  );
  assert.equal(
    buyOfferPlan({ quantity: 1, expectedResaleEach: "10", feePercent: 100 }),
    null,
  );
});

test("seller readiness finds incomplete and price-drifted active listings", () => {
  assert.deepEqual(
    listingReadiness(
      [
        {
          status: "listed",
          quantity: 2,
          askingPrice: 110,
          price: 100,
          listingVenue: "eBay",
          priceReviewedAt: "2026-07-19",
        },
        {
          status: "listed",
          quantity: 1,
          askingPrice: null,
          price: 50,
          listingVenue: "",
          priceReviewedAt: "",
        },
        { status: "owned", quantity: 4, askingPrice: 20, price: 20 },
      ],
      "2026-07-20",
    ),
    {
      positions: 2,
      units: 3,
      askingValueMinor: 22000,
      marketValueMinor: 25000,
      pricedPositions: 2,
      missingAsk: 1,
      missingVenue: 1,
      needsReview: 2,
    },
  );
});

test("listing review explains every repair needed without flagging healthy listings", () => {
  const review = listingReviewItems(
    [
      {
        id: "healthy",
        status: "listed",
        askingPrice: 100,
        price: 105,
        listingVenue: "eBay",
        priceReviewedAt: "2026-07-20",
      },
      {
        id: "repair",
        status: "listed",
        askingPrice: null,
        price: 50,
        listingVenue: "",
        priceReviewedAt: "",
      },
    ],
    "2026-07-20",
  );
  assert.equal(review.length, 1);
  assert.equal(review[0].id, "repair");
  assert.deepEqual(review[0].listingReviewReasons, [
    "asking price missing",
    "venue missing",
    "price review older than 7 days",
  ]);
});

test("business summary reports dated cash flow and FIFO-covered profit without mixing currencies", () => {
  assert.deepEqual(
    businessSummary(
      [
        {
          currency: "USD",
          transactions: [
            {
              type: "purchase",
              date: "2026-06-01",
              quantity: 2,
              totalCost: 100,
              currency: "USD",
            },
            {
              type: "sale",
              date: "2026-07-01",
              quantity: 1,
              subtotal: 150,
              netProceeds: 135,
              allocatedCost: 80,
              currency: "USD",
            },
            {
              type: "sale",
              date: "2025-01-01",
              quantity: 1,
              subtotal: 50,
              netProceeds: 45,
              allocatedCost: 30,
              currency: "USD",
            },
            {
              type: "sale",
              date: "2026-07-02",
              quantity: 1,
              subtotal: 60,
              netProceeds: 55,
              allocatedCost: 40,
              currency: "EUR",
            },
          ],
        },
      ],
      { from: "2026-01-01", to: "2026-12-31", currency: "USD" },
    ),
    {
      currency: "USD",
      transactionCount: 2,
      purchaseCount: 1,
      saleCount: 1,
      unitsPurchased: 2,
      unitsSold: 1,
      acquisitionSpendMinor: 10000,
      grossSalesMinor: 15000,
      netSalesMinor: 13500,
      sellingCostsMinor: 1500,
      cashFlowMinor: 3500,
      realizedProfitMinor: 5500,
      realizedCoverage: 1,
      skippedCurrencyCount: 1,
    },
  );
  assert.equal(
    businessSummary([], { from: "2026-12-31", to: "2026-01-01" }),
    null,
  );
});

test("portfolio review separates price gaps, below-cost positions, older stock, and reached targets", () => {
  const positions = [
    {
      id: "unpriced",
      price: null,
      quantity: 1,
      costBasis: 50,
      purchaseDate: "2026-06-01",
    },
    {
      id: "loss",
      price: 75,
      quantity: 1,
      costBasis: 100,
      purchaseDate: "2025-01-01",
    },
    {
      id: "gain",
      price: 125,
      quantity: 1,
      costBasis: 100,
      purchaseDate: "2026-06-01",
    },
  ];
  const watchlist = [
    { id: "hit", targetPrice: 80, currentPrice: 75 },
    { id: "waiting", targetPrice: 80, currentPrice: 90 },
  ];
  const review = portfolioReview(positions, watchlist, "2026-07-17");
  assert.deepEqual(
    review.needsPricing.map((item) => item.id),
    ["unpriced"],
  );
  assert.deepEqual(
    review.belowCost.map((item) => item.id),
    ["loss"],
  );
  assert.deepEqual(
    review.olderInventory.map((item) => item.id),
    ["loss"],
  );
  assert.deepEqual(
    review.reachedTargets.map((item) => item.id),
    ["hit"],
  );
});

test("portfolio actions put time-sensitive and data-quality work first", () => {
  const positions = [
    {
      id: "unpriced",
      price: null,
      quantity: 1,
      costBasis: 50,
      purchaseDate: "2026-06-01",
    },
    {
      id: "loss",
      price: 75,
      quantity: 1,
      costBasis: 100,
      purchaseDate: "2025-01-01",
    },
  ];
  const watchlist = [{ id: "hit", targetPrice: 80, currentPrice: 75 }];
  const actions = portfolioActions(positions, watchlist, "2026-07-17");
  assert.deepEqual(
    actions.map((action) => action.key),
    ["targets", "pricing", "below-cost", "older"],
  );
  assert.deepEqual(
    actions.map((action) => action.priority),
    [1, 3, 4, 5],
  );
  assert.equal(portfolioActions([], [], "2026-07-17").length, 0);
});

test("watch performance reports exact movement from the saved starting reference", () => {
  assert.deepEqual(
    watchPerformance({ startingPrice: "100.00", currentPrice: "85.50" }),
    {
      startingMinor: 10000,
      currentMinor: 8550,
      changeMinor: -1450,
      changePercent: -14.5,
    },
  );
  assert.equal(
    watchPerformance({ startingPrice: null, currentPrice: "85.50" }),
    null,
  );
  assert.equal(
    watchPerformance({ startingPrice: "0", currentPrice: "85.50" }),
    null,
  );
});

test("target alerts fire once per crossing and reset above the buy price", () => {
  const reached = {
    watchlistId: "watch-1",
    targetPrice: "90.00",
    currentPrice: "85.00",
    currency: "USD",
  };
  const first = targetAlertChanges([reached]);
  assert.deepEqual(first.next, { "watch-1": "USD:9000" });
  assert.equal(first.notifications.length, 1);
  assert.equal(
    targetAlertChanges([reached], first.next).notifications.length,
    0,
  );
  const reset = targetAlertChanges(
    [{ ...reached, currentPrice: "95.00" }],
    first.next,
  );
  assert.deepEqual(reset.next, {});
  assert.equal(
    targetAlertChanges([reached], reset.next).notifications.length,
    1,
  );
});

test("insurance documentation identifies missing ownership records", () => {
  assert.deepEqual(
    insuranceDocumentation([
      {
        quantity: 2,
        cardState: "graded",
        gradingCompany: "PSA",
        certificationNumber: "123",
        location: "Safe A1",
        costBasis: 200,
        price: 150,
      },
      {
        quantity: 1,
        cardState: "graded",
        gradingCompany: "CGC",
        certificationNumber: "",
        location: "",
        costBasis: null,
        price: null,
      },
    ]),
    {
      positions: 2,
      cards: 3,
      missingLocation: 1,
      missingCertification: 1,
      missingCost: 1,
      missingPrice: 1,
    },
  );
});

test("liquidation planning separates reference value from realistic take-home", () => {
  const result = liquidationPlan(
    [
      {
        name: "Charizard",
        set: "Base Set",
        number: "4/102",
        condition: "Near Mint",
        quantity: 2,
        price: "100.00",
        costBasis: "120.00",
        currency: "USD",
      },
      {
        name: "Umbreon",
        quantity: 1,
        price: null,
        costBasis: "50.00",
        currency: "USD",
      },
      {
        name: "Pikachu",
        quantity: 3,
        price: "10.00",
        costBasis: "15.00",
        currency: "EUR",
      },
    ],
    {
      referencePercent: 90,
      feePercent: 10,
      totalSellingCosts: "5.00",
    },
  );
  assert.equal(result.referenceValueMinor, 20000);
  assert.equal(result.expectedGrossMinor, 18000);
  assert.equal(result.marketplaceFeesMinor, 1800);
  assert.equal(result.netProceedsMinor, 15700);
  assert.equal(result.profitMinor, 3700);
  assert.equal(result.roiPercent, (3700 / 12000) * 100);
  assert.equal(result.pricedUnits, 2);
  assert.equal(result.unpricedUnits, 1);
  assert.equal(result.skippedCurrencyUnits, 3);
  assert.equal(result.rows.length, 1);
});

test("liquidation planning does not claim profit with incomplete basis", () => {
  const result = liquidationPlan([
    { name: "Known", quantity: 1, price: 25, costBasis: 10, currency: "USD" },
    {
      name: "Unknown",
      quantity: 2,
      price: 5,
      costBasis: null,
      currency: "USD",
    },
  ]);
  assert.equal(result.netProceedsMinor, 3500);
  assert.equal(result.knownCostBasisMinor, 1000);
  assert.equal(result.unknownBasisUnits, 2);
  assert.equal(result.profitMinor, null);
  assert.equal(result.breakEvenReferencePercent, null);
});

test("future acquisition dates are rejected without override", () => {
  const result = validateAcquisition(
    {
      cardState: "raw",
      rawCondition: "near_mint",
      quantity: 1,
      unitPrice: "10",
      transactionDate: "2026-07-17",
    },
    "2026-07-16",
  );
  assert.equal(result.valid, false);
  assert.equal(
    result.errors.transactionDate,
    "Acquisition dates cannot be later than today.",
  );
});

test("FIFO allocates oldest distinct purchase lots first for partial sales", () => {
  const result = allocateFifo(
    [
      {
        id: "new",
        acquiredAt: "2025-01-01",
        quantityAcquired: 2,
        quantityRemaining: 2,
        totalCostMinor: 30000,
      },
      {
        id: "old",
        acquiredAt: "2024-01-01",
        quantityAcquired: 2,
        quantityRemaining: 2,
        totalCostMinor: 20000,
      },
    ],
    3,
  );
  assert.deepEqual(result.allocations, [
    { lotId: "old", quantity: 2, costMinor: 20000 },
    { lotId: "new", quantity: 1, costMinor: 15000 },
  ]);
  assert.equal(result.allocatedCost, 35000);
  assert.equal(result.unallocatedQuantity, 0);
});

test("inventory health uses remaining lots for aging and exact priced positions for concentration", () => {
  const health = inventoryHealth(
    [
      {
        name: "Charizard",
        currency: "USD",
        quantity: 2,
        price: 100,
        lots: [
          { acquiredAt: "2026-01-01", quantityRemaining: 1, remainingCost: 50 },
          { acquiredAt: "2026-07-01", quantityRemaining: 1, remainingCost: 60 },
        ],
      },
      {
        name: "Pikachu",
        currency: "USD",
        quantity: 1,
        price: 50,
        purchaseDate: "2026-04-01",
        costBasis: 40,
      },
      { name: "Mew", currency: "EUR", quantity: 1, price: 20 },
    ],
    { today: "2026-07-17", currency: "USD" },
  );
  assert.equal(
    health.buckets.find((bucket) => bucket.key === "0-30").quantity,
    1,
  );
  assert.equal(
    health.buckets.find((bucket) => bucket.key === "91-180").quantity,
    1,
  );
  assert.equal(
    health.buckets.find((bucket) => bucket.key === "181+").quantity,
    1,
  );
  assert.equal(health.totalCostBasis, 150);
  assert.equal(health.topPosition.name, "Charizard");
  assert.equal(health.topPosition.sharePercent, 80);
  assert.equal(health.topThreeSharePercent, 100);
  assert.equal(health.skippedCurrencyPositions, 1);
  assert.equal(health.unknownBasisQuantity, 0);
});

test("unknown FIFO basis is excluded from performance and cost-based review", () => {
  const allocation = allocateFifo(
    [
      {
        id: "unknown",
        acquiredAt: "2026-01-01",
        quantityAcquired: 2,
        quantityRemaining: 2,
        totalCostMinor: null,
        costBasisKnown: false,
      },
    ],
    1,
  );
  assert.equal(allocation.allocatedCost, null);
  const performance = positionPerformance({
    quantityOwned: 1,
    remainingCostBasisMinor: null,
    currentUnitPrice: "10",
    netSaleProceedsMinor: 1000,
    allocatedSoldCostMinor: null,
  });
  assert.equal(performance.currentValueMinor, 1000);
  assert.equal(performance.unrealizedGainMinor, null);
  assert.equal(performance.realizedGainMinor, null);
  assert.equal(
    portfolioReview([{ price: 1, quantity: 1, costBasis: null }]).belowCost
      .length,
    0,
  );
  assert.equal(
    inventoryHealth([
      {
        currency: "USD",
        quantity: 1,
        price: 10,
        lots: [
          {
            acquiredAt: "",
            quantityRemaining: 1,
            remainingCost: null,
            costBasisKnown: false,
          },
        ],
      },
    ]).unknownBasisQuantity,
    1,
  );
});

test("performance handles quantity, partial sale, missing price, zero basis, and holding period", () => {
  const result = positionPerformance({
    quantityOwned: 2,
    remainingCostBasisMinor: 100000,
    currentUnitPrice: "625",
    netSaleProceedsMinor: 70000,
    allocatedSoldCostMinor: 50000,
  });
  assert.equal(result.currentValueMinor, 125000);
  assert.equal(result.unrealizedGainMinor, 25000);
  assert.equal(result.returnPercent, 25);
  assert.equal(result.realizedGainMinor, 20000);
  assert.equal(
    positionPerformance({
      quantityOwned: 1,
      remainingCostBasisMinor: 0,
      currentUnitPrice: "10",
    }).returnPercent,
    null,
  );
  assert.equal(
    positionPerformance({
      quantityOwned: 1,
      remainingCostBasisMinor: 1000,
      currentUnitPrice: null,
    }).currentValueMinor,
    null,
  );
  assert.equal(holdingDays("2025-06-25", "2025-06-30"), 5);
});

test("Alt and Card Ladder remain disabled without licensed access", () => {
  assert.equal(new AltProvider().isEnabled(), false);
  assert.equal(new CardLadderProvider().isEnabled(), false);
});

test("private file deletion stays with its authenticated owner across both steps", async () => {
  const { deleteCollectionPositionAttachment } = await import("../lib/supabase-data.js");
  for (const scenario of ["same owner", "changed before", "changed after", "foreign path"]) {
    let authCalls = 0, deletes = 0, removals = 0;
    const client = {
      auth: { getUser: async () => ({ data: { user: { id: scenario === "changed before" || (scenario === "changed after" && ++authCalls > 1) ? "other-owner" : "owner" } }, error: null }) },
      from: () => ({ delete: () => ({ eq: async () => { deletes++; return { error: null }; } }) }),
      storage: { from: () => ({ remove: async () => { removals++; return { error: null }; } }) },
    };
    const attachment = { id: "private-attachment", storage_path: scenario === "foreign path" ? "other-owner/copy/photo.jpg" : "owner/copy/photo.jpg" };
    if (scenario === "same owner") await deleteCollectionPositionAttachment(client, attachment, "owner");
    else await assert.rejects(() => deleteCollectionPositionAttachment(client, attachment, "owner"), /File owner changed/);
    assert.equal(deletes, ["same owner", "changed after"].includes(scenario) ? 1 : 0);
    assert.equal(removals, scenario === "same owner" ? 1 : 0);
  }
});

test("sealed acquisitions retain money/date checks and reject card-only fields", () => {
  const input = { cardState: "sealed", quantity: 2, transactionDate: "2026-04-01", unitPrice: "60.25" };
  assert.equal(validateAcquisition(input, "2026-10-04").valid, true);
  for (const patch of [{ rawCondition: "NM" }, { grader: "PSA" }, { grade: "10" }, { cardState: "invalid" }, { unitPrice: "-1" }, { quantity: 0 }, { transactionDate: "2027-01-01" }]) {
    assert.equal(validateAcquisition({ ...input, ...patch }, "2026-10-04").valid, false);
  }
});
