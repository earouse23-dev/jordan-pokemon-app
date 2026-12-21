import { canonicalCollectorNumber, canonicalLanguage, gradeLabelKey, MARKET_GRADERS } from "./identity.js";
import { completedSalePriceHistory } from "./price-history.js";
import { matchesJapanesePrinting, matchesEnglishPrinting, classicCollectionNumber, marketProduct, sameEnglishTitle, matchesDeltaCard, guideGallery } from "./market-catalog.js";

// The bucket is only a read optimization. It is never proof that two cards match.
export const SALES_BUCKET = /^(?:en\.sku[1-9]\d{4,5}|(?:en|ja|de|fr|it|es|pt|ko|th|id|zh-cn|zh-tw)\.[a-z]{0,4}\d{1,4}[a-z]?)\.(?:raw\.0|(?:psa|bgs|cgc|tag|sgc|ace|dsg|gsg|ksa|pgs)\.(?:10|[1-9](?:\.5)?))$/;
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

// Numbered promos, decks and Gem Packs reuse the same local numbers. Give
// each series a separate key. A set launch date may predate the promo itself.
// The source already matched the label to a specific catalog distribution.
const issuedSets = new Map();
function issue(language, code, year, name, aliases, prefix = "", total = "") {
  const series = { language, code, year, name: normalized(name), prefix, total };
  for (const label of [name, ...aliases]) issuedSets.set(language + ":" + normalized(label), series);
}
issue("en", "mep", 2025, "ME Black Star Promos", ["MEP Black Star Promos", "Mega Evolution Black Star Promos",
  "MEP: Mega Evolution Promo Cards", "MEP: Mega Evolution Black Star Promos"]);
issue("en", "svp", 2023, "SV Black Star Promos", ["SVP Black Star Promos", "Scarlet & Violet Black Star Promos",
  "SV: Scarlet & Violet Promo Cards", "SVP: Scarlet & Violet Promo Cards"], "", "225");
issue("en", "swsh", 2019, "SWSH Black Star Promos", ["Sword & Shield Black Star Promos", "SWSH: Sword & Shield Promo Cards"], "swsh", "307");
issue("en", "sm", 2017, "SM Black Star Promos", ["Sun & Moon Black Star Promos", "SM Promos"], "sm", "248");
issue("en", "xy", 2013, "XY Black Star Promos", ["XY Promos"], "xy", "211");
issue("en", "dp", 2007, "DP Black Star Promos", ["Diamond & Pearl Black Star Promos"], "dp", "56");
issue("ja", "jsvp", 2022, "Scarlet & Violet Promos", ["SV-P Promos", "SV-P Promotional Cards", "スカーレット&バイオレット プロモカード"], "", "sv-p");
issue("ja", "mp", 2025, "Mega Evolution Promos", ["M-P Promos", "M-P Promotional Cards", "メガ プロモカード"], "", "m-p");
issue("ja", "sapp", 2021, "Promo Card Pack 25th Anniversary Edition", ["25th Anniversary Promo Pack", "プロモカードパック 25th ANNIVERSARY edition"], "", "25");
for (const [start, partner, en, ja] of [["Venusaur","Lugia","clv","clf"], ["Blastoise","Suicune","clb","clk"], ["Charizard","Ho-Oh","clc","cll"]]) {
  for (const [language, code] of [["en", en], ["ja", ja]]) {
    issue(language, code, 2023, `Pokémon TCG Classic (${start})`, [
      `Pokémon Trading Card Game Classic - ${start} & ${partner} ex Deck`, `Trading Card Game Classic - ${code}`,
      `Pokémon Trading Card Game Classic - ${start}`], "", language === "ja" ? "32" : "34");
  }
}
issue("zh-cn", "gpa", 2025, "Gem Pack Volume 1", ["Gem Pack Vol. 1", "宝石包 VOL.1"]);
issue("zh-cn", "gpb", 2025, "Gem Pack Volume 2", ["Gem Pack Vol. 2", "宝石包 VOL.2"]);

function issueFor(card) {
  const series = issuedSets.get(canonicalLanguage(card.language) + ":" + normalized(card.set));
  // Legacy single-number records have no encoded Gem Pack pattern.
  if (series?.language === "zh-cn" && /^\d{1,2}$/.test(String(card.number))) return undefined;
  return series;
}
function issueNumber(series, printed) {
  const [number, total, ...extra] = canonicalCollectorNumber(printed).split("/");
  if (extra.length || total === "" || !number.startsWith(series.prefix)) return "";
  const local = number.slice(series.prefix.length);
  if (!/^\d{1,4}$/.test(local) || +local < 1) return "";
  if (series.language === "zh-cn") {
    // Both halves of the Gem Pack number are significant, including the
    // artwork and pattern code. A single short number is not a pattern.
    if (!/^\d{2} ?\d{2}(?:\/\d{1,2})?$/.test(String(printed).trim())) return "";
  } else if (total && total !== series.total) return "";
  return series.code + Number(local);
}

const issueVariants = {
  holofoil: /^(?:holo|holofoil)$/, cosmos_holofoil: /^cosmos holo(?:foil)?$/,
  non_holo: /^(?:normal|non holo(?:foil)?)$/, reverse_holofoil: /^reverse holo(?:foil)?$/,
};
function matchesIssue(context, row, series) {
  if (row.regularProduct && context.tcgplayerId && String(context.tcgplayerId) !== row.regularProduct) return false;
  if (row.issue !== series.code || row.printingSource !== "cardcorpus" || normalized(row.set) !== series.name ||
      row.edition !== "unlimited" || row.finish !== context.finish || !Number.isInteger(row.year) ||
      row.year < series.year || (context.year && +context.year !== row.year && +context.year !== series.year)) return false;
  const id = normalized(context.canonicalId);
  if (id.startsWith("tcgdex:") && (!row.dexId || id !== "tcgdex:" + series.language + ":" + normalized(row.dexId))) return false;
  const name = value => normalized(value).replace(/-(ex|gx)$/, " $1");
  if (name(context.name) !== name(row.name) && (!row.nativeName || name(context.name) !== name(row.nativeName))) return false;
  const total = canonicalCollectorNumber(context.number).split("/")[1];
  if (total && (series.language === "zh-cn" || series.language === "ja" || series.code.startsWith("cl")) &&
      total !== canonicalCollectorNumber(row.number).split("/")[1]) return false;
  let label = normalized(context.variant).replace(/[-_·]+/g, " ").replace(/\s+/g, " ").trim();
  if (context.promoType !== "none") label = label.replace(/^(?:black star )?promo /, "");
  if (row.special !== "") {
    if (series.language !== "zh-cn" || !["stars","energy symbol","geometric pattern","master ball","poke ball"].includes(row.special) ||
        !label.startsWith(row.special + " ")) return false;
    label = label.slice(row.special.length + 1);
  }
  return issueVariants[row.finish].test(label);
}

