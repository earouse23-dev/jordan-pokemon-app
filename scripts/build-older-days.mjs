// Private replay only. There is deliberately no provider client or scheduled
// fetch. The pinned review includes completed US pages, an exclusion index of
// previously seen listings, exact catalog identities and prior chart starts.
import {gunzipSync} from "node:zlib";
import {createHash} from "node:crypto";
import {readFile, writeFile} from "node:fs/promises";
import {dirname, resolve, sep} from "node:path";
import {pathToFileURL} from "node:url";
import {confirmedGrade, matches} from "./build-sale-days.mjs";
import {identifyTrend, daySeriesKey, trendTarget} from "../lib/trend-source.js";

const DAY = 86_400_000;
const normalize = value => value.normalize("NFKD").toLowerCase().replace(/\p{Mark}/gu,"").replace(/[^a-z0-9]/g,"");
const unsafe = /\.{3}|…|\b(?:fake|custom|edit|replica|reprint|proxy|orica|bundle|playmat|jumbo|autographed?|signature|signed|altered|gold plated|lot|code|crack(?:ed)?|booster|sealed|wants?|offers?|reads?|printing line|flaw|sleeve|damaged|oc|miscut|label error|crease|repack|qualifier|cut|misprint|error|heavy play|HP|heavily played|collection box|two cards)\b|\b\d+\s*(?:pcs?|cards)\b|(?:^|\s)x\d+\b|\b[2-9]x\b|[?？]|\bP[.\s-]+S[.\s-]+A\b|\s\+\s/i;

function slabIdentity(title) {
  const issuers = [...title.matchAll(/\b(PSA|SGC|BGS|CGC|TAG|HGA|ACE|BECKETT)(?=$|[^a-z])/gi)];
  if (issuers.length > 1) return;
  if (!issuers.length) {
    if (/\b(?:b[vcs]g|cert|acegrading|CCG|csg|PCG|B[LGS]S|graded?|grading|slab|ready|s[aeg]c|GMA|PCA|AGS|dot|company|pristine|mint[ -]?10|gem|certified|B[e3]ckett|authenticated)\b|(?:^|\s)\d(?:[.,]5|\s*½)\b/i.test(title)) return;
    return {grade:null, grader:null};
  }
  const [mark] = issuers;
  const grader = mark[1].toUpperCase().replace("BECKETT","BGS");
  const suffix = title.slice(mark.index + mark[1].length);
  const number = suffix.match(/^[\s:-]*(?:(?:grading|grade|mint|near|gem|gemmt|gemmint|mt|nm|pristine|black|label|vg|ex|pr|good|nmmt|exmt|vgex)[ -]+)*(10|[1-9](?:\.5)?)(?![\d.]|[.,]\d|[a-z]|\s*\/)/i)?.[1];
  if (!number) return;
  const prefix = /\bpristine\b/i.test(title) ? "Pristine " : /\bblack label\b/i.test(title) ? "Black Label " : "";
  return {grade:prefix + number, grader};
}

// Collector numbers can be grades. Demand the printed fraction or a
// separate number beside an explicit set, then run the existing full
// issuer, label, edition, language and canonical card checks.
function dictionary(targets) {
  return targets.map(raw => cardPattern(identifyTrend(raw),raw.pokeinvest_id));
}

function cardPattern(t, id) {
  if (!t || !/^[a-z0-9]+(?:\/[a-z0-9]+)?$/i.test(t.product.number)) throw new Error("Unreviewed product");
  const [n, total] = t.product.number.split("/");
  const num = "\\b0*" + n.replace(/^0+/,"") + "\\b";
  return {id, t, names:t.product.names.map(normalize), sets:t.product.sets.map(normalize),
    full:total && new RegExp(num + "\\s*[/⁄]\\s*" + total + "\\b","i"),
    number:new RegExp(num,"i")};
}

function identify(sale, date, cards, facts) {
  const title = sale.title.normalize("NFKC").trim();
  if (!title || title.length > 220 || unsafe.test(title)) return;
  const slab = slabIdentity(title);
  if (!slab) return;
  const text = normalize(title), row = {...slab, title, platform:"eBay", url:sale.url};
  const withoutGrade = title.replace(/\b(?:PSA|SGC|BGS|CGC|TAG|HGA|ACE|BECKETT)[\s:-]*(?:(?:grade|gem|mt|mint|pristine|black|label|nm)[ -]+)*\d+(?:\.5)?(?![\d/])/gi," ");
  let found;
  for (const {id,t,names,sets,number,full} of cards) {
    if (t.released > date || !names.some(v => v.length >= 3 && text.includes(v))) continue;
    if (!full?.test(title) && !(sets.some(n => n.length >= 4 && text.includes(n)) && number.test(withoutGrade))) continue;
    const label = confirmedGrade(row,t.product.number);
    if (!label || !facts[t.product.set] || !matches(t,row,label,facts[t.product.set])) continue;
    if (found) return;
    found = {key:t.key,id,label};
  }
  return found;
}

