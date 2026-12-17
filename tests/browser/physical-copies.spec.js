import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { normalizeTcgdexCard } from "../../lib/providers/tcgdex.js";
import { portfolioPricingKey, compactPortfolioView } from "../../lib/portfolio-view.js";
import { collectibleIdentitySnapshot } from "../../lib/identity.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const appUrl = "/app.js?v=131";
const soldEvidenceRequest = url => url.pathname === "/api/sales" && url.searchParams.get("phase") !== "population";
const ownerId = "11111111-1111-4111-8111-111111111111";
const copyIds = {
  a: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  b: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  c: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
};
const screenshotDir = fileURLToPath(
  new URL("../../docs/evidence/sol-client-03/", import.meta.url),
);
const valuationEvidenceDir = fileURLToPath(
  new URL("../../docs/evidence/sol-client-05/", import.meta.url),
);
const fxEvidenceDir = fileURLToPath(
  new URL("../../docs/evidence/sol-client-05f/", import.meta.url),
);
const fxSourceEvidenceDir = fileURLToPath(
  new URL("../../docs/evidence/sol-client-05g/", import.meta.url),
);
let instrumentedApp;

async function openSaleDetails(page) {
  const details = page.locator(".sold-price-details");
  if (await details.getAttribute("open") === null) await details.locator(":scope > summary").click();
}

test.use({ serviceWorkers: "block" });

test("CLIENT-05I detail reopens saved printing without catalog options and detects explicit removal", async ({
  page,
}) => {
  const card = normalizeTcgdexCard(
    {
      id: "synthetic-25",
      localId: "25",
      name: "Pikachu",
      set: {
        id: "synthetic",
        name: "Synthetic Violet",
        cardCount: { official: 100 },
      },
      variants_detailed: [
        {
          variantId: "plain",
          type: "holo",
          size: "standard",
          subtype: "unlimited",
          stamp: [],
        },
      ],
    },
    "en",
  );
  const snapshot = collectibleIdentitySnapshot(card, card.variantOptions[0].id);
  const saved = {
    ...gradedCopy("a"),
    ...snapshot,
    uid: copyIds.a,
    cardState: "graded",
    status: "owned",
    gradingCompany: "PSA",
    grade: "10",
    certificationNumber: "synthetic-000001",
    quantity: 1,
    variant: card.variantOptions[0].label,
  };
  delete saved.variantOptions;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1" ||
    new URL(route.request().url()).hostname === "mica-copy-test.supabase.co"
      ? route.fallback()
      : route.abort(),
  );
  await setup(page);
  const open = (item) =>
    page.evaluate(
      async ({ appUrl, item }) => {
        const { state, openCardDetail } = await import(appUrl);
        state.items = [item];
        openCardDetail(item, true);
      },
      { appUrl, item },
    );
  await open(saved);
  await expect(page.locator(".identity-details")).not.toContainText(
    "Printing details incomplete",
  );
  await expect(page.locator("#checkExactSalesButton")).toBeVisible();
  await open({ ...saved, variantOptions: [] });
  await expect(page.locator(".identity-details")).toContainText(
    "Printing details incomplete",
  );
});

test("CLIENT-05I form saves to disposable database and fresh browser login reopens printing", async ({
  page,
  browser,
}, testInfo) => {
  test.skip(
    process.env.MICA_CLIENT_05I_DISPOSABLE !== "1" ||
      testInfo.project.name === "mobile-chromium",
    "requires the owned disposable CLIENT-05I stack",
  );
  const localUrl = process.env.MICA_LOCAL_SUPABASE_URL;
  const anonKey = process.env.MICA_LOCAL_SUPABASE_ANON_KEY;
  const serviceKey = process.env.MICA_LOCAL_SUPABASE_SERVICE_KEY;
  const projectId = process.env.MICA_CLIENT_05I_PROJECT_ID;
  const workdir = process.env.MICA_CLIENT_05I_WORKDIR;
  const dockerContext = process.env.MICA_CLIENT_05I_DOCKER_CONTEXT;
  expect(
    localUrl && anonKey && serviceKey && projectId && workdir && dockerContext,
  ).toBeTruthy();
  const url = new URL(localUrl);
  expect(url.protocol).toBe("http:");
  expect(url.hostname).toBe("127.0.0.1");
  expect(Number(url.port)).toBeGreaterThan(1024);
  expect(url.port).not.toBe("54321");
  if (process.env.MICA_CLIENT_06_DISPOSABLE === "1") {
    const { rehearsal } = await import("../../scripts/local-rehearsal.mjs");
    const local = rehearsal();
    expect(projectId).toBe(process.env.MICA_CLIENT_06_PROJECT_ID);
    expect(local.api === localUrl && local.data.ANON_KEY === anonKey && local.data.SERVICE_ROLE_KEY === serviceKey).toBe(true);
  } else {
    expect(projectId).toMatch(/^mica-client-05i-[a-z0-9]{6,}$/);
    expect(realpathSync(workdir)).toMatch(/^\/private\/tmp\/mica-client-05i-/);
  }
  for (const name of [
    `supabase_db_${projectId}`,
    `supabase_kong_${projectId}`,
  ]) {
    const container = JSON.parse(
      execFileSync("docker", ["--context", dockerContext, "inspect", name], {
        encoding: "utf8",
      }),
    )[0];
    expect(container.Config.Labels["com.supabase.cli.project"]).toBe(projectId);
    expect(
      realpathSync(container.Config.Labels["com.supabase.cli.workdir"]),
    ).toBe(realpathSync(workdir));
    if (name.startsWith("supabase_kong_"))
      expect(container.HostConfig.PortBindings["8000/tcp"][0].HostPort).toBe(
        url.port,
      );
    else
      expect(
        container.Mounts.some((mount) => mount.Name?.includes(projectId)),
      ).toBe(true);
  }
  const guardedFetch = (input, init) => {
    expect(new URL(input instanceof Request ? input.url : input).origin).toBe(
      url.origin,
    );
    return fetch(input, { ...init, redirect: "error" });
  };
  const admin = createClient(localUrl, serviceKey, {
    auth: { persistSession: false },
    global: { fetch: guardedFetch },
  });
  const email = `mica-client-05i-browser-${randomUUID()}@example.invalid`;
  const password = `Mica-${randomUUID()}-9a!`;
  let userId;
  let freshContext;
  let ownerCheck;
  const network = {
    auth: 0,
    rpc: 0,
    rows: 0,
    external: 0,
    noncriticalErrors: 0,
  };
  const routePage = async (target) => {
    await target.route("**/app.js?v=131", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: instrumentedApp,
      }),
    );
    await target.route("**/app-config.js*", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `globalThis.__APP_CONFIG__=${JSON.stringify({ supabaseUrl: "https://mica-copy-test.supabase.co", supabasePublishableKey: anonKey })};`,
      }),
    );
    await target.route("**/api/**", (route) =>
      route.fulfill({ contentType: "application/json", body: "{}" }),
    );
    await target.route(
      "https://mica-copy-test.supabase.co/**",
      async (route) => {
        const request = new URL(route.request().url());
        const targetUrl = `${url.origin}${request.pathname}${request.search}`;
        if (request.pathname.startsWith("/auth/v1/")) network.auth += 1;
        if (request.pathname.includes("/rpc/create_graded_copy_position"))
          network.rpc += 1;
        if (request.pathname.startsWith("/rest/v1/collection_items"))
          network.rows += 1;
        const response = await route.fetch({ url: targetUrl, maxRedirects: 0 });
        expect(
          response.status() < 300 || response.status() >= 400,
          `local API redirect at ${request.pathname}`,
        ).toBe(true);
        if (
          [
            "/auth/v1/token",
            "/rest/v1/rpc/create_graded_copy_position",
          ].includes(request.pathname) ||
          request.pathname === "/rest/v1/collection_items"
        )
          expect(
            response.status(),
            `local API ${request.pathname}`,
          ).toBeLessThan(300);
        else if (response.status() >= 400) network.noncriticalErrors += 1;
        await route.fulfill({ response });
      },
    );
    await target.route("**/*", (route) => {
      if (
        ["127.0.0.1", "mica-copy-test.supabase.co"].includes(
          new URL(route.request().url()).hostname,
        )
      )
        return route.fallback();
      network.external += 1;
      return route.abort();
    });
  };
  try {
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    expect(created.error).toBeNull();
    userId = created.data.user.id;
    await routePage(page);
    await page.goto("/");
    await page.locator("#authEmail").fill(email);
    await page.locator("#authPassword").fill(password);
    await page.locator("#passwordAuthForm button[type=submit]").click();
    await expect(page.locator("#authGate")).toBeHidden();
    await expect.poll(() => page.evaluate(async (url) => Boolean((await import(url)).state.profile?.onboardingCompletedAt), appUrl)).toBe(true);
    await expect(page.locator("#onboardingDialog")).toHaveCount(0);
    const card = normalizeTcgdexCard(
      {
        id: "synthetic-25",
        localId: "25",
        name: "Pikachu",
        set: {
          id: "synthetic",
          name: "Synthetic Violet",
          cardCount: { official: 100 },
        },
        variants_detailed: [
          {
            variantId: "plain",
            type: "holo",
            size: "standard",
            subtype: "unlimited",
            stamp: [],
          },
        ],
      },
      "en",
    );
    await page.evaluate(
      async ({ appUrl, card }) => {
        const { catalogItem, openCardDetail } = await import(appUrl);
        openCardDetail(catalogItem(card, card.variantOptions[0].id));
      },
      { appUrl, card },
    );
    await page.locator("#addLibraryButton").click();
    await page.locator("#positionCardDetails:not([open]) > summary").click();
    await page.locator("#positionState").selectOption("graded");
    await page.locator("#positionGrader").selectOption("PSA");
    await page.locator("#positionGrade").fill("10");
    await page.locator("#positionCertification").fill("synthetic-browser-0001");
    await page.locator("#positionTotalCost").fill("12");
    await page.locator("#positionDate").fill("2026-09-20");
    await page.locator("#positionForm button[type=submit]").first().click();
    await expect.poll(() => network.rpc).toBe(1);
    await expect(page.locator("#positionForm")).toBeHidden();
    ownerCheck = createClient(localUrl, anonKey, {
      auth: { persistSession: false },
      global: { fetch: guardedFetch },
    });
    expect(
      (await ownerCheck.auth.signInWithPassword({ email, password })).error,
    ).toBeNull();
    const raw = await ownerCheck
      .from("collection_items")
      .select("id,variant_id,identity_snapshot,certification_number,user_id")
      .eq("user_id", userId);
    expect(raw.error).toBeNull();
    expect(raw.data).toHaveLength(1);
    expect(raw.data[0].variant_id).toBeNull();
    expect(raw.data[0].identity_snapshot.variantId).toBe(
      card.variantOptions[0].id,
    );
    expect(raw.data[0].certification_number).toBe("synthetic-browser-0001");
    freshContext = await browser.newContext({
      viewport: page.viewportSize(),
      isMobile: testInfo.project.name === "mobile-webkit",
      hasTouch: testInfo.project.name === "mobile-webkit",
      serviceWorkers: "block",
    });
    const freshPage = await freshContext.newPage();
    await routePage(freshPage);
    await freshPage.goto("/");
    await freshPage.locator("#authEmail").fill(email);
    await freshPage.locator("#authPassword").fill(password);
    await freshPage.locator("#passwordAuthForm button[type=submit]").click();
    await expect(freshPage.locator("#authGate")).toBeHidden();
    await expect(freshPage.locator("#onboardingDialog")).toHaveCount(0);
    await expect
      .poll(() =>
        freshPage.evaluate(
          async (url) => (await import(url)).state.items.length,
          appUrl,
        ),
      )
      .toBe(1);
    await freshPage.evaluate(async (url) => {
      const { state, openCardDetail } = await import(url);
      openCardDetail(state.items[0], true);
    }, appUrl);
    await expect(freshPage.locator(".identity-details")).not.toContainText(
      "Printing details incomplete",
    );
    await expect(freshPage.locator("#checkExactSalesButton")).toBeVisible();
    expect(network.auth).toBeGreaterThanOrEqual(2);
    expect(network.rpc).toBe(1);
    expect(network.rows).toBeGreaterThan(0);
    expect(network.external).toBe(0);
    console.log(
      `CLIENT-05I ${testInfo.project.name}: auth=${network.auth} save_rpc=${network.rpc} row_reads=${network.rows} external=${network.external}`,
    );
  } finally {
    for (const active of [page, ...(freshContext?.pages() ?? [])]) {
      if (!active.isClosed()) {
        await active.goto("about:blank");
        await active.unrouteAll({ behavior: "wait" });
      }
    }
    await freshContext?.close();
    if (ownerCheck) expect((await ownerCheck.auth.signOut()).error).toBeNull();
    if (userId) {
      const deleted = await admin.auth.admin.deleteUser(userId);
      expect(deleted.error).toBeNull();
    }
  }
});

test.beforeAll(async () => {
  const source = await readFile(
    new URL("../../app.js", import.meta.url),
    "utf8",
  );
  const result = await build({
    stdin: {
      contents: `${source}\nexport { state, renderCollection, renderDetail, routeTo, bindEvents, catalogItem, openCardDetail, openPurchaseLotSheet, refreshLivePricing, chartInstance, loadSales, restorePortfolioPricing, refreshSavedPortfolio, sessionLoadVersion, refreshWatchlistPricing, restoreWatchedSales, hasSavedInventoryPrices, loadSavedPortfolio };`,
      resolveDir: root,
      sourcefile: "app.js",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    write: false,
  });
  instrumentedApp = result.outputFiles[0].text;
  if (process.env.MICA_CLIENT_03_CAPTURE)
    await mkdir(screenshotDir, { recursive: true });
});

function purchase(date, total) {
  return {
    id: `purchase-${date}-${total}`,
    type: "purchase",
    date,
    quantity: 1,
    unitPrice: total,
    subtotal: total,
    tax: 0,
    shipping: 0,
    marketplaceFees: 0,
    gradingFees: 0,
    otherCosts: 0,
    totalCost: total,
    netProceeds: null,
    allocatedCost: null,
    realizedGain: null,
    currency: "USD",
    marketplace: "Card show",
    acquisitionMethod: "direct_purchase",
    marketUnitPriceAtPurchase: null,
  };
}

function gradedCopy(key, { sold = false } = {}) {
  const facts = {
    a: { cert: "000001", date: "2026-01-01", cost: 10 },
    b: { cert: "000002", date: "2026-02-02", cost: 20 },
    c: { cert: "000003", date: "2026-03-03", cost: 30 },
  }[key];
  const transactions = [purchase(facts.date, facts.cost)];
  if (sold)
    transactions.push({
      id: "sale-copy-b",
      type: "sale",
      date: "2026-04-04",
      quantity: 1,
      unitPrice: 100,
      subtotal: 100,
      marketplaceFees: 10,
      shipping: 5,
      otherCosts: 0,
      totalCost: 0,
      netProceeds: 85,
      allocatedCost: 20,
      realizedGain: 65,
      currency: "USD",
      marketplace: "Card show",
    });
  return {
    uid: copyIds[key],
    id: "tcgdex:en:sv-25",
    collectibleId: "33333333-3333-4333-8333-333333333333",
    cardId: "22222222-2222-4222-8222-222222222222",
    variantId: "33333333-3333-4333-8333-333333333333",
    name: "Pikachu",
    set: "Synthetic Violet",
    setId: "sv-test",
    number: "025/100",
    rarity: "Rare Holo",
    language: "en",
    variant: "Holofoil",
    finish: "holofoil",
    edition: "unlimited",
    promoType: "none",
    identityStatus: "exact",
    externalIds: { tcgdex: "sv-25" },
    cardState: "graded",
    status: "owned",
    condition: "Graded",
    rawCondition: null,
    gradingCompany: "PSA",
    grade: "10",
    gradeQualifier: "",
    gradeClaimSource: "user",
    certificationNumber: facts.cert,
    quantity: sold ? 0 : 1,
    currency: "USD",
    price: null,
    referencePrice: null,
    pricingStatus: "missing",
    pricingUpdatedAt: null,
    cost: sold ? null : facts.cost,
    costBasis: sold ? null : facts.cost,
    purchaseDate: facts.date,
    netSaleProceeds: sold ? 85 : 0,
    allocatedSoldCost: sold ? 20 : null,
    realizedGain: sold ? 65 : 0,
    marketPriceAtPurchase: null,
    marketPriceAtPurchaseProvider: "",
    quotes: [],
    priceHistory: [],
    transactions,
    lots: [
      {
        id: `lot-${key}`,
        quantityAcquired: 1,
        quantityRemaining: sold ? 0 : 1,
        costBasisKnown: true,
        acquisitionDateKnown: true,
        acquiredAt: facts.date,
        totalCost: facts.cost,
        remainingCost: sold ? 0 : facts.cost,
        currency: "USD",
      },
    ],
    tags: [],
    createdAt: `${facts.date}T12:00:00.000Z`,
    updatedAt: sold
      ? "2026-04-04T12:00:00.000Z"
      : `${facts.date}T12:00:00.000Z`,
  };
}

async function setup(page, { soldB = false, onSale } = {}) {
  await page.route("**/app.js?v=131", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: instrumentedApp,
    }),
  );
  await page.route("**/app-config.js*", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: 'globalThis.__APP_CONFIG__={supabaseUrl:"https://mica-copy-test.supabase.co",supabasePublishableKey:"fixture-key"};',
    }),
  );
  await page.route("**/api/**", (route) =>
    route.fulfill({ contentType: "application/json", body: "{}" }),
  );
  await page.route("https://mica-copy-test.supabase.co/**", async (route) => {
    if (
      onSale &&
      route.request().url().includes("/rest/v1/rpc/record_graded_copy_sale")
    ) {
      await onSale(route.request().postDataJSON());
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify("dddddddd-dddd-4ddd-8ddd-dddddddddddd"),
      });
    }
    return route.fulfill({ contentType: "application/json", body: "[]" });
  });
  await page.goto("/");
  await page.evaluate(
    async ({ appUrl, ownerId, copies }) => {
      const module = await import(appUrl);
      globalThis.fixtureCopyApp = module;
      // A pending Promise passed through Chromium's protocol can be collected
      // during the route change. Observe its completion inside the document.
      window.startWatchRefresh = () => {
        window.watchRefreshState = "pending";
        module.refreshWatchlistPricing().then(
          () => { window.watchRefreshState = "done"; },
          error => { window.watchRefreshState = "failed: " + error.message; },
        );
      };
      const { state, renderCollection, routeTo, bindEvents } = module;
      state.session = { user: { id: ownerId } };
      state.accountLoading = false;
      state.items = copies;
      state.ledgerView = "all";
      state.query = "";
      state.sort = "name";
      state.groupBy = "none";
      state.organization.status = "ready";
      state.organization.summary = { positionCount: copies.length };
      state.gradingActivityStatus = "ready";
      for (const copy of copies) {
        state.gradingReports.set(copy.uid, []);
        state.organization.attachments.set(copy.uid, {
          status: "ready",
          items: [],
        });
      }
      document.body.dataset.uiTheme = "mica";
      document.body.dataset.workspace = "collector";
      document.body.dataset.softwareMode = "collector";
      document.body.classList.add("authenticated");
      document.querySelector("#authGate").hidden = true;
      document.querySelector("#appShell").removeAttribute("aria-hidden");
      bindEvents();
      routeTo("collection", { focus: false });
      renderCollection();
    },
    {
      appUrl,
      ownerId,
      copies: [
        gradedCopy("a"),
        gradedCopy("b", { sold: soldB }),
        gradedCopy("c"),
      ],
    },
  );
}

