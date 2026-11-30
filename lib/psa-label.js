// These are PSA's printed set names and their catalog equivalents.
const legacySets = [
  {
    year: "2004",
    series: "JAPANESE",
    label: "MOVIE COMM. VS PACK",
    catalog: "Movie Commemoration VS Pack: Sky-Splitting Deoxys",
    language: "ja",
    plainTitle: true,
  },
  {
    year: "2008",
    series: "JAPANESE",
    label: "STORMFRONT",
    catalog: "Intense Fight in the Destroyed Sky",
    language: "ja",
  },
  {
    year: "2006",
    series: "EX",
    label: "DRAGON FRONTIERS",
    catalog: "Dragon Frontiers",
    language: "en",
  },
];

// The header, label title, issue line and printed number identify a printing.
// These are printing aliases. No certification number or owner is part of the key.
const reviewedLabels = [
  ["2000 P.M. JAPANESE NEO 3", "250", "HO-OH-HOLO", "", 128475, "Ho-Oh", "Awakening Legends", "ja", "holofoil", "unlimited", "none", ""],
  ["2015 P.M. JAPANESE XY", "065", "FA/MEWTWO EX-SECRET", "RED FLASH-1ST EDITION", 47414, "Mewtwo EX", "XY8-Br: Red Flash", "ja", "holofoil", "first_edition", "none", "065/059"],
  ["2016 POKEMON JAPANESE", "092", "FA/BLASTOISE EX", "EXP.20TH ANNIV-1ST ED.", 54067, "Blastoise EX", "CP6: Expansion Pack 20th Anniversary", "ja", "holofoil", "first_edition", "none", "092/087"],
  ["2023 POKEMON SV-P JP", "067", "UMBREON", "YU NAGABA X PCG CAMPAIGN", 60642, "Umbreon", "SV-P Promotional Cards", "ja", "holofoil", "unlimited", "promo", "067/SV-P"],
  ["2023 POKEMON SVP EN", "085", "PIKACHU/GREY FELT HAT", "POKEMON X VAN GOGH", 17662, "Pikachu with Grey Felt Hat", "SV: Scarlet & Violet Promo Cards", "en", "non_holo", "unlimited", "promo", "085"],
];

function reviewedLabel(lines) {
  const header = /^(.+?)\s+#(\d{3})$/.exec(lines[0]);
  const title = /^(.+?)\s+(GEM MT|MINT)$/.exec(lines[1]);
  const issue = /^(.*?)\s*(10|9)$/.exec(lines[2]);
  const cert = /(?:^|\s)(\d{8,10})$/.exec(lines[3]);
  if (!header || !title || !issue || !cert || (title[2] === "MINT" ? issue[2] !== "9" : issue[2] !== "10") ||
      /(?:^|\W)(?:OC|MC|ST|PD|OF|MK|AUTO|QUALIFIED|AUTOGRAPH)(?:$|\W)/.test(lines.join(" "))) return null;
  // OCR sometimes reads a horizontal rule as punctuation on a grade-only
  // line. Preserve letters and numbers so a designation cannot disappear.
  const issueText = value => value.replace(/^[=—– -]+$/, "").replace(/\./g, " ").replace(/\s+/g, " ").trim();
  const row = reviewedLabels.find(([series, number, name, set]) => series === header[1] && number === header[2] &&
    name === title[1] && issueText(set) === issueText(issue[1]));
  if (!row) return null;
  const [, collectorNumber, labelName, setName, catalogId, name, catalogSet, language, finish, edition, promoType, catalogNumber] = row;
  return { collectorNumber, labelName, setName: setName || header[1], catalogId, catalogNumber, name, catalogSet,
    language, finish, edition, promoType, cardState: "graded", grader: "PSA", grade: Number(issue[2]),
    gradeQualifier: "", certificationNumber: cert[1] };
}

