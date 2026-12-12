import { canonicalCollectorNumber, canonicalLanguage, gradeLabelKey, MARKET_GRADERS } from "./identity.js";
import { completedSalePriceHistory } from "./price-history.js";
import { matchesJapanesePrinting, matchesEnglishPrinting, classicCollectionNumber } from "./market-catalog.js";

// The bucket is only a read optimization. It is never proof that two cards match.
export const SALES_BUCKET = /^(?:en|ja|de|fr|it|es|pt|ko|th|id|zh-cn|zh-tw)\.[a-z]{0,4}\d{1,4}[a-z]?\.(?:raw\.0|(?:psa|bgs|cgc|tag|sgc|ace|dsg|gsg|ksa|pgs)\.(?:10|[1-9](?:\.5)?))$/;
const TRADE_ID = /^([1-9A-HJ-NP-Za-km-z]{85,88}):\d{1,3}$/;
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const normalized = value => String(value ?? "").normalize("NFKC").toLowerCase()
  .replace(/[’‘]/g, "'").replace(/é/g, "e").replace(/\s+/g, " ").trim();
const setKey = value => normalized(value)
  .replace(/\s+and\s+/g, " & ")
  .replace(/^(?:sword & shield|scarlet & violet|sun & moon|black & white|xy)(?:\s*[-:]\s*|\s+)(?=\S)/, "")
  .replace(/^(?:pokemon )?card 151$|^pokemon 151$/, "151")
  .replace(/^ex fire red & leaf green$/, "ex firered & leafgreen");
const numberKey = value => canonicalCollectorNumber(value).split("/")[0];
function printedNumber(context) {
  const number = canonicalCollectorNumber(context.number);
  return number.startsWith("cc0") && canonicalLanguage(context.language) === "en"
    ? classicCollectionNumber(context.canonicalId, setKey(context.set), number) : number;
}

export function marketBucket(context) {
  if (context?.identityStatus !== "exact" || context.promoType !== "none" || !context.canonicalId ||
      !context.name || !context.set || !context.variant || context.catalogMatchPending ||
      !["holofoil", "reverse_holofoil", "non_holo"].includes(context.finish) ||
      !["unlimited", "first_edition", "shadowless"].includes(context.edition)) return null;
  const raw = context.cardState === "raw";
  if (!raw && (!MARKET_GRADERS.includes(context.grader) || typeof context.qualifier !== "string")) return null;
  const key = [canonicalLanguage(context.language), numberKey(printedNumber(context)), raw ? "raw" : context.grader,
    raw ? 0 : Number(context.grade)].join(".").toLowerCase();
  return SALES_BUCKET.test(key) ? key : null;
}

export function settlementUrl(id) {
  const signature = typeof id === "string" && TRADE_ID.exec(id)?.[1];
  return signature ? "https://explorer.solana.com/tx/" + signature : null;
}

function printingMatches(context, row) {
  const local = printedNumber(context);
  const recorded = canonicalCollectorNumber(row.number);
  if (!local || local.split("/")[0] !== recorded.split("/")[0]) return false;
  if (context.finish !== row.finish || context.edition !== row.edition ||
      !Number.isInteger(row.year) || (context.year && Number(context.year) !== row.year)) return false;
  const card = {number:local, name:normalized(context.name), set:setKey(context.set)};
  const sale = {number:recorded, name:normalized(row.name), set:setKey(row.set)};
  if (row.language === "en") {
    if (!matchesEnglishPrinting(context.canonicalId, row.year, card, sale)) return false;
  } else {
    if (local.includes("/") && recorded.includes("/") && local !== recorded) return false;
    if (row.language === "ja") {
      if (!matchesJapanesePrinting(context.canonicalId, row.year, card, sale, setKey)) return false;
    } else if (card.name !== sale.name || card.set !== sale.set) return false;
  }
  const variant = normalized(context.variant).replace(/[-_]/g, " ");
  if (/\b(?:promo|stamp(?:ed)?|staff|prerelease|jumbo|edition error|deck|cosmos?|cracked ice|parallel|metal|misprint|sample|non tcg|error)\b/.test(variant)) return false;
  const special = /\bmaster ?ball\b/.test(variant) ? "master ball" : /\bpoke ?ball\b/.test(variant) ? "poke ball" : "";
  // The same reverse slot may exist in several patterns. No generic fallback.
  return special === row.special && (!special || context.finish === "reverse_holofoil");
}

