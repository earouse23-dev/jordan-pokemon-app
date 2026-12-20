// Use esbuild's actual inputs. Avoid copying server dependencies, workstation
// paths or an entire package directory into the app.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFile(file, "utf8");
const section = (title, text) => title + "\n\n" + text.trim().replaceAll("\r\n", "\n");

export async function packageNotices(metafile, native) {
  // The worker and WASM assets are copied by the build separately.
  const entries = new Set(["tesseract.js", "tesseract.js-core"]);
  if (native) entries.add("@capacitor/ios");
  for (const { inputs } of Object.values(metafile.outputs)) {
    for (const [name, { bytesInOutput }] of Object.entries(inputs)) {
      if (!bytesInOutput) continue;
      // Release staging uses a symlink to the locked installation.
      const match = name.replaceAll("\\", "/").match(/(?:^|\/)node_modules\/(.+)$/);
      if (!match) continue;
      const parts = match[1].split("/node_modules/");
      const child = parts.pop();
      const entry = child.split("/").slice(0, child.startsWith("@") ? 2 : 1).join("/");
      entries.add([...parts, entry].join("/node_modules/"));
    }
  }
  const { packages } = JSON.parse(await read(join(root, "package-lock.json")));
  const sections = [];
  for (const entry of [...entries].sort()) {
    const key = "node_modules/" + entry;
    const locked = packages[key];
    if (!locked?.integrity || locked.dev)
      throw new Error("Review an unexpected runtime dependency");
    const path = join(root, key);
    const info = JSON.parse(await read(join(path, "package.json")));
    if (info.version !== locked.version)
      throw new Error("Install locked dependencies before packing notices");
    const names = (await readdir(path)).filter((n) =>
      /^(?:licen[cs]e|notice|copyrightnotice|copying)(?:\.(?:txt|md))?$/i.test(n),
    ).sort();
    if (!names.length) throw new Error("Missing notice for " + info.name);
    const text = await Promise.all(names.map((n) => read(join(path, n))));
    sections.push(section(info.name + " " + info.version, text.join("\n")));
  }
  sections.push(section("Cardmarket trend snapshots adapted from ZyzyThePizi/pokemon-price-data\nhttps://github.com/ZyzyThePizi/pokemon-price-data/tree/7fe24f246be6f43f0623ffa62ed388d1f6bcb141",
    await read(join(root, "scripts/pokemon-price-data.LICENSE"))));
  sections.push(section("Ungraded TCGplayer daily averages and French eBay monthly guides adapted from TCGdex/price-history\nhttps://github.com/tcgdex/price-history/tree/a1edbb96a4d5eac727bf77ab6bd2a28fadc919b5",
    await read(join(root, "scripts/tcgdex-price-history.LICENSE"))));
  sections.push(section("Card text checks adapted from TCGdex/cards-database\nhttps://github.com/tcgdex/cards-database/tree/53ef0d2faf7edbc273d84412fcded747402bd8e2",
    await read(join(root, "scripts/tcgdex-cards.LICENSE"))));
  sections.push(section("2021 TCGplayer market snapshots adapted from wjsutton/pokemon_tcg_stockmarket\nhttps://github.com/wjsutton/pokemon_tcg_stockmarket/tree/2a0c5fa997ee04c7c61380c3e64498fc3da0ea81\nhttps://github.com/wjsutton/top_pkmn_tcg/tree/e6b654eb32f439a4d44f64d20be66253648e6e4a",
    await read(join(root, "scripts/stockmarket.LICENSE"))));
  sections.push(section("Historical sale medians adapted from Aidan Kaiser, psa-grading-standards\nhttps://github.com/aidank1234/psa-grading-standards/tree/6f3c0a0500676deceb70a9a9166e04feb8b498a2\nPrinting keys adapted from CardCorpus (CC BY 4.0)\nhttps://www.cardcorpus.com/docs/download\nhttps://creativecommons.org/licenses/by/4.0/",
    await read(join(root, "scripts/psa-grading-standards.LICENSE"))));
  sections.push(section("2024 eBay Germany sales · © 2026 Heck et al., PLOS One, S1 Data\nhttps://doi.org/10.1371/journal.pone.0334289.s001",
    "CC BY 4.0 · https://creativecommons.org/licenses/by/4.0/\nSelected completed sales, matched to printings, dates normalized and duplicates removed."));
  if (native) {
    sections.push(section("Capacitor Swift Package Manager", await read(join(root, "ios/CapacitorSwift.LICENSE"))));
    sections.push("Capacitor includes Apache Cordova components under the Apache License, Version 2.0. See assets/ocr/CORE-LICENSE.txt.");
  }
  return sections.join("\n\n--------------------\n\n") + "\n";
}
