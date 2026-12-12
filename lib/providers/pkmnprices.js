import { normalizeCatalogName as catalogSearchName } from "./tcgdex.js";
import { pkmnPricesRequests } from "../pkmnprices-requests.js";
import { canonicalFinish, canonicalLanguage, gradeLabelKey, MARKET_GRADERS, selectVariantOption } from "../identity.js";
import { priceTrendPreview } from "../price-history.js";
const API_URL = "https://api.pkmnprices.com/v1";
const MAX_RETRY_DELAY_MS = 2_000;

function finiteAmount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function comparable(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function finishFromVariant(value) {
  const variant = String(value || "").toLowerCase();
  if (
    variant.includes("1st") &&
    (variant.includes("holo") || variant.includes("foil"))
  )
    return "1stEditionHolofoil";
  if (variant.includes("1st")) return "1stEditionNormal";
  if (variant.includes("reverse")) return "reverseHolofoil";
  if (variant.includes("holo") || variant.includes("foil")) return "holofoil";
  return "normal";
}

function sourceProvider(value) {
  const source = String(value || "").toLowerCase();
  if (source.includes("cardmarket")) return "cardmarket";
  if (source.includes("ebay")) return "ebay";
  return "tcgplayer";
}

function sourceCurrency(value) {
  return sourceProvider(value) === "cardmarket" ? "EUR" : "USD";
}

function selectCard(cards, lookup) {
  const unique = [
    ...new Map(cards.map((card) => [String(card.id), card])).values(),
  ];
  // Matching printed facts must identify one provider card, never a first-result guess.
  return unique.length === 1 ? unique[0] : null;
}

// This Japanese Neo printing carries Pokédex No. 250. The provider leaves its number blank.
function isUnnumberedNeoHoOh(card, lookup) {
  return card.id === 128475 && card.name === "Ho-Oh" && card.set?.name === "Awakening Legends" &&
    !card.number && providerLanguage(lookup.language) === "Japanese" &&
    (!lookup.number || String(lookup.number) === "250");
}

export function matchesPkmnPricesIdentity(card, lookup) {
  if (!card || !lookup) return false;
  const number = (value) => collectorPart(String(value || "").split("/")[0]);
  const name = (value, printedNumber, total, printedName = false) => {
    const suffix = /\s+-\s+(\d+)\/(\d+)$/.exec(String(value || ""));
    const text = String(
      suffix &&
        number(suffix[1]) === number(printedNumber) &&
        number(suffix[2]) === number(total)
        ? String(value).slice(0, suffix.index)
        : value || "",
    );
    const printed = text.replace(/\s+\((\d+)\)$/, (suffix, n) =>
      number(n) === number(printedNumber) ? "" : suffix,
    );
    return comparable(catalogSearchName(
      printedName
        ? printed.replace(
            /\s+\((?:Alternate Full Art|Alternate Art Secret|Full Art|Secret)\)$/i,
            "",
          )
        : printed,
    ));
  };
  const set = (value) =>
    comparable(
      String(value || "")
        .replace(/^(?:SV\d*|SWSH\d*|SM\d*|XY\d*|ME\d*(?:\.\d+)?)\s*(?::| -)\s*/i, "")
        .replace(/^Scarlet\s*&\s*Violet\s+(?=151$)/i, ""),
    );
  const wantedName = name(
    lookup.name,
    lookup.number,
    String(lookup.number || "").split("/")[1],
  );
  const wantedSet = set(lookup.set || lookup.setName);
  const wantedNumber = number(lookup.number);
  const cardName = name(card.name, card.number, card.total_set_number);
  const cardSet = set(card.set?.name || card.set_name);
  const cardNumber = number(card.number);
  if (!wantedName && !wantedSet && !wantedNumber) return true;
  if (wantedNumber && cardNumber !== wantedNumber && !isUnnumberedNeoHoOh(card, lookup)) return false;
  if (wantedSet && cardSet !== wantedSet) return false;
  const wantedTotal = collectorTotal(wantedNumber, String(lookup.number || "").split("/")[1]);
  const cardTotal = collectorTotal(cardNumber, card.total_set_number || String(card.number || "").split("/")[1]);
  if (wantedTotal && cardTotal && wantedTotal !== cardTotal) return false;
  // Provider art annotations aren't printed names; exact set/number/total and
  // the caller's unique-candidate check still identify the card.
  if (
    wantedName &&
    cardName !== wantedName &&
    !(
      wantedSet &&
      wantedNumber &&
      wantedTotal &&
      cardTotal === wantedTotal &&
      name(card.name, card.number, card.total_set_number, true) === wantedName
    )
  )
    return false;
  if (
    lookup.language &&
    card.language &&
    providerCardLanguage(lookup.language) !==
      providerCardLanguage(card.language)
  )
    return false;
  return true;
}

function safeSaleUrl(value) {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const ebayDomains = [
      "ebay.com",
      "ebay.ca",
      "ebay.de",
      "ebay.fr",
      "ebay.it",
      "ebay.es",
      "ebay.at",
      "ebay.be",
      "ebay.ch",
      "ebay.ie",
      "ebay.nl",
      "ebay.pl",
      "ebay.co.uk",
      "ebay.com.au",
    ];
    const trusted = ebayDomains.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
    );
    return url.protocol === "https:" && trusted ? url.toString() : null;
  } catch {
    return null;
  }
}

function ebayItemId(url) {
  const safe = safeSaleUrl(url);
  return safe && new URL(safe).pathname.match(/^\/itm\/(?:[^/]+\/)?(\d+)\/?$/)?.[1];
}

function safeCardmarketUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      /(^|\.)cardmarket\.com$/i.test(url.hostname)
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function providerLanguage(value) {
  const language = canonicalLanguage(value);
  return (
    {
      en: "English",
      ja: "Japanese",
      jp: "Japanese",
      de: "German",
      fr: "French",
      es: "Spanish",
      it: "Italian",
      pt: "Portuguese",
    }[language] || String(value || "English")
  );
}

function providerCardLanguage(value) {
  const language = providerLanguage(value);
  return language;
}

function providerSealedLanguage(value) {
  const language = String(value || "en").toLowerCase();
  if (language === "ja" || language === "jp" || language === "japanese")
    return "jp";
  if (language === "de" || language === "german") return "de";
  return "en";
}

function providerPrinting(value) {
  const finish = finishFromVariant(value);
  if (finish === "1stEditionHolofoil") return "1st Edition Holofoil";
  if (finish === "1stEditionNormal") return "1st Edition";
  if (finish === "reverseHolofoil") return "Reverse Holofoil";
  if (finish === "holofoil") return "Holofoil";
  return "Normal";
}

export function normalizePkmnPricesCard(
  card,
  historyRows = [],
  retrievedAt = new Date().toISOString(),
  clientId = null,
  historyStatus = "live",
  capabilityStatuses = {},
) {
  const quotes = [];
  const history = [];

  for (const price of Array.isArray(card?.prices) ? card.prices : []) {
    const provider = sourceProvider(price.source);
    const currency = String(
      price.currency || sourceCurrency(price.source),
    ).toUpperCase();
    const finish = finishFromVariant(price.variant);
    const providerVariantId = [
      card.id,
      provider,
      price.condition || "",
      price.variant || "",
      price.grader || "",
      price.grade || "",
      ...(price.grade_qualifier ? [price.grade_qualifier] : []),
    ].join(":");
    const baseQuote = {
      provider,
      aggregator: "pkmnprices",
      market: provider,
      providerProductId: String(card.id || ""),
      providerVariantId,
      currency,
      region: provider === "cardmarket" ? "EU" : "US",
      condition: price.condition || null,
      finish,
      printing: price.variant || null,
      language: card.language || "English",
      gradingCompany: price.grader || null,
      gradeQualifier: price.grade_qualifier ?? null,
      grade: price.grade == null ? null : String(price.grade),
      observedAt: price.created_at || price.updated_at || null,
      retrievedAt,
      providerUrl:
        provider === "cardmarket"
          ? safeCardmarketUrl(card.cardmarket_url)
          : null,
      attribution: `${provider === "cardmarket" ? "Cardmarket" : provider === "ebay" ? "eBay sold" : "TCGplayer"} pricing via PkmnPrices`,
      derivation: "aggregated",
      quality: {
        direct: false,
        aggregator: "pkmnprices",
        source: price.source || provider,
      },
    };

    for (const [field, priceType] of Object.entries({
      market_price: "market",
      avg: "average",
      average: "average",
      low: "low",
      low_price: "low",
      high: "high",
      high_price: "high",
    })) {
      const amount = finiteAmount(price[field]);
      if (amount === null) continue;
      quotes.push({
        ...baseQuote,
        priceType,
        amount,
        quality: { ...baseQuote.quality, field },
      });
    }
  }

  for (const point of Array.isArray(historyRows) ? historyRows : []) {
    if (!point || typeof point !== "object") continue;
    const amount = finiteAmount(
      point.avg ?? point.average ?? point.market_price,
    );
    const date =
      typeof point.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(point.date)
        ? new Date(`${point.date}T00:00:00Z`)
        : null;
    const recordedAt =
      date &&
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === point.date
        ? date.toISOString()
        : null;
    if (amount === null || !recordedAt) continue;
    const provider = sourceProvider(point.source);
    history.push({
      provider,
      providerVariantId: [
        card.id,
        provider,
        point.condition || "",
        point.variant || "",
        point.grader || "",
        point.grade || "",
        ...(point.grade_qualifier ? [point.grade_qualifier] : []),
      ].join(":"),
      currency: String(
        point.currency || sourceCurrency(point.source),
      ).toUpperCase(),
      condition: point.condition || null,
      finish: finishFromVariant(point.variant),
      gradingCompany: point.grader || null,
      gradeQualifier: point.grade_qualifier ?? null,
      grade: point.grade == null ? null : String(point.grade),
      amount,
      low: finiteAmount(point.low),
      high: finiteAmount(point.high),
      recordedAt,
      granularity: "day",
      quality: {
        aggregator: "pkmnprices",
        // History rows are daily snapshots, not completed-sale observations.
        // PkmnPrices removed sale_count because it was commonly misread as
        // sales volume, so deliberately do not normalize or persist it.
        sampleSize: null,
      },
    });
  }

  return {
    providerCardId: clientId || String(card.id || ""),
    providerCanonicalId: String(card.id || ""),
    externalIds: {
      pkmnprices: card.id || null,
      tcgplayer: card.tcg_player_id || null,
      ...(card.cardmarket_product_id ? { cardmarket: card.cardmarket_product_id } : {}),
    },
    name: card.name || "",
    setName: card.set?.name || "",
    collectorNumber: card.number || "",
    rarity: card.rarity || null,
    artist: card.artist || null,
    language: card.language || "English",
    images: { small: card.image_url || null, large: card.image_url || null },
    metadata: {
      setId: card.set?.id == null ? null : String(card.set.id),
      totalSetNumber:
        card.total_set_number == null ? null : String(card.total_set_number),
      hp: Number.isFinite(Number(card.hp)) ? Number(card.hp) : null,
      stage: card.stage || null,
      cardType: card.card_type || null,
      weakness: card.weakness || null,
      resistance: card.resistance || null,
      retreatCost: Number.isFinite(Number(card.retreat_cost))
        ? Number(card.retreat_cost)
        : null,
      energyTypes: Array.isArray(card.energy_type)
        ? card.energy_type.filter(Boolean).map(String)
        : [],
      ability: card.ability || null,
      attacks: Array.isArray(card.attacks)
        ? card.attacks.filter(Boolean).map(String)
        : [],
      flavorText: card.flavor_text || null,
      cardmarketUrl: safeCardmarketUrl(card.cardmarket_url),
    },
    quotes,
    history,
    variantOptions: [
      ...new Set((card.prices || []).map((p) => p.variant).filter(Boolean)),
    ].map((variant) => ({
      id: `pkmnprices:${card.id}:${variant}`,
      label: variant,
      finish: canonicalFinish(variant),
      edition: /\b(?:1st|first)\s*edition\b/i.test(variant)
        ? "first_edition"
        : /shadowless/i.test(variant)
          ? "shadowless"
          : "unlimited",
      promoType: /\bpromos?\b/i.test(card.set?.name || "") ? "promo" : "none",
      language: card.language || "English",
      status: "exact",
      metadata: { identityEvidence: "pkmnprices_printing" },
    })),
    historyStatus,
    capabilities: {
      current: quotes.length ? "live" : "missing",
      raw: quotes.some((quote) => !quote.gradingCompany) ? "live" : "missing",
      graded: quotes.some((quote) => quote.gradingCompany) ? "live" : "missing",
      history: historyStatus,
      eur:
        capabilityStatuses.eur ||
        (quotes.some((quote) => quote.currency === "EUR") ? "live" : "missing"),
      completedSales: "not_requested",
      askingPrices: "not_requested",
      sealed: "not_requested",
    },
  };
}