function matchesProduct(context, row, kind) {
  if (!kind || row.sku !== String(context.tcgplayerId) || row.special !== kind ||
      row.printingSource !== "cardcorpus" || row.issue !== undefined || row.edition !== "unlimited" ||
      row.finish !== context.finish || !Number.isInteger(row.year) || !Number.isInteger(row.setYear) ||
      row.year < row.setYear || (context.year && ![row.year, row.setYear].includes(+context.year)) ||
      normalized(context.name) !== normalized(row.name)) return false;
  const promo = row.set === "SV Black Star Promos";
  const deck = row.set === "Battle Academy 2020" && normalized(context.set) === "battle academy" && +context.year === 2020;
  if (promo ? issueFor(context)?.code !== "svp" : !deck && setKey(context.set) !== setKey(row.set)) return false;
  const number = canonicalCollectorNumber(context.number), printed = canonicalCollectorNumber(row.number);
  if (!printed || (number !== printed && number !== printed.split("/")[0] && !(promo && number === printed + "/225"))) return false;
  const label = normalized(context.variant).replace(/[-_·]+/g, " ").replace(/\s+/g, " ").trim();
  const mark = kind.replace(/^(?:(?:non|reverse|cosmos)-)?holo(?:-|$)/, "").replaceAll("-", " ");
  const surface = mark && label.startsWith(mark + " ") ? label.slice(mark.length + 1) : label;
  return issueVariants[row.finish].test(surface);
}

export function marketBucket(context) {
  if (context?.identityStatus !== "exact" || !context.canonicalId ||
      !context.name || !context.set || !context.variant || context.catalogMatchPending ||
      !["unlimited", "first_edition", "shadowless"].includes(context.edition)) return null;
  if (context.tcgplayerId === false) return null;
  const series = issueFor(context), kind = marketProduct(context.tcgplayerId);
  if (kind) {
    const surface = kind.startsWith("cosmos-") ? "cosmos_holofoil" : kind.startsWith("non-") ? "non_holo" :
      kind.startsWith("reverse-") ? "reverse_holofoil" : "holofoil";
    const types = kind === "holo-staff-prerelease" ? ["staff"] :
      kind === "unlimited-holo-prerelease" ? ["prerelease"] :
      kind.endsWith("-silhouette-stamp") ? ["none", "deck_exclusive"] :
      kind === "holo-pokemon-center-stamp" || String(context.tcgplayerId) === "85074" ? ["none", "promo", "black_star", "store_exclusive"] :
      ["none", "promo", "store_exclusive"];
    if (context.cardState !== "graded" || canonicalLanguage(context.language) !== "en" ||
        context.edition !== "unlimited" || !types.includes(context.promoType) ||
        context.finish !== surface) return null;
  } else if (series) {
    const deck = series.code.startsWith("cl"), gem = series.language === "zh-cn";
    const types = deck ? ["none", "deck_exclusive"] : gem ? ["none"] :
      series.language === "en" ? ["none", "promo", "black_star"] : ["none", "promo"];
    if (context.cardState !== "graded" || context.edition !== "unlimited" ||
        !Object.hasOwn(issueVariants, context.finish) || !types.includes(context.promoType)) return null;
  } else if (context.promoType !== "none" || !["holofoil", "reverse_holofoil", "non_holo"].includes(context.finish)) return null;
  const raw = context.cardState === "raw";
  if (!raw && (!MARKET_GRADERS.includes(context.grader) || typeof context.qualifier !== "string")) return null;
  const local = kind ? "sku" + context.tcgplayerId : series ? issueNumber(series, context.number) : numberKey(printedNumber(context));
  const key = [canonicalLanguage(context.language), local, raw ? "raw" : context.grader,
    raw ? 0 : Number(context.grade)].join(".").toLowerCase();
  return SALES_BUCKET.test(key) ? key : null;
}

export function settlementUrl(id) {
  const signature = typeof id === "string" && TRADE_ID.exec(id)?.[1];
  return signature ? "https://explorer.solana.com/tx/" + signature : null;
}

// A few older TCGdex Japanese sets use transliterations or localized
// trainer names. These aliases are valid only with both catalog IDs, the
// exact number, year, printing, and set. Never match on a translated name alone.
const localTitles = new Map([
  ["e1-001", ["Koffing", "Koffing"]], ["e1-002", ["Hoppip", "ホッピップ"]],
  ["e1-019", ["Gastly", "ガストリー"]], ["e5-011", ["Venonat", "ヴェノナト"]],
  ["e1-026", ["Rattata", "ラッタタ"]], ["e2-075", ["Weakness Guard", "脱力感ガード"]],
  ["e2-062", ["Togetic", "togetic -062/092"]],
  ["e1-012", ["Magikarp", "Magikarp"]],
  ["e1-086", ["Mewtwo", "mewtwo"]], ["e5-067", ["Ursaring", "ウルサリング"]],
  ["e5-045", ["Natu", "natu"]], ["pcg7-029", ["Exeggcute δ", "exeggcute（デルタ種）"]],
]);
function localizedJapanese(card, row) {
  if (!row.nativeName || !row.nativeSet) return false;
  const code = normalized(row.dexId);
  if (normalized(row.nativeName) === card.name && setKey(row.nativeSet) === card.set) return true;
  if (code === "e2-062" && (row.year !== 2002 || canonicalCollectorNumber(row.number) !== "62/92" ||
      row.finish !== "holofoil" || row.nativeName !== "トゲチック" || row.nativeSet !== "地図にない町")) return false;
  if (code === "e1-012" && (row.year !== 2001 || canonicalCollectorNumber(row.number) !== "12/128" ||
      row.finish !== "non_holo" || row.nativeName !== "コイキング" || row.set !== "Expedition Expansion")) return false;
  if (code === "e1-086" && (row.year !== 2001 || canonicalCollectorNumber(row.number) !== "86/128" ||
      row.finish !== "non_holo" || row.nativeName !== "ミュウツー" || row.set !== "Expedition Expansion")) return false;
  if (code === "e5-067" && (row.year !== 2002 || canonicalCollectorNumber(row.number) !== "67/88" ||
      row.finish !== "non_holo" || row.nativeName !== "リングマ" || row.set !== "Mysterious Mountains" ||
      row.nativeSet !== "神秘なる山")) return false;
  const alias = localTitles.get(code);
  if (!alias || alias[0] !== row.name || normalized(alias[1]) !== card.name) return false;
  return code.startsWith("e1-") ? row.nativeSet === "第1弾 基本拡張パック" && card.set === "基本拡張パック" :
    setKey(row.nativeSet) === card.set;
}

// In two English sets TCGdex leaves LV.X out of specific card titles.
// Both catalog IDs, the printed number and the expansion still have to agree.
function abbreviatedLevelX(code, row, card) {
  if (row.year !== 2008 || row.edition !== "unlimited" || row.finish !== "holofoil") return false;
  return levelXSlot(code, row.number, card);
}

function levelXSlot(code, printed, card) {
  const slot = /^tcgdex:en:(dp6|dp7)-(\d+)$/.exec(code);
  if (!slot) return false;
  const awakened = slot[1] === "dp6";
  const names = awakened ? ["azelf","gliscor","magnezone","mesprit","mewtwo","rhyperior","uxie"] :
    ["dusknoir","heatran","machamp","raichu","regigigas"];
  return card.set === (awakened ? "legends awakened" : "stormfront") &&
    names[Number(slot[2]) - (awakened ? 140 : 96)] === card.name &&
    card.number.split("/")[0] === slot[2] &&
    canonicalCollectorNumber(printed) === slot[2] + (awakened ? "/146" : "/100");
}

