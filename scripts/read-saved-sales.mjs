// Offline only. No collection, publishing or write access to the retained ledger.
import {createHash} from "node:crypto";
import {storedKey,trendTarget} from "../lib/trend-source.js";

const reviewed = "4a297e6bfa5755669d361839f737e2803394d6d3d576f7224acfe47e5a224da8";
const digest = value => createHash("sha256").update(value).digest("hex");

// Only these previously reviewed English holos. Each product must also match
// the local archive identity, the independent catalog and the listing title.
const products = [509980,516566,517027,517044,517045,517046,590027,534919,
  451834,253265,253266,241673,284137,497606].map(id => {
  const target = trendTarget("t"+id,"unlimited-holo");
  if (!storedKey(target) || target.product.language !== "en" || target.variant !== "holo")
    throw new Error("Check the saved-sale catalog");
  return target;
});

export function savedProduct(c, sale) {
  if (!c || c.pending !== false || c.language !== "en" || c.currency !== "USD" ||
      c.finish !== "holofoil" || c.edition !== "unlimited" || c.variant !== "Holofoil" ||
      c.promoType !== "none" || c.gradeQualifier !== "" || sale.gradeQualifier ||
      sale.printing !== c.variant || sale.language && sale.language !== c.language ||
      (sale.gradingCompany || "") !== c.grader || (sale.grade || "") !== c.grade) return;
  if (c.cardState === "graded") {
    if (c.grader !== "PSA" || !["9","10"].includes(c.grade)) return;
  } else if (c.cardState !== "raw" || c.grade || c.grader) return;
  const hits = products.filter(({sku,product:p}) => p.names.includes(c.name) &&
    p.number === c.number && (p.sets.includes(c.set) ||
      c.set === "151" && p.set === "english/scarlet-violet-151") &&
    (!c.tcgplayerId || c.tcgplayerId === sku));
  return hits.length === 1 ? hits[0] : undefined;
}

export async function readSavedSales(path) {
  const {DatabaseSync} = await import("node:sqlite");
  const db = new DatabaseSync(path,{readOnly:true,allowExtension:false});
  try {
    const source = db.prepare(`select i.context,i.identity,c.checked,c.status,s.sale_id,s.payload
      from inventory i join checks c using(context) join sales s using(context)
      where c.source='sales' and s.source='ebay' order by i.context,s.sale_id`).all();
    if (source.length !== 6620 || digest(JSON.stringify(source)) !== reviewed)
      throw new Error("Unreviewed local archive");
    return source.map(row => {
      const sale = JSON.parse(row.payload);
      if (row.status !== "ok" || new Date(row.checked*1000).toISOString().slice(0,10) !== "2026-12-12" ||
          digest(row.identity) !== row.context || String(sale.providerSaleId) !== row.sale_id)
        throw new Error("Incomplete local history");
      return {context:JSON.parse(row.identity),sale};
    });
  } finally {
    db.close();
  }
}
