import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, test } from "@playwright/test";
import { normalizeTcgdexCard } from "../../lib/providers/tcgdex.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const appUrl = "/app.js?v=155";
const ownerId = "11111111-1111-4111-8111-111111111111";
const otherOwnerId = "99999999-9999-4999-8999-999999999999";
const baselineFile = process.env.MICA_CARD_PROFILE_BASELINE_FILE;
const captureLabel = process.env.MICA_CARD_PROFILE_CAPTURE || "";
const packet02Capture = process.env.MICA_PACKET_02_CAPTURE || "";
const packet02RevisionCapture =
  process.env.MICA_PACKET_02_REVISION_CAPTURE || "";
let bundle;
let baselineStyles = null;
const fixtureCardImage = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 315 440" role="img" aria-label="Yellow test creature card"><rect width="315" height="440" rx="18" fill="#e5c84f"/><rect x="18" y="18" width="279" height="404" rx="13" fill="#fff8d5" stroke="#614f25" stroke-width="6"/><text x="36" y="58" font-family="sans-serif" font-size="24" font-weight="700" fill="#332b19">Pikachu</text><circle cx="158" cy="205" r="92" fill="#f1ce36"/><path d="M94 151 69 71l61 53M220 151l27-80-63 53" fill="#f1ce36" stroke="#332b19" stroke-width="8"/><circle cx="126" cy="190" r="9" fill="#332b19"/><circle cx="190" cy="190" r="9" fill="#332b19"/><path d="M144 224q14 12 28 0" fill="none" stroke="#332b19" stroke-width="7" stroke-linecap="round"/><circle cx="105" cy="222" r="18" fill="#dc5147"/><circle cx="211" cy="222" r="18" fill="#dc5147"/><rect x="38" y="322" width="239" height="4" fill="#8f7b3c"/><text x="38" y="356" font-family="sans-serif" font-size="17" fill="#514522">Local profile fixture</text></svg>`;

test.use({ serviceWorkers: "block" });

test.beforeAll(async () => {
  const source = await readFile(
    baselineFile || new URL("../../app.js", import.meta.url),
    "utf8",
  );
  if (process.env.MICA_CARD_PROFILE_BASELINE_STYLES_FILE)
    baselineStyles = await readFile(
      process.env.MICA_CARD_PROFILE_BASELINE_STYLES_FILE,
      "utf8",
    );
  const result = await build({
    stdin: {
      contents: `${source.replace("void bootstrap();", "")}\nexport { chartInstance, valuationContextForItem, state, loadDisplayFx, applySession, bindEvents, bindAuthUI, bindPublicCatalog, bindSetSheet, openCardDetail, openSheet, renderCollection, renderDetail, restorePendingProfileAction, routeTo, setSheetMarkup, refreshWatchlistPricing, supabase as testSupabase };`,
      resolveDir: baselineFile ? baselineFile.slice(0, baselineFile.lastIndexOf("/")) : root,
      sourcefile: "app.js",
    },
    define: { __MICA_INTERNAL_CERTIFICATES__: "false" },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    write: false,
  });
  bundle = result.outputFiles[0].text;
});

const exactCard = (overrides = {}) => ({
  id: "tcgdex:en:test-25",
  catalogIdentityId: "tcgdex:en:test-25",
  cardId: "22222222-2222-4222-8222-222222222222",
  collectibleId: "33333333-3333-4333-8333-333333333333",
  variantId: "33333333-3333-4333-8333-333333333333",
  name: "Pikachu",
  set: "Exact Test Set",
  number: "025/100",
  rarity: "Rare",
  language: "en",
  variant: "Reverse Holo",
  finish: "reverse_holofoil",
  edition: "unknown",
  promoType: "unknown",
  identityStatus: "needs_review",
  image: "/fixtures/profile-card.svg",
  thumb: "/fixtures/profile-card.svg",
  variants: ["Reverse Holo", "Holofoil"],
  variantOptions: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      collectibleId: "33333333-3333-4333-8333-333333333333",
      label: "Reverse Holo",
      finish: "reverse_holofoil",
      edition: "unknown",
      promoType: "unknown",
      language: "en",
      status: "needs_review",
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      collectibleId: "44444444-4444-4444-8444-444444444444",
      label: "Holofoil",
      finish: "holofoil",
      edition: "unknown",
      promoType: "unknown",
      language: "en",
      status: "needs_review",
    },
  ],
  externalIds: { tcgdex: "test-25" },
  quotes: [],
  priceHistory: [],
  ...overrides,
});

// Keep confirmed slab lookups separate from unresolved catalog printings.
function confirmedPrinting() {
  const fields = { edition: "unlimited", promoType: "none" };
  return {
    ...fields,
    identityStatus: "exact",
    variantOptions: exactCard().variantOptions.map(option => ({ ...option, ...fields, status: "exact" })),
  };
}

const quote = (overrides = {}) => ({
  provider: "tcgplayer",
  aggregator: "pkmnprices",
  market: "tcgplayer",
  currency: "USD",
  finish: "reverseHolofoil",
  condition: "Near Mint",
  gradingCompany: null,
  grade: null,
  priceType: "market",
  amount: 10,
  observedAt: "2026-09-16T12:00:00.000Z",
  retrievedAt: "2026-09-17T12:00:00.000Z",
  attribution: "TCGplayer market via PkmnPrices",
  quality: { direct: true },
  ...overrides,
});

const pricingPayload = (
  quotes = [
    quote(),
    quote({ condition: "Lightly Played", amount: 7 }),
    quote({ condition: null, gradingCompany: "PSA", grade: "10", amount: 200 }),
    quote({
      condition: null,
      gradingCompany: "BGS",
      grade: "9.5",
      amount: 150,
    }),
    quote({ finish: "holofoil", amount: 999 }),
  ],
) => ({
  cards: [
    {
      externalIds: { tcgdex: "test-25", pkmnprices: "987" },
      quotes,
      history: [],
      historyStatus: "unavailable",
      capabilities: { raw: "live", graded: "live", current: "live" },
    },
  ],
});

function unresolvedFirstEditionCard() {
  const normalized = normalizeTcgdexCard(
    {
      id: "base1-4",
      localId: "4",
      name: "Charizard",
      set: { id: "base1", name: "Base Set" },
      variants: { holo: true, firstEdition: true },
    },
    "en",
  );
  const option = normalized.variantOptions.find(
    (candidate) => candidate.edition === "first_edition",
  );
  return exactCard({
    ...normalized,
    cardId: "99999999-9999-4999-8999-999999999999",
    catalogIdentityId: normalized.id,
    collectibleId: option.id,
    variantId: option.id,
    variant: option.label,
    finish: option.finish,
    edition: option.edition,
    promoType: option.promoType,
    identityStatus: option.status,
    variantOptions: [option],
    image: null,
    thumb: null,
  });
}

async function setup(
  page,
  { onCards, onSupabase, accountProfiles = null, signedOut = false } = {},
) {
  await page.route("**/app.js?v=155", (route) =>
    route.fulfill({ contentType: "application/javascript", body: bundle }),
  );
  if (baselineStyles)
    await page.route("**/styles.css*", (route) =>
      route.fulfill({ contentType: "text/css", body: baselineStyles }),
    );
  await page.route("**/fixtures/profile-card.svg", (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: fixtureCardImage }),
  );
  await page.route("**/app-config.js*", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: 'globalThis.__APP_CONFIG__={supabaseUrl:"https://mica-card-profile.supabase.co",supabasePublishableKey:"fixture-key"};',
    }),
  );
  await page.route("**/api/**", (route) =>
    route.fulfill({ contentType: "application/json", body: "{}" }),
  );
  await page.route("**/api/cards?*", async (route) => {
    if (onCards) return onCards(route);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(pricingPayload()),
    });
  });
  await page.route(
    "https://mica-card-profile.supabase.co/**",
    async (route) => {
      if (onSupabase) {
        const handled = await onSupabase(route);
        if (handled) return;
      }
      const url = new URL(route.request().url());
      if (accountProfiles && url.pathname.endsWith("/rest/v1/profiles")) {
        if (route.request().method() === "POST") {
          const input = route.request().postDataJSON();
          const completedAt =
            input.onboarding_completed_at || "2026-09-17T12:00:00.000Z";
          accountProfiles[input.id] = { ...accountProfiles[input.id], onboardingCompletedAt: completedAt, preferences: input.preferences, displayCurrency: input.display_currency || accountProfiles[input.id]?.displayCurrency || "USD" };
          await route.fulfill({
            contentType: "application/json",
            body: JSON.stringify({
              ...input,
              onboarding_completed_at: completedAt,
            }),
          });
          return;
        }
        const requestedOwner = String(url.searchParams.get("id") || "").replace(
          /^eq\./,
          "",
        );
        const fixture = accountProfiles[requestedOwner] || {};
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            id: requestedOwner,
            display_name: "Fixture collector",
            display_currency: fixture.displayCurrency || "USD",
            preferences: fixture.preferences || {},
            onboarding_completed_at: fixture.onboardingCompletedAt || null,
          }),
        });
        return;
      }
      await route.fulfill({ contentType: "application/json", body: "[]" });
    },
  );
  await page.goto("/");
  if (signedOut) {
    await page.evaluate(async url => {
      const app = await import(url);
      app.bindAuthUI();
      app.bindPublicCatalog();
    }, appUrl);
    return;
  }
  await page.evaluate(
    async ({ appUrl, ownerId }) => {
      const { state, bindEvents } = await import(appUrl);
      state.session = { user: { id: ownerId } };
      state.accountLoading = false;
      state.organization.status = "ready";
      state.gradingActivityStatus = "ready";
      document.body.classList.add("authenticated");
      document.querySelector("#authGate").hidden = true;
      document.querySelector("#appShell").removeAttribute("aria-hidden");
      bindEvents();
    },
    { appUrl, ownerId },
  );
}

async function initializeAccount(page, activeOwnerId) {
  await page.evaluate(
    async ({ appUrl, activeOwnerId }) => {
      const { applySession, testSupabase } = await import(appUrl);
      testSupabase.auth.getUser = async () => ({
        data: { user: { id: activeOwnerId, email: "fixture@example.test" } },
        error: null,
      });
      await applySession({
        user: { id: activeOwnerId, email: "fixture@example.test" },
      });
    },
    { appUrl, activeOwnerId },
  );
}

async function practiceFirstScan(page, guest = false) {
  const screen = page.locator("#firstScan");
  await expect(screen.getByRole("heading", { name: "What’s your card worth?" })).toBeVisible();
  await expect(page.locator("#appShell")).toBeHidden();
  await expect(page.locator("#authGate")).toBeHidden();
  await expect(screen.locator(".fs-fan i").first()).toBeVisible();
  await screen.getByRole("button", { name: "Try a sample card" }).click();
  await expect(screen.locator(".fs-summit")).toBeVisible();
  await screen.getByRole("button", { name: "Take photo" }).click();
  await expect(screen.getByRole("heading", { name: "The Summit" })).toBeVisible();
  await expect(screen.locator(".fs-price")).toHaveText("$125.00");
  await expect(screen.locator(".fs-tag")).toHaveText("Practice card");
  await expect(screen.getByText("Add to collection")).toHaveCount(0);
  const slider = screen.getByRole("slider");
  await slider.press("ArrowLeft");
  await expect(screen.locator(".fs-price")).not.toHaveText("$125.00");
  await slider.press("End");
  await expect(screen.locator(".fs-price")).toHaveText("$125.00");
  await screen.getByRole("button", { name: "1M", exact: true }).click();
  await expect(screen.getByRole("button", { name: "1M", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const action = screen.getByRole("button", { name: guest ? "Explore catalog" : "Explore Mica" });
  expect((await action.boundingBox()).y).toBeGreaterThanOrEqual(
    (await slider.boundingBox()).y + (await slider.boundingBox()).height,
  );
  await action.click();
  await expect(screen).toBeHidden();
}

test("first scan starts after a guest choice, protects sample data and remembers a completed guest", async ({
  page,
}) => {
  const outbound = [];
  await setup(page, { signedOut: true });
  await page.route("**/api/**", (route) => {
    outbound.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  await page.addInitScript(() => {
    window.cameraOpened = false;
  });
  await page.evaluate(() =>
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: () => {
          window.cameraOpened = true;
          throw new Error("Unexpected camera");
        },
      },
    }),
  );
  await expect(page.locator("#firstScan")).toBeHidden();
  const start = page.getByRole("button", { name: "Continue as guest" });
  await start.click();
  await page.getByRole("button", { name: "Try a sample card" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Back to sign in" }).click();
  await start.click();
  await practiceFirstScan(page, true);
  await expect(page.locator("#publicCatalogQuery")).toBeVisible();
  expect(outbound).toEqual([]);
  expect(await page.evaluate(() => Boolean(window.cameraOpened))).toBe(false);
  expect(await page.evaluate(() => sessionStorage.getItem("mica:public-card"))).toBeNull();
  await page.locator("#publicCatalogBack").click();
  await start.click();
  await expect(page.locator("#publicCatalog")).toBeVisible();
  await expect(page.locator("#firstScan")).toBeHidden();
});

test("first scan waits for a result, survives interruption, and never replays on a completed account", async ({
  page,
  browser,
}) => {
  const profiles = { [ownerId]: {}, [otherOwnerId]: {} };
  const writes = [];
  const fixture = {
    signedOut: true,
    accountProfiles: profiles,
    onSupabase: async (route) => {
      if (route.request().method() === "POST")
        writes.push([new URL(route.request().url()).pathname, route.request().postDataJSON()]);
      return false;
    },
  };
  await setup(page, fixture);
  await page.evaluate(() => localStorage.setItem("mica:first-scan:guest", "1"));
  await initializeAccount(page, ownerId);
  const first = page.locator("#firstScan");
  await expect(first).toHaveAttribute("data-stage", "welcome");
  await first.getByText("Try a sample card").click();
  await initializeAccount(page, ownerId);
  await expect(first).toHaveAttribute("data-stage", "practice");
  expect(writes.filter(([path]) => path.endsWith("/profiles"))).toHaveLength(0);
  await page.evaluate(async (url) => (await import(url)).applySession(null), appUrl);
  await expect(first).toBeHidden();
  await initializeAccount(page, ownerId);
  await practiceFirstScan(page);
  await expect(page.locator("#appShell")).toBeVisible();
  await expect.poll(() => Boolean(profiles[ownerId].onboardingCompletedAt)).toBe(true);
  expect(writes.filter(([path]) => path.endsWith("/profiles"))).toEqual([
    ["/rest/v1/profiles", { id: ownerId, onboarding_completed_at: expect.any(String) }],
  ]);
  expect(writes.filter(([path]) => path.includes("collection_position"))).toHaveLength(0);
  await initializeAccount(page, otherOwnerId);
  await expect(first).toHaveAttribute("data-stage", "welcome");
  const fresh = await browser.newContext({ baseURL: "http://127.0.0.1:4189", serviceWorkers: "block" });
  try {
    const returning = await fresh.newPage();
    await setup(returning, fixture);
    await initializeAccount(returning, ownerId);
    await expect(returning.locator("#firstScan")).toBeHidden();
    await expect(returning.locator("#appShell")).toBeVisible();
    expect(writes.filter(([path]) => path.endsWith("/profiles"))).toHaveLength(1);
  } finally {
    await fresh.close();
  }
});

test("first scan offers search and a camera-free sample when a guest denies access", async ({ page }) => {
  await setup(page, { signedOut: true });
  await page.evaluate(() =>
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          throw new DOMException("Denied", "NotAllowedError");
        },
      },
    }),
  );
  await page.getByRole("button", { name: "Continue as guest" }).click();
  await page.getByRole("button", { name: "Scan my card" }).click();
  await expect(page.locator("#deviceCameraHelp")).toContainText("Camera access is off");
  await page.locator("#deviceCameraSearch").click();
  await expect(page.locator("#publicCatalog")).toBeVisible();
  await expect(page.locator("#appShell")).toBeHidden();
  await page.locator("#publicCatalogBack").click();
  await page.getByRole("button", { name: "Scan my card" }).click();
  await page.locator("#deviceCameraHelp").getByText("Try a sample card").click();
  await expect(page.locator("#bottomSheet")).toBeHidden();
  await expect(page.locator("#firstScan")).toHaveAttribute("data-stage", "practice");
});

