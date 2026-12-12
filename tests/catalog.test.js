import test from "node:test";
import assert from "node:assert/strict";
import catalogHandler from "../api/catalog.js";
import {
  searchInternalCatalog,
  summarizeCatalogResolution,
  resolveGuideProduct,
} from "../lib/catalog-db.js";
import setHandler from "../api/set.js";
import {
  findGradedExpansionCandidate,
  fetchTcgdexSet,
  parseCatalogQuery,
  searchTcgdexCards,
} from "../lib/providers/tcgdex.js";

const cards = [
  {
    id: "sv03.5-151",
    localId: "151",
    name: "Mew ex",
    image: "https://assets.tcgdex.net/en/sv/sv03.5/151",
    rarity: "Double rare",
    variants: { holo: true },
    set: {
      id: "sv03.5",
      name: "151",
      cardCount: { official: 165, total: 207 },
      releaseDate: "2023-09-22",
    },
  },
  {
    id: "ecard1-151",
    localId: "151",
    name: "Super Scoop Up",
    image: "https://assets.tcgdex.net/en/ecard/ecard1/151",
    rarity: "Uncommon",
    variants: { normal: true },
    set: {
      id: "ecard1",
      name: "Expedition Base Set",
      cardCount: { official: 165, total: 165 },
      releaseDate: "2002-09-15",
    },
  },
  {
    id: "base1-4",
    localId: "4",
    name: "Charizard",
    image: "https://assets.tcgdex.net/en/base/base1/4",
    rarity: "Rare",
    variants: { holo: true },
    set: {
      id: "base1",
      name: "Base Set",
      cardCount: { official: 102, total: 102 },
      releaseDate: "1999-01-09",
    },
  },
  {
    id: "base4-4",
    localId: "4",
    name: "Charizard",
    image: "https://assets.tcgdex.net/en/base/base4/4",
    rarity: "Rare",
    variants: { holo: true },
    set: {
      id: "base4",
      name: "Base Set 2",
      cardCount: { official: 130, total: 130 },
      releaseDate: "2000-02-24",
    },
  },
  {
    id: "sv06-214",
    localId: "214",
    name: "Greninja ex",
    image: "https://assets.tcgdex.net/en/sv/sv06/214",
    rarity: "Special illustration rare",
    variants: { holo: true },
    set: {
      id: "sv06",
      name: "Twilight Masquerade",
      cardCount: { official: 167, total: 226 },
      releaseDate: "2024-05-24",
    },
  },
  {
    id: "sv03.5-025",
    localId: "025",
    name: "Pikachu",
    image: "https://assets.tcgdex.net/en/sv/sv03.5/025",
    rarity: "Common",
    variants: { normal: true, reverse: true },
    set: {
      id: "sv03.5",
      name: "151",
      cardCount: { official: 165, total: 207 },
      releaseDate: "2023-09-22",
    },
  },
  {
    id: "base1-58",
    localId: "58",
    name: "Pikachu",
    image: "https://assets.tcgdex.net/en/base/base1/58",
    rarity: "Common",
    variants: { normal: true },
    set: {
      id: "base1",
      name: "Base Set",
      cardCount: { official: 102, total: 102 },
      releaseDate: "1999-01-09",
    },
  },
];