function printingMatches(context, row) {
  const kind = marketProduct(context.tcgplayerId);
  if (kind || row.sku !== undefined) return matchesProduct(context, row, kind);
  const series = issueFor(context);
  if (series) return matchesIssue(context, row, series);
  if (row.issue !== undefined) return false;
  const local = printedNumber(context);
  const recorded = canonicalCollectorNumber(row.number);
  const id = normalized(context.canonicalId);
  const dex = row.printingSource === "cardcorpus" && row.dexId && id.startsWith("tcgdex:");
  if (dex && id !== `tcgdex:${row.language}:${normalized(row.dexId)}`) return false;
  if (!local || local.split("/")[0] !== recorded.split("/")[0]) return false;
  if (context.finish !== row.finish || context.edition !== row.edition ||
      !Number.isInteger(row.year) || (context.year && Number(context.year) !== row.year)) return false;
  const card = {number:local, name:normalized(context.name), set:setKey(context.set)};
  const sale = {number:recorded, name:normalized(row.name), set:setKey(row.set)};
  if (row.language === "en") {
    // TCGdex numbers the Radiant Collection inside its parent set. Only
    // translate that denominator for an ID confirmed by both catalogs.
    if (dex && /^tcgdex:en:bw11-rc\d+$/.test(id) && card.set === "legendary treasures" &&
        /^rc\d+\/113$/.test(local) && recorded.endsWith("/rc25")) card.number = recorded;
    if (dex && sale.name === card.name + " lv.x" && abbreviatedLevelX(id, row, card)) card.name = sale.name;
    if (!matchesEnglishPrinting(context.canonicalId, row.year, card, sale)) return false;
  } else {
    if (local.includes("/") && recorded.includes("/") && local !== recorded) return false;
    if (row.language === "ja") {
      const bilingual = dex && localizedJapanese(card, row);
      if (!bilingual && !matchesJapanesePrinting(context.canonicalId, row.year, card, sale, setKey)) return false;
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
  if (context && (issueFor(context) || marketProduct(context.tcgplayerId))) return null;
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
function promoGuide(context) {
  return context?.promoType !== "none" || context?.finish === "cosmos_holofoil";
}

export function guidePrintings(context) {
  if (!context || context.identityStatus !== "exact" || context.catalogMatchPending ||
      !context.name || !context.number || !context.set ||
      !["en", "fr", "ja", "zh-cn"].includes(canonicalLanguage(context.language)) ||
      !["unlimited","first_edition","shadowless"].includes(context.edition)) return [];
  const finish = { holofoil:"holo", non_holo:"non-holo", reverse_holofoil:"reverse-holo", cosmos_holofoil:"holo" }[context.finish];
  if (typeof finish !== "string") return [];
  const variant = normalized(context.variant).replace(/[-_]/g," ");
  // An explicit promo or Cosmos selection needs an independently matched
  // single-product guide. It never enables a generic trend or a comp.
  if (promoGuide(context)) {
    if (canonicalLanguage(context.language) !== "en" || context.edition !== "unlimited" ||
        !["none","promo","black_star"].includes(context.promoType) ||
        !/^(?:wizards|nintendo|dp|hgss|bw|xy|sm|swsh) black star promos$/.test(normalized(context.set))) return [];
    let label = variant.replace(/[·\s]+/g," ").trim();
    if (context.promoType !== "none") label = label.replace(/^(?:black star(?: promo)?|promo) | (?:black star(?: promo)?|promo)$/,"");
    return issueVariants[context.finish].test(label) ? [finish] : [];
  }
  // These two English sets use a stamp on every numbered regular card.
  // Classic Collection, metal cards and different years do not qualify.
  const title = guideSet(context.set);
  const meal = title === "mcdonald's 25th anniversary 2021";
  if (canonicalLanguage(context.language) === "en" && (title === "celebrations" || meal)) {
    if (context.edition !== "unlimited" || context.year && Number(context.year) !== 2021 ||
        !/^(?:[1-9]|1\d|2[0-5])\/25$/.test(canonicalCollectorNumber(context.number))) return [];
    const plain = variant.replace(/ 25th anniversary stamp$/, "");
    if (finish === "holo" && (/^holo(?:foil)?$/.test(plain) || meal && /^confetti holo(?:foil)?$/.test(plain)))
      return [meal ? "confetti-holo-25th-anniversary-stamp" : "holo-25th-anniversary-stamp"];
    if (meal && finish === "non-holo" && /^(?:normal|non holo(?:foil)?)$/.test(plain))
      return ["non-holo-25th-anniversary-stamp"];
    return [];
  }
  if (!variant || /\b(?:stamp|stamped|first place|winner|staff|promo|prerelease|jumbo|signed|deck|error|parallel|cosmos|cracked ice|metal|mirror|misprint|sample)\b/.test(variant)) return [];
  const pattern = /master ?ball/.test(variant) ? "master-ball" : /poke ?ball/.test(variant) ? "poke-ball" : null;
  if (pattern) return finish === "reverse-holo" && context.edition === "unlimited" ? [pattern] : [];
  if (context.edition === "first_edition") return ["first-edition-" + finish];
  if (context.edition === "shadowless") return ["shadowless-" + finish];
  return ["unlimited-" + finish, finish];
}

// The guide is for a printing, across conditions. Add older averages only
// *before* the first dated USD market quote. An overlap is not a second
// observation, and a day without a price remains genuinely empty.
function isSnapshotDate(day) {
  return day === "2021-05-21" || (day >= "2021-08-31" && day <= "2021-09-11" && day !== "2021-09-03");
}
function earlierPrices(archive, rows, firstQuote, now, snapshot = false) {
  const [owner, start, end, limit] = snapshot
    ? ["Will Sutton", "2021-05-21", "2021-09-11", 12]
    : ["TCGdex", "2022-11-12", "2024-09-24", 700];
  if (archive?.credit !== owner || archive.currency !== "USD" || archive.unit !== "cents" ||
      !Array.isArray(rows) || rows.length > limit) return [];
  const points = [];
  let previous = "";
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2) return [];
    const [day, cents] = row;
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day < start ||
        day > end || (snapshot && !isSnapshotDate(day)) || day <= previous || !Number.isFinite(Date.parse(day)) ||
        new Date(day).toISOString().slice(0,10) !== day || !Number.isSafeInteger(cents) ||
        cents <= 0 || cents > 1e10) return [];
    previous = day;
    if (Date.parse(day) <= now && (!firstQuote || day < firstQuote))
      points.push({ recordedAt:day, amount:cents / 100, currency:"USD", ...(snapshot ? {snapshot:true} : {archive:true}) });
  }
  return points;
}

function guideSet(value) {
  // XY is the printed name of the 2014 set. Stripping that prefix from
  // "XY Base Set" would instead produce the unrelated 1999 Base Set.
  if (/^xy(?:(?:\s*[:-]\s*|\s+)base set)?$/.test(normalized(value))) return "xy base set";
  if (normalized(value) === "xy black star promos") return "xy black star promos";
  const set = setKey(value);
  return set === "mcdonald's collection 2021" ? "mcdonald's 25th anniversary 2021" : set;
}

