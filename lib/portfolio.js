import { convertIndicative } from "./fx.js";

function decimalParts(value) {
  const match = String(value ?? "")
    .trim()
    .match(/^(-?)(\d+)(?:\.(\d{0,2}))?$/);
  if (!match) return null;
  return {
    negative: Boolean(match[1]),
    whole: match[2],
    fraction: (match[3] || "").padEnd(2, "0"),
  };
}

export function toMinorUnits(value) {
  if (value === null || value === undefined || String(value).trim() === "")
    return null;
  const parts = decimalParts(value);
  if (!parts) return null;
  const amount = Number(BigInt(parts.whole) * 100n + BigInt(parts.fraction));
  return parts.negative ? -amount : amount;
}

export function fromMinorUnits(value) {
  return Number(value || 0) / 100;
}

// Graded copies need a ready exact-sold result, never a live reference index.
// History can explicitly opt into labeled purchase-cost estimates before market evidence.
export function portfolioProfitLoss(items = [], currency = "USD", date = null, { purchasePriceFallback = false } = {}) {
  const selected = String(currency).toUpperCase();
  const result = {
    currency: selected,
    date,
    valueMinor: 0,
    basisMinor: 0,
    knownBasisMinor: 0,
    knownBasisUnits: 0,
    comparableValueMinor: 0,
    unrealizedMinor: 0,
    realizedMinor: 0,
    realizedBasisMinor: 0,
    pricedUnits: 0,
    estimatedUnits: 0,
    comparableUnits: 0,
    missingUnits: 0,
    unknownBasisUnits: 0,
    unknownMembershipUnits: 0,
    unknownRealizedSales: 0,
    knownRealizedSales: 0,
    observed: false,
  };
  for (const item of items) {
    if (String(item.currency || "USD").toUpperCase() !== selected) continue;
    const transactions = item.transactions || [];
    const lots = item.lots || [];
    const futureSales = date ? transactions.filter((row) =>
      row.type === "sale" && row.date && row.date.slice(0, 10) > date)
      .reduce((sum, row) => sum + Number(row.quantity || 0), 0) : 0;
    const undatedLots = lots.filter((lot) => lot.acquisitionDateKnown === false || !lot.acquiredAt);
    const unknownMembership = date ? lots.length
      ? Math.min(
          undatedLots.reduce((sum, lot) => sum + Number(lot.quantityAcquired || 0), 0),
          undatedLots.reduce((sum, lot) => sum + Number(lot.quantityRemaining || 0), 0) + futureSales,
        )
      : Number(item.quantity || 0) + futureSales : 0;
    result.unknownMembershipUnits += unknownMembership;
    const soldToDate = date ? transactions.filter(row => row.type === "sale" && row.date && row.date.slice(0, 10) <= date) : [];
    const knownLots = date
      ? lots.filter(lot => lot.acquisitionDateKnown !== false && lot.acquiredAt && lot.acquiredAt.slice(0, 10) <= date)
      : lots.filter(lot => Number(lot.quantityRemaining) > 0);
    const mixedDates = Boolean(date && undatedLots.length && soldToDate.length);
    const knownLotIds = mixedDates ? new Set(knownLots.map(lot => lot.id)) : null;
    const datedSales = mixedDates ? soldToDate.map(sale => {
      const allocations = sale.lotAllocations || [];
      const complete = allocations.length && allocations.every(allocation => lots.some(lot => lot.id === allocation.lotId) && Number.isInteger(allocation.quantity) && allocation.quantity > 0) && allocations.reduce((sum, allocation) => sum + allocation.quantity, 0) === Number(sale.quantity);
      if (!complete) return null;
      const dated = allocations.filter(allocation => knownLotIds.has(allocation.lotId));
      const costs = dated.map(allocation => toMinorUnits(allocation.cost));
      return {
        ...sale,
        quantity: dated.reduce((sum, allocation) => sum + allocation.quantity, 0),
        allocatedCost: costs.every(cost => cost !== null && cost >= 0)
          ? costs.reduce((sum, cost) => sum + cost, 0) / 100
          : null,
      };
    }) : soldToDate;
    const ambiguousSales = datedSales.includes(null);
    const quantity = date
      ? knownLots.reduce((sum, lot) => sum + Number(lot.quantityAcquired || 0), 0) - datedSales.reduce((sum, row) => sum + Number(row?.quantity || 0), 0)
      : Number(item.quantity || 0);
    const active = Math.max(0, quantity);
    const graded = item.cardState === "graded" || Boolean(item.gradingCompany || item.grader);
    const returnDates=(item.gradingSubmissions || []).map(s=>s.returnedAt).filter(Boolean).sort();
    const beforeProfessionalReturn=graded && date && returnDates.length && date<returnDates[0].slice(0,10);
    const observations = (item.matchedHistory || [])
      .filter((point) => point.currency === selected &&
        (!date || String(point.recordedAt || "").slice(0, 10) <= date) &&
        (!graded || point.verifiedExactSold === true && point.contextValidated === true) &&
        toMinorUnits(point.amount) !== null)
      .sort((a, b) => String(a.recordedAt).localeCompare(String(b.recordedAt)));
    const observation = observations.at(-1);
    const soldEstimate = item.soldValuation;
    const priceMinor = item.catalogMatchPending ? null : date
      ? observation && !beforeProfessionalReturn ? toMinorUnits(observation.amount) : null
      : graded
        ? (soldEstimate?.status === "ready" || soldEstimate?.status === "stale" && soldEstimate?.ruleVersion === "mica-last-ebay-sale-v1") && ["mica-exact-sold-v1", "mica-last-ebay-sale-v1"].includes(soldEstimate.ruleVersion) && soldEstimate.currency === selected && soldEstimate.contextValidated === true
          ? toMinorUnits(soldEstimate.estimate) : null
        : item.pricingStatus === "live" || item.retainedPrice === true ? toMinorUnits(item.price) : null;
    if (active && ambiguousSales) result.missingUnits += active;
    if (active && !ambiguousSales) {
      const basisMinor = date
        ? knownLots.length && knownLots.every((lot) => lot.costBasisKnown !== false && lot.currency === selected && toMinorUnits(lot.totalCost) !== null && toMinorUnits(lot.totalCost) >= 0) &&
          datedSales.every((row) => row.quantity === 0 || row.currency === selected && toMinorUnits(row.allocatedCost) !== null && toMinorUnits(row.allocatedCost) >= 0)
          ? knownLots.reduce((sum, lot) => sum + toMinorUnits(lot.totalCost), 0) -
            datedSales.reduce((sum, row) => sum + toMinorUnits(row.allocatedCost), 0)
          : null
        : lots.some((lot) => Number(lot.quantityRemaining) > 0 &&
            (lot.costBasisKnown === false || lot.currency !== selected ||
              (toMinorUnits(lot.remainingCost) ?? (Number(lot.quantityRemaining) === Number(lot.quantityAcquired) ? toMinorUnits(lot.totalCost) : null)) === null))
          ? null : toMinorUnits(item.costBasis);
      // Only portfolio-history callers opt in. Purchase cost never becomes a
      // provider quote, a slab comp, or today's live market value.
      const estimated = Boolean(!item.catalogMatchPending && date && purchasePriceFallback && priceMinor === null && basisMinor !== null && basisMinor >= 0);
      const valueMinor = priceMinor === null ? estimated ? basisMinor : null : priceMinor * active;
      if (valueMinor === null) result.missingUnits += active;
      else {
        result.valueMinor += valueMinor;
        result.pricedUnits += active;
        result.estimatedUnits += estimated ? active : 0;
        result.observed = true;
      }
      if (basisMinor === null || basisMinor < 0) result.unknownBasisUnits += active;
      else {
        result.knownBasisMinor += basisMinor;
        result.knownBasisUnits += active;
        if (priceMinor !== null) {
          result.basisMinor += basisMinor;
          result.comparableValueMinor += priceMinor * active;
          result.comparableUnits += active;
        }
      }
    }
    for (const sale of transactions) {
      if (sale.type !== "sale" || (date && (!sale.date || sale.date.slice(0, 10) > date))) continue;
      const net = toMinorUnits(sale.netProceeds);
      const basis = sale.currency === selected ? toMinorUnits(sale.allocatedCost) : null;
      if (net === null || basis === null || basis < 0) result.unknownRealizedSales += 1;
      else {
        result.realizedMinor += net - basis;
        result.realizedBasisMinor += basis;
        result.knownRealizedSales += 1;
      }
    }
  }
  result.unrealizedMinor = result.comparableValueMinor - result.basisMinor;
  result.unrealizedPercent = result.comparableUnits && result.basisMinor > 0
    ? result.unrealizedMinor / result.basisMinor * 100 : null;
  result.valueComplete = result.unknownMembershipUnits === 0 && result.missingUnits === 0;
  result.historyComplete = result.unknownMembershipUnits === 0 && result.missingUnits === 0 && result.unknownBasisUnits === 0 && result.unknownRealizedSales === 0;
  result.knownZeroActive = result.unknownMembershipUnits === 0 && result.pricedUnits === 0 && result.missingUnits === 0;
  return result;
}

