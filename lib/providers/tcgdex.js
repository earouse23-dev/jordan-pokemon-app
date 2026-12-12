const API_URL = "https://api.tcgdex.net/v2";
const PRICE_FIELDS = {
  lowPrice: "low",
  midPrice: "mid",
  highPrice: "high",
  marketPrice: "market",
  directLowPrice: "low",
};
const CARDMARKET_FIELDS = new Set([
  "avg",
  "low",
  "trend",
  "avg1",
  "avg7",
  "avg30",
  "avg-holo",
  "low-holo",
  "trend-holo",
  "avg1-holo",
  "avg7-holo",
  "avg30-holo",
]);
const SET_ALIASES = [
  ["crown zenith galarian gallery", "Crown Zenith: Galarian Gallery"],
  ["galarian gallery", "Crown Zenith: Galarian Gallery"],
  ["twilight masquerade", "Twilight Masquerade"],
  ["ex team rocket returns", "Team Rocket Returns"],
  ["team rocket returns", "Team Rocket Returns"],
  ["ex deoxys", "Deoxys"],
  ["evolving skies", "Evolving Skies"],
  ["crown zenith", "Crown Zenith"],
  ["base set 2", "Base Set 2"],
  ["base set", "Base Set"],
  ["neo discovery", "Neo Discovery"],
  ["brilliant stars", "Brilliant Stars"],
  ["lost origin", "Lost Origin"],
  ["silver tempest", "Silver Tempest"],
  ["shining legends", "Shining Legends"],
  ["surging sparks", "Surging Sparks"],
  ["base", "Base Set"],
  ["pokemon 151", "151"],
  ["scarlet violet 151", "151"],
  ["sv 151", "151"],
  ["151", "151"],
];
const SEARCH_HINTS = [
  [/\b(?:special illustration rare|sir)\b/gi, "Special illustration rare"],
  [/\b(?:illustration rare|ir)\b/gi, "Illustration rare"],
  [/\bfull[ -]?art\b/gi, "Full art"],
  [/\breverse(?: holo)?\b/gi, "Reverse holo"],
  [/\b(?:holo|holofoil)\b/gi, "Holo"],
  [/\bpromo(?:tional)?\b/gi, "Promo"],
  [/\b1st[ -]?edition\b/gi, "First edition"],
  [/\bshadowless\b/gi, "Shadowless"],
];