test("first scan lets a signed-in member correct a match and add the real card", async ({ page }) => {
  const profiles = { [ownerId]: {} };
  await setup(page, { signedOut: true, accountProfiles: profiles });
  await page.route("**/api/catalog?**", (route) => route.fulfill({ json: { cards: [exactCard()] } }));
  await initializeAccount(page, ownerId);
  await page.getByRole("button", { name: "Scan my card" }).click();
  await page.locator("#deviceCameraSearch").click();
  await page.locator("#catalogQuery").fill("Pikachu");
  await page.locator("[data-catalog-id]").first().click();
  await expect(page.locator("#firstScan")).toBeHidden();
  await expect(page.locator("#detailContent h1")).toContainText("Pikachu");
  await expect.poll(() => Boolean(profiles[ownerId].onboardingCompletedAt)).toBe(true);
  await page.getByRole("button", { name: "Change match" }).click();
  await page.locator("[data-catalog-id]").first().click();
  await page.locator("#addLibraryButton").click();
  await expect(page.locator("#positionForm")).toBeVisible();
});

test("first scan recovers from a profile outage without skipping a new account", async ({ page }) => {
  const profiles = { [ownerId]: {} };
  let failed = true;
  await setup(page, {
    signedOut: true,
    accountProfiles: profiles,
    onSupabase: async (route) => {
      if (failed && new URL(route.request().url()).pathname.endsWith("/profiles")) {
        await route.fulfill({ status: 403, json: { message: "profile unavailable" } });
        return true;
      }
      return false;
    },
  });
  await initializeAccount(page, ownerId);
  await expect(page.locator("#appShell")).toBeHidden();
  const screen = page.locator("#firstScan");
  await expect(screen.getByText("Try again")).toBeVisible();
  failed = false;
  await screen.getByText("Try again").click();
  await expect(screen).toHaveAttribute("data-stage", "welcome");
  expect(profiles[ownerId].onboardingCompletedAt).toBeUndefined();
  await practiceFirstScan(page);
  await expect.poll(() => Boolean(profiles[ownerId].onboardingCompletedAt)).toBe(true);
});

test("first scan retries only the current owner's interrupted completion and respects existing inventories", async ({
  page,
  context,
}) => {
  const profiles = { [ownerId]: {}, [otherOwnerId]: {} };
  const writes = [];
  const fixture = {
    signedOut: true,
    accountProfiles: profiles,
    onSupabase: async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      if (path.endsWith("/profiles") && req.method() === "POST") {
        writes.push(req.postDataJSON().id);
        if (writes.length === 1) {
          await route.fulfill({ status: 403, json: { message: "try again" } });
          return true;
        }
      }
      if (path.endsWith("/collection_items") && req.url().includes(otherOwnerId)) {
        await route.fulfill({
          json: [
            {
              id: "77777777-7777-4777-8777-777777777777",
              user_id: otherOwnerId,
              identity_snapshot: exactCard(),
              quantity: 1,
              status: "owned",
              card_state: "raw",
              currency: "USD",
            },
          ],
        });
        return true;
      }
      return false;
    },
  };
  await setup(page, fixture);
  await initializeAccount(page, ownerId);
  await practiceFirstScan(page);
  await expect.poll(() => writes.length).toBe(1);
  await initializeAccount(page, otherOwnerId);
  await expect(page.locator("#firstScan")).toBeHidden();
  await expect.poll(() => writes.length).toBe(2);
  const retry = await context.newPage();
  await setup(retry, fixture);
  await initializeAccount(retry, ownerId);
  await expect(retry.locator("#firstScan")).toBeHidden();
  await expect.poll(() => Boolean(profiles[ownerId].onboardingCompletedAt)).toBe(true);
  expect(writes).toEqual([ownerId, otherOwnerId, ownerId]);
  await expect
    .poll(() => retry.evaluate((id) => localStorage.getItem("mica:first-scan:pending:" + id), ownerId))
    .toBeNull();
});

test("first scan keeps graded guest results separate from raw prices and saves the chosen label", async ({
  page,
}) => {
  await setup(page, { signedOut: true });
  await page.evaluate(() => localStorage.setItem("mica:first-scan:guest", "1"));
  await page.route("**/api/catalog?**", (r) =>
    r.fulfill({ json: { cards: [exactCard(confirmedPrinting())] } }),
  );
  const prices = [];
  await page.route("**/api/market-sales?**", (r) => {
    const request = r.request();
    prices.push([
      new URL(request.url()).searchParams.get("track"),
      request.method(),
      !!request.headers().authorization,
    ]);
    return r.fulfill({ status: 404, json: {} });
  });
  await page.locator("#tryCardSearch").click();
  await expect(page.locator("#firstScan")).toBeHidden();
  await page.locator("#publicCatalogType").selectOption("slab");
  await page.locator("#publicCatalogQuery").fill("Pikachu");
  await page.locator("#publicCatalogQuery").press("Enter");
  const card = page.locator(".public-card").first();
  await card.getByText("View card").click();
  await page.locator("#guestGrader").selectOption("BGS");
  await page.locator("#guestGradeValue").fill("10.0");
  await expect(page.locator("#guestLabel")).toBeVisible();
  await page.getByRole("button", { name: "See card" }).click();
  await expect(page.locator("#guestGrade")).toBeVisible();
  expect(prices).toEqual([]);
  await page.locator("#guestLabel").selectOption("Black Label");
  await page.getByRole("button", { name: "See card" }).click();
  await expect(page.locator(".fs-tag")).toHaveText("BGS Black Label 10");
  await expect(page.locator("[data-first=explore]")).toHaveText("Explore catalog");
  await page.locator("#firstScan").getByRole("button",{name:"Change match"}).click();
  await expect(page.locator("#publicCatalogQuery")).toHaveValue("Pikachu");
  await expect(page.locator("#appShell")).toBeHidden();
  await card.getByText("View card").click();
  await page.locator("#guestGrader").selectOption("BGS");
  await page.locator("#guestGradeValue").fill("10");
  await page.locator("#guestLabel").selectOption("Black Label");
  await page.getByRole("button",{name:"See card"}).click();
  await expect(page.locator(".fs-market")).toContainText("No matching price history");
  expect(prices).toEqual([["BGS Black Label 10", "GET", false]]);
  await expect(page.locator(".fs-market a")).toHaveAttribute("href", /LH_Sold=1/);
  await page.locator("[data-first=save]").click();
  const selection = await page.evaluate(() => JSON.parse(sessionStorage.getItem("mica:public-card")));
  expect(selection.prefill).toEqual({
    cardState: "graded",
    grader: "BGS",
    grade: "10",
    gradeQualifier: "Black Label",
  });
  expect(selection.card.name).toBe("Pikachu");
  expect(JSON.stringify(selection)).not.toMatch(/data:image|blob:/);
});

test("first scan cancels local photo work, offers a retry and lets guests search without an upload", async ({
  page,
}) => {
  await setup(page, { signedOut: true });
  const network = [];
  await page.route("**/api/**", (route) => {
    network.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  await page.locator("#tryCardSearch").click();
  const payload = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 820;
    canvas.height = 1150;
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 820, 1150);
    return canvas.toDataURL().split(",")[1];
  });
  const file = { name: "empty.png", mimeType: "image/png", buffer: Buffer.from(payload, "base64") };
  await page.locator("#firstPhoto").setInputFiles(file);
  await page.locator("[data-first=welcome]").click();
  await expect(page.locator("#firstScan")).toHaveAttribute("data-stage", "welcome");
  await page.locator("#firstPhoto").setInputFiles(file);
  await expect(page.locator("#firstScan")).toHaveAttribute("data-stage", "fallback", { timeout: 17000 });
  await expect(page.locator("#firstScan img")).toHaveAttribute("src", /^blob:/);
  await page.locator("[data-first=search]").click();
  await expect(page.locator("#publicCatalog")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("mica:first-scan:guest"))).toBeNull();
  expect(network).toEqual([]);
});

test("first lookup survives email confirmation in another tab and saves one visible card", async ({
  page,
  context,
}) => {
  const copyId = "77777777-7777-4777-8777-777777777777";
  const writes = [];
  let markerWrites = 0;
  const fixture = {
    signedOut: true,
    accountProfiles: { [ownerId]: {} },
    onSupabase: async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/profiles") && route.request().method() === "POST") {
        markerWrites++;
        expect(Object.keys(route.request().postDataJSON()).sort()).toEqual([
          "id",
          "onboarding_completed_at",
        ]);
        await route.fulfill({
          status: 403,
          contentType: "application/json",
          body: '{"message":"marker unavailable"}',
        });
      } else if (path.endsWith("/rpc/create_collection_position")) {
        writes.push(route.request().postDataJSON());
        await route.fulfill({ json: copyId });
      } else if (path.endsWith("/collection_items") && writes.length) {
        await route.fulfill({
          json: [
            {
              id: copyId,
              user_id: ownerId,
              identity_snapshot: writes[0].p_identity,
              quantity: 1,
              status: "owned",
              card_state: "raw",
              currency: "USD",
            },
          ],
        });
      } else if (path.endsWith("/signup")) {
        await route.fulfill({ json: { id: ownerId, email: "fixture@example.test" } });
      } else return false;
      return true;
    },
  };
  await setup(page, fixture);
  await page.route("**/api/catalog?**", (route) => route.fulfill({ json: { cards: [exactCard()] } }));
  await page.getByRole("button", { name: "Continue as guest" }).click();
  await practiceFirstScan(page, true);
  await page.locator("#publicCatalogQuery").fill("Pikachu");
  await page.locator("#publicCatalogQuery").press("Enter");
  await page
    .locator(".public-card")
    .filter({ hasText: "Reverse Holo" })
    .getByRole("button", { name: "Save to my collection" })
    .click();
  await page.locator("#passwordSignUp").click();
  await page.locator("#authEmail").fill("fixture@example.test");
  await page.locator("#authPassword").fill("fixture-only-password");
  await page.locator("#passwordSignIn").click();
  await expect(page.locator("#authMessage")).toContainText("Check your email");
  const otherKey = await page.evaluate(async () => {
    const recipient = Array.from(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode("second@example.test")),
      ),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    const key = "mica:public-card:" + recipient;
    localStorage.setItem(
      key,
      JSON.stringify({ recipient, card: { name: "Second collector’s card" }, savedAt: Date.now() }),
    );
    return key;
  });
  const other = await context.newPage();
  await setup(other, fixture);
  await other.evaluate(
    async ({ url, id }) => {
      const app = await import(url);
      const user = { id, email: "other@example.test" };
      app.testSupabase.auth.getUser = async () => ({ data: { user } });
      await app.applySession({ user });
    },
    { url: appUrl, id: otherOwnerId },
  );
  await expect(other.locator("#firstScan h1")).toHaveText("What’s your card worth?");
  await expect(other.locator("#onboardingDialog, #positionForm")).toHaveCount(0);
  await other.close();
  const confirmed = await context.newPage();
  await setup(confirmed, fixture);
  await initializeAccount(confirmed, ownerId);
  await expect(confirmed.locator("#positionForm")).toBeVisible();
  expect(writes).toHaveLength(0);
  await expect(confirmed.locator("#positionState")).toHaveValue("raw");
  await expect(confirmed.locator("#positionDate")).toHaveValue("");
  await confirmed.getByRole("button", { name: "Save card", exact: true }).click();
  await expect(confirmed.locator("#firstScan h1")).toHaveText("Pikachu added");
  expect(writes[0].p_identity.acquisitionDateKnown).toBe(false);
  await confirmed.getByRole("button", { name: "View collection" }).click();
  await expect(confirmed.locator("#firstSaveReceipt")).toHaveText("Pikachu added.");
  await expect(confirmed.locator(".ledger-row").first()).toContainText("Pikachu");
  expect(writes).toHaveLength(1);
  expect(writes[0].p_identity.acquisitionCostKnown).toBe(false);
  expect(markerWrites).toBe(1);
  await confirmed.getByRole("button", { name: "Scan another" }).click();
  await expect(confirmed.locator("#deviceCameraSearch")).toBeVisible();
  await expect(confirmed.locator("#deviceCameraUpload")).toBeAttached();
  expect(
    await confirmed.evaluate(() =>
      Object.keys(localStorage).filter((key) => key.startsWith("mica:public-card")),
    ),
  ).toEqual([otherKey]);
});