async function capture(page, testInfo, name) {
  if (!process.env.MICA_CLIENT_03_CAPTURE) return;
  const viewport = testInfo.project.name.startsWith("mobile")
    ? "mobile-390"
    : "desktop";
  await page.screenshot({
    path: `${screenshotDir}/${viewport}-${name}.png`,
    fullPage: true,
  });
}

test("opening a graded copy reads exact comps without persisting or inventing its printing", async ({ page }) => {
  await setup(page);
  const reads = [], writes = [];
  await page.route(soldEvidenceRequest, route => {
    reads.push(JSON.parse(new URL(route.request().url()).searchParams.get("lookup")));
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ sales: [], salesStatus: "live" }) });
  });
  page.on("request", request => { if (request.url().includes("/api/graded-valuation")) writes.push(request.method()); });
  await page.evaluate(saved => {
    const { state, openCardDetail } = globalThis.fixtureCopyApp;
    state.session = { ...state.session, access_token: "synthetic-read-only-token" };
    state.items = [saved]; openCardDetail(saved, true);
  }, { ...gradedCopy("a"), identityStatus: "needs_review", edition: "unknown", promoType: "unknown", variantMetadata: {}, variantOptions: [] });
  await expect.poll(() => reads.length).toBe(1);
  expect(reads[0].grader).toBe("PSA");
  expect(reads[0].grade).toBe("10");
  expect(writes).toEqual([]);
  await expect(page.locator(".exact-sold-value")).toContainText("Confirm the printing");
});

test("adding a legacy copy preserves its saved printing in the graded-copy request", async ({ page }) => {
  await setup(page);
  const saved = {
    ...gradedCopy("a"), variantId: null, variant: "holo", finish: "holo",
    edition: "unlimited", promoType: "unknown", identityStatus: "needs_review",
    variantMetadata: {},
  };
  delete saved.variantOptions;
  await page.evaluate(async ({ appUrl, saved }) => {
    const { state, openCardDetail } = await import(appUrl);
    state.items = [saved];
    openCardDetail(saved, true);
  }, { appUrl, saved });
  await page.locator("#duplicateCopyButton").click();
  await expect(page.locator("#positionVariantId")).toHaveValue("");
  const request = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/rpc/create_graded_copy_position"));
  await page.locator("#positionForm button[type=submit]").filter({ hasText: "Add card" }).click();
  const payload = (await request).postDataJSON();
  expect(payload.p_variant_id).toBeNull();
  for (const field of ["variant", "finish", "edition", "promoType", "language"])
    expect(payload.p_identity[field], field).toBe(saved[field]);
  expect(payload.p_identity.identityStatus).toBe("needs_review");
});

function soldRows(lookup, amounts, soldAt = "2026-09-20") {
  const base =
    lookup.currency === "EUR" ? 22000 : lookup.grade === "8" ? 33000 : 11000;
  return amounts.map((amount, index) => ({
    provider: "fixture",
    saleType: "fixed_price",
    providerSaleId: String(base + index),
    source: "ebay",
    sourceUrl: `https://www.ebay.com/itm/${base + index}`,
    title: "Synthetic Pikachu Violet 025/100 Holofoil PSA",
    attribution: "exact",
    gradingCompany: lookup.grader,
    grade: lookup.grade,
    gradeQualifier: lookup.gradeQualifier || null,
    printing: lookup.variant,
    language: "English",
    currency: lookup.currency,
    amount,
    soldAt: index === 1 ? soldAt : new Date(Date.parse(soldAt) - (index + 1) * 86400000).toISOString(),
    ingestedAt: "2026-09-23T00:00:00Z",
  }));
}

function soldPayload(lookup, sales, hasMore = false) {
  return {
    sales,
    hasMore,
    retrievedAt: "2026-09-24T00:00:00Z",
    validatedContext: {
      ...lookup,
      providerCardId: "fixture-card",
      canonicalValidated: true,
      completedSaleValidated: true,
    },
  };
}

function fxRecord(date = "2026-09-25", rate = 1.25) {
  const contentSha256 = "a".repeat(64);
  return {
    sourceId: "ecb-eurofxref-daily",
    sourceUrl: "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml",
    base: "EUR",
    quote: "USD",
    units: "USD per EUR",
    rate,
    effectiveDate: date,
    fetchedAt: `${date}T12:00:00.000Z`,
    contentSha256,
    rateRef: `ecb-eurofxref-daily:${date}:${contentSha256}`,
  };
}

test("CLIENT-05H keeps detailed source selection, unresolved references and late sales separate", async ({
  page,
}) => {
  const source = {
    id: "synthetic-25",
    localId: "25",
    name: "Pikachu",
    set: {
      id: "synthetic",
      name: "Synthetic Violet",
      cardCount: { official: 100 },
    },
    variants: { holo: true, firstEdition: true },
    variants_detailed: [
      {
        variantId: "plain",
        type: "holo",
        size: "standard",
        subtype: "unlimited",
        stamp: [],
        languages: ["en"],
      },
      {
        variantId: "first",
        type: "holo",
        size: "standard",
        stamp: ["1st-edition"],
      },
      {
        variantId: "staff",
        type: "holo",
        size: "standard",
        subtype: "unlimited",
        stamp: ["staff"],
      },
    ],
  };
  const normalized = normalizeTcgdexCard(source, "en");
  const plainId = normalized.variantOptions[0].id;
  const staffId = normalized.variantOptions[2].id;
  await page.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    return host === "127.0.0.1" || host === "mica-copy-test.supabase.co"
      ? route.fallback()
      : route.abort();
  });
  await setup(page);
  const writes = [];
  page.on("request", (request) => {
    if (
      request.method() !== "GET" &&
      /\/api\/|\/rest\/v1\//.test(request.url())
    )
      writes.push(request.url());
  });
  const openCatalog = (card, selected) =>
    page.evaluate(
      async ({ appUrl, card, selected }) => {
        const { catalogItem, openCardDetail } = await import(appUrl);
        openCardDetail(catalogItem(card, selected));
      },
      { appUrl, card, selected },
    );
  await openCatalog(normalized, plainId);
  await page.locator("#addLibraryButton").click();
  await expect(page.locator("#positionVariantId")).toHaveValue(plainId);
  await page.locator("#positionCancel").click();
  await page.evaluate(
    async ({ appUrl, card }) => {
      const { openPositionSheet } = await import(appUrl);
      openPositionSheet(card);
    },
    { appUrl, card: normalized },
  );
  await page.locator(`[name="variantChoice"][value="${staffId}"]`).check();
  await expect(page.locator("#positionVariantId")).toHaveValue(staffId);
  await page.locator("#positionCancel").click();
  const reordered = normalizeTcgdexCard(
    { ...source, variants_detailed: [...source.variants_detailed].reverse() },
    "en",
  );
  await openCatalog(reordered, staffId);
  expect(
    await page.evaluate(
      async (url) => (await import(url)).state.detailCard.variantId,
      appUrl,
    ),
  ).toBe(staffId);
  await openCatalog(reordered, "tcgdex:en:synthetic-25:0:holo");
  await expect(page.locator(".identity-details")).toContainText(
    "Printing details incomplete",
  );
  expect(
    await page.evaluate(
      async (url) => (await import(url)).state.detailCard,
      appUrl,
    ),
  ).toMatchObject({
    identityStatus: "needs_review",
    finish: "unknown",
    edition: "unknown",
  });
  for (const replacement of [
    { ...source, variants_detailed: [] },
    { ...source, variants: {}, variants_detailed: [] },
    { ...source, variants_detailed: [{ variantId: null, type: "holo" }] },
  ]) {
    await openCatalog(normalizeTcgdexCard(replacement, "en"), plainId);
    await expect(page.locator(".identity-details")).toContainText(
      "Printing details incomplete",
    );
    expect(
      await page.evaluate(
        async (url) => (await import(url)).state.detailCard,
        appUrl,
      ),
    ).toMatchObject({
      variantId: plainId,
      identityStatus: "needs_review",
      finish: "unknown",
      edition: "unknown",
    });
  }

  let release;
  let requested = false;
  let completed = false;
  await page.route(soldEvidenceRequest, async (route) => {
    requested = true;
    const lookup = JSON.parse(
      new URL(route.request().url()).searchParams.get("lookup"),
    );
    await new Promise((resolve) => {
      release = resolve;
    });
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        soldPayload(lookup, soldRows(lookup, [100, 120, 140])),
      ),
    });
    completed = true;
  });
  const owned = (selected) => {
    const option = normalized.variantOptions.find(
      (value) => value.id === selected,
    );
    return {
      ...gradedCopy("a"),
      ...normalized,
      id: normalized.id,
      uid: copyIds.a,
      variantId: selected,
      variant: option.label,
      finish: option.finish,
      edition: option.edition,
      promoType: option.promoType,
      identityStatus: option.status,
      cardState: "graded",
      gradingCompany: "PSA",
      grade: "10",
    };
  };
  await page.evaluate(
    async ({ appUrl, item }) => {
      const { state, openCardDetail } = await import(appUrl);
      state.items = [item];
      openCardDetail(item, true);
    },
    { appUrl, item: owned(plainId) },
  );
  await page.locator("#checkExactSalesButton").click();
  await expect.poll(() => requested).toBe(true);
  await page.evaluate(
    async ({ appUrl, item }) => {
      const { state, openCardDetail } = await import(appUrl);
      state.items = [item];
      openCardDetail(item, true);
    },
    { appUrl, item: owned(staffId) },
  );
  release();
  await expect.poll(() => completed).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(async (url) => {
        const { state } = await import(url);
        return state.detailSales?.selectionKey || "";
      }, appUrl),
    )
    .not.toContain(plainId);
  await expect(page.locator(".exact-sold-value")).not.toContainText("$120.00");
  expect(writes).toHaveLength(0);
});

test("dated ECB fixture converts synthetic sales without external traffic", async ({
  page,
}, testInfo) => {
  const record = fxRecord();
  const proof = {first:{status:200,record},independent:{routeAgreement:true,effectiveDate:record.effectiveDate,usdPerEur:record.rate},completedAt:record.fetchedAt};
  const accepted =
    proof.first.status === 200 && proof.independent?.routeAgreement;
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (
      url.hostname === "127.0.0.1" ||
      url.hostname === "mica-copy-test.supabase.co"
    )
      return route.fallback();
    return route.abort();
  });
  await setup(page);
  await page.clock.install({
    time: new Date(proof.first.record?.fetchedAt ?? proof.completedAt),
  });
  let saleCalls = 0;
  let fxCalls = 0;
  const writes = [];
  page.on("request", (request) => {
    if (
      request.method() !== "GET" &&
      /\/api\/|\/rest\/v1\//.test(request.url())
    )
      writes.push(request.url());
  });
  await page.route(soldEvidenceRequest, (route) => {
    saleCalls += 1;
    const lookup = JSON.parse(
      new URL(route.request().url()).searchParams.get("lookup"),
    );
    const rows = soldRows(
      lookup,
      [100, 120, 140],
      proof.independent?.effectiveDate ?? "2026-09-24",
    ).map((row) => ({ ...row, ingestedAt: proof.completedAt }));
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ...soldPayload(lookup, rows),
        retrievedAt: proof.completedAt,
      }),
    });
  });
  await page.route("**/api/fx", (route) => {
    fxCalls += 1;
    return route.fulfill({
      status: accepted ? 200 : proof.first.status,
      contentType: "application/json",
      body: JSON.stringify(
        accepted ? proof.first.record : { code: proof.first.errorCode },
      ),
    });
  });
  await page.locator("[data-open-position]").first().click();
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$120.00",
  );
  await openSaleDetails(page);
  await page.locator("#exactSaleEvidence > summary").click();
  const nativeBefore = {
    amount: await page.locator(".exact-sold-value > strong").textContent(),
    evidence: await page.locator("#exactSaleEvidence a").allTextContents(),
    currency: await page.locator("#detailValuationCurrency").inputValue(),
  };
  await openSaleDetails(page);
  await page.locator("#toggleExactFxButton").click();
  if (accepted) {
    const eur = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "EUR",
    }).format(120 / proof.independent.usdPerEur);
    await expect(page.locator(".exact-fx")).toContainText(
      `About ${eur} · ECB rate dated ${proof.independent.effectiveDate}`,
    );
    expect(
      await page.evaluate(
        async (url) => (await import(url)).state.detailFx.conversion.rateRef,
        appUrl,
      ),
    ).toBe(proof.first.record.rateRef);
    await page.locator(".exact-fx summary").click();
    await expect(page.locator(".exact-fx details")).toContainText(
      "USD completed-sale evidence",
    );
  } else {
    await expect(page.locator(".exact-fx")).toContainText(
      "Equivalent unavailable",
    );
  }
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$120.00",
  );
  await expect(page.locator("#exactSaleEvidence a")).toHaveCount(3);
  expect({
    amount: await page.locator(".exact-sold-value > strong").textContent(),
    evidence: await page.locator("#exactSaleEvidence a").allTextContents(),
    currency: await page.locator("#detailValuationCurrency").inputValue(),
  }).toEqual(nativeBefore);
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-${accepted ? "real-rate-synthetic-sales" : "source-unavailable"}.png`),
    fullPage: true,
  });
  expect(saleCalls).toBe(1);
  expect(fxCalls).toBe(1);
  expect(writes).toHaveLength(0);
});

test("CLIENT-05F displays dated ECB equivalent without changing native sale evidence or saved data", async ({
  page,
}, testInfo) => {
  await setup(page);
  await page.clock.install({ time: new Date("2026-09-29T00:30:00Z") });
  await page.route("https://www.ecb.europa.eu/**", (route) => route.abort());
  await page.route("https://api.pkmnprices.com/**", (route) => route.abort());
  let saleCalls = 0;
  let fxCalls = 0;
  const writes = [];
  page.on("request", (request) => {
    if (
      request.method() !== "GET" &&
      /\/api\/|\/rest\/v1\//.test(request.url())
    )
      writes.push(request.url());
  });
  await page.route(soldEvidenceRequest, (route) => {
    saleCalls += 1;
    const lookup = JSON.parse(
      new URL(route.request().url()).searchParams.get("lookup"),
    );
    const amounts =
      lookup.currency === "EUR" ? [90, 100, 110] : [100, 120, 140];
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        soldPayload(lookup, [
          ...soldRows(lookup, amounts),
          ...soldRows(
            { ...lookup, currency: lookup.currency === "USD" ? "EUR" : "USD" },
            [70, 80, 90],
          ),
        ]),
      ),
    });
  });
  await page.route("**/api/fx", (route) => {
    fxCalls += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(fxRecord()),
    });
  });
  await page.locator("[data-open-position]").first().click();
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$120.00",
  );
  await expect(page.locator("#toggleExactFxButton")).toHaveText(
    "Show EUR equivalent",
  );
  await expect(page.locator(".exact-fx")).not.toContainText("About");
  await openSaleDetails(page);
  await page.locator("#toggleExactFxButton").click();
  await expect(page.locator(".exact-fx")).toContainText(
    "About €96.00 · ECB rate dated 2026-09-25",
  );
  expect(
    await page.evaluate(async (url) => {
      const { state } = await import(url);
      const {
        nativeAmount,
        nativeCurrency,
        amount,
        currency,
        rateRef,
        nativeEvaluatedAt,
      } = state.detailFx.conversion;
      return {
        nativeAmount,
        nativeCurrency,
        amount,
        currency,
        rateRef,
        nativeEvaluatedAt,
      };
    }, appUrl),
  ).toMatchObject({
    nativeAmount: 120,
    nativeCurrency: "USD",
    amount: 96,
    currency: "EUR",
    rateRef: `ecb-eurofxref-daily:2026-09-25:${"a".repeat(64)}`,
    nativeEvaluatedAt: expect.any(String),
  });
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$120.00",
  );
  await page.locator(".exact-fx summary").click();
  await expect(page.locator(".exact-fx details")).toContainText(
    "USD completed-sale evidence",
  );
  await expect(page.locator(".exact-fx a")).toHaveAttribute(
    "href",
    /ecb.europa.eu/,
  );
  await openSaleDetails(page);
  await page.locator("#exactSaleEvidence > summary").click();
  await expect(page.locator("#exactSaleEvidence")).toContainText(
    "EUR sales are separate",
  );
  await mkdir(fxEvidenceDir, { recursive: true });
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-usd-equivalent.png`),
    fullPage: true,
  });
  expect(saleCalls).toBe(1);
  expect(fxCalls).toBe(1);
  await openValueContext(page);
  await page.locator("#detailValuationCurrency").selectOption("EUR");
  await expect(page.locator(".exact-fx")).toHaveCount(0);
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$125.00",
  );
  await expect(page.locator(".exact-sold-value")).toContainText("Original €100.00");
  expect(await page.evaluate(async url => (await import(url)).state.detailValuationContext.currency, appUrl)).toBe("EUR");
  await openSaleDetails(page);
  await page.locator("#toggleExactFxButton").click();
  await expect(page.locator(".exact-fx")).toContainText("About $125.00");
  expect(saleCalls).toBe(2);
  expect(fxCalls).toBe(1);
  expect(writes).toHaveLength(0);
});