function amount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function comparable(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function words(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function collectorPart(value) {
  const match = /^([a-z]*)(\d+)([a-z]*)$/i.exec(String(value || "").trim());
  return match
    ? `${match[1].toUpperCase()}${Number(match[2])}${match[3].toUpperCase()}`
    : String(value || "").toUpperCase();
}

function fullCollectorNumber(card) {
  const total = card?.set?.cardCount?.official;
  return total ? `${card.localId}/${total}` : String(card?.localId || "");
}

// Slab headers sometimes arrive as part of the observed title; keep only the card name for lookup.
export function normalizeCatalogName(value, setName = "") {
  const editionSuffix = /\s*-\s*1st\s*ed(?:ition)?\.?$/i;
  let name = String(value || "").trim()
    .replace(/^(?:19|20)\d{2}\s+pok[eé]mon\s+(?:(?:japanese|english|german)\s+)?(?:EX\s+)?/i, "");
  const set = String(setName || "").trim().replace(editionSuffix, "").trim();
  const withoutEdition = name.replace(editionSuffix, "").trim();
  if (set && withoutEdition.toLowerCase().endsWith(set.toLowerCase())) {
    const prefix = withoutEdition.slice(0, -set.length);
    if (prefix.trim() && /[\s-]$/.test(prefix)) name = prefix.replace(/[\s-]+$/, "");
  }
  return name
    .replace(/\s*δ\s*/g, " ")
    .replace(/\s*\(delta species\)\s*/gi, " ")
    .replace(/\s*-\s*holo$/i, "")
    .trim();
}

export function parseCatalogQuery(query) {
  // Vision already separates these fields. Re-parsing a concatenated name/set
  // loses unfamiliar sets and slab numbers that lack a printed denominator.
  if (query && typeof query === "object") {
    const number = String(query.collectorNumber || "").replace(/^#/, "");
    let observedName = normalizeCatalogName(query.name, query.setName);
    if (query.language === "en" && query.printingHints?.some(hint => /^EX$/i.test(hint)) && observedName && !/\bEX$/i.test(observedName)) observedName += " EX";
    const parsed = parseCatalogQuery(!number || number.includes("/") ? number : `#${number}`);
    return {
      ...parsed,
      original: [query.name, query.setName, number].filter(Boolean).join(" "),
      name: observedName,
      setName: String(query.setName || "").replace(/\s*-\s*1st\s*ed(?:ition)?\.?$/i, "").trim(),
      providerId: null,
    };
  }
  const original = String(query || "").trim();
  // Printed Mega titles join M to the name; catalog titles separate it.
  let remainder = original.replace(/\bM(?=[A-Z][a-z])/g, "M ");
  const hints = [];
  const providerId =
    /^[A-Za-z0-9.]+-[A-Za-z0-9]+$/.test(original) && !original.includes("/")
      ? original
      : null;
  if (providerId)
    return {
      original,
      name: "",
      localId: "",
      total: "",
      setName: "",
      setCode: "",
      providerId,
      hints,
    };

  const numberMatch =
    /\b([A-Za-z]{0,3}\d{1,4}[A-Za-z]?)\s*\/\s*([A-Za-z]{0,3}\d{1,4}[A-Za-z]?)\b/i.exec(
      remainder,
    );
  const explicitNumber =
    /(?:#|\bno\.?\s*)([A-Za-z]{0,3}\d{1,4}[A-Za-z]?)\b/i.exec(remainder);
  let localId = collectorPart(numberMatch?.[1] || explicitNumber?.[1] || "");
  const total = collectorPart(numberMatch?.[2] || "");
  if (numberMatch) remainder = remainder.replace(numberMatch[0], " ");
  else if (explicitNumber)
    remainder = remainder.replace(explicitNumber[0], " ");

  let setName = "";
  const normalizedRemainder = words(remainder);
  for (const [alias, canonical] of SET_ALIASES) {
    const aliasWords = words(alias);
    const pattern = new RegExp(
      `(^|\\s)${aliasWords.replace(/\s+/g, "\\s+")}($|\\s)`,
      "i",
    );
    if (!pattern.test(normalizedRemainder)) continue;
    setName = canonical;
    remainder = remainder.replace(
      new RegExp(alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"),
      " ",
    );
    break;
  }

  let setCode = "";
  const setCodeMatch = /\b(?:set\s+)?([a-z]{1,8}\d{1,3}(?:\.\d+)?)\b/i.exec(
    remainder,
  );
  if (setCodeMatch) {
    setCode = setCodeMatch[1];
    remainder = remainder.replace(setCodeMatch[0], " ");
  }

  for (const [pattern, label] of SEARCH_HINTS) {
    pattern.lastIndex = 0;
    if (pattern.test(remainder)) hints.push(label);
    pattern.lastIndex = 0;
    remainder = remainder.replace(pattern, " ");
  }

  // Search shorthand such as “Mudkip 107”. Resolve set aliases (notably
  // Pokémon 151 and Base Set 2) first. Keep bare years and card names intact.
  if (!localId) {
    const shorthand = /^(.+?\S)\s+(\d{1,3})$/.exec(remainder.trim());
    if (shorthand && !/\b(?:psa|bgs|cgc|tag|sgc|grade|lv\.?)$/i.test(shorthand[1])) {
      localId = collectorPart(shorthand[2]);
      remainder = shorthand[1];
    }
  }
  const name = remainder.replace(/\bgold[ -]star\b/gi, "☆").replace(/\s+/g, " ").trim();
  return {
    original,
    name,
    localId,
    total,
    setName,
    setCode,
    providerId: null,
    hints,
  };
}

export function rankTcgdexCard(card, parsed, language) {
  let score = 0;
  const reasons = [];
  const cardName = words(card.name);
  const wantedName = words(parsed.name);
  const cardSet = words(card.set?.name);
  const wantedSet = words(parsed.setName);
  const cardLocal = collectorPart(card.localId);
  const officialTotal = collectorPart(card.set?.cardCount?.official);
  const exactChecks = [];

  let nameMatchQuality = wantedName ? "none" : "not-requested";
  if (wantedName) {
    exactChecks.push(cardName === wantedName);
    if (cardName === wantedName) {
      score += 130;
      reasons.push("exact name");
      nameMatchQuality = "exact";
    } else if (cardName.startsWith(wantedName)) {
      score += 90;
      reasons.push("name starts with search");
      nameMatchQuality = "prefix";
    } else {
      const tokens = wantedName.split(" ").filter(Boolean);
      const matched = tokens.filter((token) => cardName.includes(token)).length;
      score += matched * 22;
      if (matched === tokens.length) {
        reasons.push("all name terms");
        nameMatchQuality = "tokens";
      }
    }
  }
  if (parsed.localId)
    exactChecks.push(cardLocal === collectorPart(parsed.localId));
  if (parsed.localId && cardLocal === collectorPart(parsed.localId)) {
    score += 125;
    reasons.push("exact collector number");
  }
  if (parsed.total)
    exactChecks.push(officialTotal === collectorPart(parsed.total));
  if (parsed.total && officialTotal === collectorPart(parsed.total)) {
    score += 105;
    reasons.push("exact set number");
  }
  if (wantedSet) exactChecks.push(cardSet === wantedSet);
  if (wantedSet && cardSet === wantedSet) {
    score += 115;
    reasons.push("exact set");
  } else if (wantedSet && cardSet.includes(wantedSet)) {
    score += 70;
    reasons.push("matching set");
  }
  if (parsed.setCode)
    exactChecks.push(comparable(card.set?.id) === comparable(parsed.setCode));
  if (
    parsed.setCode &&
    comparable(card.set?.id) === comparable(parsed.setCode)
  ) {
    score += 115;
    reasons.push("exact set code");
  }
  if (parsed.providerId) exactChecks.push(card.id === parsed.providerId);
  if (parsed.providerId && card.id === parsed.providerId) {
    score += 400;
    reasons.push("exact provider ID");
  }
  const hintText = words(
    [
      card.rarity,
      ...Object.entries(card.variants || {})
        .filter(([, enabled]) => enabled)
        .map(([key]) => key),
    ].join(" "),
  );
  for (const hint of parsed.hints) {
    const hintWords = words(hint);
    if (
      hintWords
        .split(" ")
        .every(
          (token) =>
            hintText.includes(token) ||
            (token === "first" && hintText.includes("firstedition")),
        )
    ) {
      score += 18;
      reasons.push(hint.toLowerCase());
    }
  }
  if (card.image) score += 3;
  if (language) score += 2;
  const allExplicitDetailsMatch =
    exactChecks.length > 0 && exactChecks.every(Boolean);
  const nameSupportsConfidence = nameMatchQuality !== "none";
  const numberOnlyAlternative =
    wantedName &&
    !nameSupportsConfidence &&
    reasons.some((reason) => reason.includes("number"));
  return {
    score,
    reasons,
    confidence: allExplicitDetailsMatch
      ? "Exact match"
      : score >= 130 && nameSupportsConfidence
        ? "Strong match"
        : numberOnlyAlternative
          ? "Number-only alternative"
          : "Possible match",
  };
}

function finishFromPricingKey(value) {
  const key = String(value || "").toLowerCase();
  if (key.includes("1st") && (key.includes("holo") || key.includes("foil")))
    return "1stEditionHolofoil";
  if (key.includes("1st")) return "1stEditionNormal";
  if (key.includes("reverse")) return "reverseHolofoil";
  if (
    key.includes("unlimited") &&
    (key.includes("holo") || key.includes("foil"))
  )
    return "holofoil";
  if (key.includes("holo") || key.includes("foil")) return "holofoil";
  return "normal";
}

function imageUrls(card) {
  const base = card?.image || null;
  return {
    small: base ? `${base}/low.webp` : null,
    large: base ? `${base}/high.png` : null,
  };
}

function tcgdexExternalIds(card) {
  const product = card.thirdParty?.cardmarket;
  const guideProduct = card.pricing?.cardmarket?.idProduct;
  const id = product || guideProduct;
  const agrees = !product || !guideProduct || String(product) === String(guideProduct);
  return {
    tcgdex: card.id,
    tcgplayer: card.thirdParty?.tcgplayer || null,
    ...(agrees && /^[1-9]\d{0,9}$/.test(String(id)) ? {cardmarket: Number(id)} : {}),
  };
}

export function normalizeTcgdexCard(card, language) {
  const variants = Object.entries(card?.variants || {})
    .filter(([, enabled]) => enabled)
    .map(([name]) => name);
  const legacyOptions = variants.map((name, index) => ({
    id: `tcgdex:${language}:${card.id}:${index}:${comparable(name)}`,
    label: name,
    // TCGdex exposes independent variant flags, not evidenced combinations.
    // A first-edition flag therefore cannot be combined with a holo flag here.
    finish: /first.?edition/i.test(name) ? "unknown" : name,
    edition: /first.?edition/i.test(name) ? "first_edition" : "unknown",
    promoType: "unknown",
    language,
    status: "needs_review",
    metadata: { identityEvidence: "tcgdex_independent_variant_flag" },
  }));
  const detailed = Array.isArray(card?.variants_detailed)
    ? card.variants_detailed
    : [];
  const sourceId = (value) => value?.variantId || value?.id;
  const sourceIds = detailed.map(sourceId);
  const conflictingIds = sourceIds.some(
    (id, index) =>
      typeof id !== "string" || !id.trim() || sourceIds.indexOf(id) !== index,
  );
  const typeToFinish = {
    normal: "non_holo",
    holo: "holofoil",
    reverse: "reverse_holofoil",
  };
  const stampToPromo = { staff: "staff", "pre-release": "prerelease" };
  const detailedOptions = detailed
    .filter(
      (value) =>
        value && typeof sourceId(value) === "string" && sourceId(value).trim(),
    )
    .map((value) => {
      const foilPresent = Object.hasOwn(value, "foil");
      const foilSupported =
        !foilPresent || (value.type === "holo" && value.foil === "cosmos");
      const finish =
        foilPresent && foilSupported
          ? "cosmos_holofoil"
          : Object.hasOwn(typeToFinish, value.type)
            ? typeToFinish[value.type]
            : "unknown";
      const subtypePresent = Object.hasOwn(value, "subtype");
      const subtypeSupported = !subtypePresent || value.subtype === "unlimited";
      const stampPresent = Object.hasOwn(value, "stamp");
      const stamp = value.stamp;
      const stampValid =
        stampPresent &&
        Array.isArray(stamp) &&
        stamp.every((entry) => typeof entry === "string") &&
        new Set(stamp).size === stamp.length;
      const editionStamp = stampValid && stamp.includes("1st-edition");
      const qualifiers = stampValid
        ? stamp.filter((entry) => entry !== "1st-edition")
        : [];
      const edition =
        editionStamp && !subtypePresent
          ? "first_edition"
          : !editionStamp && value.subtype === "unlimited"
            ? "unlimited"
            : "unknown";
      const promoType = !stampValid
        ? "unknown"
        : qualifiers.length === 0
          ? "none"
          : qualifiers.length === 1
            ? Object.hasOwn(stampToPromo, qualifiers[0])
              ? stampToPromo[qualifiers[0]]
              : "unknown"
            : "unknown";
      const languagesPresent = Object.hasOwn(value, "languages");
      const languagesValid =
        !languagesPresent ||
        (Array.isArray(value.languages) &&
          value.languages.length > 0 &&
          value.languages.every(
            (entry) =>
              typeof entry === "string" &&
              /^[a-z]{2}(?:-[a-z]{2})?$/.test(entry),
          ) &&
          value.languages.includes(language));
      const contradictions =
        (Object.hasOwn(value, "id") &&
          Object.hasOwn(value, "variantId") &&
          value.id !== value.variantId) ||
        card?.variants?.[value.type] === false ||
        (edition === "first_edition" &&
          card?.variants?.firstEdition === false) ||
        (Object.hasOwn(value, "language") && value.language !== language);
      const status =
        !conflictingIds &&
        !contradictions &&
        languagesValid &&
        foilSupported &&
        subtypeSupported &&
        Boolean(
          card?.id &&
          card?.name &&
          card?.set?.name &&
          card?.localId &&
          language,
        ) &&
        value.size === "standard" &&
        finish !== "unknown" &&
        edition !== "unknown" &&
        promoType !== "unknown"
          ? "exact"
          : "needs_review";
      const crossReferences = Object.fromEntries(
        Object.entries(
          value.thirdParty &&
            typeof value.thirdParty === "object" &&
            !Array.isArray(value.thirdParty)
            ? value.thirdParty
            : {},
        ).filter(
          ([key, id]) =>
            /^[a-zA-Z][a-zA-Z0-9]*$/.test(key) &&
            (typeof id === "string" || typeof id === "number") &&
            String(id).trim(),
        ),
      );
      return {
        id: `tcgdex:${language}:${card.id}:variant:${sourceId(value)}`,
        label: [
          edition === "first_edition" ? "1st Edition" : "",
          promoType !== "none" && promoType !== "unknown" ? promoType : "",
          foilPresent && foilSupported
            ? "Cosmos Holofoil"
            : {
                normal: "Normal",
                holo: "Holofoil",
                reverse: "Reverse Holofoil",
              }[value.type] || value.type,
          foilPresent && !foilSupported ? "foil treatment unconfirmed" : "",
          value.size !== "standard" ? value.size : "",
          edition === "unknown" ? "edition unconfirmed" : "",
          promoType === "unknown" ? "stamp unconfirmed" : "",
        ]
          .filter(Boolean)
          .join(" · "),
        finish,
        edition,
        promoType,
        language,
        status,
        metadata: {
          identityEvidence: "tcgdex_detailed_variant",
          sourceCardId: card.id,
          sourceVariantId: sourceId(value),
          type: value.type,
          size: value.size || null,
          subtypePresent,
          subtype: subtypePresent ? value.subtype : null,
          stampPresent,
          stamp: stampPresent ? stamp : null,
          foilPresent,
          foil: foilPresent ? value.foil : null,
          languagesPresent,
          languages: languagesPresent ? value.languages : null,
          crossReferences,
        },
      };
    });
  const variantOptions = detailedOptions.length
    ? detailedOptions
    : legacyOptions;
  const images = imageUrls(card);
  return {
    id: `tcgdex:${language}:${card.id}`,
    externalIds: tcgdexExternalIds(card),
    name: card.name || "",
    set: card.set?.name || "",
    setId: card.set?.id || "",
    number: fullCollectorNumber(card),
    localId: card.localId || "",
    rarity: card.rarity || null,
    artist: card.illustrator || null,
    language,
    release: card.set?.releaseDate || null,
    variants,
    variantOptions,
    image: images.large,
    imageProvider: "tcgdex",
    referenceImages: [
      ...(images.large
        ? [{ provider: "tcgdex", size: "large", url: images.large }]
        : []),
      ...(images.small
        ? [{ provider: "tcgdex", size: "small", url: images.small }]
        : []),
    ],
    thumb: images.small,
  };
}

export async function fetchTcgdexSet(setId, language = "en", signal) {
  const set = await fetchJson(
    `${API_URL}/${language}/sets/${encodeURIComponent(setId)}`,
    signal,
  );
  if (!set?.id || !Array.isArray(set.cards)) return null;
  const total = Number(set.cardCount?.total) || set.cards.length;
  const official = Number(set.cardCount?.official) || null;
  return {
    id: set.id,
    name: set.name || set.id,
    language,
    release: set.releaseDate || null,
    officialCount: official,
    totalCount: total,
    logo: set.logo ? `${set.logo}.webp` : null,
    cards: set.cards.map((card) => ({
      id: `tcgdex:${language}:${card.id}`,
      externalIds: tcgdexExternalIds(card),
      name: card.name || "Unknown card",
      set: set.name || set.id,
      setId: set.id,
      localId: String(card.localId || ""),
      number: official
        ? `${card.localId}/${official}`
        : String(card.localId || ""),
      language,
      thumb: card.image ? `${card.image}/low.webp` : null,
      image: card.image ? `${card.image}/high.png` : null,
    })),
  };
}

export function normalizeTcgdexPricingCard(
  card,
  retrievedAt = new Date().toISOString(),
  clientId = null,
  language = "en",
) {
  const quotes = [];
  const tcgplayer = card?.pricing?.tcgplayer;
  if (tcgplayer && typeof tcgplayer === "object") {
    for (const [variantName, prices] of Object.entries(tcgplayer)) {
      if (
        variantName === "updated" ||
        variantName === "unit" ||
        !prices ||
        typeof prices !== "object"
      )
        continue;
      const finish = finishFromPricingKey(variantName);
      for (const [field, priceType] of Object.entries(PRICE_FIELDS)) {
        const value = amount(prices[field]);
        if (value === null) continue;
        quotes.push({
          provider: "tcgplayer",
          aggregator: "tcgdex",
          market: "tcgplayer",
          providerProductId: String(card.id),
          providerVariantId: `${card.id}:${variantName}`,
          currency: tcgplayer.unit || "USD",
          region: "US",
          condition: null,
          finish,
          printing: variantName,
          language,
          gradingCompany: null,
          grade: null,
          priceType,
          amount: value,
          observedAt: tcgplayer.updated || null,
          retrievedAt,
          providerUrl: null,
          attribution: "TCGplayer market pricing via TCGdex",
          derivation: "aggregated",
          quality: {
            direct: false,
            aggregator: "tcgdex",
            field,
            sourceFrequency: "hourly-to-daily",
          },
        });
      }
    }
  }

  const cardmarket = card?.pricing?.cardmarket;
  if (cardmarket && typeof cardmarket === "object") {
    for (const [field, rawValue] of Object.entries(cardmarket)) {
      if (!CARDMARKET_FIELDS.has(field)) continue;
      const value = amount(rawValue);
      if (value === null) continue;
      const holo = field.endsWith("-holo");
      const baseField = field.replace(/-holo$/, "");
      const windowDays = /^avg(1|7|30)$/.exec(baseField)?.[1] || null;
      const priceType =
        baseField === "trend"
          ? "trend"
          : baseField === "low"
            ? "low"
            : "average";
      quotes.push({
        provider: "cardmarket",
        aggregator: "tcgdex",
        market: "cardmarket",
        providerProductId: String(card.id),
        providerVariantId: `${card.id}:${holo ? "holo" : "normal"}`,
        currency: cardmarket.unit || "EUR",
        region: "EU",
        condition: null,
        finish: holo ? "holofoil" : "normal",
        printing: holo ? "holo" : "normal",
        language,
        gradingCompany: null,
        grade: null,
        priceType,
        amount: value,
        observedAt: cardmarket.updated || null,
        retrievedAt,
        providerUrl: null,
        attribution: "Cardmarket pricing via TCGdex",
        derivation: "aggregated",
        quality: {
          direct: false,
          aggregator: "tcgdex",
          field,
          windowDays: windowDays ? Number(windowDays) : null,
          sourceFrequency: "daily",
        },
      });
    }
  }

  return {
    providerCardId: clientId || `tcgdex:${language}:${card.id}`,
    providerCanonicalId: String(card.id),
    externalIds: tcgdexExternalIds(card),
    name: card.name || "",
    setName: card.set?.name || "",
    collectorNumber: card.localId || "",
    rarity: card.rarity || null,
    artist: card.illustrator || null,
    language,
    images: imageUrls(card),
    quotes,
    history: [],
    capabilities: {
      current: quotes.length ? "live" : "missing",
      raw: quotes.length ? "live" : "missing",
      graded: "unsupported",
      history: "unsupported",
      eur: quotes.some((quote) => quote.currency === "EUR")
        ? "live"
        : "missing",
      completedSales: "unsupported",
      askingPrices: "unsupported",
      sealed: "unsupported",
    },
  };
}

async function fetchJson(url, signal) {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal,
  });
  return response.ok ? response.json() : null;
}

function selectRawMatch(cards, lookup) {
  const wantedName = comparable(lookup.name);
  const wantedSet = comparable(lookup.set);
  const wantedNumber = comparable(String(lookup.number || "").split("/")[0]);
  return (
    [...cards].sort((left, right) => {
      const score = (card) =>
        (comparable(card.name) === wantedName ? 8 : 0) +
        (comparable(card.set?.name) === wantedSet ? 4 : 0) +
        (comparable(card.localId) === wantedNumber ? 2 : 0);
      return score(right) - score(left);
    })[0] || null
  );
}

function externalIdFromLookup(lookup, language) {
  if (lookup.tcgdexId) return lookup.tcgdexId;
  const prefix = `tcgdex:${language}:`;
  if (String(lookup.clientId).startsWith(prefix))
    return String(lookup.clientId).slice(prefix.length);
  if (/^[A-Za-z0-9.-]+-[A-Za-z0-9.-]+$/.test(lookup.clientId))
    return lookup.clientId;
  return null;
}

export async function fetchTcgdexPricingLookup(
  lookup,
  signal,
  language = "en",
) {
  const externalId = externalIdFromLookup(lookup, language);
  if (externalId) {
    const direct = await fetchJson(
      `${API_URL}/${language}/cards/${encodeURIComponent(externalId)}`,
      signal,
    );
    if (direct?.id) return direct;
  }
  const search = new URL(`${API_URL}/${language}/cards`);
  search.searchParams.set("name", lookup.name);
  const number = String(lookup.number || "")
    .split("/")[0]
    .trim();
  if (number) search.searchParams.set("localId", number);
  search.searchParams.set("pagination:page", "1");
  search.searchParams.set("pagination:itemsPerPage", "12");
  const briefs = await fetchJson(search, signal);
  const details = await Promise.all(
    (Array.isArray(briefs) ? briefs : [])
      .slice(0, 12)
      .map((brief) =>
        fetchJson(
          `${API_URL}/${language}/cards/${encodeURIComponent(brief.id)}`,
          signal,
        ),
      ),
  );
  return selectRawMatch(details.filter(Boolean), lookup);
}

// Printed English expansion codes on modern cards and PSA headers.
export const GRADED_SET_CODES = new Map([
  ["mew", "sv03.5"],
  ["151", "sv03.5"],
  ["asc", "me02.5"],
  ["ascended heroes", "me02.5"],
  ["meg", "me01"],
  ["mega evolution", "me01"],
]);

// Some French CGC labels translate the set into English while leaving the
// card title in French. Use the photographed number in the French catalog.
export async function frenchGradedPrinting(identity, signal) {
  if (identity.cardState !== "graded" || identity.language !== "fr" || !identity.grade || !identity.grader) return null;
  const number = /^#?(TG\d{2}|\d{3})\/(TG\d{2}|\d{3})$/i.exec(String(identity.collectorNumber || "").trim());
  if (!number) return null;
  const setName = words(String(identity.setName || "").replace(/\s*[-·]\s*(?:TG)?\d+\/(?:TG)?\d+$/i, ""));
  const expansion = { "black bolt": "sv10.5b", "foudre noire": "sv10.5b", "white flare": "sv10.5w", "flamme blanche": "sv10.5w",
    "lost origin": "swsh11tg", "origine perdue": "swsh11tg" }[setName];
  if (!expansion || (expansion === "swsh11tg") !== /^TG/i.test(number[1])) return null;
  const id = expansion + "-" + number[1].toUpperCase();
  const card = await fetchJson(API_URL + "/fr/cards/" + encodeURIComponent(id), signal);
  if (card?.id !== id || card.set?.id !== expansion || card.localId !== number[1].toUpperCase() ||
      Number(card.set?.cardCount?.official) !== Number(number[2].replace(/^TG/i, "")) ||
      words(card.name) !== words(identity.name)) return null;
  const [variant] = card.variants_detailed || [];
  const flags = card.variants || {};
  if (card.variants_detailed?.length !== 1 || String(variant?.type).toLowerCase() !== "holo" ||
      String(variant?.size).toLowerCase() !== "standard" || !variant.variantId ||
      Object.keys(variant).some(key => !["type", "size", "variantId", "pricing", "thirdParty"].includes(key)) ||
      flags.holo !== true || ["normal","reverse","firstEdition","wPromo"].some(k => flags[k] !== false) ||
      /stamp|parallel|reverse|staff|prerelease|promo|1st edition/i.test([identity.labelName, identity.promoInfo, ...(identity.printingHints || [])].join(" "))) return null;
  const normalized = normalizeTcgdexCard(card, "fr");
  normalized.number = number[1].toUpperCase() + "/" + number[2].toUpperCase();
  const option = normalized.variantOptions[0];
  normalized.variantOptions = [{...option, label: "Holofoil", finish: "holofoil", edition: "unlimited", promoType: "none",
    status: "exact", metadata: {...option.metadata, identityEvidence: "single_standard_catalog_printing"} }];
  return normalized;
}

export async function findGradedExpansionCandidate(identity, signal) {
  if (identity.cardState !== "graded" || identity.language !== "en") return null;
  const parsed = parseCatalogQuery(identity);
  const expansion = words(identity.setName)
    .replace(/^(?:\d{4} )?pokemon /, "")
    .replace(/ en$/, "");
  const setId = GRADED_SET_CODES.get(expansion);
  if (!setId || !parsed.name || !/^\d{3}$/.test(parsed.localId)) return null;
  // Check one catalog record. The number after the slash can be hard to
  // read in a compressed slab photo. Keep this candidate in manual review.
  const id = `${setId}-${parsed.localId}`;
  const card = await fetchJson(`${API_URL}/en/cards/${id}`, signal);
  if (card?.id !== id || card.set?.id !== setId || collectorPart(card.localId) !== parsed.localId ||
    words(card.name) !== words(parsed.name)) return null;
  return normalizeTcgdexCard(card, "en");
}

export async function searchTcgdexCards(query, language, limit, signal) {
  const parsed = parseCatalogQuery(query);
  if (parsed.providerId) {
    const card = await fetchJson(
      `${API_URL}/${language}/cards/${encodeURIComponent(parsed.providerId)}`,
      signal,
    );
    if (!card?.id) return [];
    const ranked = rankTcgdexCard(card, parsed, language);
    return [{ ...normalizeTcgdexCard(card, language), match: ranked }];
  }

  const queryShapes = [];
  const addShape = (shape) => {
    const entries = Object.entries(shape).filter(([, value]) => value);
    if (!entries.length) return;
    const key = JSON.stringify(entries);
    if (!queryShapes.some((candidate) => candidate.key === key))
      queryShapes.push({ key, entries });
  };
  const exact = {
    name: parsed.name,
    localId: parsed.localId,
    "set.name": parsed.setName,
    "set.id": parsed.setCode,
    "set.cardCount.official": parsed.total,
  };
  addShape(exact);
  addShape({ name: parsed.name, localId: parsed.localId });
  addShape({
    name: parsed.name,
    "set.name": parsed.setName,
    "set.id": parsed.setCode,
  });
  addShape({ localId: parsed.localId, "set.cardCount.official": parsed.total });
  addShape({ name: parsed.name });
  addShape({ localId: parsed.localId });
  addShape({ "set.name": parsed.setName, "set.id": parsed.setCode });

  const searches = queryShapes.map(({ entries }) => {
    const url = new URL(`${API_URL}/${language}/cards`);
    for (const [key, value] of entries) url.searchParams.set(key, value);
    url.searchParams.set("pagination:page", "1");
    url.searchParams.set("pagination:itemsPerPage", "60");
    return url;
  });
  const pages = await Promise.all(
    searches.map((url) => fetchJson(url, signal)),
  );
  if (!pages.some(Array.isArray)) throw new Error("TCGdex search failed");
  const briefs = new Map();
  for (const page of pages)
    for (const brief of Array.isArray(page) ? page : [])
      if (brief?.id && !briefs.has(brief.id)) briefs.set(brief.id, brief);
  const candidateLimit = Math.max(48, limit * 4);
  const details = await Promise.all(
    [...briefs.values()]
      .slice(0, candidateLimit)
      .map((brief) =>
        fetchJson(
          `${API_URL}/${language}/cards/${encodeURIComponent(brief.id)}`,
          signal,
        ),
      ),
  );
  return details
    .filter(Boolean)
    .filter((card) => {
      if (parsed.name && words(card.name) !== words(parsed.name)) return false;
      if (
        parsed.localId &&
        collectorPart(card.localId) !== collectorPart(parsed.localId)
      )
        return false;
      if (
        parsed.total &&
        collectorPart(card.set?.cardCount?.official) !==
          collectorPart(parsed.total)
      )
        return false;
      if (parsed.setName && words(card.set?.name) !== words(parsed.setName))
        return false;
      if (
        parsed.setCode &&
        comparable(card.set?.id) !== comparable(parsed.setCode)
      )
        return false;
      if (parsed.hints.length) {
        const available = [
          ...Object.entries(card.variants || {})
            .filter(([, enabled]) => enabled)
            .map(([variant]) => words(variant)),
          words(card.rarity),
        ].join(" ");
        if (
          parsed.hints.some(
            (hint) => !available.includes(words(hint).split(" ")[0]),
          )
        )
          return false;
      }
      return true;
    })
    .map((card) => {
      const match = rankTcgdexCard(card, parsed, language);
      return { ...normalizeTcgdexCard(card, language), match };
    })
    .sort(
      (left, right) =>
        right.match.score - left.match.score ||
        Number(Boolean(right.image)) - Number(Boolean(left.image)) ||
        left.name.localeCompare(right.name),
    )
    .slice(0, limit);
}

// One bounded provider page. Never turn a failed detail request into a missing card.
export async function searchTcgdexCardsPage(
  query,
  language,
  { limit = 12, page = 1, set = "" } = {},
  signal,
) {
  const parsed = parseCatalogQuery(query);
  if (parsed.providerId) {
    if (page > 1) return { cards: [], hasMore: false };
    const response = await fetch(
      `${API_URL}/${language}/cards/${encodeURIComponent(parsed.providerId)}`,
      { headers: { Accept: "application/json" }, signal },
    );
    if (response.status === 404) return { cards: [], hasMore: false };
    if (!response.ok) throw new Error("TCGdex card details unavailable");
    const card = await response.json();
    if (!card?.id) throw new Error("TCGdex card details unavailable");
    return {
      cards:
        set && words(card.set?.name) !== words(set)
          ? []
          : [
              {
                ...normalizeTcgdexCard(card, language),
                match: rankTcgdexCard(card, parsed, language),
              },
            ],
      hasMore: false,
    };
  }
  if (
    ![parsed.name, parsed.localId, set, parsed.setName, parsed.setCode].some(
      Boolean,
    )
  )
    return { cards: [], hasMore: false };
  const url = new URL(`${API_URL}/${language}/cards`);
  const fields = {
    name: parsed.name,
    localId: parsed.localId,
    "set.name": set || parsed.setName,
    "set.id": parsed.setCode,
    "set.cardCount.official": parsed.total,
  };
  for (const [key, value] of Object.entries(fields))
    if (value) url.searchParams.set(key, value);
  url.searchParams.set("sort:field", "id");
  url.searchParams.set("sort:order", "ASC");
  url.searchParams.set("pagination:page", String(page));
  url.searchParams.set("pagination:itemsPerPage", String(limit));
  const briefs = await fetchJson(url, signal);
  if (!Array.isArray(briefs)) throw new Error("TCGdex search failed");
  if (briefs.length > limit)
    throw new Error("TCGdex pagination was not honored");
  const details = await Promise.all(
    briefs.map((brief) =>
      fetchJson(
        `${API_URL}/${language}/cards/${encodeURIComponent(brief.id)}`,
        signal,
      ),
    ),
  );
  if (details.some((card) => !card?.id))
    throw new Error("TCGdex card details unavailable");
  const cards = details
    .filter((card) => {
      if (parsed.name && words(card.name) !== words(parsed.name)) return false;
      if (
        parsed.localId &&
        collectorPart(card.localId) !== collectorPart(parsed.localId)
      )
        return false;
      if (
        parsed.total &&
        collectorPart(card.set?.cardCount?.official) !==
          collectorPart(parsed.total)
      )
        return false;
      if (
        (set || parsed.setName) &&
        words(card.set?.name) !== words(set || parsed.setName)
      )
        return false;
      if (
        parsed.setCode &&
        comparable(card.set?.id) !== comparable(parsed.setCode)
      )
        return false;
      const available = [
        ...Object.entries(card.variants || {})
          .filter(([, enabled]) => enabled)
          .map(([variant]) => words(variant)),
        words(card.rarity),
      ].join(" ");
      return !parsed.hints.some(
        (hint) => !available.includes(words(hint).split(" ")[0]),
      );
    })
    .map((card) => ({
      ...normalizeTcgdexCard(card, language),
      match: rankTcgdexCard(card, parsed, language),
    }));
  return { cards, hasMore: briefs.length === limit };
}
