import { withNativeCors } from "../lib/native-cors.js";
import { createClient } from "@supabase/supabase-js";
import { serverEnvironment } from "../lib/env.js";
import { cachedPkmnPricesCatalogTrends } from "../lib/providers/pkmnprices.js";
import { resolveGuideProduct, searchInternalCatalogPage } from "../lib/catalog-db.js";
import {
  parseCatalogQuery,
  searchTcgdexCardsPage,
} from "../lib/providers/tcgdex.js";

const LANGUAGES = new Set([
  "en",
  "fr",
  "de",
  "es",
  "it",
  "pt",
  "ja",
  "zh-tw",
  "id",
  "th",
]);

function send(response, status, body, headers = {}) {
  for (const [key, value] of Object.entries(headers))
    response.setHeader(key, value);
  return response.status(status).json(body);
}

async function handler(request, response) {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return send(response, 405, { error: "Method not allowed" });
  }
  const query = String(request.query.q || "").trim();
  const language = String(request.query.language || "en").toLowerCase();
  const limit = Math.min(
    24,
    Math.max(1, Math.floor(Number(request.query.limit) || 8)),
  );
  const set = String(request.query.set || "").trim();
  const requestedSource = String(request.query.source || "");
  const guide = Object.hasOwn(request.query, "guideCard");
  let continuation = null;
  try {
    if (request.query.cursor) {
      const encoded = String(request.query.cursor);
      if (encoded.length > 2048) throw new Error("cursor");
      continuation = JSON.parse(
        Buffer.from(encoded, "base64url").toString("utf8"),
      );
      if (
        continuation.v !== 1 ||
        continuation.query !== query ||
        continuation.language !== language ||
        continuation.set !== set ||
        continuation.limit !== limit ||
        !["internal", "tcgdex"].includes(continuation.source) ||
        !Number.isSafeInteger(continuation.page) ||
        continuation.page < 2 ||
        continuation.page > 100000 ||
        (requestedSource && requestedSource !== continuation.source)
      )
        throw new Error("cursor");
    }
    if (guide && (Object.entries(request.query).some(([key, value]) =>
        !["q", "language", "set", "guideCard", "tcgdex"].includes(key) || typeof value !== "string") ||
        !set || !request.query.guideCard.trim() || request.query.guideCard.length > 120 ||
        !/^[A-Za-z]{0,3}\d{1,4}[A-Za-z]?(?:\/[A-Za-z]{0,3}\d{1,4}[A-Za-z]?)?$/.test(query) ||
        (!request.query.tcgdex && !query.includes("/")) ||
        (request.query.tcgdex && !/^[A-Za-z0-9.]{1,40}-[A-Za-z0-9]{1,24}$/.test(request.query.tcgdex))))
      throw new Error("guide");
    if (
      (!guide && query.length < 2) ||
      query.length > 80 ||
      set.length > 120 ||
      !LANGUAGES.has(language) ||
      (requestedSource && !["internal", "tcgdex"].includes(requestedSource))
    )
      throw new Error("query");
  } catch {
    return send(response, 400, {
      error: "Provide a valid search and matching continuation.",
    });
  }
  const source = continuation?.source || requestedSource;
  const page = continuation?.page || 1;
  const respond = async (result, provider) => {
    try {
      result = { ...result, cards: await cachedPkmnPricesCatalogTrends(serverEnvironment().pkmnpricesApiKey, result.cards || [], AbortSignal.timeout(750)) };
    } catch { /* Saved reference previews are optional; never delay or fail search. */ }
    return send(
      response,
      200,
      {
        ...result,
        parsedQuery: result.parsedQuery || parseCatalogQuery(query),
        provider,
        scope: provider,
        total: null,
        nextCursor: result.hasMore
          ? Buffer.from(
              JSON.stringify({
                v: 1,
                query,
                language,
                set,
                limit,
                source: provider,
                page: page + 1,
              }),
            ).toString("base64url")
          : null,
        retrievedAt: new Date().toISOString(),
      },
      {
        "Cache-Control": "s-maxage=300, stale-while-revalidate=600",
        "CDN-Cache-Control": "max-age=300",
      },
    );
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const config = serverEnvironment();
    const catalogClient = () => createClient(config.supabaseUrl, config.supabaseSecretKey,
      { auth: { persistSession: false, autoRefreshToken: false } });
    if (guide) {
      const tcgdex = request.query.tcgdex;
      const productId = await resolveGuideProduct(tcgdex ? null : catalogClient(), {
        tcgdex, name: request.query.guideCard, set, number: query, language,
      }, controller.signal);
      return send(response, 200, { productId }, {
        "Cache-Control": "public, max-age=300",
        "CDN-Cache-Control": productId ? "max-age=86400" : "max-age=300",
      });
    }
    if (source !== "tcgdex" && config.supabaseUrl && config.supabaseSecretKey) {
      try {
        const internal = await searchInternalCatalogPage(
          catalogClient(),
          query,
          language,
          { limit, offset: (page - 1) * limit, set, signal: controller.signal },
        );
        if (internal.cards.length || internal.hasMore || source === "internal")
          return await respond(internal, "internal");
      } catch (error) {
        if (source === "internal") throw error;
        console.warn("[api/catalog] internal catalog unavailable", {
          name: error?.name === "AbortError" ? "AbortError" : "Error",
        });
      }
    } else if (source === "internal")
      throw new Error("Internal catalog unavailable");
    const result = await searchTcgdexCardsPage(
      query,
      language,
      { limit, page, set },
      controller.signal,
    );
    return await respond(result, "tcgdex");
  } catch (error) {
    console.error("[api/catalog] provider request failed", {
      name: error?.name === "AbortError" ? "AbortError" : "Error",
    });
    return send(response, 502, {
      error: "The catalog provider is temporarily unavailable.",
      provider: source || "tcgdex",
    });
  } finally {
    clearTimeout(timeout);
  }
}

export default withNativeCors(handler, ["GET"]);
