// Offline only. Source input and rejected transactions stay private. Output
// is one daily statistic per exact printing + grade, never a sale export.
import {createHash} from "node:crypto";
import {resolve, sep} from "node:path";
import {readFile, writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {daySeriesKey, identifyTrend} from "../lib/trend-source.js";
import {validTrendLabel} from "../lib/market-sales.js";
import {saleMatchesCanonicalIdentity, saleMatchesLookup} from "../lib/providers/pkmnprices.js";

const day = 86_400_000;
const validDate = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
function cents(value) {
  if (!Number.isFinite(value) || value <= 0 || value > 1e8) return null;
  const scaled = value * 100;
  return Math.abs(scaled - Math.round(scaled)) < .00001 ? Math.round(scaled) : null;
}

function listingId(row) {
  if (typeof row.url !== "string" || row.url.length > 1600 || !URL.canParse(row.url)) return null;
  const {protocol, hostname, port, username, password, pathname} = new URL(row.url);
  if (protocol !== "https:" || port || username || password) return null;
  switch (row.platform) {
    case "eBay":
      if (["marketplace","best_offer"].includes(row.sale_type) && /^www\.ebay\.(?:com|ca|co\.uk|com\.au)$/.test(hostname))
        return /^\/itm\/(?:[^/]+\/)?([1-9]\d{8,13})\/?$/.exec(pathname)?.[1];
      break;
    case "Heritage":
      if (row.sale_type === "auction" && hostname === "comics.ha.com" && pathname.startsWith("/itm/"))
        return /\/(?:a|p)\/(\d+-\d+)\.s$/.exec(pathname)?.[1];
      break;
    case "Goldin":
      if (row.sale_type === "auction" && hostname === "goldin.co")
        return /^\/item\/([a-z0-9-]{8,})\/?$/.exec(pathname)?.[1];
      break;
    case "Fanatics Collect":
      if (row.sale_type === "auction" && hostname === "www.fanaticscollect.com")
        return /^\/(?:weekly|buy-now)\/([a-f0-9-]{36})\/?$/.exec(pathname)?.[1];
  }
  return null;
}

// A provider's resolved ID is necessary, but check the seller's own title
// too. Multi-card lots, mixed graders and uncertain labels aren't a comp.
export function confirmedGrade(row) {
  const {grader,grade,title} = row;
  if (grader === null && grade === null) {
    return /\b(?:graded|slabs?|slabbed|gem[ -]?(?:mint|mt)|pristine|beckett|authentic(?:ated)?|cert)\b/i.test(title)
      ? null : "RAW";
  }
  const label = grader + " " + grade;
  if (typeof grade !== "string" || !validTrendLabel(label)) return null;
  const n = grade.split(" ").at(-1);
  // A collector number such as "PSA 4/102" cannot establish grade 4.
  const descriptor = grader === "PSA" && n === "6" ? "ex[ -]?mt|" : "";
  const mark = new RegExp(String.raw`\b${grader}[\s-]*(?:(?:${descriptor}graded?|gem[ -]?(?:mt|mint)|mt|mint|pristine|black[ -]?label|nm(?:[ -]?(?:mt|mint))?|vg|ex)[ -]+)?${n.replace(".","\\.")}(?!\d|\.\d|\s*[/⁄／]\s*\d)\b`,"i");
  if (!mark.test(title)) return null;
  if (label.includes("Pristine") !== /\bpristine\b/i.test(title)) return null;
  if (label.includes("Black Label") !== /\bblack[ -]?label\b/i.test(title)) return null;
  if (/^(?:CGC|SGC|TAG) 10$/.test(label) && !/\bgem[ -]?(?:mt|mint)\b/i.test(title)) return null;
  if (label === "BGS 10") return null; // Insufficient label evidence.
  return label;
}

// Drop only descriptors corroborated by the verified catalog or an exact
// alias. Never erase a conflicting set, collector number, year or grade.
function normalizeTitle(value, p, facts, rarity, v, label) {
  let text = value.replace(/\b(?:grail|(?:very|super)\s+clean|see\s+photos?)\b/gi," ");
  // Consignor inventory suffixes with a full, separate collector fraction.
  // Limit this to graded rows with a real set number still in the title.
  if (label !== "RAW" && text.includes(p.number))
    text = text.replace(/\bQ\d{4}-\d{1,3}(?=\s*(?:\d+\/\d+)?\s*$)/gi," ");
  if (p.set === "english/detective-pikachu" && p.card === "10" &&
      /\bdetective pikachu\b/i.test(text) && /(?:#10\b|\b10\/18\b)/.test(text))
    text = text.replace(/\bdet\.?\s+pikachu\b/gi,"Detective Pikachu").replace(/\bbasic\b/gi," ");
  if (p.set === "english/skyridge" && p.card === "146" && /\bskyridge\b/i.test(text))
    text = text.replace(/\b(?:wotc|e[ -]?reader)\b/gi," ");
  if (p.set === "english/evolving-skies" && p.card === "215" && /\bumbreon\s+vmax\b/i.test(text))
    text = text.replace(/\bsingle strike\b/gi," ");
  if (p.set === "english/twilight-masquerade" && p.card === "214" &&
      /\btwm[- ]en\b/i.test(text) && /(?:#214\b|\b214\/167\b)/.test(text))
    text = text.replace(/\btwm[- ]en\b/gi,"Twilight Masquerade English");
  if (p.set === "japanese/eevee-heroes" && p.card === "095" && /\beevee heroes\b/i.test(text))
    text = text.replace(/\b(?:full\s+alt|alt\s+full|full|alt)\s+art\b/gi," ");
  if (v === "holo" && !/\b(?:non|reverse|rev|cosmos|cracked|refractor|shatter)\b/i.test(text))
    text = text.replace(/\b(?:holo[- ]*)?foil\b/gi,"Holo");
  if (label === "RAW") text = text.replace(/\bnm\/m\b/gi,"NM");
  // Preserve both edition anchors. Only the English Base Set First Edition
  // Charizard is known here to also carry the shadowless design.
  if (p.set === "english/base-set" && p.number === "4/102" && v === "first-edition-holo" &&
      /\b(?:first|1st)[ -]*(?:ed|edition)\b/i.test(text) && /\b(?:base set|1999 pok[eé]mon game|4\/102)\b/i.test(text) &&
      !/\b(?:unlimited|base set (?:2|ii)|fourth|4th|2000|uk)\b/i.test(text)) {
    text = text.replace(/\bshadowless\b/gi, " ");
  }
  if (p.set === "english/twilight-masquerade" && /\btwilight\s+masquerade\b/i.test(text))
    text = text.replace(/\btwm\b/gi," ");
  if (p.set === "japanese/eevee-heroes" && /\beevee\s+heroes\b/i.test(text))
    text = text.replace(/\bs6a\b/gi," ");
  if (p.set === "english/skyridge" && p.number === "146/144" && /\bskyridge\b/i.test(text))
    text = text.replace(/\bsecret\b/gi," ");
  if (facts.era === "EX Ruby & Sapphire") text = text.replace(/\bvintage\b/gi," ");
  if (label === "RAW") text = text.replace(/\b(?:ungraded|raw)\b/gi," ");
  text = text.replace(/\bpok[eé]mon company\b/gi,"Pokemon").replace(/\bnintendo\b/gi," ");
  const cardFacts = facts.cards?.[p.card];
  // "HP" alone can mean a heavily played card. Accept a numeric HP or
  // evolution stage only when this exact printing confirms the number.
  if (cardFacts?.name && p.names.some(n => n.toLowerCase() === cardFacts.name.toLowerCase())) {
    if (Number.isSafeInteger(cardFacts.hp) && cardFacts.hp > 0 && cardFacts.hp <= 1000) {
      text = text.replace(new RegExp("\\b" + cardFacts.hp + "\\s*HP\\b","gi")," ");
    }
    if (/^Stage[12]$/.test(cardFacts.stage))
      text = text.replace(new RegExp("\\bstage\\s*" + cardFacts.stage.at(-1) + "\\b","gi")," ");
  }
  text = text.replace(/\bpok[eé]mon\s+(?:trading\s+)?card\s+game\b/gi,"Pokemon");
  if (/\b(?:Secret|Ultra|Hyper) Rare/i.test(rarity) && facts.era === "Sword & Shield")
    text = text.replace(/\b(?:full\s+alt|alternative)\s+art\b|\bfull\s+art\s+alt\b|\balt\s+fa\b/gi," ");
  if (p.set === "english/burning-shadows" && p.card === "150" && rarity === "Rainbow Rare" &&
      /\bburning\s+shadows\b/i.test(text))
    text = text.replace(/\bhyper\s+rare\b/gi," ");
  if (facts.era === "Sun & Moon") text = text.replace(/\bs\s*&\s*m\b/gi," ");
  if (facts.era === "Original Series" || facts.era === "Neo Series" || p.set === "english/skyridge")
    text = text.replace(/\bvtg\b/gi," ");
  if (v.startsWith("unlimited-")) text = text.replace(/\bunlimited\s+edition\b/gi,"Unlimited");
  if (label.startsWith("PSA ") && !/\b(?:CGC|BGS|SGC|TAG|ACE|HGA)\b/i.test(text)) {
    if (label === "PSA 6") text = text.replace(/\bex[ -]mt\b/gi," ");
    if (label === "PSA 8") text = text.replace(/\bnm[ -/]mt\b/gi," ");
  }
  for (const code of facts.codes || []) {
    text = text.replace(new RegExp("\\b" + code.replace(/\d+$/, n => "0*" + Number(n)) + "\\b", "gi"), " ");
  }
  if (facts.era === "Sun & Moon") text = text.replace(/\bsun\s*(?:&|and)?\s*moon\b/gi," ");
  if (facts.era === "Sword & Shield" || facts.era === "ソード&シールド") {
    text = text.replace(/\b(?:sword\s*(?:&|and)?\s*shield|swsh|ssh)\b/gi," ");
    if (/^(?:Secret|Ultra|Hyper) Rare/.test(rarity))
      text = text.replace(/\b(?:alt(?:ernate)?\s+(?:full\s+)?art|full\s+art|fa)\b/gi," ");
    if (rarity === "Secret Rare") text = text.replace(/\bsec\b/gi,"Secret");
    if (rarity === "Ultra Rare") text = text.replace(/\bur\b/gi,"Ultra");
    if (p.set === "english/evolving-skies" && p.card === "215") text = text.replace(/\bmoonbreon\b/gi," ");
  }
  if (facts.era === "Scarlet & Violet") {
    text = text.replace(/\b(?:scarlet\s*(?:&|and)?\s*violet|sv)\b/gi," ");
    if (rarity === "Special Illustration Rare") text = text.replace(/\b(?:special\s+illustration\s+rare|sir)\b/gi," ");
  }
  if (facts.era === "Original Series" || facts.era === "Neo Series")
    text = text.replace(/\b(?:wotc|vintage)\b/gi," ");
  if (p.set === "english/ex-firered-leafgreen")
    text = text.replace(/\bfire\s*red\s*(?:&|and|\/)?\s*leaf\s*green\b/gi,"FireRed LeafGreen");
  if (p.set === "english/burning-shadows" && p.number === "150/147" && rarity === "Rainbow Rare" &&
      /\bburning\s+shadows\b/i.test(text))
    text = text.replace(/\b(?:sm|secret|fa|full\s+art)\b/gi," ");
  if (p.set === "english/plasma-storm" && p.number === "136/135" && rarity === "Ultra Rare" &&
      /\bplasma\s+storm\b/i.test(text))
    text = text.replace(/\b(?:black\s*(?:&|and)\s*white|b\s*&\s*w|bw|secret|shiny)\b/gi," ");
  if (p.set === "english/skyridge" && p.card === "146")
    text = text.replace(/\bcrystal(?: type)?\b/gi," ");
  if (p.set === "japanese/movie-commemoration-vs-pack-sky-splitting-deoxys")
    text = text.replace(/\bvs\s+pk\b/gi,"VS Pack");
  return text;
}

export function matches(target, row, label, facts) {
  const {product:p, variant:v} = target;
  const text = row.title.normalize("NFKC");
  if (/\b(?:lot|pair|box|packs?|bundle|playset|assorted|case|collection|signed|autograph|custom|replica|reprint|promos?|proxy|prerelease|staff|stamp(?:ed)?|league|error|jumbo|misprint|altered|damaged|dmg|pieces|cards?\s+only|reverse|rev\.?\s*holo|perfect|wrong|qualifier|OC|MC|ST|MK|PD)\b|\b(?:\d+\s*x|x\s*\d+)\b|\d\s*[\+&]\s*\d|[<>]/i.test(text))
    return false;
  // The word "gold" may refer to the border of Plasma Storm #136.
  // It must not turn a metal copy or a different foil into a regular sale.
  if (/\b(?:metal|golden|gold\s*star|gold\s+plated|facsimile|orica|counterfeit|sticker)\b/i.test(text) ||
      (/\bgold\b/i.test(text) && !(p.set === "english/plasma-storm" && p.card === "136" && label !== "RAW" &&
        /\bplasma\s+storm\b/i.test(text))) ||
      (/\brainbow\b/i.test(text) && facts?.rarities?.[p.card] !== "Rainbow Rare")) return false;
  if (p.language === "ja" && !/\b(?:jp|jpn|japanese)\b/i.test(text)) return false;
  const edition = v.startsWith("first-edition-") ? "first_edition" :
    v.startsWith("shadowless-") ? "shadowless" : "unlimited";
  if (v.startsWith("unlimited-") && !/\bunlimited\b/i.test(text)) return false;
  const variant = v.endsWith("non-holo") ? "Normal" : "Holofoil";
  if (v.endsWith("reverse-holo") || (variant === "Normal" && /\bholo(?:foil)?\b/i.test(text))) return false;
  const qualifier = label.includes("Black Label") ? "black label" :
    label.includes("Pristine") ? "pristine" : "";
  const grade = label === "RAW" ? null : label.split(" ").at(-1);
  const company = row.grader;
  const name = p.names.at(-1), set = p.sets.at(-1);
  const lookup = {name, number:p.number, set, edition, variant, language:p.language,
    grader:company, grade, gradeQualifier:qualifier, promoType:"none"};
  const sale = {sourceUrl:row.url, currency:"USD", attribution:"exact", language:p.language,
    title:company ? text.replace(new RegExp("\\b("+company+")\\s+graded?\\s+(?=\\d)","gi"),"$1 ") : text, printing:variant, gradingCompany:company, grade, gradeQualifier:qualifier};
  if (!saleMatchesLookup(sale, lookup)) return false;
  const [number,total] = p.number.split("/");
  const rarity = facts?.rarities?.[p.card] || "";
  if (facts) sale.title = normalizeTitle(sale.title,p,facts,rarity,v,label);
  // Only remove these compact condition codes directly after the matching
  // number and grader. EX and EX-MT can also be part of a card name.
  if (company && /^[1-9]$/.test(grade)) {
    const code = ["","PR","GD","VG","VG-EX","EX","EX-MT","NRMT","NRMT-MT","MINT"][+grade];
    sale.title = sale.title.replace(new RegExp("\\b(" + company + "\\s+" + grade + ")\\s+" + code + "\\b", "gi"),"$1");
  }
  const card = {name, number, total_set_number:total, rarity, set:{name:set}, releaseDate:target.released};
  return saleMatchesCanonicalIdentity(sale,card,lookup);
}

const median = values => {
  values.sort((a,b) => a-b);
  return Math.round((values[(values.length-1) >> 1] + values[values.length >> 1]) / 2);
};

export function saleDays(pages, approved, now = Date.now(), facts = {}) {
  const receipts = new Map(), listings = new Map(), rejected = new Set();
  const approvedKeys = new Map(approved.map(r=>[r.id,r.key]));
  const counts = {};
  const count = reason => counts[reason] = (counts[reason] || 0) + 1;
  for (const page of pages) {
    const target = identifyTrend(page);
    if (!target || approvedKeys.get(page.pokeinvest_id) !== target.key ||
        !Array.isArray(page.sales) || page.sales.length !== page.count || page.count > 500)
      throw new Error("Unverified source, count or printing");
    for (const row of page.sales) {
      const id = row?.sale_id;
      if (typeof id !== "string" || !/^ps_[1-9]\d{0,15}$/.test(id)) { count("noId"); continue; }
      const listing = listingId(row);
      const key = listing && row.platform + "/" + listing;
      const signature = JSON.stringify([target.key, page.pokeinvest_id, key, row.date, row.price_usd,
        row.grader, row.grade, row.title, row.outlier, row.status, row.sale_type, row.list_price_usd]);
      const previous = receipts.get(id);
      if (previous && previous.signature !== signature) rejected.add(id);
      if (key && listings.has(key) && listings.get(key) !== id) {
        rejected.add(id);
        rejected.add(listings.get(key));
      }
      if (key) listings.set(key,id);
      if (previous) { count("repeat"); continue; }
      receipts.set(id,{target, source:page.pokeinvest_id, key, signature, row});
    }
  }
  const groups = new Map(), venues = {};
  for (const [id, {target, source, key, row}] of receipts) {
    if (rejected.has(id)) { count("conflict"); continue; }
    if (!key) { count("noListing"); continue; }
    if (row.status !== "counted" || row.outlier !== false) { count("screen"); continue; }
    const price = cents(row.price_usd), date = row.date;
    const collected = typeof row.collected_at === "string" ? Date.parse(row.collected_at) : NaN;
    if (!validDate(date) || date < target.released || date < "2022-01-01" ||
        !(Date.parse(date) <= now && collected <= now && collected + day >= Date.parse(date)) ||
        !price || (row.sale_type === "best_offer" && !(cents(row.list_price_usd) > price))) {
      count("amountOrDate"); continue;
    }
    if (typeof row.title !== "string" || !row.title.length || row.title.length > 500) { count("title"); continue; }
    const label = confirmedGrade(row);
    if (!label) { count("grade"); continue; }
    if (!matches(target, row, label, facts[target.product.set])) { count("identity"); continue; }
    const bucket = daySeriesKey(target.key);
    if (!groups.has(bucket)) groups.set(bucket,{id:source,key:bucket,tracks:new Map()});
    const tracks = groups.get(bucket).tracks;
    if (!tracks.has(label)) tracks.set(label,new Map());
    const dates = tracks.get(label);
    if (!dates.has(date)) dates.set(date,[]);
    dates.get(date).push(price);
    venues[row.platform] = (venues[row.platform] || 0) + 1;
    count(label === "RAW" ? "raw" : "graded");
  }
  const output = [...groups.values()].sort((a,b)=>a.key.localeCompare(b.key)).map(({id,key,tracks})=>{
    const series = {};
    for (const [label,rows] of [...tracks].sort()) {
      series[label] = [...rows].sort(([a],[b])=>a.localeCompare(b)).map(([date,values])=>[date,median(values),values.length]);
    }
    return {id,key,series};
  });
  return {output, counts, venues, unique:receipts.size};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [pages,approved,metadata,output] = process.argv.slice(2);
  if (!output || resolve(output).startsWith(process.cwd() + sep))
    throw new Error("Write the chart batch to a new private path outside the checkout");
  const facts = await readFile(metadata);
  if (createHash("sha256").update(facts).digest("hex") !== "136f4206970c434c898b75572f5dbbbf3a19f835553c214d63bb26d78d932202")
    throw new Error("Unreviewed matching metadata");
  const read = async file => JSON.parse(await readFile(file, "utf8"));
  const result = saleDays(await read(pages), await read(approved), Date.now(), JSON.parse(facts));
  console.log(result.unique, result.counts, result.venues);
  await writeFile(output,JSON.stringify(result.output),{flag:"wx",mode:0o600});
}