test("CLIENT-05F expires an open equivalent at UTC midnight and guards pending responses", async ({
  page,
}) => {
  await setup(page);
  // A slow browser can cross the two-second expiry window during the clicks.
  // Hold UTC steady until the response is rendered, then run the real timer.
  await page.clock.install({ time: new Date("2026-09-29T23:55:00Z") });
  await page.clock.pauseAt(new Date("2026-09-29T23:59:58Z"));
  await page.route("https://www.ecb.europa.eu/**", (route) => route.abort());
  await page.route("https://api.pkmnprices.com/**", (route) => route.abort());
  await page.route(soldEvidenceRequest, (route) => {
    const lookup = JSON.parse(
      new URL(route.request().url()).searchParams.get("lookup"),
    );
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        soldPayload(lookup, soldRows(lookup, [100, 120, 140])),
      ),
    });
  });
  let release;
  let delay = true;
  let fxCalls = 0;
  await page.route("**/api/fx", async (route) => {
    fxCalls += 1;
    if (delay)
      await new Promise((resolve) => {
        release = resolve;
      });
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(fxRecord()),
    });
  });
  await page.locator("[data-open-position]").first().click();
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$120.00",
  );
  await openSaleDetails(page);
  await page.locator("#toggleExactFxButton").click();
  await expect(page.locator(".exact-fx")).toContainText("Checking ECB rate");
  await page.evaluate(() => globalThis.fixtureCopyApp.renderDetail());
  await expect(page.locator(".exact-fx")).toContainText("Checking ECB rate");
  await expect.poll(() => Boolean(release)).toBe(true);
  release();
  await expect(page.locator(".exact-fx")).toContainText("About €96.00");
  await page.clock.runFor(3_000);
  await expect(page.locator(".exact-fx")).toContainText(
    "Equivalent unavailable",
  );
  await expect(page.locator(".exact-fx")).not.toContainText("About €96.00");
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$120.00",
  );
  expect(fxCalls).toBe(1);
  delay = true;
  await page.locator("#retryExactFxButton").click();
  await expect.poll(() => fxCalls).toBe(2);
  await openSaleDetails(page);
  await page.locator("#toggleExactFxButton").click();
  release();
  await expect(page.locator(".exact-fx")).not.toContainText("About");
  await openSaleDetails(page);
  await page.locator("#toggleExactFxButton").click();
  await expect.poll(() => fxCalls).toBe(3);
  await page.locator(`[data-copy-id="${copyIds.b}"]`).click();
  release();
  await expect(page.locator(".exact-fx")).toHaveCount(0);
});

test("CLIENT-05F FX failure, retry and native refresh keep provenance paired", async ({
  page,
}) => {
  await setup(page);
  await page.clock.install({ time: new Date("2026-09-24T17:00:00Z") });
  await page.route("https://www.ecb.europa.eu/**", (route) => route.abort());
  await page.route("https://api.pkmnprices.com/**", (route) => route.abort());
  let salesCalls = 0;
  let fxCalls = 0;
  await page.route(soldEvidenceRequest, (route) => {
    salesCalls += 1;
    const lookup = JSON.parse(
      new URL(route.request().url()).searchParams.get("lookup"),
    );
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        soldPayload(
          lookup,
          soldRows(
            lookup,
            salesCalls === 1 ? [100, 120, 140] : [130, 150, 170],
          ),
        ),
      ),
    });
  });
  await page.route("**/api/fx", (route) => {
    fxCalls += 1;
    return route.fulfill(
      fxCalls <= 2
        ? {
            status: 502,
            contentType: "application/json",
            body: '{"code":"rate_unavailable"}',
          }
        : {
            contentType: "application/json",
            body: JSON.stringify(fxRecord("2026-09-24")),
          },
    );
  });
  await page.locator("[data-open-position]").first().click();
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$120.00",
  );
  await openSaleDetails(page);
  await page.locator("#toggleExactFxButton").click();
  await expect(page.locator(".exact-fx")).toContainText(
    "Equivalent unavailable",
  );
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$120.00",
  );
  await page.locator("#retryExactFxButton").click();
  await expect(page.locator(".exact-fx")).toContainText("About €96.00");
  expect(salesCalls).toBe(1);
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$150.00",
  );
  await expect(page.locator(".exact-fx")).toContainText("About €120.00");
  expect(
    await page.evaluate(
      async (url) => (await import(url)).state.detailFx.conversion.nativeAmount,
      appUrl,
    ),
  ).toBe(150);
  await expect(page.locator(".exact-fx")).not.toContainText("€96.00");
  expect(salesCalls).toBe(2);
  expect(fxCalls).toBe(3);
  await page.locator("#detailBack").click();
  await expect(page.locator(".exact-sold-value")).toBeHidden();
});

test("CLIENT-05F account and route changes reject delayed FX display", async ({
  page,
}) => {
  await setup(page);
  await page.clock.install({ time: new Date("2026-09-24T17:00:00Z") });
  await page.route("https://www.ecb.europa.eu/**", (route) => route.abort());
  await page.route("https://api.pkmnprices.com/**", (route) => route.abort());
  await page.route(soldEvidenceRequest, (route) => {
    const lookup = JSON.parse(
      new URL(route.request().url()).searchParams.get("lookup"),
    );
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        soldPayload(lookup, soldRows(lookup, [100, 120, 140])),
      ),
    });
  });
  let release;
  let calls = 0;
  await page.route("**/api/fx", async (route) => {
    calls += 1;
    await new Promise((resolve) => {
      release = resolve;
    });
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(fxRecord("2026-09-24")),
    });
  });
  await page.locator("[data-open-position]").first().click();
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(
    "$120.00",
  );
  await openSaleDetails(page);
  await page.locator("#toggleExactFxButton").click();
  await expect.poll(() => calls).toBe(1);
  await page.evaluate(() => {
    const { state, renderDetail } = globalThis.fixtureCopyApp;
    state.session = { user: { id: "another-account" } };
    renderDetail();
  }, appUrl);
  release();
  await expect(page.locator(".exact-fx")).not.toContainText("About");
  await openSaleDetails(page);
  await page.locator("#toggleExactFxButton").click();
  await page.evaluate(() => {
    const { state } = globalThis.fixtureCopyApp;
    state.session = { user: { id: "11111111-1111-4111-8111-111111111111" } };
  }, appUrl);
  release = null;
  // Expire the public cached ECB rate so this case exercises another pending request.
  await page.clock.setFixedTime(new Date("2026-09-29T17:00:00Z"));
  await openSaleDetails(page);
  await page.locator("#toggleExactFxButton").click();
  await expect.poll(() => calls).toBe(2);
  await page.evaluate(() => {
    const { routeTo } = globalThis.fixtureCopyApp;
    routeTo("collection", { focus: false });
  }, appUrl);
  release();
  await expect(page.locator(".exact-sold-value")).toBeHidden();
  expect(
    await page.evaluate(
      () => globalThis.fixtureCopyApp.state.detailFx,
      appUrl,
    ),
  ).toBeNull();
});

test("CLIENT-05B offline UI replay keeps unresolved sample context unavailable", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(async (appUrl) => {
    const { state, renderCollection } = await import(appUrl);
    Object.assign(state.items[0], {
      name: "Pikachu",
      set: "McDonald's Promos 2023",
      number: "006/015",
      variant: "Holofoil",
      finish: "holofoil",
      edition: "unknown",
      promoType: "unknown",
      identityStatus: "unknown",
    });
    renderCollection();
  }, appUrl);
  let requests = 0;
  await page.route(soldEvidenceRequest, (route) => {
    requests += 1;
    const lookup = JSON.parse(
      new URL(route.request().url()).searchParams.get("lookup"),
    );
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ...soldPayload(lookup, soldRows(lookup, [100, 120, 140])),
        receivedCount: 3,
        acceptedCount: 3,
        excludedCount: 0,
      }),
    });
  });
  await page.locator("[data-open-position]").first().click();
  await expect(page.locator(".sold-actions > #confirmPrintingButton")).toBeVisible();
  await expect(page.locator("#checkExactSalesButton")).toBeHidden();
  await openSaleDetails(page);
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Estimate unavailable",
  );
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Confirm the printing, grade and label",
  );
  await openSaleDetails(page);
  await page.locator("#exactSaleEvidence > summary").click();
  await expect(page.locator("#exactSaleEvidence")).toContainText(
    "3 received · 3 accepted · 0 excluded before valuation",
  );
  await expect(page.locator("#exactSaleEvidence")).toContainText(
    "unverified context",
  );
  expect(requests).toBe(1);
});

test("exact sold value follows selected copy, currency and grade without inventory writes", async ({
  page,
}, testInfo) => {
  await setup(page);
  await page.clock.install({ time: new Date("2026-09-24T12:00:00Z") });
  const writes = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/rpc/"))
      writes.push(request.url());
  });
  const lookups = [];
  await page.route(soldEvidenceRequest, (route) => {
    const lookup = JSON.parse(
      new URL(route.request().url()).searchParams.get("lookup"),
    );
    lookups.push(lookup);
    if (
      lookup.grade === "10" &&
      lookup.currency === "USD" &&
      !lookup.gradeQualifier &&
      lookups.filter(
        (row) =>
          row.grade === "10" && row.currency === "USD" && !row.gradeQualifier,
      ).length === 2
    )
      return route.fulfill({
        status: 502,
        contentType: "application/json",
        body: '{"code":"provider_unavailable"}',
      });
    if (lookup.grade === "7")
      return route.fulfill({
        status: 502,
        contentType: "application/json",
        body: '{"code":"provider_unavailable"}',
      });
    const sales =
      lookup.grade === "6" || lookup.gradeQualifier
        ? []
        : lookup.grade === "9"
          ? soldRows(lookup, [100, 120])
          : lookup.grade === "8"
            ? soldRows(lookup, [100, 120, 140], "2026-08-20")
            : soldRows(
                lookup,
                lookup.currency === "EUR" ? [90, 110, 130] : [100, 120, 140],
              );
    if (
      lookup.grade === "10" &&
      lookup.currency === "USD" &&
      !lookup.gradeQualifier
    )
      sales.push(...soldRows({ ...lookup, currency: "EUR" }, [90, 110, 130]));
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(soldPayload(lookup, sales, true)),
    });
  });
  await page.locator("[data-open-position]").click();
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Estimate unavailable",
  );
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText("$120.00");
  await openSaleDetails(page);
  await page.locator("#exactSaleEvidence > summary").click();
  await expect(page.locator("#exactSaleEvidence a")).toHaveCount(3);
  await expect(page.locator("#exactSaleEvidence")).toContainText(
    "EUR sales are separate",
  );
  await expect(page.locator("#exactSaleEvidence")).toContainText(
    "Limited recent sample",
  );
  await expect(page.locator(".market-hero")).not.toContainText("Checking…");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await mkdir(valuationEvidenceDir, { recursive: true });
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-exact-usd.png`),
  });
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText("$120.00");
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Couldn’t update",
  );
  await openValueContext(page);
  await page.locator("#detailValuationCurrency").selectOption("EUR");
  await expect(page.locator(".exact-sold-value")).not.toContainText("$120.00");
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText("€110.00");
  await expect(page.locator(".market-hero")).not.toContainText("Checking…");
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-exact-eur.png`),
  });
  await openValueContext(page);
  await page.locator("#detailValuationGrade").fill("9");
  await openValueContext(page);
  await page.locator("#detailValuationGrade").press("Tab");
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText(
    "€120.00",
  );
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Last matching eBay sale",
  );
  await openValueContext(page);
  await page.locator("#detailValuationCurrency").selectOption("USD");
  await openValueContext(page);
  await page.locator("#detailValuationGrade").fill("8");
  await openValueContext(page);
  await page.locator("#detailValuationGrade").press("Tab");
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText("$120.00");
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Older completed sales",
  );
  await openValueContext(page);
  await page.locator("#detailValuationGrade").fill("7");
  await openValueContext(page);
  await page.locator("#detailValuationGrade").press("Tab");
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Couldn’t update",
  );
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Estimate unavailable",
  );
  await openValueContext(page);
  await page.locator("#detailValuationGrade").fill("6");
  await openValueContext(page);
  await page.locator("#detailValuationGrade").press("Tab");
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText(
    "No eligible recent eBay sale",
  );
  await openValueContext(page);
  await page.locator("#detailValuationGrade").fill("10");
  await openValueContext(page);
  await page.locator("#detailValuationGrade").press("Tab");
  await expect(page.locator("#detailValuationGrade")).toHaveValue("10");
  await openValueContext(page);
  await page.locator("#detailValuationQualifier").fill("Black Label");
  await openValueContext(page);
  await page.locator("#detailValuationQualifier").press("Tab");
  await expect(page.locator("#detailValuationQualifier")).toHaveValue(
    "Black Label",
  );
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText(
    "No eligible recent eBay sale",
  );
  await page.locator(`[data-copy-id="${copyIds.b}"]`).click();
  await expect(page.locator("#copyNavigationTitle")).toHaveText("Copy 2 of 3");
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Estimate unavailable",
  );
  expect(lookups.map((lookup) => lookup.currency)).toEqual([
    "USD",
    "USD",
    "EUR",
    "EUR",
    "USD",
    "USD",
    "USD",
    "USD",
  ]);
  expect(lookups.at(-1).gradeQualifier).toBe("Black Label");
  expect(writes).toHaveLength(0);
});