export function matchingMarketSales(context, rows, now = Date.now()) {
  const bucket = marketBucket(context);
  if (!bucket || !Array.isArray(rows) || !Number.isFinite(now)) return [];
  const unique = new Map();
  for (const row of rows) {
    if (!row || typeof row !== "object" || typeof row.mint !== "string" || !MINT.test(row.mint) ||
        !settlementUrl(row.id) || !["purchase", "offer"].includes(row.saleType) ||
        [row.language, numberKey(row.number), String(row.grader).toLowerCase(), row.grade].join(".") !== bucket ||
        row.language !== canonicalLanguage(context.language) || !printingMatches(context, row)) continue;
    if (context.cardState === "raw" ? row.grader !== "RAW" || row.grade !== "0" || row.qualifier !== ""
        : row.grader !== context.grader || row.grade !== String(Number(context.grade)) ||
          gradeLabelKey(row.qualifier) !== gradeLabelKey(context.qualifier)) continue;
    const soldTime = Date.parse(row.soldAt);
    if (!Number.isFinite(soldTime) || soldTime > now || soldTime < Date.UTC(2021, 0, 1) ||
        new Date(soldTime).toISOString().replace(".000Z", "Z") !== row.soldAt) continue;
    const sol = row.currency === "SOL" && (row.venue === "tensor" ||
      (row.venue === "magiceden" && row.saleType === "purchase"));
    if (!sol && (row.venue !== "collectorcrypt" || row.currency !== "USDC")) continue;
    const units = sol ? row.lamports : row.micros;
    if (!Number.isSafeInteger(units) || units <= 0 || units > 1e14) continue;
    const settledAmount = units / (sol ? 1e9 : 1e6);
    const validRate = Number.isFinite(row.usdRate) && (sol
      ? row.usdRate >= 0.01 && row.usdRate <= 10000 : row.usdRate >= 0.95 && row.usdRate <= 1.05);
    const converted = validRate ? Math.round(settledAmount * row.usdRate * 100) / 100 : null;
    const sale = {
      transactionKey: row.venue + ":" + row.id, sourceMarket: row.venue,
      sourceUrl: settlementUrl(row.id), mint: row.mint, soldAt: row.soldAt, soldTime,
      settledAmount, settledCurrency: row.currency, amount: converted > 0 ? converted : null, currency: "USD",
    };
    const prior = unique.get(row.id);
    if (prior === undefined) unique.set(row.id, sale);
    else if (JSON.stringify(prior) !== JSON.stringify(sale)) unique.set(row.id, null);
  }
  return Array.from(unique.values()).filter(Boolean).sort((a, b) => b.soldTime - a.soldTime || a.transactionKey.localeCompare(b.transactionKey));
}

export function marketName(source) {
  return { ebay: "eBay", collectorcrypt: "Collector Crypt", magiceden: "Magic Eden", tensor: "Tensor" }[source] || source;
}

// Recalculate medians from individual transactions, never from a median of medians.
export function combineSaleHistory(points, marketSales) {
  const observed = new Map();
  for (const sale of marketSales) {
    if (sale.amount == null) continue;
    observed.set(sale.transactionKey, {
      amount: sale.amount, currency: "USD", recordedAt: sale.soldAt, provider: marketName(sale.sourceMarket),
      providerVariantId: sale.transactionKey, sourceUrl: sale.sourceUrl,
      settledAmount: sale.settledAmount, settledCurrency: sale.settledCurrency,
      granularity: "transaction",
    });
  }
  if (!observed.size) return points;
  for (const point of points) {
    if (point.currency !== "USD" || !point.observations?.length) return points;
    for (const sale of point.observations) observed.set(sale.providerVariantId, sale);
  }
  const combined = completedSalePriceHistory({
    eligibleEvidenceIds: [...observed.keys()],
    evidence: Array.from(observed, ([transactionKey, sale]) => ({
      transactionKey, amount: sale.amount, soldAt: sale.recordedAt, currency: sale.currency,
    })),
  });
  return combined.points.map(point => ({ ...point, provider: "Market sales", observations: point.saleIds.map(id => observed.get(id)) }));
}