function saleGrade(value) {
  return String(value ?? "").trim().replace(/^(\d{1,2})\.0+$/, "$1");
}

export function normalizePkmnPricesSale(sale) {
  const amount = finiteAmount(sale?.price);
  if (amount === null || !sale?.sold_at) return null;
  const currency = String(sale.currency || "")
    .trim()
    .toUpperCase();
  return {
    provider: "pkmnprices",
    source: "ebay",
    providerSaleId: String(sale.ebay_listing_id || sale.id || ""),
    title: String(sale.title || ""),
    amount,
    currency: /^[A-Z]{3}$/.test(currency) ? currency : null,
    soldAt: String(sale.sold_at),
    gradingCompany: sale.grader || null,
    grade: sale.grade == null ? null : saleGrade(sale.grade),
    gradeQualifier: String(sale.grade_qualifier || "").trim() || null,
    language: String(sale.language || "").trim() || null,
    printing: sale.variant || null,
    attribution: ["exact", "shared", "unknown"].includes(sale.attribution)
      ? sale.attribution
      : "unknown",
    ingestedAt: sale.ingested_at || null,
    updatedAt: sale.updated_at || null,
    conditionScope: "not_provided",
    saleType: sale.sale_type || null,
    sourceUrl: safeSaleUrl(sale.listing_url),
  };
}

export function comparableSalePrinting(value) {
  const printing = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[_·-]+/g, " ")
    .replace(/\s+/g, " ");
  // Only explicit aliases are equivalent. Do not collapse stamps or other
  // special printings into the ordinary holo or reverse-holo finish.
  const aliases = {
    normal: "normal",
    // The provider's non-holo edition labels mirror its "1st Edition" label.
    // Keep edition in the normalized value; never map this to a holo finish.
    unlimited: "unlimited normal",
    "unlimited normal": "unlimited normal",
    "non holo": "normal",
    nonholo: "normal",
    holo: "holofoil",
    holofoil: "holofoil",
    reverse: "reverse holofoil",
    "reverse holo": "reverse holofoil",
    "reverse holofoil": "reverse holofoil",
    reverseholofoil: "reverse holofoil",
    "1st edition holofoil": "1st edition holofoil",
    "1steditionholofoil": "1st edition holofoil",
    "first edition holofoil": "1st edition holofoil",
    firsteditionholofoil: "1st edition holofoil",
    "1st edition": "1st edition normal",
    "1st edition normal": "1st edition normal",
    "1steditionnormal": "1st edition normal",
    "first edition normal": "1st edition normal",
    firsteditionnormal: "1st edition normal",
  };
  if (!printing || ["unknown", "unknown version"].includes(printing))
    return null;
  return aliases[printing] || printing;
}

export function saleMatchesLookup(sale, lookup) {
  if (!sale.sourceUrl || !sale.currency || sale.attribution !== "exact")
    return false;
  if (lookup.finish) {
    const requestedFinish = canonicalFinish(lookup.finish);
    const variantFinish = canonicalFinish(comparableSalePrinting(lookup.variant)?.replace(/^(?:(?:1st|first)\s*edition|unlimited|shadowless)\s*/i, ""));
    if (requestedFinish === "unknown" || variantFinish === "unknown" || requestedFinish !== variantFinish) return false;
  }
  if (
    sale.language &&
    providerLanguage(sale.language) !== providerLanguage(lookup.language)
  )
    return false;
  if (!saleMatchesPrinting(sale, lookup)) return false;
  const saleWords = `${sale.printing || ""} ${sale.title || ""}`.toLowerCase();
  const edition = String(lookup.edition || "").toLowerCase();
  const firstEdition = /\b(?:1st|first)[- ]*ed(?:ition)?\b/i.test(saleWords);
  if (edition === "unlimited" && firstEdition) return false;
  if (
    ["first", "1st", "first edition", "1st edition", "first_edition"].includes(
      edition,
    ) &&
    !firstEdition
  )
    return false;
  const promoType = String(lookup.promoType || "")
    .trim()
    .toLowerCase();
  const namedCampaign = promoType === "promo" && (
    lookup.name === "Pikachu with Grey Felt Hat" && String(lookup.number).split("/")[0] === "085" && /\bvan gogh\b/i.test(sale.title) ||
    lookup.name === "Umbreon" && /^067\/SV-P$/i.test(lookup.number) && /\byu nagaba\b/i.test(sale.title)
  );
  if (
    !namedCampaign && promoType &&
    promoType !== "none" &&
    !comparable(saleWords).includes(comparable(promoType))
  )
    return false;
  const title = String(sale.title || "");
  const graderTitle = normalizeSlabTitle(title).replace(/\b(?:tag[ -]+team|ace[ -]+(?:spec|trainer))\b/gi, " ");
  const titleGrades = [...graderTitle.matchAll(slabGradePattern)];
  if (!lookup.grader && /\b(?:graded|slab|slabbed)\b/i.test(title)) return false;
  // Reject a second company even when its grade is absent ("PSA 9 CGC").
  if ([...graderTitle.matchAll(slabCompanyPattern)].some(
    ([company]) => company.toUpperCase() !== String(lookup.grader || "").toUpperCase(),
  )) return false;
  if (
    titleGrades.some(
      (match) =>
        match[1].toUpperCase() !==
          String(sale.gradingCompany || "").toUpperCase() ||
        Number(match[2]) !== Number(sale.grade) ||
        match[1].toUpperCase() !== String(lookup.grader || "").toUpperCase() ||
        (lookup.grade && Number(match[2]) !== Number(lookup.grade)),
    )
  )
    return false;
  const titleLabels = [
    ...String(sale.title || "").matchAll(/\b(black|gold|silver)[\s_-]*label\b/gi),
  ].map((match) => comparable(match[0]));
  if (new Set(titleLabels).size > 1) return false;
  const titleQualifier =
    titleLabels[0] ||
    comparable(sale.title?.match(/\b(pristine|perfect)\b/i)?.[0]);
  if (
    titleQualifier &&
    (!sale.gradeQualifier ||
      titleQualifier !== comparable(sale.gradeQualifier) ||
      titleQualifier !== comparable(lookup.gradeQualifier))
  )
    return false;
  const grader = String(lookup.grader || "").toUpperCase();
  if (!grader)
    return !sale.gradingCompany && !sale.grade && !sale.gradeQualifier;
  return (
    String(sale.gradingCompany || "").toUpperCase() === grader &&
    (!lookup.grade || saleGrade(sale.grade) === saleGrade(lookup.grade)) &&
    lookup.gradeQualifier !== null &&
    gradeLabelKey(sale.gradeQualifier ?? "") === gradeLabelKey(lookup.gradeQualifier ?? "")
  );
}

// eBay labels combine finish and edition; raw-market labels often omit edition.
export function saleMatchesPrinting(sale, lookup) {
  const finish = (value) =>
    comparableSalePrinting(value)?.replace(
      /^(?:(?:1st|first)\s*edition|unlimited|shadowless)\s*/i,
      "",
    );
  if (
    !finish(lookup.variant) ||
    finish(sale.printing) !== finish(lookup.variant)
  )
    return false;
  const words = `${comparableSalePrinting(sale.printing) || ""} ${sale.title || ""}`;
  if (/\breverse\b/i.test(sale.title) && finish(lookup.variant) !== "reverse holofoil") return false;
  if (/\bnon[- ]?holo(?:foil)?\b/i.test(sale.title) && finish(lookup.variant) !== "normal") return false;
  const first = /\b(?:1st|first)[- ]*ed(?:ition)?\b/i.test(words);
  const shadowless = /\bshadowless\b/i.test(words);
  const unlimited = /\bunlimited\b/i.test(words);
  if (unlimited && (first || shadowless)) return false;
  let expected = String(
    lookup.edition ||
      (/\b(?:1st|first)\s*edition\b/i.test(
        comparableSalePrinting(lookup.variant),
      )
        ? "first_edition"
        : /shadowless/i.test(lookup.variant)
          ? "shadowless"
          : "unlimited"),
  ).toLowerCase();
  if (["first", "1st", "first edition", "1st edition"].includes(expected))
    expected = "first_edition";
  const actual = first
    ? "first_edition"
    : shadowless
      ? "shadowless"
      : "unlimited";
  return expected === actual;
}