function uniqueItems(files, excluded, counts) {
  const items = new Map(), conflicts = new Set();
  for (const {params:p,j} of files) {
    if (p.completed !== "only" || p.best_offer !== 1 || p.item_price !== 1 || p.site !== "US" ||
        j.ok !== true || j.site !== p.site || j.source !== "ebay" || j.item_price_info?.applied !== true ||
        j.query !== p.q || j.page !== p.page || j.count !== j.items.length ||
        j.window.start < p.start || j.window.end > p.end || p.start < "2023-12-22" || p.end > "2024-06-01")
      throw new Error("Unexpected completed-sales source");
    for (const s of j.items) {
      const id = s.item_id, date = s.last_sold?.slice(0,10);
      if (typeof id !== "string" || !/^[1-9]\d{11}$/.test(id) ||
          s.url !== "https://www.ebay.com/itm/" + id + "?nordt=true" ||
          date < j.window.start || date > j.window.end) { conflicts.add(id); continue; }
      if (excluded.has(id)) { counts.seen++; continue; }
      const prior = items.get(id);
      if (prior) {
        counts.repeats++;
        if (["title","price","format","last_sold","completed","best_offer","us_sale"].some(k=>s[k]!==prior[k]) ||
            ["units_sold","total_sales"].some(k=>s[k]!=null && prior[k]!=null && s[k]!==prior[k])) conflicts.add(id);
        if (prior.units_sold != null) continue;
      }
      items.set(id,s);
    }
  }
  counts.conflicts = conflicts.size;
  for (const id of conflicts) items.delete(id);
  return items.values();
}

function amountInCents(s) {
  if (s.completed !== true || s.us_sale !== true || !["AUCTION","FIXED_PRICE"].includes(s.format) ||
      s.units_sold !== 1 || s.total_sales !== s.price || s.best_offer !== false || !Number.isFinite(s.price) ||
      s.price < 1 || s.price > 100000 || Math.abs(s.price*100-Math.round(s.price*100)) > .00001 ||
      typeof s.title !== "string" || !/^202[34]-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s.last_sold) ||
      !Number.isFinite(Date.parse(s.last_sold)) || new Date(s.last_sold).toISOString().slice(0,19) !== s.last_sold.slice(0,19)) return;
  return Math.round(s.price*100);
}

function median(values) {
  const n = values.sort((a,b)=>a-b).length;
  return Math.round((values[(n-1)>>1] + values[n>>1])/2);
}

function extreme(entry, entries) {
  const peers = entries.filter(e=>e !== entry && Math.abs(Date.parse(e.date)-Date.parse(entry.date)) <= 90*DAY);
  if (peers.length < 4) return false;
  const mid = median(peers.map(e=>e.cents));
  return entry.cents > mid*1.9 || entry.cents*1.9 < mid;
}

export function olderDays({files,blocked,targets,facts,prior}, calendars, curves) {
  const counts = {seen:0,repeats:0,conflicts:0,amount:0,identity:0,unsupported:0,later:0,extreme:0,isolated:0,tracks:0,dates:0,sales:0};
  const cards = dictionary(targets);
  const rows = new Map(calendars.map(r=>[r.key,{...r}]));
  const active = new Map(curves.map(c=>[c.key,c]));
  const starts = new Map(prior.map(([key,label,date])=>[key+" "+label,date]));
  const groups = new Map();
  for (const sale of uniqueItems(files,new Set(blocked),counts)) {
    const cents = amountInCents(sale);
    if (!cents) { counts.amount++; continue; }
    const date = sale.last_sold.slice(0,10);
    const hit = identify(sale,date,cards,facts);
    if (!hit) { counts.identity++; continue; }
    const {key,id,label} = hit, row = rows.get(daySeriesKey(key)), market = active.get(key);
    if (row?.id !== id || market?.id !== id || !market.series[label]?.length) { counts.unsupported++; continue; }
    const track = key+" "+label;
    const first = [starts.get(track),row.series[label]?.[0]?.[0]].filter(Boolean).sort()[0];
    if (first && Date.parse(first) - Date.parse(date) < 45*DAY) { counts.later++; continue; }
    if (!groups.has(track)) groups.set(track,{first,row,label,entries:[]});
    groups.get(track).entries.push({date,cents});
  }
  for (const {first,row,label,entries} of groups.values()) {
    const byDay = new Map();
    for (const entry of entries) {
      const {date,cents} = entry;
      if (extreme(entry,entries)) { counts.extreme++; continue; }
      if (!byDay.has(date)) byDay.set(date,[]);
      byDay.get(date).push(cents);
    }
    if (!byDay.size || !first && byDay.size < 2) { counts.isolated+=byDay.size; continue; }
    const points = [...byDay].sort(([a],[b])=>a.localeCompare(b)).map(([d,v])=>[d,median(v),v.length]);
    (row.older ??= {})[label] = points;
    counts.tracks++;
    counts.dates += points.length;
    counts.sales += points.reduce((n,p)=>n+p[2],0);
  }
  return {output:[...rows.values()],counts};
}

