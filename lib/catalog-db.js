import { parseCatalogQuery, rankTcgdexCard, searchTcgdexCardsPage } from "./providers/tcgdex.js";
import {
  normalizeVariantOption,
  resolveIdentityCandidates,
} from "./identity.js";

const SELECT = `
  id,
  name,
  collector_number,
  rarity,
  artist,
  language,
  card_sets!inner(
    id,
    name,
    canonical_key,
    series,
    release_date,
    language,
    official_count,
    total_count,
    set_external_ids(provider,external_id)
  ),
  card_variants(
    id,
    finish,
    edition,
    language,
    variant_type,
    is_holo,
    is_reverse_holo,
    is_first_edition,
    is_shadowless,
    is_promo,
    metadata
  ),
  card_images(provider,size,url),
  card_external_ids(provider,external_id)
`;

function collectorKeys(value) {
  const compact = String(value || "").replace(/[^a-z0-9]/gi, "");
  const match = /^([a-z]*)(\d+)([a-z]*)$/i.exec(compact);
  if (!match) return compact ? [compact.toUpperCase()] : [];
  const prefix = match[1].toUpperCase();
  const number = String(Number(match[2]));
  const suffix = match[3].toUpperCase();
  return [
    ...new Set(
      [
        number,
        number.padStart(2, "0"),
        number.padStart(3, "0"),
        number.padStart(4, "0"),
      ].map((digits) => `${prefix}${digits}${suffix}`),
    ),
  ];
}

function nameKey(value) {
  return String(value || "")
    .replace(/\s*δ\s*/g, " ")
    .trim()
    .toLowerCase();
}

function firstExternal(rows, provider) {
  return (
    (Array.isArray(rows) ? rows : []).find(
      (row) => row?.provider === provider && row?.external_id,
    )?.external_id || null
  );
}

function internalCard(row, language) {
  const set = row.card_sets || {};
  const storedTcgdexId = firstExternal(row.card_external_ids, "tcgdex");
  const storedSetTcgdexId = firstExternal(set.set_external_ids, "tcgdex");
  const tcgdexId = storedTcgdexId?.startsWith(`${language}:`)
    ? storedTcgdexId.slice(language.length + 1)
    : storedTcgdexId;
  const setTcgdexId = storedSetTcgdexId?.startsWith(`${language}:`)
    ? storedSetTcgdexId.slice(language.length + 1)
    : storedSetTcgdexId;
  const images = Array.isArray(row.card_images) ? row.card_images : [];
  const preferredImage =
    images.find(
      (entry) => entry.provider === "tcgplayer" && entry.size === "large",
    ) ||
    images.find((entry) => entry.size === "large") ||
    images.find((entry) => entry.size === "small") ||
    null;
  const image = preferredImage?.url || null;
  const thumb =
    images.find((entry) => entry.size === "small")?.url || image || null;
  const variantOptions = (
    Array.isArray(row.card_variants) ? row.card_variants : []
  )
    .filter(
      (entry) =>
        !entry?.language || String(entry.language).toLowerCase() === language,
    )
    .map((entry) =>
      normalizeVariantOption(
        {
          ...entry,
          collectibleId: entry.id,
          promoType:
            entry.metadata?.promoType ||
            entry.metadata?.promo_type ||
            (entry.is_promo ? "promo" : "none"),
        },
        { language },
      ),
    );
  const finishes = [...new Set(variantOptions.map((entry) => entry.label))];
  const official = Number(set.official_count) || null;
  const localId = String(row.collector_number || "");
  return {
    id: tcgdexId ? `tcgdex:${language}:${tcgdexId}` : `catalog:${row.id}`,
    internalId: row.id,
    externalIds: tcgdexId ? { tcgdex: tcgdexId } : {},
    cardId: row.id,
    collectibleId:
      variantOptions.length === 1 ? variantOptions[0].collectibleId : null,
    name: row.name || "",
    set: set.name || "",
    setId: setTcgdexId || "",
    number: official ? `${localId}/${official}` : localId,
    localId,
    rarity: row.rarity || null,
    artist: row.artist || null,
    language: row.language || language,
    release: set.release_date || null,
    variants: finishes,
    variantOptions,
    image,
    imageProvider: preferredImage?.provider || null,
    referenceImages: images
      .filter((entry) => entry?.url)
      .map((entry) => ({
        provider: entry.provider || "catalog",
        size: entry.size || "unknown",
        url: entry.url,
      })),
    thumb,
    _rankShape: {
      id: tcgdexId || row.id,
      name: row.name || "",
      localId,
      rarity: row.rarity || null,
      variants: Object.fromEntries(finishes.map((finish) => [finish, true])),
      image,
      set: {
        id: setTcgdexId || set.id,
        name: set.name || "",
        cardCount: {
          official,
          total: Number(set.total_count) || null,
        },
      },
    },
  };
}