function comparable(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function installCatalogFetch({ ignoreName = false, catalog = cards } = {}) {
  const requested = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (rawUrl) => {
    const url = new URL(String(rawUrl));
    requested.push(url);
    const directId = decodeURIComponent(url.pathname.split("/cards/")[1] || "");
    if (directId) {
      const card = catalog.find((candidate) => candidate.id === directId);
      return new Response(JSON.stringify(card || {}), {
        status: card ? 200 : 404,
      });
    }
    const name = comparable(url.searchParams.get("name"));
    const localId = comparable(url.searchParams.get("localId"));
    const setName = comparable(url.searchParams.get("set.name"));
    const setId = comparable(url.searchParams.get("set.id"));
    const total = comparable(url.searchParams.get("set.cardCount.official"));
    const matches = catalog.filter(
      (card) =>
        (!name || ignoreName || comparable(card.name).includes(name)) &&
        (!localId || comparable(card.localId) === localId) &&
        (!setName || comparable(card.set.name) === setName) &&
        (!setId || comparable(card.set.id) === setId) &&
        (!total || comparable(card.set.cardCount.official) === total),
    );
    return new Response(
      JSON.stringify(
        matches.map(({ id, localId, name, image }) => ({
          id,
          localId,
          name,
          image,
        })),
      ),
      { status: 200 },
    );
  };
  return {
    requested,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

test("slab expansion codes recover candidates with incomplete printed details", async () => {
  const entries = [
    ["me02.5", "Ascended Heroes", "238", 217, "Team Rocket’s Mimikyu", "ASC", "238/237"],
    ["me02.5", "Ascended Heroes", "238", 217, "Team Rocket’s Mimikyu", "POKEMON ASC", "#238"],
    ["me01", "Mega Evolution", "140", 132, "Snover", "2025 POKEMON MEG EN", "140/172"],
    ["sv03.5", "151", "181", 165, "Dragonair", "MEW", "181/165"],
  ];
  const mock = installCatalogFetch({ catalog: entries.map(([setId, set, localId, official, name]) => ({
    id: `${setId}-${localId}`, localId, name, set: { id: setId, name: set, cardCount: { official } },
  })) });
  try {
    for (const [setId, , localId, official, name, setName, collectorNumber] of entries) {
      const identity = { cardState: "graded", language: "en", name: name.replace("’", "'"), setName, collectorNumber };
      const candidate = await findGradedExpansionCandidate(identity);
      assert.equal(candidate?.id, `tcgdex:en:${setId}-${localId}`);
      assert.equal(candidate.number, `${localId}/${official}`);
      assert.equal(await findGradedExpansionCandidate({ ...identity, name: "Pikachu" }), null);
      assert.equal(await findGradedExpansionCandidate({ ...identity, setName: "unknown" }), null);
      assert.equal(await findGradedExpansionCandidate({ ...identity, language: "ja" }), null);
      assert.equal(await findGradedExpansionCandidate({ ...identity, cardState: "raw" }), null);
    }
    assert.equal(mock.requested.length, entries.length * 2);
  } finally {
    mock.restore();
  }
});

test("exact-name search excludes unrelated cards that share a collector number", async () => {
  const mock = installCatalogFetch({ ignoreName: true });
  try {
    const results = await searchTcgdexCards("Mew ex 151/165", "en", 12);
    assert.equal(results[0].externalIds.tcgdex, "sv03.5-151");
    const unrelated = results.find(
      (card) => card.externalIds.tcgdex === "ecard1-151",
    );
    assert.equal(unrelated, undefined);
  } finally {
    mock.restore();
  }
});

test("parses mixed collector searches without treating the full query as a name", () => {
  assert.deepEqual(parseCatalogQuery("Mew ex 151/165"), {
    original: "Mew ex 151/165",
    name: "Mew ex",
    localId: "151",
    total: "165",
    setName: "",
    setCode: "",
    providerId: null,
    hints: [],
  });
  for (const query of ["Blastoise base", "Blastoise Base Set"]) {
 assert.equal(parseCatalogQuery(query).name, "Blastoise");
 assert.equal(parseCatalogQuery(query).setName, "Base Set");
 }
 assert.equal(parseCatalogQuery("Blastoise Base Set 2").setName, "Base Set 2");
 assert.equal(parseCatalogQuery("MCharizard EX 101/108").name, "M Charizard EX");
  assert.equal(parseCatalogQuery("Mew EX 46/124").name, "Mew EX");
  assert.equal(parseCatalogQuery("Mewtwo EX 54/99").name, "Mewtwo EX");
  assert.equal(parseCatalogQuery("Pikachu 151").name, "Pikachu");
  assert.equal(parseCatalogQuery("Pikachu 151").setName, "151");
  assert.equal(parseCatalogQuery("Pikachu 151").localId, "");
  assert.deepEqual(parseCatalogQuery("Charizard Base Set 4/102").hints, []);
  assert.equal(
    parseCatalogQuery("Charizard holo 1st edition").hints.join("|"),
    "Holo|First edition",
  );
});

for (const [query, expectedId] of [
  ["Mew ex 151/165", "sv03.5-151"],
  ["Charizard 4/102", "base1-4"],
  ["Charizard base", "base1-4"],
  ["Charizard Base Set", "base1-4"],
  ["Greninja ex 214/167", "sv06-214"],
  ["Pikachu 151", "sv03.5-025"],
]) {
  test(`ranks the exact printing first for ${query}`, async () => {
    const mock = installCatalogFetch();
    try {
      const results = await searchTcgdexCards(query, "en", 12);
      assert.equal(results[0].externalIds.tcgdex, expectedId);
      assert.match(results[0].match.confidence, /Exact|Strong/);
      assert.ok(results[0].match.reasons.length > 0);
    } finally {
      mock.restore();
    }
  });
}

test("number-only 151/165 returns localId 151 matches and includes Mew ex from 151", async () => {
  const mock = installCatalogFetch();
  try {
    const results = await searchTcgdexCards("151/165", "en", 12);
    assert.ok(results.length >= 2);
    assert.ok(results.every((card) => card.localId === "151"));
    assert.ok(
      results.some(
        (card) =>
          card.externalIds.tcgdex === "sv03.5-151" && card.set === "151",
      ),
    );
  } finally {
    mock.restore();
  }
});

test("internal resolution recommends only a unique name-and-number match", () => {
  const exact = {
    id: "tcgdex:en:swsh3.5-76",
    match: { confidence: "Exact match", score: 362 },
  };
  const alternative = {
    id: "tcgdex:en:sm3.5-76",
    match: { confidence: "Number-only alternative", score: 230 },
  };
  const named = summarizeCatalogResolution(
    [exact, alternative],
    parseCatalogQuery("Gardevoir VMAX 76/73"),
  );
  assert.equal(named.status, "exact");
  assert.equal(named.recommendedId, exact.id);
  assert.equal(named.requiresConfirmation, true);

  const numberOnly = summarizeCatalogResolution(
    [
      exact,
      {
        ...alternative,
        match: { confidence: "Exact match", score: 230 },
      },
    ],
    parseCatalogQuery("76/73"),
  );
  assert.equal(numberOnly.status, "review");
  assert.equal(numberOnly.recommendedId, null);
  assert.ok(numberOnly.ambiguity.includes("collector_number_not_unique"));
  assert.ok(numberOnly.ambiguity.includes("multiple_exact_printings"));
});

test("internal catalog lookup uses padded collector keys without duplicating provider IDs", async () => {
  const rows = [
    {
      id: "internal-card",
      name: "Pikachu",
      name_key: "pikachu",
      collector_number: "025",
      collector_key: "025",
      rarity: "Common",
      artist: null,
      language: "en",
      card_sets: {
        id: "internal-set",
        name: "151",
        release_date: "2023-09-22",
        official_count: 165,
        total_count: 207,
        set_external_ids: [{ provider: "tcgdex", external_id: "en:sv03.5" }],
      },
      card_variants: [
        { id: "variant", finish: "holofoil", edition: "", language: "en" },
      ],
      card_images: [
        {
          provider: "tcgdex",
          size: "small",
          url: "https://assets.tcgdex.net/en/sv/sv03.5/025/low.webp",
        },
      ],
      card_external_ids: [{ provider: "tcgdex", external_id: "en:sv03.5-025" }],
    },
  ];
  const database = {
    from() {
      const filters = [];
      const builder = {
        select() {
          return builder;
        },
        eq(column, value) {
          filters.push((row) => row[column] === value);
          return builder;
        },
        in(column, values) {
          filters.push((row) => values.includes(row[column]));
          return builder;
        },
        ilike(column, pattern) {
          const prefix = pattern.replace(/%+$/, "").toLowerCase();
          filters.push((row) =>
            String(row[column] || "")
              .toLowerCase()
              .startsWith(prefix),
          );
          return builder;
        },
        limit() {
          return Promise.resolve({
            data: rows.filter((row) => filters.every((filter) => filter(row))),
            error: null,
          });
        },
      };
      return builder;
    },
  };
  const result = await searchInternalCatalog(
    database,
    "Pikachu 25/165",
    "en",
    12,
  );
  assert.equal(result.cards[0].id, "tcgdex:en:sv03.5-025");
  assert.equal(result.cards[0].setId, "sv03.5");
  assert.equal(result.cards[0].number, "025/165");
  assert.equal(result.cards[0].cardId, "internal-card");
  assert.equal(result.cards[0].collectibleId, "variant");
  assert.equal(result.cards[0].variantOptions[0].id, "variant");
  assert.equal(result.resolution.status, "exact");
  assert.equal(result.resolution.recommendedCollectibleId, "variant");
});

test("a guide link requires the exact TCGdex card, language, set, number and a single agreed product", async () => {
  const card = { ...cards[0], pricing: { cardmarket: { idProduct: 574273 } } };
  const mock = installCatalogFetch({ catalog: [card] });
  const query = { q: "151/165", set: "151", language: "en", guideCard: "Mew ex", tcgdex: "sv03.5-151" };
  async function lookup(overrides = {}) {
    const response = {
      setHeader() {},
      status(code) { this.code = code; return this; },
      json(value) { this.body = value; },
    };
    await catalogHandler({ method: "GET", query: { ...query, ...overrides } }, response);
    return [response.code, response.body];
  }
  try {
    assert.deepEqual(await lookup(), [200, {productId:574273}]);
    assert.equal(mock.requested.length, 1);
    assert.equal(mock.requested[0].pathname, "/v2/en/cards/sv03.5-151");
    for (const mismatch of [{q:"151/166"}, {guideCard:"Mew"}, {set:"Base Set"}, {tcgdex:"base1-4"}]) {
      assert.deepEqual(await lookup(mismatch), [200, {productId:null}]);
    }
    card.thirdParty = { cardmarket: 9876 };
    assert.deepEqual(await lookup(), [200, {productId:null}]);
    const calls = mock.requested.length;
    for (const invalid of [{tcgdex:"../card"}, {guideCard:["Mew"]}, {tcgdex:"",q:"151"}, {notes:"private"}]) {
      assert.equal((await lookup(invalid))[0], 400);
    }
    assert.equal(mock.requested.length, calls);
  } finally { mock.restore(); }
});

test("legacy guide lookup uses one exact internal printing and refuses ambiguous results", async () => {
  const expected = { name:"Mew ex", set:"151", number:"151/165", language:"en" };
  const row = {
    id:"internal-mew", name:"Mew ex", collector_number:"151", language:"en",
    card_sets:{ name:"151", official_count:165 },
    card_external_ids:[{provider:"tcgdex", external_id:"en:sv03.5-151"}],
  };
  const db = {
    from(){return this;}, select(){return this;}, eq(){return this;}, in(){return this;},
    ilike(){return this;}, order(){return this;}, range(){return this;}, data:[row],
  };
  const mock = installCatalogFetch({ catalog:[{ ...cards[0], thirdParty:{cardmarket:321} }] });
  try {
    assert.equal(await resolveGuideProduct(db, expected),321);
    assert.equal(await resolveGuideProduct(db, {...expected,language:"ja"}),null);
    db.data = [row, {...row,id:"other"}];
    assert.equal(await resolveGuideProduct(db, expected),null);
    assert.equal(mock.requested.length,1);
  } finally { mock.restore(); }
});

test("catalog endpoint preserves the selected language and never serializes provider secrets", async () => {
  const mock = installCatalogFetch();
  const originalSecret = process.env.PKMNPRICES_API_KEY;
  process.env.PKMNPRICES_API_KEY = "never-return-this-secret";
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
    await catalogHandler(
      {
        method: "GET",
        query: { q: "Pikachu 151", language: "ja", limit: "8" },
      },
      response,
    );
    assert.equal(response.statusCode, 200);
    assert.ok(
      mock.requested.every((url) => url.pathname.includes("/v2/ja/cards")),
    );
    assert.equal(body.cards[0].language, "ja");
    assert.equal(body.parsedQuery.setName, "151");
    mock.requested.length = 0;
    await catalogHandler(
      {
        method: "GET",
        query: { q: "Pikachu 151", language: "de", limit: "8" },
      },
      response,
    );
    assert.equal(response.statusCode, 200);
    assert.ok(
      mock.requested.every((url) => url.pathname.includes("/v2/de/cards")),
    );
    assert.equal(body.cards[0].language, "de");
    assert.equal(
      JSON.stringify(body).includes("never-return-this-secret"),
      false,
    );
  } finally {
    mock.restore();
    if (originalSecret === undefined) delete process.env.PKMNPRICES_API_KEY;
    else process.env.PKMNPRICES_API_KEY = originalSecret;
  }
});

test("set catalog returns the exact checklist and rejects invalid set identifiers", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (rawUrl) => {
    const url = new URL(String(rawUrl));
    assert.equal(url.pathname, "/v2/en/sets/base1");
    return new Response(
      JSON.stringify({
        id: "base1",
        name: "Base Set",
        releaseDate: "1999-01-09",
        cardCount: { official: 102, total: 102 },
        cards: cards
          .filter((card) => card.set.id === "base1")
          .map(({ id, localId, name, image }) => ({
            id,
            localId,
            name,
            image,
          })),
      }),
      { status: 200 },
    );
  };
  try {
    const set = await fetchTcgdexSet("base1", "en");
    assert.equal(set.name, "Base Set");
    assert.equal(set.totalCount, 102);
    assert.equal(set.cards[0].number, "4/102");
    assert.equal(set.cards[0].externalIds.tcgdex, "base1-4");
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
    await setHandler(
      { method: "GET", query: { setId: "base1", language: "en" } },
      response,
    );
    assert.equal(response.statusCode, 200);
    assert.equal(body.set.cards.length, 2);
    await setHandler(
      { method: "GET", query: { setId: "../secret", language: "en" } },
      response,
    );
    assert.equal(response.statusCode, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("catalog pages continue beyond twelve, bind filters, and retry failed details without skipping", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  let failDetails = false;
  const fixtures = Array.from({ length: 25 }, (_, i) => ({
    ...cards[0],
    id: `page-${String(i).padStart(3, "0")}`,
    name: "Mew ex",
  }));
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    requested.push(url);
    if (url.pathname.endsWith("/cards")) {
      const page = Number(url.searchParams.get("pagination:page"));
      const size = Number(url.searchParams.get("pagination:itemsPerPage"));
      return Response.json(fixtures.slice((page - 1) * size, page * size));
    }
    if (failDetails) return new Response("unavailable", { status: 503 });
    return Response.json(
      fixtures.find((card) => url.pathname.endsWith(`/${card.id}`)),
    );
  };
  const invoke = async (query) => {
    let body;
    const response = {
      setHeader() {},
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(value) {
        body = value;
      },
    };
    await catalogHandler(
      {
        method: "GET",
        query: {
          q: "Mew ex",
          language: "en",
          limit: 12,
          source: "tcgdex",
          ...query,
        },
      },
      response,
    );
    return { body, status: response.statusCode };
  };
  try {
    const first = await invoke({});
    assert.equal(first.body.cards.length, 12);
    assert.equal(first.body.total, null);
    assert.equal(first.body.hasMore, true);
    const second = await invoke({ cursor: first.body.nextCursor });
    const third = await invoke({ cursor: second.body.nextCursor });
    assert.equal(
      new Set(
        [...first.body.cards, ...second.body.cards, ...third.body.cards].map(
          (card) => card.id,
        ),
      ).size,
      25,
    );
    assert.equal(third.body.nextCursor, null);
    assert.equal(requested[0].searchParams.get("sort:field"), "id");
    assert.equal(
      (await invoke({ q: "Pikachu", cursor: first.body.nextCursor })).status,
      400,
    );
    assert.equal(
      (await invoke({ set: "Base Set", cursor: first.body.nextCursor })).status,
      400,
    );
    assert.equal((await invoke({ cursor: "x".repeat(2049) })).status, 400);
    failDetails = true;
    assert.equal((await invoke({ cursor: first.body.nextCursor })).status, 502);
    failDetails = false;
    assert.deepEqual(
      (await invoke({ cursor: first.body.nextCursor })).body.cards,
      second.body.cards,
    );
    const filtered = await invoke({ set: "Base Set" });
    assert.equal(filtered.body.cards.length, 0);
    assert.equal(
      filtered.body.hasMore,
      true,
      "filtered provider pages must still allow continuation",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("internal catalog paging applies exact filters before range and stable ordering", async () => {
  const { searchInternalCatalogPage } = await import("../lib/catalog-db.js");
  const operations = [];
  const rows = Array.from({ length: 13 }, (_, i) => ({
    id: `row-${i}`,
    name: "Pikachu",
    collector_number: "25",
    card_sets: { name: "Base Set", official_count: 102 },
  }));
  const builder = {};
  for (const method of ["select", "eq", "in", "ilike", "order", "range"])
    builder[method] = (...args) => {
      operations.push([method, ...args]);
      return builder;
    };
  builder.then = (resolve) => resolve({ data: rows });
  const result = await searchInternalCatalogPage(
    { from: () => builder },
    "Pikachu 25/102",
    "en",
    { limit: 12, offset: 12, set: "Base Set" },
  );
  assert.equal(result.cards.length, 12);
  assert.equal(result.hasMore, true);
  assert.ok(
    operations.some(
      (op) => op[0] === "in" && op[1] === "name_key" && op[2].join("|") === "pikachu|pikachu ☆",
    ),
  );
  assert.ok(
    operations.some(
      (op) =>
        op[0] === "ilike" && op[1] === "card_sets.name" && op[2] === "Base Set",
    ),
  );
  assert.deepEqual(operations.at(-1), ["range", 12, 24]);
  assert.deepEqual(operations.at(-2), ["order", "id", { ascending: true }]);
  operations.length = 0;
  await searchInternalCatalogPage({ from: () => builder }, "Umbreon 215", "en");
  assert.ok(operations.find(op => op[1] === "name_key")[2].includes("umbreon vmax"));
  assert.ok(operations.find(op => op[1] === "collector_key")[2].includes("215"));
  operations.length = 0;
  await searchInternalCatalogPage({ from: () => builder }, "Umbreon VMAX 215", "en");
  assert.deepEqual(operations.find(op => op[1] === "name_key")[2], ["umbreon vmax", "umbreon vmax ☆"]);
});


test("slab observations preserve unfamiliar sets and label-only numbers", () => {
  const parsed = parseCatalogQuery({name:"Ninetales δ", setName:"Dragon Frontiers", collectorNumber:"8", language:"en"});
  assert.equal(parsed.name, "Ninetales");
  assert.equal(parsed.localId, "8");
  assert.equal(parsed.total, "");
  assert.equal(parsed.setName, "Dragon Frontiers");
  assert.equal(parsed.providerId, null);
  const japanese = parseCatalogQuery({name:"Charizard", setName:"Intense Fight in the Destroyed Sky", collectorNumber:"092/092", language:"ja"});
  assert.equal(japanese.localId, "92");
  assert.equal(japanese.setName, "Intense Fight in the Destroyed Sky");
  assert.equal(parseCatalogQuery({name:"M Charizard", language:"en", printingHints:["EX"]}).name, "M Charizard EX");
});


test("PSA label annotations are not a card name or set name", () => {
 const parsed=parseCatalogQuery({name:"Charizard-Holo",setName:"Stormfront-1st Ed.",collectorNumber:"092",language:"ja"});
 assert.equal(parsed.name,"Charizard");assert.equal(parsed.setName,"Stormfront");assert.equal(parsed.localId,"92");
});


test("slab year/game/language headers are removed only from lookup titles", () => {
  const observed={name:"2008 POKEMON JAPANESE CHARIZARD-HOLO",labelName:"2008 POKEMON JAPANESE CHARIZARD-HOLO",setName:"STORMFRONT-1ST ED.",collectorNumber:"092",language:"ja"};
  const parsed=parseCatalogQuery(observed);
  assert.equal(parsed.name,"CHARIZARD");
  assert.equal(parsed.setName,"STORMFRONT");
  assert.equal(parsed.localId,"92");
  assert.equal(observed.name,"2008 POKEMON JAPANESE CHARIZARD-HOLO");
  assert.equal(parseCatalogQuery({name:"Pokémon Center Lady",language:"en"}).name,"Pokémon Center Lady");
  assert.equal(parseCatalogQuery({name:"2019 Champions Festival",language:"en"}).name,"2019 Champions Festival");
});


test("structured slab lookup removes only a separately observed duplicate set suffix", () => {
  for (const name of ["2008 POKEMON JAPANESE CHARIZARD-HOLO STORMFRONT-1ST ED.", "CHARIZARD-HOLO STORMFRONT", "CHARIZARD-HOLO - STORMFRONT-1ST EDITION"]) {
    assert.equal(parseCatalogQuery({name,setName:"STORMFRONT-1ST ED.",collectorNumber:"092",language:"ja"}).name,"CHARIZARD");
  }
  assert.equal(parseCatalogQuery({name:"Detective Pikachu",setName:"Detective Pikachu",collectorNumber:"10"}).name,"Detective Pikachu");
  assert.equal(parseCatalogQuery({name:"Darkrai",setName:"rai",collectorNumber:"1"}).name,"Darkrai");
  assert.equal(parseCatalogQuery({name:"Charizard-Holo OTHER SET",setName:"STORMFRONT",collectorNumber:"092"}).name,"Charizard-Holo OTHER SET");
});


test("EX-era slab headers retain the card title and its real suffix", () => {
  assert.equal(parseCatalogQuery({name:"2006 POKEMON EX NINETALES-HOLO DRAGON FRONTIERS",setName:"DRAGON FRONTIERS",collectorNumber:"8",language:"en"}).name,"NINETALES");
  assert.equal(parseCatalogQuery({name:"2005 POKEMON EX RAYQUAZA EX",setName:"Deoxys",collectorNumber:"97",language:"en"}).name,"RAYQUAZA EX");
});

test("catalog search separates collector-number shorthand from sets, years and slab grades", () => {
  const mudkip = parseCatalogQuery("Mudkip 107");
  assert.equal(mudkip.name, "Mudkip");
  assert.equal(mudkip.localId, "107");
  assert.equal(parseCatalogQuery("Rayquaza Gold Star 107").name, "Rayquaza ☆");
  assert.equal(parseCatalogQuery("Mudkip Team Rocket Returns").setName, "Team Rocket Returns");
  assert.equal(parseCatalogQuery("Deoxys").name, "Deoxys");
  assert.equal(parseCatalogQuery("Pikachu 151").localId, "");
  assert.equal(parseCatalogQuery("Charizard 1999").localId, "");
  assert.equal(parseCatalogQuery("Charizard PSA 10").localId, "");
  assert.equal(parseCatalogQuery("Porygon2").localId, "");
});
