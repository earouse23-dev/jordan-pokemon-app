// Server-only mapping for a dated PokeInvest price index. Never produce
// completed-sale objects from rolling medians or their overlapping counts.
import { gunzipSync } from "node:zlib";
import blocks from "./trend-index.json" with { type:"json" };
import auctions from "./early-auctions.json" with { type:"json" };
import archiveDays from "./archive-days.json" with { type:"json" };
import comparisons from "./study-comparisons.json" with { type:"json" };
import { cardProduct } from "./cardcorpus-guide.js";
import { dailyStatistics, earlySaleDays, earlierStatistics, validTrendLabel } from "./market-sales.js";

const PRINT = /^(?:(?:unlimited|first-edition|shadowless)-)?(?:non-holo|holo|reverse-holo)$/;
const SKU = /^[1-9]\d{0,9}$/;
const SOURCE_ID = /^pi_[1-9]\d{0,9}$/;
const normalized = text => text.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f\s'’&:.\-]/gu, "");
const serial = text => text.toUpperCase().replace(/^([A-Z]*)0+(?=\d)/, "$1");
const variantKey = (product, variant) => "market-trends:v1:" + product.set + "/" + product.card + "/" + variant;

function catalog(product) {
  if (!product || !Object.hasOwn(blocks, product.set)) return null;
  const [released, rows] = JSON.parse(gunzipSync(Buffer.from(blocks[product.set],"base64"), { maxOutputLength:1048576 }));
  const entry = rows[product.card];
  return entry ? { released, standard:entry[0], variants:entry[1] } : null;
}

export function trendTarget(key, print) {
  if (typeof print !== "string" || !PRINT.test(print)) return null;
  const product = cardProduct(key);
  const ref = catalog(product);
  if (!ref) return null;
  const choices = print.startsWith("unlimited-") ? [print, print.slice(10)] : [print];
  const matches = choices.filter(x => (!product.variant || product.variant === x) && ref.variants[x]);
  if (matches.length !== 1) return null;
  const variant = matches[0], skus = ref.variants[variant].map(String);
  return {
    key:variantKey(product, variant), product, variant, released:ref.released,
    sku:key.startsWith("t") && skus.includes(key.slice(1)) ? key.slice(1) : skus[0],
  };
}

function matchesSet(raw, product) {
  const prefix = product.language === "ja" ? "Pokemon Japanese " : "Pokemon ";
  if (!raw.set_name.startsWith(prefix)) return false;
  const title = normalized(raw.set_name.slice(prefix.length));
  if (product.sets.some(name => normalized(name) === title)) return true;
  if (product.set.startsWith("english/ex-") && product.sets.some(name => normalized(name) === "ex" + title)) return true;
  if (product.set === "english/ex-team-magma-vs-team-aqua" && title === "teammagmateamaqua" &&
      raw.pokeinvest_id === "pi_48928" && raw.tcgplayer_id === "89611") return true;
  if (product.set === "english/expedition-base-set" && title === "expedition") return true;
  if (product.set === "japanese/pokemon-card-151" && title === "scarletviolet151") return true;
  if (product.set === "japanese/terastal-festival-ex" && title === "terastalfestival") return true;
  return product.set === "japanese/movie-commemoration-vs-pack-sky-splitting-deoxys" &&
    title === "vs" && raw.pokeinvest_id === "pi_34396" && raw.tcgplayer_id === "658363";
}