test("provider exclusions remain traceable through retry and clear with context", async ({
  page,
}, testInfo) => {
  await setup(page);
  await page.clock.install({ time: new Date("2026-09-24T12:00:00Z") });
  let calls = 0;
  await page.route(soldEvidenceRequest, (route) => {
    const lookup = JSON.parse(
      new URL(route.request().url()).searchParams.get("lookup"),
    );
    calls += 1;
    if (calls === 2)
      return route.fulfill({
        status: 502,
        contentType: "application/json",
        body: "{}",
      });
    const sales =
      lookup.currency === "USD" ? soldRows(lookup, [100, 120, 140]) : [];
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ...soldPayload(lookup, sales),
        receivedCount: lookup.currency === "USD" ? 5 : 0,
        acceptedCount: sales.length,
        excludedCount: lookup.currency === "USD" ? 2 : 0,
        upstreamExclusions:
          lookup.currency === "USD"
            ? [
                { id: "pkmnprices:9001", reason: "context_mismatch" },
                { id: null, reason: "normalization_rejected" },
              ]
            : [],
      }),
    });
  });
  await page.locator("[data-open-position]").click();
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText("$120.00");
  await openSaleDetails(page);
  await page.locator("#exactSaleEvidence > summary").click();
  await expect(page.locator("#exactSaleEvidence")).toContainText(
    "5 received · 3 accepted · 2 excluded before valuation",
  );
  await expect(page.locator("#exactSaleEvidence")).toContainText(
    "pkmnprices:9001 (context mismatch)",
  );
  await expect(page.locator("#exactSaleEvidence")).toContainText(
    "unidentified provider row (normalization rejected)",
  );
  await expect(page.locator("#exactSaleEvidence a")).toHaveCount(3);
  await mkdir(valuationEvidenceDir, { recursive: true });
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-upstream-exclusions.png`),
    fullPage: true,
  });
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Couldn’t update",
  );
  await expect(page.locator("#exactSaleEvidence")).toContainText(
    "pkmnprices:9001 (context mismatch)",
  );
  await openValueContext(page);
  await page.locator("#detailValuationCurrency").selectOption("EUR");
  await expect(page.locator(".exact-sold-value")).not.toContainText("$120.00");
  await expect(page.locator("#exactSaleEvidence")).toHaveCount(0);
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator("#exactSaleEvidence")).toContainText(
    "0 received · 0 accepted · 0 excluded before valuation",
  );
  await page.locator(`[data-copy-id="${copyIds.b}"]`).click();
  await expect(page.locator("#exactSaleEvidence")).toHaveCount(0);
  expect(calls).toBe(3);
});

test("late sale response for a previous physical copy cannot overwrite the selected copy", async ({
  page,
}) => {
  await setup(page);
  await page.clock.install({ time: new Date("2026-09-24T12:00:00Z") });
  let releaseFirst;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let calls = 0;
  await page.route(soldEvidenceRequest, async (route) => {
    calls += 1;
    const lookup = JSON.parse(
      new URL(route.request().url()).searchParams.get("lookup"),
    );
    if (calls === 1) await firstGate;
    const rows = soldRows(
      lookup,
      calls === 1 ? [100, 120, 140] : [200, 220, 240],
    );
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(soldPayload(lookup, rows)),
    });
  });
  await page.locator("[data-open-position]").click();
  await page.locator("#checkExactSalesButton").click();
  await expect.poll(() => calls).toBe(1);
  await page.locator(`[data-copy-id="${copyIds.b}"]`).click();
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText("$220.00");
  releaseFirst();
  await page.waitForTimeout(100);
  await expect(page.locator("#copyNavigationTitle")).toHaveText("Copy 2 of 3");
  await expect(page.locator(".exact-sold-value")).toContainText("$220.00");
  await expect(page.locator(".exact-sold-value")).not.toContainText("$120.00");
});

test("grouped inventory reopens all copies and keeps the sold copy's history", async ({
  page,
}, testInfo) => {
  await setup(page, { soldB: true });
  await expect(page.locator(".ledger-row")).toHaveCount(1);
  await expect(page.locator(".ledger-row")).toContainText("2 active/1 sold");
  await expect(page.locator(".ledger-row")).toContainText("Each");
  await capture(page, testInfo, "grouped-inventory");

  await page.locator("[data-open-position]").click();
  await expect(page.locator("#copyNavigationTitle")).toHaveText("Copy 1 of 3");
  await expect(page.locator(".copy-navigation-strip button")).toHaveCount(3);
  await capture(page, testInfo, "copy-navigation");

  await page.locator("#nextCopyButton").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#copyNavigationTitle")).toHaveText("Copy 2 of 3");
  await expect(page.locator(`[data-copy-id="${copyIds.b}"]`)).toBeFocused();
  await expect(page.locator(".copy-facts")).toContainText("000002");
  await expect(page.locator(".copy-facts")).toContainText("2026-02-02");
  await expect(page.locator(".copy-facts")).toContainText("$20.00");
  await expect(page.locator(".copy-facts")).toContainText("Sold");

  await page.locator('details[data-detail-tool="purchases"] > summary').click();
  await expect(page.locator(".transaction-list")).toContainText("$20.00 paid");
  await expect(page.locator(".transaction-list")).toContainText(
    "Sold 2026-04-04",
  );
  await expect(page.locator(".transaction-list")).toContainText("$85.00");
  await expect(page.locator("#recordSaleButton")).toHaveCount(0);
  await capture(page, testInfo, "sold-copy-history");

  await page.locator(`[data-copy-id="${copyIds.c}"]`).click();
  await expect(page.locator(".copy-facts")).toContainText("000003");
  await expect(page.locator(".copy-facts")).toContainText("2026-03-03");
  await expect(page.locator(".copy-facts")).toContainText("$30.00");
});

test("horizontal swipe changes only the selected copy and keeps vertical gestures inert", async ({ page }, testInfo) => {
  await setup(page);
  await page.locator("[data-open-position]").click();
  const gesture = (start, end) => page.locator(".copy-facts").evaluate((area, points) => {
    const dispatch = (type, property, [clientX, clientY]) => {
      const event = new Event(type, { bubbles: true });
      Object.defineProperty(event, property, { value: [{ clientX, clientY }] });
      area.dispatchEvent(event);
    };
    dispatch("touchstart", "touches", points.start);
    dispatch("touchend", "changedTouches", points.end);
  }, { start, end });
  await gesture([300, 100], [100, 115]);
  await expect(page.locator("#copyNavigationTitle")).toHaveText("Copy 2 of 3");
  await expect(page.locator(".copy-facts")).toContainText("000002");
  if (process.env.MICA_CLIENT_07D_CAPTURE) {
    const dir = fileURLToPath(new URL("../../docs/evidence/sol-client-07d/", import.meta.url));
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: `${dir}/copy-swipe-${testInfo.project.name}.png`, fullPage: true });
  }
  await gesture([200, 100], [150, 260]);
  await expect(page.locator("#copyNavigationTitle")).toHaveText("Copy 2 of 3");
  await gesture([100, 100], [300, 110]);
  await expect(page.locator("#copyNavigationTitle")).toHaveText("Copy 1 of 3");
  await expect(page.locator(".copy-facts")).toContainText("000001");
});

test("record sale posts one stable selected-copy id and leaves siblings untouched", async ({
  page,
}) => {
  let saleRequest;
  let releaseSale;
  const saleGate = new Promise((resolve) => {
    releaseSale = resolve;
  });
  await setup(page, {
    async onSale(input) {
      saleRequest = input;
      await saleGate;
    },
  });
  await page.locator("[data-open-position]").click();
  await page.locator(`[data-copy-id="${copyIds.b}"]`).click();
  await page.locator('details[data-detail-tool="purchases"] > summary').click();
  await page.locator("#recordSaleButton").click();
  await expect(page.locator("#sheetTitle")).toHaveText("Record a sale");
  await expect(page.locator("#bottomSheet")).toContainText("cert 000002");
  await expect(page.locator('#saleForm input[name="quantity"]')).toHaveValue(
    "1",
  );
  await page.locator("#saleDate").fill("2026-04-04");
  await page.locator("#salePrice").fill("100");
  if (await page.locator("#saleFees").isHidden()) await page.locator("#saleForm .intake-more>summary").click();
  await page.locator("#saleFees").fill("10");
  await page.locator("#saleShipping").fill("5");
  await page.locator("#saleMarketplace").fill("Card show");
  await page.locator('#saleForm button[type="submit"]').click();

  await expect.poll(() => saleRequest?.p_collection_item_id).toBe(copyIds.b);
  expect(saleRequest.p_quantity).toBe(1);
  expect(saleRequest.p_currency).toBe("USD");
  expect(saleRequest.p_idempotency_key).toMatch(/^[0-9a-f-]{36}$/i);
  expect(saleRequest.p_marketplace_fees).toBe("10");
  expect(saleRequest.p_shipping).toBe("5");
  const quantities = await page.evaluate(async (url) => {
    const { state } = await import(url);
    return state.items.map(({ uid, quantity }) => ({ uid, quantity }));
  }, appUrl);
  expect(quantities).toEqual([
    { uid: copyIds.a, quantity: 1 },
    { uid: copyIds.b, quantity: 1 },
    { uid: copyIds.c, quantity: 1 },
  ]);
  releaseSale();
});

test("direct-identity failure stays unavailable without writes or external traffic", async ({
  page,
}) => {
  const { source } = await import("../../scripts/client-05l-proof.mjs");
  // Synthetic direct-identity failure; private historical ledgers are not CI inputs.
  const normalized = normalizeTcgdexCard(source, "en");
  const variantId = "tcgdex:en:base2-1:variant:3a83wf50ts0izj268xwv3crwi";
  const snapshot = collectibleIdentitySnapshot(normalized, variantId);
  const item = {
    ...gradedCopy("a"),
    ...normalized,
    ...snapshot,
    uid: copyIds.a,
    cardState: "graded",
    status: "owned",
    gradingCompany: "PSA",
    grade: "10",
    gradeQualifier: "",
    certificationNumber: null,
    variantId,
    variant: normalized.variantOptions.find((row) => row.id === variantId)
      .label,
    currency: "USD",
    price: null,
    referencePrice: null,
    quotes: [],
    priceHistory: [],
  };
  const unexpected = [];
  const writes = [];
  await page.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    if (route.request().method() !== "GET") writes.push(route.request().url());
    if (["127.0.0.1", "mica-copy-test.supabase.co"].includes(host))
      return route.fallback();
    unexpected.push(route.request().url());
    return route.abort();
  });
  await setup(page);
  let salesRequests = 0;
  await page.route(soldEvidenceRequest, (route) => {
    salesRequests++;
    return route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        code: "provider_unavailable",
        error: "Direct identity not verified",
      }),
    });
  });
  await page.evaluate(
    async ({ appUrl, item }) => {
      const { state, openCardDetail } = await import(appUrl);
      state.items = [item];
      openCardDetail(item, true);
    },
    { appUrl, item },
  );
  await expect(page.locator("#checkExactSalesButton")).toBeVisible();
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Estimate unavailable",
  );
  await expect(page.locator(".exact-sold-value")).toContainText(
    "Couldn’t update",
  );
  await expect(page.locator("#toggleExactFxButton")).toHaveCount(0);
  expect(salesRequests).toBe(1);
  expect(unexpected).toEqual([]);
  expect(writes).toEqual([]);
});

test("retained older reported comps stay labelled and traceable without external traffic or writes", async ({ page }) => {
  await setup(page);
  await page.clock.install({ time: new Date("2026-09-25T12:00:00Z") });
  const writes = [], unexpected = [];
  page.on("request", request => { if (request.method() !== "GET") writes.push(request.url()); });
  await page.route("https://api.pkmnprices.com/**", route => { unexpected.push(route.request().url()); return route.abort(); });
  await page.route("https://www.ecb.europa.eu/**", route => { unexpected.push(route.request().url()); return route.abort(); });
  let reads = 0;
  await page.route(soldEvidenceRequest, route => {
    reads++;
    const lookup = JSON.parse(new URL(route.request().url()).searchParams.get("lookup"));
    const sales = soldRows(lookup, [2325, 7300, 2650], "2026-01-25").map(sale => ({...sale, provider:"pkmnprices", saleType:null}));
    return route.fulfill({contentType:"application/json", body:JSON.stringify({...soldPayload(lookup,sales,true),receivedCount:4,acceptedCount:3,excludedCount:1,upstreamExclusions:[{id:"fixture-excluded",reason:"canonical_identity_mismatch"}]})});
  });
  await page.locator("[data-open-position]").first().click();
  await page.locator("#checkExactSalesButton").click();
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("$7,300.00");
  await expect(page.locator(".exact-sold-value")).toContainText("Older completed sales");
  await openSaleDetails(page);
  await page.locator("#exactSaleEvidence > summary").click();
  await expect(page.locator("#exactSaleEvidence")).toContainText("4 received · 3 accepted · 1 excluded before valuation");
  await expect(page.locator("#exactSaleEvidence")).toContainText("fixture-excluded");
  await expect(page.locator("#exactSaleEvidence")).toContainText("Limited recent sample");
  expect(reads).toBe(1);
  expect(unexpected).toEqual([]);
  expect(writes).toEqual([]);
});

async function openValueContext(page) {
  const context = page.locator('[data-detail-tool="valuation-context"]');
  if (await context.count() && !(await context.evaluate(element => element.open)))
    await context.locator("summary").click();
}

test("printing details show the saved release year and keep unknown years truthful", async ({ page }) => {
  await setup(page);
  await page.evaluate(async (url) => {
    const { state } = await import(url);
    state.items[0].release = "1999-01-09";
    state.items[1].release = "";
    state.items[2].release = "unconfirmed";
  }, appUrl);
  await page.locator("[data-open-position]").click();
  const year = page.locator(".identity-secondary > div").filter({ has: page.getByText("Year", { exact: true }) });
  await expect(page.locator(".identity-details")).not.toHaveAttribute("open");
  await page.locator(".identity-details > summary").click();
  await expect(year).toContainText("1999");
  await expect(year).not.toContainText("2026");
  await page.locator("#nextCopyButton").click();
  await page.locator(".identity-details > summary").click();
  await expect(year).toContainText("Unknown");
  await page.locator("#nextCopyButton").click();
  await page.locator(".identity-details > summary").click();
  await expect(year).toContainText("Unknown");
});

test("selected-copy sale reloads persisted history and reopens without changing siblings", async ({ page }, testInfo) => {
  let writes = 0;
  let committed = false;
  const copies = [gradedCopy("a"), gradedCopy("b"), gradedCopy("c")];
  await setup(page, { onSale: async () => { writes++; committed = true; } });
  await page.route("https://mica-copy-test.supabase.co/rest/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/record_graded_copy_sale")) {
      const input = route.request().postDataJSON();
      expect(input.p_collection_item_id).toBe(copyIds.b);
      writes++; committed = true;
      return route.fulfill({ contentType: "application/json", body: JSON.stringify("sale-copy-b") });
    }
    const sold = committed;
    const rows = copies.map((copy, index) => ({
      id: copy.uid, user_id: ownerId, card_id: copy.cardId, collectible_id: copy.collectibleId,
      variant_id: copy.variantId, identity_snapshot: copy, card_state: "graded", grader: "PSA", grade: 10,
      certification_number: copy.certificationNumber, quantity: sold && index === 1 ? 0 : 1,
      status: sold && index === 1 ? "sold" : "owned", valuation_basis: "market", currency: "USD",
      notes: `Copy ${index + 1} notes`, storage_location: `Legacy ${index + 1}`, created_at: copy.createdAt,
    }));
    const transactions = copies.map((copy) => ({
      id: `purchase-${copy.uid}`, collection_item_id: copy.uid, transaction_type: "purchase",
      transaction_date: copy.purchaseDate, quantity: 1, unit_price: copy.costBasis,
      subtotal: copy.costBasis, total_cost: copy.costBasis, currency: "USD", notes: `Purchase ${copy.certificationNumber} <original>`,
    }));
    if (sold) transactions.push({ id: "sale-copy-b", collection_item_id: copyIds.b,
      transaction_type: "sale", transaction_date: "2026-04-04", quantity: 1, unit_price: 100,
      subtotal: 100, marketplace_fees: 10, shipping: 5, net_proceeds: 85, currency: "USD", notes: "Sale <receipt>" });
    const lots = copies.map((copy, index) => ({
      id: `lot-${copy.uid}`, collection_item_id: copy.uid, purchase_transaction_id: `purchase-${copy.uid}`,
      acquired_at: copy.purchaseDate, acquired_at_known: true, cost_basis_known: true,
      quantity_acquired: 1, quantity_remaining: sold && index === 1 ? 0 : 1,
      total_cost: copy.costBasis, remaining_cost: sold && index === 1 ? 0 : copy.costBasis, currency: "USD",
    }));
    const table = url.pathname.split("/").at(-1);
    const data = table === "collection_items" ? rows
      : table === "collection_transactions" ? transactions
      : table === "purchase_lots" ? lots
      : table === "fifo_lot_allocations" && sold ? [{ sale_transaction_id: "sale-copy-b", purchase_lot_id: `lot-${copyIds.b}`, allocated_cost: 20, cost_basis_known: true }]
      : table === "get_collection_organization_summary" ? { positionCount: 3 }
      : [];
    await route.fulfill({ contentType: "application/json", headers: { "content-range": "0-2/3" }, body: JSON.stringify(data) });
  });
  await page.locator("[data-open-position]").click();
  await page.locator(`[data-copy-id="${copyIds.b}"]`).click();
  await page.locator('details[data-detail-tool="purchases"] > summary').click();
  await page.locator("#recordSaleButton").click();
  await page.locator("#saleDate").fill("2026-04-04");
  await page.locator("#salePrice").fill("100");
  if (await page.locator("#saleFees").isHidden()) await page.locator("#saleForm .intake-more>summary").click();
  await page.locator("#saleFees").fill("10");
  await page.locator("#saleShipping").fill("5");
  await page.locator('#saleForm button[type="submit"]').click();
  await expect(page.locator(".copy-facts")).toContainText("Sold");
  await expect(page.locator(".copy-facts")).toContainText("000002");
  await expect(page.locator("#recordSaleButton")).toHaveCount(0);
  if (!(await page.locator('details[data-detail-tool="purchases"]').evaluate((el) => el.open))) await page.locator('details[data-detail-tool="purchases"] > summary').click();
  await expect(page.locator(".transaction-list")).toBeVisible();
  await expect(page.locator(".transaction-list")).toContainText("Sold 2026-04-04");
  await expect(page.locator(".transaction-list")).toContainText("$85.00");
  await expect(page.locator(".transaction-notes")).toHaveText(["Purchase 000002 <original>", "Sale <receipt>"]);
  await expect(page.locator(".transaction-list original, .transaction-list receipt")).toHaveCount(0);
  const saved = await page.evaluate(async (url) => {
    const { state } = await import(url);
    return state.items.map(({ uid, quantity, certificationNumber, costBasis, allocatedSoldCost, notes, location }) => ({ uid, quantity, certificationNumber, costBasis, allocatedSoldCost, notes, location }));
  }, appUrl);
  expect(saved.map(({ uid, quantity }) => ({ uid, quantity }))).toEqual([
    { uid: copyIds.a, quantity: 1 }, { uid: copyIds.b, quantity: 0 }, { uid: copyIds.c, quantity: 1 },
  ]);
  expect(saved[0]).toMatchObject({ certificationNumber: "000001", costBasis: 10, notes: "Copy 1 notes", location: "Legacy 1" });
  expect(saved[1]).toMatchObject({ certificationNumber: "000002", allocatedSoldCost: 20 });
  expect(saved[2]).toMatchObject({ certificationNumber: "000003", costBasis: 30, notes: "Copy 3 notes", location: "Legacy 3" });
  await page.evaluate(() => document.activeElement?.blur());
  if (process.env.MICA_RESET_SALE_CAPTURE === "1") await page.screenshot({ path: `docs/evidence/client-reset-2026-10-03/sold-copy-${testInfo.project.name}-fixture.png`, fullPage: true });
  await page.evaluate(async (url) => { const { routeTo } = await import(url); routeTo("collection"); }, appUrl);
  await page.locator("[data-open-position]").click();
  await page.locator(`[data-copy-id="${copyIds.b}"]`).click();
  await expect(page.locator(".copy-facts")).toContainText("Sold");
  if (!(await page.locator('details[data-detail-tool="purchases"]').evaluate((el) => el.open))) await page.locator('details[data-detail-tool="purchases"] > summary').click();
  await expect(page.locator(".transaction-list")).toBeVisible();
  await expect(page.locator(".transaction-list")).toContainText("$85.00");
  await expect(page.locator(".transaction-notes")).toHaveText(["Purchase 000002 <original>", "Sale <receipt>"]);
  await expect(page.locator(".transaction-list original, .transaction-list receipt")).toHaveCount(0);
  expect(writes).toBe(1);
});

for (const cardState of ["raw", "sealed"]) {
  test(`${cardState} additional purchase keeps notes and stable retry without acquisition clutter`, async ({ page }, testInfo) => {
    await setup(page);
    const requests = [];
    await page.route("**/rest/v1/rpc/record_collection_purchase", (route) => {
      requests.push(route.request().postDataJSON());
      return route.fulfill(requests.length === 1
        ? { status: 403, contentType: "application/json", body: JSON.stringify({ message: "fixture denied", code: "42501" }) }
        : { contentType: "application/json", body: JSON.stringify("purchase-fixture") });
    });
    await page.evaluate(async ({ url, cardState }) => {
      const { state, openPurchaseLotSheet } = await import(url);
      const item = { ...state.items[0], cardState, gradingCompany: null, grade: null, currency: "EUR" };
      openPurchaseLotSheet(item, { notes: 'Original <receipt> & "notes"' });
    }, { url: appUrl, cardState });
    await expect(page.locator("#lotAcquisitionMethod")).toBeHidden();
    await expect(page.locator("#purchaseLotForm select")).toHaveCount(0);
    await expect(page.locator("#purchaseLotForm")).not.toContainText("Trade");
    await expect(page.locator("#lotPaidField .money-input > span")).toHaveText("EUR");
    await page.locator("#lotTotalCost").fill("120.50");
    await page.locator("#purchaseLotSummary").click();
    await expect(page.locator("#lotNotes")).toHaveValue('Original <receipt> & "notes"');
    await expect(page.locator("#lotNotes")).toHaveAttribute("maxlength", "10000");
    await expect(page.locator("#purchaseLotForm receipt")).toHaveCount(0);
    await page.locator("#lotQuantity").fill("2");
    await page.locator("#lotDate").fill("2026-04-01");
    await page.locator("#lotNotes").fill("Two copies · private receipt");
    await page.locator('#purchaseLotForm button[type="submit"]').click();
    await expect(page.locator("#purchaseLotError")).toContainText("Your details are still here");
    await expect(page.locator("#lotNotes")).toHaveValue("Two copies · private receipt");
    await expect(page.locator("#lotTotalCost")).toHaveValue("120.50");
    await expect(page.locator("#lotQuantity")).toHaveValue("2");
    await expect(page.locator("#lotDate")).toHaveValue("2026-04-01");
    if (process.env.MICA_RESET_PURCHASE_CAPTURE === "1" && cardState === "sealed") await page.screenshot({ path: `docs/evidence/client-reset-2026-10-03/sealed-purchase-notes-${testInfo.project.name}-fixture.png`, fullPage: true });
    expect(requests[0]).toMatchObject({ p_collection_item_id: copyIds.a, p_quantity: 2, p_currency: "EUR", p_notes: "Two copies · private receipt", p_acquisition_method: "direct_purchase", p_transaction_date: "2026-04-01" });
    await page.locator('#purchaseLotForm button[type="submit"]').click();
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]).toEqual(requests[0]);
    await expect(page.locator("#purchaseLotForm")).toBeHidden();
  });
}

for (const [prices, estimate] of [[[100,110,120],100],[[225,215,230.2,219,220.46,220,222.5,260,209.99,190],225]]) test(`legacy collection pricing reads one graded context and detail charts actual matching sales without valuation writes (${estimate})`, async ({page}) => {
  await setup(page);
  // Exercise the compatibility path only when saved-portfolio service is unavailable.
  await page.route("**/api/capabilities?surface=portfolio", route => route.fulfill({status:404,body:"{}"}));
  let reads=0, valuationWrites=0;
  page.on("request",request=>{if(request.url().includes("/api/graded-valuation"))valuationWrites++;});
  await page.route("**/api/cards?*",async route=>{await new Promise(resolve=>setTimeout(resolve,300));const lookup=JSON.parse(new URL(route.request().url()).searchParams.get("lookups"))[0];if(lookup.clientId==="tcgdex:en:unavailable")return route.fulfill({status:502,contentType:"application/json",body:JSON.stringify({error:"Synthetic unavailable card"})});return route.fulfill({contentType:"application/json",body:JSON.stringify({cards:[{providerCardId:lookup.clientId,quotes:[],history:[],capabilities:{graded:"missing"}}]})});});
  await page.route(soldEvidenceRequest,route=>{
    reads++; const lookup=JSON.parse(new URL(route.request().url()).searchParams.get("lookup"));
    const sales=soldRows(lookup,prices,new Date(Date.now()-86400000).toISOString().slice(0,10));
    sales.forEach((sale,index)=>sale.soldAt=new Date(Date.now()-(index+1)*86400000).toISOString().slice(0,10));
    return route.fulfill({contentType:"application/json",body:JSON.stringify(soldPayload(lookup,sales))});
  });
  await page.evaluate(async ({appUrl,copies})=>{const {state,refreshLivePricing,openCardDetail}=await import(appUrl);state.session={...state.session,access_token:"fixture-read-token"};state.items=[{...copies[0],id:"tcgdex:en:unavailable",uid:"unavailable-copy",cardState:"raw",gradingCompany:"",grade:"",price:null,notes:"Unpriced entry preserved"},...copies];await refreshLivePricing();state.items.forEach(item=>delete item.exactSaleEvidence);openCardDetail(state.items.find(item=>item.cardState==="graded"),true);},{appUrl,copies:[gradedCopy("a"),gradedCopy("b")]});
  await expect(page.locator(".exact-sold-value")).toContainText("$"+estimate.toFixed(2));
  await expect(page.locator("#positionChart")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator(".detail-performance")).not.toContainText("Purchase cost or matching value missing");
  await expect(page.locator("#detailContent")).toContainText("Price history");
  await page.locator(".history-values > summary").click();
  await expect(page.locator(".history-values tbody tr")).toHaveCount(prices.length);
  expect(await page.evaluate(async url=>(await import(url)).state.items.find(item=>item.id==="tcgdex:en:unavailable").notes,appUrl)).toBe("Unpriced entry preserved");
  expect(await page.evaluate(async url=>(await import(url)).state.items.find(item=>item.id==="tcgdex:en:unavailable").pricingStatus,appUrl)).toBe("error");
  expect(valuationWrites).toBe(0);
  // One collection read plus one independent detail read; copies never fan out.
  expect(reads).toBe(2);
  expect(await page.evaluate(async ({url,estimate})=>(await import(url)).state.items.filter(item=>item.cardState==="graded").every(item=>item.price===estimate),{url:appUrl,estimate})).toBe(true);
});

test('latest slab comp and full-width recorded history stay legible in light and dark mode',async({page},testInfo)=>{
 await setup(page);
 let reads=0;
 const dates=['2026-07-01','2026-07-01','2026-08-31'];
 await page.route(soldEvidenceRequest,route=>{
  reads++;
  const lookup=JSON.parse(new URL(route.request().url()).searchParams.get('lookup'));
  const rows=soldRows(lookup,[1000,1020,5000],dates[0]);
  rows.forEach((row,index)=>{row.soldAt=dates[index];row.saleType='fixed_price';});
  return route.fulfill({contentType:'application/json',body:JSON.stringify({...soldPayload(lookup,rows),retrievedAt:new Date().toISOString()})});
 });
 await page.evaluate(({item})=>{const app=globalThis.fixtureCopyApp;app.state.session={user:{id:'11111111-1111-4111-8111-111111111111'},access_token:'fixture'};app.state.items=[item];document.body.classList.add('authenticated');document.querySelector('#authGate').hidden=true;document.querySelector('#appShell').removeAttribute('aria-hidden');app.openCardDetail(item,true);},{item:{...gradedCopy('a'), id:'tcgdex:en:swsh7-215', name:'Umbreon VMAX', number:'215/203', set:'Evolving Skies'}});
 await expect(page.locator('.exact-sold-value > strong')).toHaveText('$5,000.00');
 await expect(page.locator('.recent-comp-summary')).toHaveText('Last 3 sales · median $1,020.00 · $1,000.00–$5,000.00');
 await expect(page.locator('#positionChart')).toBeVisible();
 await expect(page.locator('#detailTitle')).toContainText('PSA 10');
 await expect(page.locator('#detailTitle')).toContainText('Holofoil');
 await expect(page.getByText('Character, artist, moves, and set details', {exact:true})).toHaveCount(0);
 await page.evaluate(()=>{const app=globalThis.fixtureCopyApp;app.state.detailSales.salesStatus='loading';app.renderDetail();},appUrl);
 await expect(page.locator('#positionChart')).toBeVisible();
 await page.evaluate(()=>{const app=globalThis.fixtureCopyApp;app.state.detailSales.salesStatus='live';app.renderDetail();},appUrl);
 await expect(page.locator('.exact-sold-value > .sold-actions > .inline-source-link')).toHaveAccessibleName('Sold on eBay · Search for Umbreon VMAX 215/203 Evolving Skies PSA 10');
 await expect(page.locator('.sold-price-details')).not.toHaveAttribute('open','');
 await expect(page.locator('.sold-summary')).toContainText('Older price');
 await expect(page.locator('.sold-price-details > summary')).toBeVisible();
 await expect(page.locator('#toggleExactFxButton')).toBeHidden();
 if(testInfo.project.name !== 'desktop-chromium') {
  await page.setViewportSize({width:375,height:667});
  const chartBox=await page.locator('#positionChart').boundingBox();
  expect(chartBox.width).toBeGreaterThan(330);
  expect(chartBox.y).toBeLessThan(567);
 }
 await expect(page.locator('.copy-navigation.single-copy #nextCopyButton')).toBeHidden();
 const bounds=await page.evaluate(()=>{const {chartInstance:chart}=globalThis.fixtureCopyApp;return {min:chart.options.scales.x.min,max:chart.options.scales.x.max,breakBeforeSecond:chart.getDatasetMeta(0).data[1].stop};},appUrl);
 expect(bounds).toEqual({min:Date.parse(dates[0]),max:Date.parse(dates[2]),breakBeforeSecond:true});
 await expect(page.locator('#cardPriceHistory .history-coverage')).toContainText('3 recorded sales');
 await expect(page.locator('.history-period-change')).toContainText('Jul 1, 2026 → Aug 31, 2026');
 await page.locator(`#cardHistoryRange [data-range="${'1y'}"]`).click();
 expect(await page.evaluate(()=>globalThis.fixtureCopyApp.chartInstance.options.scales.x.min)).toBe(Date.parse(dates[0]));
 await page.locator(`#cardHistoryRange [data-range="${'all'}"]`).click();
 const dailyPlot=await page.evaluate(()=>{const chart=globalThis.fixtureCopyApp.chartInstance;return {points:chart.data.datasets[0].data.map(p=>({x:p.x,y:p.y,count:p.point.saleCount})),series:chart.data.datasets.length,max:chart.options.scales.y.max,change:document.querySelector('.history-period-change strong').textContent};});
 expect(dailyPlot.points.map(p=>p.y)).toEqual([1010,5000]);
 expect(dailyPlot.points.map(p=>p.count)).toEqual([2,1]);
 expect(new Set(dailyPlot.points.map(p=>p.x)).size).toBe(2);
 expect(dailyPlot.series).toBe(1);
 expect(await page.evaluate(()=>globalThis.fixtureCopyApp.chartInstance.data.datasets[0].segment?.borderDash)).toBeUndefined();
 expect(dailyPlot.max).toBeLessThan(5500);expect(dailyPlot.max).toBeGreaterThan(5000);
 expect(dailyPlot.change).toContain('$3,990.00');
 const hover = await page.evaluate(() => {
   const chart = globalThis.fixtureCopyApp.chartInstance;
   const point = { parsed: chart.data.datasets[0].data[1] };
   return {title: chart.options.plugins.tooltip.callbacks.title([point]),date: chart.options.plugins.tooltip.callbacks.label(point)};
 });
 expect(hover).toEqual({title:'$5,000.00',date:'Aug 31, 2026'});
 await expect(page.locator('.exact-sold-value > .sold-summary')).not.toContainText('Unverified');
 await expect(page.locator('.exact-sold-value > .sold-actions > .inline-source-link')).toHaveText('Sold on eBay');
 await expect(page.locator('.sold-summary')).toContainText('Aug 31, 2026');

 await page.locator('.history-values > summary').click();
 await expect(page.locator('.history-values tbody tr')).toHaveCount(3);
 await page.locator('.history-values > summary').click();

 expect(await page.evaluate(()=>globalThis.fixtureCopyApp.chartInstance.options.scales.y.position)).toBe("right");
 expect(await page.evaluate(()=>globalThis.fixtureCopyApp.chartInstance.config.plugins.some(plugin=>plugin.id==="historyCursor"))).toBe(true);
 expect(await page.locator(".history-period-change").evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector("#positionChart"))&Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);

 expect(await page.locator('.exact-sold-value > .sold-actions > .inline-source-link').evaluate(el=>parseFloat(getComputedStyle(el).borderRadius))).toBeGreaterThanOrEqual(12);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.evaluate(()=>{const app=globalThis.fixtureCopyApp;const item=app.state.items[0];app.state.detailSales=null;app.openCardDetail(item,true);},appUrl);
 await expect(page.locator('.exact-sold-value > strong')).toHaveText('$5,000.00');
 expect(reads).toBe(1);
 const savedChart=await page.evaluate(()=>globalThis.fixtureCopyApp.state.items[0].exactSaleEvidence.chartHistory);
 expect(savedChart.version).toBe('daily-median-v1');expect(savedChart.points).toHaveLength(2);
 await expect(page.getByRole('heading', {name: 'Price history', exact: true})).toBeVisible();
 const originalSaleUrl='https://www.ebay.com/itm/11002?nordt=true&orig_cvip=true&rt=nc';
 const soldLink=page.locator('.exact-sold-value > .sold-actions > .inline-source-link');
 await expect(soldLink).toHaveAttribute('rel','noopener noreferrer');
 await expect(page.locator('.sale-comps .comp-receipt').first()).toHaveAttribute('href',originalSaleUrl);
 await openSaleDetails(page);
 await page.locator('#exactSaleEvidence > summary').click();
 const evidenceLinks=await page.locator('#exactSaleEvidence a').evaluateAll(links=>links.map(link=>link.href));
 expect(evidenceLinks).toContain(originalSaleUrl);
 expect(evidenceLinks.every(href=>new URL(href).searchParams.get('orig_cvip')==='true')).toBe(true);
 // Capture the real navigation while keeping CI offline and independent of eBay.
 await page.context().route('https://www.ebay.com/**',route=>route.fulfill({contentType:'text/html',body:'<title>External destination</title>'}));
 const popupPromise=page.waitForEvent('popup');
 await soldLink.click();
 const popup=await popupPromise;
 const search=new URL(popup.url());
 expect(search.origin+search.pathname).toBe('https://www.ebay.com/sch/i.html');
 expect(Object.fromEntries(search.searchParams)).toEqual({
   _nkw: 'Umbreon VMAX 215/203 Evolving Skies PSA 10', _sacat:'183454', LH_ItemCondition:'2750',
   LH_Sold:'1', LH_Complete:'1', _sop:'13',
 });
 expect(await popup.evaluate(()=>!window.opener && !document.referrer)).toBe(true);
 await popup.close();
 await expect(page.locator('#detailTitle')).toContainText('Umbreon VMAX');
 expect(reads).toBe(1);
 await page.screenshot({path:testInfo.outputPath('slab-history-light.png'),fullPage:true,animations:"disabled"});
 await page.evaluate(()=>document.body.dataset.appearance='dark');
 await page.screenshot({path:testInfo.outputPath('slab-history-dark.png'),fullPage:true,animations:"disabled"});
});

