// Server only. Product IDs come from the reviewed CardCorpus catalog. Never
// forward a URL, search text, header, cookie or credential from a visitor.
import { gunzipSync, inflateSync } from "node:zlib";
import early from "./raw-2021.json" with { type:"json" };
import archive from "./raw-history.json" with { type: "json" };
import french from "./fr-guide.json" with { type:"json" };
import index from "./cardcorpus-index.json" with { type: "json" };

const DAY = 86_400_000;
const MAX_BYTES = 1024 * 1024;
const cache = new Map();
const pending = new Map();
const PATH = /^(?:english|japanese|zh-hans|french)\/[a-z0-9-]{1,100}$/;
const ID = /^[a-z0-9-]{1,64}$/;
const SKU = /^[tm][1-9][0-9]{0,9}$/;
export const GUIDE_PRODUCT = /^(?:[tm][1-9][0-9]{0,9}|d\.(?:en|ja|fr|zh-cn)\.[A-Za-z0-9.]{1,40}-[A-Za-z0-9]{1,24})$/;

function blockRows(id) {
  const block = index.blocks[id];
  return block ? JSON.parse(gunzipSync(Buffer.from(block, "base64"), { maxOutputLength:MAX_BYTES })) : null;
}

function canonicalProduct(key) {
  if (typeof key !== "string" || !GUIDE_PRODUCT.test(key)) return null;
  if (SKU.test(key)) return key;
  const block = key.slice(0,key.lastIndexOf("-"));
  const alias = blockRows(block)?.[key.slice(key.indexOf(".",2)+1)];
  return SKU.test(alias) ? alias : null;
}

export function cardProduct(key) {
  key = canonicalProduct(key);
  if (!key) return null;
  const sku = key.slice(1);
  const row = blockRows(key[0] + Math.floor(+sku / 1024))?.[sku];
  if (!row || !PATH.test(row[0]) || !ID.test(row[1])) return null;
  const [set, card, language, number, names, sets, variant] = row;
  return { set, card, language, number, names, sets, variant };
}

function validDay(day) {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0,10) === day;
}

async function read(card, signal) {
  const url = `https://prices.cardcorpus.com/history/${card.set}/${card.card}.json`;
  const response = await fetch(url, { credentials:"omit", redirect:"error", signal, headers:{ Accept:"application/json" } });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (response.status === 429) {
    await response.body?.cancel();
    pausedUntil = Date.now() + Math.max(300_000, Math.min(DAY, (Number(response.headers.get("retry-after")) || 0) * 1000));
    throw new Error("Guide rate limited");
  }
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error("Guide unavailable");
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error("Guide too large");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  const {days, through, currency} = data;
  if (data.set !== card.set || data.card !== card.card || currency?.tcgplayer !== "USD" ||
      currency?.cardmarket !== "EUR" || !Array.isArray(days) || !days.length || days.length > 7305 ||
      days.at(-1) !== through || Date.parse(through) > Date.now() + DAY ||
      days.some((day,i) => !validDay(day) || day < "1996-01-01" || (i && day <= days[i-1])) ||
      !data.copies || typeof data.copies !== "object" || Array.isArray(data.copies)) throw new Error("Unexpected product history");
  const copies = {};
  for (const [variant, tracks] of Object.entries(data.copies)) {
    if (!ID.test(variant) || (card.variant && variant !== card.variant)) continue;
    const copy = {};
    for (const key of ["tcgplayer","cardmarket"]) {
      const values = tracks?.[key];
      if (values == null) continue;
      if (!Array.isArray(values) || values.length !== days.length || values.some(value => value !== null &&
          (!Number.isFinite(value) || value <= 0 || value > 1e8))) throw new Error("Invalid product prices");
      if (values.some(value => value !== null)) copy[key] = values;
    }
    if (Object.keys(copy).length) copies[variant] = copy;
  }
  if (!Object.keys(copies).length) return null;
  return { product:card, through, days, copies, credit:"CardCorpus", source:"https://www.cardcorpus.com/docs/prices" };
}