async function openCard(page, card = exactCard(), preferOwned = false) {
  await page.evaluate(
    async ({ appUrl, card, preferOwned }) => {
      const { state, openCardDetail } = await import(appUrl);
      if (preferOwned) state.items = [card];
      openCardDetail(card, preferOwned);
    },
    { appUrl, card, preferOwned },
  );
  await expect(page.locator("#detailTitle")).toContainText(card.name);
}

async function chooseGraded(page, grader, grade) {
  await openValueContext(page);
  await page.locator("#detailValuationState").selectOption("graded");
  await openValueContext(page);
  await page.locator("#detailValuationGrader").selectOption(grader);
  await openValueContext(page);
  await page.locator("#detailValuationGrade").fill(String(grade));
  await page.locator("#detailValuationGrade").dispatchEvent("change");
}

function watchEntry(overrides = {}) {
  return exactCard({
    watchlistId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    cardState: "raw",
    rawCondition: "near_mint",
    condition: "Near Mint",
    gradingCompany: null,
    grade: null,
    currency: "USD",
    currentPrice: 10,
    referencePrice: 10,
    startingMarketPrice: 9,
    targetPrice: 8,
    pricingStatus: "live",
    pricingUpdatedAt: "2026-09-16T12:00:00.000Z",
    quotes: [quote()],
    priceHistory: [],
    notes: "",
    ...overrides,
  });
}

async function openWatchFromCollection(page, item) {
  await page.evaluate(
    async ({ appUrl, item }) => {
      const { state, renderCollection, routeTo } = await import(appUrl);
      state.items = [];
      state.watchlist = [item];
      state.ledgerView = "watchlist";
      state.sidebarTarget = "watchlist";
      state.query = "";
      state.setFilter = "";
      state.conditionFilter = "";
      state.languageFilter = "";
      state.graderFilter = "";
      routeTo("collection", { focus: false });
      renderCollection();
    },
    { appUrl, item },
  );
  await page.locator(`[data-watch-id="${item.watchlistId}"]`).click();
  await expect(page.locator("#detailTitle .detail-title-name")).toHaveText(item.name);
}

function ownedEntry(overrides = {}) {
  return exactCard({
    uid: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    cardState: "raw",
    status: "owned",
    rawCondition: "near_mint",
    condition: "Near Mint",
    gradingCompany: null,
    grade: null,
    quantity: 1,
    currency: "USD",
    price: 10,
    pricingStatus: "live",
    pricingUpdatedAt: "2026-09-16T12:00:00.000Z",
    quotes: [quote()],
    transactions: [],
    lots: [{ id: "lot-raw", quantity: 1, unitCost: 4 }],
    tags: [],
    ...overrides,
  });
}

test("catalog profile loads a labeled reference without assessing the owned condition, then matches raw and graded evidence", async ({
  page,
}) => {
  const lookups = [];
  await setup(page, {
    onCards: async (route) => {
      lookups.push(
        JSON.parse(
          new URL(route.request().url()).searchParams.get("lookups"),
        )[0],
      );
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pricingPayload()),
      });
    },
  });
  await openCard(page);
  await expect(page.locator(".market-hero")).toContainText("$10.00");
  await expect(page.locator(".detail-meta")).toContainText("Reverse Holo");
  await expect(page.locator(".detail-meta")).toContainText("English");
  await expect(page.locator(".identity-details")).not.toHaveAttribute("open");
  await expect(page.locator(".identity-details summary")).toContainText(
    "Printing details incomplete",
  );
  await page.locator(".identity-details summary").click();
  await expect(page.locator(".identity-secondary")).toContainText(
    "Reverse Holofoil",
  );
  await expect(page.locator(".identity-secondary")).toContainText("Unknown");
  await expect(page.locator(".market-hero")).toContainText("$10.00");
  await expect(page.locator('[data-detail-tool="valuation-context"]')).toContainText("reference price");
  // Catalog enrichment may add a provider ID; identical lookups must still deduplicate.
  expect(lookups.length).toBeGreaterThan(0);
  expect(new Set(lookups.map(row => JSON.stringify(row))).size).toBe(lookups.length);
  expect(await page.evaluate(async appUrl => (await import(appUrl)).state.detailCard.condition, appUrl)).toBeUndefined();

  await openValueContext(page);
  await page.locator("#detailValuationCondition").selectOption("Near Mint");
  await expect(page.locator(".market-hero")).toContainText("$10.00");
  await expect(page.locator(".market-hero")).toContainText("TCGplayer");
  await expect(page.locator(".market-hero")).toContainText("Sep 16, 2026");
  await expect(page.locator(".market-hero")).toContainText("Stale evidence");
  expect(lookups.at(-1)).toMatchObject({
    language: "en",
    variant: "Reverse Holo",
    condition: "Near Mint",
  });

  await chooseGraded(page, "PSA", "10");
  await expect(page.locator(".market-hero")).toContainText("$200.00");
  expect(lookups.at(-1)).toMatchObject({ grader: "PSA", grade: "10" });

  await openValueContext(page);
  await page.locator("#detailValuationGrader").selectOption("BGS");
  await openValueContext(page);
  await expect(page.locator("#detailValuationQualifier")).toHaveValue("");
  expect(await page.evaluate(async url => (await import(url)).state.detailValuationContext.gradeQualifier, appUrl)).toBeNull();
  await page.locator("#detailValuationQualifier").fill("Black Label");
  await page.locator("#detailValuationQualifier").dispatchEvent("change");
  await openValueContext(page);
  await page.locator("#detailValuationGrade").fill("9.5");
  await page.locator("#detailValuationGrade").dispatchEvent("change");
  await expect(page.locator("#detailValuationQualifier")).not.toHaveValue("Black Label");
  expect(await page.evaluate(async url => (await import(url)).state.detailValuationContext.gradeQualifier, appUrl)).toBe("");
  await expect(page.locator(".market-hero")).toContainText("$150.00");
  expect(lookups.at(-1)).toMatchObject({ grader: "BGS", grade: "9.5" });
  await expect(page.locator("#detailValuationGrade")).toBeFocused();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
});

test("catalog profile loads the same market grader and half grade in watch and add forms", async ({ page }) => {
  await setup(page);
  const lookups = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/api/cards" && url.searchParams.has("lookups"))
      lookups.push(...JSON.parse(url.searchParams.get("lookups")));
  });
  await openCard(page);
  await chooseGraded(page, "PGS", "9.5");
  await expect(page.locator("#detailTitle")).toContainText("PGS 9.5");
  await expect.poll(() => lookups.at(-1)).toMatchObject({ grader:"PGS", grade:"9.5" });
  const graders = ["PSA", "BGS", "CGC", "TAG", "SGC", "ACE", "DSG", "GSG", "KSA", "PGS"];
  const options = selector => page.locator(selector + " option").evaluateAll(nodes =>
    nodes.map(option => option.value).filter(Boolean));
  expect(await options("#detailValuationGrader")).toEqual(graders);
  await page.locator("#addLibraryButton").click();
  await expect(page.locator("#positionGrader")).toHaveValue("PGS");
  expect(await options("#positionGrader")).toEqual(graders);
  await expect(page.locator("#positionGrade")).toHaveValue("9.5");
  await page.locator("#positionCancel").click();
  await page.locator("#watchCardButton").click();
  await expect(page.locator("#watchGrader")).toHaveValue("PGS");
  expect(await options("#watchGrader")).toEqual(graders);
  await expect(page.locator("#watchGrade")).toHaveValue("9.5");
});

test("raw profile rejects graded-only evidence, then prices the matching slab context", async ({
  page,
}) => {
  const gradedQuote = quote({
    finish: "holofoil",
    condition: null,
    gradingCompany: "PSA",
    grade: "10",
    amount: 200,
  });
  await setup(page, {
    onCards: (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pricingPayload([gradedQuote])),
      }),
  });
  const card = exactCard({
    variant: "Holofoil",
    finish: "holofoil",
    edition: "unlimited",
    promoType: "none",
    identityStatus: "exact",
    variantId: "44444444-4444-4444-8444-444444444444",
    collectibleId: "44444444-4444-4444-8444-444444444444",
  });
  await openCard(page, card);
  await openValueContext(page);
  await page.locator("#detailValuationCondition").selectOption("Near Mint");
  await expect(page.locator(".market-hero")).toContainText("Price unavailable");
  await expect(page.locator(".market-hero")).toContainText(
    "No matching price found for this card version",
  );
  await expect(page.locator(".market-hero")).not.toContainText("Checking");
  await expect(page.locator(".market-hero")).not.toContainText("$200.00");
  await expect(page.locator(".market-hero")).not.toContainText(
    "Limited evidence",
  );
  await page.locator('#detailMoreToolsButton').click();
  await page.locator('[data-detail-tool="prices"] > summary').click();
  const matchingPricesUnavailable = page
    .locator('[data-detail-tool="prices"] .detail-section')
    .first()
    .locator(".unavailable-panel");
  await expect(matchingPricesUnavailable).toContainText(
    "Mica did not use graded evidence",
  );
  await expect(matchingPricesUnavailable).not.toContainText("$200.00");
  if (captureLabel === "final-correction") {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "auto" }));
    await page.screenshot({
      fullPage: false,
      path: `docs/evidence/sol-packet-01/final-correction-terminal-${page.viewportSize().width}.png`,
    });
  }

  await chooseGraded(page, "PSA", "10");
  await expect(page.locator(".market-hero")).toContainText("$200.00");
});

for (const scenario of [
  {
    label: "raw",
    item: watchEntry(),
    responseQuote: quote(),
    expectedPrice: "$10.00",
    expectedLookup: { condition: "Near Mint", grader: "", grade: "" },
  },
  {
    label: "graded",
    item: watchEntry({
      ...confirmedPrinting(),
      watchlistId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      cardState: "graded",
      rawCondition: null,
      condition: "Graded",
      gradingCompany: "PSA",
      grade: "10",
      gradeQualifier: "",
      currency: "EUR",
      currentPrice: 185,
      referencePrice: 185,
      startingMarketPrice: 180,
      targetPrice: 175,
      quotes: [
        quote({
          currency: "EUR",
          condition: null,
          gradingCompany: "PSA",
          grade: "10",
          amount: 185,
        }),
      ],
    }),
    responseQuote: quote({
      currency: "EUR",
      condition: null,
      gradingCompany: "PSA",
      grade: "10",
      amount: 185,
    }),
    expectedPrice: "€185.00",
    expectedLookup: { condition: "", grader: "PSA", grade: "10" },
  },
]) {
  test(`Watchlist ${scenario.label} row opens its saved context and reaches a matching price`, async ({
    page,
  }) => {
    const lookups = [];
    await setup(page, {
      onCards: async (route) => {
        lookups.push(
          JSON.parse(
            new URL(route.request().url()).searchParams.get("lookups"),
          )[0],
        );
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify(pricingPayload([scenario.responseQuote])),
        });
      },
    });
    await openWatchFromCollection(page, scenario.item);
    await expect(page.locator("#detailValuationState")).toHaveValue(
      scenario.item.cardState,
    );
    if (scenario.item.cardState === "graded") {
      await expect(page.locator("#detailValuationGrader")).toHaveValue("PSA");
      await expect(page.locator("#detailValuationGrade")).toHaveValue("10");
    } else {
      await expect(page.locator("#detailValuationCondition")).toHaveValue(
        "Near Mint",
      );
    }
    await expect.poll(() => lookups.length).toBeGreaterThan(0);
    expect(lookups.at(-1)).toMatchObject(scenario.expectedLookup);
    await expect(page.locator(".market-hero")).toContainText(
      scenario.expectedPrice,
    );
    await expect(page.locator(".market-hero")).not.toContainText("Checking");
    if (packet02Capture) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "auto" }));
      await page.screenshot({
        fullPage: false,
        path: `docs/evidence/sol-packet-02/${packet02Capture}-watch-${scenario.label}-${page.viewportSize().width}.png`,
      });
    }
  });
}

test("a PSA watch with an unconfirmed edition preserves its target and waits for confirmation before pricing", async ({ page }) => {
  const lookups = [];
  await setup(page);
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (["/api/cards", "/api/sales", "/api/market-sales"].includes(pathname)) lookups.push(pathname);
  });
  await openWatchFromCollection(page, watchEntry({
    cardState: "graded", rawCondition: null, condition: "Graded",
    gradingCompany: "PSA", grade: "10", gradeQualifier: "",
    currency: "EUR", targetPrice: 175, currentPrice: 185, referencePrice: 185,
    quotes: [quote({ currency: "EUR", condition: null, gradingCompany: "PSA", grade: "10", amount: 185 })],
  }));
  await expect(page.locator("#detailTitle")).toContainText("PSA 10");
  await expect(page.locator(".watch-banner")).toContainText("€175.00");
  await expect(page.locator("#detailContent")).not.toContainText("€185.00");
  await expect(page.locator("#checkExactSalesButton")).toHaveCount(0);
  await page.locator("#confirmPrintingButton").click();
  await expect(page.locator("#printingEdition")).toBeVisible();
  expect(lookups).toEqual([]);
});

test("a lone raw watch never masquerades as the selected graded research context", async ({
  page,
}) => {
  let watchPayload;
  const watchMethods = [];
  await setup(page, {
    onSupabase: async (route) => {
      const url = new URL(route.request().url());
      if (!url.pathname.endsWith("/rest/v1/card_watchlist")) return false;
      watchMethods.push(route.request().method());
      if (route.request().method() === "POST") {
        watchPayload = route.request().postDataJSON();
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify([
            {
              ...watchPayload,
              id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
              created_at: "2026-09-17T12:00:00.000Z",
              updated_at: "2026-09-17T12:00:00.000Z",
            },
          ]),
        });
        return true;
      }
      return false;
    },
  });
  await page.evaluate(
    async ({ appUrl, watched }) => {
      const { state } = await import(appUrl);
      state.watchlist = [watched];
    },
    { appUrl, watched: watchEntry() },
  );
  await openCard(page);
  await chooseGraded(page, "PSA", "10");
  await expect(page.locator("#watchCardButton")).toHaveText("Watch card");
  await page.locator("#watchCardButton").click();
  await expect(page.locator("#sheetTitle")).toHaveText("Watch this card");
  await expect(page.locator("#watchState")).toHaveValue("graded");
  await expect(page.locator("#watchGrader")).toHaveValue("PSA");
  await expect(page.locator("#watchGrade")).toHaveValue("10");
  await page
    .getByRole("button", { name: "Watch this card", exact: true })
    .click();
  await expect.poll(() => watchPayload).toBeTruthy();
  expect(watchMethods).toEqual(["POST"]);
  expect(watchPayload).toMatchObject({
    card_state: "graded",
    grader: "PSA",
    grade: "10",
    currency: "USD",
  });
  expect(watchPayload.identity_snapshot).toMatchObject({
    variantId: exactCard().variantId,
    language: "en",
    finish: "reverse_holofoil",
  });
});