test('phone library rows keep artwork beside identity and value', async ({ page }) => {
  await setup(page);
  await page.setViewportSize({ width: 375, height: 667 });
  const tile = page.locator('.ledger-row[data-id]').first();
  const identity = await tile.locator('.card-main').boundingBox();
  const value = await tile.locator('.position-price-grid').boundingBox();
  const artwork = await tile.locator('.card-thumb').boundingBox();
  expect(identity.y).toBeLessThan(value.y);
  expect(Math.abs(artwork.y - identity.y)).toBeLessThan(2);
  expect(artwork.x + artwork.width).toBeLessThan(identity.x);
  expect(artwork.height).toBeGreaterThanOrEqual(96);
  expect(value.y).toBeLessThan(660);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});


test("full interface uses compact library browsing and purchase-first editing", async ({ page }, testInfo) => {
  await page.setViewportSize({width:375,height:667});
  await setup(page);
  const first = page.locator(".ledger-row").first();
  const image = await first.locator(".card-thumb").boundingBox();
  const name = await first.locator(".card-main").boundingBox();
  expect(Math.abs(image.y - name.y)).toBeLessThan(2);
  expect(image.x + image.width).toBeLessThan(name.x);
  expect(image.y).toBeLessThan(400);
  await page.screenshot({path:testInfo.outputPath("library.png"),fullPage:true,animations:"disabled"});
  await expect(first).not.toContainText("How acquired");
  await expect(first.locator(".position-price-grid")).not.toContainText("Paid");
  await page.evaluate(() => {
    const app = globalThis.fixtureCopyApp;
    app.openPositionSheet(app.state.items[0], {prefill:{cardState:"graded",grader:"PSA",grade:"10"}});
  });
  await expect(page.locator("#positionCardDetails")).not.toHaveAttribute("open", "");
  await expect(page.locator("#positionTotalCost")).toBeVisible();
  await expect(page.locator("#positionDate")).toBeVisible();
  const dateBounds = await page.locator("#positionDate").boundingBox();
  const formBounds = await page.locator("#positionForm").boundingBox();
  expect(dateBounds.x + dateBounds.width).toBeLessThanOrEqual(formBounds.x + formBounds.width + 1);
  await page.locator("#positionTotalCost").fill("125");
  await page.locator("#positionFree").check();
  await expect(page.locator("#positionTotalCost")).toHaveValue("0.00");
  await page.locator("#positionFree").uncheck();
  await expect(page.locator("#positionTotalCost")).toHaveValue("125");
  await page.locator("#positionCardDetails>summary").click();
  await expect(page.locator("#positionGrader")).toHaveValue("PSA");
  await expect(page.locator("#positionGrade")).toHaveValue("10");
  await page.screenshot({path:testInfo.outputPath("purchase-first.png"),fullPage:true,animations:"disabled"});
});


