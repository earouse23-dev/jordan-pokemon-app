import { createClient } from "@supabase/supabase-js";
import { serverEnvironment } from "./env.js";

function cacheDatabase() {
  const config = serverEnvironment();
  return config.supabaseUrl && config.supabaseSecretKey
    ? createClient(config.supabaseUrl, config.supabaseSecretKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;
}
const cacheKey = async (key) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");

function delay(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

function denied(code, status = 503) {
  return Object.assign(new Error("Provider request allowance unavailable"), {
    code,
    status,
  });
}

export function requestCreditBound(input) {
  const url = new URL(input);
  if (url.origin !== "https://api.pkmnprices.com")
    throw denied("invalid_provider_url");
  if (/^\/v1\/(?:cards|sealed)\/\d+$/.test(url.pathname)) return 1;
  if (/^\/v1\/cards\/\d+\/population$/.test(url.pathname) && !url.search) return 1;
  const history = /^\/v1\/(?:cards|sealed)\/\d+\/prices\/history$/.test(
    url.pathname,
  );
  const list = /^\/v1\/(?:cards|sealed)$/.test(url.pathname);
  const listings =
    /^\/v1\/cards\/\d+\/listings\/(?:ebay|tcgplayer|cardmarket)$/.test(
      url.pathname,
    );
  const amount = Number(url.searchParams.get(list ? "per_page" : "limit"));
  if (
    (!history && !list && !listings) ||
    !Number.isInteger(amount) ||
    amount < 1 ||
    amount > (history ? 365 : 20)
  )
    throw denied("unbounded_provider_request");
  return amount;
}

export async function claimPkmnPricesCredits(database, credits, signal) {
  if (!Number.isInteger(credits) || credits < 1 || credits > 365)
    throw denied("invalid_provider_credit_bound");
  // ponytail: one slot per 1.25s with a 10s outbound deadline, leaving delivery-lag
  // headroom below the account-wide
  // 60/min ceiling. Reuse the existing ledger and compare-and-set rate fields.
  for (let attempt = 0; attempt < 30; attempt++) {
    signal?.throwIfAborted();
    const initialized = await database.rpc("reserve_provider_daily_credits", {
      p_provider: "pkmnprices",
      p_daily_budget: 20_000,
      p_requested: 0,
    });
    if (initialized.error) throw denied("provider_budget_unavailable");
    const read = await database
      .from("provider_sync_status")
      .select("updated_at,rate_limit_resets_at")
      .eq("provider", "pkmnprices")
      .single();
    if (read.error || !read.data)
      throw denied("provider_rate_limit_unavailable");
    const now = Date.parse(read.data.updated_at),
      reset = read.data.rate_limit_resets_at;
    if (
      !Number.isFinite(now) ||
      (reset !== null && !Number.isFinite(Date.parse(reset)))
    )
      throw denied("provider_rate_limit_unavailable");
    const wait = reset === null ? 0 : Date.parse(reset) - now;
    if (wait > 0) {
      await delay(Math.min(wait, 1250), signal);
      continue;
    }
    let update = database
      .from("provider_sync_status")
      .update({
        rate_limit_remaining: 0,
        rate_limit_resets_at: new Date(now + 1250).toISOString(),
      })
      .eq("provider", "pkmnprices");
    update =
      reset === null
        ? update.is("rate_limit_resets_at", null)
        : update.eq("rate_limit_resets_at", reset);
    const claimed = await update.select("provider");
    if (claimed.error) throw denied("provider_rate_limit_unavailable");
    if (claimed.data?.length !== 1) continue;
    signal?.throwIfAborted();
    const reserved = await database.rpc("reserve_provider_daily_credits", {
      p_provider: "pkmnprices",
      p_daily_budget: 20_000,
      p_requested: credits,
    });
    if (reserved.error || Number(reserved.data) !== credits)
      throw denied("provider_daily_budget_reached", 429);
    signal?.throwIfAborted();
    return;
  }
  throw denied("provider_rate_limited", 429);
}

export const pkmnPricesRequests = {
  cache: new Map(),
  pending: new Map(),
  async claimCache(key, signal) {
    const database = cacheDatabase();
    if (!database) return true;
    for (let attempt = 0; attempt < 60; attempt++) {
      signal?.throwIfAborted();
      const token = crypto.randomUUID();
      const { data, error } = await database.rpc("claim_provider_cache", {
        p_key: await cacheKey(key),
        p_token: token,
      });
      if (error) throw denied("provider_cache_unavailable");
      if (data === true) return token;
      const cached = await this.readCache(key);
      if (cached?.expires > Date.now()) return false;
      await delay(300, signal);
    }
    throw denied("provider_cache_busy");
  },
  async readCaches(keys, signal) {
    const unique = [...new Set(keys)].slice(0, 96);
    if (!unique.length) return new Map();
    const database = cacheDatabase();
    if (!database) return new Map(unique.filter(key => this.cache.has(key)).map(key => [key, this.cache.get(key)]));
    const hashes = await Promise.all(unique.map(cacheKey));
    const { data, error } = await database.from("provider_response_cache")
      .select("cache_key,body,fetched_at,expires_at").in("cache_key", hashes).abortSignal(signal);
    if (error) throw denied("provider_cache_unavailable");
    const rows = new Map((data || []).map(row => [row.cache_key, row]));
    return new Map(unique.flatMap((key, index) => {
      const row = rows.get(hashes[index]);
      return row ? [[key, { body: row.body, fetchedAt: Date.parse(row.fetched_at), expires: Date.parse(row.expires_at) }]] : [];
    }));
  },
  async readCache(key, { freshOnly = false } = {}) {
    const database = cacheDatabase();
    if (!database) return null;
    let query = database
      .from("provider_response_cache")
      .select("body,fetched_at,expires_at")
      .eq("cache_key", await cacheKey(key));
    // A partial archive can contain thousands of rows. Leave it in the
    // database until the worker that holds the lease resumes its cursor.
    if (freshOnly) query = query.gt("expires_at", new Date().toISOString());
    const { data, error } = await query.maybeSingle();
    if (error) throw denied("provider_cache_unavailable");
    return data
      ? {
          body: data.body,
          fetchedAt: Date.parse(data.fetched_at),
          expires: Date.parse(data.expires_at),
        }
      : null;
  },
  async saveCache(key, body, token, { pending = false, hold = false, ttlMs = 86_400_000 } = {}) {
    const database = cacheDatabase();
    if (!database) return;
    const result = await database
      .from("provider_response_cache")
      .update({
        body,
        fetched_at: new Date().toISOString(),
        expires_at: new Date(
          pending
            ? Date.now()
            : Date.now() + ttlMs,
        ).toISOString(),
        refresh_until: hold
          ? new Date(Date.now() + 20_000).toISOString()
          : null,
        refresh_token: hold ? token : null,
      })
      .eq("cache_key", await cacheKey(key))
      .eq("refresh_token", token)
      .select("cache_key");
    if (result.error || result.data?.length !== 1)
      throw denied("provider_cache_write_failed");
  },
  async releaseCache(key, token) {
    const database = cacheDatabase();
    if (!database) return;
    await database
      .from("provider_response_cache")
      .update({ refresh_until: null, refresh_token: null })
      .eq("cache_key", await cacheKey(key))
      .eq("refresh_token", token);
  },
  async recordUsage(url, status, body, error, creditDay) {
    const database = cacheDatabase();
    if (!database) return;
    await database.rpc("record_provider_request_usage", {
      p_request_key: crypto.randomUUID(),
      p_endpoint: new URL(url).pathname,
      p_reserved: requestCreditBound(url),
      p_returned: Array.isArray(body?.data)
        ? body.data.length
        : status === 200
          ? 1
          : null,
      p_status: status,
      p_error: error || null,
      p_credit_day: creditDay || new Date().toISOString().slice(0, 10),
    });
  },
  async authenticate(request, response, config = serverEnvironment()) {
    response.setHeader("Cache-Control", "no-store");
    const token = String(request.headers?.authorization || "").match(
      /^Bearer (\S+)$/,
    )?.[1];
    if (!token) {
      response.status(401).json({ error: "Authentication required" });
      return false;
    }
    if (!config.supabaseUrl || !config.supabaseSecretKey) {
      response.status(503).json({ error: "Secure pricing unavailable" });
      return false;
    }
    try {
      const database = createClient(
        config.supabaseUrl,
        config.supabaseSecretKey,
        {
          auth: { persistSession: false, autoRefreshToken: false },
        },
      );
      const auth = await database.auth.getUser(token);
      if (!auth.error && auth.data?.user) return true;
    } catch {
      /* Fail closed without exposing authentication details. */
    }
    response.status(401).json({ error: "Authentication required" });
    return false;
  },
  async claim(url, signal, config = serverEnvironment()) {
    const credits = requestCreditBound(url);
    if (
      config.pkmnpricesPlan !== "pro" ||
      !config.supabaseUrl ||
      !config.supabaseSecretKey
    )
      throw denied("provider_budget_unconfigured");
    const database = createClient(
      config.supabaseUrl,
      config.supabaseSecretKey,
      {
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );
    await claimPkmnPricesCredits(database, credits, signal);
  },
};