export function parseLegacyPsaLabel(text) {
  if (typeof text !== "string" || text.length > 320) return null;
  const lines = text
    .toUpperCase()
    .trim()
    .split(/\n+/)
    .map((line) => line.trim());
  if (lines.length !== 4) return null;
  const reviewed = reviewedLabel(lines);
  if (reviewed) return reviewed;
  const header = /^(\d{4}) POK[EÉ]MON (JAPANESE|EX)\s+#(\d{1,3})$/.exec(
    lines[0],
  );
  const title = /^([A-Z][A-Z '.-]+?)\s+(GEM MT|MINT)$/.exec(lines[1]);
  // The isolated set-line crop can include a vertical slab border before the text.
  const issue = /^(?:\|\s+)?([A-Z .]+?)(-1ST ED\.?)?\s+(10|9)$/.exec(lines[2]);
  const cert = /^(?:[^A-Z0-9]*|[TIF |0-9=-]{0,14}\s+)(\d{8,10})$/.exec(
    lines[3],
  );
  if (
    !header ||
    !title ||
    !issue ||
    !cert ||
    (title[2] === "GEM MT" ? issue[3] !== "10" : issue[3] !== "9")
  )
    return null;
  const set = legacySets.find(
    (row) =>
      row.year === header[1] &&
      row.series === header[2] &&
      row.label === issue[1],
  );
  if (!set || (issue[2] && set.language !== "ja")) return null;
  const holo = title[1].endsWith("-HOLO");
  if (set.plainTitle ? holo : !holo) return null;
  const name = holo ? title[1].slice(0, -5) : title[1];
  if (!name || /(?:^|[- ])(?:REVERSE|REV|AUTO|OC|MC|ST|PD|OF|MK)(?:[- ]|$)/.test(name)) return null;
  return {
    name,
    labelName: title[1],
    setName: set.label,
    catalogSet: set.catalog,
    collectorNumber: header[3],
    language: set.language,
    cardState: "graded",
    grader: "PSA",
    grade: Number(issue[3]),
    gradeQualifier: "",
    certificationNumber: cert[1],
    finish: holo ? "holofoil" : null,
    edition: issue[2] ? "first_edition" : null,
    promoType: null,
  };
}

export function legacyCatalogIdentity(identity) {
  const setName = String(identity.setName || "")
    .toUpperCase()
    .replace(/\s*-\s*1ST ED\.?$/, "");
  const set = legacySets.find(
    (row) => row.language === identity.language && row.label === setName,
  );
  const title = String(identity.labelName || "")
    .toUpperCase()
    .replace(/^(?:19|20)\d{2} POK[EÉ]MON (?:JAPANESE|EX)\s+/, "");
  if (
    !set ||
    identity.grader !== "PSA" ||
    identity.cardState !== "graded" ||
    !/^[A-Z][A-Z '.-]+-HOLO$/.test(title)
  )
    return null;
  return {
    ...identity,
    catalogSet: set.catalog,
    name: title.slice(0, -5),
    collectorNumber: String(identity.collectorNumber || ""),
  };
}

export function matchesLegacyPsaCard(identity, card) {
  const printed = String(identity.collectorNumber || "")
    .replace(/^#/, "")
    .split("/");
  const number = String(card.number || "").split("/");
  return (
    card.language === identity.language &&
    card.set?.toLowerCase() === identity.catalogSet.toLowerCase() &&
    card.name?.replace(/’/g, "'").replace(/\s*δ$/u, "").toUpperCase() === identity.name &&
    printed.length <= 2 &&
    printed.every(
      (part, i) => /^\d+$/.test(part) && Number(part) === Number(number[i]),
    )
  );
}

// Match the standard Japanese issue only when the slab names a supported set,
// the exact holo title and numbered printing, with no special designation.
export function standardLegacyHolo(identity, card) {
  const set = legacySets.find(
    (row) => row.language === "ja" && !row.plainTitle && row.catalog === card.set,
  );
  const title = String(identity.labelName || "")
    .toUpperCase()
    .replace(/^2008 POK[EÉ]MON JAPANESE\s+/, "");
  const setName = String(identity.setName || "")
    .toUpperCase()
    .replace(/\s*-\s*1ST ED\.?$/, "");
  const number = String(identity.collectorNumber || "")
    .replace(/^#/, "")
    .split("/");
  const catalogNumber = String(card.number || "").split("/");
  return Boolean(
    set &&
    setName === set.label &&
    identity.language === set.language &&
    card.language === set.language &&
    identity.grader === "PSA" &&
    identity.cardState === "graded" &&
    title === card.name.toUpperCase() + "-HOLO" &&
    number.every(
      (part, i) =>
        /^\d+$/.test(part) && Number(part) === Number(catalogNumber[i]),
    ) &&
    !identity.promoInfo &&
    !(identity.printingHints || []).some((hint) =>
      /promo|stamp|staff|prerelease|reverse/i.test(hint),
    ),
  );
}

// The Japanese VS half deck has a fixed printing for this numbered card.
// Keep label observations separate from the cataloged finish and edition.
export function legacyDeckPrinting(identity, card) {
  if (identity?.catalogSet !== "Movie Commemoration VS Pack: Sky-Splitting Deoxys" || identity.setName !== "MOVIE COMM. VS PACK" ||
      identity.cardState !== "graded" || identity.grader !== "PSA" || identity.language !== "ja" ||
      identity.labelName !== "SKY'S RAYQUAZA" || identity.name !== identity.labelName ||
      identity.edition || identity.finish || identity.promoType || identity.promoInfo ||
      identity.printingHints?.length || card.variantOptions?.length > 1 || card.number !== "003/019" || !matchesLegacyPsaCard(identity, card)) return null;
  return { finish: "non_holo", edition: "unlimited", promoType: "none" };
}

// A local identifier can reopen an already-owned copy. It supplies no issuer attestation.
export function savedPsaCopy(items, qr, label) {
  const cert = qr || label?.certificationNumber;
  if (!cert || (label && label.certificationNumber !== cert)) return null;
  const copies = items.filter(item => item.uid && item.gradingCompany === "PSA" &&
    item.certificationNumber === cert && Number(item.quantity) === 1 && ["owned", "listed"].includes(item.status));
  if (copies.length !== 1) return null;
  const item = copies[0];
  if (label) {
    if (String(item.grade) !== String(label.grade) || item.gradeQualifier ||
        item.name.trim().toLowerCase() !== label.name.trim().toLowerCase()) return null;
    if (label.providerId) {
      if (![item.id, item.externalIds?.tcgdex].includes(label.providerId)) return null;
    } else if ((label.catalogSet || label.setName) !== item.set || label.language !== item.language ||
        Number(label.collectorNumber) !== Number(String(item.number).split("/")[0]) ||
        (label.edition && label.edition !== item.edition) || (label.finish && label.finish !== item.finish)) return null;
  }
  return item;
}
