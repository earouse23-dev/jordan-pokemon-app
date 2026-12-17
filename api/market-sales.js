import { chartHistory } from "../lib/trend-cache.js";
import { storedKey, storedProjection, trendTarget } from "../lib/trend-source.js";
import { validTrendLabel, SALES_BUCKET, SEALED_REFERENCE, TOKYO_REFERENCE } from "../lib/market-sales.js";
import { withNativeCors } from "../lib/native-cors.js";
import { cacheDatabase, responseCache } from "../lib/response-cache.js";
import { GUIDE_PRODUCT, publicCardHistory, rawHistoryStart } from "../lib/cardcorpus-guide.js";

const PREFIX = "public-sales:v1:";
const REFERENCE = "market-references:v1:";
const referenceOnly = key => SEALED_REFERENCE.test(key) || TOKYO_REFERENCE.test(key);

async function archivedSales(request, response) {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return response.status(405).json({ error: "Method not allowed" });
  }
  const query = request.query || {};
  // Historical eBay summaries keep the existing sign-in boundary. This
  // branch has no lookup, network refresh or connection to a paid source.
  if (Object.hasOwn(query, "calendar")) {
    response.setHeader("Cache-Control","private, no-store");
    response.setHeader("CDN-Cache-Control","no-store");
    if (Object.keys(query).length !== 3 || typeof query.calendar !== "string" ||
        !GUIDE_PRODUCT.test(query.calendar) || typeof query.print !== "string" || !validTrendLabel(query.track))
      return response.status(400).json({error:"Invalid calendar request"});
    const auth = request.headers?.authorization;
    const denied = () => response.status(401).json({error:"Sign in to view saved sales"});
    if (typeof auth !== "string" || auth.length>8192 || !/^Bearer [\w.-]+$/.test(auth)) return denied();
    const target = trendTarget(query.calendar,query.print), key = storedKey(target);
    const missing = () => response.status(404).json({error:"No saved history"});
    if (!key) return missing();
    try {
      const db = cacheDatabase();
      const {data,error} = await db.auth.getUser(auth.slice(7));
      if (error || !data?.user?.id || data.user.is_anonymous) return denied();
      const entries = await responseCache.read([key],AbortSignal.timeout(2500),db);
      const calendar = storedProjection(target,entries.get(key)?.body,query.track);
      if (calendar) return response.status(200).json(calendar);
      return missing();
    } catch {
      return response.status(503).json({error:"Saved history temporarily unavailable"});
    }
  }
  if (Object.hasOwn(query, "trend")) {
    if (Object.keys(query).length !== 3 || typeof query.trend !== "string" ||
        !GUIDE_PRODUCT.test(query.trend) || typeof query.print !== "string" || !validTrendLabel(query.track))
      return response.status(400).json({ error:"Invalid chart request" });
    const target = trendTarget(query.trend, query.print);
    const raw = rawHistoryStart(query.trend, query.print);
    const index = storedKey(target) ? { stored:true } : {};
    const missing = () => response.status(404).json({ error:"No chart for this printing", raw, ...index });
    if (!target) return missing();
    try {
      const body = await chartHistory(target, query.track, request.headers?.authorization);
      if (body === null) return missing();
      if (body) {
        if (!request.headers?.authorization && !request.headers?.cookie)
          response.setHeader("Cache-Control","public, max-age=300");
        return response.status(200).json({ ...body, raw, ...index });
      }
    } catch { /* Keep details of the archive and authentication private. */ }
    response.setHeader("Retry-After","300");
    return response.status(503).json({ error:"Chart temporarily unavailable" });
  }
  if (Object.hasOwn(query,"guide")) {
    if (typeof query.guide !== "string" || !GUIDE_PRODUCT.test(query.guide) || Object.keys(query).length !== 1)
      return response.status(400).json({ error:"Invalid guide product" });
    const entry = await publicCardHistory(query.guide);
    if (entry.status === 503) {
      response.setHeader("Retry-After","300");
      return response.status(503).json({error:"Market guide unavailable"});
    }
    if (!request.headers?.authorization && !request.headers?.cookie) {
      const seconds = entry.stale ? 300 : Math.max(60, Math.floor(((entry.until || 0) - Date.now()) / 1000));
      response.setHeader("Cache-Control","public, max-age=300");
      response.setHeader("CDN-Cache-Control",`public, max-age=${seconds}, stale-while-revalidate=300`);
    }
    return response.status(entry.status).json(entry.body || {error:"No published product history"});
  }
  const keys = typeof query.keys === "string" ? query.keys.split(",") : [];
  if (!keys.length || keys.length > 16 || new Set(keys).size !== keys.length ||
      keys.some(key => !SALES_BUCKET.test(key) && !referenceOnly(key)) || Object.keys(query).length !== 1) {
    return response.status(400).json({ error: "Invalid market key" });
  }
  try {
    const salesKeys = keys.filter(key => SALES_BUCKET.test(key));
    const referenceKeys = keys.filter(key => referenceOnly(key) ||
      /^en\.\d+\.raw\.0$|^(?:en|ja)\.\d+\.(?:psa|bgs)\.\d+$/.test(key));
    const found = await responseCache.read([
      ...salesKeys.map(key => PREFIX + key), ...referenceKeys.map(key => REFERENCE + key),
    ], AbortSignal.timeout(6000));
    const references = {};
    for (const key of referenceKeys) {
      const series = found.get(REFERENCE + key)?.body?.series;
      if (Array.isArray(series) && series.length) references[key] = series;
    }
    const extra = Object.keys(references).length ? { references } : {};
    function receipts(key) {
      if (referenceOnly(key)) return [];
      const events = found.get(PREFIX + key)?.body || {};
      return Object.entries(events).flatMap(([id, sale]) => id === sale?.id ? [sale] : []);
    }
    if (keys.length > 1) {
      response.setHeader("Cache-Control", "private, max-age=300");
      return response.status(200).json({ buckets: Object.fromEntries(keys.map(key => [key, receipts(key)])), ...extra });
    }
    if (!request.headers?.authorization && !request.headers?.cookie) {
      response.setHeader("Cache-Control", "public, max-age=300");
      response.setHeader("CDN-Cache-Control", "public, max-age=300");
    }
    return response.status(200).json({ sales: receipts(keys[0]), ...extra });
  } catch {
    response.setHeader("Retry-After", "300");
    return response.status(503).json({ error: "Sales archive unavailable" });
  }
}

export default withNativeCors(archivedSales, ["GET"]);