function sameGuideSet(product, local, title, id) {
  const reference = guideSet(title);
  if (local === reference) return true;
  if (product.language !== "en") return false;
  // These spellings come from the same TCGdex set and CardCorpus ID.
  // Keep the EX prefix on every other product and outside guide matching.
  if (typeof product.set === "string" && product.set.startsWith("english/ex-") && guideSet("ex " + local) === reference) return true;
  if (/^english\/mcdonald-s-(?:black-white-2011|xy-2014|sun-moon-2017)$/.test(product.set) &&
      local === "mcdonald's collection " + product.set.slice(-4)) return true;
  if (product.set === "english/heartgold-soulsilver") return local === "heartgold soulsilver";
  return guideGallery(id, reference, local, product.number);
}

// Resolve only catalog spellings for a known product. Never change the
// identity sent to a sales provider or turn a guide into a current quote.
function sameGuideTitle(context, product, title) {
  const local = normalized(context.name), reference = normalized(title);
  if (local === reference) return true;
  if (product.language !== "en") return false;
  if (sameEnglishTitle(local, reference)) return true;
  if (/^nidoran [♀♂](?: δ)?$/.test(reference) && local === reference.replace(" ", "")) return true;
  if (/^unown \[[a-z!?]\]$/.test(reference) && local === reference.replace("[","").replace("]","")) return true;
  const number = canonicalCollectorNumber(context.number), set = guideSet(context.set);
  if (reference === local + " lv.x" && context.edition === "unlimited" && context.finish === "holofoil")
    return levelXSlot(context.canonicalId,product.number,{ name:local, number, set });
  if (reference === "boss's orders" && local === "boss's orders (giovanni)" && set === "rebel clash")
    return ["154","189","200"].includes(numberKey(number)) &&
      context.canonicalId === "tcgdex:en:swsh2-" + numberKey(number);
  if (typeof product.set !== "string" || !product.set.startsWith("english/ex-")) return false;
  if (reference.endsWith(" ☆") && local === reference.slice(0,-1) + "star") return true;
  return reference === local + " δ" && matchesDeltaCard(context.canonicalId,set,
    number,canonicalCollectorNumber(product.number));
}

// Skyridge H1/H32 through H32/H32 have set-wide IDs H01/144 to H32/144
// in the English catalog. Only this exact subset may cross denominators.
function sameSkyridgeHolo(context, product, local, recorded) {
  if (product.set !== "english/skyridge" || product.language !== "en" ||
      context.finish !== "holofoil" || context.edition !== "unlimited" ||
      context.year && Number(context.year) !== 2003 || context.promoType !== "none") return false;
  const slot = /^h([1-9]|[12]\d|3[0-2])\/h32$/.exec(recorded)?.[1];
  if (!slot) return false;
  const padded = "h" + slot.padStart(2,"0");
  const [number,total,...rest] = local.split("/");
  return !rest.length && (total === undefined || total === "144" || total === "h32") &&
    (number === "h" + slot || number === padded) &&
    normalized(context.canonicalId).replace(/^tcgdex:en:/, "") === "ecard3-" + padded &&
    (!product.card || product.card === "h" + slot);
}

function matchingGuideProduct(context, product) {
  if (!product || canonicalLanguage(context.language) !== product.language ||
      !Array.isArray(product.sets) || !Array.isArray(product.names) ||
      !product.sets.some(title => sameGuideSet(product,guideSet(context.set),title,context.canonicalId)) ||
      !product.names.some(title => sameGuideTitle(context,product,title)) ||
      !product.number) return false;
  const local = canonicalCollectorNumber(context.number), recorded = canonicalCollectorNumber(product.number);
  if (numberKey(recorded) === numberKey(local) && (!local.includes("/") || !recorded.includes("/") || local === recorded)) return true;
  return sameSkyridgeHolo(context, product, local, recorded);
}

function matchesGuideId(context, printing) {
  const [local, total, ...rest] = canonicalCollectorNumber(context.number).split("/");
  if (rest.length || total !== undefined && total !== printing.total ||
      local !== numberKey(printing.dexId.split("-").at(-1))) return false;
  const id = normalized(context.canonicalId);
  if ((id.startsWith("tcgdex:") || /^[a-z0-9.]+-[a-z0-9]+$/.test(id) && !id.startsWith("canonical-")) &&
      id.replace(/^tcgdex:en:/, "") !== normalized(printing.dexId)) return false;
  return true;
}

const vintageSets = {
  base2:"jungle", base3:"fossil", base5:"team-rocket", gym1:"gym-heroes", gym2:"gym-challenge",
  neo1:"neo-genesis", neo2:"neo-discovery", neo3:"neo-revelation", neo4:"neo-destiny",
};

// Optional comparisons only. These SKUs combine finishes or editions.
// They must never contribute to exact prices, sales, or performance.
export function productGuideHistory(context, data, now = Date.now()) {
  const { productGuide:guide, product } = data || {};
  if (!guide || !guidePrintings(context).length || !matchingGuideProduct(context, product) ||
      product.language !== "en" || product.variant || promoGuide(context) ||
      context.edition !== "unlimited" || data.printing || data.editionGuide ||
      !["holo","non-holo"].includes(guide.standard) || !/^[1-9]\d{0,9}$/.test(guide.sku) ||
      context.tcgplayerId != null && String(context.tcgplayerId) !== guide.sku) return [];
  const finish = guide.standard === "holo" ? "holofoil" : "non_holo";
  const label = normalized(context.variant).replace(/[-_]/g," ").replace(/^unlimited /,"");
  if (![finish,"reverse_holofoil"].includes(context.finish) || !issueVariants[context.finish].test(label)) return [];
  return earlierPrices(guide, guide.values, undefined, now, true);
}

export function editionGuideHistory(context, data, now = Date.now()) {
  const guide = data?.editionGuide, product = data?.product;
  if (!guide || !guidePrintings(context).length || !matchingGuideProduct(context, product) ||
      product.language !== "en" || product.variant || promoGuide(context) ||
      !["unlimited","first_edition"].includes(context.edition) ||
      !/^(?:base[235]|gym[12]|neo[1-4])-[1-9]\d*$/.test(guide.dexId) ||
      product.set !== "english/" + vintageSets[guide.dexId.split("-")[0]] ||
      !/^[1-9]\d{0,9}$/.test(guide.sku) || context.tcgplayerId != null && String(context.tcgplayerId) !== guide.sku ||
      !matchesGuideId(context, guide)) return [];
  const finish = guide.finish === "holo" ? "holofoil" : guide.finish === "non-holo" ? "non_holo" : null;
  const edition = context.edition === "first_edition" ? /\b(?:first|1st) edition\b/ : /\bunlimited\b/;
  const label = normalized(context.variant).replace(/[-_]/g," ").replace(edition,"").trim();
  if (!finish || context.finish !== finish || !issueVariants[finish].test(label)) return [];
  const early = earlierPrices(guide.snapshots, guide.snapshots?.values, undefined, now, true);
  const averages = finish === "non_holo" ? earlierPrices(guide.archive, guide.archive?.values, undefined, now) : [];
  return [...early, ...averages];
}