export function portfolioProfitLossHistory(items = [], currency = "USD", daily = false, options = {}) {
  const dates = new Set();
  for (const item of items) {
    if (String(item.currency || "USD").toUpperCase() !== String(currency).toUpperCase()) continue;
    for (const point of item.matchedHistory || []) {
      const date = String(point.recordedAt || "").slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) dates.add(date);
    }
    for (const transaction of item.transactions || []) {
      const date = String(transaction.date || "").slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) dates.add(date);
    }
    for (const lot of item.lots || []) {
      const date = String(lot.acquisitionDateKnown === false ? "" : lot.acquiredAt || "").slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) dates.add(date);
    }
  }
  const ordered = [...dates].sort();
  if (daily && ordered.length) for (let time = Date.parse(ordered[0]); time <= Date.parse(ordered.at(-1)); time += 86_400_000) dates.add(new Date(time).toISOString().slice(0, 10));
  return [...dates].sort().map((date) => portfolioProfitLoss(items, currency, date, options));
}

// Display only: original transactions and exact-sold evidence stay in their currency.
export function portfolioDisplayProfitLoss(items, currency, rate, now = Date.now(), date = null) {
  if (!["USD", "EUR"].includes(currency)) throw new Error("Unsupported display currency");
  const native = [...new Set(items.map(item => item.currency || "USD"))]
    .map(sourceCurrency => portfolioProfitLoss(items, sourceCurrency, date));
  return displayNativePortfolioProfitLoss(native, currency, rate, now, date);
}

// Saved and live dashboards share the same currency and coverage arithmetic.
export function displayNativePortfolioProfitLoss(native, currency, rate, now = Date.now(), date = null) {
  if (!["USD", "EUR"].includes(currency)) throw new Error("Unsupported display currency");
  const amounts = ["valueMinor", "basisMinor", "knownBasisMinor", "comparableValueMinor", "unrealizedMinor", "realizedMinor", "realizedBasisMinor"];
  const counts = ["pricedUnits", "comparableUnits", "knownBasisUnits", "missingUnits", "unknownBasisUnits", "unknownMembershipUnits", "unknownRealizedSales", "knownRealizedSales"];
  const result = Object.fromEntries([...amounts, ...counts].map(key => [key, 0]));
  result.currency = currency;
  result.date = date;
  result.unconvertedUnits = 0;
  result.native = native;
  result.rateRef = null;
  for (const group of native) {
    const factor = convertIndicative(1, group.currency, currency, rate, now);
    if (factor === null) {
      result.unconvertedUnits += group.pricedUnits + group.missingUnits;
      result.missingUnits += group.pricedUnits + group.missingUnits;
      result.unknownMembershipUnits += group.unknownMembershipUnits;
      result.unknownBasisUnits += group.unknownBasisUnits;
      result.unknownRealizedSales += group.knownRealizedSales + group.unknownRealizedSales;
      continue;
    }
    for (const key of amounts) result[key] += group[key] * factor;
    for (const key of counts) result[key] += group[key];
    if (group.currency !== currency) result.rateRef = rate.rateRef;
  }
  for (const key of amounts) result[key] = Math.round(result[key]);
  result.unrealizedMinor = result.comparableValueMinor - result.basisMinor;
  result.unrealizedPercent = result.comparableUnits && result.basisMinor > 0 ? result.unrealizedMinor / result.basisMinor * 100 : null;
  result.totalProfitMinor = result.unrealizedMinor + result.realizedMinor;
  const totalBasis = result.basisMinor + result.realizedBasisMinor;
  result.totalProfitPercent = totalBasis > 0 ? result.totalProfitMinor / totalBasis * 100 : null;
  result.observed = result.pricedUnits > 0;
  result.valueComplete = result.unknownMembershipUnits === 0 && result.missingUnits === 0;
  result.historyComplete = result.unknownMembershipUnits === 0 && result.missingUnits === 0 && result.unknownBasisUnits === 0 && result.unknownRealizedSales === 0;
  result.knownZeroActive = result.unknownMembershipUnits === 0 && result.pricedUnits === 0 && result.missingUnits === 0;
  return result;
}

// One dated display rate across original observations, not historical FX returns.
export function portfolioDisplayProfitLossHistory(items, currency, rate, now = Date.now(), daily = false) {
  const currencies = [...new Set(items.map(item => item.currency || "USD"))];
  const dates = [...new Set(currencies.flatMap(source => portfolioProfitLossHistory(items, source, daily).map(point => point.date)))].sort();
  return dates.map(date => portfolioDisplayProfitLoss(items, currency, rate, now, date));
}

export function watchPerformance({ startingPrice, currentPrice }) {
  const startingMinor = toMinorUnits(startingPrice);
  const currentMinor = toMinorUnits(currentPrice);
  if (
    startingMinor === null ||
    startingMinor <= 0 ||
    currentMinor === null ||
    currentMinor < 0
  )
    return null;
  const changeMinor = currentMinor - startingMinor;
  return {
    startingMinor,
    currentMinor,
    changeMinor,
    changePercent: Number(((changeMinor / startingMinor) * 100).toFixed(4)),
  };
}

