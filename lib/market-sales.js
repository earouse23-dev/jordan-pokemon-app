import { canonicalCollectorNumber, canonicalLanguage, gradeLabelKey, MARKET_GRADERS } from "./identity.js";
import { completedSalePriceHistory } from "./price-history.js";
import { matchesJapanesePrinting, matchesEnglishPrinting, classicCollectionNumber } from "./market-catalog.js";

// The bucket is only a read optimization. It is never proof that two cards match.
export const SALES_BUCKET = /^(?:en|ja|de|fr|it|es|pt|ko|th|id|zh-cn|zh-tw)\.[a-z]{0,4}\d{1,4}[a-z]?\.(?:raw\.0|(?:psa|bgs|cgc|tag|sgc|ace|dsg|gsg|ksa|pgs)\.(?:10|[1-9](?:\.5)?))$/;
const TRADE_ID = /^([1-9A-HJ-NP-Za-km-z]{85,88}):\d{1,3}$/;
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const SEALED_REFERENCE = /^sealed\.[1-9]\d{0,9}$/;
export const TOKYO_REFERENCE = /^tokyo\.m(?:4|5|6a?)\.[1-9]\d{0,2}$/;
// Ungraded prices are identified by a Japanese set and its printed number.
const TOKYO_SETS = [
  ["m4", 83, 120, "ニンジャスピナー", "ninja spinner"],
  ["m5", 81, 118, "アビスアイ", "abyss eye"],
  ["m6", 76, 113, "ストームエメラルダ", "storm emeralda"],
  ["m6a", 103, 176, "30th celebration"],
];
const STORE_CURRENCY = { US:"USD", CA:"CAD", UK:"GBP", AU:"AUD", EU:"EUR", SG:"SGD" };
const INDEX_PATH = /^\/card\/pokemon\/[a-z0-9-]{1,90}\/[a-zA-Z0-9-]{1,128}-[a-f0-9]{8}$/;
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

// References have no verifiable settlement receipt. Keep them out of
// matchingMarketSales, portfolio values, MICA Price, alerts and sale counts.
export function marketReferenceKey(context) {
  if (context?.cardState === "sealed") {
    const key = "sealed." + context.tcgplayerId;
    return SEALED_REFERENCE.test(key) && !context.catalogMatchPending ? key : null;
  }
  const bucket = marketBucket(context);
  if (!bucket || canonicalLanguage(context.language) !== "ja" || context.edition !== "unlimited" ||
      context.finish === "reverse_holofoil" || (context.year && +context.year !== 2026) ||
      /stamp|promo|prerelease|staff|master.?ball|pok[eé].?ball|mirror|deck|error/i.test(context.variant)) return bucket;
  const [num, count, extra] = canonicalCollectorNumber(context.number).split("/");
  const set = TOKYO_SETS.find(([, , , ...names]) => names.includes(setKey(context.set)));
  if (!set || !/^[1-9]\d{0,2}$/.test(num) || +num > set[2] || extra !== undefined ||
      (count !== undefined && +count !== set[1])) return bucket;
  const id = /^tcgdex:ja:([a-z0-9]+)-(\d+)$/i.exec(context.canonicalId);
  if (id && (id[1].toLowerCase() !== set[0] || +id[2] !== +num)) return bucket;
  return `tokyo.${set[0]}.${num}`;
}

// The guide describes ungraded, market-wide products. Pick a single printing
// by full identity even if the marketplace happens to group several together.
export function guidePrintings(context) {
  if (!context || context.identityStatus !== "exact" || context.catalogMatchPending ||
      context.promoType !== "none" || !context.name || !context.number || !context.set ||
      !["en", "fr", "ja", "zh-cn"].includes(canonicalLanguage(context.language)) ||
      !["unlimited","first_edition","shadowless"].includes(context.edition)) return [];
  const finish = { holofoil:"holo", non_holo:"non-holo", reverse_holofoil:"reverse-holo" }[context.finish];
  if (typeof finish !== "string") return [];
  const variant = normalized(context.variant).replace(/[-_]/g," ");
  if (!variant || /\b(?:stamp|stamped|first place|winner|staff|promo|prerelease|jumbo|signed|deck|error|parallel|cosmos|cracked ice|metal|mirror|misprint|sample)\b/.test(variant)) return [];
  const pattern = /master ?ball/.test(variant) ? "master-ball" : /poke ?ball/.test(variant) ? "poke-ball" : null;
  if (pattern) return finish === "reverse-holo" && context.edition === "unlimited" ? [pattern] : [];
  if (context.edition === "first_edition") return ["first-edition-" + finish];
  if (context.edition === "shadowless") return ["shadowless-" + finish];
  return ["unlimited-" + finish, finish];
}