function fitsGuidePrinting(context, data, variant) {
  const { product } = data;
  const serial = variant === "non-holo" && data.serialIssue;
  if (serial && (data.printing || promoGuide(context) || context.finish !== "non_holo" ||
      !/^ex(?:[1-9]|10)-[1-9]\d*$/.test(serial.dexId) || !product.set?.startsWith("english/ex-") ||
      context.tcgplayerId != null && String(context.tcgplayerId) !== serial.sku)) return false;
  const printing = serial ? { ...serial, variant, source:variant } : data.printing;
  if (!printing) return !promoGuide(context);
  if (product.variant || product.language !== "en" || context.edition !== "unlimited" ||
      printing.variant !== variant || !printing.source || typeof printing.dexId !== "string") return false;
  if (context.finish === "cosmos_holofoil" && printing.source !== "cosmos-holo") return false;
  if (!matchesGuideId(context, printing)) return false;
  const label = normalized(context.variant).replace(/[-_]/g," ");
  return promoGuide(context) || issueVariants[context.finish].test(label);
}

// The first verified raw observation is useful even when the requested
// grade has no estimates. Never attach another printing's date to a card.
export function matchedRawStart(context, raw) {
  if (!raw || !guidePrintings(context).includes(raw.variant) ||
      !matchingGuideProduct(context, raw.product) || !fitsGuidePrinting(context, raw, raw.variant) ||
      (raw.product.variant && raw.product.variant !== raw.variant) ||
      !/^\d{4}-\d\d-\d\d$/.test(raw.first) || (raw.first < "2022-11-12" && !isSnapshotDate(raw.first)) ||
      raw.first >= "2024-02-08" || !Number.isFinite(Date.parse(raw.first)) ||
      new Date(raw.first).toISOString().slice(0,10) !== raw.first) return null;
  return raw.first;
}

// The market index describes a printing and grade. It cannot establish a
// sale, the condition of a raw card, a portfolio mark or a grading result.
export function validTrendLabel(label) {
  if (typeof label !== "string") return false;
  if (/^(?:RAW|BGS Black Label 10|(?:CGC|SGC|TAG) Pristine 10)$/.test(label)) return true;
  return /^(?:PSA|BGS|CGC|SGC|TAG|ACE|HGA) (?:10|[1-9](?:\.5)?)$/.test(label) &&
    label !== "PSA 9.5" && !/^ACE .*\.5$/.test(label);
}

export function trendLabel(context) {
  if (context?.cardState === "raw") return "RAW";
  if (context?.cardState !== "graded" || !context.gradingCompany || !context.grade) return null;
  const company = context.gradingCompany, grade = Number(context.grade);
  const label = gradeLabelKey(Object.hasOwn(context, "gradeQualifier") ? context.gradeQualifier :
    grade === 10 && ["BGS","CGC","SGC","TAG"].includes(company) ? null : "");
  if (label === null) return null;
  const normal = company + " " + grade;
  if (!label) return validTrendLabel(normal) ? normal : null;
  if (grade !== 10) return null;
  if (company === "BGS" && label === "black label") return "BGS Black Label 10";
  if (label === "pristine" && ["CGC","SGC","TAG"].includes(company)) return company + " Pristine 10";
  if (label === "gem mint" && ["PSA","CGC"].includes(company)) return normal;
  return null;
}

// One observation per sale day. This deliberately has a different shape
// from both price estimates and receipts, with no path into valuations.
function saleDay(day,now,earliest) {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    day >= earliest && Date.parse(day) <= now && new Date(day).toISOString().slice(0,10) === day;
}

// Completed sales can predate the first published rolling market estimate.
// The importer and server additionally enforce the exact set release date.
export const SALE_ARCHIVE_START = "2016-12-17";
export function dailyStatistics(rows, now = Date.now(), start = SALE_ARCHIVE_START, earliest = SALE_ARCHIVE_START) {
  if (!Array.isArray(rows) || rows.length > 4000) return [];
  let previous = "";
  const points = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 3) return [];
    const [day, cents, count] = row;
    if (!saleDay(day,now,earliest) || day < start || day <= previous || !Number.isSafeInteger(cents) ||
        cents <= 0 || cents > 1e10 || !Number.isInteger(count) || count < 1 || count > 1e6) return [];
    previous = day;
    points.push({ recordedAt:day, amount:cents/100, count, basis:"daily" });
  }
  return points;
}

// The supplementary review contains an earlier, disjoint interval only.
// Revalidate the entire block on both sides of the response boundary.
export function earlierStatistics(rows, current, now = Date.now(), start = SALE_ARCHIVE_START) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 163) return [];
  const end = Math.min(now, Date.parse("2024-06-01"));
  const older = dailyStatistics(rows,end,start,"2023-12-22");
  if (!older.length || current.length && older.at(-1).recordedAt >= current[0].recordedAt) return [];
  return older.map(point=>({...point,venue:"eBay · CompsAPI"}));
}

// Pinned monthly auction summaries have a separate date window. Keep the
// existing limits for every later feed, including the 2023–24 supplement.
export function earlySaleDays(rows, now, release) {
  if (!Array.isArray(rows) || rows.length > 11 || !saleDay(release,now,"1999-01-01") ||
      rows.some(row => !Array.isArray(row) || row[2] > 3 || row[1] > 1e7)) return [];
  return dailyStatistics(rows, Math.min(now,Date.parse("2017-07-24")), release, "2015-03-20")
    .map(p => ({ ...p, venue:"eBay · CompsAPI" }));
}

function matchedEarlySales(context, data, now) {
  const early = data.early;
  if (!early || data.product.language !== "en" || context.promoType !== "none" ||
      context.finish === "cosmos_holofoil" || data.track !== early.track ||
      typeof early.alias !== "string" || !/^[a-z0-9]+-(?:RC)?[1-9]\d{0,2}$/.test(early.alias) ||
      numberKey(early.alias.split("-")[1]) !== numberKey(data.product.number) ||
      typeof early.sku !== "string" || !/^[1-9]\d{0,9}$/.test(early.sku) ||
      context.tcgplayerId != null && String(context.tcgplayerId) !== early.sku ||
      context.auctionYear && String(context.auctionYear) !== String(early.release).slice(0,4)) return [];
  const id = normalized(context.canonicalId);
  const ids = [normalized(context.auctionDex), id && !internalCardId.test(id) ? id : ""].filter(Boolean);
  if ((!ids.length && !context.tcgplayerId) ||
      ids.some(v => v.replace(/^tcgdex:en:/,"") !== normalized(early.alias)) || !standardSurface(context)) return [];
  return earlySaleDays(early.rows, now, early.release);
}

// Join only daily observations and only on missing dates. An observation
// from a second archive is never treated as another individual transaction.
export function matchingCalendar(context, data, requested, base = null, now = Date.now()) {
  if (!data || !validTrendLabel(requested) || data.track !== requested || promoGuide(context) ||
      data.through !== "2026-11-30" || data.currency !== "USD" ||
      !guidePrintings(context).includes(data.variant) || !matchingGuideProduct(context,data.product) ||
      (data.product.variant && data.product.variant !== data.variant) ||
      !data.starts || typeof data.starts !== "object" || !Array.isArray(data.days)) return base;
  const end = Math.min(now,Date.parse(data.through));
  const starts = Object.entries(data.starts);
  if (!starts.length || starts.length > 160 || starts.some(([label,date]) => !validTrendLabel(label) ||
      !saleDay(date,end,"2021-01-01"))) return base;
  const saved = dailyStatistics(data.days,end,"2021-01-01","2021-01-01");
  if (saved.length !== data.days.length || saved[0]?.recordedAt !== data.starts[requested]) return base;
  const known = new Set(base?.daily.map(point=>point.recordedAt));
  const extra = saved.filter(p=>!known.has(p.recordedAt)).map(p=>({...p,venue:"eBay · PkmnPrices"}));
  const daily = [...(base?.daily || []),...extra].sort((a,b)=>a.recordedAt.localeCompare(b.recordedAt));
  return {available:[...new Set([...(base?.available || []),...Object.keys(data.starts)])],
    points:base?.points || [], daily, savedStarts:data.starts};
}

