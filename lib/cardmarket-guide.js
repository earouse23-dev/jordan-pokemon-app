const FEED = "https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json";
const MAX_BYTES = 32 * 1024 * 1024;
const DAY = 86_400_000;
const fields = ["avg", "low", "trend", "avg1", "avg7", "avg30"].flatMap(key => [key, key + "-holo"]);

async function readFeed() {
  const response = await fetch(FEED, {
    redirect: "error", credentials: "omit", signal: AbortSignal.timeout(15_000),
    headers: { Accept: "application/json" },
  });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error("Guide download unavailable");
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error("Guide exceeds size limit");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  const asOf = Date.parse(data.createdAt);
  if (data.version !== 1 || typeof data.createdAt !== "string" || !/(?:Z|[+-]\d\d:?\d\d)$/.test(data.createdAt) ||
      !Number.isFinite(asOf) || asOf > Date.now() + 300_000 ||
      !Array.isArray(data.priceGuides) || !data.priceGuides.length || data.priceGuides.length > 250_000) {
    throw new Error("Unexpected Cardmarket guide");
  }
  const shards = Array.from({length:64}, () => ({}));
  let imported = 0;
  for (const row of data.priceGuides) {
    if (row?.idCategory !== 51 || !Number.isSafeInteger(row.idProduct) || row.idProduct <= 0) continue;
    const prices = Object.fromEntries(fields.filter(field => Number.isFinite(row[field]) && row[field] > 0)
      .map(field => [field, row[field]]));
    if (!Object.keys(prices).length) continue;
    shards[row.idProduct % 64][row.idProduct] = prices;
    imported++;
  }
  if (!imported) throw new Error("Guide contains no singles with prices");
  return { asOf: new Date(asOf).toISOString(), shards };
}

let saved, pending, nextCheck = 0;
export async function publicGuideShard(index) {
  if (Date.now() >= nextCheck && !pending) {
    pending = readFeed().then(feed => {
      if (!saved || feed.asOf >= saved.asOf) saved = feed;
      // Use publication time. A cold start just before the daily update
      // must not keep yesterday's guide on the CDN for another 24 hours.
      nextCheck = Math.max(Date.now() + 3_600_000, Math.min(Date.now() + DAY, Date.parse(saved.asOf) + DAY));
    }).catch(() => {
      nextCheck = Date.now() + 300_000;
    }).finally(() => { pending = null; });
  }
  await pending;
  if (!saved) return null;
  return {
    body: { asOf: saved.asOf, currency: "EUR", products: saved.shards[index] },
    maxAge: Math.max(1, Math.floor((nextCheck - Date.now()) / 1000)),
  };
}