test("sign-in interruption restores the exact PSA 10 Add draft and idempotent retry", async ({
  page,
}) => {
  const writes = [];
  const accountProfiles = {
    [ownerId]: { onboardingCompletedAt: "2026-09-01T12:00:00.000Z" },
  };
  await setup(page, {
    accountProfiles,
    onSupabase: async (route) => {
      const url = new URL(route.request().url());
      if (!url.pathname.endsWith("/rpc/create_graded_copy_position"))
        return false;
      writes.push(route.request().postDataJSON());
      if (writes.length === 1)
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ message: "interrupted response" }),
        });
      else
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
        });
      return true;
    },
  });
  await openCard(page);
  await chooseGraded(page, "PSA", "10");
  await page.locator("#addLibraryButton").click();
  await expect(page.locator("#positionQuantity")).toHaveValue("1");
  await expect(page.locator("#positionQuantity")).toHaveAttribute("readonly");
  await page.locator("#positionMoreSummary").click();
  await expect(page.locator("#positionAcquisitionMethod")).not.toBeVisible();
  await expect(page.locator("#positionAcquisitionMethod")).toHaveValue("direct_purchase");
  await page.locator("#positionTotalCost").fill("27.50");
  await page.locator("#positionDate").fill("2026-09-01");

  await page.evaluate(async (appUrl) => {
    const { applySession } = await import(appUrl);
    await applySession(null);
  }, appUrl);
  await expect(page.locator("#positionForm")).toHaveCount(0);
  expect(writes).toHaveLength(0);
  expect(
    await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("mica:pending-profile-action")),
    ),
  ).toMatchObject({
    action: "add",
    ownerId,
    prefill: {
      cardState: "graded",
      grader: "PSA",
      grade: "10",
      quantity: "1",
      totalAcquisitionCost: "27.50",
      transactionDate: "2026-09-01",
    },
  });

  await initializeAccount(page, ownerId);
  await expect(page.locator("#positionState")).toHaveValue("graded");
  await expect(page.locator("#positionGrader")).toHaveValue("PSA");
  await expect(page.locator("#positionGrade")).toHaveValue("10");
  await expect(page.locator("#positionQuantity")).toHaveValue("1");
  await expect(page.locator("#positionTotalCost")).toHaveValue("27.50");
  await expect(page.locator("#positionDate")).toHaveValue("2026-09-01");
  expect(writes).toHaveLength(0);

  await page.getByRole("button", { name: "Add card", exact: true }).click();
  await expect(page.locator("#positionError")).toContainText(
    "Your details are still here",
  );
  await page.getByRole("button", { name: "Add card", exact: true }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].p_idempotency_key).toBe(writes[0].p_idempotency_key);
  expect(writes[1]).toMatchObject({
    p_variant_id: exactCard().variantId,
    p_card_state: "graded",
    p_grader: "PSA",
    p_grade: "10",
    p_quantity: 1,
  });
  expect(writes[1].p_identity).toMatchObject({
    language: "en",
    finish: "reverse_holofoil",
  });
});

test("sign-in interruption restores the exact graded Watch draft without writing", async ({
  page,
}) => {
  const writes = [];
  const accountProfiles = {
    [ownerId]: { onboardingCompletedAt: "2026-09-01T12:00:00.000Z" },
  };
  await setup(page, {
    accountProfiles,
    onSupabase: async (route) => {
      const url = new URL(route.request().url());
      if (
        route.request().method() !== "GET" &&
        (url.pathname.endsWith("/rest/v1/card_watchlist") ||
          url.pathname.endsWith("/rpc/create_collection_position"))
      )
        writes.push(route.request().url());
      return false;
    },
  });
  await openCard(page);
  await chooseGraded(page, "PSA", "10");
  await page.locator("#watchCardButton").click();
  await page.locator("#watchTarget").fill("175");
  await page.locator("#watchNotes").fill("Auction ceiling");
  await page.evaluate(async (appUrl) => {
    const { applySession } = await import(appUrl);
    await applySession(null);
  }, appUrl);
  expect(writes).toEqual([]);

  await initializeAccount(page, ownerId);
  await expect(page.locator("#watchState")).toHaveValue("graded");
  await expect(page.locator("#watchGrader")).toHaveValue("PSA");
  await expect(page.locator("#watchGrade")).toHaveValue("10");
  await expect(page.locator("#watchTarget")).toHaveValue("175");
  await expect(page.locator("#watchNotes")).toHaveValue("Auction ceiling");
  expect(writes).toEqual([]);
});

test("a different account cannot see or revive an interrupted private Watch draft", async ({
  page,
}) => {
  const actionWrites = [];
  const accountProfiles = {
    [otherOwnerId]: { onboardingCompletedAt: "2026-09-01T12:00:00.000Z" },
  };
  await setup(page, {
    accountProfiles,
    onSupabase: async (route) => {
      const url = new URL(route.request().url());
      if (
        route.request().method() !== "GET" &&
        (url.pathname.endsWith("/rest/v1/card_watchlist") ||
          url.pathname.endsWith("/rpc/create_collection_position"))
      )
        actionWrites.push(route.request().url());
      return false;
    },
  });
  await openCard(page, exactCard({ name: "Account A private card" }));
  await chooseGraded(page, "PSA", "10");
  await page.locator("#watchCardButton").click();
  await page.locator("#watchTarget").fill("175");
  await page.locator("#watchNotes").fill("Account A private draft note");
  await page.evaluate(async (appUrl) => {
    const { applySession } = await import(appUrl);
    await applySession(null);
  }, appUrl);

  await initializeAccount(page, otherOwnerId);
  await expect(page.locator("#watchlistForm")).toHaveCount(0);
  await expect(page.locator("#positionForm")).toHaveCount(0);
  await expect(page.getByText("Account A private draft note")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Account A private card" }),
  ).not.toBeVisible();
  expect(
    await page.evaluate(() =>
      sessionStorage.getItem("mica:pending-profile-action"),
    ),
  ).toBeNull();

  await page.evaluate(async (appUrl) => {
    const { applySession } = await import(appUrl);
    await applySession(null);
  }, appUrl);
  await initializeAccount(page, otherOwnerId);
  await expect(page.locator("#watchlistForm")).toHaveCount(0);
  expect(actionWrites).toEqual([]);
});

test("a different account cannot see an interrupted private Add purchase draft", async ({
  page,
}) => {
  const actionWrites = [];
  const accountProfiles = {
    [otherOwnerId]: { onboardingCompletedAt: "2026-09-01T12:00:00.000Z" },
  };
  await setup(page, {
    accountProfiles,
    onSupabase: async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/rpc/create_graded_copy_position"))
        actionWrites.push(route.request().postDataJSON());
      return false;
    },
  });
  await openCard(page, exactCard({ name: "Account A purchase draft" }));
  await chooseGraded(page, "PSA", "10");
  await page.locator("#addLibraryButton").click();
  await expect(page.locator("#positionQuantity")).toHaveValue("1");
  await expect(page.locator("#positionQuantity")).toHaveAttribute("readonly");
  await page.locator("#positionMoreSummary").click();
  await page.locator("#positionTotalCost").fill("27.50");
  await page.locator("#positionDate").fill("2026-09-01");
  await page.evaluate(async (appUrl) => {
    const { applySession } = await import(appUrl);
    await applySession(null);
  }, appUrl);

  await initializeAccount(page, otherOwnerId);
  await expect(page.locator("#positionForm")).toHaveCount(0);
  await expect(page.locator('input[value="27.50"]')).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Account A purchase draft" }),
  ).not.toBeVisible();
  expect(
    await page.evaluate(() =>
      sessionStorage.getItem("mica:pending-profile-action"),
    ),
  ).toBeNull();
  expect(actionWrites).toEqual([]);
});

test("same-owner Watch draft waits for automatic account setup and preserves stored preferences", async ({
  page,
}) => {
  const actionWrites = [];
  let pendingProfile;
  const accountProfiles = { [ownerId]: { onboardingCompletedAt: null, preferences: { softwareMode: "seller", collectorGoal: "selling", experienceLevel: "professional", tradeValuePercent: 73 } } };
  await setup(page, {
    accountProfiles,
    onSupabase: async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/rest/v1/profiles") && route.request().method() === "POST") { pendingProfile = route; return true; }
      if (
        route.request().method() !== "GET" &&
        (url.pathname.endsWith("/rest/v1/card_watchlist") ||
          url.pathname.endsWith("/rpc/create_collection_position"))
      )
        actionWrites.push(route.request().url());
      return false;
    },
  });
  await openCard(page);
  await chooseGraded(page, "PSA", "10");
  await page.locator("#watchCardButton").click();
  await page.locator("#watchTarget").fill("175");
  await page.locator("#watchNotes").fill("Resume after onboarding");
  await page.evaluate(async (appUrl) => {
    const { applySession } = await import(appUrl);
    await applySession(null);
  }, appUrl);

  await initializeAccount(page, ownerId);
  await expect.poll(() => Boolean(pendingProfile)).toBe(true);
  await expect(page.locator("#onboardingDialog")).toBeVisible();
  await expect(page.locator("#onboardingForm")).toHaveAttribute("aria-busy", "true");
  await expect(page.locator('input[name="softwareMode"], input[name="experience"]')).toHaveCount(0);
  await expect(page.locator("#watchlistForm")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("mica:pending-profile-action")),
    ),
  ).toMatchObject({ ownerId, notes: "Resume after onboarding" });

  const profileWrite = pendingProfile.request().postDataJSON();
  expect(profileWrite.preferences).toMatchObject(accountProfiles[ownerId].preferences);
  expect(profileWrite.onboarding_completed_at).toBeTruthy();
  await pendingProfile.fulfill({ contentType: "application/json", body: JSON.stringify(profileWrite) });
  await expect(page.locator("#onboardingDialog")).toHaveCount(0);
  await expect(page.locator("#watchState")).toHaveValue("graded");
  await expect(page.locator("#watchGrader")).toHaveValue("PSA");
  await expect(page.locator("#watchGrade")).toHaveValue("10");
  await expect(page.locator("#watchTarget")).toHaveValue("175");
  await expect(page.locator("#watchNotes")).toHaveValue(
    "Resume after onboarding",
  );
  expect(actionWrites).toEqual([]);
});

test("late account setup cannot replace another owner's profile or reopen a private draft", async ({ page }) => {
  let pendingProfile;
  const accountProfiles = {
    [ownerId]: { onboardingCompletedAt: null },
    [otherOwnerId]: { onboardingCompletedAt: "2026-09-01T12:00:00.000Z", preferences: { sellingFeePercent: 7 } },
  };
  await setup(page, { accountProfiles, onSupabase: async route => {
    if (new URL(route.request().url()).pathname.endsWith("/rest/v1/profiles") && route.request().method() === "POST") { pendingProfile = route; return true; }
    return false;
  } });
  await openCard(page);
  await chooseGraded(page, "PSA", "10");
  await page.locator("#watchCardButton").click();
  await page.locator("#watchNotes").fill("Private account A draft");
  await page.evaluate(async url => (await import(url)).applySession(null), appUrl);
  await initializeAccount(page, ownerId);
  await expect.poll(() => Boolean(pendingProfile)).toBe(true);
  await initializeAccount(page, otherOwnerId);
  await expect(page.locator("#onboardingDialog")).toHaveCount(0);
  await expect(page.locator("#appShell")).not.toHaveAttribute("aria-hidden", "true");
  expect(await page.locator("#appShell").evaluate(node => node.inert)).toBe(false);
  await pendingProfile.fulfill({ contentType: "application/json", body: JSON.stringify(pendingProfile.request().postDataJSON()) });
  await expect.poll(() => page.evaluate(async url => (await import(url)).state.profile?.id, appUrl)).toBe(otherOwnerId);
  expect(await page.evaluate(async url => (await import(url)).state.preferences.sellingFeePercent, appUrl)).toBe(7);
  await expect(page.locator("#watchlistForm")).toHaveCount(0);
  await expect(page.getByText("Private account A draft")).toHaveCount(0);
});

test("currency save failure retains the selection and retries without changing other preferences", async ({page}) => {
  let attempts=0;
  await setup(page,{accountProfiles:{[ownerId]:{onboardingCompletedAt:"2026-09-01T12:00:00.000Z"}},onSupabase:async route=>{
    if(new URL(route.request().url()).pathname.endsWith('/rest/v1/profiles') && route.request().method()==='POST') {
      attempts++;
      if(attempts===1) {await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'private server detail'})});return true;}
    }
    return false;
  }});
  await initializeAccount(page,ownerId);
  await page.evaluate(async url=>(await import(url)).routeTo('profile'),appUrl);
  await page.locator('#profileDisplayCurrency').selectOption('EUR');
  await expect(page.locator('#saveWorkflowDefaults')).toBeVisible();
  await expect(page.locator('#workflowDefaultsStatus')).toHaveText('Couldn’t save currency. Try again.');
  await page.evaluate(async url=>(await import(url)).renderCollection(),appUrl);
  await expect(page.locator('#profileDisplayCurrency')).toHaveValue('EUR');
  await page.getByRole('button',{name:'Retry save',exact:true}).click();
  await expect(page.locator('#workflowDefaultsStatus')).toHaveText('Changes saved');
  await expect(page.locator('#saveWorkflowDefaults')).toBeHidden();
  expect(attempts).toBe(2);
});

