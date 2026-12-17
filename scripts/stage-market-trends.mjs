// Offline. Read already-downloaded public MCP/REST price-history responses,
// keep just the chart rows. Always write outside the repository and review
// the proposed identifiers, ranges and digest before publication.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { normalizeTrend } from "../lib/trend-source.js";

const [source, destination] = process.argv.slice(2);
if (!source || !destination || path.resolve(destination).startsWith(process.cwd() + path.sep))
  throw new Error("Supply the private input directory and a new private output path outside the checkout");
const rows = new Map(), held = new Set(), conflicts = new Set(), codes = new Map();
let omitted = 0;
for (const file of fs.readdirSync(source).sort().filter(name => /^(?:get_price_history-[0-9a-f]{10,64}|rest-[1-9]\d{0,9})\.(data|json)$/.test(name))) {
  const input = path.join(source, file);
  if (fs.lstatSync(input).isSymbolicLink() || fs.statSync(input).size > 4000000) throw new Error("Bad input");
  const raw = JSON.parse(fs.readFileSync(input, "utf8"));
  const quote = raw.result?.structuredContent || raw;
  const parsed = normalizeTrend(quote);
  if (!parsed) {
    held.add(String(quote.pokeinvest_id || file));
    continue;
  }
  const { key, id } = parsed.body;
  if (codes.has(id) && codes.get(id) !== key) {
    conflicts.add(key);
    conflicts.add(codes.get(id));
  }
  codes.set(id, key);
  if (rows.has(key)) {
    if (JSON.stringify(rows.get(key)) !== JSON.stringify(parsed.body)) conflicts.add(key);
    continue;
  }
  omitted += Object.values(quote.grades).reduce((n, t) => n+t.length,0) -
    Object.values(parsed.body.series).reduce((n,t) => n+t.length,0);
  rows.set(key, parsed.body);
}
for (const key of conflicts) rows.delete(key);
if (!rows.size) throw new Error("No validated printings");
const payload = JSON.stringify([...rows.values()].sort((a,b) => a.key.localeCompare(b.key)),null,0) + "\n";
fs.writeFileSync(destination,payload,{ mode:0o600, flag:"wx" });
console.log(JSON.stringify({ printings:rows.size, held:[...held], conflicts:[...conflicts], omitted, sha256:createHash("sha256").update(payload).digest("hex") }));