function archiveValues(values) {
  let time = Date.parse(archive.start);
  const points = [];
  for (let i = 0; i < values.length; i += 2) {
    time += values[i] * DAY;
    points.push([new Date(time).toISOString().slice(0,10), values[i+1]]);
  }
  return points;
}

function unpack(block) {
  return JSON.parse(inflateSync(Buffer.from(block, "base64"), { maxOutputLength:65536 }));
}

// A past TCGdex average and a CardCorpus market quote are different
// measurements. Keep them separate even on days covered by both files.
function withArchive(product, body) {
  if (product.language !== "en") return body;
  const key = product.set + "/" + product.card;
  const block = archive.blocks[key], snapshots = early.blocks[key];
  // Product-level observations never enter copies, days or the preview.
  const productPrices = !product.variant && !snapshots && early.productPrices[key];
  const [sku, standard] = early.productFinishes[key] || [];
  const extra = productPrices ? { productGuide:{ sku, standard,
    currency:"USD", unit:"cents", credit:"Will Sutton",
    values:early.productDays.flatMap((day,i) => productPrices[i] == null ? [] : [[day,productPrices[i]]])
  } } : {};
  if (!block && !snapshots) {
    const edition = !product.variant && early.editionPrices[key];
    if (!edition) {
      if (!productPrices) return body;
      if (body) return { ...body, ...extra };
      const days = extra.productGuide.values.map(([day]) => day);
      return { product, days, through:days.at(-1), copies:{}, archive:{only:true}, ...extra };
    }
    // These observations belong to the card across editions. Never put
    // them in copies or extend the start date of either exact price track.
    const [dexId, sku, total, finish, cents] = edition;
    const daily = archive.editionAverages[key];
    const snapshots = early.productDays.flatMap((d,i) => cents[i] == null ? [] : [[d,cents[i]]]);
    const averages = daily ? archiveValues(unpack(daily)) : [];
    const days = body?.days || [...snapshots, ...averages].map(row => row[0]);
    return { ...body, product, days, through:body?.through || days.at(-1), copies:body?.copies || {},
      ...(!body ? {archive:{only:true}} : {}),
      editionGuide:{ dexId, sku, total, finish,
        snapshots:{ credit:"Will Sutton", currency:"USD", unit:"cents", values:snapshots },
        archive:{ credit:"TCGdex", currency:"USD", unit:"cents", values:averages } } };
  }
  const records = block ? unpack(block) : {};
  const copies = { ...body?.copies };
  const dates = new Set();
  const printing = early.printings[key];
  const serials = archive.serials[key];
  for (const variant of new Set([...Object.keys(records), ...Object.keys(snapshots || {})])) {
    if (product.variant && variant !== product.variant) continue;
    // Resolve only a reviewed, single-product printing. Keep dated market
    // quotes ahead of historic averages. Stop on a new conflicting finish.
    // Never attach a market-wide normal history to one e-reader code,
    // or merge it with an upstream quote for a differently scoped copy.
    if (serials && variant === "non-holo") {
      if (printing || product.variant || copies[variant] || copies["unlimited-non-holo"]) continue;
      extra.serialIssue = { dexId:serials[0], sku:serials[1], total:serials[2] };
    }
    const linked = serials && variant === "non-holo" ? serials[3] : archive.finishes[key]?.[variant] ?? printing?.[1];
    if (printing && (variant !== printing[2] || linked !== printing[1] || product.variant ||
        Object.keys(copies).some(id => id !== linked))) continue;
    if (linked && linked !== variant) {
      if (product.variant || copies[variant] || copies["unlimited-" + variant]) continue;
      if (copies[linked]) {
        copies[variant] = copies[linked];
        delete copies[linked];
      }
    }
    const quotes = snapshots?.[variant];
    if (quotes) {
      copies[variant] = { ...copies[variant], snapshots:quotes };
      for (const [day] of quotes) dates.add(day);
    }
    const values = records[variant];
    if (!values) continue;
    const averages = archiveValues(values);
    for (const [day] of averages) dates.add(day);
    copies[variant] = { ...copies[variant], averages };
  }
  if (!dates.size) return body;
  const days = body?.days || [...dates].sort();
  if (printing) extra.printing = { dexId:printing[0], source:printing[1], variant:printing[2], total:printing[3] };
  return { ...body, ...extra, product, days, through:body?.through || days.at(-1), copies,
    ...(snapshots ? { snapshots:{ revision:early.revision, mayRevision:early.mayRevision, currency:"USD", unit:"cents", credit:"Will Sutton" } } : {}),
    archive:{ revision:archive.revision, currency:"USD", unit:"cents",
      credit:"TCGdex", source:"https://github.com/tcgdex/price-history", only:!body } };
}

