import { PRICE_FRESHNESS_POLICY, priceFreshness } from "./pricing.js";
import { gradeLabelKey, MARKET_GRADERS } from "./identity.js";

export const RAW_CONDITIONS = Object.freeze([
  "unknown",
  "near_mint",
  "lightly_played",
  "moderately_played",
  "heavily_played",
  "damaged",
]);
export const GRADERS = Object.freeze([...MARKET_GRADERS, "OTHER"]);

const CONDITION_ALIASES = new Map([
  ["unknown", "unknown"],
  ["not sure", "unknown"],
  ["nm", "near_mint"],
  ["near mint", "near_mint"],
  ["near_mint", "near_mint"],
  ["lp", "lightly_played"],
  ["light play", "lightly_played"],
  ["lightly played", "lightly_played"],
  ["lightly_played", "lightly_played"],
  ["mp", "moderately_played"],
  ["moderate play", "moderately_played"],
  ["moderately played", "moderately_played"],
  ["moderately_played", "moderately_played"],
  ["hp", "heavily_played"],
  ["heavy play", "heavily_played"],
  ["heavily played", "heavily_played"],
  ["heavily_played", "heavily_played"],
  ["dmg", "damaged"],
  ["damage", "damaged"],
  ["damaged", "damaged"],
]);

const GRADER_ALIASES = new Map([
  ...MARKET_GRADERS.map(grader => [grader, grader]),
  ["PROFESSIONAL SPORTS AUTHENTICATOR", "PSA"],
  ["BECKETT", "BGS"],
  ["BECKETT GRADING SERVICES", "BGS"],
  ["CERTIFIED GUARANTY COMPANY", "CGC"],
  ["ACE GRADING", "ACE"],
  ["SPORTSCARD GUARANTY", "SGC"],
]);

export function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function normalizeRawCondition(value) {
  const original = String(value ?? "").trim();
  return {
    normalized:
      CONDITION_ALIASES.get(original.toLowerCase().replaceAll("-", " ")) ||
      null,
    original,
  };
}

export function normalizeGrader(value) {
  const original = String(value ?? "").trim();
  if (!original) return { normalized: null, original };
  return {
    normalized: GRADER_ALIASES.get(original.toUpperCase()) || "OTHER",
    original,
  };
}

export function normalizeGrade(value) {
  if (value === null || value === undefined || String(value).trim() === "")
    return null;
  const grade = Number(value);
  if (
    !Number.isFinite(grade) ||
    grade < 1 ||
    grade > 10 ||
    Math.round(grade * 10) !== grade * 10
  )
    return null;
  return Number.isInteger(grade) ? String(grade) : grade.toFixed(1);
}

export function gradedCopyContextKey(item = {}) {
  if (item.cardState !== "graded" || Number(item.quantity) > 1) return null;
  const printing = [
    item.collectibleId || item.variantId || item.cardId,
    item.cardId,
    item.setId || item.set,
    item.number,
    item.language,
    item.finish,
    item.edition,
    item.promoType,
    item.variant,
  ];
  return JSON.stringify([
    printing,
    String(item.gradingCompany || "")
      .trim()
      .toUpperCase(),
    String(item.grade || "").trim(),
    gradeLabelKey(item.gradeQualifier),
  ]);
}

export function gradedCopyGroup(items = [], selected = null) {
  const key = gradedCopyContextKey(selected);
  if (!key) return null;
  const copies = items
    .filter((item) => gradedCopyContextKey(item) === key)
    .sort((left, right) =>
      String(left.createdAt || left.uid).localeCompare(
        String(right.createdAt || right.uid),
      ),
    );
  return {
    key,
    copies,
    activeCount: copies.filter((item) => Number(item.quantity) === 1).length,
    selectedIndex: Math.max(
      0,
      copies.findIndex((item) => item.uid === selected.uid),
    ),
  };
}

