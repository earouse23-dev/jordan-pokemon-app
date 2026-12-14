function boolean(value, fallback = false) {
  if (value === undefined || value === "") return fallback;
  if (["true", "1", "yes"].includes(String(value).toLowerCase())) return true;
  if (["false", "0", "no"].includes(String(value).toLowerCase())) return false;
  throw new Error("Invalid boolean environment value");
}

// A server-side emergency stop. It cannot turn on a held feature, and no
// request body, browser preference or forwarded header can override it.
export function cloudScanningPaused(source = process.env) {
  return !["", "0", "false", "no"].includes(String(source.MICA_PAUSE_CLOUD_SCANS ?? "").trim().toLowerCase());
}

// Configuration is not a successful authenticated scan or a model-quality check.
export function identificationReadiness(config, source = process.env) {
  if (cloudScanningPaused(source)) return "paused";
  return config.supabaseUrl && config.supabasePublishableKey && config.supabaseSecretKey &&
    (config.aiGatewayApiKey || config.vercelOidcToken || source.VERCEL === "1")
    ? "configured_unverified" : "not_configured";
}
function positiveNumber(value, fallback) {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed) || parsed <= 0)
    throw new Error("Invalid positive numeric environment value");
  return parsed;
}
function modelList(value, fallback = []) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => /^[a-z0-9-]+\/[A-Za-z0-9._-]+$/.test(item))
    .concat(fallback)
    .filter((item, index, values) => values.indexOf(item) === index);
}

export function serverEnvironment(source = process.env) {
  const pkmnpricesPlan = String(source.PKMNPRICES_PLAN || "free").toLowerCase();
  if (!["free", "pro", "business"].includes(pkmnpricesPlan))
    throw new Error("Invalid PKMNPRICES_PLAN");
  return {
    supabaseUrl: source.NEXT_PUBLIC_SUPABASE_URL || "",
    supabasePublishableKey:
      source.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      source.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      source.SUPABASE_ANON_KEY ||
      "",
    supabaseSecretKey: source.SUPABASE_SECRET_KEY || "",
    pkmnpricesApiKey: source.PKMNPRICES_API_KEY || "",
    pkmnpricesPlan,
    tcgdexBaseUrl: source.TCGDEX_BASE_URL || "https://api.tcgdex.net/v2",
    altEnabled: boolean(source.ALT_PROVIDER_ENABLED, false),
    altApiKey: source.ALT_API_KEY || "",
    cardLadderEnabled: boolean(source.CARD_LADDER_PROVIDER_ENABLED, false),
    cardLadderApiKey: source.CARD_LADDER_API_KEY || "",
    cronSecret: source.CRON_SECRET || "",
    portfolioDispatchToken: source.PORTFOLIO_DISPATCH_TOKEN || "",
    alertDispatchToken: source.ALERT_DISPATCH_TOKEN || "",
    webPushVapidPublicKey: source.WEB_PUSH_VAPID_PUBLIC_KEY || "",
    webPushVapidPrivateKey: source.WEB_PUSH_VAPID_PRIVATE_KEY || "",
    webPushVapidSubject: source.WEB_PUSH_VAPID_SUBJECT || "",
    resendApiKey: source.RESEND_API_KEY || "",
    alertEmailFrom: source.ALERT_EMAIL_FROM || "",
    appBaseUrl:
      source.APP_BASE_URL ||
      (source.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${source.VERCEL_PROJECT_PRODUCTION_URL}`
        : ""),
    anomalyThresholdPercent: positiveNumber(
      source.PRICE_ANOMALY_THRESHOLD_PERCENT,
      40,
    ),
    aiGatewayApiKey: source.AI_GATEWAY_API_KEY || "",
    vercelOidcToken: source.VERCEL_OIDC_TOKEN || "",
    visionModel: /^openai\/[A-Za-z0-9._-]+$/.test(
      String(source.VISION_MODEL || "openai/gpt-5-mini"),
    )
      ? String(source.VISION_MODEL || "openai/gpt-5-mini")
      : "openai/gpt-5-mini",
    visionFallbackModels: modelList(source.VISION_FALLBACK_MODELS, [
      "mistral/pixtral-12b",
      "amazon/nova-lite",
      "zai/glm-4.6v-flash",
      "google/gemini-2.5-flash-lite",
    ]),
    visionMaxPerHour: Math.min(
      100,
      Math.max(1, Math.trunc(positiveNumber(source.VISION_MAX_PER_HOUR, 20))),
    ),
    advisorModel: /^openai\/[A-Za-z0-9._-]+$/.test(
      String(source.ADVISOR_MODEL || "openai/gpt-5-mini"),
    )
      ? String(source.ADVISOR_MODEL || "openai/gpt-5-mini")
      : "openai/gpt-5-mini",
    advisorMaxPerHour: Math.min(
      50,
      Math.max(1, Math.trunc(positiveNumber(source.ADVISOR_MAX_PER_HOUR, 10))),
    ),
  };
}

export function validateServerEnvironment(
  config,
  { pricing = false, sync = false } = {},
) {
  const missing = [];
  if (pricing && !config.pkmnpricesApiKey) missing.push("PKMNPRICES_API_KEY");
  if (sync) {
    if (!config.supabaseUrl) missing.push("NEXT_PUBLIC_SUPABASE_URL");
    if (!config.supabaseSecretKey) missing.push("SUPABASE_SECRET_KEY");
    if (!config.cronSecret) missing.push("CRON_SECRET");
  }
  if (config.altEnabled && !config.altApiKey) missing.push("ALT_API_KEY");
  if (config.cardLadderEnabled && !config.cardLadderApiKey)
    missing.push("CARD_LADDER_API_KEY");
  return { valid: missing.length === 0, missing };
}