export function matchedTrend(context, data, requested, now = Date.now(), study = []) {
  const variants = guidePrintings(context);
  if (!validTrendLabel(requested) || data?.track !== requested || data.currency !== "USD" || promoGuide(context) ||
      !variants.includes(data.variant) || !matchingGuideProduct(context, data.product) ||
      (data.product.variant && data.product.variant !== data.variant) ||
      !Array.isArray(data.available) || data.available.length > 160 || !data.available.every(validTrendLabel) ||
      new Set(data.available).size !== data.available.length ||
      !Array.isArray(data.points) || data.points.length > 4000 ||
      data.available.includes(requested) !== !!data.points.length) return null;
  let previous = "";
  const points = [];
  for (const row of data.points) {
    if (!Array.isArray(row) || row.length !== 5) return null;
    const [day, cents, count, windowDays, basis] = row;
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        day < "2022-01-01" || day <= previous || !(Date.parse(day) <= now) ||
        new Date(day).toISOString().slice(0,10) !== day || !Number.isSafeInteger(cents) ||
        cents <= 0 || cents > 1e10 || !Number.isInteger(count) || count < 1 || count > 1e6 ||
        !(basis === "median" && count >= 3 && [14,30,90,180,365].includes(windowDays) ||
          basis === "last" && windowDays === 1095)) return null;
    previous = day;
    points.push({ recordedAt:day, amount:cents / 100, count, windowDays, basis });
  }
  const daily = points.length ? dailyStatistics(data.daily,now) : [];
  const earlier = points.length && (data.daily == null || daily.length)
    ? earlierStatistics(data.older,daily,now) : [];
  const early = matchedEarlySales(context,data,now);
  function result(later) {
    // A day already in the current archive takes precedence.
    if (!early.length) return { available:data.available, points, daily:later };
    const seen = new Set(later.map(p => p.recordedAt));
    const merged = early.filter(p => !seen.has(p.recordedAt)).concat(later);
    merged.sort((a,b) => a.recordedAt.localeCompare(b.recordedAt));
    return { available:data.available, points, daily:merged };
  }
  // A verified standalone sale date needs no estimate. It must never
  // displace or duplicate a daily calendar for the same product.
  if (data.archived != null && data.comparison == null && data.daily == null && data.older == null) {
    const archived = earlierStatistics(data.archived,[],now);
    if (archived.length) return result(archived);
  }
  // Only the selected slab passes its independently matched auction days.
  // A grade comparison, an estimate or a raw card cannot unlock these dates.
  if (Array.isArray(study) && study.length && data.comparison && data.daily == null && data.older == null &&
      data.product.language === "en" && /^PSA (?:[789]|10)$/.test(requested) &&
      saleDay(data.comparison.last,Math.min(now,Date.parse("2021-12-07")),"2015-09-28") &&
      data.comparison.last === study.at(-1)?.recordedAt) {
    const later = earlierStatistics(data.comparison.days,[],now);
    if (later.length && later[0].recordedAt > data.comparison.last)
      return result(later);
  }
  return result(earlier.concat(daily));
}

// French raw guides contain monthly medians of daily averages. No individual
// trades, FX conversion, grading, current valuation or trend input.
function frenchTrack(context, data, now) {
  const { dexId, release, sku, market, months, currency, unit, condition } = data.frGuide;
  if (data.product.language !== "fr" || data.product.variant !== "holo" ||
      data.product.names.length !== 1 || data.product.sets.length !== 1 ||
      !/^\d{1,4}\/\d{1,4}$/.test(data.product.number) ||
      context.edition !== "unlimited" || context.finish !== "holofoil" ||
      context.promoType !== "none" || !issueVariants.holofoil.test(normalized(context.variant)) ||
      typeof dexId !== "string" || !/^[a-z0-9.]{1,40}-\d{1,4}$/.test(dexId) ||
      ![dexId, "tcgdex:fr:" + dexId].includes(context.canonicalId) ||
      context.dexId && context.dexId !== dexId ||
      numberKey(context.number) !== numberKey(dexId.split("-")[1]) ||
      ![sku,market].every(id => /^[1-9]\d{0,9}$/.test(id)) ||
      context.tcgplayerId != null && String(context.tcgplayerId) !== sku ||
      context.cardmarketId != null && String(context.cardmarketId) !== market ||
      !/^\d{4}-\d{2}-\d{2}$/.test(release) || !Number.isFinite(Date.parse(release)) ||
      new Date(release).toISOString().slice(0,10) !== release ||
      context.year && String(context.year) !== release.slice(0,4) ||
      currency !== "EUR" || unit !== "cents" || condition !== "Good" ||
      !Array.isArray(months) || months.length < 2 || months.length > 26) return [];
  const points = [];
  let previous = "";
  for (const row of months) {
    if (!Array.isArray(row) || row.length !== 3) return [];
    const [month, cents, count] = row;
    if (typeof month !== "string" || !/^202[234]-(?:0[1-9]|1[0-2])$/.test(month) ||
        month < "2022-11" || month < release.slice(0,7) || month <= previous ||
        !Number.isSafeInteger(cents) || cents < 1 || cents > 1e8 ||
        !Number.isInteger(count) || count < 3 || count > new Date(Date.UTC(+month.slice(0,4), +month.slice(5), 0)).getUTCDate()) return [];
    previous = month;
    // Only use the first of the month for chart coordinates. Month precision
    // is preserved on the wire, in the readout and for accessibility.
    const recordedAt = month + "-01";
    if (Date.UTC(+month.slice(0,4), +month.slice(5), 1) > now) return [];
    points.push({ recordedAt, amount:cents / 100, count, currency, monthly:true });
  }
  if (data.through !== previous || !previous.startsWith("2024-") ||
      months[0][0] > previous.replace("2024-", "2023-")) return [];
  return [{ label:"eBay France · Good", currency, points }];
}