const GRADER_CERTIFICATION_LOOKUPS = Object.freeze({
  PSA: Object.freeze({
    graderName: "PSA",
    lookupUrl: "https://www.psacard.com/cert",
    expectedFormat: "numbers printed beneath the barcode",
  }),
  BGS: Object.freeze({
    graderName: "Beckett",
    lookupUrl: "https://www.beckett.com/grading/card-lookup?flag=1",
    expectedFormat: "the certification number on the Beckett label",
  }),
  CGC: Object.freeze({
    graderName: "CGC Cards",
    lookupUrl: "https://www.cgccards.com/certlookup/",
    expectedFormat: "numbers printed beside the CGC barcode",
  }),
  TAG: Object.freeze({
    graderName: "TAG",
    lookupUrl: "https://taggrading.com/pages/cert-search",
    expectedFormat: "typically one letter followed by seven numbers",
  }),
  SGC: Object.freeze({
    graderName: "SGC",
    lookupUrl: "https://www.gosgc.com/auth-code",
    expectedFormat:
      "seven digits for black labels or all 11 characters for older labels",
  }),
});

export function graderCertificationLookup(grader, certificationNumber) {
  const normalizedGrader = normalizeGrader(grader).normalized;
  const provider = GRADER_CERTIFICATION_LOOKUPS[normalizedGrader] || null;
  const certification = String(certificationNumber ?? "")
    .trim()
    .slice(0, 120);
  const compact = certification.replace(/\s+/g, "");
  let directUrl = null;
  let formatRecognized = false;
  if (provider && compact) {
    if (normalizedGrader === "PSA" && /^\d{5,12}$/.test(compact)) {
      directUrl = `https://www.psacard.com/cert/${compact}`;
      formatRecognized = true;
    } else if (normalizedGrader === "CGC" && /^\d{7,20}$/.test(compact)) {
      directUrl = `https://www.cgccards.com/certlookup/${compact}/`;
      formatRecognized = true;
    } else if (normalizedGrader === "TAG" && /^[A-Z0-9]{8}$/i.test(compact)) {
      directUrl = `https://tagd.co/${compact.toUpperCase()}`;
      formatRecognized = true;
    } else if (normalizedGrader === "BGS") {
      formatRecognized = /^[A-Z0-9-]{5,24}$/i.test(compact);
    } else if (normalizedGrader === "SGC") {
      formatRecognized =
        /^\d{7}$/.test(compact) || /^\d{7}-[A-Z0-9]{3}$/i.test(compact);
    }
  }
  return {
    grader: normalizedGrader,
    graderName: provider?.graderName || String(grader || "Grader").trim(),
    certification,
    lookupUrl: directUrl || provider?.lookupUrl || null,
    direct: Boolean(directUrl),
    supported: Boolean(provider),
    formatRecognized,
    expectedFormat:
      provider?.expectedFormat || "the identifier on the slab label",
  };
}

export function canonicalCardFingerprint(card) {
  const identity = [
    card.game || "pokemon",
    card.language,
    card.setCode || card.set_id,
    card.setName || card.set,
    card.cardNumber || card.number,
    card.printedTotal,
    card.name,
    card.releaseYear || card.releaseDate,
    card.rarity,
    card.variant,
    card.finish,
    card.edition,
    card.firstEdition,
    card.shadowless,
    card.promo,
  ].map(normalizeText);
  return identity.join("|");
}

function observationSlabKey(value) {
  const grader = normalizeGrader(value.grader || value.gradingCompany);
  const grade = normalizeGrade(value.grade);
  // OTHER is a storage fallback, never a group of interchangeable companies.
  const company = grader.normalized === "OTHER" ? grader.original.toUpperCase() : grader.normalized;
  const qualifier = gradeLabelKey(value.gradeQualifier);
  return JSON.stringify([company, grade, qualifier]);
}

export function assetKey(value) {
  const cardState =
    value.cardState ||
    (value.gradingCompany || value.grader ? "graded" : "raw");
  return [
    value.cardId || value.id,
    value.cardVariantId || value.variantId || value.variant,
    cardState,
    cardState === "raw"
      ? normalizeRawCondition(value.rawCondition || value.condition).normalized
      : "",
    // Keep the two empty legacy slots in keys for ungraded observations.
    cardState === "graded" ? observationSlabKey(value) : "|",
    String(value.currency || "USD").toUpperCase(),
  ].join("|");
}