export function targetAlertChanges(items, previous = {}) {
  const notifications = [];
  const next = {};
  for (const item of items || []) {
    const id = String(item.watchlistId || item.id || "");
    const targetMinor = toMinorUnits(item.targetPrice);
    const currentMinor = toMinorUnits(item.currentPrice);
    if (!id || targetMinor === null || currentMinor === null) continue;
    if (currentMinor <= targetMinor) {
      const key = `${item.currency || "USD"}:${targetMinor}`;
      next[id] = key;
      if (previous[id] !== key) notifications.push(item);
    }
  }
  return { notifications, next };
}

export function insuranceDocumentation(items = []) {
  const result = {
    positions: items.length,
    cards: 0,
    missingLocation: 0,
    missingCertification: 0,
    missingCost: 0,
    missingPrice: 0,
  };
  for (const item of items) {
    result.cards += Math.max(0, Number(item.quantity) || 0);
    if (!String(item.location || "").trim()) result.missingLocation += 1;
    if (
      (item.cardState === "graded" || item.gradingCompany) &&
      !String(item.certificationNumber || "").trim()
    )
      result.missingCertification += 1;
    if (
      item.costBasis === null ||
      item.costBasis === undefined ||
      !Number.isFinite(Number(item.costBasis))
    )
      result.missingCost += 1;
    if (
      item.price === null ||
      item.price === undefined ||
      !Number.isFinite(Number(item.price))
    )
      result.missingPrice += 1;
  }
  return result;
}

export function acquisitionTotal(input) {
  const quantity = Number(input.quantity);
  const unit = toMinorUnits(input.unitPrice);
  if (!Number.isInteger(quantity) || quantity <= 0 || unit === null || unit < 0)
    return null;
  const costs = [
    "tax",
    "shipping",
    "marketplaceFees",
    "gradingFees",
    "otherCosts",
  ].map((key) => toMinorUnits(input[key] ?? 0));
  if (costs.some((value) => value === null || value < 0)) return null;
  return unit * quantity + costs.reduce((sum, value) => sum + value, 0);
}

export function acquisitionFromTotal(total, quantity) {
  const totalMinor = toMinorUnits(total);
  const count = Number(quantity);
  if (
    totalMinor === null ||
    totalMinor < 0 ||
    !Number.isInteger(count) ||
    count <= 0
  )
    return null;
  const unitMinor = Math.floor(totalMinor / count);
  const remainderMinor = totalMinor - unitMinor * count;
  return {
    unitPrice: (unitMinor / 100).toFixed(2),
    tax: "0.00",
    shipping: "0.00",
    marketplaceFees: "0.00",
    gradingFees: "0.00",
    otherCosts: (remainderMinor / 100).toFixed(2),
    totalMinor,
  };
}

export function batchAcquisitionPlan(
  rows,
  { rawCondition, transactionDate },
  today = new Date().toISOString().slice(0, 10),
) {
  const ready = [];
  const errors = [];
  for (const [index, row] of (rows || []).entries()) {
    const quantity = Number(row.quantity);
    const breakdown = acquisitionFromTotal(row.totalAcquisitionCost, quantity);
    const input = {
      ...breakdown,
      cardState: "raw",
      rawCondition,
      quantity,
      transactionDate,
    };
    const validation = breakdown ? validateAcquisition(input, today) : null;
    if (!String(row.variant || "").trim())
      errors.push({
        id: row.id,
        message: `Card ${index + 1}: choose an exact variant.`,
      });
    else if (!breakdown)
      errors.push({
        id: row.id,
        message: `Card ${index + 1}: enter a valid quantity and total cost.`,
      });
    else if (!validation.valid)
      errors.push({
        id: row.id,
        message: `Card ${index + 1}: ${Object.values(validation.errors)[0]}`,
      });
    else ready.push({ ...row, ...input });
  }
  return { ready, errors };
}

export function blendedPosition({
  currentQuantity,
  currentCostBasis,
  newQuantity,
  newTotalCost,
  currentUnitPrice = null,
}) {
  const owned = Number(currentQuantity);
  const added = Number(newQuantity);
  const basis = toMinorUnits(currentCostBasis);
  const addedCost = toMinorUnits(newTotalCost);
  const price =
    currentUnitPrice === null || currentUnitPrice === undefined
      ? null
      : toMinorUnits(currentUnitPrice);
  if (
    !Number.isInteger(owned) ||
    owned < 1 ||
    !Number.isInteger(added) ||
    added < 1 ||
    basis === null ||
    basis < 0 ||
    addedCost === null ||
    addedCost < 0 ||
    (price !== null && price < 0)
  )
    return null;
  const quantity = owned + added;
  const costBasisMinor = basis + addedCost;
  const averageCostMinor = Math.round(costBasisMinor / quantity);
  const currentAverageCostMinor = Math.round(basis / owned);
  const marketValueMinor = price === null ? null : price * quantity;
  return {
    quantity,
    costBasisMinor,
    averageCostMinor,
    currentAverageCostMinor,
    averageChangeMinor: averageCostMinor - currentAverageCostMinor,
    marketValueMinor,
    unrealizedGainMinor:
      marketValueMinor === null ? null : marketValueMinor - costBasisMinor,
  };
}

export function purchaseEntryPoints(
  transactions = [],
  currentUnitPrice = null,
) {
  const currentMinor =
    currentUnitPrice === null || currentUnitPrice === undefined
      ? null
      : toMinorUnits(currentUnitPrice);
  return transactions
    .filter((transaction) => transaction.type === "purchase")
    .map((transaction) => {
      const quantity = Number(transaction.quantity);
      const explicitTotal = toMinorUnits(transaction.totalCost);
      const unit = toMinorUnits(transaction.unitPrice);
      if (!Number.isInteger(quantity) || quantity < 1) return null;
      const totalCostMinor =
        explicitTotal === null
          ? unit === null
            ? null
            : unit * quantity
          : explicitTotal;
      if (totalCostMinor === null || totalCostMinor < 0) return null;
      const unitCostMinor = Math.round(totalCostMinor / quantity);
      const marketAtPurchaseMinor = toMinorUnits(
        transaction.marketUnitPriceAtPurchase,
      );
      const changeMinor =
        currentMinor === null ? null : currentMinor - unitCostMinor;
      return {
        date: String(transaction.date || ""),
        quantity,
        totalCostMinor,
        unitCostMinor,
        marketAtPurchaseMinor,
        marketPriceProvider: transaction.marketPriceProvider || "",
        marketPriceObservedAt: transaction.marketPriceObservedAt || null,
        currentUnitPriceMinor: currentMinor,
        changeMinor,
        returnPercent:
          changeMinor === null || unitCostMinor === 0
            ? null
            : (changeMinor / unitCostMinor) * 100,
      };
    })
    .filter(Boolean)
    .sort((left, right) => left.date.localeCompare(right.date));
}

export function gradingEstimate({
  serviceFee,
  quantity = 1,
  shipping = 0,
  insurance = 0,
}) {
  const count = Number(quantity);
  const fee = toMinorUnits(serviceFee);
  const shippingMinor = toMinorUnits(shipping);
  const insuranceMinor = toMinorUnits(insurance);
  if (
    !Number.isInteger(count) ||
    count <= 0 ||
    [fee, shippingMinor, insuranceMinor].some(
      (value) => value === null || value < 0,
    )
  )
    return null;
  return fee * count + shippingMinor + insuranceMinor;
}

