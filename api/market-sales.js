import { SALES_BUCKET } from "../lib/market-sales.js";
import { withNativeCors } from "../lib/native-cors.js";
import { responseCache } from "../lib/response-cache.js";

const PREFIX = "public-sales:v1:";

async function archivedSales(request, response) {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return response.status(405).json({ error: "Method not allowed" });
  }
  const query = request.query || {};
  const keys = typeof query.keys === "string" ? query.keys.split(",") : [];
  if (!keys.length || keys.length > 16 || new Set(keys).size !== keys.length ||
      keys.some(key => !SALES_BUCKET.test(key)) || Object.keys(query).length !== 1) {
    return response.status(400).json({ error: "Invalid market key" });
  }
  try {
    const found = await responseCache.read(keys.map(key => PREFIX + key), AbortSignal.timeout(6000));
    function receipts(key) {
      const events = found.get(PREFIX + key)?.body || {};
      return Object.entries(events).flatMap(([id, sale]) => id === sale?.id ? [sale] : []);
    }
    if (keys.length > 1) {
      response.setHeader("Cache-Control", "private, max-age=300");
      return response.status(200).json({ buckets: Object.fromEntries(keys.map(key => [key, receipts(key)])) });
    }
    if (!request.headers?.authorization && !request.headers?.cookie) {
      response.setHeader("Cache-Control", "public, max-age=300");
      response.setHeader("CDN-Cache-Control", "public, max-age=1800, stale-while-revalidate=300");
    }
    return response.status(200).json({ sales: receipts(keys[0]) });
  } catch {
    response.setHeader("Retry-After", "300");
    return response.status(503).json({ error: "Sales archive unavailable" });
  }
}

export default withNativeCors(archivedSales, ["GET"]);