async function runQuery(build) {
  const result = await build().limit(60);
  if (result.error) throw result.error;
  return Array.isArray(result.data) ? result.data : [];
}

// The lightweight internal catalog often stores only a TCGdex ID. Resolve it
// on a guide request, never in the path to search results or a slab price.
export async function resolveGuideProduct(database, expected, signal) {
  const text = value => String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ")
    .replace(/[’‘]/g, "'").toLowerCase();
  const number = value => text(value).replace(/(^|\/)([a-z]*)0+(?=\d)/g, "$1$2");
  const sameCard = card => card.language === expected.language &&
    text(card.name) === text(expected.name) && text(card.set) === text(expected.set) &&
    number(card.number) === number(expected.number);
  let id = expected.tcgdex;
  if (!id) {
    if (!database || !expected.number.includes("/")) return null;
    const page = await searchInternalCatalogPage(database, expected.number, expected.language,
      { set: expected.set, signal, limit: 2 });
    if (page.hasMore || page.cards.length !== 1 || !sameCard(page.cards[0])) return null;
    id = page.cards[0].externalIds?.tcgdex;
  }
  if (!id || parseCatalogQuery(id).providerId !== id) return null;
  const { cards } = await searchTcgdexCardsPage(id, expected.language, { limit: 1 }, signal);
  if (cards.length !== 1 || !sameCard(cards[0]) || cards[0].externalIds.tcgdex !== id) return null;
  return cards[0].externalIds.cardmarket ?? null;
}

export function summarizeCatalogResolution(cards, parsed) {
  if (!cards.length)
    return {
      status: "no_match",
      recommendedId: null,
      recommendedCollectibleId: null,
      confidence: 0,
      ambiguity: ["no_internal_match"],
      requiresConfirmation: true,
    };
  const exact = cards.filter(
    (card) => card.match?.confidence === "Exact match",
  );
  const top = cards[0];
  const runnerUp = cards[1];
  const margin =
    Number(top.match?.score || 0) - Number(runnerUp?.match?.score || 0);
  const hasNameAndNumber = Boolean(parsed.name && parsed.localId);
  const uniqueExact = exact.length === 1 && top.id === exact[0].id;
  const decisiveStrong =
    hasNameAndNumber &&
    top.match?.confidence === "Strong match" &&
    Number(top.match?.score || 0) >= 250 &&
    margin >= 45;
  const recommended = uniqueExact || decisiveStrong;
  const variantResolution = resolveIdentityCandidates(
    {
      name: parsed.name,
      set: parsed.setName,
      number: parsed.localId,
      language: top.language,
      finish: parsed.hints?.find((hint) => /holo|parallel|normal/i.test(hint)),
      edition: parsed.hints?.find((hint) =>
        /edition|shadowless|parallel/i.test(hint),
      ),
    },
    (top.variantOptions || []).map((option) => ({
      ...option,
      name: top.name,
      set: top.set,
      number: top.localId || top.number,
    })),
  );
  const ambiguity = [];
  if (exact.length > 1) ambiguity.push("multiple_exact_printings");
  if (!parsed.name && parsed.localId)
    ambiguity.push("collector_number_not_unique");
  if (!hasNameAndNumber) ambiguity.push("insufficient_printed_identity");
  if (!recommended && runnerUp && margin < 45)
    ambiguity.push("close_candidates");
  if (recommended && (top.variantOptions || []).length > 1)
    ambiguity.push("multiple_variants");
  return {
    status: recommended ? "exact" : "review",
    recommendedId: recommended ? top.id : null,
    recommendedCollectibleId:
      recommended && variantResolution.status === "exact"
        ? variantResolution.recommendedId
        : null,
    confidence: uniqueExact ? 0.98 : decisiveStrong ? 0.88 : 0.55,
    ambiguity: [...new Set(ambiguity)],
    requiresConfirmation: true,
    variantResolution,
  };
}