test("currency preference saves preserve hidden selling, mode and trade values", async ({ page }, testInfo) => {
  const writes = [];
  const preferences = { softwareMode: "seller", collectorGoal: "selling", experienceLevel: "professional", tradeValuePercent: 73, quickSalePercent: 61, sellingFeePercent: 7 };
  await setup(page, { accountProfiles: { [ownerId]: { onboardingCompletedAt: "2026-09-01T12:00:00.000Z", preferences } }, onSupabase: async route => {
    if (new URL(route.request().url()).pathname.endsWith("/rest/v1/profiles") && route.request().method() === "POST") writes.push(route.request().postDataJSON());
    return false;
  } });
  await initializeAccount(page, ownerId);
  await page.evaluate(async url => (await import(url)).routeTo("profile"), appUrl);
  for (const id of ["defaultTradePercent", "defaultQuickSalePercent", "sharePortfolioButton", "insuranceReportButton", "softwareModeSettings"])
    await expect(page.locator("#" + id)).toBeHidden();
  await page.evaluate(() => {
    document.querySelector("#defaultTradePercent").value = "1";
    document.querySelector("#defaultQuickSalePercent").value = "2";
    document.querySelector("#defaultSellingFeePercent").value = "9";
    document.querySelector("#saveWorkflowDefaults").click();
  });
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].preferences).toMatchObject(preferences);
  expect(writes[0]).not.toHaveProperty("display_currency");
  await expect(page.locator("#workflowDefaultsStatus")).toHaveText("Changes saved");
  await expect(page.locator("#gradingCalibration, #advancedSettings")).toHaveCount(0);
  await page.locator("#profileCollectionTools > summary").click();
  const heading = await page.locator("#profileTitle").boundingBox();
  const secondary = await page.locator("#collectionInsights").boundingBox();
  expect(secondary.y).toBeGreaterThan(heading.y + heading.height);
  await page.screenshot({path:testInfo.outputPath("profile-viewport-fixture.png"),animations:"disabled"});
});

test("saved display currency converts the portfolio and survives profile reload without changing native items", async ({ page }, testInfo) => {
  const writes = [];
  const preferences = { softwareMode: "seller", tradeValuePercent: 73, sellingFeePercent: 7 };
  await setup(page, { accountProfiles: { [ownerId]: { onboardingCompletedAt: "2026-09-01T12:00:00.000Z", preferences } }, onSupabase: async route => {
    if (new URL(route.request().url()).pathname.endsWith("/rest/v1/profiles") && route.request().method() === "POST") writes.push(route.request().postDataJSON());
    return false;
  } });
  const date = new Date().toISOString().slice(0,10); const hash = "a".repeat(64);
  let rateCalls = 0;
  await page.route("**/api/fx", route => {
    if (++rateCalls === 1) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "rate_unavailable" }) });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ sourceId: "ecb-eurofxref-daily", sourceUrl: "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", base: "EUR", quote: "USD", units: "USD per EUR", rate: 1.25, effectiveDate: date, fetchedAt: new Date().toISOString(), contentSha256: hash, rateRef: "ecb-eurofxref-daily:"+date+":"+hash }) }); });
  await initializeAccount(page, ownerId);
  await page.evaluate(async url => {
    const { state, renderCollection, routeTo } = await import(url);
    state.items = [
      { uid: "currency-usd", id: "sealed:usd", name: "USD sealed", cardState: "sealed", status: "owned", currency: "USD", quantity: 1, price: 100, pricingStatus: "live", costBasis: 60, quotes: [], transactions: [], lots: [], tags: [], thumb: "/icons/icon.svg" },
      { uid: "currency-eur", id: "sealed:eur", name: "EUR sealed", cardState: "sealed", status: "owned", currency: "EUR", quantity: 1, price: 100, pricingStatus: "live", costBasis: 90, quotes: [], transactions: [], lots: [], tags: [], thumb: "/icons/icon.svg" },
    ];
    renderCollection(); routeTo("dashboard");
  }, appUrl);
  await expect(page.locator("#portfolioValue")).toHaveText("$225.00");
  await expect(page.locator("#retryDisplayFx")).toBeHidden();
  expect(rateCalls).toBe(2);
  await expect(page.locator("#portfolioChange")).toHaveAttribute("title", "ECB rate " + date + " · indicative conversion");
  await expect(page.locator("#valuationNote")).toContainText("ECB rate " + date);
  await page.evaluate(async url => (await import(url)).routeTo("profile"), appUrl);
  await expect(page.locator("#currencyButton")).toHaveCount(0);
  await expect(page.locator("#everydaySettings #profileDisplayCurrency")).toBeVisible();
  await expect(page.locator("#everydaySettings #saveWorkflowDefaults")).toBeHidden();
  for (const id of ["profileDisplayCurrency", "saveWorkflowDefaults"]) expect(await page.locator("#"+id).evaluate(el=>parseFloat(getComputedStyle(el).borderTopRightRadius))).toBeGreaterThanOrEqual(10);
  await page.locator("#profileDisplayCurrency").selectOption("EUR");
  await expect(page.locator("#workflowDefaultsStatus")).toHaveText("Changes saved");
  expect(writes).toHaveLength(1);
  expect(writes[0].display_currency).toBe("EUR");
  expect(writes[0].preferences).toMatchObject(preferences);
  await page.locator("#everydaySettings").scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("everyday-currency-fixture.png"),animations:"disabled"});
  await page.evaluate(async url => (await import(url)).routeTo("dashboard"), appUrl);
  await expect(page.locator("#portfolioValue")).toHaveText("€180.00");
  await expect(page.locator(".dashboard-card-row").filter({hasText:"USD sealed"})).toContainText("€80.00");
  await expect(page.locator("#portfolioToplineLabel")).toHaveText("Total portfolio value");
  await expect(page.locator("#costBasis")).toHaveText("€138.00");
  await expect(page.locator("#gradedOwnedCount")).toHaveText("€138.00");
  const native = await page.evaluate(async url => (await import(url)).state.items.map(item => ({ currency:item.currency, price:item.price, costBasis:item.costBasis })), appUrl);
  expect(native).toEqual([{ currency:"USD", price:100, costBasis:60 }, { currency:"EUR", price:100, costBasis:90 }]);
  await page.evaluate(async url => (await import(url)).routeTo("collection"), appUrl);
  await expect(page.locator(".ledger-row").filter({ hasText: "USD sealed" }).locator(".position-price-grid")).toContainText("€80.00");
  await expect(page.locator(".ledger-row").filter({ hasText: "USD sealed" }).locator(".position-price-grid")).not.toContainText("Paid");
  await expect(page.locator(".ledger-row").filter({ hasText: "USD sealed" }).locator(".position-price-grid strong").first()).toHaveAttribute("title", /Original \$100.00.*ECB rate/);
  await page.evaluate(async url => {
    const app = await import(url);
    app.openCardDetail(app.state.items[0], true);
  }, appUrl);
  await expect(page.locator(".market-hero > strong")).toHaveText("€80.00");
  await expect(page.locator(".detail-meta")).not.toContainText("Catalog ID");
  await page.locator(".market-hero .price-source-details > summary").click();
  expect((await page.locator(".market-hero").innerText()).match(/Updated date unavailable/g)).toHaveLength(1);
  expect(await page.locator(".detail-identity").evaluate(element => getComputedStyle(element).boxShadow)).toBe("none");
  expect(await page.locator(".market-hero").evaluate(element => getComputedStyle(element).boxShadow)).toBe("none");
  await expect(page.locator(".owned-banner")).toContainText("€80.00 each");
  await expect(page.locator(".detail-performance")).toContainText("€32.00");
  await expect(page.locator(".detail-currency-note")).toContainText("ECB rate dated " + date);
  await page.screenshot({ path: testInfo.outputPath("selected-currency-detail-fixture.png"), fullPage: true });
  await page.locator('[data-detail-tool="purchases"] > summary').click();
  await expect(page.locator(".position-summary")).toContainText("$60.00");
  await expect(page.locator(".position-summary")).toContainText("€80.00 each");
  expect(await page.evaluate(async url => (await import(url)).state.items[0].currency, appUrl)).toBe("USD");
  await initializeAccount(page, ownerId);
  expect(await page.evaluate(async url => (await import(url)).state.profile.displayCurrency, appUrl)).toBe("EUR");
  await expect(page.locator("#profileDisplayCurrency")).toHaveValue("EUR");
});

for (const invalidDraft of [
  {
    name: "legacy ownerless",
    value: JSON.stringify({
      action: "watch",
      card: exactCard(),
      valuationContext: {
        cardState: "graded",
        condition: "",
        gradingCompany: "PSA",
        grade: "10",
        currency: "USD",
      },
      targetPrice: "175",
      notes: "Legacy private note",
      savedAt: Date.now(),
    }),
  },
  {
    name: "expired",
    value: JSON.stringify({
      action: "watch",
      ownerId,
      card: exactCard(),
      valuationContext: {
        cardState: "graded",
        condition: "",
        gradingCompany: "PSA",
        grade: "10",
        currency: "USD",
      },
      targetPrice: "175",
      notes: "Expired private note",
      savedAt: 1,
    }),
  },
  { name: "malformed", value: "{" },
]) {
  test(`initializer discards a ${invalidDraft.name} private draft`, async ({
    page,
  }) => {
    const accountProfiles = {
      [ownerId]: { onboardingCompletedAt: "2026-09-01T12:00:00.000Z" },
    };
    await setup(page, { accountProfiles });
    await page.evaluate((value) => {
      sessionStorage.setItem("mica:pending-profile-action", value);
    }, invalidDraft.value);
    await initializeAccount(page, ownerId);
    await expect(page.locator("#watchlistForm")).toHaveCount(0);
    await expect(page.locator("#positionForm")).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("mica:pending-profile-action"),
      ),
    ).toBeNull();
  });
}

test("Library row opens the chosen saved position and research does not mutate either copy", async ({
  page,
}) => {
  const mutations = [];
  await setup(page, {
    onSupabase: async (route) => {
      if (
        route.request().method() !== "GET" &&
        !route.request().url().includes("/auth/")
      )
        mutations.push({
          method: route.request().method(),
          url: route.request().url(),
        });
      return false;
    },
  });
  const raw = ownedEntry();
  const graded = ownedEntry({
    uid: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    cardState: "graded",
    rawCondition: null,
    condition: "Graded",
    gradingCompany: "PSA",
    grade: "10",
    price: 200,
    quotes: [
      quote({
        condition: null,
        gradingCompany: "PSA",
        grade: "10",
        amount: 200,
      }),
    ],
    lots: [{ id: "lot-graded", quantity: 1, unitCost: 75 }],
  });
  await page.evaluate(
    async ({ appUrl, raw, graded }) => {
      const { state, renderCollection, routeTo } = await import(appUrl);
      state.items = [raw, graded];
      state.watchlist = [];
      state.ledgerView = "all";
      state.sidebarTarget = "collection";
      state.query = "Pikachu";
      state.setFilter = "Exact Test Set";
      document.querySelector("#collectionSearch").value = "Pikachu";
      routeTo("collection", { focus: false });
      renderCollection();
    },
    { appUrl, raw, graded },
  );
  await page.locator(`[data-open-position="${graded.uid}"]`).click();
  await expect(page.locator("#detailValuationState")).toHaveValue("graded");
  await expect(page.locator("#detailValuationGrader")).toHaveValue("PSA");
  await expect(page.locator("#detailValuationGrade")).toHaveValue("10");
  expect(
    await page.evaluate(
      async (appUrl) => (await import(appUrl)).state.detailId,
      appUrl,
    ),
  ).toBe(graded.uid);

  await openValueContext(page);
  await page.locator("#detailValuationState").selectOption("raw");
  await openValueContext(page);
  await page
    .locator("#detailValuationCondition")
    .selectOption("Lightly Played");
  await expect(page.locator(".market-hero")).toContainText("$7.00");
  expect(mutations).toEqual([]);
  expect(
    await page.evaluate(async (appUrl) => {
      const { state } = await import(appUrl);
      return state.items.map((item) => ({
        uid: item.uid,
        cardState: item.cardState,
        condition: item.condition,
        gradingCompany: item.gradingCompany,
        grade: item.grade,
        lots: item.lots,
      }));
    }, appUrl),
  ).toEqual([
    {
      uid: raw.uid,
      cardState: "raw",
      condition: "Near Mint",
      gradingCompany: null,
      grade: null,
      lots: raw.lots,
    },
    {
      uid: graded.uid,
      cardState: "graded",
      condition: "Graded",
      gradingCompany: "PSA",
      grade: "10",
      lots: graded.lots,
    },
  ]);
  await page.locator("#detailBack").click();
  await expect(page.locator("#view-collection")).toBeVisible();
  await expect(page.locator("#collectionSearch")).toHaveValue("Pikachu");
  expect(
    await page.evaluate(async (appUrl) => {
      const { state } = await import(appUrl);
      return { query: state.query, setFilter: state.setFilter };
    }, appUrl),
  ).toEqual({ query: "Pikachu", setFilter: "Exact Test Set" });
});

test("existing missing-set card link opens the exact catalog profile", async ({
  page,
}) => {
  const card = exactCard();
  await setup(page);
  await page.route("**/api/catalog?**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ cards: [card] }),
    }),
  );
  await page.evaluate(async (appUrl) => {
    const { bindSetSheet, openSheet, setSheetMarkup } = await import(appUrl);
    const group = {
      name: "Exact Test Set",
      language: "en",
      ownedCount: 0,
      ownedIds: new Set(),
      percent: 0,
      catalog: {
        name: "Exact Test Set",
        totalCount: 1,
        cards: [
          {
            name: "Pikachu",
            localId: "25",
            thumb: "/fixtures/profile-card.svg",
            externalIds: { tcgdex: "test-25" },
          },
        ],
      },
    };
    openSheet(setSheetMarkup(group));
    bindSetSheet(group);
  }, appUrl);
  await page.locator('[data-set-card="test-25"]').click();
  await expect(page.locator("#detailTitle .detail-title-name")).toHaveText("Pikachu");
  await expect(page.locator(".detail-meta")).toContainText("English");
  await expect(page.locator(".detail-meta")).toContainText("Reverse Holo");
  expect(
    await page.evaluate(
      async (appUrl) => (await import(appUrl)).state.detailCard.variantId,
      appUrl,
    ),
  ).toBe(card.variantId);
});

