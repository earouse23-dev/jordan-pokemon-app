// Offline projection of previously retained eBay records. Prior snapshots are
// required for correction and listing conflict checks. No provider requests.
// Keep all inputs and the result outside the checkout and public assets.
import {createHash} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {resolve,sep} from "node:path";
import {pathToFileURL} from "node:url";
import {storedKey,trendTarget} from "../lib/trend-source.js";
import {saleMatchesLookup} from "../lib/providers/pkmnprices.js";
import {confirmedGrade,matches} from "./build-sale-days.mjs";
import {readSavedSales,savedProduct} from "./read-saved-sales.mjs";

// Only complete, independently reviewed provider product mappings. The SKU
// supplies the card identity. Seller and provider must still agree on all
// value-bearing details, including the printing and, for slabs, the label.
const products = new Map([
  ["12933",["t42360","english/base-set/2"]],
  ["22719",["t85316","english/neo-discovery/1"]],
  ["23684",["t87781","english/ex-dragon-frontiers/8"]],
  ["40000",["t608118","japanese/intense-fight-in-the-destroyed-sky/092"]],
  ["29850",["t654479","english/mega-evolution-base-set/140"]],
  ["30429",["t517020","english/scarlet-violet-151/181"]],
]);
const through = "2026-11-30";
function day(s) {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
}
function listing(url) {
  return typeof url === "string" &&
    /^https:\/\/www\.ebay\.(?:com|it)\/itm\/([1-9]\d{8,13})(?:\?nordt=true&rt=nc)?$/.exec(url)?.[1];
}

function cardTarget(id, s, title) {
  const [sku,path] = products.get(id);
  const first = /\b(?:1st|first)[ -]*(?:ed|edit|edition)\b/i.test(title);
  const unlimited = /\bunlimited\b/i.test(title);
  const shadowless = /\bshadowless\b/i.test(title);
  if (unlimited && (first || shadowless)) return;
  let edition = "unlimited", variant = "Holofoil";
  if (id === "12933") {
    if (s.printing !== variant || !unlimited || /\b(?:fourth|4th|1999[- /]2000|UK)\b/i.test(title)) return;
  } else if (id === "22719" || id === "40000") {
    if (first && s.printing === "1st Edition Holofoil") edition = "first_edition";
    else if (!unlimited || s.printing !== "Unlimited Holofoil") return;
  } else if (id === "23684") {
    if (/\b(?:reverse|rev)\b/i.test(title)) variant = "Reverse Holofoil";
    if (s.printing !== variant || /\b(?:non[- ]?holo|deck)\b/i.test(title)) return;
  } else if (s.printing !== variant) return;
  if (shadowless || first !== (edition === "first_edition")) return;
  const print = edition === "first_edition" ? "first-edition-holo" :
    variant === "Reverse Holofoil" ? "reverse-holo" : "unlimited-holo";
  const target = trendTarget(sku,print);
  if (!target || target.product.set + "/" + target.product.card !== path)
    throw new Error("Review the retained catalog crosswalk");
  return {target,edition,variant};
}