// ID alone is insufficient. A single TCGplayer product can represent
// multiple finishes, a first edition AND an unlimited printing.
export function identifyTrend(raw) {
  if (typeof raw?.tcgplayer_id !== "string" || !SKU.test(raw.tcgplayer_id) ||
      typeof raw.pokeinvest_id !== "string" || !SOURCE_ID.test(raw.pokeinvest_id) ||
      typeof raw.name !== "string" || typeof raw.set_name !== "string" ||
      raw.name.length > 180 || raw.set_name.length > 180 || raw.currency !== "USD") return null;
  const key = "t" + raw.tcgplayer_id, product = cardProduct(key);
  const ref = catalog(product);
  const name = /^([^#\[\]]+?)(?: \[(1st Edition|Shadowless|Gold Star|Holo|Reverse Holo|Unlimited)\])? #([a-zA-Z]{0,4}\d{1,4}[a-zA-Z]?)$/.exec(raw.name);
  if (!ref || !name || !matchesSet(raw, product) || !product.number ||
      serial(product.number.split("/")[0]) !== serial(name[3])) return null;
  const tag = name[2], title = name[1] + (tag === "Gold Star" ? " ☆" : "");
  // This provider reverses the two tag team partners on Unified Minds 218.
  // Do not reorder team or set names generically.
  const reversed = raw.pokeinvest_id === "pi_51573" && raw.tcgplayer_id === "194955" &&
    product.set === "english/unified-minds" && normalized(title) === "psyduckslowpokegx";
  if (!reversed && !product.names.some(x => normalized(x.replace(/ δ$/, "").replace(/!$/, "")) === normalized(title.replace(/!$/, "")))) return null;
  let variant = ref.standard;
  if (tag === "1st Edition" || tag === "Shadowless" || tag === "Unlimited") {
    const prefix = tag === "1st Edition" ? "first-edition-" : tag.toLowerCase() + "-";
    const choices = Object.keys(ref.variants).filter(v => v.startsWith(prefix) && !v.endsWith("reverse-holo"));
    if (choices.length !== 1) return null;
    variant = choices[0];
  } else if (tag === "Reverse Holo") variant = "reverse-holo";
  else if (tag === "Holo" && !["holo","unlimited-holo"].includes(variant)) return null;
  if (!variant || !ref.variants[variant]?.includes(+raw.tcgplayer_id)) return null;
  return trendTarget(key, variant);
}

function normalizePoint(point, start, end) {
  const { date, price_usd:price, sales, window_days:window, basis, high_usd:high, low_usd:low } = point || {};
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "2022-01-01" ||
      date < start || date > end || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10) !== date ||
      !Number.isInteger(sales) || sales < 1 || sales > 1e6 ||
      !(basis === "median" && sales >= 3 && [14,30,90,180,365].includes(window) ||
        basis === "last" && window === 1095) ||
      !Number.isFinite(price) || price <= 0 || price > 1e8 ||
      !Number.isFinite(low) || !Number.isFinite(high) || low <= 0 || low > price || price > high ||
      Math.abs(price * 100 - Math.round(price * 100)) > 1e-5 || price < .01) return null;
  return [date, Math.round(price * 100), sales, window, basis];
}

export function normalizeTrend(raw, now = Date.now()) {
  const target = identifyTrend(raw);
  if (!target || !raw.grades || typeof raw.grades !== "object" || Array.isArray(raw.grades) ||
      Object.keys(raw.grades).length > 160 || typeof raw.method !== "string" ||
      !raw.method.startsWith("median of verified sales in the shortest window holding three or more")) return null;
  const end = new Date(now).toISOString().slice(0,10), series = {};
  for (const [label, values] of Object.entries(raw.grades)) {
    if (!validTrendLabel(label) || !Array.isArray(values) || !values.length || values.length > 4000) continue;
    const rows = values.map(p => normalizePoint(p, target.released, end)).filter(Boolean);
    if (rows.length && rows.every(([day],i) => i === 0 || day > rows[i-1][0])) series[label] = rows;
  }
  if (!Object.keys(series).length) return null;
  const body = { id:raw.pokeinvest_id, key:target.key, series };
  return JSON.stringify(body).length <= 512_000 ? {target, body} : null;
}

export const daySeriesKey = key => key.replace(/^market-trends:v1:/,"market-days:v11:");