export function gradingDecision({
  rawValue,
  expectedGradedValue,
  quantity = 1,
  gradingCost,
  sellingCosts = 0,
  acquisitionCostPerCard = null,
}) {
  const count = Number(quantity);
  const raw = toMinorUnits(rawValue);
  const graded = toMinorUnits(expectedGradedValue);
  const grading = Number(gradingCost);
  const selling = toMinorUnits(sellingCosts);
  const acquisition =
    acquisitionCostPerCard == null
      ? null
      : toMinorUnits(acquisitionCostPerCard);
  if (
    !Number.isInteger(count) ||
    count <= 0 ||
    [raw, graded, selling].some((value) => value === null || value < 0) ||
    !Number.isInteger(grading) ||
    grading < 0 ||
    (acquisitionCostPerCard != null &&
      (acquisition === null || acquisition < 0))
  )
    return null;
  const rawTotal = raw * count;
  const expectedTotal = graded * count;
  const valueAdded = expectedTotal - rawTotal - grading - selling;
  return {
    rawValueTotalMinor: rawTotal,
    expectedGradedValueTotalMinor: expectedTotal,
    valueAddedMinor: valueAdded,
    breakEvenGradedValuePerCardMinor: Math.ceil(
      (rawTotal + grading + selling) / count,
    ),
    potentialProfitMinor:
      acquisition === null
        ? null
        : expectedTotal - acquisition * count - grading - selling,
  };
}

export function gradingBatchPlan({
  items = [],
  serviceFee,
  shipping = 0,
  insurance = 0,
  sellingCosts = 0,
}) {
  const fee = toMinorUnits(serviceFee);
  const shippingMinor = toMinorUnits(shipping);
  const insuranceMinor = toMinorUnits(insurance);
  const sellingMinor = toMinorUnits(sellingCosts);
  if (
    !items.length ||
    [fee, shippingMinor, insuranceMinor, sellingMinor].some(
      (value) => value === null || value < 0,
    )
  )
    return null;
  let cardCount = 0;
  let rawValue = 0;
  let expectedValue = 0;
  let acquisitionBasis = 0;
  let basisKnown = true;
  for (const item of items) {
    const quantity = Number(item.quantity);
    const available =
      item.availableQuantity === null || item.availableQuantity === undefined
        ? null
        : Number(item.availableQuantity);
    const raw = toMinorUnits(item.rawValue);
    const expected = toMinorUnits(item.expectedGradedValue);
    const acquisition =
      item.acquisitionCost === null || item.acquisitionCost === undefined
        ? null
        : toMinorUnits(item.acquisitionCost);
    if (
      !Number.isInteger(quantity) ||
      quantity <= 0 ||
      (available !== null &&
        (!Number.isInteger(available) ||
          available <= 0 ||
          quantity > available)) ||
      raw === null ||
      raw < 0 ||
      expected === null ||
      expected < 0 ||
      (acquisition !== null && acquisition < 0)
    )
      return null;
    cardCount += quantity;
    rawValue += raw * quantity;
    expectedValue += expected * quantity;
    if (acquisition === null) basisKnown = false;
    else acquisitionBasis += acquisition * quantity;
  }
  const gradingFees = fee * cardCount;
  const gradingCost = gradingFees + shippingMinor + insuranceMinor;
  const valueAdded = expectedValue - rawValue - gradingCost - sellingMinor;
  return {
    cardCount,
    rawValueTotalMinor: rawValue,
    expectedGradedValueTotalMinor: expectedValue,
    serviceFeesMinor: gradingFees,
    gradingCostMinor: gradingCost,
    valueAddedMinor: valueAdded,
    breakEvenAverageMinor: Math.ceil(
      (rawValue + gradingCost + sellingMinor) / cardCount,
    ),
    potentialProfitMinor: basisKnown
      ? expectedValue - acquisitionBasis - gradingCost - sellingMinor
      : null,
  };
}

export function tradeAnalysis({
  giveItems = [],
  receiveItems = [],
  giveCash = 0,
  receiveCash = 0,
}) {
  const sideTotal = (items, cash) => {
    const cashMinor = toMinorUnits(cash);
    if (cashMinor === null || cashMinor < 0) return null;
    let total = cashMinor;
    for (const item of items) {
      const quantity = Number(item.quantity);
      const value = toMinorUnits(item.valuePerCard);
      if (
        !Number.isInteger(quantity) ||
        quantity <= 0 ||
        value === null ||
        value < 0
      )
        return null;
      total += value * quantity;
    }
    return total;
  };
  const giveTotal = sideTotal(giveItems, giveCash);
  const receiveTotal = sideTotal(receiveItems, receiveCash);
  if (giveTotal === null || receiveTotal === null) return null;
  const difference = receiveTotal - giveTotal;
  const comparisonBase = Math.max(giveTotal, receiveTotal);
  const tolerance = Math.max(500, Math.round(comparisonBase * 0.02));
  return {
    giveTotalMinor: giveTotal,
    receiveTotalMinor: receiveTotal,
    differenceMinor: difference,
    differencePercent:
      comparisonBase === 0 ? 0 : (difference / comparisonBase) * 100,
    verdict:
      Math.abs(difference) <= tolerance
        ? "balanced"
        : difference > 0
          ? "in_your_favor"
          : "in_their_favor",
    cashToBalanceMinor: Math.abs(difference),
    cashGoesTo: difference > 0 ? "them" : difference < 0 ? "you" : null,
  };
}

export function tradeSummary(
  input,
  { date = new Date().toISOString().slice(0, 10) } = {},
) {
  const analysis = tradeAnalysis(input);
  if (!analysis || !input.giveItems?.length || !input.receiveItems?.length)
    return null;
  const amount = (minor) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
    }).format(minor / 100);
  const side = (title, items, cash) => {
    const lines = [title];
    for (const item of items) {
      const quantity = Number(item.quantity);
      const each = toMinorUnits(item.valuePerCard);
      lines.push(
        `- ${quantity} x ${item.name || "Unknown card"} · ${item.set || "Set unavailable"} ${item.number || ""}${item.context ? ` · ${item.context}` : ""} · ${amount(each)} each = ${amount(each * quantity)}`,
      );
    }
    const cashMinor = toMinorUnits(cash);
    if (cashMinor > 0) lines.push(`- Cash: ${amount(cashMinor)}`);
    return lines;
  };
  const result =
    analysis.differenceMinor === 0
      ? "The agreed totals are exactly even."
      : analysis.differenceMinor > 0
        ? `You receive ${amount(analysis.differenceMinor)} more in agreed value.`
        : `You give ${amount(Math.abs(analysis.differenceMinor))} more in agreed value.`;
  return [
    "Mica trade check",
    `Prepared ${date}`,
    "",
    ...side("You give", input.giveItems, input.giveCash),
    `Give total: ${amount(analysis.giveTotalMinor)}`,
    "",
    ...side("You receive", input.receiveItems, input.receiveCash),
    `Receive total: ${amount(analysis.receiveTotalMinor)}`,
    "",
    result,
    `Difference: ${analysis.differencePercent >= 0 ? "+" : ""}${analysis.differencePercent.toFixed(1)}%`,
    "",
    "Agreed values are planning inputs, not an appraisal. Verify condition, grade, and authenticity before trading.",
    "Shared from Mica",
  ].join("\n");
}