test("provider-normalized first-edition uncertainty stays unpriced through add and watch", async ({
  page,
}) => {
  let addPayload;
  let watchPayload;
  const offeredQuotes = [
    quote({ finish: "normal", amount: 123 }),
    quote({ finish: "1stEditionNormal", amount: 234 }),
    quote({ finish: "holofoil", amount: 345 }),
  ];
  await setup(page, {
    onCards: (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pricingPayload(offeredQuotes)),
      }),
    onSupabase: async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/rpc/create_collection_position")) {
        addPayload = route.request().postDataJSON();
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
        });
        return true;
      }
      if (
        url.pathname.endsWith("/rest/v1/card_watchlist") &&
        route.request().method() === "POST"
      ) {
        watchPayload = route.request().postDataJSON();
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify([
            {
              ...watchPayload,
              id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              created_at: "2026-09-17T12:00:00.000Z",
              updated_at: "2026-09-17T12:00:00.000Z",
            },
          ]),
        });
        return true;
      }
      return false;
    },
  });
  const card = unresolvedFirstEditionCard();
  await openCard(page, card);
  await expect(page.locator(".detail-meta")).toContainText("1st Edition");
  await expect(page.locator(".detail-meta")).not.toContainText("firstEdition");
  await openValueContext(page);
  await page.locator("#detailValuationCondition").selectOption("Near Mint");
  await expect(page.locator(".market-hero")).toContainText("Price unavailable");
  await expect(page.locator(".market-hero")).toContainText(
    "No matching price found for this card version",
  );
  await expect(page.locator(".market-hero")).not.toContainText("Checking");
  await expect(page.locator(".market-hero")).not.toContainText("$123.00");
  await expect(page.locator(".market-hero")).not.toContainText("$234.00");
  await expect(page.locator(".market-hero")).not.toContainText("$345.00");
  await page.locator(".identity-details summary").click();
  await expect(page.locator(".identity-secondary")).toContainText(
    "FinishUnknown",
  );
  await expect(page.locator(".identity-secondary")).toContainText(
    "Edition / stamp1st Edition",
  );

  await page.locator("#addLibraryButton").click();
  await expect(page.locator("#positionVariantId")).toHaveValue(card.variantId);
  await page.getByRole("button", { name: "Add card", exact: true }).click();
  await expect.poll(() => addPayload).toBeTruthy();
  expect(addPayload.p_variant_id).toBeNull();
  expect(addPayload.p_identity).toMatchObject({
    variantId: card.variantId,
    finish: "unknown",
    edition: "first_edition",
    promoType: "unknown",
  });

  await expect(page.locator("#view-scan")).toBeVisible();
  await openCard(page, card);
  await page.locator("#watchCardButton").click();
  await page
    .getByRole("button", { name: "Watch this card", exact: true })
    .click();
  await expect.poll(() => watchPayload).toBeTruthy();
  expect(watchPayload.variant_id).toBeNull();
  expect(watchPayload.identity_snapshot).toMatchObject({
    variantId: card.variantId,
    finish: "unknown",
    edition: "first_edition",
    promoType: "unknown",
  });
});

test("owned raw value stays separate through graded loading, failure, and retry", async ({
  page,
}) => {
  const gradedRequests = [];
  const ownershipWrites = [];
  await setup(page, {
    onCards: async (route) => {
      const lookup = JSON.parse(
        new URL(route.request().url()).searchParams.get("lookups"),
      )[0];
      if (lookup.grader === "PSA") {
        gradedRequests.push(route);
        return;
      }
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pricingPayload()),
      });
    },
    onSupabase: async (route) => {
      const url = new URL(route.request().url());
      if (
        /collection_items|create_collection_position/.test(url.pathname) &&
        route.request().method() !== "GET"
      )
        ownershipWrites.push(route.request().method());
      return false;
    },
  });
  const owned = exactCard({
    uid: "55555555-5555-4555-8555-555555555555",
    cardState: "raw",
    status: "owned",
    rawCondition: "near_mint",
    condition: "Near Mint",
    quantity: 1,
    currency: "USD",
    price: 10,
    pricingStatus: "live",
    pricingUpdatedAt: "2026-09-16T12:00:00.000Z",
    quotes: [quote()],
    transactions: [],
    lots: [],
    tags: [],
  });
  await openCard(page, owned, true);
  await expect(page.locator(".market-hero")).toContainText("$10.00");
  await chooseGraded(page, "PSA", "10");
  await expect.poll(() => gradedRequests.length).toBeGreaterThan(0);
  const comparison = page.locator(".collection-price");
  const savedPrice = () => page.evaluate(async url => (await import(url)).state.items[0].price, appUrl);
  await expect(comparison).toContainText("Checking…");
  await expect(comparison).not.toContainText("$10.00");
  expect(await savedPrice()).toBe(10);

  const failedCount = gradedRequests.length;
  await Promise.all(
    gradedRequests.map((route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: "{}",
      }),
    ),
  );
  await expect(comparison).toContainText("Estimate unavailable");
  await expect(comparison).not.toContainText("$10.00");
  await expect(page.locator('[data-detail-tool="prices"],[data-detail-tool="provider-index"]')).toHaveCount(0);
  expect(await savedPrice()).toBe(10);
  await page.locator("#retryPricingButton").click();
  await expect.poll(() => gradedRequests.length).toBeGreaterThan(failedCount);
  await Promise.all(
    gradedRequests.slice(failedCount).map((route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pricingPayload()),
      }),
    ),
  );
  await expect(comparison).toContainText("$200.00");
  await expect(comparison).toContainText("Market estimate");
  await expect(page.locator(".detail-performance")).toContainText("Saved copy");
  const saved = await page.evaluate(async (appUrl) => {
    const { state } = await import(appUrl);
    const item = state.items[0];
    return {
      cardState: item.cardState,
      rawCondition: item.rawCondition,
      condition: item.condition,
      gradingCompany: item.gradingCompany || "",
      grade: item.grade || "",
      price: item.price,
    };
  }, appUrl);
  expect(saved).toEqual({
    cardState: "raw",
    rawCondition: "near_mint",
    condition: "Near Mint",
    gradingCompany: "",
    grade: "",
    price: 10,
  });
  expect(ownershipWrites).toEqual([]);
});

test("late raw pricing cannot replace the newly selected graded context", async ({
  page,
}) => {
  const pending = [];
  await setup(page, {
    onCards: (route) => {
      const lookup = JSON.parse(
        new URL(route.request().url()).searchParams.get("lookups"),
      )[0];
      pending.push({ route, lookup });
    },
  });
  await openCard(page);
  await openValueContext(page);
  await page.locator("#detailValuationCondition").selectOption("Near Mint");
  await expect
    .poll(() => pending.some(({ lookup }) => lookup.condition === "Near Mint"))
    .toBe(true);
  await chooseGraded(page, "PSA", "10");
  await expect
    .poll(() =>
      pending.some(
        ({ lookup }) => lookup.grader === "PSA" && lookup.grade === "10",
      ),
    )
    .toBe(true);
  const gradedRequests = pending.filter(
    ({ lookup }) => lookup.grader === "PSA" && lookup.grade === "10",
  );
  await Promise.all(
    gradedRequests.map(({ route }) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pricingPayload()),
      }),
    ),
  );
  await expect(page.locator(".market-hero")).toContainText("$200.00");
  const rawRequests = pending.filter(
    ({ lookup }) => lookup.condition === "Near Mint",
  );
  await Promise.all(
    rawRequests.map(({ route }) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pricingPayload([quote({ amount: 10 })])),
      }),
    ),
  );
  await expect(page.locator(".market-hero")).toContainText("$200.00");
  await expect(page.locator(".market-hero")).not.toContainText("$10.00");
});

test("late raw-condition evidence cannot replace a newer owned research context", async ({
  page,
}) => {
  const delayed = [];
  await setup(page, {
    onCards: async (route) => {
      const lookup = JSON.parse(
        new URL(route.request().url()).searchParams.get("lookups"),
      )[0];
      if (["Lightly Played", "Damaged"].includes(lookup.condition)) {
        delayed.push({ route, lookup });
        return;
      }
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pricingPayload()),
      });
    },
  });
  const owned = exactCard({
    uid: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    cardState: "raw",
    status: "owned",
    rawCondition: "near_mint",
    condition: "Near Mint",
    quantity: 1,
    currency: "USD",
    price: 10,
    pricingStatus: "live",
    pricingUpdatedAt: "2026-09-16T12:00:00.000Z",
    quotes: [quote()],
    transactions: [],
    lots: [],
    tags: [],
  });
  await openCard(page, owned, true);
  await expect(page.locator(".market-hero")).toContainText("$10.00");

  await openValueContext(page);
  await page
    .locator("#detailValuationCondition")
    .selectOption("Lightly Played");
  await expect
    .poll(() =>
      delayed.some(({ lookup }) => lookup.condition === "Lightly Played"),
    )
    .toBe(true);
  await expect(page.locator(".market-hero")).toContainText("Checking…");
  await expect(page.locator(".market-hero")).not.toContainText("$10.00");

  await openValueContext(page);
  await page.locator("#detailValuationCondition").selectOption("Damaged");
  await expect
    .poll(() => delayed.some(({ lookup }) => lookup.condition === "Damaged"))
    .toBe(true);
  const lightlyPlayed = delayed.filter(
    ({ lookup }) => lookup.condition === "Lightly Played",
  );
  await Promise.all(
    lightlyPlayed.map(({ route }) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          pricingPayload([quote({ condition: "Lightly Played", amount: 7 })]),
        ),
      }),
    ),
  );
  await expect(page.locator(".market-hero")).toContainText("Checking…");
  await expect(page.locator(".market-hero")).not.toContainText("$7.00");
  await expect(page.locator(".market-hero")).not.toContainText("$10.00");

  const damaged = delayed.filter(
    ({ lookup }) => lookup.condition === "Damaged",
  );
  await Promise.all(
    damaged.map(({ route }) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          pricingPayload([quote({ condition: "Damaged", amount: 3 })]),
        ),
      }),
    ),
  );
  await expect(page.locator(".market-hero")).toContainText("$3.00");
  // Researching Damaged must not erase the saved Near Mint copy valuation.
  await expect(page.locator(".detail-performance")).toContainText("Saved copy");
  expect(await page.evaluate(async url => (await import(url)).state.items[0].price, appUrl)).toBe(10);
});

test("add and watch payloads retain the selected canonical identity and unknown raw condition", async ({
  page,
}) => {
  let addPayload;
  let watchPayload;
  await setup(page, {
    onSupabase: async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/rpc/create_collection_position")) {
        addPayload = route.request().postDataJSON();
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify("66666666-6666-4666-8666-666666666666"),
        });
        return true;
      }
      if (
        url.pathname.endsWith("/rest/v1/card_watchlist") &&
        route.request().method() === "POST"
      ) {
        watchPayload = route.request().postDataJSON();
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify([
            {
              ...watchPayload,
              id: "77777777-7777-4777-8777-777777777777",
              created_at: "2026-09-17T12:00:00.000Z",
              updated_at: "2026-09-17T12:00:00.000Z",
            },
          ]),
        });
        return true;
      }
      return false;
    },
  });
  const card = exactCard({
    id: "tcgdex:ja:test-25",
    catalogIdentityId: "tcgdex:ja:test-25",
    collectibleId: "88888888-8888-4888-8888-888888888888",
    variantId: "88888888-8888-4888-8888-888888888888",
    language: "ja",
    variant: "Holofoil",
    finish: "holofoil",
    variantOptions: [
      {
        id: "88888888-8888-4888-8888-888888888888",
        collectibleId: "88888888-8888-4888-8888-888888888888",
        label: "Holofoil",
        finish: "holofoil",
        edition: "unknown",
        promoType: "unknown",
        language: "ja",
        status: "needs_review",
      },
    ],
  });
  await openCard(page, card);
  await expect(page.locator(".detail-meta")).toContainText("Japanese");
  await expect(page.locator(".detail-meta")).toContainText("Holofoil");
  await page.locator("#addLibraryButton").click();
  await expect(page.locator("#positionVariantId")).toHaveValue(card.variantId);
  await expect(page.locator("#positionCondition")).toHaveValue("unknown");
  await page.getByRole("button", { name: "Add card", exact: true }).click();
  await expect.poll(() => addPayload).toBeTruthy();
  expect(addPayload).toMatchObject({
    p_card_id: card.cardId,
    p_variant_id: card.variantId,
    p_card_state: "raw",
    p_raw_condition: null,
  });
  expect(addPayload.p_identity).toMatchObject({
    collectibleId: card.collectibleId,
    variantId: card.variantId,
    language: "ja",
    finish: "holofoil",
    edition: "unknown",
    promoType: "unknown",
  });

  await expect(page.locator("#view-scan")).toBeVisible();
  await openCard(page, card);
  await page.locator("#watchCardButton").click();
  await expect(page.locator("#watchCondition")).toHaveValue("unknown");
  await page
    .getByRole("button", { name: "Watch this card", exact: true })
    .click();
  await expect.poll(() => watchPayload).toBeTruthy();
  expect(watchPayload).toMatchObject({
    card_id: card.cardId,
    variant_id: card.variantId,
    card_state: "raw",
    raw_condition: null,
  });
  expect(watchPayload.identity_snapshot).toMatchObject({
    collectibleId: card.collectibleId,
    variantId: card.variantId,
    language: "ja",
    finish: "holofoil",
    edition: "unknown",
    promoType: "unknown",
  });
});

for (const card of [
  exactCard({
    name: "Professor's Research",
    rarity: "Trainer",
    image: null,
    thumb: null,
  }),
  exactCard({
    name: "Basic Lightning Energy",
    rarity: "Energy",
    image: null,
    thumb: null,
  }),
]) {
  test(`${card.rarity} profile works without a Pokémon character or image`, async ({
    page,
  }) => {
    await setup(page);
    await openCard(page, card);
    await expect(page.locator("#detailTitle .detail-title-name")).toHaveText(card.name);
    await expect(page.locator(".detail-identity img")).toHaveAttribute(
      "src",
      "./icons/icon.svg",
    );
    await expect(page.locator(".detail-image")).toContainText(
      "Image unavailable",
    );
    await expect(page.locator("#addLibraryButton")).toBeVisible();
    await expect(page.locator("#watchCardButton")).toBeVisible();
  });
}