export function matchedGuideTracks(context, data, now = Date.now()) {
  const product = data?.product;
  const variants = guidePrintings(context);
  if (!variants.length || !product || !Array.isArray(data.days) || !data.days.length || data.days.length > 7305 ||
      canonicalLanguage(context.language) !== product.language || !Array.isArray(product.sets) || !Array.isArray(product.names) ||
      !product.sets.some(title => setKey(title) === setKey(context.set)) ||
      !product.names.some(title => normalized(title) === normalized(context.name)) ||
      !product.number || numberKey(product.number) !== numberKey(context.number)) return [];
  const local = canonicalCollectorNumber(context.number), recorded = canonicalCollectorNumber(product.number);
  if (local.includes("/") && recorded.includes("/") && local !== recorded) return [];
  const matches = variants.filter(key => (!product.variant || product.variant === key) && data.copies?.[key]);
  if (matches.length !== 1) return [];
  const tracks = data.copies[matches[0]];
  return [["tcgplayer","TCGplayer","USD"],["cardmarket","Cardmarket","EUR"]].flatMap(([key, label, currency]) => {
    const amounts = tracks[key];
    if (!Array.isArray(amounts) || amounts.length !== data.days.length) return [];
    const points = [];
    for (let i = 0; i < amounts.length; i++) {
      const day = data.days[i], amount = amounts[i];
      if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
          day < "1996-01-01" || (i && data.days[i-1] >= day) || new Date(day).toISOString().slice(0,10) !== day) return [];
      if (amount === null || Date.parse(day) > now) continue;
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1e8) return [];
      points.push({ recordedAt:day, amount, currency });
    }
    return points.length ? [{ label, currency, points }] : [];
  });
}

function referenceMatches(context, row) {
  if (!row || !context.language || row.language !== canonicalLanguage(context.language)) return false;
  if (row.source === "tokyo") {
    const key = marketReferenceKey(context);
    return TOKYO_REFERENCE.test(key) && row.currency === "JPY" &&
      key === `tokyo.${normalized(row.code)}.${row.number}` &&
      [row.name, row.nameEn].some(name => name && normalized(name) === normalized(context.name));
  }
  const sameProduct = /^[1-9]\d{0,9}$/.test(row.sku) && row.sku === String(context.tcgplayerId) &&
    normalized(context.name) === normalized(row.name);
  if (context.cardState === "sealed") {
    return row.source === "tcgprices" && sameProduct && ["en","ja"].includes(row.language) &&
      Object.hasOwn(STORE_CURRENCY, row.market) && STORE_CURRENCY[row.market] === row.currency;
  }
  if (typeof row.path !== "string" || !INDEX_PATH.test(row.path) || row.finish !== context.finish ||
      numberKey(row.number) !== numberKey(context.number)) return false;
  if (context.cardState === "raw") {
    const number = canonicalCollectorNumber(row.number);
    return row.source === "tcgplayer" && row.currency === "USD" && row.language === "en" && sameProduct &&
      setKey(context.set) === setKey(row.set) && (!number.includes("/") || !String(context.number).includes("/") ||
        canonicalCollectorNumber(context.number) === number) && row.grader === "RAW" && row.grade === "0" &&
      context.edition === "unlimited" && !/stamp|promo|prerelease|staff|cosmos|master.?ball|pok[eé].?ball|cracked|metal|deck|error/i.test(context.variant) &&
      ["Near Mint","Lightly Played","Moderately Played","Heavily Played","Damaged"].includes(context.condition) &&
      context.condition === row.condition;
  }
  return context.cardState === "graded" && ["en","ja"].includes(row.language) &&
    ((row.language === "ja" && row.source === "site_s" && row.currency === "JPY") ||
      (row.source === "site_a" && row.currency === "USD")) &&
    row.grader === context.grader && row.grade === String(Number(context.grade)) &&
    gradeLabelKey(row.qualifier) === gradeLabelKey(context.qualifier) && printingMatches(context, row);
}

export function matchingReferences(context, series, now = Date.now()) {
  if (!marketReferenceKey(context) || !Array.isArray(series) || !Number.isFinite(now)) return [];
  const matches = [];
  for (const row of series) {
    if (!referenceMatches(context, row) || !Array.isArray(row.points)) continue;
    const tokyo = row.source === "tokyo";
    if (tokyo && (!/^\d{4}-\d{2}-\d{2}$/.test(row.asOf) || !(Date.parse(row.asOf) <= now + 9 * 3600_000) ||
        new Date(row.asOf).toISOString().slice(0, 10) !== row.asOf ||
        (row.buyback != null && (!Number.isSafeInteger(row.buyback) || row.buyback <= 0 || row.buyback >= 1e10)))) continue;
    const retail = row.source === "tcgprices";
    const points = [];
    const seen = new Set();
    for (const point of row.points) {
      if (!Array.isArray(point) || point.length !== (retail ? 3 : 2)) continue;
      const [day, amount, stores] = point;
      if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
          !(Date.parse(day) <= now + (tokyo ? 9 * 3600_000 : 0)) || (tokyo && day > row.asOf) ||
          day < "1996-01-01" || new Date(day).toISOString().slice(0, 10) !== day ||
          !Number.isSafeInteger(amount) || amount <= 0 || amount >= 1e10 ||
          (retail && (!Number.isInteger(stores) || stores < 1 || stores > 99999))) continue;
      const key = day + ":" + amount;
      if (seen.has(key)) continue;
      seen.add(key);
      points.push({ recordedAt: day, amount: amount / (row.currency === "JPY" ? 1 : 100), currency: row.currency, stores });
    }
    if (points.length) matches.push({ ...row, points: points.sort((a,b) => a.recordedAt.localeCompare(b.recordedAt)) });
  }
  return matches;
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
      ...(converted > 0 && row.usdRateSource === "frankfurter" ? { usdRateSource: "frankfurter" } : {}),
      ...(row.printingSource === "cardcorpus" ? { printingSource:"cardcorpus" } : {}),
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