// Separate from the rolling index. Some historical auctions have a
// verified product, but no matching estimate series. Reuse the completed
// sales checks and require a multi-year gap from the last known auction.
export function studyComparisons({files,blocked,targets,facts}, study, catalog, photos = {}) {
  const cards = dictionary(targets);
  const indexed = new Set(cards.map(c=>c.t.key));
  const byKey = new Map();
  for (const [alias,variants] of Object.entries(study)) {
    for (const [variant,record] of Object.entries(variants)) {
      const t = trendTarget("t"+record.sku,variant);
      if (!t || t.variant !== variant || t.sku !== record.sku || t.product.language !== "en" ||
          byKey.has(t.key)) throw new Error("Unresolved study product " + alias);
      if (indexed.has(t.key)) continue;
      byKey.set(t.key,record);
      cards.push(cardPattern(t,alias));
    }
  }
  const checked = {...catalog,...facts};
  const groups = new Map(), counts = {seen:0,repeats:0};
  const reviewedIds = new Set(), certs = new Set();
  for (const sale of uniqueItems(files,new Set(blocked),counts)) {
    const cents = amountInCents(sale);
    if (!cents) continue;
    const date = sale.last_sold.slice(0,10);
    const photo = photos[sale.item_id];
    let hit = identify(sale,date,cards,checked);
    if (photo) {
      // The frozen listing supplies the price and time. A pinned photo can
      // resolve a missing number, but cannot override a conflicting match.
      const label = identify({...sale,title:photo.transcript},date,cards,checked);
      const slab = slabIdentity(sale.title);
      const product = label && cards.find(c=>c.t.key===label.key);
      const printed = sale.title.match(/(?:#\s*)?\b\d+\s*[/⁄]\s*\d+\b/g) || [];
      if (unsafe.test(sale.title) || !product || !slab || slab.grader !== "PSA" || label.label !== "PSA "+slab.grade ||
          !product.names.some(n=>n.length>=3 && normalize(sale.title).includes(n)) ||
          printed.some(n=>!product.full?.test(n)) ||
          /\b1st edition\b/i.test(sale.title) !== /\b1st edition\b/i.test(photo.transcript) ||
          (hit && (hit.key !== label.key || hit.label !== label.label)) ||
          byKey.get(label.key)?.sku !== photo.sku || typeof photo.cert !== "string" || !/^[1-9]\d{7}$/.test(photo.cert) ||
          certs.has(photo.cert)) throw new Error("Conflicting study photo");
      certs.add(photo.cert);
      hit = label;
    }
    if (!hit || hit.label === "RAW") continue;
    const {key,label} = hit;
    const card = byKey.get(key);
    const last = card?.days[label]?.at(-1)?.[0];
    if (!last || Date.parse(date)-Date.parse(last) < 3*365*DAY) continue;
    const group = key+" "+label+" "+date;
    if (!groups.has(group)) groups.set(group,{key,label,date,card,last,times:new Set(),values:[],verified:0});
    const g = groups.get(group);
    g.times.add(sale.last_sold);
    if (photo) {
      g.verified++;
      reviewedIds.add(sale.item_id);
    }
    g.values.push(cents);
  }
  if (reviewedIds.size !== Object.keys(photos).length) throw new Error("Missing reviewed listing");
  const result = {};
  for (const [,g] of [...groups].sort(([a],[b])=>a.localeCompare(b))) {
    const {key,label,date,card,last,times,values,verified} = g;
    // Simultaneous closings need a different photographed slab for every sale.
    if (times.size !== values.length && verified !== values.length) continue;
    const item = result[key] ??= {sku:card.sku,tracks:{}};
    const track = item.tracks[label] ??= {last,days:[]};
    track.days.push([date,median(values),values.length]);
  }
  return result;
}

// An estimate provider's roster covers only a fraction of the cards named
// in completed listings. Search the existing printing index independently.
// The number narrows the search. It is never sufficient for a match.
function catalogPatterns(targets, facts, index, products) {
  const cards = dictionary(targets);
  const indexed = new Set(cards.map(c=>c.t.key));
  const byNumber = new Map(), catalog = new Map(), blocks = new Map();
  const decode = data => JSON.parse(gunzipSync(Buffer.from(data,"base64"),{maxOutputLength:1048576}));
  for (const [set, data] of Object.entries(index)) {
    if (!Object.hasOwn(facts,set) || !/^(english|japanese)\//.test(set) ||
        /promos|world-championships-deck|deck-kit|starter-deck|battle-academy/.test(set)) continue;
    const [released, rows] = decode(data);
    if (released > "2024-06-01") continue;
    for (const [card,[,variants]] of Object.entries(rows)) {
      for (const [variant,ids] of Object.entries(variants)) {
        if (!/^(?:(?:unlimited|first-edition|shadowless)-)?(?:non-holo|holo|reverse-holo)$/.test(variant)) continue;
        const key = "market-trends:v1:" + set + "/" + card + "/" + variant;
        if (indexed.has(key)) continue;
        for (const sku of ids.map(String)) {
          const block = "t" + Math.floor(+sku/1024);
          if (!Object.hasOwn(products.blocks,block)) continue;
          if (!blocks.has(block)) blocks.set(block,decode(products.blocks[block]));
          const [pack,serial,language,number,names,sets,finish] = blocks.get(block)[sku] ?? [];
          if (pack !== set || serial !== card || (finish && finish !== variant) ||
              typeof number !== "string" || !/^[a-z0-9]+(?:\/[a-z0-9]+)?$/i.test(number)) continue;
          const product = {set,card,language,number,names,sets,variant:finish};
          const t = {key,sku,product,released,variant};
          cards.push(cardPattern(t,sku));
          catalog.set(key,{t,alternate:Object.keys(variants).some(v=>v.endsWith("reverse-holo"))});
          break;
        }
      }
    }
  }
  const serial = value => value.toLowerCase().replace(/^0+(?=\d)/,"");
  for (const card of cards) {
    const number = serial(card.t.product.number.split("/")[0]);
    if (!byNumber.has(number)) byNumber.set(number,[]);
    byNumber.get(number).push(card);
  }
  function candidates(title) {
    const candidates = new Set();
    for (const value of title.normalize("NFKC").match(/\b[a-z]*[0-9]+[a-z]*\b/gi) || []) {
      for (const c of byNumber.get(serial(value)) || []) candidates.add(c);
    }
    return candidates;
  }
  return {catalog,candidates};
}

// Charts only. Keep prior matches as ambiguity checks, but never publish
// a previous track again. A lone date remains a single observation.
export function catalogDays({files,blocked,targets,facts,prior}, extra, index, products, comparisons) {
  const checked = {...extra,...facts};
  const {catalog,candidates} = catalogPatterns(targets,checked,index,products);
  const groups = new Map(), counts = {seen:0,repeats:0};
  const known = new Set(prior.map(([key,label])=>key+" "+label));
  for (const sale of uniqueItems(files,new Set(blocked),counts)) {
    const cents = amountInCents(sale);
    if (!cents) continue;
    const date = sale.last_sold.slice(0,10);
    const hit = identify(sale,date,candidates(sale.title),checked);
    if (!hit || !catalog.has(hit.key) || comparisons[hit.key]?.tracks[hit.label]) continue;
    const {key,label} = hit, track = key+" "+label;
    const {t,alternate} = catalog.get(key);
    const title = sale.title.normalize("NFKC");
    // Base Set Machamp carries a first-edition stamp on both print runs.
    if (known.has(track) || (t.product.set === "english/base-set" && t.product.card === "8") ||
        /\b(?:mirror|galaxy|cosmos?|holo bleed|parallel|jumbo|oversized)\b/i.test(title) ||
        alternate && !/\b(?:holo(?:foil|graphic)?|foil)\b/i.test(title)) continue;
    if (!groups.has(track)) groups.set(track,{t,label,entries:[]});
    groups.get(track).entries.push({date,cents,time:sale.last_sold,title:normalize(title)});
  }
  const result = {};
  for (const [,group] of [...groups].sort(([a],[b])=>a.localeCompare(b))) {
    const {t,label,entries} = group;
    const target = trendTarget("t"+t.sku,t.variant);
    if (target?.key !== t.key || target.sku !== t.sku || target.released !== t.released ||
        JSON.stringify(target.product) !== JSON.stringify(t.product)) throw new Error("Unresolved product " + t.key);
    const days = [];
    for (const date of [...new Set(entries.map(e=>e.date))].sort()) {
      const rows = entries.filter(e=>e.date === date);
      if (new Set(rows.map(e=>e.time)).size !== rows.length ||
          new Set(rows.map(e=>e.title+" "+e.cents)).size !== rows.length) continue;
      const values = rows.filter(e=>!extreme(e,entries)).map(e=>e.cents);
      if (values.length) days.push([date,median(values),values.length]);
    }
    if (days.length) (result[t.key] ??= {sku:t.sku,tracks:{}}).tracks[label] = days;
  }
  return result;
}

async function reviewed(path, expected) {
  const data = await readFile(path);
  const bytes = typeof path === "string" && path.endsWith(".gz") ? gunzipSync(data,{maxOutputLength:64000000}) : data;
  if (createHash("sha256").update(bytes).digest("hex") !== expected) throw new Error("Unreviewed source");
  return JSON.parse(bytes);
}

async function checkedPhotos(path) {
  const photos = await reviewed(path,"2e0fc8e75db902f43f285e761f76c85cbebd79d29134f7eefbe7911aa7dbc259");
  for (const [id,photo] of Object.entries(photos)) {
    const bytes = await readFile(resolve(dirname(path),id+".jpg"));
    if (createHash("sha256").update(bytes).digest("hex") !== photo.sha256)
      throw new Error("Unreviewed study photo");
  }
  return photos;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const studyMode = process.argv[2] === "--study";
  const catalogMode = process.argv[2] === "--catalog";
  const args = process.argv.slice(studyMode || catalogMode ? 3 : 2);
  if (!(args.length === 4 || studyMode && args.length === 5) ||
      args.some(p=>resolve(p).startsWith(resolve(".")+sep))) throw new Error("Use private paths outside the checkout");
  const source = await reviewed(args[0],"a0ba90105df8e6fe5ac0b666a98b33cfac2fd9798b51d0fce6b07fc61c1fc969");
  if (studyMode || catalogMode) {
    const facts = await reviewed(args[2],"c8865a6ecafa2b81334ccea8b174673767ff86266a72fc3a7216749a0a00a7d6");
    let results;
    if (catalogMode) {
      const index = await reviewed(new URL("../lib/trend-index.json",import.meta.url),"0c0c93821dfcfd6e1ba5913d8260f834e7b657d5d6c1b09991c60af30606d1b6");
      const products = await reviewed(new URL("../lib/cardcorpus-index.json",import.meta.url),"42b4b3fe291ce423560a4df6c74afc29687e0faef92e9f2bcb549764bc8c3316");
      const comparisons = await reviewed(args[1],"d0764c35d79af3db1452ebeb258d862e80a5f9bd1dba4ad5d3b8373993bfc972");
      results = catalogDays(source,facts,index,products,comparisons);
    } else {
      const study = await reviewed(args[1],"9316da388fedcc1bf4a40d14f4f9627fdfa379582d19b0724807979d8a52b560");
      results = studyComparisons(source,study,facts,args[4] ? await checkedPhotos(args[4]) : {});
    }
    const lines = Object.entries(results).map(([key,value])=>"  "+JSON.stringify(key)+":"+JSON.stringify(value));
    await writeFile(args[3],"{\n"+lines.join(",\n")+"\n}\n",{flag:"wx",mode:0o600});
  } else {
    const calendars = await reviewed(args[1],"ff7f3067545eff99c64d1bdc3360a64289cc0ad04b86eaaf2dbc25c0c8863c51");
    const curves = await reviewed(args[2],"23ac97213ee64ed9f460918f818c14adbaffe98ca48dfe9efe761bb24388b5c1");
    const {output,counts} = olderDays(source,calendars,curves);
    await writeFile(args[3],JSON.stringify(output),{flag:"wx",mode:0o600});
    console.log(counts);
  }
}