export function salePlan({
  quantity,
  salePriceEach,
  feePercent = 0,
  shipping = 0,
  otherCosts = 0,
  costBasisMinor = 0,
  targetProfit = null,
}) {
  const count = Number(quantity);
  const unitPrice = toMinorUnits(salePriceEach);
  const shippingMinor = toMinorUnits(shipping);
  const otherMinor = toMinorUnits(otherCosts);
  const basis = Number(costBasisMinor);
  const feeRate = Number(feePercent);
  const target =
    targetProfit === null || String(targetProfit).trim() === ""
      ? null
      : toMinorUnits(targetProfit);
  if (
    !Number.isInteger(count) ||
    count <= 0 ||
    unitPrice === null ||
    unitPrice < 0 ||
    shippingMinor === null ||
    shippingMinor < 0 ||
    otherMinor === null ||
    otherMinor < 0 ||
    !Number.isInteger(basis) ||
    basis < 0 ||
    !Number.isFinite(feeRate) ||
    feeRate < 0 ||
    feeRate >= 100 ||
    (target !== null && (target < 0 || !Number.isInteger(target)))
  )
    return null;
  const gross = unitPrice * count;
  const marketplaceFees = Math.round((gross * feeRate) / 100);
  const net = gross - marketplaceFees - shippingMinor - otherMinor;
  const profit = net - basis;
  const retained = 1 - feeRate / 100;
  const breakEvenGross = Math.ceil(
    (basis + shippingMinor + otherMinor) / retained,
  );
  const targetGross =
    target === null
      ? null
      : Math.ceil((basis + shippingMinor + otherMinor + target) / retained);
  return {
    grossMinor: gross,
    marketplaceFeesMinor: marketplaceFees,
    netProceedsMinor: net,
    costBasisMinor: basis,
    profitMinor: profit,
    roiPercent: basis === 0 ? null : (profit / basis) * 100,
    breakEvenPriceEachMinor: Math.ceil(breakEvenGross / count),
    targetPriceEachMinor:
      targetGross === null ? null : Math.ceil(targetGross / count),
  };
}

export function buyOfferPlan({
  quantity = 1,
  expectedResaleEach,
  feePercent = 0,
  otherSellingCosts = 0,
  targetRoiPercent = 0,
  plannedOfferEach = null,
}) {
  const count = Number(quantity);
  const resaleEachMinor = toMinorUnits(expectedResaleEach);
  const otherCostsMinor = toMinorUnits(otherSellingCosts);
  const feeRate = Number(feePercent);
  const targetRate = Number(targetRoiPercent);
  const offerEachMinor =
    plannedOfferEach === null || String(plannedOfferEach).trim() === ""
      ? null
      : toMinorUnits(plannedOfferEach);
  if (
    !Number.isInteger(count) ||
    count <= 0 ||
    resaleEachMinor === null ||
    resaleEachMinor < 0 ||
    otherCostsMinor === null ||
    otherCostsMinor < 0 ||
    !Number.isFinite(feeRate) ||
    feeRate < 0 ||
    feeRate >= 100 ||
    !Number.isFinite(targetRate) ||
    targetRate < 0 ||
    (offerEachMinor !== null && offerEachMinor < 0)
  )
    return null;

  const grossMinor = resaleEachMinor * count;
  const marketplaceFeesMinor = Math.round((grossMinor * feeRate) / 100);
  const netBeforeAcquisitionMinor =
    grossMinor - marketplaceFeesMinor - otherCostsMinor;
  const maxAcquisitionMinor = Math.max(
    0,
    Math.floor(netBeforeAcquisitionMinor / (1 + targetRate / 100)),
  );
  const maxOfferEachMinor = Math.floor(maxAcquisitionMinor / count);
  const plannedOfferTotalMinor =
    offerEachMinor === null ? null : offerEachMinor * count;
  const projectedProfitMinor =
    plannedOfferTotalMinor === null
      ? null
      : netBeforeAcquisitionMinor - plannedOfferTotalMinor;

  return {
    grossMinor,
    marketplaceFeesMinor,
    otherSellingCostsMinor: otherCostsMinor,
    netBeforeAcquisitionMinor,
    maxAcquisitionMinor,
    maxOfferEachMinor,
    plannedOfferTotalMinor,
    projectedProfitMinor,
    projectedRoiPercent:
      plannedOfferTotalMinor === null || plannedOfferTotalMinor === 0
        ? null
        : (projectedProfitMinor / plannedOfferTotalMinor) * 100,
  };
}

export function listingReadiness(
  items = [],
  today = new Date().toISOString().slice(0, 10),
) {
  const listed = (items || []).filter((item) => item.status === "listed");
  const reviewItems = listingReviewItems(listed, today);
  const result = {
    positions: listed.length,
    units: 0,
    askingValueMinor: 0,
    marketValueMinor: 0,
    pricedPositions: 0,
    missingAsk: 0,
    missingVenue: 0,
    needsReview: reviewItems.length,
  };
  for (const item of listed) {
    const quantity = Math.max(0, Number(item.quantity) || 0);
    const askMinor = toMinorUnits(item.askingPrice);
    const marketMinor = toMinorUnits(item.price);
    result.units += quantity;
    if (askMinor === null) result.missingAsk += 1;
    else result.askingValueMinor += askMinor * quantity;
    if (marketMinor !== null) {
      result.marketValueMinor += marketMinor * quantity;
      result.pricedPositions += 1;
    }
    if (!String(item.listingVenue || "").trim()) result.missingVenue += 1;
  }
  return result;
}

export function listingReviewItems(
  items = [],
  today = new Date().toISOString().slice(0, 10),
) {
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  return (items || [])
    .filter((item) => item.status === "listed")
    .map((item) => {
      const reasons = [];
      const askMinor = toMinorUnits(item.askingPrice);
      const marketMinor = toMinorUnits(item.price);
      if (askMinor === null) reasons.push("asking price missing");
      if (!String(item.listingVenue || "").trim())
        reasons.push("venue missing");
      const reviewedMs = item.priceReviewedAt
        ? Date.parse(`${item.priceReviewedAt}T00:00:00Z`)
        : NaN;
      if (
        !Number.isFinite(reviewedMs) ||
        !Number.isFinite(todayMs) ||
        (todayMs - reviewedMs) / 86400000 > 7
      )
        reasons.push("price review older than 7 days");
      if (
        askMinor !== null &&
        marketMinor !== null &&
        marketMinor > 0 &&
        Math.abs(askMinor - marketMinor) / marketMinor >= 0.1
      )
        reasons.push("ask differs from market by 10% or more");
      return reasons.length ? { ...item, listingReviewReasons: reasons } : null;
    })
    .filter(Boolean);
}