export async function searchInternalCatalog(
  database,
  query,
  language = "en",
  limit = 12,
) {
  const parsed = parseCatalogQuery(query);
  const queries = [];
  const numberKeys = collectorKeys(parsed.localId);
  const name = nameKey(parsed.name);
  const base = () =>
    database.from("cards").select(SELECT).eq("language", language);

  if (numberKeys.length && name)
    queries.push(() =>
      base().in("collector_key", numberKeys).eq("name_key", name),
    );
  if (numberKeys.length)
    queries.push(() => base().in("collector_key", numberKeys));
  if (name) {
    queries.push(() => base().eq("name_key", name));
    const safePrefix = name.replace(/[%_,()]/g, " ").trim();
    if (safePrefix) queries.push(() => base().ilike("name", `${safePrefix}%`));
  }
  if (!queries.length)
    return {
      cards: [],
      parsedQuery: parsed,
      resolution: summarizeCatalogResolution([], parsed),
      source: "internal",
    };

  const pages = await Promise.all(queries.slice(0, 4).map(runQuery));
  const unique = new Map();
  for (const row of pages.flat())
    if (row?.id && !unique.has(row.id)) unique.set(row.id, row);
  const ranked = [...unique.values()]
    .map((row) => internalCard(row, language))
    .map((card) => {
      const match = rankTcgdexCard(card._rankShape, parsed, language);
      const { _rankShape, ...normalized } = card;
      return { ...normalized, match };
    })
    .filter((card) => !name || nameKey(card.name) === name)
    .filter(
      (card) =>
        !parsed.total ||
        String(card.number || "").split("/")[1] === String(parsed.total),
    )
    .filter(
      (card) =>
        !parsed.setName || nameKey(card.set) === nameKey(parsed.setName),
    )
    .sort(
      (left, right) =>
        right.match.score - left.match.score ||
        Number(Boolean(right.image)) - Number(Boolean(left.image)) ||
        left.name.localeCompare(right.name),
    );
  const cards = ranked.slice(0, Math.min(24, Math.max(1, Number(limit) || 12)));
  return {
    cards,
    parsedQuery: parsed,
    resolution: summarizeCatalogResolution(cards, parsed),
    source: "internal",
  };
}

// Browse one deterministic page; keep the legacy ranked resolver for camera callers.
export async function searchInternalCatalogPage(
  database,
  query,
  language = "en",
  { limit = 12, offset = 0, set = "", signal } = {},
) {
  const parsed = parseCatalogQuery(query);
  if (parsed.providerId || parsed.setCode || parsed.hints.length)
    return { cards: [], hasMore: false, parsedQuery: parsed };
  let request = database.from("cards").select(SELECT).eq("language", language);
  const name = nameKey(parsed.name);
  const numberKeys = collectorKeys(parsed.localId);
  // Add search candidates only. A typed shorthand ("Umbreon 215") may omit
  // the card class, but identity checks and price lookups use the full name.
  if (name && typeof query === "string" && language === "en" &&
      (numberKeys.length || set || parsed.setName) && !/[☆★]/.test(name)) {
    const names = [name, `${name} ☆`];
    if (numberKeys.length && !parsed.total && !/[ -](v|max|vmax|vstar|ex|gx|break|lv\.x)$/.test(name))
      for (const suffix of [" v", " vmax", " vstar", " ex", "-ex", " gx", "-gx", " break", " lv.x"])
        names.push(name + suffix);
    request = request.in("name_key", names);
  } else if (name) request = request.eq("name_key", name);
  if (numberKeys.length) request = request.in("collector_key", numberKeys);
  const exactSet = set || parsed.setName;
  if (exactSet)
    request = request.ilike(
      "card_sets.name",
      exactSet.replace(/[\\%_]/g, "\\$&"),
    );
  if (parsed.total)
    request = request.eq("card_sets.official_count", Number(parsed.total));
  if (!name && !numberKeys.length && !exactSet)
    return { cards: [], hasMore: false, parsedQuery: parsed };
  request = request
    .order("id", { ascending: true })
    .range(offset, offset + limit);
  if (signal) request = request.abortSignal(signal);
  const result = await request;
  if (result.error) throw result.error;
  const rows = Array.isArray(result.data) ? result.data : [];
  const cards = rows.slice(0, limit).map((row) => {
    const { _rankShape, ...card } = internalCard(row, language);
    return { ...card, match: rankTcgdexCard(_rankShape, parsed, language) };
  });
  return {
    cards,
    hasMore: rows.length > limit,
    parsedQuery: parsed,
    resolution: summarizeCatalogResolution(cards, parsed),
  };
}