export function classify(id,s,facts,context) {
  const saved = context && savedProduct(context,s);
  if ((context ? !saved : !products.has(id)) || s?.provider !== "pkmnprices" || s.source !== "ebay" ||
      s.attribution !== "exact" || !listing(s.sourceUrl) || !/^[1-9]\d{0,14}$/.test(s.providerSaleId) ||
      s.currency !== "USD" || !day(s.soldAt) || s.soldAt > through || s.soldAt < "2021-01-01" ||
      ![null,"auction","fixed_price","best_offer_accepted"].includes(s.saleType) ||
      typeof s.title !== "string" || !s.title || s.title.length > 500) return;
  const cents = Math.round(s.amount*100);
  if (!Number.isFinite(s.amount) || cents < 1 || cents > 1e10 || Math.abs(cents-s.amount*100) > 1e-5) return;
  let title = s.title.normalize("NFKC").replace(/\s*\[ebay\]\s*$/i,"").trim();
  if (/\b(?:potential|candidate|ready to|looks like|possible|could|crack|damaged|fake|re-?grade|should|would|worthy|chance|contender|or better|no grade|stain|quad|auto|auto[ -]?graph|plus|w\/|autographed|bulk|sealed|booster|set of|binder|miscut|restored|copy|copies|signed|jumbo|duo|x[2-9])\b|\?|[<>]|[0-9]\s*\+/i.test(title)) return;
  const grader = s.gradingCompany;
  const marks = title.match(/\b(?:psa|bgs|beckett|cgc|sgc|ace|tag|gsg|hga|dsg|ksa|ags|gma|csg|bvg|bccg|ars|mgs|pcg|uga|sga)(?=\b|\d)/gi) || [];
  // "PSA 2/102" is a collector number, even if a provider called it PSA 2.
  if (grader ? marks.length !== 1 || marks[0].toUpperCase() !== grader ||
      /\b(?:psa|bgs|cgc|sgc|ace|tag|hga)[ -]*\d+(?:\.\d+)?\s*[/⁄]/i.test(title) :
    marks.length || s.grade != null || s.gradeQualifier != null) return;
  if (s.gradeQualifier && (s.gradeQualifier !== "Pristine" || s.grade !== "10")) return;
  const row = {title,grader,grade:s.gradeQualifier ? s.gradeQualifier+" "+s.grade : s.grade,url:s.sourceUrl};
  if (saved && (/\b(?:(?:1st|first)[ -]*ed(?:it|ition)?|shadowless|reverse|non[- ]?holo|metal)\b/i.test(title) ||
      grader && /\b(?:nm|near mint)\b/i.test(title))) return;
  const pick = saved ? {target:saved,edition:context.edition,variant:context.variant} : cardTarget(id,s,title);
  if (!pick) return;
  const {target,edition,variant} = pick, p=target.product;
  const label = confirmedGrade(row,p.number);
  if (!label) return;
  const lookup = {name:p.names.at(-1),number:p.number,set:p.sets.at(-1),edition,variant,
    language:p.language,grader,grade:s.grade,gradeQualifier:s.gradeQualifier || "",promoType:"none"};
  if (s.soldAt < target.released || !saleMatchesLookup(s,lookup)) return;
  // The reverse finish and the edition were checked above against the
  // original listing. Reuse the same card-name and collector-number checks.
  const reverse = variant === "Reverse Holofoil";
  const identity = reverse ? {...target,variant:"holo"} : target;
  if (reverse) row.title = title.replace(/\b(?:reverse|rev\.?)\s*(?:holo(?:foil)?|foil)?\b/ig,"Holo");
  if (!matches(identity,row,label,facts[p.set])) return;
  return {key:target.key,label,date:s.soldAt,cents};
}

function median(values) {
  const sorted = [...values].sort((a,b)=>a-b);
  return Math.round((sorted[(sorted.length-1)>>1]+sorted[sorted.length>>1])/2);
}

// The high and low of a thin series can both be valid. Only quarantine
// isolated extremes against four or more peers on the same printing and tier.
function extreme(row,rows) {
  const window = 90*86400000;
  const around = rows.filter(other => row !== other &&
    Math.abs(Date.parse(other.date)-Date.parse(row.date))<=window);
  if (around.length < 4) return false;
  const central = median(around.map(r=>r.cents));
  return row.cents > central * 2.5 || row.cents * 2.5 < central;
}

