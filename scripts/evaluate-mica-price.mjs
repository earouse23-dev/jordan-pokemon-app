import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { latestEbaySoldValuation, micaSlabPrice } from "../lib/pricing.js";

// Replay private /api/sales snapshots with {lookup, body} using only evidence
// that existed before each target day, including the provider's corrections.
const directory = process.argv[2];
if (!directory) throw new Error("Provide the directory of sales snapshots.");
const verifiedTypes = new Set(["auction", "fixed_price", "best_offer_accepted"]);
const pairs = [];
let targets = 0;
const contexts = [];
for (const file of (await readdir(directory)).filter(name => /^sales\d+\.json$/.test(name)).sort()) {
  const { lookup, body } = JSON.parse(await readFile(path.join(directory, file), "utf8"));
  const context = { ...lookup, qualifier: lookup.gradeQualifier, identityStatus: "exact", canonicalId: lookup.clientId };
  const rows = (body.sales || []).filter(row => verifiedTypes.has(row.saleType));
  const seen = new Set();
  const start = pairs.length;
  for (const target of rows) {
    const saleId = new URL(target.sourceUrl).pathname.split("/").pop();
    if (seen.has(saleId) || !(target.amount > 0)) continue;
    seen.add(saleId);
    targets++;
    const day = target.soldAt.slice(0, 10);
    const now = Date.parse(day + "T00:00:00Z");
    const prior = rows.filter(row => row.soldAt.slice(0, 10) < day &&
      Date.parse(row.ingestedAt) < now && (!row.updatedAt || Date.parse(row.updatedAt) < now));
    const options = { now, validatedContext: body.validatedContext };
    const estimate = micaSlabPrice(prior, context, options);
    if (!estimate) continue;
    const latest = latestEbaySoldValuation(prior, context, options).estimate;
    if (!(latest > 0)) throw new Error("Priced target without last-sale baseline");
    pairs.push([estimate.amount, latest].map(value => Math.abs(value - target.amount) / target.amount * 100));
  }
  contexts.push({ name: lookup.name, set: lookup.set, grader: lookup.grader, grade: lookup.grade, scored: pairs.length - start });
}
const errors = [0, 1].map(column => {
  const v = pairs.map(pair => pair[column]).sort((a, b) => a - b);
  if (!v.length) return null;
  return { median: (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2, p90: v[Math.ceil(v.length * 0.9) - 1] };
});
console.log(JSON.stringify({ targets, scored: pairs.length, abstained: targets - pairs.length, mica: errors[0], lastSale: errors[1], contexts }, null, 2));