// Date-only preview for All. Use the same local files and exact variant as
// the full guide, without a request to the live guide or an extra quote.
export function rawHistoryStart(key, print) {
  if (typeof print !== "string" || (!/^(?:unlimited-|first-edition-|shadowless-)?(?:reverse-|non-)?holo$/.test(print) &&
      !/^(?:confetti-|non-)?holo-25th-anniversary-stamp$/.test(print))) return;
  const product = cardProduct(key);
  if (product?.language !== "en") return;
  const { copies, printing, serialIssue } = withArchive(product, null) || {};
  if (!copies) return;
  const choices = print.startsWith("unlimited-") ? [print,print.slice(10)] : [print];
  const hits = choices.filter(v => Object.hasOwn(copies, v));
  if (hits.length !== 1) return;
  const variant = hits[0], records = copies[variant];
  const first = records.snapshots?.[0]?.[0] || records.averages?.[0]?.[0];
  // The current guide can start in Feb 2024 and wins on overlapping dates.
  if (first && first < "2024-02-08") return {product, variant, first, ...(printing ? {printing} : {}),
    ...(serialIssue && variant === "non-holo" ? {serialIssue} : {})};
}

let pausedUntil = 0;

// Warm instances share one lookup per SKU. Keep a last good result on an
// upstream failure. Cache misses briefly and never fall back to paid providers.
export async function publicCardHistory(key) {
  // A shared SKU may name an English product. These guides are reachable
  // only through a language-qualified TCGdex ID, never via a shared SKU.
  if (typeof key === "string" && key.startsWith("d.fr.") && GUIDE_PRODUCT.test(key)) {
    const dexId = key.slice(5);
    if (Object.hasOwn(french, dexId)) {
      const [name, set, number, release, sku, market, months] = french[dexId];
      const body = {
        product:{ language:"fr", names:[name], sets:[set], number, variant:"holo" },
        through:months.at(-1)[0],
        frGuide:{ dexId, release, sku, market, months, currency:"EUR", unit:"cents", condition:"Good" },
      };
      return { status:200, body, until:Date.now() + DAY };
    }
  }
  key = canonicalProduct(key);
  if (!key) return { status:404 };
  const saved = cache.get(key);
  if (saved?.until > Date.now()) return saved;
  if (pending.has(key)) return pending.get(key);
  const product = cardProduct(key);
  if (!product) return { status:404 };
  function unavailable(status) {
    if (saved?.body) return { ...saved, stale:true, until:Date.now() + 300_000 };
    const body = withArchive(product, null);
    return { status:body ? 200 : status, ...(body ? {body} : {}), stale:status === 503,
      until:Date.now() + (status === 503 ? 300_000 : 3600_000) };
  }
  if (pending.size >= 8 || pausedUntil > Date.now()) return unavailable(503);
  const work = read(product, AbortSignal.timeout(9000)).then(body => {
    if (saved?.body && !saved.body.archive?.only && (!body || body.through < saved.body.through))
      throw new Error("History moved backwards");
    return body ? { status:200, body:withArchive(product,body), until:Date.now() + DAY } : unavailable(404);
  }).catch(() => unavailable(503))
    .then(entry => {
      if (cache.size >= 48) cache.delete(cache.keys().next().value);
      cache.set(key, entry);
      return entry;
    }).finally(() => pending.delete(key));
  pending.set(key, work);
  return work;
}