export function projectStored({broad,tier,pages,facts,archive=[]}) {
  const labels = new Map(), blocked = new Set(), listings = new Set(), ids = new Set();
  const counts = {};
  function count(reason) {counts[reason]=(counts[reason]||0)+1;}
  function corrections(snapshot) {
    for (const x of snapshot.correctedSaleIds || []) blocked.add("id:"+x);
    for (const x of snapshot.correctedListingIds || []) blocked.add("item:"+x);
  }
  for (const {brief} of tier) {
    corrections(brief);
    for (const [id,url] of brief.sales || []) {
      blocked.add("id:"+id);
      if (listing(url)) blocked.add("item:"+listing(url));
    }
  }
  // Some sources assign the calendar date in a different time zone. Block
  // every matching eBay listing, including rejected and corrected ones.
  for (const page of pages) {
    if (!Array.isArray(page.sales) || page.count !== page.sales.length) throw new Error("Incomplete comparison");
    for (const row of page.sales) if (row.platform === "eBay") {
      const item = /\/itm\/(?:[^/?]+\/)?([1-9]\d{8,13})(?=\/|\?|$)/.exec(row.url)?.[1];
      if (item) blocked.add("item:"+item);
    }
  }
  const checked = new Set();
  for (const {snapshot} of broad) {
    corrections(snapshot);
    for (const s of snapshot.sales) {
      const item = "item:"+listing(s.sourceUrl), id = "id:"+s.providerSaleId;
      if (listings.has(item)) blocked.add(item);
      if (ids.has(id)) blocked.add(id);
      listings.add(item);
      ids.add(id);
    }
  }
  function keep(row) {
    if (!row) {count("insufficient");return;}
    const key=storedKey(row);
    if (!key) throw new Error("Printing outside the reviewed stored calendar");
    if (!labels.has(key)) labels.set(key,new Map());
    const tracks=labels.get(key);
    if (!tracks.has(row.label)) tracks.set(row.label,[]);
    tracks.get(row.label).push(row);
  }
  for (const {snapshot} of broad) {
    const id=snapshot.cardId;
    if (!products.has(id)) {count("unsupported");continue;}
    if (checked.has(id) || snapshot.allGrades!==true || snapshot.hasMore!==false ||
        snapshot.initialized!==true || !day(snapshot.checkedDay) || snapshot.checkedDay<=through ||
        !Array.isArray(snapshot.correctedSaleIds) || !Array.isArray(snapshot.correctedListingIds))
      throw new Error("Unreviewed archive");
    checked.add(id);
    for (const s of snapshot.sales) {
      if (blocked.has("item:"+listing(s.sourceUrl)) || blocked.has("id:"+s.providerSaleId)) {
        count("heldOrSeen"); continue;
      }
      keep(classify(id,s,facts));
    }
  }
  // Prefer the earlier full comparison. Even rejected rows and withdrawals
  // must block the same listing in the local ledger. Do not count a repeated
  // slab serial as a new sale without independent evidence of a transfer.
  const seen = new Set();
  const entries = archive.map(({context,sale}) => {
    const keys=["item:"+listing(sale.sourceUrl),"id:"+sale.providerSaleId];
    if (sale.gradingCompany) {
      const serials = String(sale.title).match(/\b[1-9]\d{6,9}\b/g) || [];
      for (const serial of new Set(serials)) keys.push("serial:"+sale.gradingCompany+":"+serial);
    }
    for (const key of keys) {
      if (seen.has(key)) blocked.add(key);
      seen.add(key);
    }
    return {context,sale,keys};
  });
  for (const {context,sale,keys} of entries) {
    if (!context || keys.some(k=>blocked.has(k) || listings.has(k) || ids.has(k))) {
      count("localHeldOrSeen");continue;
    }
    keep(classify(null,sale,facts,context));
  }
  const output = [];
  for (const [key,tracks] of [...labels].sort()) {
    const series={};
    for (const [label,rows] of [...tracks].sort()) {
      const days=new Map();
      for (const r of rows) {
        if (extreme(r,rows)) {count("extreme");continue;}
        if (!days.has(r.date)) days.set(r.date,[]);
        days.get(r.date).push(r.cents);
        count(label==="RAW"?"raw":"graded");
      }
      if (days.size) series[label]=[...days].sort().map(([d,v])=>[d,median(v),v.length]);
    }
    if (Object.keys(series).length) output.push({key,through,series});
  }
  return {output,counts};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [b,t,p,f,out,ledger]=process.argv.slice(2);
  if (!out || process.argv.length>8 || process.argv.slice(2).some(path=>resolve(path).startsWith(process.cwd()+sep)))
    throw new Error("Keep input and output in private storage");
  const read=async path=>JSON.parse(await readFile(path,"utf8"));
  const metadata=await readFile(f);
  if (createHash("sha256").update(metadata).digest("hex")!=="c8865a6ecafa2b81334ccea8b174673767ff86266a72fc3a7216749a0a00a7d6")
    throw new Error("Unreviewed catalog");
  // Every marketplace page participates in the cross-source listing check.
  // A partial or different replay can turn a duplicate into another date.
  const evidence=await readFile(p);
  if (createHash("sha256").update(evidence).digest("hex")!=="d170f694dd0c3c6768e61889fad66e2bb3f4f44b5c74931f7f7be92cfea952af")
    throw new Error("Unreviewed daily sources");
  const broad=await read(b),tier=await read(t),pages=JSON.parse(evidence);
  if (broad.length!==12 || tier.length!==38 || pages.length!==995 ||
      broad.reduce((n,r)=>n+r.snapshot.sales.length,0)!==4884 ||
      tier.reduce((n,r)=>n+(r.brief.sales?.length||0),0)!==1280)
    throw new Error("Review source coverage");
  const archive=ledger ? await readSavedSales(ledger) : [];
  const {output,counts}=projectStored({broad,tier,pages,facts:JSON.parse(metadata),archive});
  await writeFile(out,JSON.stringify(output),{mode:0o600,flag:"wx"});
  console.log(counts,output.length);
}
