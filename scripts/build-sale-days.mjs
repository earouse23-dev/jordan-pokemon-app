// Offline only. Source input and rejected transactions stay private. Output
// is one daily statistic per exact printing + grade, never a sale export.
import {createHash} from "node:crypto";
import {resolve, sep} from "node:path";
import {readFile, readdir, writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {daySeriesKey, identifyTrend} from "../lib/trend-source.js";
import {SALE_ARCHIVE_START, validTrendLabel} from "../lib/market-sales.js";
import {saleMatchesCanonicalIdentity, saleMatchesLookup} from "../lib/providers/pkmnprices.js";

const day = 86_400_000;
const validDate = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
function cents(value) {
  if (!Number.isFinite(value) || value <= 0 || value > 1e8) return null;
  const scaled = value * 100;
  return Math.abs(scaled - Math.round(scaled)) < .00001 ? Math.round(scaled) : null;
}

// TCGplayer does not issue one public URL per purchase. Its sale ID
// comes from PokeInvest. Require a second, offline catalog match on the
// published SKU, title, language and printing before using that ID.
const catalogFinishes = new Map([
  ["holo","Holofoil"], ["non-holo","Normal"], ["reverse-holo","Reverse Holofoil"],
  ["unlimited-holo","Unlimited Holofoil"], ["unlimited-non-holo","Unlimited"],
  ["first-edition-holo","1st Edition Holofoil"], ["first-edition-non-holo","1st Edition"]
]);
const conditions = new Set(["Near Mint","Lightly Played","Moderately Played"]);
const canonical = value => value.normalize("NFKC").trim().replace(/’/g,"'").replace(/ +/g," ").toLowerCase();
const titleHash = (target, title) => createHash("sha256")
  .update(JSON.stringify([target.sku,target.product.set,target.product.number,canonical(title)])).digest("hex");

function inCatalog(target, row, label, facts) {
  if (label !== "RAW" || row.grader !== null || row.grade !== null || row.url !== null ||
      row.list_price_usd !== null || row.sale_type !== "marketplace") return false;
  const product = facts?.products?.[target.sku];
  const parts = row.title.split(" · ");
  if (!product || parts.length !== 4) return false;
  const [name, condition, printing, language] = parts;
  // A retail title can omit the separator before the number or the
  // parentheses around the art. Every character in the reconstructed
  // name must still hash to this one catalog entry.
  const retail = name.replace(/\s+(\d+\/\d+)$/," - $1")
    .replace(/\s+(Alternate Art Secret|Alternate Full Art|Full Art|Alternate Art)$/i," ($1)");
  return conditions.has(condition) && catalogFinishes.get(target.variant) === printing &&
    (target.product.language === "en" ? language === "English" : target.product.language === "ja" && language === "Japanese") &&
    (product.title === titleHash(target, name) || (retail !== name && product.title === titleHash(target, retail)));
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

// Normalize the issuer's own grade shorthand only beside that issuer
// and matching numerical grade. Never use EX alone as a grade signal.
function slabTitle(title, grader, grade) {
  if (typeof grade !== "string" || /\.{3}|…/.test(title)) return title;
  if (grader === "PSA" && ["1","2","4","6"].includes(grade)) {
    const term = {1:"pr", 2:"good", 4:"vg[ /-]*ex", 6:"ex[ /-]*(?:mt|mint)"}[grade];
    const prefix = new RegExp("\\bPSA\\s+(?:grade:\\s*)?" + term + "\\s+" + grade + "\\b","i");
    const suffix = new RegExp("\\bPSA\\s*" + grade + "[ ,-]+" + term + "\\b(?!\\s*[+\\d])","i");
    return title.replace(prefix,"PSA " + grade).replace(suffix,"PSA " + grade);
  }
  // TAG scores 950–989 are Gem Mint. Require an explicit score or
  // parentheses immediately following TAG 10, never a bare number.
  if (grader === "TAG" && grade === "10" && !/\b(?:perfect|pristine|gem)\b/i.test(title)) {
    const score = /\bTAG\s+10(?:,?\s+score\s+9[5-8]\d\b|\s+\(9[5-8]\d\))(?=\s*(?:$|#?[a-z]{0,3}\d{1,3}\/[a-z]{0,3}\d{2,3}$))/i;
    if (score.test(title) && !/\b(?:score|TAG)\b/i.test(title.replace(score," ")))
      return title.replace(score,"TAG 10 Gem Mint");
  }
  return title;
}

// A resolved ID does not establish a grade. Require the same grade and
// service on the receipt, excluding ambiguous and conflicting labels.
export function confirmedGrade(row, number) {
  const {grader,grade} = row;
  // Use the same issuer spellings as the final venue check. Do not treat
  // a different Beckett service or a second issuer as a BGS receipt.
  if (/\b(?:BCCG|BVG|Beckett (?:Vintage Grading|Vintage [1-9]|Collectors?))\b/i.test(row.title)) return null;
  const title = grader === "BGS" ? row.title.replace(/\bbeckett(?: grading services)?\b/gi,"BGS") :
    grader === "ACE" ? row.title.replace(/\bace grading\b/gi,"ACE") : slabTitle(row.title, grader, grade);
  if (grader === null && grade === null) {
    return /\b(?:graded|slabs?|slabbed|gem[ -]?(?:mint|mt)|pristine|beckett|authentic(?:ated)?|cert)\b/i.test(title)
      ? null : "RAW";
  }
  const label = grader + " " + grade;
  if (typeof grade !== "string" || !validTrendLabel(label)) return null;
  const n = grade.split(" ").at(-1);
  // A collector number such as "PSA 4/102" cannot establish grade 4.
  const descriptor = grader === "PSA" && n === "6" ? "ex[ -]?mt|" : "";
  const mark = new RegExp(String.raw`\b${grader}[\s-]*(?:(?:${descriptor}graded?|gem[ -]?(?:mt|mint)|mt|mint|pristine|black[ -]?label|nm(?:[ -]?(?:mt|mint))?|vg|ex)[ -]+)?${n.replace(".","\\.")}(?!\d|[.,]\d|\s*[.,]\s*5\b|\s*½|\s*(?:1\s*)?[/⁄／]\s*\d)\b`,"i");
  // "PSA 8 1/75" ends with Espeon's collector number. Only disambiguate
  // the exact printed fraction. A trailing "1/2" is still a half grade.
  const gradeText = /^1\/\d{2,3}$/.test(number)
    ? title.replace(new RegExp(`(\\d)\\s+(${number})\\b`,"g"),"$1 #$2") : title;
  const match = mark.exec(gradeText);
  if (!match) return null;
  // A proposed range or question is not a graded sale. A year, or a
  // collector fraction following a dash, is not a second grade.
  const suffix = gradeText.slice(match.index + match[0].length);
  if (/^\s*(?:[?？]|[-–—~]\s*(?:10|[1-9](?:[.,]5)?)\b(?!\s*[/⁄／]))/.test(suffix) ||
      /^\+(?:\s|$)/.test(suffix) || /\d\s*[/⁄／]\s*[?？]/.test(title)) return null;
  if (/\bgem[ -]?(?:mt|mint)\b/i.test(title) &&
      (grader === "BGS" ? n !== "9.5" : n !== "10")) return null;
  // PSA uses Near Mint from 7. "EX-MT 6" is valid, "PSA 6 NM" is
  // contradictory. Keep ambiguous listings out of the historical chart.
  if (grader === "PSA" && +n < 7 &&
      (/\b(?:nm|mint)\b/i.test(match[0]) ||
       /^\s*[-/]?\s*(?:(?:19|20)\d\d\s+)?(?:nm|near[ -]?mint|mint)\b/i.test(suffix))) return null;
  if (label.includes("Pristine") !== /\bpristine\b/i.test(title)) return null;
  if (label.includes("Black Label") !== /\bblack[ -]?label\b/i.test(title)) return null;
  if (/^(?:CGC|SGC|TAG) 10$/.test(label) && !/\bgem[ -]?(?:mt|mint)\b/i.test(title)) return null;
  // Old CGC Gem Mint 9.5 and current Mint+ 9.5 are different labels.
  // Require the second, leave unqualified or legacy receipts out.
  if (label === "CGC 9.5" && (!/\bmint\s*(?:\+|plus\b)/i.test(title) ||
      /\b(?:gem|gemmint|perfect|pristine)\b/i.test(title))) return null;
  if (label === "BGS 10") return null; // Insufficient label evidence.
  return label;
}

// Allow redundant seller descriptors only with independent catalog evidence.
// Require the full fraction, or #number with the set. The seller still has
// to supply the name, set and edition required by the identity matcher.
const alternateTagTeams = new Set([
  "english/unbroken-bonds/201","english/unbroken-bonds/205",
  "english/unified-minds/218","english/unified-minds/226",
  "english/cosmic-eclipse/215","english/cosmic-eclipse/221",
  "english/team-up/161","english/team-up/165","english/team-up/170"
]);

// English TCGplayer product numbers checked against each printing's
// badge. A shared name or expansion alone does not establish the style.
const rapidProducts = new Set([246707,246727,246728,246731,246733,246700,246704,234043,241673,241712,478209,478210,478211]);
const singleProducts = new Set([246754,246717,246719,246722,246720,234104,234060,241772,241805]);
const teraProducts = new Set([509963,509980,509989,509960,535090,523926,590027,550258,610501,610499,610516,509879]);

function checkedDescriptors(text, p, sku, rarity, v, label, {named, fraction, en, local, total, code}) {
  // Some feeds append a second collector number to a truncated title.
  // Avoid adding a new interpretation of an incomplete title.
  if (/\.{3}|…/.test(text)) return text;
  if (en && named && fraction && p.set === "english/phantasmal-flames" && code === "PFL")
    text = text.replace(/\bME02[: -]+(?=Phantasmal Flames\b)/i," ");
  // MEW is also a card name. Use only the set identifier followed by the
  // language marker and require the exact collector fraction and year.
  if (en && fraction && /\b2023\b/.test(text) && code === "MEW" && p.set === "english/scarlet-violet-151" &&
      label !== "RAW" && !p.names.some(n => /^mew\b/i.test(n)))
    text = text.replace(/\bMEW[- ]EN\b/i,"English");
  if (p.language === "ja" && named && fraction && /\bJapanese\b/i.test(text))
    text = text.replace(/\bJapan\b/i," ");
  if (en && named && fraction && v === "holo") {
    const level = {85535:12,88091:12,83894:60,83893:52,84189:55,84190:76}[sku];
    if (level && !/\b(?:HP|heavily[ -]played)\b/i.test(text))
      text = text.replace(new RegExp("\\blv\\.?\\s*" + level + "\\b(?!\\s*[/.-]\\s*\\d)","i")," ");
    if (rarity === "Rainbow Rare" && +local > +total)
      text = text.replace(/\bsecret\b/i," ");
    if (p.set === "english/sun-moon")
      text = text.replace(/\b(Sun\s*(?:&|and)\s*Moon|S\s*&?\s*M)\s+Base Set\b/i,"$1");
  }
  if (en && named && v === "holo") {
    const id = Number(sku);
    if (rapidProducts.has(id)) text = text.replace(/\brapid[ -]strike\b/i," ");
    if (singleProducts.has(id)) text = text.replace(/\bsingle[ -]strike\b/i," ");
    if (teraProducts.has(id)) text = text.replace(/\btera\b/i," ");
    if ([197780,197806,232496,478027].includes(id) && (label !== "RAW" || (fraction && !/\bHP\b/i.test(text))))
      text = text.replace(/\b(?:full[ -]art|fa)\b/i," ");
  }
  if (en && named && sku === "42402" && v === "unlimited-non-holo" &&
      p.set === "english/base-set" && p.number === "58/102" && /\bPikachu\b/i.test(text))
    text = text.replace(/\byellow[ -]cheeks\b/i," ");
  if (p.language === "ja" && named && p.set === "japanese/inferno-x" && v === "holo")
    text = text.replace(/\bMega Evolution (?=Inferno X\b)/i," ");
  if (en && named && label !== "RAW") {
    // Restrict condition wording to the exact grade and issuer. In
    // particular, never normalize the tag of a second card or grader.
    if (label === "PSA 4")
      text = text.replace(/\bvery good[ -]+excellent\s+(?=PSA\s*4\b)/i," ").replace(/\s+-\s+VG-EX\s*$/i," ");
    if (label === "PSA 5")
      text = text.replace(/\b(PSA\s*5) excell\b/i,"$1").replace(/\s+-\s+EX\s+-\s+(?=PSA 5\b)/i," ");
    if (label === "PSA 1") text = text.replace(/\bofficial (?=PSA 1\b)/i," ");
    if (label.startsWith("PSA ") && p.set === "english/base-set-2" && /\bbase set 2\b/i.test(text))
      text = text.replace(/\b(1999|2000) game(?= base set\b)/i,"$1");
    if (label === "BGS 9.5") text = text.replace(/\b(BGS\s*9\.5)\s+GM\b/i,"$1");
    if (label.startsWith("PSA "))
      text = text.replace(/\b(PSA\s*(?:10|\d))\s+(?:cert|Q0895)(?=\s*(?:#?[a-z]{0,3}\d{1,3}(?:\/[a-z]{0,3}\d{2,3})?)?\s*$)/i,"$1");
    if (fraction) text = text.replace(/\bslab(?=\s*(?:#?[a-z]{0,3}\d{1,3}\/[a-z]{0,3}\d{2,3})?\s*$)/i," ");
  }
  return text;
}

function corroboratedTitle(text, p, facts, rarity, v, label, sku) {
  const [local,total] = p.number.split("/");
  if (p.set === "english/call-of-legends" && /^SL\d+$/i.test(local) && /\bcall of legends\b/i.test(text) &&
      new RegExp(`\\b${local}\\b`,"i").test(text)) return text.replace(/\bshiny\b/gi," ");
  if (!/^[a-z]{0,3}\d+[a-z]?$/i.test(local) || !/^[a-z]{0,3}\d+$/i.test(total)) return text;
  const serial = value => value.replace(/\d+/, digits => "0*" + Number(digits));
  const fraction = new RegExp(`\\b${serial(local)}\\s*/\\s*${serial(total)}\\b`,"i").test(text);
  if (!fraction && !new RegExp(`#\\s*${serial(local)}\\b`,"i").test(text)) return text;
  if (p.set === "english/ex-ruby-sapphire")
    text = text.replace(/\bRuby\s+and\s+Sapphire\b/gi,"Ruby & Sapphire");
  if (p.set === "english/gym-heroes")
    text = text.replace(/\bGym Heros\b/gi,"Gym Heroes");
  if (p.language === "ja" && p.set === "japanese/terastal-festival-ex" &&
      facts.setCode === "SV8a")
    text = text.replace(/\bSV8a[ -]+Terastal Fest ex\b/gi,"Terastal Festival ex");
  // Some slab labels identify an English expansion by the official code
  // beside the year. PRE also requires the explicit English marker.
  if (p.language === "en" && label !== "RAW" && v === "holo" &&
      ["Special Illustration Rare","Illustration Rare"].includes(rarity) &&
      /^[A-Z]{3}$/.test(facts.setCode)) {
    const set = {
      DRI:["english/destined-rivals","2025"], PAL:["english/paldea-evolved","2023"],
      JTG:["english/journey-together","2025"], PAR:["english/paradox-rift","2023"],
      PFL:["english/phantasmal-flames","2025"], PRE:["english/prismatic-evolutions","2025"],
    }[facts.setCode];
    if (set && p.set === set[0] && p.sets.at(-1) &&
        /\bspecial illustration rare\b/i.test(text) === (rarity === "Special Illustration Rare") &&
        /\billustration rare\b/i.test(text)) {
      const suffix = facts.setCode === "PRE" ? "[- ]en" : "(?:[- ]en)?";
      const format = new RegExp("\\b(" + set[1] + " pok[eé]mon) " + facts.setCode + suffix + "(?=\\s)","i");
      text = text.replace(format, "$1 " + p.sets.at(-1));
    }
  }

  const lower = text.toLowerCase();
  const code = facts.setCode;
  const named = p.sets.some(set => set.length > 3 && lower.includes(set.toLowerCase()));
  if (!named && !fraction) return text;
  const en = p.language === "en";
  text = checkedDescriptors(text, p, sku, rarity, v, label, {named, fraction, en, local, total, code});
  // "VMAX Climax" can itself supply VMAX. Require the printed name
  // with the suffix in addition to the expansion and collector number.
  if (label !== "RAW" && p.language === "ja" && v === "holo" && named &&
      rarity === "Triple Rare (RRR)" && facts.era === "ソード&シールド" &&
      p.names.some(n => /\bV(?:MAX|STAR)$/i.test(n) && lower.includes(n.toLowerCase())))
    text = text.replace(/\bfull[ -]+art\b/gi," ");
  if (label !== "RAW" && en && named && !v.endsWith("non-holo") && !v.endsWith("reverse-holo")) {
    if (rarity === "Shining Rare" && p.set === "english/neo-destiny" &&
        +local > +total && /\bShining\b/i.test(text))
      text = text.replace(/\bshiny\b/gi," ");
    if (rarity === "Ultra Rare" && facts.era === "Black & White" && +local > +total &&
        ["english/plasma-storm/137","english/dark-explorers/109"].includes(p.set + "/" + p.card))
      text = text.replace(/\b(?:secret|shiny)\b/gi," ");
    if (rarity === "Secret Rare" && p.set === "english/champion-s-path" && p.number === "079/073" &&
        p.names.includes("Charizard V"))
      text = text.replace(/\bshiny\b/gi," ");
  }
  if (named && label === "PSA 10") text = text.replace(/\b(PSA\s*10)\s+gm\b/gi,"$1");
  if (named && label === "PSA 6") text = text.replace(/\b(PSA\s*6)\s+excellent\s*[-/]\s*mint\b/gi,"$1");
  if (en && named && label !== "RAW" && p.names.some(n => n.endsWith(" LV.X")) &&
      (facts.era === "Diamond & Pearl" || facts.era === "Platinum")) {
    text = text.replace(/\b(?:diamond\s*(?:&|and)?\s*pearl(?:\s+dp)?|d\s*&\s*p|dp)\b/gi," ");
  }
  if (en && facts.era === "e-Card Series" && fraction && !/\b(?:HP|heavily[ -]played)\b/i.test(text))
    text = text.replace(/\be[ -]?reader\s+series\b/gi," ");
  if (en && named && fraction && label === "RAW" && !/\bHP\b/i.test(text))
    text = text.replace(/\b(?:light\s+play|vlp)\b/gi,"LP");
  if (en && named && fraction && v.endsWith("non-holo") && !/\bHP\b/i.test(text) && !/\b(?:foil|holo|holofoil)\b/i.test(text))
    text = text.replace(/\bregular\b/gi," ");
  if (en && named && fraction && label === "BGS 9.5" && /\bBGS\s*9\.5\b/i.test(text))
    text = text.replace(/\bquad(?=\s+gem\s*mint\b)|\bsubgrades\b/gi," ");
  if (en && named && fraction && label !== "RAW")
    text = text.replace(/\bfreshly\s+graded\b/gi," ").replace(/\bhuge(?=\s+swirl\b)/gi," ");
  const product = facts.products?.[sku];
  const sv = (en && facts.era === "Scarlet & Violet") ||
    (p.language === "ja" && facts.era === "スカーレット＆バイオレット");
  if (sv && named && !/\b(?:HP|heavily[ -]played)\b/i.test(text) && !/\bsv(?:[- /]*(?:p\b|en\b|\d)|\s*vault\b)/i.test(text))
    text = text.replace(/\b(?:s\s*&\s*v|sv)\b/gi," ");
  // A single catalogued pair can be written with "and" instead of "&".
  if (en && facts.era === "Sun & Moon" && named && /\bGX\b/i.test(text) &&
      !/\b(?:HP|heavily[ -]played)\b/i.test(text) && (text.match(/\band\b/gi) || []).length === 1) {
    for (const name of p.names) {
      if (!name.includes(" & ") || !/[ -]GX$/i.test(name)) continue;
      const pair = name.slice(0,-3).replace(" & "," and ").toLowerCase();
      const pos = text.toLowerCase().indexOf(pair);
      if (pos >= 0 && !/[a-z0-9]/i.test(text[pos-1] || "") && !/[a-z0-9]/i.test(text[pos+pair.length] || "")) {
        text = text.replace(/\band\b/i,"&");
        break;
      }
    }
  }
  // For XY printings absent in the secondary catalog, use only the
  // exact product's published HP. A standalone "HP" is a condition.
  if (en && named && fraction && facts.era === "XY" && !facts.cards?.[p.card] &&
      Number.isSafeInteger(product?.hp) && product.hp > 0 && product.hp <= 1000)
    text = text.replace(new RegExp("\\b" + product.hp + "\\s*HP\\b","gi")," ");

  // A long PSA serial can follow the sale title. Never let it supply the
  // card number or remove a second collector fraction, grader or grade.
  if (fraction && named && label.startsWith("PSA ") && (text.match(/#\s*\d{8,9}\b/g) || []).length === 1)
    text = text.replace(/#\s*[1-9]\d{7,8}(?=\s*(?:\d{1,3}\/\d{2,3})?\s*$)/," ");
  const special = (p.set === "japanese/lost-abyss" && p.number === "111/100" && p.names.includes("Giratina V")) ||
    (p.set === "japanese/paradigm-trigger" && p.number === "110/098" && p.names.includes("Lugia V"));
  if (v === "holo" && (product?.alternate || (special && rarity === "Super Rare (SR)"))) {
    text = text.replace(/\b(?:(?:full\s+)?alt(?:ernate|ernative)?\.?(?:[\s/-]+(?:full\s+)?art|[\s/-]+fa)?|(?:full\s+)?art\s+alt|AA)\b/gi, " ");
    if (special) text = text.replace(/\b(?:SA|Full\s+Art|FA)\b/gi," ");
  }
  if (product?.basic && product.hp > 0 && product.hp === facts.cards?.[p.card]?.hp)
    text = text.replace(/\bbasic\b/gi," ");
  if (label !== "RAW" && !v.endsWith("non-holo") && !v.endsWith("reverse-holo"))
    text = text.replace(/\b(?:with|w\/?)\s*(?=(?:double\s+)?swirls?\b)/gi," ")
      .replace(/\bdouble(?=\s+swirl\b)/gi," ");
  if (label === "PSA 1") text = text.replace(/\b(PSA\s*1)\s+(?:poor[- /]*)?pr\b/gi,"$1");
  if (label === "PSA 6") text = text.replace(/\b(PSA\s*6)\s+excellent[- ]mint\b/gi,"$1");

  if (en && named && ["Scarlet & Violet","Mega Evolution"].includes(facts.era) &&
      /^[A-Z]{3}$/.test(code) && !["MEW","GEN","LOT","DET","SUM"].includes(code)) {
    const marker = new RegExp(`\\b${code}[- ]en\\b`,"gi");
    text = text.replace(marker,"English");
    if (code !== "PRE") text = text.replace(new RegExp(`\\b${code}\\b`,"gi")," ");
  }
  text = text.replace(/\b(pok[eé]mon)\s+co\.?(?=\s|$)/gi,"$1");
  if (rarity === "Special Illustration Rare")
    text = text.replace(/\bsp\.?\s+illus\.?\s+rare\b/gi,"Special Illustration Rare");
  if (rarity === "Special Illustration Rare" || rarity === "Illustration Rare")
    text = text.replace(/\billus\.?\s+rare\b/gi,"Illustration Rare");
  if (en && facts.era === "Mega Evolution" && p.set !== "english/mega-evolution" && named)
    text = text.replace(/\bMega\s+Evolution\b/gi," ");
  if (en && ["english/hidden-fates","english/shining-fates"].includes(p.set) && /^SV\d+$/i.test(local))
    text = text.replace(/\bShiny\s+Vault\b/gi," ");
  if (en && ["english/expedition-base-set","english/aquapolis","english/skyridge"].includes(p.set))
    text = text.replace(/\be[ -]?(?:reader|series)\b/gi," ");
  if (en && v.endsWith("non-holo") && rarity)
    text = text.replace(/\bregular(?=\s+(?:rare|uncommon|common)\b)/gi," ");
  if (((p.set === "english/paldean-fates" && p.number === "232/091") ||
      (p.set === "japanese/shiny-treasure-ex" && p.number === "347/190")) && p.names.includes("Mew ex"))
    text = text.replace(/\bbubble(?=\s+mew\b)/gi," ");
  if (en && label !== "RAW" && facts.era === "EX Ruby & Sapphire" && rarity === "Gold Star")
    text = text.replace(/\bshiny\b/gi," ");
  if (en && p.set === "english/ancient-origins" && /^(97|98)$/.test(local) && rarity === "Secret Rare")
    text = text.replace(/\bshiny\b/gi," ");
  if (en && facts.era === "HeartGold & SoulSilver" && named && p.set !== "english/heartgold-soulsilver")
    text = text.replace(/\b(?:heart\s*gold\s*(?:&|and)?\s*soul\s*silver|hg\s*&?\s*ss)\b/gi," ");
  if (en && ["e-Card Series","Legendary Collection"].includes(facts.era))
    text = text.replace(/\b(?:wotc|vintage)\b/gi," ");
  if (en && p.set === "english/crown-zenith" && /^GG/i.test(local))
    text = text.replace(/\bgalarian\s+gallery\b/gi," ");
  if (en && label !== "RAW" && named && ["Original Series","Neo Series"].includes(facts.era))
    text = text.replace(/\b(pok[ée]mon)\s+game\b/gi,"$1");
  if (en && p.set === "english/base-set-2" && named)
    text = text.replace(/\bbase\s+set\s+2\s+ii\b/gi,"Base Set 2");
  if (en && !v.endsWith("non-holo") && !v.endsWith("reverse-holo")) {
    if (v !== "holo" && +local > +total && rarity)
      text = text.replace(/\bsecret\b/gi," ");
    if (/^(?:Gold Star|Secret Rare|Rainbow Rare)$/.test(rarity))
      text = text.replace(/\bultra(?=\s+rare\b)/gi," ");
    if (rarity === "Rainbow Rare" && +local > +total)
      text = text.replace(/\bhyper(?=\s+rare\b)/gi," ");
    if (facts.era === "Sun & Moon" && rarity === "Ultra Rare" &&
        alternateTagTeams.has(p.set + "/" + p.card) &&
        p.names.some(card => card.includes("&") && /[ -]GX$/.test(card)))
      text = text.replace(/\balt(?:ernate)?(?:\s+full)?\s+art\b/gi," ");
  }
  if (label.startsWith("PSA ") && /\bPSA\b/i.test(text)) {
    const grade = label.slice(4);
    const token = {4:"(?:vg|very good)\\s*[-/]?\\s*(?:excellent|ex)",5:"excellent",6:"ex\\s*[- ]\\s*mt",8:"nm\\s*[-/]\\s*mt",10:"gem\\s*mt"}[grade];
    if (token) text = text.replace(new RegExp(`\\b(PSA\\s*${grade})\\s+${token}\\b`, "gi"),"$1");
  }
  return text;
}

// Drop only descriptors corroborated by the verified catalog or an exact
// alias. Never erase a conflicting set, collector number, year or grade.
function normalizeTitle(value, p, facts, rarity, v, label, sku) {
  let text = corroboratedTitle(value, p, facts, rarity, v, label, sku)
    .replace(/\b(?:grail|(?:very|super)\s+clean|see\s+photos?)\b/gi," ");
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
  // Sellers repeat the era, printed code and rarity alongside a card's
  // identity. Require the printed fraction or an explicit #number first.
  // Never insert a missing name, number or set from catalog data.
  const [local, total] = p.number.split("/");
  const numbered = /^\d+$/.test(local) && /^\d+$/.test(total) &&
    new RegExp(`(?:#\\s*0*${+local}\\b|\\b0*${+local}\\s*/\\s*0*${+total}\\b)`, "i").test(text);
  if (numbered) {
    const code = facts.setCode;
    const withSet = p.sets.some(set => set.length > 3 && text.toLowerCase().includes(set.toLowerCase()));
    if ((text.includes(p.number) || (p.language === "ja" && withSet)) && (p.language === "ja" ? /^(?:S|SM|SV|M)\d{1,2}[a-z]?$/i.test(code) :
        /^[A-Z]{3}$/.test(code) && !["MEW","DET","GEN","SUM","LOT","PRE"].includes(code)))
      text = text.replace(new RegExp(`\\b${code}\\b`,"gi")," ");
    if (facts.trainers?.includes(p.card)) text = text.replace(/\btrainer\b/gi," ");
    if (facts.era === "Sun & Moon") {
      text = text.replace(/\bsm\b/gi," ");
      if (p.set === "english/sun-moon")
        text = text.replace(/\b(sun\s*(?:&|and)?\s*moon)\s+base(?:\s+set)?\b/gi,"$1");
    }
    if (facts.era === "Black & White" && p.set !== "english/black-white")
      text = text.replace(/\b(?:black\s*(?:&|and)?\s*white|b\s*&?\s*w)\b/gi," ");
    if (facts.era === "e-Card Series")
      text = text.replace(/\be[ -]?(?:reader|series)\b/gi," ");
    if (facts.era === "HeartGold & SoulSilver" && rarity === "Ultra Rare" &&
        ((p.set === "english/undaunted" && p.card === "81") || (p.set === "english/triumphant" && p.card === "94")))
      text = text.replace(/\bprime\b/gi," ");
    if (facts.era === "XY") {
      text = text.replace(/\bxy\b/gi," ");
      if (p.names.some(name => /^M (?:.+)[ -]EX$/.test(name)) && /\bm\s+\w+/i.test(text))
        text = text.replace(/\bmega\b/gi," ");
    }
    if (facts.era === "Platinum" && p.set !== "english/platinum")
      text = text.replace(/\bplatinum\b/gi," ");
    if (facts.era === "Diamond & Pearl" && p.set !== "english/diamond-pearl")
      text = text.replace(/\b(?:diamond\s*(?:&|and)?\s*pearl|d\s*&\s*p)\b/gi," ");
    if (facts.era === "スカーレット＆バイオレット")
      text = text.replace(/\bscarlet\s*(?:&|and)?\s*violet\b/gi," ");
    if (p.set === "english/scarlet-violet")
      text = text.replace(/\b(scarlet\s*(?:&|and)?\s*violet|sv)\s+base(?:\s+set)?\b/gi,"$1");
    if (v.endsWith("holo") && !v.endsWith("non-holo") && !/\b(?:non|rev|reverse)\b/i.test(text))
      text = text.replace(/\bholographic\b/gi,"Holo");
    if (rarity === "Ultra Rare" && p.language === "en")
      text = text.replace(/\bur\b/gi,"Ultra Rare");
    if (rarity === "Rainbow Rare" && +local > +total)
      text = text.replace(/\bfull\s+art\b/gi," ");
    if (+local > +total && v === "holo" && rarity)
      text = text.replace(/\bsecret\b/gi," ");
    if (p.language === "ja" && +local > +total && / \((?:AR|SAR|CHR|SR|CSR|UR)\)$/.test(rarity))
      text = text.replace(/\b(?:full\s+art|fa)\b/gi," ");
    if (p.language === "en" && v === "holo" && /^(?:Secret|Ultra|Rainbow|Special Illustration|Hyper) Rare$/.test(rarity))
      text = text.replace(/\bfa\b/gi," ");
    if (v === "holo" && rarity === "Holo Rare" &&
        ((p.set === "english/skyridge" && +local >= 145 && +local <= 150) ||
         (p.set === "english/aquapolis" && +local >= 148 && +local <= 150)))
      text = text.replace(/\bcrystal(?: type)?\b/gi," ");
  }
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

// Some official set and rarity names contain a word that otherwise signals
// sealed product, a lot, or the wrong foil. Exempt a single exact phrase
// from the exclusion check only. The identity matcher still gets the title.
function exclusions(text, product, variant, rarity) {
  const {set, names, number} = product;
  if (set === "japanese/movie-commemoration-vs-pack-sky-splitting-deoxys" && number === "003/019" &&
      variant === "non-holo" && /\bsky['’]s\s+rayquaza\b/i.test(text) &&
      /(?:#\s*003\b|\b003\s*\/\s*019\b)/.test(text) && !/\b(?:sealed|unopened|wrapper|booster|full set)\b/i.test(text))
    return text.replace(/\bmovie\s+(?:(?:commemoration|comm\.?)\s+)?vs\s+pack\b/i, " ");
  if (set.startsWith("english/ex-") && variant === "holo" && rarity === "Gold Star" &&
      names.some(name => name.includes("☆")))
    return text.replace(/\bgold\s+star\b/i, " ");
  if (set === "english/legendary-collection" && (variant === "holo" || variant === "non-holo")) {
    const named = /\blegendary\s+\(?collection\b\)?/i;
    const mark = variant === "holo" ? /\bholo(?:foil)?\b/i : /\bnon[- ]?holo(?:foil)?\b/i;
    if (!named.test(text) || !mark.test(text) || /\b(?:rev|reverse|firework|fireworks|refractor|sparkle|not|no|without)\b/i.test(text))
      return null;
    const rest = text.replace(named," ").replace(mark," ");
    return /\b(?:non|holo(?:foil)?|foil)\b/i.test(rest) ? null : rest;
  }
  if (variant === "reverse-holo" &&
      (set === "english/legendary-collection" || (set === "english/skyridge" && number === "144/144"))) {
    const series = set === "english/skyridge" ? /\bskyridge\b/i : /\blegendary\s+\(?collection\b\)?/i;
    const finish = /\breverse[ -]+holo(?:[ -]?foil)?\b/i;
    if (!series.test(text) || !finish.test(text) || /\b(?:non|no|not|without)[ -]+reverse\b/i.test(text)) return null;
    const rest = text.replace(series, " ").replace(finish, " ");
    return /\b(?:non|holo(?:foil)?|foil)\b/i.test(rest) ? null : rest;
  }
  return variant.endsWith("reverse-holo") ? null : text;
}

export function matches(target, row, label, facts) {
  const {product:p, variant:v} = target;
  if (row.platform === "TCGplayer") return inCatalog(target, row, label, facts);
  const title = slabTitle(row.title.normalize("NFKC"), row.grader, row.grade);
  let text = v === "reverse-holo" ? title.replace(/\breverse[ -]+foil\b/gi,"Reverse Holo") : title;
  // "LV.X 144/146" is a printed name followed by a number, not a
  // quantity. Protect only this exact fraction and one matching suffix.
  if (p.language === "en" && v === "holo" && /^\d{2,3}\/\d{2,3}$/.test(p.number) &&
      !/\b(?:HP|heavily[ -]played)\b/i.test(text) &&
      p.sets.some(n => n.length > 3 && text.toLowerCase().includes(n.toLowerCase()))) {
    const name = p.names.find(n => /^[a-z ]+ LV\.X$/i.test(n));
    if (name) {
      const suffix = new RegExp("\\b(" + name.slice(0,-4) + ")LV\\.?\\s*X\\s+(?=" + p.number + "\\b)","i");
      text = text.replace(suffix,"$1LV.X #");
    }
  }
  const residue = exclusions(text, p, v, facts?.rarities?.[p.card]);
  if (residue === null) return false;
  if (/\b(?:lot|pair|box|packs?|bundle|playset|assorted|case|collection|signed|autograph|custom|replica|reprint|promos?|proxy|prerelease|staff|stamp(?:ed)?|league|error|jumbo|misprint|altered|damaged|dmg|pieces|cards?\s+only|reverse|rev\.?\s*holo|perfect|wrong|qualifier|OC|MC|ST|MK|PD)\b|\b(?:\d+\s*x|x\s*\d+)\b|\d\s*[\+&]\s*\d|[<>]/i.test(residue))
    return false;
  // The word "gold" may refer to the border of Plasma Storm #136.
  // It must not turn a metal copy or a different foil into a regular sale.
  if (/\b(?:metal|golden|gold\s*star|gold\s+plated|facsimile|orica|counterfeit|sticker)\b/i.test(residue) ||
      (/\bgold\b/i.test(residue) && !(p.set === "english/plasma-storm" && p.card === "136" && label !== "RAW" &&
        /\bplasma\s+storm\b/i.test(text))) ||
      (/\brainbow\b/i.test(text) && facts?.rarities?.[p.card] !== "Rainbow Rare")) return false;
  if (p.language === "ja" && !/\b(?:jp|jpn|japanese)\b/i.test(text)) return false;
  const edition = v.startsWith("first-edition-") ? "first_edition" :
    v.startsWith("shadowless-") ? "shadowless" : "unlimited";
  if (v.startsWith("unlimited-") && !/\bunlimited\b/i.test(text)) {
    if (p.language !== "en" || /\.{3}|…/.test(text) ||
        !p.sets.some(set => set.length > 3 && text.toLowerCase().includes(set.toLowerCase())) ||
        !text.includes(p.number) || !/\bunl(?:td)?\b/i.test(text)) return false;
    text = text.replace(/\bunl(?:td)?\b/i,"Unlimited");
  }
  const variant = v.endsWith("non-holo") ? "Normal" : v.endsWith("reverse-holo") ? "Reverse Holofoil" : "Holofoil";
  if (variant === "Normal" && /\b(?:holo(?:foil)?|foil|holographic|rev|reverse)\b/i.test(text.replace(/\bnon[- ]?holo(?:foil)?\b/gi, " "))) return false;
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
  if (facts) {
    if (variant === "Normal") sale.title = sale.title.replace(/\bnon[- ]?holo(?:foil)?\b/gi, " ");
    sale.title = normalizeTitle(sale.title,p,facts,rarity,v,label,target.sku);
  }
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

// Keep rare single sales and genuine moves, including at the edges. Only
// hold isolated extremes with evidence on both sides of the date. Raw
// condition varies much more than a single slab grade.
function isolated(sale, peers, label) {
  if (peers.length < 5) return false;
  const prices = [], dates = new Set();
  let earlier = false, later = false;
  for (const other of peers) {
    const diff = other.time - sale.time;
    if (sale === other || Math.abs(diff) > 45 * day) continue;
    if (sale.price <= 2 * other.price && other.price <= 2 * sale.price) return false;
    if (!diff) continue;
    if (diff < 0) earlier = true;
    else later = true;
    dates.add(other.time);
    prices.push(other.price);
  }
  if (!earlier || !later || dates.size < 4) return false;
  const middle = median(prices), factor = label === "RAW" ? 10 : 5;
  return sale.price >= middle * factor || middle >= sale.price * factor;
}

// Legacy receipts only. Keep the original listing and conflict signature.
// These are narrow title aliases, never a source of new grades or prices.
// The canonical card, printing and grade checks still run on the full title.
function historicalTitle(row, target, facts) {
  if (!facts || row.date >= "2024-01-01" || target.product.language !== "en" ||
      /\.{3}|…|[?？]/.test(row.title)) return row;
  const {product:p, variant:v} = target;
  const rarity = facts.rarities?.[p.card];
  let title = row.title;
  // Auction catalogs sometimes print the descriptor between the company
  // and the grade. 8.5 is explicit in both fields. No qualifier is inferred.
  if (row.platform === "Goldin" && row.grade === "8.5" && v === "holo" &&
      /#\d+\b/.test(title) && /\bholo(?:foil)?\b|\bfull art\b/i.test(title)) {
    if (row.grader === "CGC") title = title.replace(/ CGC NM[-/](?:MINT|MT)\+ 8\.5$/i, " CGC 8.5");
    if (row.grader === "BGS") title = title.replace(/ BGS NM-MT\+ 8\.5$/i, " BGS 8.5");
    if (title !== row.title && rarity === "Gold Star" && /\bgold star\b/i.test(title))
      title = title.replace(/\bholo R (?=#\d+\b)/i,"Holo ");
  }
  if (row.platform === "eBay" && row.sale_type === "marketplace") {
    if (row.grader === null && row.grade === null && title.includes(p.number)) {
      if (p.set === "english/aquapolis" && v === "non-holo" && rarity === "Uncommon")
        title = title.replace(/\bold uncommon non holo set aquapolis eng\b/i, "Non Holo Aquapolis ENG");
      if (p.set === "english/evolving-skies" && v === "holo" && facts.products?.[target.sku]?.alternate)
        title = title.replace(/\btcg chase nm pack fresh\b/i, "TCG NM");
      if (p.set === "english/ultra-prism" && v === "holo" && rarity === "Ultra Rare")
        title = title.replace(/\bfull art ultra rare card PL$/i, "Full Art Ultra Rare Card");
    }
    if (row.grader === "PSA") {
      if (p.set === "english/stormfront" && p.number === "103/100" && v === "holo")
        title = title.replace(/\b103\/100 DP Stormfront\b/i, "103/100 Stormfront");
      if (p.set === "english/expedition-base-set" && v === "holo" && title.includes(p.number))
        title = title.replace(/\s+fresh grade$/i, "");
      if (rarity === "Gold Star" && row.grade === "3" && /\bPSA 3\b/i.test(title))
        title = title.replace(/\s+very good$/i,"");
    }
    if (row.grader === "BGS" && row.grade === "9.5" && /\bBGS 9\.5\b/i.test(title)) {
      if (p.set === "english/expedition-base-set" && title.includes(p.number) && v === "holo")
        title = title.replace(/\s+huge swirl$/i,"");
      if (v === "first-edition-holo" && /\b1st edition\b/i.test(title)) {
        if (rarity === "Holo Rare") title = title.replace(/\bholo rare R (?=BGS 9\.5\b)/i,"Holo Rare ");
        if (rarity === "Shining Rare") title = title.replace(/\bR (?=#\d+ BGS 9\.5\b)/i,"");
      }
      if (v === "first-edition-holo" && p.set === "english/team-rocket" && title.includes(p.number))
        title = title.replace(/\b1st edit\b/i, "1st Edition");
    }
  }
  return title === row.title ? row : {...row, title};
}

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
      const listing = row.platform === "TCGplayer" && row.url === null ? id : listingId(row);
      const key = listing && row.platform + "/" + listing;
      const signature = JSON.stringify([target.key, page.pokeinvest_id, row.platform, key, row.date, row.price_usd,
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
    if (!validDate(date) || date < target.released || date < SALE_ARCHIVE_START ||
        !(Date.parse(date) <= now && collected <= now && collected + day >= Date.parse(date)) ||
        !price || (row.sale_type === "best_offer" && !(cents(row.list_price_usd) > price))) {
      count("amountOrDate"); continue;
    }
    if (typeof row.title !== "string" || !row.title.length || row.title.length > 500) { count("title"); continue; }
    const candidate = historicalTitle(row, target, facts[target.product.set]);
    const label = confirmedGrade(candidate, target.product.number);
    if (!label) { count("grade"); continue; }
    if (!matches(target, candidate, label, facts[target.product.set])) { count("identity"); continue; }
    const bucket = daySeriesKey(target.key);
    if (!groups.has(bucket)) groups.set(bucket,{id:source,key:bucket,tracks:new Map()});
    const tracks = groups.get(bucket).tracks;
    if (!tracks.has(label)) tracks.set(label,new Map());
    const dates = tracks.get(label);
    if (!dates.has(date)) dates.set(date,[]);
    dates.get(date).push({price, time:Date.parse(date), platform:row.platform});
  }
  const output = [...groups.values()].sort((a,b)=>a.key.localeCompare(b.key)).map(({id,key,tracks})=>{
    const series = {};
    for (const [label,rows] of [...tracks].sort()) {
      const peers = [...rows.values()].flat();
      const summary = [];
      for (const [date, sales] of [...rows].sort(([a],[b])=>a.localeCompare(b))) {
        const prices = [];
        for (const sale of sales) {
          if (isolated(sale, peers, label)) { count("extreme"); continue; }
          prices.push(sale.price);
          venues[sale.platform] = (venues[sale.platform] || 0) + 1;
          count(label === "RAW" ? "raw" : "graded");
        }
        if (prices.length) summary.push([date,median(prices),prices.length]);
      }
      if (summary.length) series[label] = summary;
    }
    return {id,key,series};
  });
  return {output, counts, venues, unique:receipts.size};
}

// Rebuild the private catalog from a pinned TCGCSV products snapshot.
// Only product facts and title digests are needed, never seller data.
export function catalogEntry(target, item) {
  const p = target.product;
  const data = field => item.extendedData?.find(d => d.name === field)?.value;
  const number = s => s.toUpperCase().replace(/\d+/g, digits => String(Number(digits)));
  const words = s => s.normalize("NFKD").replace(/☆/g,"star").replace(/δ/g,"deltaspecies").toLowerCase().replace(/[^a-z0-9]/g,"");
  const printed = data("Number");
  if (String(item.productId) !== target.sku || item.categoryId !== (p.language === "en" ? 3 : 85) ||
      typeof item.name !== "string" || typeof printed !== "string" ||
      !p.names.some(n => words(n) && words(item.name).startsWith(words(n))) ||
      (number(p.number) !== number(printed) &&
       !(p.set === "english/supreme-victors" && ["143","146"].includes(printed) && p.number === printed + "/147")))
    throw new Error("Conflicting catalog evidence for " + target.sku);
  return {title:titleHash(target,item.name), alternate:/\(Alternate (?:Full Art|Art Secret)\)/.test(item.name),
    basic:data("Stage") === "Basic", hp:Number(data("HP")) || 0};
}

async function addCatalog(facts, pages, folder) {
  const targets = new Map();
  for (const page of pages) {
    const target = identifyTrend(page);
    if (!target || target.sku !== page.tcgplayer_id) throw new Error("Unverified product");
    targets.set(target.sku,target);
  }
  const found = new Set();
  for (const file of (await readdir(folder)).sort()) {
    const match = /^tcgplayer-(3|85)-(\d+)-products$/.exec(file);
    if (!match) continue;
    for (const item of JSON.parse(await readFile(resolve(folder,file),"utf8")).results) {
      const sku = String(item.productId), target = targets.get(sku);
      if (!target) continue;
      if (found.has(sku) || item.categoryId !== Number(match[1]) || item.groupId !== Number(match[2]))
        throw new Error("Duplicate or conflicting catalog product");
      const group = facts[target.product.set].products ??= {};
      group[sku] = catalogEntry(target,item);
      found.add(sku);
    }
  }
  if (found.size !== targets.size) throw new Error("Incomplete catalog");
  return facts;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [pages,approved,metadata,output,folder] = process.argv.slice(2);
  if (!output || resolve(output).startsWith(process.cwd() + sep))
    throw new Error("Write the chart batch to a new private path outside the checkout");
  const facts = await readFile(metadata);
  if (createHash("sha256").update(facts).digest("hex") !== "c8865a6ecafa2b81334ccea8b174673767ff86266a72fc3a7216749a0a00a7d6")
    throw new Error("Unreviewed matching metadata");
  const read = async file => JSON.parse(await readFile(file, "utf8"));
  const sources = await read(pages);
  const metadataBySet = JSON.parse(facts);
  if (!folder) throw new Error("A reviewed directory of product records is required");
  await addCatalog(metadataBySet,sources,folder);
  const stamp = createHash("sha256").update(JSON.stringify(metadataBySet)).digest("hex");
  if (stamp !== "d87ca7ff1058c7391b45f14c92e2ba425f7c545bb78035d690fb9ece062632c4")
    throw new Error("Unreviewed product catalog");
  const result = saleDays(sources, await read(approved), Date.now(), metadataBySet);
  console.log(result.unique, result.counts, result.venues);
  await writeFile(output,JSON.stringify(result.output),{flag:"wx",mode:0o600});
}
