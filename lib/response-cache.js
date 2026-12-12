import { createClient } from "@supabase/supabase-js";
import { serverEnvironment } from "./env.js";

export function cacheDatabase() {
  const config = serverEnvironment();
  return config.supabaseUrl && config.supabaseSecretKey
    ? createClient(config.supabaseUrl, config.supabaseSecretKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;
}
export const cacheKey = async (key) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");

// Database reads only. No credentials for marketplace or pricing APIs are needed.
export const responseCache = {
  async read(unique, signal, database = cacheDatabase()) {
    if (!database) throw new Error("Cache unavailable");
    const hashes = await Promise.all(unique.map(cacheKey));
    const { data, error } = await database.from("provider_response_cache")
      .select("cache_key,body,fetched_at,expires_at").in("cache_key", hashes).abortSignal(signal);
    if (error) throw new Error("Cache unavailable");
    const rows = new Map((data || []).map(row => [row.cache_key, row]));
    return new Map(unique.flatMap((key, index) => {
      const row = rows.get(hashes[index]);
      return row ? [[key, { body: row.body, fetchedAt: Date.parse(row.fetched_at), expires: Date.parse(row.expires_at) }]] : [];
    }));
  },
};