export function trendProjection(target, body, track, days = null) {
  if (!target || !validTrendLabel(track)) return null;
  // Later completed sales can give a lone historical auction a second
  // date. Only expose this grade, never synthesize an estimate or claim
  // an index hit. A preview must still permit a subsequent index lookup.
  const historical = archiveDays[target.key];
  const archived = historical && historical.sku === target.sku && target.product &&
    target.key === variantKey(target.product,target.variant) && historical.tracks[track];
  const entry = comparisons[target.key];
  const comparison = entry && entry.sku === target.sku && target.product?.language === "en" &&
    target.key === variantKey(target.product,target.variant) && entry.tracks[track];
  const extra = comparison && earlierStatistics(comparison.days,[],Date.now(),target.released).length
    ? {comparison} : archived && earlierStatistics(archived,[],Date.now(),target.released).length ? {archived} : {};
  // Unlike a recent supplement, the original monthly auctions can extend
  // a printing even when a current daily series already exists.
  const record = auctions[target.key];
  const rows = record?.tracks[track];
  const early = rows && target.product?.language === "en" && record.sku === target.sku &&
    target.key === variantKey(target.product,target.variant) && earlySaleDays(rows,Date.now(),target.released).length
    ? { early:{ alias:record.alias, sku:record.sku, release:target.released, track, rows } } : {};
  // claim_provider_cache inserts {} on the first miss. A lease or quota
  // refusal can leave that placeholder behind even with no provider data.
  const empty = body == null || typeof body === "object" && !Array.isArray(body) && !Object.keys(body).length;
  if (empty && (extra.comparison || extra.archived || early.early)) return {
    product:target.product, variant:target.variant, track, currency:"USD",
    points:[], available:[], starts:[], stale:true, ...extra, ...early,
  };
  if (!body || body.key !== target.key || !SOURCE_ID.test(body.id) || !body.series) return null;
  const available = Object.keys(body.series).filter(label => validTrendLabel(label) && body.series[label]?.length);
  if (!available.length) return null;
  const archive = days?.key === daySeriesKey(target.key) && days.id === body.id ? days : null;
  const now = Date.now();
  let daily, older;
  const starts = available.map(label => {
    const candidates = [body.series[label][0][0]];
    const rows = archive?.series?.[label];
    const current = dailyStatistics(rows, now, target.released);
    if (current.length) {
      if (track === label) daily = rows;
      candidates.push(rows[0][0]);
    }
    const earlier = archive?.older?.[label];
    if (earlierStatistics(earlier,current,now,target.released).length) {
      if (track === label) older = earlier;
      candidates.push(earlier[0][0]);
    }
    return candidates.sort()[0];
  });
  return { product:target.product, variant:target.variant, track, currency:"USD",
    ...(daily ? {daily} : {}), ...(older ? {older} : {}), ...(!daily && !older ? extra : {}), ...early, available, starts,
    points:available.includes(track) ? body.series[track] : [],
    credit:"Prices by PokeInvest", source:"https://www.pokeinvest.io" };
}

// A closed, versioned set of previously reviewed eBay history summaries.
// Expose availability on the public index, never the stored series. A
// matching server-side printing and an authenticated request are required.
const calendars = new Set([
  "english/base-set/2/unlimited-holo",
  "english/neo-discovery/1/first-edition-holo", "english/neo-discovery/1/unlimited-holo",
  "english/ex-dragon-frontiers/8/holo", "english/ex-dragon-frontiers/8/reverse-holo",
  "english/mega-evolution-base-set/140/holo", "english/scarlet-violet-151/181/holo",
  "japanese/intense-fight-in-the-destroyed-sky/092/first-edition-holo",
  "japanese/intense-fight-in-the-destroyed-sky/092/unlimited-holo",
  // Retained condition and grade-specific results for modern English holos.
  "english/obsidian-flames/223/holo",
  "english/scarlet-violet-151/151/holo", "english/scarlet-violet-151/193/holo",
  "english/scarlet-violet-151/198/holo", "english/scarlet-violet-151/199/holo",
  "english/scarlet-violet-151/200/holo", "english/surging-sparks/238/holo",
  "english/paldean-fates/232/holo", "english/silver-tempest/186/holo",
  "english/fusion-strike/270/holo", "english/fusion-strike/271/holo",
  "english/chilling-reign/201/holo", "english/lost-origin/186/holo",
  "english/paldea-evolved/203/holo",
]);

export function storedKey(target) {
  const path = target?.key?.replace(/^market-trends:v1:/,"");
  return calendars.has(path) ? "stored-sale-days:v7:" + path : null;
}

export function storedProjection(target, body, track, now = Date.now()) {
  const key = storedKey(target);
  if (!key || body?.key !== key || body.through !== "2026-11-30" || !body.series ||
      !validTrendLabel(track) || !Number.isFinite(now)) return null;
  const until = Math.min(now,Date.parse(body.through));
  const starts = {};
  for (const [label,rows] of Object.entries(body.series)) {
    if (!validTrendLabel(label) || !dailyStatistics(rows,until,target.released,"2021-01-01").length)
      return null;
    starts[label] = rows[0][0];
  }
  if (!Object.keys(starts).length) return null;
  return {product:target.product,variant:target.variant,track,currency:"USD",
    starts, days:body.series[track] || [], through:body.through};
}