test("focused valuation controls stay visible between navigation and card actions", async ({
  page,
}) => {
  await setup(page);
  await openCard(page);
  await openValueContext(page);
  await page.locator("#detailValuationCondition").selectOption("Near Mint");
  await expect(page.locator(".market-hero")).toContainText("$10.00");
  const expectClearOfActions = async (selector) => {
    const control = page.locator(selector);
    await expect(control).toBeFocused();
    await expect
      .poll(() =>
        page.evaluate((target) => {
          const element = document.querySelector(target);
          const actions = document.querySelector(".detail-sticky-action");
          const rect = element.getBoundingClientRect();
          const actionRect = actions.getBoundingClientRect();
          const docked = getComputedStyle(actions).position === "fixed";
          const bar = document.querySelector(docked ? ".app-header" : ".detail-navigation");
          return rect.top >= bar.getBoundingClientRect().bottom && rect.bottom <= (docked ? actionRect.top : innerHeight);
        }, selector),
      )
      .toBe(true);
  };
  await expectClearOfActions("#detailValuationCondition");
  await openValueContext(page);
  await page.locator("#detailValuationState").selectOption("graded");
  await expectClearOfActions("#detailValuationState");
  await openValueContext(page);
  await page.locator("#detailValuationGrader").selectOption("PSA");
  await expectClearOfActions("#detailValuationGrader");
  await page.locator("#detailValuationGrade").evaluate((control) => {
    control.value = "10";
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expectClearOfActions("#detailValuationGrade");
  await expect(page.locator("#addLibraryButton")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
});

test("captures revised normal and uncertain profile viewports", async ({
  page,
}) => {
  test.skip(
    !captureLabel,
    "Evidence capture is run explicitly by the packet workflow.",
  );
  await setup(page);
  const width = page.viewportSize().width;
  const states = [
    {
      name: "normal",
      card: exactCard({
        identityStatus: "exact",
        edition: "unlimited",
        promoType: "none",
      }),
      expected: "$10.00",
    },
    {
      name: "uncertain",
      card: unresolvedFirstEditionCard(),
      expected: "Price unavailable",
    },
  ];
  for (const state of states) {
    await openCard(page, state.card);
    await openValueContext(page);
    await page.locator("#detailValuationCondition").selectOption("Near Mint");
    await expect(page.locator(".market-hero")).toContainText(state.expected);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "auto" }));
    await expect(page.locator("#detailTitle")).toBeInViewport();
    await expect(page.locator(".market-hero")).toBeInViewport();
    await expect(page.locator("#detailValuationState")).toBeInViewport();
    await expect(page.locator("#addLibraryButton")).toBeVisible();
    if (state.name === "normal")
      expect(
        await page.locator(".detail-image img").evaluate((image) => ({
          src: image.getAttribute("src"),
          loaded: image.complete && image.naturalWidth > 0,
        })),
      ).toEqual({ src: "/fixtures/profile-card.svg", loaded: true });
    await page.screenshot({
      fullPage: false,
      path: `docs/evidence/sol-packet-01/${captureLabel}-${state.name}-${width}.png`,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
  }
});

test("captures Packet 02 PSA action-prefill viewports", async ({ page }) => {
  test.skip(
    !packet02Capture,
    "Evidence capture is run explicitly by the packet workflow.",
  );
  await setup(page);
  await openCard(page);
  await chooseGraded(page, "PSA", "10");
  const width = page.viewportSize().width;

  await page.locator("#addLibraryButton").click();
  await expect(page.locator("#positionState")).toHaveValue("graded");
  await expect(page.locator("#positionGrader")).toHaveValue("PSA");
  await expect(page.locator("#positionGrade")).toHaveValue("10");
  await page.screenshot({
    fullPage: false,
    path: `docs/evidence/sol-packet-02/${packet02Capture}-action-add-${width}.png`,
  });
  await page.locator("#positionCancel").click();

  await page.locator("#watchCardButton").click();
  await expect(page.locator("#watchState")).toHaveValue("graded");
  await expect(page.locator("#watchGrader")).toHaveValue("PSA");
  await expect(page.locator("#watchGrade")).toHaveValue("10");
  await page.screenshot({
    fullPage: false,
    path: `docs/evidence/sol-packet-02/${packet02Capture}-action-watch-${width}.png`,
  });
});

test("captures owner-safe automatic account setup and resumed Watch viewports", async ({
  page,
}) => {
  test.skip(
    !packet02RevisionCapture,
    "Evidence capture is run explicitly by the packet workflow.",
  );
  const accountProfiles = { [ownerId]: { onboardingCompletedAt: null } };
  await setup(page, { accountProfiles });
  await openCard(page);
  await chooseGraded(page, "PSA", "10");
  await page.locator("#watchCardButton").click();
  await page.locator("#watchTarget").fill("175");
  await page.locator("#watchNotes").fill("Resume after onboarding");
  await page.evaluate(async (appUrl) => {
    const { applySession } = await import(appUrl);
    await applySession(null);
  }, appUrl);
  await initializeAccount(page, ownerId);

  const width = page.viewportSize().width;
  await expect(page.locator("#onboardingDialog")).toHaveCount(0);
  await expect(page.locator("#watchNotes")).toHaveValue(
    "Resume after onboarding",
  );
  await expect(page.locator("#bottomSheet")).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({
    fullPage: false,
    path: `docs/evidence/sol-packet-02/${packet02RevisionCapture}-resumed-watch-${width}.png`,
  });
});

async function openValueContext(page) {
  const context = page.locator('[data-detail-tool="valuation-context"]');
  const prices = page.locator('[data-detail-tool="prices"]').filter({has: context});
  if (await prices.count() && !(await prices.evaluate(element => element.open))) await prices.locator(":scope > summary").click();
  if (!(await context.evaluate(element => element.open))) await context.locator(":scope > summary").click();
}


test("card result leads with price and recovers provider images through the validated proxy", async ({ page }) => {
  let proxyReads = 0;
  await setup(page);
  await page.route("https://images.pkmnprices.com/cards/test.webp", route => route.abort());
  await page.route("**/api/card-image?*", route => { proxyReads++; return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1sAAAAASUVORK5CYII=", "base64") }); });
  await openCard(page, exactCard({ image: "https://images.pkmnprices.com/cards/test.webp", thumb: null }));
  await expect(page.locator(".market-hero")).toContainText("$10.00");
  await expect.poll(() => page.locator(".detail-image img").evaluate(i => i.complete && i.naturalWidth > 0 && new URL(i.src).pathname === "/api/card-image")).toBe(true);
  expect(proxyReads).toBeGreaterThan(0);
  const positions = await page.evaluate(() => ({ price: document.querySelector(".market-hero").getBoundingClientRect().top, chart: document.querySelector("#cardPriceHistory").getBoundingClientRect().top, metadata: document.querySelector(".detail-secondary").getBoundingClientRect().top }));
  expect(positions.price).toBeLessThan(positions.chart);
  expect(positions.metadata).toBeGreaterThan(positions.chart);
  await expect(page.locator("#cardHistoryRange")).toHaveAttribute("data-value", "all");
  await expect(page.locator("#cardHistoryRange button")).toHaveText(["1M", "6M", "1Y", "All"]);
});


test("public display rate completes across session changes instead of stranding loading", async ({ page }) => {
  await setup(page);
  const day = new Date().toISOString().slice(0, 10), hash = "a".repeat(64);
  await page.route("**/api/fx", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ sourceId: "ecb-eurofxref-daily", sourceUrl: "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", base: "EUR", quote: "USD", units: "USD per EUR", rate: 1.2, effectiveDate: day, fetchedAt: new Date(Date.now() - 1000).toISOString(), contentSha256: hash, rateRef: `ecb-eurofxref-daily:${day}:${hash}` }) }));
  await openCard(page);
  const status = await page.evaluate(async ({ appUrl, otherOwnerId }) => {
    const app = await import(appUrl);
    app.state.profile = { ...(app.state.profile || {}), displayCurrency: "EUR" };
    app.state.displayFxStatus = "idle";
    const pending = app.loadDisplayFx();
    app.state.session = { user: { id: otherOwnerId } };
    await pending;
    return app.state.displayFxStatus;
  }, { appUrl, otherOwnerId });
  expect(status).toBe("ready");
});

test("currency conversion recovers a transient failure once and reuses its validated rate", async ({ page }) => {
  await setup(page);
  let calls = 0;
  const day = new Date().toISOString().slice(0, 10), hash = "a".repeat(64);
  await page.route("**/api/fx", route => {
    calls++;
    return route.fulfill(calls === 1 ? { status: 502, body: "{}" } : { contentType: "application/json", body: JSON.stringify({ sourceId: "ecb-eurofxref-daily", sourceUrl: "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", base: "EUR", quote: "USD", units: "USD per EUR", rate: 1.2, effectiveDate: day, fetchedAt: new Date(Date.now() - 1000).toISOString(), contentSha256: hash, rateRef: `ecb-eurofxref-daily:${day}:${hash}` }) });
  });
  await openCard(page);
  const statuses = await page.evaluate(async url => {
    const app = await import(url);
    await app.loadDisplayFx();
    const first = app.state.displayFxStatus;
    await app.loadDisplayFx();
    return [first, app.state.displayFxStatus];
  }, appUrl);
  expect(statuses).toEqual(["ready", "ready"]);
  expect(calls).toBe(2);
});

for (const phase of ["while loading", "after loading"]) test(`same-account Safari auth announcement preserves card prices and history ${phase}`, async ({page}) => {
 const fresh=quote({amount:100,observedAt:new Date().toISOString(),retrievedAt:new Date().toISOString()}); const payload=pricingPayload([fresh]); payload.cards[0].history=[{...fresh,amount:90,recordedAt:"2026-10-01T00:00:00Z"},{...fresh,recordedAt:"2026-10-02T00:00:00Z"}]; payload.cards[0].historyStatus="live";
 let pending; await setup(page, {onCards: route => { pending=route; }}); await initializeAccount(page, ownerId); await openCard(page); await expect.poll(()=>Boolean(pending)).toBe(true);
 if (phase === "after loading") { await pending.fulfill({contentType:"application/json",body:JSON.stringify(payload)}); await expect(page.locator(".market-hero")).toContainText("$100.00"); }
 const before = await page.evaluate(async url=>{const app=await import(url); const before={route:app.state.route,id:app.state.detailId}; await app.applySession({user:{id:app.state.session.user.id},access_token:"refreshed-fixture-token"}); return before;},appUrl);
 expect(before.route).toBe("detail"); await expect(page.locator("#detailTitle .detail-title-name")).toHaveText("Pikachu");
 if (phase === "while loading") await pending.fulfill({contentType:"application/json",body:JSON.stringify(payload)});
 await expect(page.locator(".market-hero")).toContainText("$100.00"); await expect(page.locator("#positionChart")).toBeVisible();
 expect(await page.evaluate(async url=>{const app=await import(url);return app.state.session.access_token;},appUrl)).toBe("refreshed-fixture-token");
});

test("a scan condition enum renders its exact quote and history without changing the copy facts", async ({ page }) => {
  const lookups=[];
  await page.route("https://images.pkmnprices.com/cards/scan-fixture.webp",route=>route.fulfill({contentType:"image/svg+xml",body:fixtureCardImage}));
  await setup(page,{onCards:async route=>{
    lookups.push(JSON.parse(new URL(route.request().url()).searchParams.get("lookups"))[0]);
    const payload=pricingPayload();payload.cards[0].history=[{provider:"tcgplayer",currency:"USD",condition:"Near Mint",finish:"reverseHolofoil",amount:10,recordedAt:"2026-10-07T12:00:00Z"},{provider:"tcgplayer",currency:"USD",condition:"Near Mint",finish:"reverseHolofoil",amount:11,recordedAt:"2026-10-08T12:00:00Z"}];payload.cards[0].images={large:"https://images.pkmnprices.com/cards/scan-fixture.webp",small:"https://images.pkmnprices.com/cards/scan-fixture.webp"};payload.cards[0].historyStatus="live";
    await route.fulfill({contentType:"application/json",body:JSON.stringify(payload)});
  }});
  await page.evaluate(async appUrl=>{
    const app=await import(appUrl),card={id:"tcgdex:en:test-25",name:"Pikachu",set:"Exact Test Set",number:"025/100",language:"en",variant:"Reverse Holo",finish:"reverse_holofoil",edition:"unknown",cardState:"raw",condition:"near_mint",externalIds:{tcgdex:"test-25"}};
    app.openCardDetail(card,false,app.valuationContextForItem(card));
  },appUrl);
  await expect(page.locator(".market-hero")).toContainText("$10.00");
  await expect(page.locator("#positionChart")).toBeVisible();
  await expect(page.locator(".detail-image img")).toHaveAttribute("src",/images\.pkmnprices\.com/);
  expect(lookups.length).toBeGreaterThan(0);
  expect(new Set(lookups.map(row => JSON.stringify(row))).size).toBe(lookups.length);
  expect(lookups.every(row => row.condition === "Near Mint")).toBe(true);
  expect(await page.evaluate(async appUrl=>(await import(appUrl)).state.detailCard.condition,appUrl)).toBe("near_mint");
});

test("Watch All time preserves full recorded history through a current-price-only refresh", async ({page}) => {
  const requests=[];
  await setup(page,{onCards:async route=>{
    const url=new URL(route.request().url());requests.push(url.searchParams.get("history"));
    const lookup=JSON.parse(url.searchParams.get("lookups"))[0];
    const payload=pricingPayload([quote()]);payload.cards[0].providerCardId=lookup.clientId;
    payload.cards[0].historyStatus=url.searchParams.get("history")==="full"?"live":"not_requested";
    payload.cards[0].history=url.searchParams.get("history")==="full"?[{...quote(),recordedAt:"2025-01-01T00:00:00Z",amount:5},{...quote(),recordedAt:"2026-10-01T00:00:00Z",amount:9}]:[];
    await route.fulfill({contentType:"application/json",body:JSON.stringify(payload)});
  }});
  await openWatchFromCollection(page,watchEntry());
  await expect(page.locator("#cardHistoryRange")).toHaveAttribute("data-value", "all");
  await expect(page.locator("#cardPriceHistory")).toContainText("2025");
  expect(requests).toContain("full");
  await page.evaluate(async url=>{const app=await import(url);await app.refreshWatchlistPricing();},appUrl);
  await expect(page.locator("#cardPriceHistory")).toContainText("2025");
  expect(await page.evaluate(async url=>(await import(url)).state.watchlist[0].priceHistory.some(point=>point.recordedAt.startsWith("2025-01-01")),appUrl)).toBe(true);
  await page.locator("#detailMoreToolsButton").click();
  await expect(page.locator('[data-detail-tool="grading-comparison"]')).toHaveCount(0);
});