export function isCompatibleObservation(observation, position) {
  const amount = Number(observation?.marketPrice ?? observation?.amount);
  if (!Number.isFinite(amount) || amount <= 0) return false;
  if (
    String(observation.currency || "").toUpperCase() !==
    String(position.currency || "USD").toUpperCase()
  )
    return false;
  const state =
    position.cardState ||
    (position.gradingCompany || position.grader ? "graded" : "raw");
  const observationState =
    observation.cardState ||
    (observation.gradingCompany || observation.grader ? "graded" : "raw");
  if (state !== observationState) return false;
  if (
    position.finish &&
    observation.finish &&
    normalizeText(position.finish) !== normalizeText(observation.finish)
  )
    return false;
  if (
    position.edition &&
    observation.edition &&
    normalizeText(position.edition) !== normalizeText(observation.edition)
  )
    return false;
  if (state === "graded") {
    const company = normalizeGrader(position.grader || position.gradingCompany).normalized;
    if (!company || company === "OTHER" || !normalizeGrade(position.grade)) return false;
    if (["CGC", "BGS"].includes(company) && Number(position.grade) === 10 &&
        gradeLabelKey(position.gradeQualifier) == null) return false;
    return observationSlabKey(position) === observationSlabKey(observation);
  }
  const requested = normalizeRawCondition(
    position.rawCondition || position.condition,
  ).normalized;
  const observed = normalizeRawCondition(
    observation.rawCondition || observation.condition,
  ).normalized;
  return !requested || !observed || requested === observed;
}

export function observationTimestamp(observation) {
  return new Date(
    observation.providerUpdatedAt ||
      observation.observedAt ||
      observation.retrievedAt ||
      0,
  ).getTime();
}

export function selectValuation(observations, position, options = {}) {
  const now = Number(options.now ?? Date.now());
  const authority =
    position.cardState === "graded" || position.gradingCompany
      ? ["pkmnprices", "cardladder", "alt"]
      : ["pkmnprices", "tcgplayer", "tcgdex", "cardmarket"];
  const compatible = (observations || []).filter(
    (item) => isCompatibleObservation(item, position) && !item.anomalous,
  );
  compatible.sort((left, right) => {
    const providerRank = (value) => {
      const provider = String(
        value.provider || value.source || "",
      ).toLowerCase();
      const exact = authority.indexOf(provider);
      const aggregate =
        provider === "tcgplayer" &&
        String(value.quality?.aggregator || "").toLowerCase() === "pkmnprices"
          ? 0
          : exact;
      return aggregate < 0 ? authority.length : aggregate;
    };
    return (
      providerRank(left) - providerRank(right) ||
      observationTimestamp(right) - observationTimestamp(left)
    );
  });
  const selected = compatible[0] || null;
  if (!selected)
    return {
      selected: null,
      compatible: [],
      stale: false,
      reason: "unavailable",
    };
  const legacyLiveHours = Number(options.staleAfterHours);
  const policy = Number.isFinite(legacyLiveHours)
    ? {
        ...PRICE_FRESHNESS_POLICY,
        market_index: {
          liveHours: legacyLiveHours,
          staleHours: legacyLiveHours,
        },
      }
    : PRICE_FRESHNESS_POLICY;
  const freshness = priceFreshness(selected, { now, policy });
  return {
    selected,
    compatible,
    stale: freshness.status !== "live",
    freshness,
    reason: freshness.status === "live" ? "exact_match" : "exact_match_stale",
  };
}

export function observationKey(observation) {
  return [
    assetKey(observation),
    observation.provider,
    observation.market,
    observation.valuationType || observation.priceType,
    observation.observedAt,
    observation.marketPrice ?? observation.amount,
  ].join("|");
}

export function detectPriceAnomaly(previous, next, thresholdPercent = 40) {
  const before = Number(previous?.marketPrice ?? previous?.amount);
  const after = Number(next?.marketPrice ?? next?.amount);
  if (!(before > 0) || !(after > 0)) return null;
  const changePercent = Math.abs((after - before) / before) * 100;
  return changePercent > thresholdPercent
    ? { type: "price_jump", changePercent }
    : null;
}