for (const [width,height] of [[320,640],[390,844],[768,1024],[1024,768],[1440,900],[1920,1080]]) test(`complete screen review covers settings, capture, detail and both appearances at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({width,height});
  await setup(page);
  for (const appearance of ["light","dark"]) {
    await page.evaluate(value => {document.body.dataset.appearance=value;},appearance);
    for(const route of ["collection","scan","profile"]) {
      await page.evaluate(route => globalThis.fixtureCopyApp.routeTo(route),route);
      await expect(page.locator("#view-"+route)).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({path:testInfo.outputPath(appearance+"-"+width+"-"+route+".png"),fullPage:true,animations:"disabled"});
    }
    await page.evaluate(()=>globalThis.fixtureCopyApp.openCardDetail(globalThis.fixtureCopyApp.state.items[0],true));
    await expect(page.locator("#detailTitle")).toContainText("PSA 10");
    await page.screenshot({path:testInfo.outputPath(appearance+"-"+width+"-detail.png"),fullPage:true,animations:"disabled"});
  }
});

test('retained public Umbreon sales render as weekly medians with every original sale', async ({ page }, testInfo) => {
  test.skip(!process.env.MICA_DAILY_HISTORY_REVIEW, 'Optional read-only retained-provider visual review');
  const sales=JSON.parse(await readFile(process.env.MICA_DAILY_HISTORY_REVIEW,'utf8'));
  await setup(page);
  await page.route(soldEvidenceRequest,route=>{
    const lookup=JSON.parse(new URL(route.request().url()).searchParams.get('lookup'));
    return route.fulfill({contentType:'application/json',body:JSON.stringify(soldPayload(lookup,sales))});
  });
  const item={...gradedCopy('a'),id:'tcgdex:en:swsh7-215',name:'Umbreon VMAX',set:'Evolving Skies',number:'215/203',costBasis:1500,cost:1500};
  await page.evaluate(item=>{const app=globalThis.fixtureCopyApp;app.state.session={user:{id:'11111111-1111-4111-8111-111111111111'},access_token:'fixture'};app.state.items=[item];document.body.classList.add('authenticated');document.querySelector('#authGate').hidden=true;document.querySelector('#appShell').removeAttribute('aria-hidden');app.openCardDetail(item,true);},item);
  const lastDate = sales.map(s => s.soldAt).sort().at(-1);
  const latestAmounts = sales.filter(s => s.soldAt === lastDate).map(s =>
    new Intl.NumberFormat("en-US", {style:"currency", currency:"USD"}).format(s.amount));
  await expect.poll(() => page.locator('.exact-sold-value > strong').textContent()).toMatch(/\$/);
  expect(latestAmounts).toContain(await page.locator('.exact-sold-value > strong').textContent());
  await expect(page.locator('#positionChart')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>globalThis.fixtureCopyApp.chartInstance?.data.datasets.length)).toBe(1);
  const grouped = new Map();
  for (const sale of sales) {
    const monday = new Date(sale.soldAt);
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    const key = monday.toISOString().slice(0,10);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(sale.amount);
  }
  const medians = [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, prices]) => {
    prices.sort((a, b) => a - b);
    return (prices[(prices.length - 1) >> 1] + prices[prices.length >> 1]) / 2;
  });
  const plot = await page.evaluate(() => {
    const c=globalThis.fixtureCopyApp.chartInstance, ds=c.data.datasets[0];
    return {trend:ds.data.filter(p=>p.y!==null).map(p=>p.y), label:ds.label,
      shape:ds.cubicInterpolationMode, contiguous:ds.data.every(p=>p.y!==null),
      ticks:c.scales.y.ticks.map(t=>t.value), tooltip:c.options.plugins.tooltip.callbacks.label({parsed:ds.data[0],raw:ds.data[0]})};
  });
  expect(plot.label).toBe("Weekly median");
  if (plot.contiguous && medians.length >= 3) expect(plot.shape).toBe("monotone");
  expect(plot.trend).toEqual(medians);
  expect(plot.tooltip[1]).toContain("Weekly median");
  expect(plot.ticks.length).toBeGreaterThan(1);
  const change = medians.at(-1) - medians[0];
  await expect(page.locator('.history-period-change strong')).toContainText(new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(Math.abs(change)));
  await page.locator('#positionChart').scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath('retained-umbreon-weekly-trend.png'),animations:'disabled'});
  await page.locator('.history-values > summary').click();
  await expect(page.locator('.history-values tbody tr')).toHaveCount(sales.length);
});


test('delayed invalid sales cannot replace a published daily slab price and history', async ({page}) => {
  await setup(page);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let reads=0;
  await page.route(soldEvidenceRequest, async route => {
    reads++;
    await held;
    const lookup=JSON.parse(new URL(route.request().url()).searchParams.get('lookup'));
    await route.fulfill({contentType:'application/json',body:JSON.stringify(soldPayload({...lookup,edition:'unknown'},[]))});
  });
  const item=gradedCopy('a');
  const lookup={clientId:item.id,name:item.name,set:item.set,number:item.number,language:item.language,variant:item.variant,finish:item.finish,edition:item.edition,promoType:item.promoType,grader:item.gradingCompany,grade:item.grade,gradeQualifier:'',currency:item.currency};
  const evidence={...soldPayload(lookup,soldRows(lookup,[100,110,120],new Date().toISOString().slice(0,10))),salesStatus:'live',retrievedAt:new Date().toISOString()};
  await page.evaluate(item=>{const app=globalThis.fixtureCopyApp;app.state.session.access_token='fixture';app.state.items=[item];app.openCardDetail(item,true);},item);
  await expect.poll(()=>reads).toBe(1);
  await page.evaluate(({item,evidence})=>{const app=globalThis.fixtureCopyApp;app.state.items=[{...item,exactSaleEvidence:evidence}];app.renderDetail();},{item,evidence});
  await expect(page.locator('.exact-sold-value > strong')).toHaveText('$110.00');
  await expect(page.locator('#positionChart')).toBeVisible();
  release();
  // Complete the original read, then revisit the card as a user would.
  await expect.poll(()=>page.evaluate(()=>globalThis.fixtureCopyApp.state.detailSales?.salesStatus)).toBe('error');
  expect(await page.evaluate(()=>globalThis.fixtureCopyApp.state.items[0].exactSaleEvidence.sales.length)).toBe(3);
  await page.evaluate(()=>{const app=globalThis.fixtureCopyApp;app.renderCollection();app.renderDetail();});
  await expect(page.locator('#portfolioValue')).toHaveText('$110.00');
  await page.evaluate(()=>{const app=globalThis.fixtureCopyApp;app.openCardDetail(app.state.items[0],true);});
  await expect(page.locator('.exact-sold-value > strong')).toHaveText('$110.00');
  await expect(page.locator('#positionChart')).toBeVisible();
  expect(reads).toBe(1);
});

test('saved slab evidence is reused for 24 hours across midnight without card or sales reads', async ({page}) => {
  await setup(page);
  await page.clock.install({time:new Date('2026-10-23T00:30:00Z')});
  let reads=0;
  page.on('request',request=>{const url=new URL(request.url());if(url.pathname==="/api/cards" || soldEvidenceRequest(url))reads++;});
  const item=gradedCopy('a');
  const lookup={clientId:item.id,name:item.name,set:item.set,number:item.number,language:item.language,variant:item.variant,finish:item.finish,edition:item.edition,promoType:item.promoType,grader:item.gradingCompany,grade:item.grade,gradeQualifier:'',currency:item.currency};
  const evidence={...soldPayload(lookup,soldRows(lookup,[100,110,120],'2026-10-22'),true),salesStatus:'live',retrievedAt:'2026-10-22T23:30:00Z'};
  await page.evaluate(({item,evidence})=>{const app=globalThis.fixtureCopyApp;app.state.session.access_token='fixture';app.state.items=[{...item,exactSaleEvidence:evidence}];app.openCardDetail(app.state.items[0],true);},{item,evidence});
  await expect(page.locator('.exact-sold-value > strong')).toHaveText('$110.00');
  await expect(page.locator('#positionChart')).toBeVisible();
  await page.evaluate(()=>{const app=globalThis.fixtureCopyApp;app.state.detailSales=null;app.routeTo('collection');app.openCardDetail(app.state.items[0],true);});
  await expect(page.locator('.exact-sold-value > strong')).toHaveText('$110.00');
  await expect(page.locator('#positionChart')).toBeVisible();
  expect(reads).toBe(0);
});

test('verified provider corrections can withdraw a saved slab comp without restoring a superseded fallback',async({page})=>{
 await setup(page);
 const item=gradedCopy('a');
 const lookup={clientId:item.id,name:item.name,set:item.set,number:item.number,language:item.language,variant:item.variant,finish:item.finish,edition:item.edition,promoType:item.promoType,grader:item.gradingCompany,grade:item.grade,gradeQualifier:'',currency:item.currency};
 const rows=soldRows(lookup,[100,110,120],new Date().toISOString().slice(0,10));
 const evidence={...soldPayload(lookup,rows),salesStatus:'live',retrievedAt:new Date(Date.now()-1000).toISOString()};
 const corrected={...soldPayload(lookup,[]),correctedSaleIds:rows.map(s=>s.providerSaleId),correctionsThrough:new Date().toISOString(),retrievedAt:new Date().toISOString()};
 let reads=0;
 await page.route('**/api/graded-valuation',route=>{reads++;return route.fulfill({contentType:'application/json',body:JSON.stringify(corrected)});});
 await page.evaluate(({item,evidence})=>{const app=globalThis.fixtureCopyApp;app.state.session.access_token='fixture';app.state.items=[{...item,exactSaleEvidence:evidence,gradedValuations:[{contextValidated:true,current:true,currentUntil:Date.now()+86400000,recordedAt:evidence.retrievedAt,amount:110,currency:"USD",contributingEvidenceIds:["ebay:11001"],saleEvidence:evidence}]}];app.openCardDetail(app.state.items[0],true);},{item,evidence});
 await expect(page.locator('.exact-sold-value > strong')).toHaveText('$110.00');
 await page.evaluate(async()=>{const app=globalThis.fixtureCopyApp;await app.loadSales(app.state.items[0],true);app.renderCollection();app.renderDetail();});
 await expect(page.locator('.exact-sold-value > strong')).toHaveText('Estimate unavailable');
 await expect(page.locator('#positionChart')).toHaveCount(0);
 expect(await page.evaluate(()=>globalThis.fixtureCopyApp.state.items[0].exactSaleEvidence.sales)).toEqual([]);
 await expect(page.locator('#portfolioValue')).not.toHaveText('$110.00');
 expect(reads).toBe(1);
});


test('saved slab pricing survives partial metadata enrichment during a background refresh',async({page})=>{
 await setup(page);await page.clock.install({time:new Date('2026-09-24T12:00:00Z')});
 const legacy={...gradedCopy('a'),edition:'unknown',promoType:'unknown'};
 const resolved={...legacy,edition:'unlimited',promoType:'none',externalIds:{...legacy.externalIds,pkmnprices:17262}};
 const lookup={clientId:resolved.id,name:resolved.name,set:resolved.set,number:resolved.number,language:resolved.language,variant:resolved.variant,finish:resolved.finish,edition:resolved.edition,promoType:resolved.promoType,grader:resolved.gradingCompany,grade:resolved.grade,gradeQualifier:'',currency:resolved.currency};
 const evidence={...soldPayload(lookup,soldRows(lookup,[100,110,120])),salesStatus:'live'};
 const saved={...resolved,key:portfolioPricingKey(legacy),resolvedKey:portfolioPricingKey(resolved),price:110,exactSaleEvidence:evidence};
 const view={version:4,updatedAt:'2026-09-24T12:00:00Z',checkedDay:'2026-09-24',complete:true,pricing:[saved],summaries:[{currency:'USD',total:110,knownTotal:110,missingUnits:0,history:[]}]};
 let release,salesRequests=0;
 await page.route('**/api/capabilities?surface=portfolio',async route=>{await new Promise(resolve=>{release=resolve;});await route.fulfill({contentType:'application/json',body:JSON.stringify({view})});});
 await page.route(soldEvidenceRequest,route=>{salesRequests++;return route.abort();});
 await page.evaluate(({legacy})=>{
  const a=globalThis.fixtureCopyApp;
  a.state.items=[legacy];
  a.refreshLivePricing().then(()=>{document.body.dataset.refreshFinished='yes';});
  a.openCardDetail(legacy,true);
 },{legacy});
 await expect.poll(()=>Boolean(release)).toBe(true);
 await expect(page.locator('.exact-sold-value > strong')).toHaveText('Loading price…');
 await page.evaluate(()=>{const a=globalThis.fixtureCopyApp;a.state.items=a.state.items.map(item=>({...item,externalIds:{...item.externalIds,pkmnprices:'17262'}}));});
 release();
 await expect(page.locator('body')).toHaveAttribute('data-refresh-finished','yes');
 await expect(page.locator('.exact-sold-value > strong')).toHaveText('$110.00');
 await expect(page.locator('#detailTitle')).toContainText('Unlimited');
 await expect(page.locator('#positionChart')).toBeVisible();
 await page.evaluate(()=>globalThis.fixtureCopyApp.renderDetail());
 await expect(page.locator('.exact-sold-value > strong')).toHaveText('$110.00');
 expect(salesRequests).toBe(0);
});

test("slab history switches from weekly sale medians to daily prices without refetching or losing the sale table", async ({page, browserName}) => {
  await setup(page);
  const day = 86400000;
  const today = Math.floor(Date.now() / day) * day;
  const firstMonday = today - (65 + (new Date(today - 65 * day).getUTCDay() + 6) % 7) * day;
  const offsets = [0, 0, 0, 1, 2, 7, 8, 14, 15, 56, 57, 58, 61, 62];
  let reads = 0;
  await page.route(soldEvidenceRequest, route => {
    reads++;
    const lookup = JSON.parse(new URL(route.request().url()).searchParams.get("lookup"));
    const sales = soldRows(lookup, offsets.map(n => n === 0 ? 100 : n < 56 ? 200 : 300));
    for (const [i, sale] of sales.entries()) sale.soldAt = new Date(firstMonday + offsets[i] * day).toISOString().slice(0, 10);
    return route.fulfill({json: {...soldPayload(lookup, sales), retrievedAt: new Date().toISOString()}});
  });
  await page.evaluate(item => {
    const app = globalThis.fixtureCopyApp;
    app.state.session = { user: {id: "11111111-1111-4111-8111-111111111111"}, access_token: "fixture" };
    app.state.items = [item];
    document.body.classList.add("authenticated");
    document.querySelector("#authGate").hidden = true;
    document.querySelector("#appShell").removeAttribute("aria-hidden");
    app.openCardDetail(item, true);
  }, gradedCopy("a"));
  const chart = page.locator("#cardPriceHistory");
  await expect(chart.locator(".history-coverage")).toContainText("Weekly median · 14 recorded sales");
  await expect.poll(() => page.evaluate(() => globalThis.fixtureCopyApp.chartInstance?.data.datasets[0].label)).toBe("Weekly median");
  const weekly = await page.evaluate(() => {
    const c = globalThis.fixtureCopyApp.chartInstance, ds = c.data.datasets[0];
    return { values: ds.data.map(p => p.y), segments: c.getDatasetMeta(0).dataset.segments.map(s => [s.start, s.end]),
      interpolation: ds.cubicInterpolationMode, radius: ds.pointRadius,
      tooltip: c.options.plugins.tooltip.callbacks.label({raw: ds.data[0], parsed: ds.data[0]}) };
  });
  expect(weekly.values).toEqual([100, 200, 200, null, 300]);
  expect(weekly.segments).toEqual([[0, 2], [4, 4]]);
  expect(weekly.interpolation).toBe("monotone");
  expect(weekly.radius).toEqual([0, 0, 0, 0, 2.5]);
  expect(weekly.tooltip[1]).toBe("Weekly median · 5 sales");
  await expect(chart.locator(".history-interval-key")).toHaveText("41 days between recorded sales");
  await chart.locator("canvas").evaluate(el => el.scrollIntoView({block: "center"}));
  // Check the actual stroke at three positions independent of rasterization.
  // Also sample Chromium pixels and retain a WebKit render for visual review.
  await expect.poll(() => page.evaluate(checkPixels => {
    const c = globalThis.fixtureCopyApp.chartInstance;
    const p = c.getDatasetMeta(0).data, scale = c.currentDevicePixelRatio;
    const samples = [0.25, 0.5, 0.75].map(t => [
      scale * (p[2].x + t * (p[4].x - p[2].x)),
      scale * (p[2].y + t * (p[4].y - p[2].y)),
    ]);
    const ctx = c.ctx, stroke = ctx.stroke;
    let connected = false;
    ctx.stroke = function (...args) {
      if (this.globalAlpha > 0.4 && this.globalAlpha < 0.8 && this.lineWidth > 1 &&
          samples.every(([x, y]) => this.isPointInStroke(x, y))) connected = true;
      return stroke.apply(this, args);
    };
    try { c.draw(); } finally { delete ctx.stroke; }
    return connected && (!checkPixels || samples.every(([x, y]) => {
      const pixels = ctx.getImageData(Math.round(x) - 2, Math.round(y) - 2, 5, 5).data;
      return pixels.some((r, i) => i % 4 === 0 && pixels[i + 1] > r + 18 && pixels[i + 3] > 85);
    }));
  }, browserName === "chromium")).toBe(true);
  if (browserName === "webkit") {
    await test.info().attach("weekly-history", {
      body: await chart.locator("canvas").screenshot({ path: test.info().outputPath("weekly-history.png") }),
      contentType: "image/png",
    });
  }
  await chart.locator(".history-values > summary").click();
  await expect(chart.locator("tbody tr")).toHaveCount(14);
  await chart.locator('#cardHistoryRange [data-range="1m"]').click();
  await expect.poll(() => page.evaluate(() => globalThis.fixtureCopyApp.chartInstance?.data.datasets[0].label)).toBe("Daily median");
  await expect(chart.locator("tbody tr")).toHaveCount(5);
  await expect(chart.locator(".history-interval-key")).toHaveCount(0);
  expect(reads).toBe(1);
});

test('saved slabs of one printing keep standard, Pristine and unknown labels separate', async ({page}) => {
  await setup(page);
  await page.clock.install({time:new Date('2026-09-24T12:00:00Z')});
  const requests = [];
  await page.route(soldEvidenceRequest, route => {
    const lookup = JSON.parse(new URL(route.request().url()).searchParams.get('lookup'));
    requests.push([lookup.grader, lookup.grade, lookup.gradeQualifier]);
    const price = lookup.gradeQualifier === 'Pristine' ? 400 : 150;
    const rows = soldRows(lookup,[price,price,price]).map(row => ({...row, title:'Pikachu Violet 025/100 CGC 10'}));
    return route.fulfill({json:soldPayload(lookup,rows)});
  });
  const copies = [gradedCopy('a'),gradedCopy('b'),gradedCopy('c')].map((copy,index) => ({
    ...copy, gradingCompany:'CGC', gradeQualifier:['Pristine','',null][index],
  }));
  await page.evaluate(copies => {
    const {state,renderCollection} = globalThis.fixtureCopyApp;
    state.items=copies;
    state.session.access_token='fixture';
    renderCollection();
  },copies);
  const open = index => page.evaluate(index => {
    const app = globalThis.fixtureCopyApp;
    app.openCardDetail(app.state.items[index],true);
  }, index);
  await open(0);
  await expect(page.locator('.exact-sold-value > strong')).toHaveText('$400.00');
  const soldSearch = page.locator('.exact-sold-value .inline-source-link');
  await expect(soldSearch).toHaveAttribute('href', /CGC\+10\+Pristine&/);
  await open(1);
  await expect(page.locator('.exact-sold-value > strong')).toHaveText('$150.00');
  await expect(page.locator('#detailTitle')).not.toContainText('Pristine');
  await expect(soldSearch).toHaveAttribute('href', /CGC\+10&/);
  expect(requests).toEqual([['CGC','10','Pristine'],['CGC','10','']]);
  await open(2);
  await expect(soldSearch).toHaveCount(0);
  await expect(page.locator('.exact-sold-value')).toContainText(/Confirm|Label unknown/i);
  await expect(page.locator('.exact-sold-value')).not.toContainText(/\$(400|150)/);
  await expect(page.locator('#positionChart')).toHaveCount(0);
  await expect(page.locator('#marketProofDetails a')).toHaveCount(0);
  expect(requests).toHaveLength(2);
});

test("legacy slabs render the last validated price before refresh and keep it through an outage", async ({ page }) => {
  await setup(page);
  await page.clock.install({time: new Date("2026-09-26T12:00:00Z")});
  const copy = { ...gradedCopy("a"), identityStatus: "needs_review", promoType: "unknown" };
  const original = { ...copy, gradeQualifier: null, legacyGradeLabel: true };
  const resolved = { ...copy, identityStatus: "exact", promoType: "none" };
  const lookup = { ...resolved, clientId: copy.id, grader: copy.gradingCompany };
  const evidence = soldPayload(lookup, soldRows(lookup,[100,110,120]));
  const latest = {...evidence.sales[1], transactionKey: "ebay:11001"};
  const saved = { uid: copy.uid, key: portfolioPricingKey(copy), resolvedKey: portfolioPricingKey(resolved),
    finish: resolved.finish, edition: resolved.edition, promoType: "none", identityStatus: "exact",
    gradeQualifier: "", price: 110, checkedAt: evidence.retrievedAt, pricingStatus: "live",
    exactSaleEvidence: evidence, soldValuation: { evidence: [latest], contributingEvidenceIds: [latest.transactionKey] } };
  const view = compactPortfolioView({version:5, inventoryRevision:9, updatedAt: evidence.retrievedAt, pricing: [saved],
    summaries: [{ currency: "USD", total: 110, knownTotal: 110, missingUnits: 0, history: [] }]});
  let release;
  await page.route("**/api/capabilities?surface=portfolio", async route => {
    await new Promise(resolve => {release = resolve;});
    await route.fulfill({status:503, json:{}});
  });
  let previewReads = 0, recoveries = 0;
  await page.route("**/api/capabilities?surface=portfolio&display=summary", route => {
    recoveries++;
    return route.fulfill({status:503,json:{}});
  });
  await page.route("https://mica-copy-test.supabase.co/rest/v1/portfolio_views?*", route => {
    previewReads++;
    return route.fulfill({json:[{user_id:ownerId, inventory_revision:9, preview:view}]});
  });
  const restored = await page.evaluate(async original => {
    const a = globalThis.fixtureCopyApp;
    a.state.items = [original];
    a.state.session.access_token = "fixture";
    await a.loadSavedPortfolio(a.state.session.user.id, a.sessionLoadVersion);
    const immediate = a.hasSavedInventoryPrices([original]);
    window.fixtureRefresh = a.refreshLivePricing();
    return { immediate, label: a.state.items[0].gradeQualifier, checkedAt: a.state.items[0].checkedAt };
  }, original);
  expect({previewReads, recoveries}).toEqual({previewReads:1, recoveries:0});
  expect(restored).toEqual({immediate:true, label:"", checkedAt:evidence.retrievedAt});
  await expect.poll(()=>Boolean(release)).toBe(true);
  const row = page.locator("#cardLedger .ledger-row").first();
  await expect(row).toContainText("$110.00");
  await expect(row).not.toContainText("Price unavailable");
  release();
  await page.evaluate(()=>window.fixtureRefresh);
  await expect(row).toContainText("$110.00");
  await page.evaluate(({original,view})=>{
    const a=globalThis.fixtureCopyApp;
    a.state.items=[{...original,legacyGradeLabel:false}];
    a.restorePortfolioPricing(view);
    a.renderCollection();
  },{original,view});
  await expect(row).not.toContainText("$110.00");
  await expect(row).toContainText("Label unknown");
});

test("watched slabs keep exact label prices across reload, refresh only expired rows and survive failure", async ({page})=>{
  await setup(page);
  await page.clock.install({time:new Date("2026-09-24T12:00:00Z")});
  const calls = [];
  let release;
  await page.route(soldEvidenceRequest, async route => {
    const params = new URL(route.request().url()).searchParams;
    const lookup = JSON.parse(params.get("lookup"));
    calls.push([lookup.grader,lookup.grade,lookup.gradeQualifier,params.get("phase")]);
    if (calls.length > 2) {
      await new Promise(resolve => {release = resolve;});
      return route.fulfill({status:503,json:{}});
    }
    const price = lookup.gradeQualifier ? 410 : 160;
    const sales = soldRows(lookup,[price,price,price]).map(row => ({...row, title:"Synthetic Pikachu Violet CGC 10"}));
    return route.fulfill({json:soldPayload(lookup,sales)});
  });
  const watches = ["a","b","c"].map((key,index) => {
    const {uid, ...item} = gradedCopy(key);
    return {...item, watchlistId:uid, currentPrice:null, targetPrice:null, startingMarketPrice:null,
      gradingCompany:"CGC", gradeQualifier:["Pristine","",null][index],notes:"private watch note"};
  });
  await page.evaluate(async watches => {
    const a=globalThis.fixtureCopyApp;
    a.state.session.access_token="fixture";
    a.state.watchlist=watches;
    a.state.ledgerView="watchlist";
    a.renderCollection();
    await a.refreshWatchlistPricing();
  },watches);
  const row = index => page.locator('[data-watch-id="'+watches[index].watchlistId+'"]');
  await expect(row(0).locator(".row-value")).toHaveText("$410.00");
  await expect(row(1).locator(".row-value")).toHaveText("$160.00");
  await expect(row(2)).toContainText("Confirm slab label");
  await expect(row(2)).not.toContainText(/\$[14]/);
  await expect(row(0).locator(".micro-tag")).toHaveText("CGC 10 Pristine");
  expect(await row(0).locator(".micro-tag").evaluate(el => el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1)).toBe(true);
  expect(calls.sort()).toEqual([["CGC","10","","quote"],["CGC","10","Pristine","quote"]]);
  const fresh = await page.evaluate(async ({watches, ownerId})=>{
    const a=globalThis.fixtureCopyApp;
    const saved = localStorage.getItem("mica:watch-prices:"+ownerId);
    const other = a.restoreWatchedSales(watches,"another-owner");
    a.state.watchlist = a.restoreWatchedSales(watches,ownerId);
    const prices = a.state.watchlist.map(item=>item.currentPrice);
    await a.refreshWatchlistPricing();
    return {prices, other:other.map(w=>w.currentPrice), privateNote:saved?.includes("private watch note")};
  },{watches,ownerId});
  expect(fresh).toEqual({prices:[410,160,null],other:[null,null,null],privateNote:false});
  expect(calls).toHaveLength(2);
  await page.evaluate(()=>{
    const a=globalThis.fixtureCopyApp;
    a.state.watchlist[0].exactSaleEvidence.retrievedAt = "2026-09-23T12:00:00Z";
    window.startWatchRefresh();
  });
  await expect.poll(()=>Boolean(release)).toBe(true);
  await expect(row(0)).toContainText("$410.00");
  release();
  await expect.poll(() => page.evaluate(() => window.watchRefreshState)).toBe("done");
  expect(calls.slice(2)).toEqual([["CGC","10","Pristine","quote"]]);
  await expect(row(0)).toContainText("$410.00");
  await expect(row(0)).toContainText("Last saved price");
  await expect(row(1)).toContainText("$160.00");
});

test("watched slab completes an expired archive check without a tap and reuses the verified population lookup", async ({ page }) => {
  await setup(page);
  await page.clock.install({time:new Date("2026-09-24T12:00:00Z")});
  const {uid, ...card} = gradedCopy("a");
  const watch = { ...card, watchlistId: uid, currentPrice: null, targetPrice: null };
  const calls = [], populations = [];
  let release;
  await page.route("**/api/sales?*", async route => {
    const params = new URL(route.request().url()).searchParams;
    const lookup = JSON.parse(params.get("lookup"));
    if (params.get("phase") === "population") {
      populations.push(lookup);
      return route.fulfill({json:{population:{selectedCount:137,grades:[{label:"10",count:137}]}}});
    }
    calls.push(params.get("phase"));
    const early = params.get("phase") === "quote";
    const payload = soldPayload(lookup, soldRows(lookup, early ? [110,110,110] : [190,190,190]), early);
    payload.validatedContext.providerCardId = 17262;
    if (early) payload.retrievedAt = "2026-09-23T12:00:00Z";
    else if (calls.length === 2) await new Promise(resolve => { release = resolve; });
    return route.fulfill({json:payload});
  });
  await page.evaluate(watch => {
    const a = globalThis.fixtureCopyApp;
    a.state.session.access_token = "fixture";
    a.state.watchlist = [watch];
    a.state.ledgerView = "watchlist";
    window.startWatchRefresh();
  }, watch);
  const row = page.locator('[data-watch-id="' + uid + '"]');
  await expect.poll(() => Boolean(release)).toBe(true);
  await expect(row.locator(".row-value")).toHaveText("$110.00");
  release();
  await expect.poll(() => page.evaluate(() => window.watchRefreshState)).toBe("done");
  await expect(row.locator(".row-value")).toHaveText("$190.00");
  const restored = await page.evaluate(({watch,ownerId}) => {
    const a = globalThis.fixtureCopyApp;
    const conflict = {...watch, externalIds: {pkmnprices: 73642}};
    return a.restoreWatchedSales([watch, conflict], ownerId).map(item => item.currentPrice);
  }, {watch,ownerId});
  expect(restored).toEqual([190,null]);
  await row.click();
  await expect(page.locator("#detailContent")).toContainText("137");
  await page.evaluate(() => {
    const a = globalThis.fixtureCopyApp;
    a.state.detailCard.externalIds = {pkmnprices: 17262, tcgplayer: 246723};
    a.renderDetail();
  });
  await expect(page.locator("#detailContent")).toContainText("137");
  expect(populations.map(row => String(row.pkmnpricesId))).toEqual(["17262"]);
  expect(calls).toEqual(["quote",null]);
});

test("opening a watch while its price is loading shares the exact lookup", async ({page}) => {
  await setup(page);
  const {uid, ...card} = gradedCopy("a");
  let reads = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(soldEvidenceRequest, async route => {
    reads++;
    const lookup = JSON.parse(new URL(route.request().url()).searchParams.get("lookup"));
    await gate;
    const payload = soldPayload(lookup, soldRows(lookup, [100,110,120]));
    await route.fulfill({json:{...payload, retrievedAt:new Date().toISOString()}});
  });
  await page.evaluate(watch => {
    const a = globalThis.fixtureCopyApp;
    a.state.session.access_token = "fixture";
    a.state.watchlist = [watch];
    a.state.ledgerView = "watchlist";
    window.startWatchRefresh();
  }, {...card,watchlistId:uid,currentPrice:null});
  await expect.poll(() => reads).toBe(1);
  await page.locator('[data-watch-id="' + uid + '"]').click();
  await expect(page.locator("#detailTitle")).toContainText("PSA 10");
  release();
  await expect.poll(() => page.evaluate(() => window.watchRefreshState)).toBe("done");
  await expect(page.locator(".exact-sold-value")).toContainText("$110.00");
  expect(await page.evaluate(() => globalThis.fixtureCopyApp.state.watchlist[0].currentPrice)).toBe(110);
  expect(reads).toBe(1);
});

test("watched raw prices stay in the correct printing and are retained across a failed next-day check", async ({page})=>{
  await setup(page);
  await page.clock.install({time:new Date("2026-09-24T12:00:00Z")});
  const {uid,...base}=gradedCopy("a");
  const watch={...base, watchlistId:uid, cardState:"raw", condition:"Near Mint", rawCondition:"near_mint", gradingCompany:"", grade:"", gradeQualifier:"",
    currentPrice:null, targetPrice:null, startingMarketPrice:null};
  let calls=0;
  await page.route("**/api/cards?lookups=*",route=>{
    calls++;
    const quote={provider:"tcgplayer",currency:"USD",finish:"holofoil",priceType:"market",amount:32,
      condition:"Near Mint",retrievedAt:"2026-09-24T11:59:00Z",observedAt:"2026-09-24"};
    return route.fulfill({json:{cards:calls===1?[{providerCardId:watch.id,quotes:[quote]}]:[]}});
  });
  const prices = await page.evaluate(async ({watch,ownerId})=>{
    const a=globalThis.fixtureCopyApp;
    a.state.session.access_token="fixture";
    a.state.watchlist=[watch];
    a.state.ledgerView="watchlist";
    await a.refreshWatchlistPricing();
    const result=a.restoreWatchedSales([watch,{...watch,finish:"reverse_holofoil",variant:"Reverse Holofoil"},{...watch,condition:"Damaged",rawCondition:"damaged"}],ownerId);
    a.state.watchlist = result.slice(0,1);
    await a.refreshWatchlistPricing();
    return result.map(w=>w.currentPrice);
  },{watch,ownerId});
  expect(prices).toEqual([32,null,null]);
  expect(calls).toBe(1);
  await page.clock.fastForward(86_400_000);
  await page.evaluate(()=>globalThis.fixtureCopyApp.refreshWatchlistPricing());
  await expect(page.locator(".watch-row")).toContainText("$32.00");
  await expect(page.locator(".watch-row")).toContainText("Last saved price");
  expect(calls).toBe(2);
});

test("slab history drains multiple archive batches behind the quote and stops on a repeat", async ({ page }) => {
  await setup(page);
  const requests = [];
  let releaseArchive;
  const pending = new Promise(resolve => { releaseArchive = resolve; });
  await page.route(soldEvidenceRequest, async route => {
    const params = new URL(route.request().url()).searchParams;
    const lookup = JSON.parse(params.get("lookup"));
    requests.push(params.get("phase"));
    const pass = requests.length;
    if (pass === 2) await pending;
    const size = Math.min(pass + 1, 5);
    const rows = soldRows(lookup, [90, 110, 100, 115, 99].slice(0, size), new Date().toISOString().slice(0,10));
    await route.fulfill({ json: { ...soldPayload(lookup, rows, true), receivedCount:size,
      historyScope:"archive", retrievedAt: new Date().toISOString() } });
  });
  await page.evaluate(item => {
    const app = globalThis.fixtureCopyApp;
    app.state.session.access_token = "fixture";
    app.state.items = [item];
    app.openCardDetail(item, true);
  }, gradedCopy("a"));
  try {
    await expect(page.locator(".exact-sold-value > strong")).toHaveText("$110.00");
    await expect(page.locator("#cardPriceHistory .history-coverage")).toContainText("2 recorded sales");
  } finally { releaseArchive(); }
  await expect(page.locator("#cardPriceHistory .history-coverage")).toContainText("5 recorded sales");
  await expect.poll(() => requests.length).toBe(5);
  await expect.poll(() => page.evaluate(() => globalThis.fixtureCopyApp.state.detailSales.salesStatus)).toBe("live");
  expect(requests).toEqual(["quote", null, null, null, null]);
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("$110.00");
  await expect(page.locator("#cardPriceHistory tbody tr")).toHaveCount(5);
});

test("visible saved and watched slabs share one archive read and keep their own label trends", async ({page}) => {
  await setup(page);
  let reads = 0;
  const today = Date.now();
  const sales = ["a", "b", "c", "d"].map((seed,i) => ({
    id:seed.repeat(87)+":1", mint:seed.repeat(44), venue:"collectorcrypt", currency:"USDC", usdRate:1,
    micros:[10,15,25,20][i] * 1000000, saleType:"purchase", name:"Pikachu", set:"Synthetic Violet",
    number:"025", grader:"CGC", grade:"10", qualifier:i<2?"pristine":"", finish:"holofoil", edition:"unlimited",
    language:"en", year:2024, special:"", soldAt:new Date(today-((i%2)+1)*86400000).toISOString().replace(/\.\d+Z$/, "Z"),
  }));
  await page.route("**/api/market-sales?keys=*", route => {
    const keys = new URL(route.request().url()).searchParams.get("keys").split(",");
    if (keys.includes("en.25.cgc.10")) reads++;
    const get = key => key === "en.25.cgc.10" ? sales : [];
    return route.fulfill({ json:keys.length===1 ? { sales:get(keys[0]) } :
      { buckets:Object.fromEntries(keys.map(key=>[key,get(key)])) } });
  });
  await page.evaluate(() => {
    const { state, renderCollection } = globalThis.fixtureCopyApp;
    state.items=state.items.map((item,i) => ({...item,gradingCompany:"CGC",gradeQualifier:["Pristine","",null][i]}));
    renderCollection();
  });
  await expect(page.locator('#cardLedger .card-preview-trend.down')).toHaveCount(1);
  await expect(page.locator('#cardLedger .card-preview-trend.up')).toHaveCount(1);
  await expect(page.locator('#cardLedger .card-preview-trend.empty')).toHaveCount(1);
  const receipts = page.locator("#cardLedger .market-latest");
  await expect(receipts).toHaveCount(2);
  await expect(page.locator(`[data-id="${copyIds.a}"] .market-latest strong`)).toHaveText("≈ $10.00");
  await expect(page.locator(`[data-id="${copyIds.b}"] .market-latest strong`)).toHaveText("≈ $25.00");
  await expect(page.locator(`[data-id="${copyIds.a}"] .price-cell`)).toBeHidden();
  await expect(page.locator(`[data-id="${copyIds.c}"] .price-cell`)).toBeVisible();
  const stored = await page.evaluate(id => localStorage.getItem("mica:market-previews:" + id), ownerId);
  expect(JSON.parse(stored)).toHaveLength(2);
  expect(stored).not.toMatch(/certificationNumber|costBasis|purchaseDate|targetPrice|watchlistId|11111111-1111/);
  await page.evaluate(() => {
    const { state,renderCollection } = globalThis.fixtureCopyApp;
    state.watchlist=state.items.map(item=>({...item,watchlistId:item.uid,currentPrice:null, targetPrice:null}));
    state.ledgerView="watchlist";
    renderCollection();
  });
  await expect(page.locator('#cardLedger .watch-row .card-preview-trend.down')).toHaveCount(1);
  await expect(page.locator('#cardLedger .watch-row .card-preview-trend.up')).toHaveCount(1);
  await expect(receipts).toHaveCount(2);
  await expect(page.locator(`[data-watch-id="${copyIds.a}"]`)).toHaveAccessibleName(/Pristine.*Collector Crypt.*Last sale.*10\.00/);
  await expect(page.locator(`[data-watch-id="${copyIds.c}"]`)).toHaveAccessibleName(/Confirm slab label/);
  // A verified existing value wins as soon as the primary source resolves.
  await page.evaluate(() => {
    const { state, renderCollection } = globalThis.fixtureCopyApp;
    state.watchlist[0].currentPrice = 42;
    renderCollection();
  });
  await expect(receipts).toHaveCount(1);
  await expect(page.locator(`[data-watch-id="${copyIds.a}"] .holding-amount`)).toHaveText("$42.00");
  expect(reads).toBe(1);

  // A cold page can display the last receipt even if the archive times out.
  const reload = async (unavailable) => {
    await setup(page);
    await page.route("**/api/market-sales?keys=*", route => route.fulfill(
      unavailable ? {status:503} : {json:{sales:[]}}));
    const response = page.waitForResponse(r => r.url().includes("market-sales?keys=en.25.cgc.10"));
    await page.evaluate(() => {
      const { state, renderCollection } = globalThis.fixtureCopyApp;
      state.items = state.items.map((item, i) => ({...item, gradingCompany:"CGC", gradeQualifier:["Pristine","",null][i]}));
      renderCollection();
    });
    await response;
  };
  await reload(true);
  await expect(receipts).toHaveCount(2);
  await page.evaluate(() => {
    const { state, renderCollection } = globalThis.fixtureCopyApp;
    state.session = {user:{id:"different-owner"}};
    renderCollection();
  });
  await expect(receipts).toHaveCount(0);
  await reload(false);
  await expect(receipts).toHaveCount(0);
  await expect.poll(() => page.evaluate(id => localStorage.getItem("mica:market-previews:" + id), ownerId)).toBe("[]");
});

function previewSlab(copy, ageHours = 1) {
  const lookup = { clientId: copy.id, name: copy.name, number: copy.number, set: copy.set, language: copy.language,
    variant: copy.variant, finish: copy.finish, edition: copy.edition, promoType: copy.promoType,
    grader: copy.gradingCompany, grade: copy.grade, gradeQualifier: copy.gradeQualifier, currency: copy.currency };
  const rows = soldRows(lookup,Array.from({length:36},(_,i)=>i===1 ? 885 : 830 + i),new Date().toISOString().slice(0,10));
  if (copy.edition === "first_edition") rows.forEach(row => {row.printing = "1st Edition Holofoil";});
  const latest = {...rows[1], transactionKey: "ebay:11001"};
  const checkedAt = new Date(Date.now() - ageHours * 3600000).toISOString();
  const evidence = {...soldPayload(lookup,rows), retrievedAt: checkedAt,salesStatus:"live"};
  const full = {uid:copy.uid, key:portfolioPricingKey(copy), resolvedKey:portfolioPricingKey(copy), price:885,
    finish: copy.finish, edition:copy.edition, promoType:copy.promoType, identityStatus:"exact",
    gradeQualifier:copy.gradeQualifier, pricingStatus:"live", checkedAt, exactSaleEvidence:evidence,
    soldValuation:{evidence:[latest],contributingEvidenceIds:[latest.transactionKey]}};
  const view = { version:5, inventoryRevision:3, updatedAt:checkedAt, pricing:[full],
    summaries:[{currency:"USD",total:885,knownTotal:885,missingUnits:0,history:[]}] };
  return {copy, full, view, compact: compactPortfolioView(view)};
}

async function openPreviewSlab(page, {copy,compact}) {
  await page.evaluate(({copy,compact}) => {
    const a = globalThis.fixtureCopyApp;
    a.state.session.access_token = "fixture";
    a.state.items = [copy];
    a.state.portfolioView = compact;
    a.restorePortfolioPricing(compact);
    a.openCardDetail(a.state.items[0], true);
  },{copy,compact});
}

test("a missing cover uses the matching portfolio artwork without changing the saved card", async ({ page }) => {
  await setup(page);
  const icon = "./icons/icon.svg";
  const art = "https://images.pkmnprices.com/mica-test/25.webp";
  const { copy, compact } = previewSlab({ ...gradedCopy("a"), image: icon, thumb: icon });
  const { uid, name, set, number } = copy;
  const holding = { uid, name, set, number, thumb: art, currency: "USD", quantity: 1, total: 885 };
  await page.route(art, route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="280"><rect width="200" height="280" fill="green"/></svg>',
  }));
  const render = (change = {}, cover = {}, snapshot = compact) =>
    page.evaluate(({ item, view }) => {
      const a = globalThis.fixtureCopyApp;
      a.state.items = [item];
      a.state.portfolioView = view;
      a.renderCollection();
      return document.querySelector(".ledger-row .card-thumb").getAttribute("src");
    }, { item: { ...copy, ...change }, view: { ...snapshot,
      dashboard: { nativePerformance: [], holdings: [{ ...holding, ...cover }] } } });
  expect(await render({ grade: "8" })).toBe(icon);
  expect(await render({ edition: "first_edition" })).toBe(icon);
  expect(await render({}, { uid: copyIds.b })).toBe(icon);
  expect(await render({}, { number: "099/100" })).toBe(icon);
  expect(await render({}, { thumb: "https://example.test/private.webp" })).toBe(icon);
  expect(await render({}, {}, { displayPricing: [] })).toBe(icon);
  const ownImage = "https://assets.tcgdex.net/en/test/25/high.webp";
  await page.route(ownImage, route => route.fulfill({ path: "icons/icon.svg" }));
  expect(await render({ image: ownImage })).toBe(ownImage);
  expect(await render()).toBe(art);
  await page.locator(".ledger-row [data-open-position]").click();
  await expect(page.locator(".detail-image img")).toHaveAttribute("src", art);
  await expect(page.locator("#inspectArtwork")).toBeVisible();
  expect(await page.evaluate(() => {
    const { image, thumb } = globalThis.fixtureCopyApp.state.items[0];
    return [image, thumb];
  })).toEqual([icon, icon]);
});

test("saved quote expands to every slab sale, survives offline reopen and never crosses a label or owner",async({page})=>{
  await setup(page);
  const fixture = previewSlab({...gradedCopy("a"),grade:"9"});
  let online = true, positionReads = 0, paid = 0;
  await page.route("https://mica-copy-test.supabase.co/rest/v1/portfolio_views?*",route=>{
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("user_id")).toBe("eq."+ownerId);
    expect(query.get("select")).toContain("pricing:view->pricing->0");
    positionReads++;
    return online ? route.fulfill({json:[{user_id:ownerId,inventory_revision:3,revision:3,pricing:fixture.full}]})
      : route.fulfill({status:503,json:{}});
  });
  await page.route("**/api/capabilities?surface=portfolio", route=>route.fulfill({status:503,json:{}}));
  page.on("request",req=>{const u=new URL(req.url());if(soldEvidenceRequest(u)||u.pathname==="/api/cards")paid++;});
  await openPreviewSlab(page,fixture);
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("$885.00");
  await expect(page.locator(".sale-comps summary").first()).toHaveText("Comps (36)");
  await expect(page.locator("#positionChart")).toBeVisible();
  await expect(page.locator(".detail-chart")).toContainText("36 recorded sales");
  online = false;
  await openPreviewSlab(page,fixture);
  await expect.poll(()=>positionReads).toBe(2);
  await expect(page.locator(".sale-comps summary").first()).toHaveText("Comps (36)");
  await expect(page.locator("#positionChart")).toBeVisible();
  const other = previewSlab({...fixture.copy,gradeQualifier:"OC"});
  await openPreviewSlab(page,other);
  await expect(page.locator("#retrySavedHistory")).toBeVisible();
  await expect(page.locator(".sale-comps")).toHaveCount(0);
  await page.evaluate(()=>globalThis.fixtureCopyApp.state.session.user.id="22222222-2222-4222-8222-222222222222");
  await page.unroute("https://mica-copy-test.supabase.co/rest/v1/portfolio_views?*");
  await openPreviewSlab(page,fixture);
  await expect(page.locator("#retrySavedHistory")).toBeVisible();
  await expect(page.locator("#positionChart")).toHaveCount(0);
  await expect(page.locator(".exact-sold-value")).not.toContainText("1 matching sale");
  await page.route("**/api/capabilities?surface=portfolio",route=>route.fulfill({json:{view:fixture.view}}));
  await page.locator("#retrySavedHistory").click();
  await expect(page.locator(".detail-chart")).toContainText("36 recorded sales");
  expect(paid).toBe(0);
});

test("a newer single-sale refresh keeps all saved days without reviving a withdrawn transaction",async({page})=>{
  await setup(page);
  const fixture = previewSlab({...gradedCopy("a"),grade:"9"},25);
  const prior = fixture.full.exactSaleEvidence;
  let salesReads = 0;
  await page.route("**/api/capabilities?surface=portfolio",route=>route.fulfill({json:{view:fixture.view}}));
  await page.route(soldEvidenceRequest,route=>{
    salesReads++;
    return route.fulfill({json:{...prior,retrievedAt:new Date().toISOString(),sales:[{...prior.sales[1],amount:930}],
      correctedSaleIds:[prior.sales[5].providerSaleId],correctionsThrough:new Date().toISOString(),historyScope:"archive"}});
  });
  await openPreviewSlab(page,fixture);
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("$930.00");
  await expect(page.locator(".sale-comps summary").first()).toHaveText("Comps (35)");
  await expect(page.locator("#positionChart")).toBeVisible();
  const ids=await page.evaluate(()=>globalThis.fixtureCopyApp.state.items[0].exactSaleEvidence.sales.map(s=>s.providerSaleId));
  expect(new Set(ids).size).toBe(35);
  expect(ids).not.toContain(prior.sales[5].providerSaleId);
  expect(salesReads).toBe(1);
});


async function openLegacyWatch(page,watch,copies,compact=null) {
  await page.evaluate(({watch,copies,compact})=>{
    const a=globalThis.fixtureCopyApp;
    a.state.items=copies;
    a.state.session.access_token="fixture";
    a.state.portfolioView=compact;
    if (compact) a.restorePortfolioPricing(compact);
    a.state.watchlist=a.restoreWatchedSales([watch],a.state.session.user.id);
    a.state.ledgerView="watchlist";
    a.routeTo("collection");
    a.renderCollection();
  },{watch,copies,compact});
  await page.locator(".watch-row").first().click();
}

test("legacy watch shows one labeled version for approval, preserves the alert and reopens exact history",async({page})=>{
  await setup(page);
  const {copy,full,compact}=previewSlab({...gradedCopy("a"),gradingCompany:"CGC",grade:"8.5",edition:"first_edition"});
  const {uid, ...base}=copy;
  const watch={...base,watchlistId:copyIds.b, variantId:null, collectibleId:null,cardId:null,legacyGradeLabel:true,
    edition:"unknown",promoType:"unknown",identityStatus:"needs_review",gradeQualifier:null, targetPrice:160,currentPrice:null};
  let failed=true, paid=0, row={id:watch.watchlistId,card_state:"graded",grader:"CGC",grade:8.5,currency:"USD",target_price:160,notes:"retained",
    identity_snapshot:{name:watch.name,variant:watch.variant,providerCardId:watch.id}, updated_at:watch.updatedAt};
  await page.route("https://mica-copy-test.supabase.co/rest/v1/card_watchlist?*",route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==="PATCH"){
      expect(url.searchParams.get("id")).toBe("eq."+watch.watchlistId);
      expect(url.searchParams.get("updated_at")).toBe("eq."+watch.updatedAt);
      if(failed)return route.fulfill({status:503,json:{}});
      row={...row,...req.postDataJSON()};
    }
    return route.fulfill({json:row});
  });
  page.on("request",req=>{
    const url=new URL(req.url());
    if(soldEvidenceRequest(url)||url.pathname==="/api/cards")paid++;
  });
  await openLegacyWatch(page,watch,[{...copy,...full}]);
  await expect(page.locator(".watch-resolution")).toContainText("1st Edition");
  await expect(page.locator(".watch-resolution")).toContainText("$885.00");
  await expect(page.locator("#checkExactSalesButton")).toHaveCount(0);
  await expect(page.locator(".detail-chart")).toBeHidden();
  await expect(page.locator(".watch-banner")).not.toContainText("$885.00");
  await expect(page.locator(".watch-banner")).toContainText("$160.00");
  for (const mode of ["light","dark"]) {
    const checks = await page.evaluate(mode=>{
      document.body.dataset.appearance=mode;
      function luminance(color) {
        const [r,g,b]=color.match(/\d+/g).map(Number).map(v=>v/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
        return .2126*r+.7152*g+.0722*b;
      }
      return [".watch-banner span",".watch-banner strong","#editWatchButton","#addLibraryButton","#useWatchCopy"].map(selector=>{
        const el=document.querySelector(selector);
        const style=getComputedStyle(el);
        const bg=style.backgroundColor==="rgba(0, 0, 0, 0)"?getComputedStyle(el.closest(".watch-banner")).backgroundColor:style.backgroundColor;
        const a=luminance(bg), b=luminance(style.color);
        return [selector,(Math.max(a,b)+.05)/(Math.min(a,b)+.05)];
      });
    },mode);
    for(const [selector,contrast] of checks)expect(contrast,mode+" "+selector).toBeGreaterThanOrEqual(4.5);
  }
  await page.locator("#useWatchCopy").click();
  await expect(page.locator("#watchVersionError")).toBeVisible();
  expect(row.identity_snapshot.edition).toBeUndefined();
  failed=false;
  await page.locator("#useWatchCopy").click();
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("$885.00");
  await expect(page.locator(".detail-chart")).toContainText("36 recorded sales");
  await expect(page.locator(".watch-banner")).toContainText("$160.00");
  expect(row).toMatchObject({target_price:160,notes:"retained",starting_market_price:null,
    identity_snapshot:{providerCardId:watch.id,edition:"first_edition",finish:"holofoil",promoType:"none",gradeQualifier:"",identityStatus:"exact"}});
  const saved=await page.evaluate(()=>globalThis.fixtureCopyApp.state.watchlist[0]);
  await openLegacyWatch(page,{...saved,exactSaleEvidence:null,currentPrice:null},[]);
  await expect(page.locator(".watch-resolution")).toHaveCount(0);
  await expect(page.locator("#detailTitle")).toContainText("1st Edition");
  await expect(page.locator(".detail-chart")).toContainText("36 recorded sales");
  // A second device has the same confirmed watch and the portfolio preview,
  // but no local watch cache and a different collectible ID on the owned copy.
  await page.evaluate(()=>localStorage.clear());
  let reads=0;
  await page.route("https://mica-copy-test.supabase.co/rest/v1/portfolio_views?*",route=>{
    reads++;
    return route.fulfill({json:[{user_id:ownerId,inventory_revision:3,revision:3,pricing:full}]});
  });
  await openLegacyWatch(page,{...saved,exactSaleEvidence:null,currentPrice:null},[copy],compact);
  await expect(page.locator(".detail-chart")).toContainText("36 recorded sales");
  expect(reads).toBe(1);
  expect(paid).toBe(0);
});

test("a watch with ambiguous editions never borrows a price and its manual confirmation saves the chosen printing",async({page})=>{
  await setup(page);
  const {copy,full}=previewSlab({...gradedCopy("a"),gradingCompany:"CGC",grade:"8.5"});
  const {uid, ...base}=copy;
  const watch={...base,watchlistId:copyIds.c,variantId:null,collectibleId:null,cardId:null,legacyGradeLabel:true,gradeQualifier:null,
    edition:"unknown",promoType:"unknown",identityStatus:"needs_review",targetPrice:160,currentPrice:null};
  const other=previewSlab({...copy,uid:copyIds.b,edition:"first_edition"});
  let row={id:watch.watchlistId,card_state:"graded",grader:"CGC",grade:8.5,currency:"USD",target_price:160,
    identity_snapshot:{providerCardId:watch.id},updated_at:watch.updatedAt};
  await page.route("https://mica-copy-test.supabase.co/rest/v1/card_watchlist?*",route=>{
    if(route.request().method()==="PATCH")row={...row,...route.request().postDataJSON()};
    return route.fulfill({json:row});
  });
  await openLegacyWatch(page,watch,[{...copy,...full},{...other.copy,...other.full}]);
  await expect(page.locator("#useWatchCopy")).toHaveCount(0);
  await expect(page.locator("#detailContent")).not.toContainText("$885.00");
  await page.locator("#confirmPrintingButton").click();
  await page.locator("#printingEdition").selectOption("unlimited");
  await page.locator("#printingPromo").selectOption("none");
  await page.locator("#printingQualifier").selectOption("none");
  await page.locator("#confirmPrintingForm button[type=submit]").click();
  await expect(page.locator("#confirmPrintingForm")).not.toBeVisible();
  await expect(page.locator("#detailTitle")).toContainText("Unlimited");
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("$885.00");
  expect(row).toMatchObject({target_price:160,identity_snapshot:{edition:"unlimited",gradeQualifier:"",finish:"holofoil"}});
});

test("a known slab label with no edition cannot request comps or silently use the owned edition",async({page})=>{
  await setup(page);
  const {copy,full}=previewSlab({...gradedCopy("a"),gradingCompany:"CGC",gradeQualifier:"Pristine"});
  const {uid,...base}=copy;
  const lookups=[];
  page.on("request",req=>{
    const url=new URL(req.url());
    if(url.pathname==="/api/cards" || url.pathname==="/api/sales") lookups.push(url.pathname);
  });
  await openLegacyWatch(page,{...base,watchlistId:copyIds.b,edition:"unknown",
    identityStatus:"needs_review",targetPrice:160,currentPrice:null},[{...copy,...full}]);
  await expect(page.locator("#detailTitle")).toContainText("CGC 10 Pristine");
  await expect(page.locator("#useWatchCopy")).toHaveCount(0);
  await expect(page.locator("#detailContent")).not.toContainText("$885.00");
  await page.locator("#confirmPrintingButton").click();
  await expect(page.locator("#printingEdition")).toBeVisible();
  await expect(page.locator("#printingQualifier")).toHaveValue("Pristine");
  expect(lookups).toEqual([]);
});