test("All time with one observation explains missing history without an empty chart or grading comparison", async ({page},testInfo) => {
  await setup(page);
  await openCard(page);
  await expect(page.locator("#cardPriceHistory")).toContainText("One price recorded");
  await expect(page.locator("#positionChart")).toHaveCount(0);
  await page.locator("#detailMoreToolsButton").click();
  await expect(page.locator('[data-detail-tool="grading-comparison"]')).toHaveCount(0);
  await expect(page.getByText("Compare grading outcomes",{exact:true})).toHaveCount(0);
  await page.screenshot({path:`docs/evidence/client-reset-2026-10-03/checkpoint-94-${testInfo.project.name}.png`,fullPage:true});
});

test("beta design keeps exact results readable in light and dark with one clear mobile action", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await setup(page);
  const card = exactCard({ identityStatus: "exact", edition: "unlimited", promoType: "none", price: 10, condition: "Near Mint", currency: "USD", priceHistory: [
    {date:"2026-01-01",amount:8,currency:"USD",condition:"Near Mint",finish:"reverseHolofoil",provider:"tcgplayer"},
    {date:"2026-09-16",amount:10,currency:"USD",condition:"Near Mint",finish:"reverseHolofoil",provider:"tcgplayer"},
  ] });
  await page.evaluate(async ({ appUrl, card }) => {
    document.body.dataset.uiTheme = "mica";
    document.body.dataset.workspace = "collector";
    document.body.dataset.softwareMode = "collector";
    const a = await import(appUrl);
    a.openCardDetail(card, false);
    a.state.detailScanDraft = {condition:"Near Mint"};
    a.renderDetail();
  }, {appUrl,card});
  await expect(page.locator("#detailTitle")).toContainText("Pikachu");
  await expect(page.locator(".market-hero")).toContainText("$10.00");
  for (const appearance of ["light", "dark"]) for (const width of [320,390,768,1440]) {
    await page.setViewportSize({width,height:width<760?844:1000});
    await page.evaluate(mode=>{document.body.dataset.appearance=mode;window.scrollTo(0,0);},appearance);
    const metrics = await page.evaluate(() => {
      const rgb = s => s.match(/[\d.]+/g).slice(0,3).map(Number);
      const lum = s => {const c=rgb(s).map(n=>{n/=255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;});return c[0]*.2126+c[1]*.7152+c[2]*.0722;};
      const ratio=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
      const button=getComputedStyle(document.querySelector("#addLibraryButton"));
      const title=getComputedStyle(document.querySelector("#detailTitle"));
      const view=getComputedStyle(document.querySelector("#view-detail"));
      const price=document.querySelector(".market-hero>strong");
      const action=document.querySelector(".detail-sticky-action").getBoundingClientRect();
      return {overflow:document.documentElement.scrollWidth-innerWidth,titleContrast:ratio(title.color,view.backgroundColor),buttonContrast:ratio(button.color,button.backgroundColor),priceBottom:price.getBoundingClientRect().bottom,actionTop:action.top,actionBottom:action.bottom,actionWidth:action.width};
    });
    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.titleContrast).toBeGreaterThanOrEqual(4.5);
    expect(metrics.buttonContrast).toBeGreaterThanOrEqual(4.5);
    if(width<760){
      await expect(page.locator(".bottom-nav")).toBeHidden();
      expect(metrics.actionBottom).toBeLessThanOrEqual(844);
      expect(metrics.actionWidth).toBeGreaterThanOrEqual(width-34);
      expect(metrics.priceBottom).toBeLessThan(metrics.actionTop);
    }
    await expect(page.locator(".scan-add-action button")).toHaveCount(1);
    await page.screenshot({path:`/tmp/mica102-detail-${appearance}-${width}-${testInfo.project.name}.png`,animations:"disabled"});
  }
  await page.locator("#detailBack").focus();
  expect(await page.locator("#detailBack").evaluate(n=>getComputedStyle(n).outlineStyle)).toBe("solid");
  await page.locator("#addLibraryButton").click();
  await expect(page.locator("#bottomSheet")).toBeVisible();
  await page.locator("#positionPurchaseDetails > summary").click();
  await expect(page.locator("#positionFree")).toBeVisible();
  expect(await page.locator("#positionPurchaseDetails").evaluate(n => getComputedStyle(n).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:`/tmp/mica102-add-dark-${testInfo.project.name}.png`,fullPage:true,animations:"disabled"});
});

test("settings use grouped rows, direct appearance choices and an isolated sign-out action", async ({page}, testInfo) => {
  let writes=0;
  await setup(page,{accountProfiles:{[ownerId]:{onboardingCompletedAt:"2026-09-01T12:00:00.000Z"}},onSupabase:async route=>{if(route.request().method()==="POST"&&new URL(route.request().url()).pathname.endsWith('/rest/v1/profiles')) writes++;return false;}});
  await initializeAccount(page,ownerId);
  await page.evaluate(async url=>(await import(url)).routeTo('profile'),appUrl);
  await expect(page.locator('#profileTitle')).toHaveText('Settings');
  await page.locator('[data-info="sources"]').click();
  const sources = page.locator("#bottomSheet .market-credits");
  for (const [name, href] of [
    [/CardCorpus/, "https://www.cardcorpus.com/docs/prices"],
    [/CC BY 4\.0/, "https://creativecommons.org/licenses/by/4.0/"],
    [/TCGdex/, "https://github.com/tcgdex/price-history"],
    [/Will Sutton · 2021/, "https://github.com/wjsutton/pokemon_tcg_stockmarket"],
    [/Will Sutton · May/, "https://github.com/wjsutton/top_pkmn_tcg"],
    [/PkmnPrices/, "https://www.pkmnprices.com"],
    [/CompsAPI/, "https://compsapi.com"],
    [/CardTrack · Selected/, "https://cardtrack.com/data/top-100"],
    [/CardTrack · Record/, "https://cardtrack.com/data/record-sales"],
    [/Prices by PokeInvest/, "https://www.pokeinvest.io"],
  ]) {
    const link = sources.getByRole("link",{name});
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href",href);
    await expect(link).toHaveAttribute("rel","noopener noreferrer");
  }
  await page.locator("#bottomSheet .sheet-close").click();
  await page.locator('[data-info="retention"]').click();
  await expect(sources).toHaveCount(0);
  await page.locator("#bottomSheet .sheet-close").click();
  for (const selector of ['.settings-fees', '#motionPreferenceSelect', '#collectionDataSettings', '#deviceSettings']) await expect(page.locator(selector)).toBeHidden();
  await expect(page.locator('.profile-card strong')).toHaveText('Fixture Collector');
  await expect(page.locator('.profile-card span').first()).toHaveText('fixture@example.test');
  await expect(page.locator('#everydaySettings #appearanceSelect')).toBeVisible();
  await expect(page.locator('#targetAlertHelp')).not.toContainText('per channel');
  await expect(page.locator('#accountSettings #signOutButton')).toHaveCount(0);
  await expect(page.locator('#accountActions #signOutButton')).toBeVisible();
  await expect(page.locator('#settingsAbout')).not.toHaveAttribute('open','');
  await page.locator('#settingsAbout>summary').click();
  await expect(page.locator('#settingsAbout')).toContainText('not affiliated');
  await page.locator('#settingsAbout>summary').click();
  for(const appearance of ['light','dark']) {
    await page.locator('#appearanceSelect').selectOption(appearance);
    await expect(page.locator('body')).toHaveAttribute('data-appearance',appearance);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect((await page.locator('#view-profile').boundingBox()).width).toBeLessThanOrEqual(840);
    await page.evaluate(()=>{document.activeElement?.blur();window.scrollTo(0,0);});
    const widths=await page.locator('#view-profile>.settings-group:visible').evaluateAll(els=>els.map(el=>el.getBoundingClientRect().width));
    expect(Math.max(...widths)-Math.min(...widths)).toBeLessThanOrEqual(1);
    await page.screenshot({path:testInfo.outputPath('settings-'+appearance+'-fixture.png'),fullPage:true,animations:'disabled'});
    await page.screenshot({path:testInfo.outputPath('settings-'+appearance+'-viewport-fixture.png'),animations:'disabled'});
  }
  expect(writes).toBe(0);
});

 test("price chart uses the phone width and resizes its actual plot without remounting", async ({page}, testInfo) => {
  await setup(page);
  await openCard(page, exactCard({identityStatus:"exact", edition:"unlimited", promoType:"none", condition:"Near Mint", priceHistory:[
    {recordedAt:"2026-01-01",amount:8,currency:"USD",condition:"Near Mint",finish:"reverseHolofoil",provider:"tcgplayer"},
    {recordedAt:"2026-09-16",amount:10,currency:"USD",condition:"Near Mint",finish:"reverseHolofoil",provider:"tcgplayer"},
  ]}));
  await expect(page.locator('#positionChart')).toBeVisible();
  const measurements=[];
  for(const [width,height] of [[320,568],[375,667],[430,932],[667,375],[768,1024],[1440,900]]) {
    await page.setViewportSize({width,height});
    await expect.poll(async()=>page.evaluate(async url=>{
      const chart=(await import(url)).chartInstance;
      const box=document.querySelector('#positionChart').parentElement.getBoundingClientRect();
      return !!chart && Math.abs(chart.width-box.width)<2 && Math.abs(chart.height-box.height)<2;
    },appUrl)).toBe(true);
    const size=await page.evaluate(async url=>{
      const chart=(await import(url)).chartInstance;
      const box=chart.canvas.getBoundingClientRect();
      return {width:box.width,height:box.height,left:box.left,right:box.right,plotWidth:chart.chartArea.width,overflow:document.documentElement.scrollWidth-innerWidth};
    },appUrl);
    expect(size.overflow).toBeLessThanOrEqual(1);
    expect(size.plotWidth/size.width).toBeGreaterThan(.92);
    if(width<760) { expect(size.left).toBeGreaterThanOrEqual(7); expect(size.right).toBeLessThanOrEqual(width-7); expect(size.width).toBeGreaterThanOrEqual(width-18); }
    measurements.push({viewport:{width,height},...size});
    await page.locator('#positionChart').scrollIntoViewIfNeeded();
    await page.screenshot({path:testInfo.outputPath('responsive-price-'+width+'.png'),animations:'disabled'});
  }
  expect(measurements[2].height).toBeGreaterThan(measurements[1].height+25);
  await testInfo.attach('chart-measurements',{body:JSON.stringify(measurements,null,2),contentType:'application/json'});
 });

test("watch label survives save and re-open and an unknown label cannot reuse the previous price", async ({page}) => {
  const lookups = [];
  const saleLookups = [];
  let row;
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const offers = ["", "Pristine", "Perfect"].map((gradeQualifier, index) =>
    quote({ gradeQualifier, gradingCompany:"CGC", grade:"10", condition:null, amount:100 + 100 * index,
      observedAt: new Date().toISOString(), retrievedAt: new Date().toISOString() }));
  await setup(page, {
    onSupabase: async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (!url.pathname.endsWith("/rest/v1/card_watchlist")) return false;
      if (req.method() === "POST") row = { ...req.postDataJSON(), id, updated_at:"2026-11-28T01:01:01Z" };
      if (req.method() === "PATCH") {
        expect(url.searchParams.get("id")).toBe("eq." + id);
        expect(url.searchParams.get("updated_at")).toBe("eq." + row.updated_at);
        row = { ...row, ...req.postDataJSON() };
      }
      await route.fulfill({json: row});
      return true;
    },
    onCards: async route => {
      const [lookup] = JSON.parse(new URL(route.request().url()).searchParams.get("lookups"));
      if (lookup.grader) lookups.push(lookup);
      await route.fulfill({json: {cards: [{...pricingPayload(offers).cards[0], providerCardId: lookup.clientId}]}});
    }
  });
  await page.route("**/api/sales?*", async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("phase") !== "population") saleLookups.push(JSON.parse(params.get("lookup")));
    await route.fulfill({json:{sales:[], population:null}});
  });
  await openCard(page, exactCard(confirmedPrinting()));
  await chooseGraded(page,"CGC",10);
  await expect(page.locator("#detailValuationQualifier")).toHaveValue("");
  expect(lookups).toEqual([]);
  await page.locator("#detailValuationQualifier").fill("Pristine");
  await page.locator("#detailValuationQualifier").dispatchEvent("change");
  await expect(page.locator(".market-hero")).toContainText("$200.00");
  await page.locator("#watchCardButton").click();
  await expect(page.locator("#watchQualifier")).toHaveValue("Pristine");
  await page.locator("#watchlistForm [type=submit]").click();
  await expect(page.locator(".watch-row")).toContainText("Pristine");
  await expect(page.locator(".watch-row .row-value")).toHaveText("$200.00");
  expect(row.identity_snapshot.gradeQualifier).toBe("Pristine");
  expect(row.variant_key).toContain("pristine");
  await page.evaluate(async url => { (await import(url)).state.session.access_token = "fixture"; }, appUrl);
  await page.locator(".watch-row").click();
  await expect(page.locator("#detailTitle")).toContainText("CGC 10 Pristine");
  await expect.poll(()=>saleLookups.length).toBeGreaterThan(0);
  expect(saleLookups.every(l=>l.gradeQualifier === "Pristine" && l.grader === "CGC" && l.grade === "10" &&
    l.edition === "unlimited" && l.promoType === "none")).toBe(true);
  await page.locator("#watchCardButton").click();
  await page.locator("#watchQualifier").clear();
  await page.locator("#watchlistForm [type=submit]").click();
  await expect(page.locator(".watch-row")).toContainText("Label unknown");
  expect(row.identity_snapshot.gradeQualifier).toBeNull();
  expect(row.starting_market_price).toBeNull();
  const queried = saleLookups.length;
  await page.locator(".watch-row").click();
  await expect(page.locator("#detailTitle")).not.toContainText("Pristine");
  await expect(page.locator(".watch-banner")).not.toContainText("$200.00");
  await expect(page.locator(".market-hero")).not.toContainText(/\$[123]00\.00/);
  await openValueContext(page);
  await page.locator("#detailValuationCurrency").selectOption("EUR");
  await expect(page.locator("#detailValuationQualifier")).toHaveValue("");
  expect(saleLookups).toHaveLength(queried);
  expect(lookups.every(l=>l.gradeQualifier === "Pristine")).toBe(true);
});