export function matchedGuideTracks(context, data, now = Date.now()) {
  const product = data?.product;
  const variants = guidePrintings(context);
  if (!variants.length || !matchingGuideProduct(context, product)) return [];
  if (data.frGuide) return frenchTrack(context, data, now);
  if (!Array.isArray(data.days) || !data.days.length || data.days.length > 7305) return [];
  const matches = variants.filter(key => (!product.variant || product.variant === key) && data.copies?.[key]);
  if (matches.length !== 1 || !fitsGuidePrinting(context, data, matches[0])) return [];
  const tracks = data.copies[matches[0]];
  return [["tcgplayer","TCGplayer","USD"],["cardmarket","Cardmarket","EUR"]].flatMap(([key, label, currency]) => {
    const usd = key === "tcgplayer" && product.language === "en" && context.edition === "unlimited";
    const canAverage = usd && (["non-holo","holo","reverse-holo"].includes(matches[0]) ||
      matches[0].endsWith("-25th-anniversary-stamp")) && tracks.averages;
    const canSnapshot = usd && tracks.snapshots && (/^(?:unlimited-)?(?:non-)?holo$/.test(matches[0]) ||
      matches[0] === "reverse-holo" && data.printing?.variant === "reverse-holo");
    const amounts = tracks[key] ?? (canAverage || canSnapshot ? data.days.map(() => null) : null);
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
    const past = canAverage ? earlierPrices(data.archive, tracks.averages, points[0]?.recordedAt, now) : [];
    const start = past[0]?.recordedAt || points[0]?.recordedAt;
    const initial = canSnapshot ? earlierPrices(data.snapshots, tracks.snapshots, start, now, true) : [];
    const combined = [...initial, ...past, ...points];
    if (!combined.length) return [];
    const track = { label, currency, points:combined };
    if (initial.length || past.length) Object.assign(track, { archiveCount:past.length, snapshotCount:initial.length });
    if (usd && !product.variant && !tracks.snapshots && ["holo","non-holo","reverse-holo"].includes(matches[0])) {
      // Older responses have no SKU metadata. Only show those alongside
      // a fully matched USD track, as in the original catalog view.
      const quotes = data.productGuide?.sku == null
        ? earlierPrices(data.productGuide, data.productGuide?.values, undefined, now, true)
        : productGuideHistory(context, data, now);
      if (quotes.length) track.productPrices = quotes;
    }
    return [track];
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
  const series = issueFor(context);
  for (const row of rows) {
    if (!row || typeof row !== "object" || typeof row.mint !== "string" || !MINT.test(row.mint) ||
        !settlementUrl(row.id) || !["purchase", "offer"].includes(row.saleType) ||
        [row.language, row.sku ? "sku" + row.sku : series ? issueNumber(series, row.number) : numberKey(row.number),
          String(row.grader).toLowerCase(), row.grade].join(".") !== bucket ||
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

// A published daily median has no underlying transaction IDs. Keep that
// day's value and sample count intact. Only extend it with otherwise empty
// UTC dates from matchingMarketSales for the selected slab. Never feed the
// extended calendar back into pricing, caches or the list of receipts.
export function saleCalendar(days, receipts) {
  if (!days?.length || !receipts?.length) return days;
  const known = new Set(days.map(row => row.recordedAt));
  const additions = combineSaleHistory([], receipts.filter(row =>
    ["collectorcrypt", "tensor", "magiceden"].includes(row.sourceMarket) &&
    Number.isFinite(row.amount) && row.amount > 0 && !known.has(row.soldAt.slice(0,10))));
  if (!additions.length) return days;
  return days.concat(additions.map(point => ({
    recordedAt:point.recordedAt.slice(0,10), amount:point.amount, count:point.saleCount, basis:"daily",
    venue:[...new Set(point.observations.map(sale => sale.provider))].join(" + "),
  }))).sort((a,b) => a.recordedAt.localeCompare(b.recordedAt));
}

// Only the detail chart sees these dates. Current comps, portfolio prices
// and the transaction list must never treat daily statistics as receipts.
export function extendGradedHistory(points, days, now = Date.now(), allowSingle = false) {
  if (!Array.isArray(days) || !days.length || points.some(p => p.currency !== "USD" || p.granularity !== "daily_median" ||
      !(Date.parse(p.recordedAt) <= now) || p.summarySource)) return points;
  const dated = new Set(points.map(p => new Date(p.recordedAt).toISOString().slice(0,10)));
  const extra = [];
  let previous = "";
  for (const day of days) {
    if (day?.basis !== "daily" || !Number.isSafeInteger(day.count) || day.count <= 0 || day.count > 1e6 ||
        !Number.isFinite(day.amount) || day.amount <= 0 || day.amount > 1e8 || (day.venue && !["eBay · PkmnPrices","eBay · CompsAPI"].includes(day.venue)) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day.recordedAt) || day.recordedAt <= previous ||
        !(Date.parse(day.recordedAt) <= now) || new Date(day.recordedAt).toISOString().slice(0,10) !== day.recordedAt) return points;
    previous = day.recordedAt;
    if (dated.has(day.recordedAt)) continue;
    dated.add(day.recordedAt);
    extra.push({ recordedAt:day.recordedAt, currency:"USD", amount:day.amount, saleCount:day.count,
      provider:day.venue || "PokeInvest", granularity:"daily_median", summarySource:
      day.venue === "eBay · CompsAPI" ? "compsapi" : day.venue ? "pkmnprices" : "pokeinvest" });
  }
  if (!extra.length || (!allowSingle && dated.size < 2)) return points;
  return points.concat(extra).sort((a,b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
}

// Local research snapshots are chart-only. An exact grade and a plausible
// ID alone are insufficient. Match the displayed printing independently.
const internalCardId = /^(?:canonical-[\w-]+|[1-9]\d*|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/;
// These raw sales are in EUR and their recorded conditions do not correspond
// to a universal grading scale. Keep them out of valuation and USD history.
export function fieldSales(archive, context, externalId, now = Date.now()) {
  if (!archive || context?.cardState !== "raw" || context.catalogMatchPending ||
      context.identityStatus !== "exact" || context.promoType !== "none" || context.edition !== "unlimited" ||
      context.tcgplayerId === false || context.grade || context.grader || context.qualifier) return [];
  const lang = canonicalLanguage(context.language);
  if (!["de", "en", "it"].includes(lang)) return [];
  const prefix = "tcgdex:" + lang + ":";
  const ids = [normalized(externalId), normalized(context.canonicalId)].filter((v,i) => v && !(i && internalCardId.test(v)))
    .map(v => v.startsWith(prefix) ? v.slice(prefix.length) : v);
  if (!ids.length || ids.some(id => id !== ids[0])) return [];
  const row = archive[lang + ":" + ids[0]];
  if (!Array.isArray(row)) return [];
  const [name, set, english, number, surface, sales] = row;
  const finish = surface === "normal" ? "non_holo" : "holofoil";
  const num = canonicalCollectorNumber(context.number);
  if (normalized(name) !== normalized(context.name) || ![set, english].map(normalized).includes(normalized(context.set)) ||
      ![number, number.split("/")[0]].includes(num) || context.finish !== finish ||
      !issueVariants[finish].test(normalized(context.variant).replaceAll("-", " "))) return [];
  return sales.filter(([date]) => Date.parse(date) <= now)
    .map(([recordedAt, cents, condition]) => ({recordedAt, amount:cents / 100, currency:"EUR", condition}));
}

function standardSurface(context) {
  let surface = normalized(context.variant).replace(/[-_·]+/g, " ").replace(/\s+/g," ").trim();
  if (context.edition === "first_edition") surface = surface.replace(/^(?:1st|first) edition /,"");
  if (context.edition === "shadowless") surface = surface.replace(/^shadowless /,"");
  if (context.edition === "unlimited") surface = surface.replace(/^unlimited /,"");
  return issueVariants[context.finish]?.test(surface);
}

function studyRecord(archive, context, externalId, unspecified = false) {
  if (context?.cardState !== "graded" || context.currency !== "USD" || context.catalogMatchPending ||
      context.identityStatus !== "exact" || typeof context.qualifier !== "string" ||
      !/^(?:10|[1-9](?:\.5|\.0)?|10\.0)$/.test(String(context.grade))) return;
  const track = trendLabel({ cardState:"graded", gradingCompany:context.grader, grade:context.grade,
    gradeQualifier:context.qualifier });
  const id = normalized(context.canonicalId);
  const language = canonicalLanguage(context.language);
  if (!track || !["en","ja"].includes(language) || context.tcgplayerId === false) return;
  const japanese = language === "ja";
  const external = normalized(externalId);
  const alias = japanese ? "ja:" + context.tcgplayerId : (external || id).replace(/^tcgdex:en:/,"");
  if (!Object.hasOwn(archive,alias)) return;
  if (!japanese && (!/^(?:[a-z]+\d+-h?\d+|dpp-dp\d{2}|swshp-swsh135|cel25cc-cc01[78])$/.test(alias) ||
      id && !internalCardId.test(id) && id.replace(/^tcgdex:en:/,"") !== alias)) return;
  const promo = /^(dpp|swshp)-/.test(alias);
  const options = archive[alias];
  if (japanese && options.holo?.promo) {
    if (context.edition !== "unlimited" || context.finish !== "holofoil" ||
        !["none","promo"].includes(context.promoType)) return;
    let variant = normalized(context.variant);
    if (context.promoType === "promo") variant = variant.replace(/^promo | promo$/,"");
    if (options.holo.printed.endsWith("/025")) variant = variant.replace(/ 25th anniversary stamp$/, "");
    // Only for this archive. A single, numbered Japanese promo is checked
    // against its original set, title, year and product below.
    context = {...context, promoType:"none", variant};
  }
  if (!promo && context.promoType !== "none") return;
  const classic = alias.startsWith("cel25cc-");
  if (classic && context.edition === "unlimited" && context.finish === "holofoil")
    context = {...context, variant:normalized(context.variant).replace(/ 25th anniversary stamp$/, "")};
  const broad = unspecified && options["edition-unspecified"];
  if (unspecified && (!broad || japanese || !/^(?:base[12]|neo1)-/.test(alias) ||
      context.finish !== "holofoil" || context.grader !== "PSA")) return;
  const matches = guidePrintings(context).filter(key => Object.hasOwn(broad ? broad.skus : options,key));
  if (matches.length !== 1) return;
  const record = broad || options[matches[0]];
  const sku = broad ? broad.skus[matches[0]] : record.sku;
  if ((context.year && +context.year !== record.year && !(promo && +context.year === record.setYear)) ||
      (context.tcgplayerId && String(context.tcgplayerId) !== sku)) return;
  const set = normalized(context.set), name = normalized(context.name);
  const local = canonicalCollectorNumber(context.number);
  const [number, total, ...rest] = local.split("/");
  if (!number || rest.length) return;
  if (japanese) {
    // The Japanese product must be identified by its own SKU. Reject a
    // conflicting TCGdex card even if the number occurs in both sets.
    const code = normalized(record.catalogId);
    const ids = [external, id && !internalCardId.test(id) ? id : ""].filter(Boolean);
    const printed = canonicalCollectorNumber(record.printed);
    if (String(context.tcgplayerId) !== record.sku || ids.some(value =>
        !code || value.replace(/^(?:tcgdex:ja:|ja-)/,"") !== code) ||
        ![record.set, record.englishSet].some(title => normalized(title) === set) ||
        ![record.name,record.title].some(title => normalized(title) === name) ||
        local !== printed && local !== printed.split("/")[0]) return;
  } else {
    if (set !== normalized(record.set) && !(alias.startsWith("ex") && set === "ex " + normalized(record.set))) return;
    if (!sameEnglishTitle(name,normalized(record.name)) && !(record.title && name === normalized(record.title))) return;
    const printed = alias.split("-")[1], subset = alias.startsWith("ecard3-h");
    if (classic) {
      if (classicCollectionNumber("tcgdex:en:" + alias, set, local) !== record.printed) return;
    } else if ((number !== printed && !(subset && number === printed.replace(/^h0/,"h"))) ||
        (total !== undefined && total !== record.total && !(subset && total === "h32"))) return;
  }
  if (context.finish === "cosmos_holofoil" && !alias.startsWith("dpp-")) return;
  if (!standardSurface(context) && !(promo && promoGuide(context))) return;
  return { record, track };
}

export function studyDays(archive, context, externalId, now = Date.now()) {
  const match = studyRecord(archive,context,externalId);
  const start = "2015-09-28";
  return dailyStatistics(match?.record.days?.[match.track], Math.min(now,Date.parse("2021-12-07")), start, start);
}

export function historicalSales(archive, context, externalId, now = Date.now()) {
  const match = studyRecord(archive,context,externalId);
  const broad = studyRecord(archive,context,externalId,true);
  const read = (rows,start) => dailyStatistics(rows, Math.min(now,Date.parse("2024-12-31")), start, start);
  return {
    days:read(match?.record.days?.[match.track],"2015-01-01"),
    premium:read(match?.record.premium?.[match.track],"2022-01-30"),
    unspecified:read(broad?.record.unspecified?.[broad.track],"2017-01-01"),
  };
}

// Prefer original transactions, then regular daily coverage. Only prepend
// strictly earlier study days. No same-day duplicates, synthetic receipts,
// interpolation or fallback from a different edition, currency or label.
export function historyWithStudy(points, days, study, now = Date.now(), additions = []) {
  if (!study?.length && !additions.length) {
    const isolated = days?.length === 1 && days[0]?.venue === "eBay · CompsAPI";
    return extendGradedHistory(points, days, now, isolated);
  }
  const normal = extendGradedHistory(points, days, now, true);
  if (normal.some(p => p.currency !== "USD" || p.granularity !== "daily_median" ||
      !(Date.parse(p.recordedAt) <= now))) return normal;
  // Extending the archive back to 2015 must not move the cutoff for
  // the pre-existing PWCC study. Retain its intervening dates as well.
  const first = normal.reduce((earliest,p) =>
    p.summarySource === "compsapi" && p.recordedAt < "2018" ? earliest :
      Math.min(earliest,Date.parse(p.recordedAt)),Infinity);
  const before = Math.floor(first / 86400000) * 86400000;
  const dated = new Set(normal.map(p => new Date(p.recordedAt).toISOString().slice(0,10)));
  const earlier = (study || []).filter(p => Date.parse(p.recordedAt) < before && !dated.has(p.recordedAt));
  for (const p of earlier) dated.add(p.recordedAt);
  // The new archive also contains later fixed-price dates. Fill holes
  // only, with receipts and the existing source taking precedence.
  const inserted = earlier.concat(additions.filter(p => p.basis === "daily" && !dated.has(p.recordedAt) &&
    saleDay(p.recordedAt, now, "2015-01-01"))).map(p => ({
    recordedAt:p.recordedAt, amount:p.amount, currency:"USD", saleCount:p.count,
    granularity:"daily_median", provider:"PWCC archive", summarySource:"study",
  }));
  return inserted.length ? inserted.concat(normal).sort((a,b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt)) : normal;
}