export function liquidationPlan(
  positions = [],
  {
    referencePercent = 100,
    feePercent = 0,
    totalSellingCosts = 0,
    currency = "USD",
  } = {},
) {
  const referenceRate = Number(referencePercent);
  const feeRate = Number(feePercent);
  const sellingCostsMinor = toMinorUnits(totalSellingCosts);
  if (
    !Number.isFinite(referenceRate) ||
    referenceRate < 0 ||
    referenceRate > 500 ||
    !Number.isFinite(feeRate) ||
    feeRate < 0 ||
    feeRate >= 100 ||
    sellingCostsMinor === null ||
    sellingCostsMinor < 0
  )
    return null;

  const result = {
    currency,
    positionCount: 0,
    pricedUnits: 0,
    unpricedUnits: 0,
    skippedCurrencyUnits: 0,
    unknownBasisUnits: 0,
    referenceValueMinor: 0,
    expectedGrossMinor: 0,
    marketplaceFeesMinor: 0,
    totalSellingCostsMinor: sellingCostsMinor,
    netProceedsMinor: 0,
    knownCostBasisMinor: 0,
    profitMinor: null,
    roiPercent: null,
    breakEvenReferencePercent: null,
    rows: [],
  };

  for (const position of positions || []) {
    const quantity = Math.max(0, Number(position.quantity) || 0);
    if (!Number.isInteger(quantity) || quantity === 0) continue;
    if ((position.currency || "USD") !== currency) {
      result.skippedCurrencyUnits += quantity;
      continue;
    }
    const unitPrice = toMinorUnits(position.price);
    if (unitPrice === null || unitPrice < 0) {
      result.unpricedUnits += quantity;
      continue;
    }
    const expectedUnitMinor = Math.round((unitPrice * referenceRate) / 100);
    const grossMinor = expectedUnitMinor * quantity;
    const feesMinor = Math.round((grossMinor * feeRate) / 100);
    const basisMinor = toMinorUnits(position.costBasis);
    if (basisMinor === null || basisMinor < 0)
      result.unknownBasisUnits += quantity;
    else result.knownCostBasisMinor += basisMinor;
    result.positionCount += 1;
    result.pricedUnits += quantity;
    result.referenceValueMinor += unitPrice * quantity;
    result.expectedGrossMinor += grossMinor;
    result.marketplaceFeesMinor += feesMinor;
    result.rows.push({
      name: String(position.name || "Unknown item"),
      set: String(position.set || ""),
      number: String(position.number || ""),
      context: String(
        position.gradingCompany
          ? `${position.gradingCompany} ${position.grade || ""}`.trim()
          : position.condition || position.variant || "",
      ),
      quantity,
      referenceUnitMinor: unitPrice,
      expectedUnitMinor,
      grossMinor,
      feesMinor,
      costBasisMinor: basisMinor,
    });
  }

  result.netProceedsMinor =
    result.expectedGrossMinor - result.marketplaceFeesMinor - sellingCostsMinor;
  if (!result.unknownBasisUnits) {
    result.profitMinor = result.netProceedsMinor - result.knownCostBasisMinor;
    result.roiPercent =
      result.knownCostBasisMinor === 0
        ? null
        : (result.profitMinor / result.knownCostBasisMinor) * 100;
    const retainedRate = 1 - feeRate / 100;
    if (result.referenceValueMinor > 0 && retainedRate > 0) {
      result.breakEvenReferencePercent =
        ((result.knownCostBasisMinor + sellingCostsMinor) /
          (result.referenceValueMinor * retainedRate)) *
        100;
    }
  }
  return result;
}

export function portfolioReview(
  positions = [],
  watchlist = [],
  today = new Date().toISOString().slice(0, 10),
) {
  const needsPricing = positions.filter(
    (item) => item.price === null || item.price === undefined,
  );
  const belowCost = positions.filter(
    (item) =>
      item.price !== null &&
      item.price !== undefined &&
      item.costBasis !== null &&
      item.costBasis !== undefined &&
      Number(item.price) * Number(item.quantity || 0) < Number(item.costBasis),
  );
  const olderInventory = positions.filter(
    (item) => item.purchaseDate && holdingDays(item.purchaseDate, today) >= 180,
  );
  const reachedTargets = watchlist.filter(
    (item) =>
      item.targetPrice !== null &&
      item.currentPrice !== null &&
      Number(item.currentPrice) <= Number(item.targetPrice),
  );
  return { needsPricing, belowCost, olderInventory, reachedTargets };
}

export function portfolioActions(
  positions = [],
  watchlist = [],
  today = new Date().toISOString().slice(0, 10),
) {
  const review = portfolioReview(positions, watchlist, today);
  const listingReview = listingReviewItems(positions, today);
  return [
    {
      key: "targets",
      priority: 1,
      title: "Buy targets reached",
      copy: "Check the exact match before the market moves.",
      items: review.reachedTargets,
    },
    {
      key: "listings",
      priority: 2,
      title: "Review active listings",
      copy: "Repair stale prices or missing sale details before buyers see them.",
      items: listingReview,
    },
    {
      key: "pricing",
      priority: 3,
      title: "Fix price gaps",
      copy: "Confirm identity or refresh pricing so totals stay honest.",
      items: review.needsPricing,
    },
    {
      key: "below-cost",
      priority: 4,
      title: "Review positions below cost",
      copy: "Use the sale planner before repricing, holding, or exiting.",
      items: review.belowCost,
    },
    {
      key: "older",
      priority: 5,
      title: "Review older inventory",
      copy: "Decide whether to hold, grade, reprice, or sell.",
      items: review.olderInventory,
    },
  ].filter((action) => action.items.length > 0);
}

export function businessSummary(
  positions = [],
  { from = "0000-01-01", to = "9999-12-31", currency = "USD" } = {},
) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(from) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(to) ||
    from > to
  )
    return null;
  const transactions = positions.flatMap((position) =>
    (position.transactions || []).map((transaction) => ({
      ...transaction,
      currency: transaction.currency || position.currency || "USD",
    })),
  );
  const inRange = transactions.filter(
    (transaction) => transaction.date >= from && transaction.date <= to,
  );
  const included = inRange.filter(
    (transaction) => transaction.currency === currency,
  );
  const purchases = included.filter(
    (transaction) => transaction.type === "purchase",
  );
  const sales = included.filter((transaction) => transaction.type === "sale");
  const sumMinor = (rows, field) =>
    rows.reduce((sum, row) => sum + (toMinorUnits(row[field]) || 0), 0);
  const acquisitionSpend = sumMinor(purchases, "totalCost");
  const netSales = sumMinor(sales, "netProceeds");
  const grossSales = sales.reduce((sum, sale) => {
    const gross = toMinorUnits(sale.subtotal);
    const net = toMinorUnits(sale.netProceeds);
    return sum + (gross === null ? net || 0 : gross);
  }, 0);
  const comparableSales = sales.filter(
    (sale) => sale.allocatedCost !== null && sale.allocatedCost !== undefined,
  );
  const realizedProfit = comparableSales.reduce(
    (sum, sale) =>
      sum +
      (toMinorUnits(sale.netProceeds) || 0) -
      (toMinorUnits(sale.allocatedCost) || 0),
    0,
  );
  return {
    currency,
    transactionCount: included.length,
    purchaseCount: purchases.length,
    saleCount: sales.length,
    unitsPurchased: purchases.reduce(
      (sum, purchase) => sum + Number(purchase.quantity || 0),
      0,
    ),
    unitsSold: sales.reduce((sum, sale) => sum + Number(sale.quantity || 0), 0),
    acquisitionSpendMinor: acquisitionSpend,
    grossSalesMinor: grossSales,
    netSalesMinor: netSales,
    sellingCostsMinor: Math.max(0, grossSales - netSales),
    cashFlowMinor: netSales - acquisitionSpend,
    realizedProfitMinor: realizedProfit,
    realizedCoverage: comparableSales.length,
    skippedCurrencyCount: inRange.length - included.length,
  };
}

