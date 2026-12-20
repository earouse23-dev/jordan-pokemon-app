// All lookups are for an explicitly opened market chart. Anonymous readers
// can only read the archive. There is no key, provider proxy, retry loop,
// background catalog walk or connection to Mica's paid request ledger.
import { cacheDatabase, cacheKey, responseCache } from "./response-cache.js";
import { daySeriesKey, normalizeTrend, trendProjection } from "./trend-source.js";

const DAY = 86_400_000;
const LIMIT = 32; // Below the 50/day public REST ceiling, shared across instances.
const QUOTA = "market-trends:public-rest:rolling:v1";
const MAX = 2_000_000;
const iso = n => new Date(n).toISOString();

async function claim(database, key) {
  const token = crypto.randomUUID();
  const hash = await cacheKey(key);
  const { data, error } = await database.rpc("claim_provider_cache", {
    p_key:hash, p_token:token,
  }).abortSignal(AbortSignal.timeout(2500));
  if (error || data !== true) return null;
  return async (fields, release = true) => {
    const { data:row, error:failure } = await database.from("provider_response_cache")
      .update(release ? { ...fields, refresh_until:null, refresh_token:null } : fields)
      .eq("cache_key", hash).eq("refresh_token", token).select("cache_key")
      .abortSignal(AbortSignal.timeout(2500)).maybeSingle();
    return !failure && row?.cache_key === hash;
  };
}

async function read(database, key) {
  return (await responseCache.read([key], AbortSignal.timeout(3000), database)).get(key);
}

// Reserve before any network call. Keep the short database lease until the
// response so even two concurrent misses cannot race a 429. Failed leases
// expire automatically and failed requests still consume their slot.
async function reserve(database, sku, now) {
  const commit = await claim(database, QUOTA);
  if (!commit) return null;
  const body = (await read(database, QUOTA))?.body;
  const ledger = body && !Object.keys(body).length ? [] : body?.calls;
  if (!Array.isArray(ledger) || ledger.length > LIMIT ||
      ledger.some(row => !Array.isArray(row) || !Number.isSafeInteger(row[0]) ||
        row[0] > now + 60000 || !/^[1-9]\d{0,9}$/.test(row[1]))) return null;
  const calls = ledger.filter(([stamp]) => stamp > now - DAY);
  if (calls.length >= LIMIT || calls.some(([,id]) => id === sku)) {
    await commit({ expires_at:iso(calls.length >= LIMIT ? Math.min(...calls.map(row => row[0])) + DAY : now) });
    return null;
  }
  calls.push([now, sku]);
  if (!await commit({ body:{ calls }, fetched_at:iso(now) }, false)) return null;
  return async blocked => commit({ expires_at:iso(blocked ? now + DAY : now) });
}

async function lookup(sku, finish, request) {
  let response;
  try {
    response = await request("https://www.pokeinvest.io/api/price-history/" + sku, {
      credentials:"omit", redirect:"error", signal:AbortSignal.timeout(7200),
      headers:{ Accept:"application/json" },
    });
    if (!response.ok || !response.body || !/^application\/json\b/i.test(response.headers.get("content-type")) ||
        Number(response.headers.get("content-length")) > MAX) {
      await response.body?.cancel();
      if (response.status === 404) return null;
      throw new Error("Market history unavailable");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX) throw new Error("Oversized history");
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
    return data?.tcgplayer_id === sku ? normalizeTrend(data)?.body || null : null;
  } finally {
    await finish([401,403,429].includes(response?.status));
  }
}

// The reporting cadence can change between updates. An omitted date
// may still have an earlier estimate. Only replace a matching date.
export function combineTrends(previous, next) {
  if (!previous?.series) return next;
  if (previous.id !== next.id || previous.key !== next.key) return null;
  const series = { ...previous.series };
  for (const [grade, rows] of Object.entries(next.series)) {
    const byDay = new Map((series[grade] || []).map(row => [row[0],row]));
    for (const row of rows) byDay.set(row[0],row);
    if (byDay.size > 4000) return null;
    series[grade] = [...byDay.values()].sort((a,b) => a[0].localeCompare(b[0]));
  }
  const merged = { ...next, series };
  if (Object.keys(series).length > 160 || JSON.stringify(merged).length > 512_000) return null;
  return merged;
}

export async function chartHistory(target, track, authorization, database = cacheDatabase(), request = fetch) {
  const { key, sku } = target;
  // Fetch both optional chart series in a single local read, even for
  // signed-out visitors. Daily statistics never make a provider request.
  const dailyKey = daySeriesKey(key);
  const rows = await responseCache.read([key,dailyKey], AbortSignal.timeout(3000), database);
  const saved = rows.get(key), days = rows.get(dailyKey)?.body;
  const previous = trendProjection(target, saved?.body, track, days);
  if (previous && !(saved?.expires > Date.now())) previous.stale = true;
  if (saved?.expires > Date.now() || typeof authorization !== "string" ||
      authorization.length > 8192 || !/^Bearer [\w.-]+$/.test(authorization)) return previous;
  try {
    const { data, error } = await database.auth.getUser(authorization.slice(7));
    if (error || !data?.user?.id || data.user.is_anonymous) return previous;
    const release = await claim(database, key);
    if (!release) return previous ?? undefined;
    const now = Date.now();
    const finish = await reserve(database, sku, now);
    if (!finish) {
      await release({});
      return previous ?? undefined;
    }
    const next = await lookup(sku, finish, request);
    const body = next?.key === key && combineTrends(saved?.body, next);
    if (!body) {
      // A different edition returned for a shared numeric ID is a miss.
      await release({ expires_at:iso(now + DAY) });
      return previous;
    }
    if (!await release({ body, fetched_at:iso(now), expires_at:iso(now + 7*DAY) })) return previous ?? undefined;
    return trendProjection(target, body, track, days);
  } catch {
    return previous ?? undefined;
  }
}