function identityWords(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

// Keep the printed subset. TG01 and GG01 can never match each other or #1.
function collectorPart(value) {
  return comparable(value).replace(/^([a-z]*)0+(?=\d)/, "$1");
}

function collectorTotal(number, value) {
  const prefix = number?.match(/^[a-z]+(?=\d)/)?.[0];
  const total = collectorPart(value);
  // Providers can supply 30 where the card reads TG01/TG30.
  return prefix && total.startsWith(prefix) && /^\d+$/.test(total.slice(prefix.length))
    ? total.slice(prefix.length) : total;
}

function collectorNumber(value) {
  const match = String(value || "")
    .trim()
    .match(/^([a-z]*\d+[a-z]?)(?:\s*\/\s*([a-z]*\d+))?$/i);
  const number = match ? collectorPart(match[1]) : null;
  return { number, total: collectorTotal(number, match?.[2]) || null };
}

// TAG TEAM and ACE SPEC are printed card designations, not graders.
const slabCompanyPattern = new RegExp(String.raw`\b(${MARKET_GRADERS.join("|")})(?=\b|\d)`, "gi");
const slabGradePattern = new RegExp(slabCompanyPattern.source +
  String.raw`[\s-]*(?:(?:gem[\s-]*(?:mint|mt)|mint|mt|pristine|perfect|black[\s-]*label|(?:nm|ex)(?:[\s-]*(?:mt|mint))?|vg(?:[\s-]*ex)?|good|poor|fair|pr|fr|gd)[\s-]+)?(\d{1,2}(?:\.\d)?)\b`, "gi");

function normalizeSlabTitle(title) {
  return String(title)
    .replace(/\bbeckett(?: grading services)?\b/gi, "BGS")
    .replace(/\bace grading\b/gi, "ACE");
}

// Only strip a suffix right after the matching numeric grade. A blanket
// exception for EX would merge Blastoise and Blastoise EX, for example.
const gradeSuffix = [
  null, /^poor\b/i, /^good\b/i, /^(?:vg|very good)\b/i, /^vg[- ]?ex\b/i,
  /^(?:ex|excellent)\b/i, /^ex[-/ ]?(?:mt|nm|mint)\b/i,
  /^nm\b/i, /^nm[- ]?(?:mt|mint)\b/i, /^(?:mt|mint)\b/i, /^gem[- ]?(?:mt|mint)\b/i,
];
function withoutSlabGrade(sale) {
  const text = normalizeSlabTitle(sale.title);
  let start = 0, result = "";
  for (const match of text.matchAll(slabGradePattern)) {
    result += text.slice(start, match.index) + " ";
    start = match.index + match[0].length;
    if (match[1].toUpperCase() === sale.gradingCompany && Number(match[2]) === Number(sale.grade)) {
      const tail = text.slice(start);
      const suffix = gradeSuffix[Math.floor(Number(match[2]))]?.exec(tail.trimStart());
      if (suffix) start += tail.length - tail.trimStart().length + suffix[0].length;
    }
  }
  return result + text.slice(start);
}

// Interpret abbreviations only in the context of an already resolved product.
// A set code is never a substitute for a card name or collector number.
const englishSetCodes = new Map([
  ["obsidian flames", "obf"],
  ["paldean fates", "paf"],
  ["surging sparks", "ssp"],
  ["temporal forces", "tef"],
  ["scarlet violet 151", "mew"],
  ["151", "mew"],
  ["evolving skies", "evs"],
  ["lost origin", "lor"],
  ["silver tempest", "sit"],
  ["brilliant stars", "brs"],
  ["mega evolution", "meg"],
  ["ascended heroes", "asc"],
]);

export function saleMatchesCanonicalIdentity(sale, card, lookup = {}) {
  if (!sale?.title || !card) return false;
  // The grade and its description are not part of the name or number.
  const numberText = withoutSlabGrade(sale);
  const title = identityWords(
    numberText
      .replace(/#(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)-\d+\b/gi, "")
      .replace(/\b(?:new cert(?:ificate)?|no reserve|the pok[eé]mon company)\b/gi, " ")
      .replace(/\bgem[- ]mt\b/gi, "gem mint")
      .replace(/\b(first|1st)[- ]*ed\b/gi, "$1 edition")
      .replace(/\bsp\.? illus\.? rare\b/gi, "special illustration rare")
      .replace(/\bcert[.#:\s]*\d{7,10}\b/gi, " ")
      .replace(/\bnear[- ]mint\b/gi, "nm"),
  );
  const titleText = title.join(" ");
  const neoHoOh = isUnnumberedNeoHoOh(card, lookup);
  const svPromo = /^(\d+)\/SV-P$/i.exec(String(lookup.number || ""));
  if (svPromo && (String(card.total_set_number).toUpperCase() !== "SV-P" ||
      [...String(sale.title).matchAll(/\b(\d+)\s*\/\s*([a-z][a-z0-9-]*)\b/gi)].some(([, number, series]) =>
        Number(number) !== Number(svPromo[1]) || series.toUpperCase() !== "SV-P"))) return false;
  const expected = collectorNumber(neoHoOh ? "250" : svPromo ? svPromo[1] : lookup.number || card.number);
  const expectedTotal = expected.total || collectorTotal(expected.number, collectorNumber(card.total_set_number).number);
  if (!expected.number) return false;
  const fractions = [
    ...numberText.matchAll(/\b[a-z]*\d+[a-z]?\s*\/\s*[a-z]*\d+\b/gi),
  ].map(([match]) => collectorNumber(match));
  if (
    fractions.length &&
    !fractions.every(
      (fraction) =>
        fraction.number === expected.number &&
        (!expectedTotal || fraction.total === expectedTotal) &&
        /^\d+$/.test(fraction.total),
    )
  )
    return false;

  const taggedNumbers = [
    ...numberText.matchAll(/#\s*([a-z]*\d+[a-z]?)\b/gi),
  ].map((match) => collectorPart(match[1]));
  if (taggedNumbers.some((number) => number !== expected.number)) return false;

  if (
    /\b(?:bundle|lot|pair|playset|assorted|multi[- ]card)\b/i.test(
      sale.title,
    ) ||
    /\bset\s+of\s+\d+\b/i.test(sale.title)
  )
    return false;

  const name = String(lookup.name || card.name).trim();
  const suffix = /^(.+?)\s+\((\d+)\)$/.exec(name);
  const requested = collectorNumber(lookup.number);
  const providerNumber = collectorNumber(card.number);
  const providerTotal = collectorNumber(card.total_set_number);
  const suffixNumber = suffix ? collectorNumber(suffix[2]).number : null;
  if (
    suffix &&
    ((requested.number && suffixNumber !== requested.number) ||
      (providerNumber.number && suffixNumber !== providerNumber.number) ||
      (requested.total &&
        providerTotal.number &&
        requested.total !== providerTotal.number))
  )
    return false;
  const redundantNumber = Boolean(
    suffix &&
    !/[()]/.test(suffix[1]) &&
    comparable(lookup.name) === comparable(card.name) &&
    requested.number &&
    requested.total &&
    providerNumber.number === requested.number &&
    (!providerNumber.total || providerNumber.total === requested.total) &&
    providerTotal.number === requested.total &&
    suffixNumber === requested.number,
  );
  const nameWords = identityWords(catalogSearchName(redundantNumber ? suffix[1] : name));
  if (!nameWords.length || !nameWords.every((word) => title.includes(word)))
    return false;
  if (redundantNumber) {
    const parentheticals = [...String(sale.title).matchAll(/\(([^()]*)\)/g)];
    if (
      parentheticals.length > 1 ||
      parentheticals.some(
        (match) =>
          !/^\d+$/.test(match[1]) ||
          collectorNumber(match[1]).number !== requested.number,
      )
    )
      return false;
  }

  const requestedLanguage = providerLanguage(lookup.language);
  const explicitLanguages = {
    English: ["english", "eng", "en"],
    Japanese: ["japanese", "jp", "ja", "jpn"],
    German: ["german", "deutsch", "deutsche"],
    French: ["french", "français", "francais"],
    Spanish: ["spanish", "español", "espanol"],
    Italian: ["italian", "italiano"],
  };
  for (const [language, markers] of Object.entries(explicitLanguages)) {
    if (
      language !== requestedLanguage &&
      markers.some((marker) => title.includes(marker))
    )
      return false;
  }

  const ignoredSetWords = new Set([
    "pokemon",
    "tcg",
    "set",
    "collection",
    "collections",
    "promo",
    "promos",
    "cards",
    "card",
  ]);
  const setWords = identityWords(lookup.set || lookup.setName || card.set?.name)
    .filter((word) => word.length > 1 && !ignoredSetWords.has(word))
    .filter((word) => !/^\d{4}$/.test(word));
  const campaignWords = new Map([[60642, ["yu", "nagaba"]], [17662, ["van", "gogh"]]]);
  const campaign = campaignWords.get(card.id) || [];
  const hasCampaign = campaign.length > 0 && campaign.every(word => title.includes(word));
  const neoAnchor = neoHoOh && /\bneo 3\b/.test(titleText) && !/premium|file|shining/i.test(titleText);
  if (neoHoOh && !neoAnchor) return false;
  const setName = identityWords(String(card.set?.name || lookup.set || lookup.setName || "")
    .replace(/^(?:SV|SWSH|ME)\d*:\s*/i, "")).join(" ");
  const englishBase = requestedLanguage === "English" && setName === "base set" && expectedTotal === "102";
  if (englishBase && (/\bbase\s+set\s+(?:ii|2(?!\s*\/\s*102\b))\b/i.test(sale.title) ||
      /\b(?:2000|4th|fourth|uk)\b/.test(titleText))) return false;
  const gameLabel = englishBase && /\b1999 pokemon game\b/.test(titleText);
  const code = requestedLanguage === "English" && englishSetCodes.get(setName);
  const codeOnLabel = code && (" " + titleText + " ").includes(" " + code + " en ") && taggedNumbers.includes(expected.number);
  const stormfront = requestedLanguage === "Japanese" && setName === "intense fight in the destroyed sky" &&
    title.includes("stormfront") && (fractions.length || taggedNumbers.includes(expected.number));
  const hasSetAnchor = neoAnchor || hasCampaign || gameLabel || codeOnLabel || stormfront ||
    setWords.some((word) => title.includes(word));
  if (
    redundantNumber &&
    (!hasSetAnchor ||
      (!fractions.length && !taggedNumbers.includes(expected.number)))
  )
    return false;

  const canonicalYearText = [
    lookup.set,
    lookup.setName,
    card.set?.name,
    card.year,
    card.releaseDate,
    card.set?.release_date,
    card.set?.releaseDate,
  ]
    .filter(Boolean)
    .join(" ");
  const canonicalYears = new Set(
    [...canonicalYearText.matchAll(/\b(?:19|20)\d{2}\b/g)].map(
      (match) => match[0],
    ),
  );
  const titleYears = [
    ...String(sale.title).matchAll(/\b(?:19|20)\d{2}\b/g),
  ].map((match) => match[0]);
  if (
    canonicalYears.size &&
    titleYears.some((year) => !canonicalYears.has(year))
  )
    return false;

  const ignoredTitleWords = new Set([
    ...ignoredSetWords,
    ...MARKET_GRADERS.map(grader => grader.toLowerCase()),
    "gem",
    "mint",
    "nm",
    "clean",
    "og",
    "hp",
    "wizards",
    "coast",
    "graded",
    "grade",
    "holo",
    "holofoil",
    "swirl",
    "reverse",
    "rare",
    "english",
    "japanese",
    "german",
    "deutsch",
    "deutsche",
    "ebay",
    "pop",
    "low",
    "confetti",
    "label",
    "black",
    "gold",
    "silver",
    "pristine",
    "perfect",
    "en",
    "jp",
    "ja",
    "de",
    "the",
    "of",
    ...([
      "first",
      "1st",
      "first edition",
      "1st edition",
      "first_edition",
    ].includes(String(lookup.edition || "").toLowerCase())
      ? ["first", "1st", "edition"]
      : []),
  ]);
  // The resolved provider identity has already matched the requested card. Its
  // full set/rarity spelling explains legitimate abbreviations in sale titles.
  const identityContext = new Set([
    ...nameWords,
    ...setWords,
    ...(hasCampaign ? [...campaign, "center", "x", "a"] : []),
    ...(neoAnchor ? ["neo", "revelation", "no", "ebay"] : []),
    ...identityWords(card.name),
    ...identityWords(card.set?.name),
    ...identityWords(card.rarity),
  ]);
  const series = expected.number.match(/^[a-z]+/)?.[0];
  if (!sale.gradingCompany && !sale.grade && !lookup.grader) {
    // Condition is not a source field. Preserve these as ungraded sales
    // only, never as evidence for a particular condition.
    for (const word of ["lp", "mp", "dmg", "damaged", "played", "condition", "vg", "excellent"])
      ignoredTitleWords.add(word);
    if (/\b(?:lightly|moderately|heavily) played\b/.test(titleText))
      for (const word of ["lightly", "moderately", "heavily"]) ignoredTitleWords.add(word);
  }
  if (/\bnewly graded\b/.test(titleText) && sale.gradingCompany) ignoredTitleWords.add("newly");
  if (/\blow population\b/.test(titleText) && sale.gradingCompany) ignoredTitleWords.add("population");
  if (/\btrading cards?\b/.test(titleText)) ignoredTitleWords.add("trading");
  if (/\bholo foil\b/.test(titleText)) ignoredTitleWords.add("foil");
  if (/\bholo r\b/.test(titleText) && /holo rare/i.test(card.rarity)) ignoredTitleWords.add("r");
  if (series || /[a-z]$/.test(expected.number)) {
    for (const word of title) {
      const codeWord = collectorPart(word);
      if (codeWord === expected.number || (series && fractions.length && codeWord === series + expectedTotal))
        identityContext.add(word);
    }
  }
  if (englishBase) {
    for (const word of ["game", "wotc", "vintage"]) identityContext.add(word);
  }
  if (requestedLanguage === "English") {
    if (code && (hasSetAnchor || fractions.length) &&
        (code !== "mew" || codeOnLabel || /\bmew (?:en |english )?151\b|\b151 mew (?:en|special|illustration)\b/.test(titleText)))
      identityContext.add(code);
    if (/^SV\d*:/i.test(card.set?.name)) {
      for (const word of ["sv", "scarlet", "violet"]) identityContext.add(word);
    }
    if (/^SV: Scarlet & Violet Promo Cards$/i.test(card.set?.name)) {
      identityContext.add("svp");
      if (/\bblack star promo\b/.test(titleText)) identityContext.add("star");
    }
    const abbreviation = { "special illustration rare": "sir", "illustration rare": "ir", "double rare": "rr", "secret rare": "sr" }[String(card.rarity || "").toLowerCase()];
    if (abbreviation) identityContext.add(abbreviation);
    if (card.id === 17262 && expected.number === "215" && expectedTotal === "203") identityContext.add("moonbreon");
    if (setName === "dragon frontiers" && /\b(?:ex dragon frontiers|pokemon ex 0*\d+)\b/.test(titleText))
      identityContext.add("ex");
  }
  if (/δ|delta species/i.test(`${lookup.name || ""} ${card.name || ""}`))
    for (const word of ["delta", "species", "δ"]) identityContext.add(word);
  // PSA uses Stormfront on the photographed Japanese Charizard label. This
  // known label alias does not relax the resolved set, language or number.
  if (stormfront) identityContext.add("stormfront");
  if (/alternate|full art/i.test(card.name || ""))
    for (const word of ["alt", "fa"]) ignoredTitleWords.add(word);
  if (/SWSH\d+/i.test(card.set?.name || ""))
    for (const word of ["swsh", "ssh", "sword", "shield"]) ignoredTitleWords.add(word);
  if (requestedLanguage === "Japanese") {
    ignoredTitleWords.add("jp");
    ignoredTitleWords.add("jpn");
    if (setName.startsWith("movie commemoration vs pack") && /\bmovie comm vs pack\b/.test(titleText))
      identityContext.add("comm");
    if (card.id === 60642 && hasCampaign && /\bpcg campaign\b/.test(titleText)) {
      identityContext.add("pcg");
      identityContext.add("campaign");
    }
    if (card.rarity === "Super Rare") identityContext.add("sr");
  }
  if (requestedLanguage === "English") ignoredTitleWords.add("eng");
  if (requestedLanguage === "Spanish") for (const word of ["spanish", "espanol"]) ignoredTitleWords.add(word);
  if (/\btag team\b/.test(titleText) && /\bgx\b/i.test(name) && /&|\band\b/i.test(name)) identityContext.add("team");
  if (sale.gradingCompany === "KSA" && Number(sale.grade) === 8) identityContext.add("nmm");
  if (["unlimited", "shadowless"].includes(lookup.edition))
    ignoredTitleWords.add(lookup.edition);
  if (/\b(?:ultra|illustration|secret) rare\b/i.test(card.rarity || "")) {
    ignoredTitleWords.add("full");
    ignoredTitleWords.add("art");
  }
  const unexplainedIdentityWords = title.filter(
    (word) =>
      !identityContext.has(word) &&
      !ignoredTitleWords.has(word) &&
      !/^\d+$/.test(word) &&
      !/^(?:psa|bgs|cgc|sgc)\d+(?:\.\d+)?$/.test(word) &&
      !/^[a-z]\d{1,3}$/.test(word),
  );
  if (unexplainedIdentityWords.length) return false;

  if (fractions.length) return !series || hasSetAnchor;
  return hasSetAnchor && title.some(word => collectorPart(word) === expected.number);
}

export function normalizePkmnPricesOffer(listing, marketplace) {
  const amount = finiteAmount(listing?.price);
  if (amount === null || !["tcgplayer", "cardmarket"].includes(marketplace))
    return null;
  const shipping =
    marketplace === "tcgplayer"
      ? Math.max(0, Number(listing.shipping_price) || 0)
      : null;
  return {
    provider: "pkmnprices",
    marketplace,
    providerListingId: String(
      listing.listing_id || listing.article_id || listing.id || "",
    ),
    amount,
    shipping,
    total: shipping === null ? amount : amount + shipping,
    currency: marketplace === "cardmarket" ? "EUR" : "USD",
    condition: listing.condition || null,
    language: listing.language || null,
    printing: listing.printing || listing.variant || null,
    seller: listing.seller_name || listing.seller || null,
    sellerRating: Number.isFinite(Number(listing.seller_rating))
      ? Number(listing.seller_rating)
      : null,
    sellerSales: listing.seller_sales || null,
    quantity: Number.isFinite(Number(listing.quantity))
      ? Number(listing.quantity)
      : null,
    listingType: listing.listing_type || null,
    badges: {
      direct: listing.direct_seller === true,
      gold: listing.gold_seller === true,
      verified: listing.verified_seller === true,
    },
    note: listing.custom_title || listing.comment || null,
    updatedAt: listing.updated_at || null,
  };
}

export function normalizePkmnPricesSealedProduct(
  product,
  retrievedAt = new Date().toISOString(),
) {
  const quotes = [];
  for (const price of Array.isArray(product?.prices) ? product.prices : []) {
    const provider = sourceProvider(price.source);
    const currency = String(
      price.currency || sourceCurrency(price.source),
    ).toUpperCase();
    const base = {
      provider,
      aggregator: "pkmnprices",
      market: provider,
      providerProductId: String(product.id || ""),
      providerVariantId: `${product.id || ""}:${provider}:sealed`,
      currency,
      region: provider === "cardmarket" ? "EU" : "US",
      condition: null,
      finish: "sealed",
      printing: "Sealed product",
      language: product.language || "English",
      gradingCompany: null,
      grade: null,
      observedAt: price.created_at || price.updated_at || null,
      retrievedAt,
      providerUrl:
        provider === "cardmarket"
          ? safeCardmarketUrl(product.cardmarket_url)
          : null,
      attribution: `${provider === "cardmarket" ? "Cardmarket" : "TCGplayer"} sealed pricing via PkmnPrices`,
      derivation: "aggregated",
      quality: {
        direct: false,
        aggregator: "pkmnprices",
        source: price.source || provider,
      },
    };
    for (const [field, priceType] of Object.entries({
      market_price: "market",
      avg: "average",
      average: "average",
      low: "low",
      low_price: "low",
      high: "high",
      high_price: "high",
    })) {
      const value = finiteAmount(price[field]);
      if (value !== null)
        quotes.push({
          ...base,
          priceType,
          amount: value,
          quality: { ...base.quality, field },
        });
    }
  }
  return {
    id: `sealed:${product.id || ""}`,
    providerCardId: `sealed:${product.id || ""}`,
    providerCanonicalId: String(product.id || ""),
    externalIds: {
      pkmnpricesSealed: product.id || null,
      tcgplayer: product.tcg_player_id || null,
      cardmarket: product.cardmarket_product_id || null,
    },
    cardmarketUrl: safeCardmarketUrl(product.cardmarket_url),
    name: product.name || "Unknown sealed product",
    set: product.set?.name || "Set unavailable",
    setName: product.set?.name || "Set unavailable",
    setId: product.set?.id == null ? null : String(product.set.id),
    number: "",
    collectorNumber: "",
    rarity: "Sealed product",
    variant: "Sealed product",
    variants: ["Sealed product"],
    language: product.language || null,
    productType: product.product_type || product.type || "sealed",
    sealedVariant: product.variant || null,
    sealedRegion: product.region || null,
    cardState: "sealed",
    image: product.image_url || null,
    thumb: product.image_url || null,
    images: {
      small: product.image_url || null,
      large: product.image_url || null,
    },
    quotes,
    capabilities: {
      current: quotes.length ? "live" : "missing",
      raw: "unsupported",
      graded: "unsupported",
      history: "not_requested",
      eur: quotes.some((quote) => quote.currency === "EUR")
        ? "live"
        : "missing",
      completedSales: "not_requested",
      askingPrices: "not_requested",
      sealed: quotes.length ? "live" : "missing",
    },
  };
}

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error("The provider request was aborted");
  error.name = "AbortError";
  return error;
}

function retryAfterMs(value, now = Date.now()) {
  const text = String(value || "").trim();
  if (!text) return null;
  const seconds = Number(text);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

export function pkmnPricesRetryDelayMs(error, attempt, now = Date.now()) {
  const exponential = Math.min(250 * 2 ** attempt, MAX_RETRY_DELAY_MS);
  const requested = retryAfterMs(error?.retryAfter, now);
  return Math.min(
    MAX_RETRY_DELAY_MS,
    requested === null ? exponential : Math.max(exponential, requested),
  );
}

async function waitForRetry(delayMs, signal) {
  if (signal?.aborted) throw abortError(signal);
  await new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timeout);
      reject(abortError(signal));
    };
    const timeout = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function request(input, apiKey, signal, options = {}) {
  signal?.throwIfAborted();
  const url = new URL(input);
  const canonical = new URL(url);
  canonical.searchParams.sort();
  const key = apiKey + "\0" + canonical.href;
  const memory = pkmnPricesRequests.cache.get(key);
  const cached =
    memory?.expires > Date.now()
      ? memory
      : (await pkmnPricesRequests.readCache(key)) || memory;
  if (cached?.expires > Date.now()) return structuredClone(cached.body);
  if (pkmnPricesRequests.pending.has(key)) {
    const body = await pkmnPricesRequests.pending.get(key);
    signal?.throwIfAborted();
    return structuredClone(body);
  }
  const pending = (async () => {
    const token = await pkmnPricesRequests.claimCache(key, signal);
    if (!token) {
      const shared = await pkmnPricesRequests.readCache(key);
      if (shared?.expires > Date.now()) return structuredClone(shared.body);
      throw new Error("Shared price cache changed during read");
    }
    try {
      const body = await uncachedRequest(url, apiKey, signal, options);
      await pkmnPricesRequests.saveCache(key, body, token, { ttlMs: options.ttlMs });
      return body;
    } catch (error) {
      await pkmnPricesRequests.releaseCache(key, token);
      throw error;
    }
  })();
  pkmnPricesRequests.pending.set(key, pending);
  try {
    const body = await pending;
    pkmnPricesRequests.cache.delete(key);
    pkmnPricesRequests.cache.set(key, {
      body: structuredClone(body),
      fetchedAt: Date.now(),
      expires: Math.min(
        Date.now() + 15 * 60_000,
        (Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000,
      ),
    });
    // ponytail: 200 responses per warm instance; cold instances still share the durable budget/rate gate.
    if (pkmnPricesRequests.cache.size > 200)
      pkmnPricesRequests.cache.delete(
        pkmnPricesRequests.cache.keys().next().value,
      );
    return body;
  } finally {
    pkmnPricesRequests.pending.delete(key);
  }
}

async function uncachedRequest(url, apiKey, signal, { maxAttempts = 3 } = {}) {
  // Bound claim-to-delivery lag as well as provider I/O on every caller/retry.
  signal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    : AbortSignal.timeout(10_000);
  const attempts = Math.min(3, Math.max(1, Math.trunc(maxAttempts)));
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const creditDay = new Date().toISOString().slice(0, 10);
      await pkmnPricesRequests.claim(url, signal);
      const response = await fetch(url, {
        headers: { "X-API-Key": apiKey, Accept: "application/json" },
        signal,
      });
      const body = await response.json().catch(() => ({}));
      await pkmnPricesRequests.recordUsage(
        url,
        response.status,
        body,
        body?.error?.code,
        creditDay,
      );
      if (response.ok) return body;
      const error = new Error("PkmnPrices request failed");
      error.status = response.status;
      error.providerCode = String(body?.error?.code || "");
      error.providerMessage = String(body?.error?.message || "");
      // Credentials, entitlement and quota/rate failures stop immediately.
      error.retryable = response.status >= 500;
      error.retryAfter = response.headers.get("retry-after");
      if (!error.retryable || attempt === attempts - 1) throw error;
      lastError = error;
    } catch (error) {
      lastError = error;
      if (signal?.aborted || (!error?.retryable && error?.status)) throw error;
      if (attempt === attempts - 1) throw error;
    }
    await waitForRetry(pkmnPricesRetryDelayMs(lastError, attempt), signal);
  }
  throw lastError;
}

// Metadata-only recovery for photographed printings absent from the local catalog.
// The normal request path retains the shared budget, single-flight and durable cache.
export async function searchPkmnPricesCatalog(apiKey, identity, signal) {
  const number = String(identity.collectorNumber || "").replace(/^#/, "");
  if (!apiKey || !identity.name || !number) return [];
  if (identity.catalogId) {
    // Only the server-parsed label crosswalk supplies this ID. Verify the
    // provider record again in case the catalog is revised or merged.
    const card = await request(new URL(API_URL + "/cards/" + identity.catalogId), apiKey, signal, { maxAttempts: 1 });
    const catalogNumber = [card.number, card.total_set_number].filter(Boolean).join("/");
    if (card.id !== identity.catalogId || card.name !== identity.name || card.set?.name !== identity.catalogSet ||
        catalogNumber !== identity.catalogNumber) return [];
    const finishLabel = identity.finish === "non_holo" ? "Normal" : "Holofoil";
    const printing = { label: identity.edition === "first_edition" ? "1st Edition " + finishLabel : finishLabel, finish: identity.finish, edition: identity.edition, promoType: identity.promoType, language: identity.language,
      status: "exact", metadata: { identityEvidence: "matched_slab_label" } };
    return [{ id: "pkmnprices:" + card.id, externalIds: { pkmnprices: String(card.id) }, name: card.name, set: card.set.name,
      setId: String(card.set.id), number: catalogNumber || identity.collectorNumber, language: identity.language, image: card.image_url, thumb: card.image_url,
      rarity: card.rarity, identityStatus: "exact", variantOptions: [printing] }];
  }
  const url = new URL(`${API_URL}/cards`);
  const observedNames = [...new Set([identity.labelName, identity.name].map(name => catalogSearchName(name, identity.setName)).filter(Boolean))].slice(0, 2);
  url.searchParams.set("number", number.split("/")[0]);
  url.searchParams.set("language", providerCardLanguage(identity.language));
  url.searchParams.set("per_page", "8");
  let candidates = [];
  for (const observedName of observedNames) {
    url.searchParams.set("name", observedName);
    const result = await request(url, apiKey, signal, { maxAttempts: 1 });
    const lookup = { name: observedName, number, language: identity.language };
    candidates = (Array.isArray(result.data) ? result.data : []).filter(card => matchesPkmnPricesIdentity(card, lookup));
    if (candidates.length) break;
  }
  return candidates.map(card => ({
      id: `pkmnprices:${card.id}`,
      externalIds: { pkmnprices: String(card.id), tcgplayer: card.tcg_player_id || null },
      name: card.name,
      set: card.set?.name || card.set_name || "",
      setId: String(card.set?.id || ""),
      number: card.total_set_number ? `${card.number}/${card.total_set_number}` : String(card.number),
      language: identity.language,
      rarity: card.rarity || null,
      image: card.image_url || null,
      thumb: card.image_url || null,
      release: card.set?.release_date || null,
      identityStatus: "needs_review",
      variantOptions: [],
    }));
}

function identitySearchUrl(lookup) {
  const byIdentity = new URL(`${API_URL}/cards`);
  byIdentity.searchParams.set("name", catalogSearchName(lookup.name, lookup.set || lookup.setName));
  const number = String(lookup.number || "")
    .split("/")[0]
    .trim();
  if (number) byIdentity.searchParams.set("number", number);
  const totalSetNumber = String(lookup.number || "")
    .split("/")[1]
    ?.trim();
  if (totalSetNumber)
    byIdentity.searchParams.set("total_set_number", totalSetNumber);
  byIdentity.searchParams.set(
    "language",
    providerCardLanguage(lookup.language),
  );
  return byIdentity;
}

// Public reference previews read saved provider pages only. No credits, locks or writes.
export async function cachedPkmnPricesCatalogTrends(apiKey, cards, signal) {
  if (!apiKey || !cards.length) return cards;
  const keyFor = (url, history = false) => { url.searchParams.sort(); return apiKey + "\0" + (history ? "history-series-v1:" : "") + url.href; };
  const lookups = cards.slice(0, 24).map(card => {
    const url = identitySearchUrl(card); url.searchParams.set("per_page", "20");
    return { card, option: selectVariantOption(card), key: keyFor(url) };
  });
  const resolved = await pkmnPricesRequests.readCaches(lookups.map(entry => entry.key), signal);
  const contexts = lookups.flatMap(entry => {
    const candidates = resolved.get(entry.key)?.body?.data;
    if (!Array.isArray(candidates) || entry.option.status !== "exact") return [];
    const match = selectCard(candidates.filter(card => card.language && matchesPkmnPricesIdentity(card, entry.card)), entry.card);
    if (!match) return [];
    const matches = row => !row.grader && row.grade == null && /^near[ _]?mint$/i.test(row.condition || "") && String(row.currency).toUpperCase() === "USD" && /tcgplayer/i.test(row.source || "") && saleMatchesPrinting({ printing: row.variant }, { variant: entry.option.label, edition: entry.option.edition });
    const labels = [...new Set([entry.option.label, ...(match.prices || []).filter(matches).map(row => row.variant)])].slice(0, 2);
    const keys = labels.flatMap(variant => [90, 365].map(days => {
      const url = new URL(`${API_URL}/cards/${encodeURIComponent(match.id)}/prices/history`);
      for (const [key, value] of Object.entries({currency:"usd",period:`${days}d`,limit:String(days),page:"1",variant,condition:"Near Mint"})) url.searchParams.set(key, value);
      return keyFor(url, true);
    }));
    return keys.length ? [{ ...entry, match, matches, keys }] : [];
  });
  const histories = await pkmnPricesRequests.readCaches(contexts.flatMap(entry => entry.keys), signal);
  const trends = new Map(contexts.flatMap(entry => {
    const rows = entry.keys.map(key => histories.get(key)).filter(cache => Array.isArray(cache?.body?.rows)).sort((a, b) => (a.fetchedAt || 0) - (b.fetchedAt || 0)).flatMap(cache => cache.body.rows).filter(entry.matches);
    // Duplicate cache periods represent the same observation, not extra weight.
    const unique = [...new Map(rows.map(row => [JSON.stringify([row.date,row.source,row.variant,row.condition,row.currency]),row])).values()];
    const trend = priceTrendPreview(normalizePkmnPricesCard(entry.match,unique).history,"USD");
    return trend ? [[entry.card.id,{ ...trend, context:{language:entry.card.language,variantId:entry.option.id,finish:entry.option.finish,edition:entry.option.edition,promoType:entry.option.promoType,currency:"USD",condition:"Near Mint"} }]] : [];
  }));
  return cards.map(card => trends.has(card.id) ? { ...card, referenceTrend: trends.get(card.id) } : card);
}

async function resolveCard(
  apiKey,
  lookup,
  signal,
  {
    requireLanguageMatch = false,
    directOnly = false,
    maxAttempts = 3,
    detailCurrency = "usd",
  } = {},
) {
  const hasIdentity = Boolean(
    String(lookup.name || "").trim() ||
    String(lookup.set || lookup.setName || "").trim() ||
    String(lookup.number || "").trim(),
  );
  if (lookup.pkmnpricesId && !hasIdentity && !requireLanguageMatch)
    return { id: lookup.pkmnpricesId, card: null };
  if (lookup.pkmnpricesId) {
    const directUrl = new URL(
      `${API_URL}/cards/${encodeURIComponent(lookup.pkmnpricesId)}`,
    );
    if (detailCurrency) directUrl.searchParams.set("currency", detailCurrency);
    let direct;
    try {
      direct = await request(directUrl, apiKey, signal, { maxAttempts });
    } catch (error) {
      if (error?.status !== 404) throw error;
      direct = null;
    }
    const identityMatches = matchesPkmnPricesIdentity(direct, lookup);
    const languageMatches =
      !requireLanguageMatch ||
      !lookup.language ||
      (direct?.language &&
        providerCardLanguage(direct.language) ===
          providerCardLanguage(lookup.language)) ||
      (!direct?.language && hasIdentity && identityMatches && ["English", "Japanese", "German", "Spanish"].includes(providerCardLanguage(lookup.language)));
    if (languageMatches && (!hasIdentity || identityMatches))
      return { id: direct.id, card: direct };
    if (!hasIdentity) return null;
  }

  if (directOnly) return null;

  const searches = [];
  if (lookup.tcgplayerId) {
    const byTcgplayer = new URL(`${API_URL}/cards`);
    byTcgplayer.searchParams.set("tcg_player_id", lookup.tcgplayerId);
    searches.push(byTcgplayer);
  }
  const byIdentity = identitySearchUrl(lookup);
  searches.push(byIdentity);

  for (const search of searches) {
    search.searchParams.set("per_page", "20");
    const result = await request(search, apiKey, signal, { maxAttempts });
    const candidates = (Array.isArray(result.data) ? result.data : []).filter(
      (card) => matchesPkmnPricesIdentity(card, lookup),
    );
    const match = selectCard(candidates, lookup);
    if (match?.id)
      return {
        id: match.id,
        card: {
          ...match,
          language: match.language || providerCardLanguage(lookup.language),
        },
      };
  }
  return null;
}

async function resolveCardId(apiKey, lookup, signal, options) {
  const resolved = await resolveCard(apiKey, lookup, signal, options);
  return resolved?.id || null;
}

async function fetchPriceHistory(
  apiKey,
  resource,
  cardId,
  lookup,
  signal,
  options,
) {
  if (options.includeHistory === false)
    return { history: [], historyStatus: "not_requested" };
  const history = [],
    statuses = [];
  const today = new Date().toISOString().slice(0, 10);
  for (const currency of options.currencies ||
    (options.includeEurHistory ? ["usd", "eur"] : ["usd"])) {
    const url = new URL(
      `${API_URL}/${resource}/${encodeURIComponent(cardId)}/prices/history`,
    );
    const period = options.historyPeriod || "90d",
      limit = Math.max(1, Math.min(365, Number(options.historyLimit) || 90));
    url.searchParams.set("currency", currency);
    url.searchParams.set("period", period);
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("page", "1");
    if (lookup.variant) {
      const matching = (options.currentPrices || []).filter(
        (p) =>
          String(p.currency).toLowerCase() === currency &&
          comparableSalePrinting(p.variant) ===
            comparableSalePrinting(lookup.variant),
      );
      const variants = [...new Set(matching.map((p) => p.variant))];
      url.searchParams.set(
        "variant",
        variants.length === 1 ? variants[0] : lookup.variant,
      );
    }
    if (lookup.condition) url.searchParams.set("condition", lookup.condition);
    url.searchParams.sort();
    const key = apiKey + "\0history-series-v1:" + url.href;
    let cached =
      pkmnPricesRequests.cache.get(key) ||
      (await pkmnPricesRequests.readCache(key));
    if (cached?.expires > Date.now() && Array.isArray(cached.body?.rows)) {
      history.push(...cached.body.rows);
      statuses.push("live");
      continue;
    }
    const token = await pkmnPricesRequests.claimCache(key, signal);
    if (!token) {
      cached = await pkmnPricesRequests.readCache(key);
      if (!Array.isArray(cached?.body?.rows))
        throw Error("Shared history cache changed during read");
      history.push(...cached.body.rows);
      statuses.push(cached.body.pendingPage ? "partial" : "live");
      continue;
    }
    let stop = false,
      status = "live";
    try {
      cached = (await pkmnPricesRequests.readCache(key)) || cached;
      let state = structuredClone(
        cached?.body?.rows
          ? cached.body
          : {
              rows: [],
              pendingPage: 1,
              pendingPeriod: period,
              pendingDay: today,
              checkedDay: null,
            },
      );
      // Seed the retained series from already downloaded HTTP pages. Expiry
      // means today's observation is due, not that historical rows are invalid.
      if (!cached?.body?.rows) {
        const legacy =
          pkmnPricesRequests.cache.get(apiKey + "\0" + url.href) ||
          (await pkmnPricesRequests.readCache(apiKey + "\0" + url.href));
        if (
          Array.isArray(legacy?.body?.data) &&
          Number.isFinite(legacy.fetchedAt)
        ) {
          state.rows = legacy.body.data;
          state.pendingDay = new Date(legacy.fetchedAt)
            .toISOString()
            .slice(0, 10);
          if (legacy.body.pagination?.total_pages === 1) {
            state.pendingPage = null;
            state.checkedDay = state.pendingDay;
          } else if (legacy.body.pagination?.total_pages > 1)
            state.pendingPage = 2;
        }
      }
      if (!state.pendingPage && state.checkedDay !== today) {
        const days = Math.min(
          365,
          Math.max(
            1,
            (Date.parse(today) - Date.parse(state.checkedDay)) / 86_400_000,
          ),
        );
        state.pendingPeriod = `${days}d`;
        state.pendingPage = 1;
        state.pendingDay = today;
      }
      const rowKey = (r) =>
        JSON.stringify([
          r.date || r.recorded_at,
          r.source,
          r.currency,
          r.condition,
          r.variant,
        ]);
      const rows = new Map(state.rows.map((r) => [rowKey(r), r]));
      const checkpoint = async (hold) => {
        state.rows = [...rows.values()].sort((a, b) =>
          String(a.date || a.recorded_at).localeCompare(
            String(b.date || b.recorded_at),
          ),
        );
        const pending = Boolean(
          state.pendingPage || state.checkedDay !== today,
        );
        await pkmnPricesRequests.saveCache(key, state, token, {
          pending,
          hold,
        });
        if (!hold) {
          pkmnPricesRequests.cache.set(key, {
            body: structuredClone(state),
            fetchedAt: Date.now(),
            expires: pending
              ? Date.now()
              : (Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000,
          });
          if (pkmnPricesRequests.cache.size > 200)
            pkmnPricesRequests.cache.delete(
              pkmnPricesRequests.cache.keys().next().value,
            );
        }
      };
      for (let pages = 0; state.pendingPage && pages < 4; pages++) {
        const page = state.pendingPage,
          outbound = new URL(url);
        outbound.searchParams.set("period", state.pendingPeriod);
        outbound.searchParams.set("page", String(page));
        if (
          outbound.searchParams.has("condition") &&
          outbound.searchParams.has("variant")
        )
          outbound.searchParams.set(
            "limit",
            String(Math.min(limit, parseInt(state.pendingPeriod))),
          );
        const pageLimit = Number(outbound.searchParams.get("limit"));
        let result;
        try {
          // Reuse immutable previously fetched backfill pages, including pages
          // older than the HTTP freshness TTL. New-day queries use their own URL.
          const canonical = new URL(outbound);
          canonical.searchParams.sort();
          const old =
            !state.checkedDay && state.pendingPeriod === period
              ? await pkmnPricesRequests.readCache(
                  apiKey + "\0" + canonical.href,
                )
              : null;
          result = Array.isArray(old?.body?.data)
            ? old.body
            : await request(outbound, apiKey, signal);
        } catch (error) {
          status =
            error?.status === 429
              ? "rate_limited"
              : error?.status === 403
                ? "plan_required"
                : "unavailable";
          stop =
            error?.status === 401 || error?.status === 429 || signal?.aborted;
          break;
        }
        const total = result.pagination?.total_pages;
        if (
          !Array.isArray(result.data) ||
          (!result.retainedHistory && result.data.length > pageLimit) ||
          (total != null &&
            (!Number.isInteger(total) ||
              total < page ||
              (result.pagination.page != null &&
                result.pagination.page !== page)))
        ) {
          status = "partial";
          break;
        }
        for (const row of result.data) {
          const id = rowKey(row);
          if (
            !rows.has(id) ||
            String(row.date || row.recorded_at).slice(0, 10) === today
          )
            rows.set(id, row);
        }
        const done =
          total != null ? page >= total : result.data.length < pageLimit;
        state.pendingPage = done ? null : page + 1;
        if (done) state.checkedDay = state.pendingDay;
        // Persist every successful page before continuing. A restart resumes
        // from this cursor rather than buying the same old pages again.
        await checkpoint(true);
      }
      if (
        status === "live" &&
        (state.pendingPage || state.checkedDay !== today)
      )
        status = "partial";
      await checkpoint(false);
      history.push(...state.rows);
      statuses.push(status);
    } catch (error) {
      await pkmnPricesRequests.releaseCache(key, token);
      throw error;
    }
    if (stop) break;
  }
  return {
    history,
    historyStatus: statuses.every((s) => s === "live")
      ? "live"
      : statuses.includes("rate_limited")
        ? "rate_limited"
        : history.length
          ? "partial"
          : statuses.includes("plan_required")
            ? "plan_required"
            : "unavailable",
  };
}

export async function fetchPkmnPricesLookup(
  apiKey,
  lookup,
  signal,
  options = {},
) {
  // One detail request includes every permitted currency on Pro. Reuse the
  // validated detail instead of fetching it again after identity resolution.
  const resolved = await resolveCard(apiKey, lookup, signal, {
    detailCurrency: options.includeEur ? null : "usd",
  });
  if (!resolved) return { card: null, history: [] };
  const cardId = resolved.id;
  const cardUrl = new URL(`${API_URL}/cards/${encodeURIComponent(cardId)}`);
  if (!options.includeEur) cardUrl.searchParams.set("currency", "usd");
  const detail = Array.isArray(resolved.card?.prices)
    ? resolved.card
    : await request(cardUrl, apiKey, signal);
  const card = { ...detail, language: providerCardLanguage(lookup.language) };
  const eurStatus = options.includeEur ? "live" : "not_requested";

  // Optional history must not discard an already validated card/current quote.
  let history = [],
    historyStatus = "unavailable";
  try {
    ({ history, historyStatus } = await fetchPriceHistory(
      apiKey,
      "cards",
      cardId,
      lookup,
      signal,
      { ...options, currentPrices: card.prices },
    ));
  } catch (error) {
    historyStatus = error?.status === 429 ? "rate_limited" : "unavailable";
  }

  return {
    card,
    history,
    historyStatus,
    historyPeriod: options.historyPeriod || null,
    eurStatus,
  };
}

// One report contains all grades and graders. Cache that report by provider card ID.
export async function fetchGradedPopulation(apiKey, lookup, signal) {
  const { grader, variant, edition, finish, promoType } = lookup;
  if (!["PSA", "BGS", "CGC", "SGC"].includes(grader) || !lookup.name || !lookup.set ||
      !lookup.number || !lookup.language || !lookup.grade || !comparableSalePrinting(variant) ||
      [edition, finish, promoType].some(value => !value || value === "unknown")) return null;
  const resolved = await resolveCard(apiKey, lookup, signal, { requireLanguageMatch: true });
  if (!resolved?.id) return null;
  const body = await request(new URL(API_URL + "/cards/" + resolved.id + "/population"), apiKey, signal,
    { ttlMs: 7 * 86_400_000, maxAttempts: 1 });
  if (String(body?.card_id) !== String(resolved.id) || !Array.isArray(body.variants)) {
    throw new Error("Invalid population report");
  }
  const matches = body.variants.filter(row => {
    if (!saleMatchesPrinting({ printing: row.variant }, lookup)) return false;
    const bare = comparableSalePrinting(row.variant)?.replace(/^(?:(?:1st|first)\s*edition|unlimited|shadowless)\s*/i, "");
    if (canonicalFinish(bare) === "unknown" || canonicalFinish(bare) !== canonicalFinish(finish)) return false;
    if (!["none", "promo"].includes(promoType) && !comparable(row.variant).includes(comparable(promoType))) return false;
    return true;
  });
  if (matches.length !== 1) return null;
  const row = matches[0];
  const report = row.graders?.[grader];
  if (!report) return null;
  const counted = value => Number.isSafeInteger(value) && value >= 0;
  const grades = Object.entries(report.grades || {})
    .filter(([grade, count]) => /^(?:[1-9](?:\.5)?|10)$/.test(grade) && counted(count))
    .sort(([a], [b]) => Number(b) - Number(a))
    .map(([grade, count]) => ({ label: grade, count }));
  const special = [];
  if (grader !== "PSA" && counted(report.pristine)) special.push({ label: "10 Pristine", count: report.pristine });
  if (["BGS", "CGC"].includes(grader) && counted(report.black_label))
    special.unshift({ label: grader === "CGC" ? "10 Perfect" : "10 Black Label", count: report.black_label });
  const all = [...special, ...grades];
  const qualifier = gradeLabelKey(lookup.gradeQualifier);
  const selected = [String(Number(lookup.grade)), qualifier].filter(Boolean).join(" ");
  return { grader, grades: all, selectedCount: qualifier == null ? null : all.find(g => g.label.toLowerCase() === selected)?.count ?? null,
    updatedAt: row.updated_at || null, lastChange: report.last_population_change || null };
}

export async function fetchPkmnPricesSales(
  apiKey,
  lookup,
  signal,
  options = {},
) {
  const resolved = await resolveCard(apiKey, lookup, signal, {
    ...options,
    requireLanguageMatch: Boolean(lookup.language),
  });
  const covered = await coveredSales(apiKey, lookup, resolved);
  if (covered) return covered;
  return fetchResolvedSalesPage(apiKey, lookup, resolved, signal, { ...options, allGrades: false });
}

// Each archive page belongs to the same catalog match. Reuse its verified
// metadata for listing validation throughout this request.
async function fetchResolvedSalesPage(apiKey, lookup, resolved, signal, options) {
  const cardId = resolved?.id || null;
  if (!cardId) return { cardId: null, sales: [] };
  const listings = new URL(
    `${API_URL}/cards/${encodeURIComponent(cardId)}/listings/ebay`,
  );
  listings.searchParams.set(
    "limit",
    String(Math.min(20, Math.max(1, Number(options.limit) || 10))),
  );
  if (options.cursor) listings.searchParams.set("cursor", options.cursor);
  if (options.since) listings.searchParams.set("since", options.since);
  if (options.updatedSince) listings.searchParams.set("updated_since", options.updatedSince);
  listings.searchParams.set("sort", "date_desc");
  const filtered = !options.updatedSince && !options.allGrades;
  if (filtered)
    listings.searchParams.set("graded", String(Boolean(lookup.grader)));
  // Provider labels differ by edition and collection age. Fetch the grade's
  // recent rows, then enforce exact printing locally rather than hiding comps.
  if (filtered && !lookup.grader && lookup.variant)
    listings.searchParams.set(
      "variant",
      {
        normal: "Normal",
        holofoil: "Holofoil",
        "reverse holofoil": "Reverse Holofoil",
        "1st edition normal": "1st Edition",
        "1st edition holofoil": "1st Edition Holofoil",
      }[comparableSalePrinting(lookup.variant)] || lookup.variant,
    );
  if (filtered && lookup.grader)
    listings.searchParams.set("grader", String(lookup.grader).toUpperCase());
  if (filtered && lookup.grade) listings.searchParams.set("grade", String(lookup.grade));
  if (filtered && lookup.grader && typeof lookup.gradeQualifier === "string") {
    const tier = lookup.gradeQualifier.trim().toLowerCase().replace(/[ -]+/g, "_");
    if (["pristine", "black_label"].includes(tier))
      listings.searchParams.set("grade_qualifier", tier);
  }
  const cacheUrl = new URL(listings);
  cacheUrl.searchParams.sort();
  const retained = options.retainedBackfill
    ? await pkmnPricesRequests.readCache(apiKey + "\0" + cacheUrl.href)
    : null;
  const result = Array.isArray(retained?.body?.data)
    ? retained.body
    : await request(listings, apiKey, signal, options);
  const fetchedDay = new Date(retained?.fetchedAt || Date.now())
    .toISOString()
    .slice(0, 10);
  if (!Array.isArray(result?.data)) throw Error("sales_page_missing");
  const received = result.data;
  return {
    ...screenSales(received, lookup, resolved, options.allGrades),
    fetchedDay,
    nextCursor: typeof result.pagination?.next_cursor === "string"
      ? result.pagination.next_cursor : null,
    highestIngestedAt: received.map((row) => row.ingested_at)
      .filter(value => typeof value === "string" && Number.isFinite(Date.parse(value)))
      .sort().at(-1) || null,
    hasMore: result.pagination?.has_more === true,
  };
}

function screenSales(received, lookup, resolved, allGrades = false) {
  const upstreamExclusions = [];
  const rejected = (raw, reason) => {
    const rawId = String(raw?.ebay_listing_id || raw?.id || "").trim();
    upstreamExclusions.push({
      id: /^[\w-]{1,100}$/.test(rawId) ? `pkmnprices:${rawId}` : null,
      reason,
    });
  };
  const candidates = received.flatMap((raw) => {
    const sale = normalizePkmnPricesSale(raw);
    if (!sale) rejected(raw, "normalization_rejected");
    return sale ? [sale] : [];
  });
  const contextMatches = candidates.filter((sale) => {
    // An all-grade page is private staging data. Never return it as a
    // valuation. Apply the requested printing and grade when projecting it.
    const matches = allGrades
      ? sale.attribution === "exact" && sale.sourceUrl && sale.currency && sale.providerSaleId
      : saleMatchesLookup(sale, lookup);
    if (!matches) rejected({ id: sale.providerSaleId }, sale.attribution !== "exact" ? "printing_attribution_" + sale.attribution : "context_mismatch");
    return matches;
  });
  const canonicalRequired = Boolean(
    lookup.language ||
    lookup.name ||
    lookup.set ||
    lookup.setName ||
    lookup.number,
  );
  const sales = canonicalRequired && !allGrades
    ? contextMatches.filter((sale) => {
        const matches = saleMatchesCanonicalIdentity(
          sale,
          resolved.card,
          lookup,
        );
        if (!matches)
          rejected({ id: sale.providerSaleId }, "canonical_identity_mismatch");
        return matches;
      })
    : contextMatches;
  return {
    cardId: String(resolved.id),
    sales,
    receivedSaleIds: received.map(row => String(row.ebay_listing_id || row.id || "")).filter(Boolean),
    receivedListingIds: received.map(row => ebayItemId(row.listing_url)).filter(Boolean),
    receivedCount: received.length,
    acceptedCount: sales.length,
    excludedCount: upstreamExclusions.length,
    upstreamExclusions,
    exclusions: {
      normalizationRejected: received.length - candidates.length,
      contextMismatch: candidates.length - contextMatches.length,
      canonicalIdentityMismatch: contextMatches.length - sales.length,
    },
    conditionScope: "not_provided",
  };
}

// The operator can queue retained, previously excluded rows when matching rules
// improve. A replay never advances a provider cursor, changes freshness, or
// treats a missing record as a new sale. Only reconsider the named exclusions.
function reviewCachedSales(body, lookup, resolved) {
  if (!Array.isArray(body?.reviewCandidates) || !body.initialized ||
      String(body.cardId) !== String(resolved.id) || !resolved.card ||
      !matchesPkmnPricesIdentity(resolved.card, lookup)) return body;
  const { reviewCandidates, ...state } = body;
  const eligible = new Set(state.upstreamExclusions
    .filter(row => row.reason === "canonical_identity_mismatch")
    .map(row => row.id));
  const corrected = new Set(state.correctedSaleIds || []);
  const correctedListings = new Set(state.correctedListingIds || []);
  const present = new Set(state.sales.map(sale => sale.providerSaleId));
  const raw = reviewCandidates.filter(row => {
    const id = String(row?.ebay_listing_id || row?.id || "");
    if (!id || !eligible.has("pkmnprices:" + id) || present.has(id)) return false;
    // A new revision must already have passed this archive's correction poll.
    // An uncorrected old page cannot reinstate a withdrawn or regraded sale.
    if (row.updated_at == null) return !corrected.has(id) && !correctedListings.has(ebayItemId(row.listing_url));
    return corrected.has(id) && Date.parse(row.updated_at) <= Date.parse(body.correctionsThrough);
  });
  const recovered = screenSales(raw, lookup, resolved).sales;
  const accepted = new Set(recovered.map(row => "pkmnprices:" + row.providerSaleId));
  state.sales = [...body.sales, ...recovered];
  state.upstreamExclusions = body.upstreamExclusions.filter(row =>
    row.reason !== "canonical_identity_mismatch" || !accepted.has(row.id));
  state.acceptedCount = state.sales.length;
  state.excludedCount = state.upstreamExclusions.length;
  state.receivedCount = state.acceptedCount + state.excludedCount;
  state.exclusions = { ...body.exclusions, canonicalIdentityMismatch:
    state.upstreamExclusions.filter(row => row.reason === "canonical_identity_mismatch").length };
  return state;
}

// Shared per exact slab, across detail/portfolio/users. Historical pages never
// need fetching again; daily polling uses ingestion time, not the sale date.
function salesArchiveKey(apiKey, lookup) {
  return apiKey +
    "\0ebay-archive-v6:" +
    JSON.stringify([
      String(lookup.pkmnpricesId),
      lookup.name,
      lookup.set,
      lookup.number,
      lookup.language,
      lookup.variant,
      lookup.finish,
      lookup.edition,
      lookup.promoType,
      lookup.grader,
      lookup.grade,
      gradeLabelKey(lookup.gradeQualifier),
      lookup.currency,
    ]);
}

// A single provider product can have many editions and slab labels. Its
// unfiltered history lives separately from every user-facing quote cache.
const cardArchiveKey = (apiKey, id) => apiKey + "\0ebay-card-v1:" + id;

// The request ledger records endpoint paths, never the account, photo,
// certificate or search text. A history crawl must not perpetuate itself:
// only successful card/price/population/offer reads establish activity.
export async function extendActiveCardHistory(db, apiKey, signal) {
  const today = new Date().toISOString().slice(0, 10);
  const key = apiKey + "\0ebay-active-products-v1";
  const cursor = await pkmnPricesRequests.readCache(key);
  if (signal.aborted || cursor?.body?.day === today) return;
  const { data: quota, error } = await db.from("provider_sync_status")
    .select("enabled,daily_credit_day,daily_credit_reserved,daily_credit_budget")
    .eq("provider", "pkmnprices").abortSignal(signal).maybeSingle();
  // Leave at least half the existing allowance for foreground activity.
  // Every upstream page still has to pass the atomic account-wide limiter.
  if (error || !quota?.enabled || quota.daily_credit_budget !== 20_000 ||
      !quota.daily_credit_day || quota.daily_credit_day > today ||
      !Number.isSafeInteger(quota.daily_credit_reserved) ||
      (quota.daily_credit_day === today && quota.daily_credit_reserved + 320 > 10_000)) return;
  const { data, error: usageError } = await db.from("provider_request_usage")
    .select("endpoint").gte("requested_at", new Date(Date.now() - 30 * 86400000).toISOString())
    .eq("http_status", 200).like("endpoint", "/v1/cards/%")
    .not("endpoint", "like", "%/listings/ebay")
    .order("requested_at", { ascending: false }).limit(1000).abortSignal(signal);
  if (usageError || !data?.length || signal.aborted) return;
  const ids = [...new Set(data.flatMap(({ endpoint }) => {
    const match = /^\/v1\/cards\/([1-9]\d{0,11})(?:\/(?:prices\/history|population|listings\/(?:cardmarket|tcgplayer)))?$/.exec(endpoint);
    return match ? [match[1]] : [];
  }))].sort((a, b) => Number(a) - Number(b));
  if (!ids.length) return;
  const start = Math.max(0, ids.findIndex(id => Number(id) > Number(cursor?.body?.after || 0)));
  const token = await pkmnPricesRequests.claimCache(key, signal);
  if (!token) return;
  const result = { day: today, attempted: 0, complete: 0, pages: 0 };
  try {
    // One bounded pass in the existing daily refresh. Checkpoint before
    // each product, so a timeout or a discontinued card cannot starve others.
    for (const id of ids.slice(start).concat(ids.slice(0, start)).slice(0, 8)) {
      if (signal.aborted || new Date().toISOString().slice(0, 10) !== today) break;
      const ttlMs = Date.parse(today) + 86400000 - Date.now();
      await pkmnPricesRequests.saveCache(key, { day: today, after: id }, token, { ttlMs, hold: true });
      const archiveKey = cardArchiveKey(apiKey, id);
      const prior = await pkmnPricesRequests.readCache(archiveKey, { freshOnly: true });
      result.attempted++;
      if (prior?.expires > Date.now()) { result.complete++; continue; }
      const state = await updateSalesArchive(apiKey, {}, { id }, archiveKey, signal, { allGrades: true, onPage: () => result.pages++ });
      if (!state.hasMore) result.complete++;
    }
    return result;
  } finally {
    await pkmnPricesRequests.releaseCache(key, token);
  }
}

function confirmedPrinting(lookup) {
  return [lookup.name, lookup.number, lookup.set, lookup.language, lookup.variant,
    lookup.finish, lookup.edition, lookup.promoType].every(value =>
      value && String(value).toLowerCase() !== "unknown");
}

function saleTier(sale) {
  const grader = String(sale.gradingCompany || "").trim().toUpperCase();
  const grade = saleGrade(sale.grade);
  const gradeQualifier = gradeLabelKey(sale.gradeQualifier ?? "");
  if (grader ? !/^[A-Z0-9 .-]{1,20}$/.test(grader) || !/^(?:[1-9](?:\.5)?|10)$/.test(grade)
      : grade || gradeQualifier) return null;
  return { grader, grade, gradeQualifier, currency: sale.currency };
}

// Count an eBay item only once. Two conflicting observations of one item
// cannot support either grade, even if one matches the requested label.
function cardTransactions(archive) {
  const items = new Map();
  for (const sale of archive.sales) {
    const item = ebayItemId(sale.sourceUrl);
    if (!item || !saleTier(sale) || !["USD", "EUR"].includes(sale.currency) ||
        (sale.saleType && !["auction", "fixed_price", "best_offer_accepted", "sold", "completed", "completed_sale"].includes(sale.saleType)) ||
        !(Date.parse(sale.soldAt) <= Date.now())) continue;
    const old = items.get(item);
    if (old === null) continue;
    if (old && ["amount", "currency", "soldAt", "gradingCompany", "grade", "gradeQualifier", "printing"]
      .some(field => old[field] !== sale[field])) items.set(item, null);
    else if (!old) items.set(item, sale);
  }
  return [...items.values()].filter(Boolean);
}

// An unfinished scan must never hide a targeted lookup for a thin grade.
async function coveredSales(apiKey, lookup, resolved, previous) {
  if (!resolved?.card || !confirmedPrinting(lookup) || (lookup.grader && (!lookup.grade || lookup.gradeQualifier == null))) return null;
  const broad = await pkmnPricesRequests.readCache(cardArchiveKey(apiKey, resolved.id), { freshOnly: true });
  const state = broad?.body;
  if (!state?.allGrades || !state.initialized || state.hasMore || !(broad.expires > Date.now()) ||
      String(state.cardId) !== String(resolved.id) || !matchesPkmnPricesIdentity(resolved.card, lookup) ||
      Date.parse(previous?.retrievedAt) > Date.parse(state.retrievedAt)) return null;
  const transactions = cardTransactions(state);
  // Include older exact history outside the provider's current retention window,
  // except for items superseded by an ingestion or a correction.
  const superseded = new Set([...(state.correctedSaleIds || []), ...state.sales.map(s => s.providerSaleId)]);
  const listings = new Set([...(state.correctedListingIds || []), ...state.sales.map(s => ebayItemId(s.sourceUrl))]);
  const prior = (previous?.sales || []).filter(s => !superseded.has(s.providerSaleId) && !listings.has(ebayItemId(s.sourceUrl)));
  const sales = [...prior, ...transactions].filter(sale =>
    saleMatchesLookup(sale, lookup) && saleMatchesCanonicalIdentity(sale, resolved.card, lookup));
  return {
    cardId: state.cardId, sales, acceptedCount: sales.length, receivedCount: sales.length,
    excludedCount: 0, hasMore: false, nextCursor: null, retrievedAt: state.retrievedAt,
    correctedSaleIds: [...new Set([...(previous?.correctedSaleIds || []), ...state.correctedSaleIds])],
    correctionsThrough: state.correctionsThrough, highestIngestedAt: state.highestIngestedAt,
    syncedThrough: state.syncedThrough, conditionScope: "not_provided",
  };
}

// Operator-facing counts only. No unscreened listing, aggregate of distinct
// grades, user data or provider pagination token leaves this function.
export async function fetchPkmnPricesCoverage(apiKey, lookup, signal) {
  if (!confirmedPrinting(lookup)) throw Error("printing_required");
  const resolved = await resolveCard(apiKey, lookup, signal, { requireLanguageMatch: true, maxAttempts: 1 });
  if (!resolved?.card || !matchesPkmnPricesIdentity(resolved.card, lookup)) return null;
  const key = cardArchiveKey(apiKey, resolved.id);
  const cached = await pkmnPricesRequests.readCache(key, { freshOnly: true });
  const state = cached?.expires > Date.now() ? cached.body
    : await updateSalesArchive(apiKey, lookup, resolved, key, signal, { allGrades: true });
  if (!state?.allGrades || String(state.cardId) !== String(resolved.id)) throw Error("market_archive_missing");
  const buckets = new Map();
  for (const sale of cardTransactions(state)) {
    const tier = saleTier(sale);
    const context = { ...lookup, ...tier };
    if (!saleMatchesLookup(sale, context) || !saleMatchesCanonicalIdentity(sale, resolved.card, context)) continue;
    const k = JSON.stringify(tier);
    if (!buckets.has(k)) buckets.set(k, { ...tier, sales: 0, days: new Set() });
    const bucket = buckets.get(k);
    bucket.sales++;
    bucket.days.add(sale.soldAt.slice(0, 10));
  }
  const groups = [...buckets.values()].map(({ days, ...tier }) => {
    const dates = [...days].sort();
    let longestIntervalDays = null;
    for (let i = 1; i < dates.length; i++)
      longestIntervalDays = Math.max(longestIntervalDays, (Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86400000);
    return { ...tier, days: dates.length, oldest: dates[0], newest: dates.at(-1), longestIntervalDays };
  });
  return { cardId: state.cardId, groups, receivedCount: state.receivedCount, hasMore: state.hasMore,
    pagesRead: state.pagesRead, retrievedAt: state.retrievedAt };
}

// Only a previously validated card and complete printing/grade context can
// have an initialized archive under this key. A miss still resolves the card.
export async function fetchPkmnPricesSalesHistory(apiKey, lookup, signal, { quoteFirst = false } = {}) {
  const previousKey = quoteFirst && lookup.pkmnpricesId ? salesArchiveKey(apiKey, lookup) : null;
  let cached = previousKey ? await pkmnPricesRequests.readCache(previousKey) : null;
  if (cached?.body?.initialized && String(cached.body.cardId) === String(lookup.pkmnpricesId)) {
    if (cached.expires > Date.now() && !cached.body.reviewCandidates) return cached.body;
    if (quoteFirst && cached.body.sales?.length) return { ...cached.body, hasMore: true };
  }
  const resolved = await resolveCard(apiKey, lookup, signal, {
    requireLanguageMatch: Boolean(lookup.language),
  });
  if (!resolved) return { cardId: null, sales: [], hasMore: false };
  lookup = { ...lookup, pkmnpricesId: resolved.id };
  const key = salesArchiveKey(apiKey, lookup);
  if (key !== previousKey) cached = await pkmnPricesRequests.readCache(key);
  // A full history read may already have newer corrections in the shared
  // archive. Keep the instant quote path above and never spend a new market
  // request to supersede a fresh grade-specific cache.
  const previous = cached?.body && reviewCachedSales(cached.body, lookup, resolved);
  const covered = await coveredSales(apiKey, lookup, resolved, previous);
  if (covered) return covered;
  if (cached?.expires > Date.now()) return previous;
  return updateSalesArchive(apiKey, lookup, resolved, key, signal, { quoteFirst });
}

async function updateSalesArchive(apiKey, lookup, resolved, key, signal, { quoteFirst = false, allGrades = false, onPage }) {
  const token = await pkmnPricesRequests.claimCache(key, signal);
  if (!token) return reviewCachedSales((await pkmnPricesRequests.readCache(key)).body, lookup, resolved);
  try {
    const cached = await pkmnPricesRequests.readCache(key);
    const state = structuredClone(
      cached?.body?.initialized
        ? reviewCachedSales(cached.body, lookup, resolved)
        : { sales: [], cardId: String(resolved.id), ...(allGrades ? { allGrades: true, pagesRead: 0 } : {}) },
    );
    const saleKey = (s) =>
      JSON.stringify([s.providerSaleId, s.amount, s.currency, s.soldAt]);
    const rows = new Map(state.sales.map((s) => [saleKey(s), s]));
    const correctedIds = new Set(state.correctedSaleIds || []);
    const correctedListings = new Set(state.correctedListingIds || []);
    const today = new Date().toISOString().slice(0, 10),
      started = Date.now();
    let pages = 0;
    const canContinue = () => pages < (allGrades ? 2 : 4) && Date.now() - started < 4500;
    const nextCursors = new Set();
    const read = async (cursor, since, updatedSince) => {
      const page = await fetchResolvedSalesPage(apiKey, lookup, resolved, signal, {
        limit: 20,
        cursor,
        since,
        updatedSince,
        allGrades,
        maxAttempts: allGrades ? 1 : 3,
        retainedBackfill: !since && !updatedSince,
      });
      pages++;
      if (page.hasMore) {
        if (!page.nextCursor) throw Error("sales_cursor_missing");
        const continuation = JSON.stringify([since, updatedSince, page.nextCursor]);
        if (page.nextCursor === cursor || nextCursors.has(continuation)) throw Error("sales_cursor_repeated");
        nextCursors.add(continuation);
      }
      if (allGrades) {
        state.pagesRead++;
        onPage?.();
      }
      // Regrades and attribution corrections must also remove formerly eligible rows.
      if (updatedSince) {
        const ids = new Set(page.receivedSaleIds);
        const listings = new Set(page.receivedListingIds);
        for (const id of ids) correctedIds.add(id);
        for (const id of listings) correctedListings.add(id);
        for (const [key, row] of rows) {
          if (ids.has(row.providerSaleId) || listings.has(ebayItemId(row.sourceUrl))) {
            correctedIds.add(row.providerSaleId);
            rows.delete(key);
          }
        }
      }
      // Retained older pages cannot resurrect a corrected or regraded sale.
      for (const row of page.sales)
        if (updatedSince || (!correctedIds.has(row.providerSaleId) && !correctedListings.has(ebayItemId(row.sourceUrl))))
          rows.set(saleKey(row), row);
      state.highestIngestedAt =
        [state.highestIngestedAt, page.highestIngestedAt]
          .filter(Boolean)
          .sort()
          .at(-1) || null;
      const correctedPageIds = new Set(updatedSince ? page.receivedSaleIds.map(id => `pkmnprices:${id}`) : []);
      const excluded = new Map(
        (state.upstreamExclusions || []).filter(row => !correctedPageIds.has(row.id)).map((row) => [
          JSON.stringify(row),
          row,
        ]),
      );
      for (const row of page.upstreamExclusions || [])
        if (updatedSince || !correctedIds.has(row.id?.replace(/^pkmnprices:/, ""))) excluded.set(JSON.stringify(row), row);
      state.upstreamExclusions = [...excluded.values()];
      state.excludedCount = state.upstreamExclusions.length;
      state.exclusions = Object.fromEntries(
        Object.entries({
          normalizationRejected: "normalization_rejected",
          contextMismatch: "context_mismatch",
          canonicalIdentityMismatch: "canonical_identity_mismatch",
        }).map(([key, reason]) => [
          key,
          state.upstreamExclusions.filter((row) => row.reason === reason)
            .length,
        ]),
      );
      state.receivedCount = rows.size + state.excludedCount;
      return page;
    };
    let released = false;
    const checkpoint = async (hold) => {
      state.sales = [...rows.values()];
      state.correctedSaleIds = [...correctedIds];
      state.correctedListingIds = [...correctedListings];
      state.acceptedCount = state.sales.length;
      state.hasMore = Boolean(state.backfillCursor || state.updateCursor || state.correctionCursor ||
        state.checkedDay !== today || state.correctionsCheckedDay !== today);
      state.nextCursor = state.backfillCursor || state.updateCursor || state.correctionCursor || null;
      state.retrievedAt = new Date().toISOString();
      // Release with the last page. Avoid uploading the entire mixed archive
      // twice just to clear its lease, even on an incomplete two-page batch.
      released = !hold || !state.hasMore || !canContinue();
      await pkmnPricesRequests.saveCache(key, state, token, {
        pending: state.hasMore,
        hold: !released,
      });
    };
    // An all-grade backfill can span multiple daily jobs. Finish its historical
    // cursor before spending both page slots polling for new rows every day.
    // A partial card never serves as a quote, including during this catch-up.
    const backfill = async () => {
      while (!(quoteFirst && rows.size) && state.backfillCursor && canContinue()) {
        const page = await read(state.backfillCursor, null);
        state.backfillCursor = page.hasMore ? page.nextCursor : null;
        await checkpoint(true);
      }
    };
    if (allGrades && state.initialized && state.checkedDay !== today) await backfill();
    if (!state.initialized) {
      const page = await read(null, null);
      state.backfillCursor = page.hasMore ? page.nextCursor : null;
      state.syncedThrough = state.highestIngestedAt;
      state.checkedDay = page.fetchedDay;
      state.initialized = true;
      await checkpoint(true);
    }
    while (
      (state.updateCursor || state.checkedDay !== today) &&
      canContinue()
    ) {
      if (!state.updateCursor) state.pollSince = state.syncedThrough;
      const page = await read(state.updateCursor, state.pollSince);
      state.updateCursor = page.hasMore ? page.nextCursor : null;
      if (!state.updateCursor) {
        state.syncedThrough = state.highestIngestedAt;
        state.checkedDay = today;
      }
      await checkpoint(true);
    }
    while ((state.correctionCursor || state.correctionsCheckedDay !== today) && canContinue()) {
      if (!state.correctionCursor) {
        // Provider began tracking corrections on October 20. Keep a fixed lower
        // bound throughout pagination; advance only after the complete poll.
        state.correctionSince = state.correctionsThrough || "2026-10-19T00:00:00Z";
        state.correctionPollStarted = new Date().toISOString();
      }
      const page = await read(state.correctionCursor, null, state.correctionSince);
      state.correctionCursor = page.hasMore ? page.nextCursor : null;
      if (!state.correctionCursor) {
        state.correctionsThrough = state.correctionPollStarted;
        state.correctionsCheckedDay = today;
      }
      await checkpoint(true);
    }
    // The detail screen can paint current sales as soon as daily checks finish.
    // Its continuation resumes the same archive and correction cursors.
    await backfill();
    if (!released) await checkpoint(false);
    return state;
  } catch (error) {
    await pkmnPricesRequests.releaseCache(key, token);
    throw error;
  }
}

export async function fetchPkmnPricesOffers(apiKey, lookup, signal) {
  const cardId = await resolveCardId(apiKey, lookup, signal);
  if (!cardId)
    return {
      cardId: null,
      offers: [],
      statuses: { tcgplayer: "unavailable", cardmarket: "unavailable" },
    };

  const fetchMarketplace = async (marketplace) => {
    const url = new URL(
      `${API_URL}/cards/${encodeURIComponent(cardId)}/listings/${marketplace}`,
    );
    if (lookup.condition) url.searchParams.set("condition", lookup.condition);
    if (lookup.language)
      url.searchParams.set("language", providerLanguage(lookup.language));
    url.searchParams.set(
      marketplace === "tcgplayer" ? "printing" : "variant",
      providerPrinting(lookup.variant),
    );
    url.searchParams.set("sort", "price_asc");
    url.searchParams.set("limit", "5");
    try {
      const result = await request(url, apiKey, signal);
      return {
        marketplace,
        status: "live",
        offers: (Array.isArray(result.data) ? result.data : [])
          .map((listing) => normalizePkmnPricesOffer(listing, marketplace))
          .filter(Boolean),
      };
    } catch (error) {
      if (error?.status === 403)
        return { marketplace, status: "plan_required", offers: [] };
      if (error?.status === 404)
        return { marketplace, status: "unavailable", offers: [] };
      if (error?.status === 429)
        return { marketplace, status: "rate_limited", offers: [] };
      throw error;
    }
  };

  const results = await Promise.all([
    fetchMarketplace("tcgplayer"),
    fetchMarketplace("cardmarket"),
  ]);
  return {
    cardId: String(cardId),
    offers: results.flatMap((result) => result.offers),
    statuses: Object.fromEntries(
      results.map((result) => [result.marketplace, result.status]),
    ),
  };
}

export async function fetchPkmnPricesSealedSearch(
  apiKey,
  query,
  language,
  signal,
  limit = 12,
) {
  const url = new URL(`${API_URL}/sealed`);
  url.searchParams.set("name", query);
  const requestedLanguage = providerSealedLanguage(language);
  url.searchParams.set("language", requestedLanguage);
  url.searchParams.set("per_page", String(limit));
  url.searchParams.set("page", "1");
  const result = await request(url, apiKey, signal);
  return (Array.isArray(result.data) ? result.data : []).map((product) =>
    normalizePkmnPricesSealedProduct({
      ...product,
      language: product.language || requestedLanguage,
    }),
  );
}

export async function fetchPkmnPricesSealedProduct(
  apiKey,
  id,
  signal,
  { includeHistory = false, currencies = ["usd", "eur"] } = {},
) {
  const result = await request(
    new URL(`${API_URL}/sealed/${encodeURIComponent(id)}`),
    apiKey,
    signal,
  );
  const product = normalizePkmnPricesSealedProduct(result);
  if (includeHistory) {
    let history = [],
      historyStatus = "unavailable";
    try {
      ({ history, historyStatus } = await fetchPriceHistory(
        apiKey,
        "sealed",
        id,
        {},
        signal,
        { currencies, historyPeriod: "365d", historyLimit: 365 },
      ));
    } catch (error) {
      historyStatus = error?.status === 429 ? "rate_limited" : "unavailable";
    }
    product.history = normalizePkmnPricesCard({ id }, history).history.map(
      (point) => ({
        ...point,
        providerVariantId: `${id}:${point.provider}:sealed`,
        finish: "sealed",
        condition: null,
        quality: { ...point.quality, sourceCondition: point.condition },
      }),
    );
    product.historyStatus = historyStatus;
    product.capabilities.history = historyStatus;
  }
  return product;
}