export function validateAcquisition(
  input,
  today = new Date().toISOString().slice(0, 10),
) {
  const errors = {};
  const state = input.cardState;
  const condition = input.rawCondition || input.condition;
  if (!Number.isInteger(Number(input.quantity)) || Number(input.quantity) <= 0)
    errors.quantity = "Quantity must be a positive whole number.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.transactionDate || "")))
    errors.transactionDate = "Enter a valid acquisition date.";
  else if (input.transactionDate > today)
    errors.transactionDate = "Acquisition dates cannot be later than today.";
  if (
    toMinorUnits(input.unitPrice) === null ||
    toMinorUnits(input.unitPrice) < 0
  )
    errors.unitPrice = "Purchase price cannot be negative.";
  if (state === "graded") {
    if (!input.grader) errors.grader = "Choose the grading company.";
    if (!input.grade) errors.grade = "Enter the grade.";
    if (condition)
      errors.rawCondition = "Raw condition cannot be applied to a graded card.";
  } else if (state === "raw") {
    if (input.grader || input.grade)
      errors.grade = "A raw card cannot have a grader or grade.";
  } else if (state === "sealed") {
    if (condition || input.grader || input.grade)
      errors.cardState = "A sealed product cannot have a raw condition, grader or grade.";
  } else errors.cardState = "Choose raw, graded or sealed.";
  return { valid: Object.keys(errors).length === 0, errors };
}

export function allocateFifo(lots, saleQuantity) {
  let remaining = Number(saleQuantity);
  if (!Number.isInteger(remaining) || remaining <= 0)
    return {
      allocations: [],
      allocatedQuantity: 0,
      allocatedCost: 0,
      unallocatedQuantity: Math.max(0, remaining || 0),
    };
  const allocations = [];
  let allocatedCost = 0;
  let allocatedCostKnown = true;
  const ordered = [...lots]
    .filter((lot) => Number(lot.quantityRemaining) > 0)
    .sort(
      (a, b) =>
        String(a.acquiredAt).localeCompare(String(b.acquiredAt)) ||
        String(a.id).localeCompare(String(b.id)),
    );
  for (const lot of ordered) {
    if (!remaining) break;
    const available = Number(lot.quantityRemaining);
    const quantity = Math.min(available, remaining);
    const totalQuantity = Number(lot.quantityAcquired);
    const lotCostKnown =
      lot.costBasisKnown !== false &&
      lot.totalCostMinor !== null &&
      lot.totalCostMinor !== undefined &&
      Number.isFinite(Number(lot.totalCostMinor));
    const lotCost = lotCostKnown ? Number(lot.totalCostMinor) : 0;
    const allocated = lotCostKnown
      ? quantity === available
        ? Math.round((lotCost * available) / totalQuantity)
        : Math.round((lotCost * quantity) / totalQuantity)
      : null;
    allocations.push({ lotId: lot.id, quantity, costMinor: allocated });
    if (allocated === null) allocatedCostKnown = false;
    else allocatedCost += allocated;
    remaining -= quantity;
  }
  return {
    allocations,
    allocatedQuantity: Number(saleQuantity) - remaining,
    allocatedCost: allocatedCostKnown ? allocatedCost : null,
    unallocatedQuantity: remaining,
  };
}

export function positionPerformance(input) {
  const quantity = Number(input.quantityOwned);
  const cost =
    input.remainingCostBasisMinor === null ||
    input.remainingCostBasisMinor === undefined
      ? null
      : Number(input.remainingCostBasisMinor);
  const price =
    input.currentUnitPrice == null
      ? null
      : toMinorUnits(input.currentUnitPrice);
  const currentValue = price === null ? null : price * quantity;
  const unrealized =
    currentValue === null || cost === null ? null : currentValue - cost;
  const realized =
    input.netSaleProceedsMinor === null ||
    input.netSaleProceedsMinor === undefined ||
    input.allocatedSoldCostMinor === null ||
    input.allocatedSoldCostMinor === undefined
      ? null
      : Number(input.netSaleProceedsMinor) -
        Number(input.allocatedSoldCostMinor);
  return {
    quantityOwned: quantity,
    remainingCostBasisMinor: cost,
    currentValueMinor: currentValue,
    unrealizedGainMinor: unrealized,
    returnPercent:
      unrealized === null || cost === 0 ? null : (unrealized / cost) * 100,
    realizedGainMinor: realized,
  };
}

export function holdingDays(
  acquiredAt,
  endedAt = new Date().toISOString().slice(0, 10),
) {
  const start = new Date(`${acquiredAt}T00:00:00Z`).getTime();
  const end = new Date(`${endedAt}T00:00:00Z`).getTime();
  return Number.isFinite(start) && Number.isFinite(end) && end >= start
    ? Math.floor((end - start) / 86_400_000)
    : null;
}

export function inventoryHealth(
  positions = [],
  { today = new Date().toISOString().slice(0, 10), currency = "USD" } = {},
) {
  const included = positions.filter(
    (position) => (position.currency || "USD") === currency,
  );
  const buckets = [
    {
      key: "0-30",
      label: "0–30 days",
      quantity: 0,
      costBasis: 0,
      currentValue: 0,
    },
    {
      key: "31-90",
      label: "31–90 days",
      quantity: 0,
      costBasis: 0,
      currentValue: 0,
    },
    {
      key: "91-180",
      label: "91–180 days",
      quantity: 0,
      costBasis: 0,
      currentValue: 0,
    },
    {
      key: "181+",
      label: "181+ days",
      quantity: 0,
      costBasis: 0,
      currentValue: 0,
    },
    {
      key: "unknown",
      label: "Date missing",
      quantity: 0,
      costBasis: 0,
      currentValue: 0,
    },
  ];
  const bucketFor = (date) => {
    const days = date ? holdingDays(date, today) : null;
    if (days === null) return buckets[4];
    if (days <= 30) return buckets[0];
    if (days <= 90) return buckets[1];
    if (days <= 180) return buckets[2];
    return buckets[3];
  };
  let unknownBasisQuantity = 0;
  for (const position of included) {
    const price =
      position.price === null || position.price === undefined
        ? null
        : Number(position.price);
    const lots = (position.lots || []).filter(
      (lot) => Number(lot.quantityRemaining) > 0,
    );
    const agingRows = lots.length
      ? lots.map((lot) => ({
          date: lot.acquiredAt,
          quantity: Number(lot.quantityRemaining),
          costBasis:
            lot.costBasisKnown === false || lot.remainingCost == null
              ? null
              : Number(lot.remainingCost),
        }))
      : [
          {
            date: position.purchaseDate,
            quantity: Number(position.quantity || 0),
            costBasis:
              position.costBasis == null ? null : Number(position.costBasis),
          },
        ];
    for (const row of agingRows) {
      const bucket = bucketFor(row.date);
      bucket.quantity += row.quantity;
      if (row.costBasis === null) unknownBasisQuantity += row.quantity;
      else bucket.costBasis += row.costBasis;
      if (price !== null && Number.isFinite(price))
        bucket.currentValue += price * row.quantity;
    }
  }
  const valued = included
    .map((position) => ({
      name: position.name || "Unknown card",
      value:
        position.price === null || position.price === undefined
          ? null
          : Number(position.price) * Number(position.quantity || 0),
    }))
    .filter(
      (position) => position.value !== null && Number.isFinite(position.value),
    )
    .sort((left, right) => right.value - left.value);
  const totalValue = valued.reduce((sum, position) => sum + position.value, 0);
  const totalQuantity = included.reduce(
    (sum, position) => sum + Number(position.quantity || 0),
    0,
  );
  const pricedQuantity = included.reduce(
    (sum, position) =>
      sum +
      (position.price === null || position.price === undefined
        ? 0
        : Number(position.quantity || 0)),
    0,
  );
  return {
    currency,
    buckets,
    totalCostBasis: buckets.reduce((sum, bucket) => sum + bucket.costBasis, 0),
    totalValue,
    totalQuantity,
    pricedQuantity,
    unknownBasisQuantity,
    topPosition: valued[0]
      ? {
          name: valued[0].name,
          sharePercent: totalValue ? (valued[0].value / totalValue) * 100 : 0,
        }
      : null,
    topThreeSharePercent: totalValue
      ? (valued.slice(0, 3).reduce((sum, position) => sum + position.value, 0) /
          totalValue) *
        100
      : null,
    skippedCurrencyPositions: positions.length - included.length,
  };
}

export function marketAdjustedPortfolioHistory(
  snapshots,
  transactions = [],
  currency = "USD",
) {
  const normalizedCurrency = String(currency || "USD").toUpperCase();
  const byDate = new Map();
  for (const snapshot of snapshots || []) {
    const date = String(snapshot.date || snapshot.snapshotDate || "").slice(
      0,
      10,
    );
    const totalMinor = toMinorUnits(snapshot.total);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      totalMinor === null ||
      totalMinor < 0 ||
      String(snapshot.currency || normalizedCurrency).toUpperCase() !==
        normalizedCurrency
    )
      continue;
    byDate.set(date, {
      date,
      totalMinor,
      pricedItems: Math.max(0, Number(snapshot.pricedItems) || 0),
      unpricedItems: Math.max(0, Number(snapshot.unpricedItems) || 0),
      freshItems: Math.max(0, Number(snapshot.freshItems) || 0),
    });
  }
  const points = [...byDate.values()].sort((left, right) =>
    left.date.localeCompare(right.date),
  );
  if (!points.length)
    return { currency: normalizedCurrency, points: [], status: "empty" };

  const baseline = points[0];
  const cashFlowTypes = [
    "purchase",
    "sale",
    "grading_return",
    "fee",
    "trade_in",
    "trade_out",
    "adjustment",
  ];
  const undatedCashFlow = (transactions || []).some(
    (transaction) =>
      cashFlowTypes.includes(transaction.type) &&
      String(transaction.currency || normalizedCurrency).toUpperCase() ===
        normalizedCurrency &&
      !/^\d{4}-\d{2}-\d{2}$/.test(String(transaction.date || "")),
  );
  const flows = (transactions || [])
    .filter(
      (transaction) =>
        /^\d{4}-\d{2}-\d{2}$/.test(String(transaction.date || "")) &&
        String(transaction.currency || normalizedCurrency).toUpperCase() ===
          normalizedCurrency,
    )
    .map((transaction) => {
      const type = transaction.type;
      const amount =
        type === "sale"
          ? transaction.netProceeds
          : ["purchase", "grading_return", "fee"].includes(type)
            ? transaction.totalCost
            : 0;
      const amountMinor = toMinorUnits(amount);
      return {
        date: transaction.date,
        type,
        amountMinor,
        contributionMinor:
          amountMinor === null
            ? null
            : type === "sale"
              ? -amountMinor
              : amountMinor,
        understood: [
          "purchase",
          "sale",
          "grading_return",
          "grading_submission",
          "position_split",
          "fee",
        ].includes(type),
      };
    });

  const historyPoints = points.map((point) => {
    const periodFlows = flows.filter(
      (flow) => flow.date > baseline.date && flow.date <= point.date,
    );
    const unknownFlow =
      undatedCashFlow ||
      periodFlows.some(
        (flow) =>
          !flow.understood ||
          (["purchase", "sale", "grading_return", "fee"].includes(flow.type) &&
            flow.amountMinor === null),
      );
    const completeCoverage =
      baseline.unpricedItems === 0 &&
      point.unpricedItems === 0 &&
      baseline.freshItems >= baseline.pricedItems &&
      point.freshItems >= point.pricedItems;
    const netContributionMinor = periodFlows.reduce(
      (sum, flow) => sum + (flow.contributionMinor || 0),
      0,
    );
    const marketChangeMinor =
      completeCoverage && !unknownFlow
        ? point.totalMinor - baseline.totalMinor - netContributionMinor
        : null;
    const startTime = new Date(`${baseline.date}T00:00:00Z`).getTime();
    const endTime = new Date(`${point.date}T00:00:00Z`).getTime();
    const duration = endTime - startTime;
    const weightedFlows = periodFlows.reduce((sum, flow) => {
      if (flow.contributionMinor === null || duration <= 0) return sum;
      const flowTime = new Date(`${flow.date}T00:00:00Z`).getTime();
      const weight = Math.max(0, Math.min(1, (endTime - flowTime) / duration));
      return sum + flow.contributionMinor * weight;
    }, 0);
    const denominator = baseline.totalMinor + weightedFlows;
    return {
      ...point,
      netContributionMinor,
      marketChangeMinor,
      returnPercent:
        marketChangeMinor === null || denominator <= 0
          ? null
          : (marketChangeMinor / denominator) * 100,
      completeCoverage,
      unknownFlow,
    };
  });
  const latest = historyPoints.at(-1);
  return {
    currency: normalizedCurrency,
    points: historyPoints,
    status:
      historyPoints.length < 2
        ? "baseline"
        : latest.marketChangeMinor === null
          ? "incomplete"
          : "ready",
    baseline,
    latest,
  };
}

export function rebasePortfolioSnapshots(snapshots, currentTotal) {
  const rows = Array.isArray(snapshots) ? snapshots : [];
  const parsedTotal = Number(currentTotal);
  const targetMinor = Number.isFinite(parsedTotal)
    ? Math.round(parsedTotal * 100)
    : null;
  if (!rows.length || targetMinor === null || targetMinor < 0) return rows;

  let lastIndex = -1;
  let lastMinor = null;
  let latestDate = "";
  for (let index = 0; index < rows.length; index += 1) {
    const value = toMinorUnits(rows[index]?.total);
    const date = String(
      rows[index]?.date || rows[index]?.snapshotDate || "",
    ).slice(0, 10);
    if (
      value !== null &&
      value > 0 &&
      (/^\d{4}-\d{2}-\d{2}$/.test(date) ? date >= latestDate : lastIndex < 0)
    ) {
      lastIndex = index;
      lastMinor = value;
      if (date) latestDate = date;
    }
  }
  if (lastIndex < 0 || lastMinor === null) return rows;

  const ratio = targetMinor / lastMinor;
  return rows.map((row, index) => {
    const value = toMinorUnits(row?.total);
    if (value === null) return row;
    const totalMinor =
      index === lastIndex
        ? targetMinor
        : Math.max(0, Math.round(value * ratio));
    return { ...row, total: totalMinor / 100 };
  });
}
