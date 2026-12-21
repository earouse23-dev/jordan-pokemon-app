import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const appUrl = "/app.js?v=155";
let instrumentedApp;
test.use({ serviceWorkers: "block" });

test.beforeAll(async () => {
  const source = await readFile(
    new URL("../../app.js", import.meta.url),
    "utf8",
  );
  // Exports exist only in this intercepted test bundle, never the shipped app.
  const result = await build({
    stdin: {
      contents: `${source}\nexport { state, loadMarketBuckets, publicMarketBuckets, renderDetail, chartInstance, detailIdentityKey, detailContextKey, valuationContextForItem, previewPricingCache, previewPricingKey, loadCardPreviewPricing, openCardDetail, saveCardAddDraft, reloadPortfolio, supabase as testSupabase };`,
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
});

async function openSecondaryTools(page) {
  if (await page.locator("#detailMoreTools").isHidden()) await page.locator("#detailMoreToolsButton").click();
}

// Expanded sale reports, auction references and guide indexes now belong
// to the catalog. Exercise those controls on an actual unsaved result.
function openCatalog(page, overrides, signedIn) {
  return openDetail(page, overrides, signedIn, false);
}

async function openDetail(page, overrides = {}, signedIn = false, saved = true) {
  await page.route("**/app.js?v=155", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: instrumentedApp,
    }),
  );
  await page.route("**/app-config.js*", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: 'globalThis.__APP_CONFIG__ = {supabaseUrl:"https://mica-detail-test.supabase.co",supabasePublishableKey:"fixture-key"};',
    }),
  );
  await page.route("https://mica-detail-test.supabase.co/**", (route) =>
    route.fulfill({ contentType: "application/json", body: "[]" }),
  );
  await page.goto("/");
  await expect(page.locator("#authGate")).toBeVisible();
  // Retain the CDP-awaited import; Chromium otherwise collects it during chart initialization.
  await page.evaluate((url) => {
    globalThis.fixtureAppImport = import(url);
    return globalThis.fixtureAppImport.then((module) => { globalThis.fixtureApp = module; });
  }, appUrl);
  await page.evaluate(
    ({ overrides, signedIn, saved }) => {
      const { state, renderDetail } = globalThis.fixtureApp;
      if (signedIn) state.session = {user:{id:"fixture"},access_token:"fixture"};
      const item = {
        uid: "11111111-1111-4111-8111-111111111111",
        id: "base1-4",
        name: "Charizard",
        set: "Base Set",
        number: "4/102",
        cardState: "raw",
        status: "owned",
        condition: "Near Mint",
        variant: "Holofoil",
        finish: "holofoil",
        edition: "unlimited",
        promoType: "none",
        identityStatus: "exact",
        language: "en",
        currency: "USD",
        quantity: 1,
        price: null,
        referencePrice: 125,
        pricingStatus: "stale",
        pricingUpdatedAt: "2026-01-01",
        cost: null,
        costBasis: null,
        quotes: [],
        priceHistory: [],
        transactions: [],
        lots: [],
        tags: [],
        ...overrides,
      };
      if (!saved) {
        delete item.uid;
        // The collector has selected a condition or grade on the catalog result.
        const context = globalThis.fixtureApp.valuationContextForItem(item);
        state.detailValuationContext = context;
        state.detailPricing = { ...item,
          selectionKey:globalThis.fixtureApp.detailIdentityKey(item),
          contextKey:globalThis.fixtureApp.detailContextKey(context),
        };
      }
      state.items = saved ? [item] : [];
      state.detailId = saved ? item.uid : item.id;
      state.detailCard = item;
      state.route = "detail";
      state.detailReturnRoute = saved ? "collection" : "search";
      state.gradingReports.set(item.uid, []);
      state.organization.attachments.set(item.uid, {
        status: "ready",
        items: [],
      });
      document.body.dataset.uiTheme = "mica";
      document.body.dataset.workspace = "collector";
      document.body.dataset.softwareMode = "collector";
      document.body.classList.add("authenticated");
      document.querySelector("#authGate").hidden = true;
      document.querySelector("#appShell").removeAttribute("aria-hidden");
      document.querySelectorAll(".view").forEach((view) => {
        const active = view.id === "view-detail";
        view.hidden = !active;
        view.classList.toggle("active", active);
        view.setAttribute("aria-hidden", String(!active));
      });
      renderDetail();
    },
    { appUrl, overrides, signedIn, saved },
  );
  await expect(page.locator("#detailTitle")).toContainText(overrides.name || "Charizard");
}

async function assertFits(page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("sold stalled evidence request returns to retry with the same printing", async ({
    page,
  }) => {
    const requests = [];
    await page.route("**/api/sales?*", async (route) => {
      requests.push(
        JSON.parse(new URL(route.request().url()).searchParams.get("lookup")),
      );
      if (requests.length > 1)
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({ sales: [] }),
        });
    });
    await openCatalog(page);
    await openSecondaryTools(page);
  await page.locator('[data-detail-tool="prices"] > summary').click();
    await page.clock.install({ time: new Date("2026-09-06T12:00:00Z") });
    await page.clock.pauseAt(new Date("2026-09-07T12:00:00Z"));
    await page.locator("#marketProofDetails > summary").click();
    await expect.poll(() => requests.length).toBe(1);
    await page.clock.runFor(55_001);
    const retry = page.getByRole("button", { name: "Try sales again" });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[1]).toMatchObject({
      variant: "Holofoil",
      language: "en",
      grader: "",
    });
    await expect(page.locator("#marketProofDetails")).toHaveAttribute(
        "open",
        "",
      );
  });

test("consecutive daily prices retain their connecting trend line", async ({
  page,
}) => {
  await openCatalog(page, {
    priceHistory: [2, 1].map((days) => ({
      recordedAt: new Date(Date.now() - days * 86400000).toISOString(),
      amount: days * 10,
      provider: "tcgplayer",
      finish: "holofoil",
      currency: "USD",
      condition: "Near Mint",
    })),
  });
  await openSecondaryTools(page);
  await page.locator('[data-detail-tool="prices"] > summary').click();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { chartInstance } = await import("/app.js?v=155");
        return chartInstance
          ?.getDatasetMeta(0)
          .dataset.segments.map(({ start, end }) => ({ start, end }));
      }),
    )
    .toEqual([{ start: 0, end: 1 }]);
});

test("dated chart uses elapsed time and range-consistent values, including empty recovery", async ({
  page,
}) => {
  const now = Date.now();
  const point = (days, amount) => ({
    recordedAt: new Date(now - days * 86400000).toISOString(),
    amount,
    finish: "holofoil",
    currency: "USD",
    condition: "Near Mint",
    provider: "tcgplayer",
  });
  await openCatalog(page, {
    priceHistory: [point(60, 10), point(6, 30), point(2, 50)],
    costBasis: 5,
    transactions: [{ type: "purchase", date: new Date(now - 6 * 86400000).toISOString().slice(0, 10), currency: "USD", totalCost: 5, quantity: 1 }],
    historyStatus: "partial",
  });
  await openSecondaryTools(page);
  await page.locator('[data-detail-tool="prices"] > summary').click();
  await expect
    .poll(() =>
      page.evaluate(
        async (url) => Boolean((await import(url)).chartInstance),
        appUrl,
      ),
    )
    .toBe(true);
  await expect(page.locator("#cardPriceHistory")).toContainText(
    "History incomplete",
  );
  const plot = await page.evaluate(async (url) => {
    const { chartInstance: c } = await import(url);
    return {
      type: c.options.scales.x.type,
      datasetCount: c.data.datasets.length,
      radius: c.data.datasets[0].pointRadius,
      hoverRadius: c.data.datasets[0].pointHoverRadius,
      interpolation: c.data.datasets[0].cubicInterpolationMode,
      tension: c.data.datasets[0].tension,
      tooltipValue: c.options.plugins.tooltip.callbacks.title([{ parsed: { y: 10 } }]),
      tooltipDate: c.options.plugins.tooltip.callbacks.label({ parsed: { x: c.data.datasets[0].data[0].x } }),
      points: c.data.datasets[0].data.map((p) => p.x),
      pixels: c.getDatasetMeta(0).data.map((p) => p.x),
      segments: c
        .getDatasetMeta(0)
        .dataset.segments.map(({ start, end }) => ({ start, end })),
    };
  }, appUrl);
  expect(plot.type).toBe("linear");
  expect(plot.datasetCount).toBe(1);
  expect(plot.radius).toBe(0);
  expect(plot.hoverRadius).toBe(4);
  expect(plot.interpolation).toBeUndefined();
  expect(plot.tension).toBe(0);
  expect(plot.tooltipValue).toBe("$10.00");
  expect(plot.tooltipDate).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
  expect(plot.segments).toEqual([{ start: 0, end: 2 }]);
  await expect(page.locator("#cardPriceHistory")).toContainText(
    "The line connects available records",
  );
  expect(plot.points.every(Number.isFinite)).toBe(true);
  expect(
    (plot.pixels[1] - plot.pixels[0]) / (plot.pixels[2] - plot.pixels[1]),
  ).toBeCloseTo(54 / 4, 1);
  await page.locator(`#cardHistoryRange [data-range="${"1m"}"]`).click();
  await expect(page.locator(".history-summary")).toContainText("$40.00");
  await expect(
    page.locator('#cardHistoryRange [aria-pressed="true"]'),
  ).toBeFocused();
  await page.locator(".history-values > summary").click();
  await expect(page.locator(".history-values tbody tr")).toHaveCount(2);
  const purchaseDay = new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  }).format(now - 6 * 86400000);
  await expect(page.locator(".history-purchases li")).toHaveText(`${purchaseDay} · Bought 1 · $5.00 each`);
  await page.locator(`#cardHistoryRange [data-range="${"6m"}"]`).click();
  await expect(page.locator(".history-values tbody tr")).toHaveCount(3);
  await page.locator(`#cardHistoryRange [data-range="${"all"}"]`).click();
  await expect(page.locator("#positionChart")).toBeVisible();
  await openCatalog(page, { priceHistory: [point(800, 10), point(790, 30)], historyStatus: "live" });
  await page.locator(`#cardHistoryRange [data-range="${"1y"}"]`).click();
  await expect(page.locator("#cardPriceHistory")).toContainText("No prices in this period");
  await page.locator(`#cardHistoryRange [data-range="${"all"}"]`).click();
  await expect(page.locator("#positionChart")).toBeVisible();
  await assertFits(page);
  await page
    .locator("#cardPriceHistory")
    .screenshot({ path: `/tmp/mica-prices-${page.viewportSize().width}.png` });
});

test("sold evidence loads on demand, retains printing context and retries without losing disclosure", async ({
  page,
}) => {
  const lookups = [];
  await page.route("**/api/sales?*", async (route) => {
    lookups.push(
      JSON.parse(new URL(route.request().url()).searchParams.get("lookup")),
    );
    await route.fulfill({
      status: lookups.length === 1 ? 502 : 200,
      contentType: "application/json",
      body: JSON.stringify({
        sales: [
          {
            title: "Charizard holo sold",
            amount: 125,
            currency: "USD",
            soldAt: "2026-09-01",
            sourceUrl: "https://www.ebay.com/itm/123456789012",
            printing: "Holofoil",
            attribution: "exact",
            language: "English",
            gradingCompany: null,
            grade: null,
          },
        ],
      }),
    });
  });
  await openCatalog(page);
  expect(lookups).toHaveLength(0);
  await openSecondaryTools(page);
  await page.locator('[data-detail-tool="prices"] > summary').click();
  await page.locator("#marketProofDetails > summary").click();
  await expect(
    page.getByRole("button", { name: "Try sales again" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try sales again" }).click();
  await expect(page.locator(".sale-row")).toHaveCount(1);
  await expect(page.locator(".sale-row")).toContainText(
    "condition not reported",
  );
  expect(lookups).toHaveLength(2);
  expect(lookups[0]).toMatchObject({
    variant: "Holofoil",
    grader: "",
    grade: "",
  });
  await expect(page.locator("#marketProofDetails")).toHaveAttribute("open", "");
  await assertFits(page);
});

test("raw card detail searches sold listings and keeps validated sources on individual sales", async ({ page }, testInfo) => {
  await page.route("**/api/sales?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ sales: [
      { title: "Synthetic older sale", amount: 100, currency: "USD", soldAt: "2026-09-20", sourceUrl: "https://www.ebay.com/itm/123456789010", source: "ebay", printing: "Holofoil", attribution: "exact", language: "English" },
      { title: "Synthetic latest sale", amount: 110, currency: "USD", soldAt: "2026-09-21", sourceUrl: "https://www.ebay.com/itm/123456789011", source: "ebay", printing: "Holofoil", attribution: "exact", language: "English" },
      { title: "Wrong language", amount: 999, currency: "EUR", soldAt: "2026-09-22", sourceUrl: "https://www.ebay.com/itm/123456789012", source: "ebay", printing: "Holofoil", attribution: "exact", language: "German" },
    ] }),
  }));
  await openCatalog(page, { pricingStatus: "live", price: 125, quotes: [{
    provider: "tcgplayer", aggregator: "pokemon_tcg_api", market: "tcgplayer", currency: "USD", finish: "holofoil", priceType: "market", amount: 125,
    observedAt: "2026-09-28T12:00:00Z", retrievedAt: "2026-09-29T12:00:00Z", providerUrl: "https://www.tcgplayer.com/product/12345/synthetic", attribution: "TCGplayer reference price",
  }] });
  await openSecondaryTools(page);
  await page.locator('[data-detail-tool="prices"] > summary').click();
  await expect(page.getByRole("link", { name: "TCGplayer market source" })).toHaveAttribute("href", "https://www.tcgplayer.com/product/12345/synthetic");
  await page.context().route("https://www.tcgplayer.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Synthetic external page</title>" }));
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("link", { name: "TCGplayer market source" }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL("https://www.tcgplayer.com/product/12345/synthetic");
  await popup.close();
  await expect(page.locator("#detailTitle")).toContainText("Charizard");
  const search = page.getByRole("link", { name: "Sold on eBay · Search for Charizard 4/102 Base Set" });
  await expect(search).toHaveAttribute("rel", "noopener noreferrer");
  await expect(search).toHaveAttribute("target", "_blank");
  const destination = new URL(await search.getAttribute("href"));
  expect(destination.origin + destination.pathname).toBe("https://www.ebay.com/sch/i.html");
  expect(Object.fromEntries(destination.searchParams)).toEqual({
    _nkw: "Charizard 4/102 Base Set", _sacat: "183454", LH_ItemCondition: "4000",
    LH_Sold: "1", LH_Complete: "1", _sop: "13",
  });
  await page.getByRole("button", { name: "Comps from recent eBay sales" }).click();
  await expect(page.locator('[data-detail-tool="prices"]')).toHaveAttribute("open", "");
  await expect(page.locator("#marketProofDetails")).toHaveAttribute("open", "");
  await expect(page.locator("#marketProofDetails > summary")).toBeFocused();
  await expect(page.locator(".sale-row").first()).toHaveAttribute("href", "https://www.ebay.com/itm/123456789011?nordt=true&orig_cvip=true&rt=nc");
  await expect(page.locator(".sale-row")).toHaveCount(2);
  await expect(page.locator(".sales-list")).not.toContainText("Wrong language");
  await expect(page.locator(".sale-row").first()).toHaveAttribute("rel", "noopener noreferrer");
  if (process.env.MICA_CLIENT_07D_CAPTURE) {
    const dir = fileURLToPath(new URL("../../docs/evidence/sol-client-07d/", import.meta.url));
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: `${dir}/market-links-${testInfo.project.name}.png`, fullPage: true });
  }
});

test("eBay search uses the selected printing without leaking notes or treating card text as parameters", async ({page}) => {
  await openDetail(page, {
    name: 'Pikachu & Zekrom GX', number: '#033/173', language: 'ja', set: 'Tag Team GX',
    variant: "Reverse Holofoil", finish: "reverse_holofoil", edition: "first_edition",
    notes: "private", certificationNumber: "123456789", gradingCompany: "PSA", grade: "10",
  });
  const link = page.locator(".market-actions .inline-source-link");
  const url = new URL(await link.getAttribute("href"));
  expect(url.searchParams.get("_nkw")).toBe("Pikachu & Zekrom GX 033/173 Tag Team GX Japanese 1st Edition Reverse Holo");
  expect(url.searchParams.get("LH_ItemCondition")).toBe("4000");
  expect(url.searchParams.get("LH_Sold")).toBe("1");
  expect(url.href).not.toMatch(/private|123456789|PSA/);
});

test("a known slab can search eBay when there is no saved sale", async ({ page }) => {
  await openDetail(page, {
    cardState: "graded", condition: "Graded", gradingCompany: "BGS", grade: "9.5",
    gradeQualifier: "", edition: "shadowless", variant: "Shadowless Holofoil",
    pricingStatus: "missing", salesStatus: "unconfigured",
  });
  const link = page.locator(".exact-sold-value .inline-source-link");
  await expect(link).toBeVisible();
  const search = new URL(await link.getAttribute("href"));
  expect(search.searchParams.get("_nkw")).toBe("Charizard 4/102 Base Set Shadowless BGS 9.5");
  expect(search.searchParams.get("LH_Sold")).toBe("1");
  await expect(page.locator(".sale-comps")).toHaveCount(0);
});

test("sold response survives a price refresh replacing the card object", async ({
  page,
}) => {
  let complete;
  const pending = new Promise((resolve) => {
    complete = resolve;
  });
  await page.route("**/api/sales?*", async (route) => {
    await pending;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        sales: [
          {
            title: "Returned sale evidence",
            amount: 99,
            currency: "USD",
            soldAt: "2026-09-01",
            sourceUrl: "https://www.ebay.com/itm/123456789012",
            printing: "Holofoil",
            attribution: "exact",
            language: "English",
          },
        ],
      }),
    });
  });
  await openCatalog(page);
  await openSecondaryTools(page);
  await page.locator('[data-detail-tool="prices"] > summary').click();
  await page.locator("#marketProofDetails > summary").click();
  await expect(page.locator("#marketProofDetails")).toContainText(
    "Checking recent sold listings",
  );
  await page.evaluate(async (url) => {
    const { state, renderDetail } = await import(url);
    state.detailCard = { ...state.detailCard, price: 100 };
    renderDetail();
  }, appUrl);
  complete();
  await expect(page.locator(".sale-row")).toContainText(
    "Returned sale evidence",
  );
});

test("removed grading comparisons cannot trigger paid requests", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/sales?*", route => { requests++; return route.fulfill({contentType:"application/json",body:'{"sales":[]}'}); });
  await openCatalog(page);
  await openSecondaryTools(page);
  await expect(page.locator('[data-detail-tool="grade-prices"]')).toHaveCount(0);
  await expect(page.locator('[data-psa-price]')).toHaveCount(0);
  expect(requests).toBe(0);
});

test("unavailable display conversion keeps native current price and recorded history visible", async ({ page }) => {
  const now = Date.now();
  await openDetail(page, { price: 10, referencePrice: 10, currency: "USD", pricingStatus: "live", priceHistory: [2,1].map(days => ({ amount: 10, currency: "USD", recordedAt: new Date(now - days * 86400000).toISOString(), condition: "Near Mint", finish: "holofoil", variant: "Holofoil", provider: "tcgplayer" })), historyStatus: "live" });
  await page.evaluate(() => { const app = globalThis.fixtureApp; app.state.profile = { displayCurrency: "EUR" }; app.state.displayFxStatus = "error"; app.renderDetail(); });
  await expect(page.locator(".market-hero")).toContainText("$10.00");
  await expect(page.locator("#positionChart")).toBeVisible();
  await expect(page.locator(".market-hero > span")).toContainText("USD");
  await expect(page.locator(".market-hero")).not.toContainText("€");
  await expect.poll(() => page.evaluate(() => fixtureApp.chartInstance.data.datasets[0].data.map(p => p.y))).toEqual([10,10]);
});

test('preview price appears before history and reopens without a duplicate price request', async ({page}) => {
  let releaseHistory;
  const held=new Promise(resolve=>releaseHistory=resolve), calls=[];
  const quote={provider:'tcgplayer',currency:'USD',finish:'holofoil',condition:'Near Mint',priceType:'market',amount:3.64,observedAt:new Date().toISOString(),retrievedAt:new Date().toISOString()};
  await page.route('**/api/cards?*',async route=>{
    const full=new URL(route.request().url()).searchParams.get('history')==='full';calls.push(full?'history':'current');
    if(full)await held;
    await route.fulfill({contentType:'application/json',body:JSON.stringify({cards:[{quotes:[quote],historyStatus:full?'live':'not_requested',history:full?[1,2].map(days=>({provider:'tcgplayer',currency:'USD',finish:'holofoil',condition:'Near Mint',amount:3.5,recordedAt:new Date(Date.now()-days*86400000).toISOString()})):[]}]})});
  });
  try {
    await openDetail(page);
    await page.evaluate(()=>{const app=globalThis.fixtureApp;const card={...app.state.items[0]};delete card.uid;app.state.items=[];app.state.session={user:{id:'preview-owner'},access_token:'fixture'};app.openCardDetail(card);});
    await expect(page.locator('.market-hero > strong')).toHaveText('$3.64');
    await expect.poll(()=>calls).toEqual(['current','history']);
    releaseHistory();
    await expect(page.locator('#positionChart')).toBeVisible();
    await page.evaluate(()=>{const app=globalThis.fixtureApp;app.openCardDetail(app.state.detailCard);});
    await expect(page.locator('.market-hero > strong')).toHaveText('$3.64');
    expect(calls).toEqual(['current','history']);
    await page.evaluate(()=>{const app=globalThis.fixtureApp;app.state.session={user:{id:'other-owner'},access_token:'other-fixture'};app.openCardDetail(app.state.detailCard);});
    await expect.poll(()=>calls.length).toBe(4);
  } finally { releaseHistory(); }
});

test('phone card artwork precedes a visible price and gives the chart usable width', async ({page}) => {
  await page.setViewportSize({width:375,height:667});
  await openDetail(page,{price:125,pricingStatus:'live',historyStatus:'live',priceHistory:[1,2].map(days=>({provider:'tcgplayer',currency:'USD',finish:'holofoil',condition:'Near Mint',amount:125,recordedAt:new Date(Date.now()-days*86400000).toISOString()}))});
  const image=await page.locator('.detail-image').boundingBox(),price=await page.locator('.market-hero > strong').boundingBox(),chart=await page.locator('.chart-wrap').boundingBox();
  expect(image.y+image.height).toBeLessThan(price.y);
  expect(price.y+price.height).toBeLessThan(547);
  expect(chart.width).toBeGreaterThan(330);
  expect(chart.height).toBeGreaterThanOrEqual(260);
  await expect(page.locator('.history-values')).toHaveCount(0);
  await assertFits(page);
  await page.screenshot({path:'/tmp/mica-se-detail-'+test.info().project.name+'.png',fullPage:true});
});

test('saving a preview carries its validated price into the new owned copy before portfolio refresh', async ({page}) => {
  const owner='11111111-1111-4111-8111-111111111111',id='44444444-4444-4444-8444-444444444444';let cardRequests=0,releaseRefresh;
  const held=new Promise(resolve=>releaseRefresh=resolve);
  await openDetail(page);
  await page.route('https://mica-detail-test.supabase.co/**',route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/rpc/create_collection_position'))return route.fulfill({contentType:'application/json',body:JSON.stringify(id)});
    if(url.pathname.endsWith('/rest/v1/collection_items'))return route.fulfill({contentType:'application/json',headers:{'content-range':'0-0/1'},body:JSON.stringify([{id,user_id:owner,identity_snapshot:{id:'base1-4',name:'Charizard',set:'Base Set',number:'4/102',language:'en',variant:'Holofoil',finish:'holofoil',edition:'unlimited',promoType:'none'},card_state:'raw',raw_condition:'near_mint',status:'owned',quantity:1,currency:'USD',tags:[],custom_fields:{}}])});
    return route.fulfill({contentType:'application/json',body:'[]'});
  });
  await page.route('**/api/cards?*',route=>{cardRequests++;return route.fulfill({contentType:'application/json',body:'{"cards":[]}'});});
  await page.route('**/api/capabilities?surface=portfolio',async route=>{await held;await route.fulfill({status:503,contentType:'application/json',body:'{}'});});
  try {
    await page.evaluate(async ({owner})=>{
      const app=globalThis.fixtureApp,card={...app.state.items[0]};delete card.uid;app.state.session={user:{id:owner},access_token:'fixture'};
      const quote={provider:'tcgplayer',currency:'USD',finish:'holofoil',condition:'Near Mint',priceType:'market',amount:3.64,observedAt:new Date().toISOString()};
      app.state.detailPricing={selectionKey:app.state.detailSelectionKey||'',quotes:[quote],price:3.64,pricingStatus:'live',pricingUpdatedAt:quote.observedAt,historyStatus:'live',priceHistory:[]};
      app.state.detailPricing.selectionKey=app.detailIdentityKey(card);
      await app.saveCardAddDraft({card,input:{cardState:'raw',rawCondition:'near_mint',quantity:1,transactionDate:new Date().toISOString().slice(0,10),unitPrice:3,currency:'USD',variant:'Holofoil'},acquisitionCostKnown:true,acquisitionDateKnown:true,idempotencyKey:crypto.randomUUID()},null,{refreshAfterSave:false,closeAfterSave:false});
      await app.reloadPortfolio('44444444-4444-4444-8444-444444444444',{backgroundPricing:true});
      app.openCardDetail(app.state.items[0],true);
    },{owner});
    await expect(page.locator('.market-hero > strong')).toHaveText('$3.64');
    expect(cardRequests).toBe(0);
  } finally {releaseRefresh();}
});

test('graded preview automatically loads exact sold comps and reuses them for 24 hours',async({page})=>{
 const calls=[]; let durableLookups=0;
 await page.route('**/api/graded-valuation',route=>{durableLookups++;return route.fulfill({status:503,json:{error:'fixture'}});});
 await page.route('**/api/cards?*',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({cards:[]})}));
 await page.route('**/api/sales?*',route=>{
  if (new URL(route.request().url()).searchParams.get('phase') === 'population') return route.fulfill({json:{population:{selectedCount:18,grades:[{label:'10',count:7},{label:'9',count:18}],grader:'PSA'}}});
  const lookup=JSON.parse(new URL(route.request().url()).searchParams.get('lookup'));calls.push(lookup);
  return route.fulfill({contentType:'application/json',body:JSON.stringify({retrievedAt:new Date().toISOString(),hasMore:false,salesStatus:'live',validatedContext:{...lookup,providerCardId:'99999',canonicalValidated:true,completedSaleValidated:true},sales:[{provider:'pkmnprices',providerSaleId:'123456789010',source:'ebay',sourceUrl:'https://www.ebay.com/itm/123456789010',attribution:'exact',evidenceKind:'completed_sale',gradingCompany:'PSA',grade:'9',gradeQualifier:'',printing:'Holofoil',language:'English',currency:'USD',amount:1175,soldAt:new Date().toISOString()}]})});
 });
 await openDetail(page);
 await page.evaluate(()=>{
  const app=fixtureApp,card={...app.state.items[0],cardState:'graded',gradingCompany:'PSA',grade:'9',gradeQualifier:'',variantOptions:[{label:'Holofoil',finish:'holofoil',edition:'unlimited',promoType:'none',language:'en',status:'exact'}]};delete card.uid;
  app.state.items=[];app.state.session={user:{id:'11111111-1111-4111-8111-111111111112'},access_token:'fixture'};app.openCardDetail(card,false,{cardState:'graded',gradingCompany:'PSA',grade:'9',gradeQualifier:'',currency:'USD'});
 });
 await expect(page.locator('.exact-sold-value')).toContainText('$1,175.00');
 await expect(page.locator('#detailContent')).not.toContainText('A price for this exact grading company and grade is not connected yet');
 await expect(page.locator('#detailContent')).toContainText('Market reference');
 await expect(page.locator('#detailContent')).not.toContainText('No matching eBay comp available');
 const comps=page.locator('[data-detail-tool="comps"]');
 await comps.locator(':scope > summary').click();
 await expect(page.locator('.exact-sold-value > .sold-summary').first()).toContainText(/Last matching sale|Reported comp/);
 const report = comps.getByLabel(/Report comp .*\$1,175\.00/);
 const receipt = comps.getByRole('link');
 await expect(receipt).toContainText('eBay');
 await expect(receipt.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}$/);
 const saleBox = await receipt.boundingBox(), reportBox = await report.boundingBox();
 // WebKit can return 43.999969 for a 44 CSS pixel control after scrolling.
 const cssSize = value => Math.round(value * 1000) / 1000;
 expect(cssSize(reportBox.width)).toBeGreaterThanOrEqual(44);
 expect(cssSize(reportBox.height)).toBeGreaterThanOrEqual(44);
 expect(saleBox.x + saleBox.width).toBeLessThanOrEqual(reportBox.x + 0.5);
 await report.click();
 expect(cssSize((await comps.getByLabel('Reason').boundingBox()).height)).toBeGreaterThanOrEqual(44);
 await comps.getByLabel('Reason').selectOption('Wrong grade');
 await page.evaluate(() => Object.defineProperty(navigator, 'share', {configurable:true,value: async ({text}) => { document.body.dataset.sharedComp = text; }}));
 await comps.getByRole('button',{name:'Share report'}).click();
 await expect(page.locator('body')).toHaveAttribute('data-shared-comp', /Wrong grade[\s\S]*PSA · 9[\s\S]*https:\/\/www.ebay.com\/itm\/123456789010$/);
 await expect(comps.getByRole('link')).toHaveAttribute('href',/ebay\.com\/itm\/123456789010/);
 await expect(comps.getByRole('link')).toContainText('$1,175.00');
 expect(calls).toHaveLength(1);expect(calls[0].grader).toBe('PSA');expect(calls[0].grade).toBe('9');
 await page.evaluate(()=>{const app=fixtureApp;app.openCardDetail(app.state.detailCard);});
 await expect(page.locator('.exact-sold-value')).toContainText('$1,175.00');expect(calls).toHaveLength(1);
 await expect(page.locator('.slab-population')).toContainText('PSA 9 population');
 await expect(page.locator('.slab-population strong')).toHaveText('18');
 await page.locator('.slab-population summary').click();
 await expect(page.locator('.slab-population tbody tr')).toHaveCount(2);
 await expect(page.locator('.slab-population tr[aria-current="true"] th')).toHaveText('9');
 await expect(page.locator('.slab-population tr[aria-current="true"] td')).toHaveText('18');
 await page.locator('.slab-population').screenshot({path:test.info().outputPath('population-by-grade.png')});
 const savedId='44444444-4444-4444-8444-444444444445';
 await page.route('https://mica-detail-test.supabase.co/**',route=>{
  const url=new URL(route.request().url());
  if(url.pathname.endsWith('/rpc/create_graded_copy_position'))return route.fulfill({contentType:'application/json',body:JSON.stringify(savedId)});
  if(url.pathname.endsWith('/rest/v1/collection_items'))return route.fulfill({contentType:'application/json',headers:{'content-range':'0-0/1'},body:JSON.stringify([{id:savedId,user_id:'11111111-1111-4111-8111-111111111112',identity_snapshot:{id:'base1-4',providerCardId:'base1-4',name:'Charizard',set:'Base Set',number:'4/102',language:'en',variant:'Holofoil',finish:'holofoil',edition:'unlimited',promoType:'none',gradeQualifier:'',identityStatus:'exact'},card_state:'graded',grader:'PSA',grade:9,status:'owned',quantity:1,currency:'USD',tags:[],custom_fields:{}}])});
  return route.fulfill({contentType:'application/json',body:'[]'});
 });
 await page.route('**/api/capabilities?surface=portfolio',route=>route.fulfill({status:503,contentType:'application/json',body:'{}'}));
 // Observe completion across chart remounts without holding a remote promise in Chromium.
 await page.evaluate(savedId=>{void (async()=>{
  const app=fixtureApp,card=app.state.detailCard;
  await app.saveCardAddDraft({card,input:{cardState:'graded',grader:'PSA',grade:9,gradeQualifier:'',quantity:1,transactionDate:new Date().toISOString().slice(0,10),unitPrice:300,currency:'USD',variant:'Holofoil'},acquisitionCostKnown:true,acquisitionDateKnown:true,idempotencyKey:crypto.randomUUID()},null,{refreshAfterSave:true,focusAfterSave:true,closeAfterSave:false});
  await app.reloadPortfolio(savedId,{backgroundPricing:true});
  app.openCardDetail(app.state.items[0],true);
 })().then(()=>{document.body.dataset.saveCheck="done"},error=>{document.body.dataset.saveCheck=String(error)});},savedId);
 await expect(page.locator("body")).toHaveAttribute("data-save-check","done");
 await expect(page.locator('.exact-sold-value')).toContainText('$1,175.00');
 await page.waitForLoadState('networkidle');
 expect(durableLookups).toBe(0);
 expect(calls).toHaveLength(1);
 await page.evaluate(()=>{const app=fixtureApp,card={...app.state.detailCard};delete card.uid;delete card.exactSaleEvidence;app.state.items=[];app.state.session={user:{id:'another-slab-owner'},access_token:'other-fixture'};app.openCardDetail(card);});
 await expect.poll(()=>calls.length).toBe(2);
});

test("raw preview keeps its last checked price through an expired refresh and provider failure", async ({page}) => {
  await openDetail(page);
  const hero = page.locator(".market-hero > strong");
  let calls = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/api/cards?*", async route => {
    calls++;
    await gate;
    await route.fulfill({status:503, json:{}});
  });
  const check = hours => page.evaluate(async hours => {
    const app = fixtureApp;
    const card = {...app.state.detailCard};
    delete card.uid;
    app.state.items = [];
    app.state.detailCard = card;
    app.state.detailId = card.id;
    const context = app.state.detailValuationContext;
    const key = app.previewPricingKey(card, context);
    const checkedAt = new Date(Date.now() - hours * 3600000).toISOString();
    app.previewPricingCache.set(key, {pricing:{price:42, referencePrice:42, retainedPrice:true,
      pricingStatus:"live", checkedAt, historyStatus:"live"}});
    app.state.detailPricing = null;
    await app.loadCardPreviewPricing(card, context);
  }, hours);
  await check(23);
  await expect(hero).toHaveText("$42.00");
  expect(calls).toBe(0);
  const pending = check(24);
  try {
    await expect.poll(() => calls).toBe(1);
    await expect(hero).toHaveText("$42.00");
  } finally { release(); await pending; }
  await expect(hero).toHaveText("$42.00");
  expect(await page.evaluate(() => fixtureApp.state.detailPricing.pricingStatus)).toBe("stale");
});

test("auction references open only for the matched Charizard printing and grade", async ({ page }) => {
  await openCatalog(page, {cardState:"graded", gradingCompany:"PSA", grade:"10", gradeQualifier:"",
    variant:"1st Edition Holofoil", edition:"first_edition",
    variantOptions:[{label:"1st Edition Holofoil",finish:"holofoil",edition:"first_edition",promoType:"none",language:"en",status:"exact"}]});
  const refs = page.locator('[data-detail-tool="auction-references"]');
  await refs.locator("summary").click();
  await expect(refs).toContainText("Fanatics Collect");
  await expect(refs).toContainText("Mar 19, 2022");
  await expect(refs).toContainText("Dec 12, 2020");
  await expect(refs.locator("summary")).toContainText("From Sep 2016");
  const history = refs.getByRole("slider",{name:/PSA 10 auctions/});
  await expect(history).toHaveAttribute("aria-valuemax","16");
  await history.focus();
  await history.press("Home");
  expect(await history.evaluate(node => {
    const edge = node.closest("figure").getBoundingClientRect().right;
    return [...node.querySelectorAll(":scope > span")].every(tick => tick.getBoundingClientRect().right <= edge + 1);
  })).toBe(true);
  await expect(history).toHaveAttribute("aria-valuetext", /Sep 28, 2016.*8,800.*PWCC/);
  await history.press("ArrowRight");
  await expect(history).toHaveAttribute("aria-valuetext", /Jul 23, 2017.*18,900.*PWCC/);
  await expect(refs.getByRole("link",{name:/PWCC.*Jul 23, 2017/})).toHaveAttribute("href",/^https:\/\/www\.beckett\.com\/news\//);
  await history.press("ArrowRight");
  await expect(history).toHaveAttribute("aria-valuetext", /Oct 10, 2020.*220,574.*Iconic Auctions/);
  await history.press("ArrowRight");
  await expect(history).toHaveAttribute("aria-valuetext", /Nov 26, 2020.*295,300.*PWCC/);
  await history.press("ArrowRight");
  await expect(history).toHaveAttribute("aria-valuetext", /Dec 12, 2020.*350,100.*PWCC/);
  await history.press("ArrowRight");
  await expect(history).toHaveAttribute("aria-valuetext", /Jan 14, 2021.*300,000.*Heritage Auctions/);
  await expect(refs.getByRole("link",{name:/Heritage Auctions.*Jan 14, 2021/})).toHaveAttribute("href",/7239-92131\.s$/);
  await history.press("End");
  await expect(history).toHaveAttribute("aria-valuetext",/Nov 20, 2026.*990,000/);
  await expect(page.locator(".exact-sold-value")).not.toContainText("990,000");
  await expect(refs.getByRole("link",{name:"CC BY 4.0"})).toBeVisible();
  await assertFits(page);
  await page.evaluate(() => { fixtureApp.state.detailValuationContext.grade = "9"; fixtureApp.renderDetail(); });
  await expect(refs).toHaveCount(0);
});

test("reported CGC sales retain the original grade, edition and exact daily median", async ({page}) => {
  await openCatalog(page, {cardState:"graded", gradingCompany:"CGC", grade:"9", gradeQualifier:"",
    variant:"1st Edition Holofoil", edition:"first_edition",
    variantOptions:[{label:"1st Edition Holofoil",finish:"holofoil",edition:"first_edition",promoType:"none",language:"en",status:"exact"}]});
  const refs = page.locator('[data-detail-tool="auction-references"]');
  await refs.locator("summary").click();
  await expect(refs).toContainText("Reported by CGC");
  await expect(refs).not.toContainText("CardTrack");
  const control = refs.getByRole("slider",{name:"CGC 9 auctions",exact:false});
  await control.press("Home");
  await expect(control).toHaveAttribute("aria-valuetext",/Nov 6, 2021.*19,200/);
  await control.press("End");
  await control.press("ArrowLeft");
  await expect(control).toHaveAttribute("aria-valuetext",/Feb 6, 2023.*18,000/);
  await expect(refs.getByRole("link",{name:/Feb 6, 2023/})).toHaveCount(2);
  await expect(refs.getByRole("link",{name:/Heritage Auctions.*Nov 6, 2021/})).toHaveAttribute("href",/^https:\/\/www\.cgcgrading\.com\/news\/articles\//);
  await expect(page.locator(".exact-sold-value")).not.toContainText("19,200");
  await assertFits(page);
  await page.evaluate(()=>{fixtureApp.state.detailCard.number="4/130";fixtureApp.renderDetail()});
  await expect(refs).toHaveCount(0);
});

test("auction rows never transfer across CGC scales or to a BGS Black Label", async ({page}) => {
  await openCatalog(page, {cardState:"graded", gradingCompany:"CGC", grade:"10", gradeQualifier:"",
    variant:"1st Edition Holofoil", edition:"first_edition",
    variantOptions:[{label:"1st Edition Holofoil",finish:"holofoil",edition:"first_edition",promoType:"none",language:"en",status:"exact"}]});
  const change = (gradingCompany,grade,gradeQualifier) => page.evaluate(fields => {
    Object.assign(fixtureApp.state.detailValuationContext,fields);
    fixtureApp.renderDetail();
  }, {gradingCompany,grade,gradeQualifier});
  const refs = page.locator('[data-detail-tool="auction-references"]');
  await expect(refs.locator("summary")).toContainText("CGC 10 Gem Mint");
  await refs.locator("summary").click();
  await expect(refs).toContainText("Mar 2024");
  await expect(refs).not.toContainText("87,500");
  await expect(refs.getByRole("slider")).toHaveAttribute("aria-valuemax","3");
  for (const unknown of [null, "Pristine", "Perfect"]) {
    await change("CGC", "10", unknown);
    await expect(refs).toHaveCount(0);
  }
  await change("CGC","9.5","");
  await expect(refs).toHaveCount(0);
  await change("CGC","9.5","Gem Mint");
  await expect(refs).toContainText("87,500");
  await expect(refs).not.toContainText("168,000");
  await change("BGS","10","Pristine");
  await expect(refs).toContainText("Aug 2017");
  await expect(refs).toContainText("55,650");
  await expect(refs.locator("[data-auction-plot]")).toHaveCount(0);
  await change("BGS","10","Black Label");
  await expect(refs).toHaveCount(0);
});

test("Alt auction references accept verified catalog aliases and stay separate from the price", async ({page}) => {
  await openCatalog(page, {id:"tcgdex:en:dp5-98", externalIds:{tcgdex:"dp5-98"}, name:"Glaceon", set:"Majestic Dawn",
    number:"98/100", cardState:"graded", gradingCompany:"PSA", grade:"10", gradeQualifier:"",
    variantOptions:[{label:"Holofoil", finish:"holofoil", edition:"unlimited", promoType:"none", language:"en", status:"exact"}]});
  const refs = page.locator('[data-detail-tool="auction-references"]');
  const update = (fields) => page.evaluate(fields => {
    Object.assign(fixtureApp.state.detailCard, fields);
    fixtureApp.renderDetail();
  }, fields);
  await refs.locator("summary").click();
  await expect(refs.getByRole("link", {name:/Alt.*Nov 26, 2026.*451,412/})).toHaveAttribute("href",
    "https://cardtrack.com/pokemon/card/majestic-dawn/glaceon-lv-x-98");
  await expect(refs).not.toContainText("median");
  await expect(page.locator(".exact-sold-value")).not.toContainText("451,412");
  await expect(refs.getByRole("link", {name:"Top 100"})).toHaveAttribute("href", "https://cardtrack.com/data/top-100");
  await assertFits(page);
  await update({name:"Glaceon LV.X"});
  await expect(refs).toHaveCount(1);
  await update({number:"20/100"});
  await expect(refs).toHaveCount(0);
  await update({id:"tcgdex:en:ecard3-H09", externalIds:{tcgdex:"ecard3-H09"}, name:"Gengar", set:"Skyridge", number:"H9/144"});
  await expect(refs).toContainText("174,967");
  await update({number:"H09/144"});
  await expect(refs).toContainText("174,967");
  await update({number:"9/144"});
  await expect(refs).toHaveCount(0);
  await update({number:"H9/144",externalIds:{tcgdex:"ecard3-9"}});
  await expect(refs).toHaveCount(0);
  await update({externalIds:{tcgdex:"ecard3-H09"}});
  await page.evaluate(() => { fixtureApp.state.detailValuationContext.gradeQualifier="OC"; fixtureApp.renderDetail(); });
  await expect(refs).toHaveCount(0);
});

test("the CGC Pristine Rayquaza lot stays with the matching slab and outside its market estimate", async ({page}) => {
  await openCatalog(page, {id:"tcgdex:en:ex8-107", externalIds:{tcgdex:"ex8-107"}, name:"Rayquaza ☆", set:"Deoxys",
    number:"107/107", cardState:"graded", gradingCompany:"CGC", grade:"10", gradeQualifier:"pristine",
    variantOptions:[{label:"Holofoil", finish:"holofoil", edition:"unlimited", promoType:"none", language:"en", status:"exact"}]});
  const refs = page.locator('[data-detail-tool="auction-references"]');
  await refs.locator("summary").click();
  await expect(refs.locator("summary")).toContainText("CGC 10 Pristine");
  await expect(refs.getByRole("link", {name:/Fanatics Collect.*Aug 28, 2026.*1,020,000/}))
    .toHaveAttribute("href", "https://www.fanaticscollect.com/premier/2e2a0268-92b2-11f1-b9c1-0a58a9feac02");
  await expect(refs).not.toContainText("median");
  await expect(page.locator(".exact-sold-value")).not.toContainText("1,020,000");
  await page.evaluate(() => {fixtureApp.state.detailValuationContext.gradeQualifier=""; fixtureApp.renderDetail();});
  await expect(refs).toHaveCount(0);
  await page.evaluate(() => {
    fixtureApp.state.detailValuationContext.gradeQualifier="pristine";
    fixtureApp.state.detailCard.externalIds.tcgdex="ex8-22"; fixtureApp.renderDetail();
  });
  await expect(refs).toHaveCount(0);
});

test("graded card detail distinguishes MICA Price from its most recent sale", async ({page}) => {
  await openDetail(page);
  await page.route("**/api/sales?*", route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("phase") === "population") return route.fulfill({json:{population:null}});
    const lookup = JSON.parse(params.get("lookup"));
    const sales = [150, 125, 100].map((amount, index) => {
      const id = String(123456789030 + index);
      return {provider:"pkmnprices", providerSaleId:id, source:"ebay", sourceUrl:"https://www.ebay.com/itm/"+id,
        attribution:"exact", evidenceKind:"completed_sale", saleType:"auction", gradingCompany:"PSA", grade:"10",
        gradeQualifier:"", printing:"Holofoil", language:"English", currency:"USD", amount,
        soldAt:new Date(Date.now() - index * 86_400_000).toISOString()};
    });
    return route.fulfill({json:{retrievedAt:new Date().toISOString(), sales, validatedContext:{
      ...lookup,providerCardId:"99999",canonicalValidated:true,completedSaleValidated:true}}});
  });
  await page.evaluate(() => {
    const app = fixtureApp;
    const card = {...app.state.items[0],cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:"",
      variantOptions:[{label:"Holofoil",finish:"holofoil",edition:"unlimited",promoType:"none",language:"en",status:"exact"}]};
    delete card.uid;
    app.state.items = [];
    app.state.session = {user:{id:"11111111-1111-4111-8111-111111111112"},access_token:"fixture"};
    app.openCardDetail(card,false,{cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:"",currency:"USD"});
  });
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("$150.00");
  await expect(page.locator(".slab-market-estimate")).toContainText("$125.00 USD");
  await expect(page.locator(".slab-market-estimate")).toContainText("3 recent matching sales");
  const estimate = page.locator(".slab-market-estimate");
  await estimate.locator("summary").click();
  await expect(estimate.getByRole("link")).toHaveCount(3);
  await expect(estimate.getByRole("link").first()).toHaveAttribute("href", /123456789030/);
  await expect(estimate.getByRole("link").first()).toContainText("$150.00");
});


test("Cardmarket guide loads by product ID only when opened and remains separate from slab prices", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-11T12:00:00Z"));
  let requests = 0, liveRequests = 0;
  await page.route("**/api/cards?guideShard=01", route => { liveRequests++; return route.fulfill({status:503, json:{}}); });
  await page.route("**/assets/cardmarket/01.json", route => {
    requests++;
    return route.fulfill({ json: { asOf: "2026-12-11T01:42:31Z", currency: "EUR", products: {
      "574273": { trend: 1925.12, avg7: 2377.50 }, "574337": { trend: 52 }
    } } });
  });
  await openCatalog(page, {externalIds:{cardmarket:574273},cardState:"graded",gradingCompany:"PSA",grade:"10"});
  const guide = page.locator(".cardmarket-guide");
  await expect(guide).toHaveCount(1);
  expect(requests).toBe(0);
  await page.locator(".sold-price-details > summary").click();
  await guide.locator("summary").click();
  await expect(guide).toContainText("€1,925.12");
  await expect(guide).toContainText("€2,377.50");
  await expect(guide).toContainText("Dec 11, 2026");
  await expect(page.locator(".exact-sold-value > strong")).not.toContainText("1,925");
  await guide.locator("summary").click();
  await guide.locator("summary").click();
  expect(requests).toBe(1);
  expect(liveRequests).toBe(0);
});

test("a catalog slab missing the product ID resolves its ungraded guide on demand, without changing the slab price", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-11T12:00:00Z"));
  const links = [];
  let shards = 0;
  await page.route("**/api/catalog?*guideCard=*", route => {
    links.push(Object.fromEntries(new URL(route.request().url()).searchParams));
    return route.fulfill({json:{productId:574273}});
  });
  await page.route("**/assets/cardmarket/01.json", route => {
    shards++;
    return route.fulfill({json:{asOf:"2026-12-11T06:00:00Z",currency:"EUR",products:{"574273":{trend:1925.12}}}});
  });
  await openCatalog(page, {name:"Umbreon VMAX", set:"Evolving Skies", number:"215/203", id:"tcgdex:en:swsh7-215",
    externalIds:{tcgdex:"swsh7-215"},cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  const before = await page.locator(".exact-sold-value > strong").innerText();
  const guide = page.locator(".cardmarket-guide");
  await page.locator(".sold-price-details > summary").click();
  expect(links).toHaveLength(0);
  await guide.locator("summary").click();
  await expect(guide).toContainText("€1,925.12");
  await guide.locator("summary").click();
  await guide.locator("summary").click();
  await expect(guide).toContainText("€1,925.12");
  expect(links).toEqual([{q:"215/203",language:"en",set:"Evolving Skies",guideCard:"Umbreon VMAX",tcgdex:"swsh7-215"}]);
  expect(shards).toBe(1);
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(before);
});

test("a legacy card without a TCGdex ID retries a failed guide lookup but never guesses a product", async ({page}) => {
  let requests = 0, shards = 0;
  await page.route("**/api/catalog?*guideCard=*", route => {
    requests++;
    expect(Object.fromEntries(new URL(route.request().url()).searchParams)).toEqual({
      q:"4/102",language:"en",set:"Base Set",guideCard:"Charizard",
    });
    return route.fulfill(requests === 1 ? {status:503,json:{}} : {json:{productId:null}});
  });
  await page.route("**/assets/cardmarket/*", route => { shards++; return route.abort(); });
  await openCatalog(page, {externalIds:{pkmnprices:123}, cardState:"graded",gradingCompany:"PSA",grade:"10"});
  const guide = page.locator(".cardmarket-guide");
  await page.locator(".sold-price-details > summary").click();
  await guide.locator("summary").click();
  await expect(guide).toContainText("Reopen to retry");
  await guide.locator("summary").click();
  await guide.locator("summary").click();
  await expect(guide).toContainText("No published guide price");
  expect(requests).toBe(2);
  expect(shards).toBe(0);
});

for (const result of ["newer", "older", "missing", "offline"]) {
  test(`Cardmarket keeps the bundled price visible while checking a ${result} live guide`, async ({page}) => {
    await page.clock.setFixedTime(new Date("2026-12-11T12:00:00Z"));
    const snapshot = {asOf:"2026-12-08T12:00:00Z", currency:"EUR", products:{"574273":{trend:125}}};
    await page.route("**/assets/cardmarket/01.json", route => route.fulfill({json:snapshot}));
    let release, completed = 0, requests = 0;
    const wait = new Promise(resolve => {release=resolve;});
    await page.route("**/api/cards?guideShard=01", async route => {
      requests++;
      await wait;
      if (result === "offline") await route.fulfill({status:503,json:{}});
      else await route.fulfill({json:{...snapshot,
        asOf: result === "older" ? "2026-12-01T12:00:00Z" : "2026-12-11T00:01:00Z",
        products: result === "missing" ? {} : {"574273":{trend:140}}}});
      completed++;
    });
    try {
      await openCatalog(page, {externalIds:{cardmarket:574273},cardState:"graded",gradingCompany:"PSA",grade:"10"});
      const guide = page.locator(".cardmarket-guide");
      await page.locator(".sold-price-details > summary").click();
      await guide.locator("summary").click();
      await expect(guide).toContainText("€125.00");
      await expect.poll(() => requests).toBe(1);
      release();
      await expect.poll(() => completed).toBe(1);
      await expect(guide).toContainText(result === "newer" ? "€140.00" : "€125.00");
      await guide.locator("summary").click();
      await guide.locator("summary").click();
      await expect(guide).toContainText(result === "newer" ? "Dec 11, 2026" : "Dec 8, 2026");
      expect(requests).toBe(1);
    } finally { release(); }
  });
}

test("dense daily history stays within each pair of actual prices", async ({page}) => {
  const amounts = [120, 90, 95, 140, 140, 141, 100, 120, 94];
  const now = Date.now();
  const priceHistory = amounts.map((amount, i) => ({
    recordedAt: new Date(now - (amounts.length - i) * 86400000).toISOString(),
    amount, finish:"holofoil", currency:"USD", condition:"Near Mint", provider:"tcgplayer",
  }));
  await openCatalog(page, {priceHistory, historyStatus:"live"});
  await openSecondaryTools(page);
  await page.locator('[data-detail-tool="prices"] > summary').click();
  await expect.poll(() => page.evaluate(() => {
    const c = globalThis.fixtureApp.chartInstance;
    const points = c?.getDatasetMeta(0)?.data || [];
    return points.length && Number.isFinite(points[0].cp2y);
  })).toBe(true);
  const curve = await page.evaluate(() => {
    const chart = globalThis.fixtureApp.chartInstance;
    const points = chart.getDatasetMeta(0).data;
    return {
      values: chart.data.datasets[0].data.map(p => p.y),
      bounded: points.slice(1).every((p, i) => {
        const prev = points[i];
        return [prev.cp2y, p.cp1y].every(y => y >= Math.min(prev.y, p.y) - 0.001 && y <= Math.max(prev.y, p.y) + 0.001);
      }),
    };
  });
  expect(curve.values).toEqual(amounts);
  expect(curve.bounded).toBe(true);
});

test("one day of sales shows its median and keeps each receipt without a false trend", async ({ page }) => {
  const soldAt = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const sales = [20, 35, 10, 30].map((price, i) => ({
    id: "abcd"[i].repeat(87) + ":0", mint: "abcd"[i].repeat(44),
    soldAt: soldAt + "T0" + i + ":00:00Z",
    name: "Milotic", set: "Dragons Exalted", year: 2012, number: "28",
    language: "en", finish: "holofoil", edition: "unlimited", special: "",
    grade: "6", qualifier: "", grader: "PSA", saleType: "offer",
    venue: "collectorcrypt", currency: "USDC", micros: price * 1000000, usdRate: 1,
  }));
  await page.route("**/api/market-sales?keys=*", route => route.fulfill({ json: { sales } }));
  const paid = [];
  await page.route("**/api/sales?*", route => {
    paid.push(route.request().url());
    return route.abort();
  });
  await openCatalog(page, { id: "bw6-28", name: "Milotic", number: "28/124", set: "Dragons Exalted",
    cardState: "graded", grade: "6", gradingCompany: "PSA", gradeQualifier: "", release: "2012-08-15",
    referencePrice: null, condition: null, pricingStatus: "unavailable" });
  const summary = page.locator("#cardPriceHistory .single-sale-day");
  await expect(summary).toContainText("Median of 4 sales");
  await expect(summary.locator("strong")).toHaveText("$25.00");
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("≈ $30.00");
  await expect(page.locator("#positionChart, .history-period-change")).toHaveCount(0);
  await page.locator(".history-values > summary").click();
  await expect(page.locator(".history-values tbody tr")).toHaveCount(4);
  await page.getByRole("button", { name: "1M, 1 month", exact: true }).click();
  await expect(summary.locator("strong")).toHaveText("$25.00");
  await expect(page.locator(".history-values tbody")).toBeVisible();
  await expect(page.locator(".direct-sales li")).toHaveCount(4);
  await assertFits(page);
  expect(paid).toEqual([]);
});

test("public receipts fill a graded chart without a provider round trip and stay on the selected grade", async ({ page }) => {
  const calls = [];
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const today = Date.now();
  const rows = ["a","b","c","d"].map((letter, i) => ({
    id: letter.repeat(87) + ":2", mint: letter.repeat(44),
    soldAt: new Date(today - (1 + 2 * i) * 86400000).toISOString().replace(/\.\d+Z$/, "Z"),
    name: "Milotic", set: "Black & White Dragons Exalted", year: 2012,
    language: "en", finish: "holofoil", edition: "unlimited", number: "28", special: "",
    grade: "6", qualifier: i === 3 ? "OC" : "", grader: "PSA", saleType: "purchase",
    venue: i === 0 ? "magiceden" : "collectorcrypt", currency: i === 0 ? "SOL" : "USDC",
    ...(i === 0 ? { lamports:350000000, usdRate:60 } : { micros:(20-i)*1000000, usdRate:1 }),
  }));
  await page.route("**/api/market-sales?keys=*", route => {
    const req = route.request();
    calls.push([new URL(req.url()).search, req.headers().authorization]);
    return route.fulfill({ json: { sales: rows } });
  });
  const other = [];
  await page.route("**/api/sales?*", route => {
    other.push(route.request().url());
    return route.fulfill({json:{ sales:[] }});
  });
  await openCatalog(page, { id:"bw6-28", name:"Milotic", number:"28/124", set:"Dragons Exalted",
    cardState:"graded", grade:"6", gradingCompany:"PSA", gradeQualifier:"", release:"2012-08-15",
    referencePrice:null, condition:null, pricingStatus:"unavailable" });
  const receipts = page.locator(".direct-sales");
  await expect(receipts).toContainText("3 sales");
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("≈ $21.00");
  await expect(page.locator(".exact-sold-value > .sold-summary")).toContainText("0.35 SOL");
  await expect(page.locator(".exact-sold-value > span").first()).toContainText("Magic Eden");
  await expect(page.locator(".slab-market-estimate > summary")).toContainText("$19.33");
  await receipts.locator("summary").click();
  await expect(receipts.locator("li")).toHaveCount(3);
  await expect(receipts.locator("li").first()).toContainText("≈ $21.00 USD");
  await expect(receipts.locator("li a").first()).toHaveAttribute("href","https://explorer.solana.com/tx/"+"a".repeat(87));
  await expect.poll(() => page.evaluate(() => globalThis.fixtureApp.chartInstance?.data.datasets[0]?.data.length)).toBe(3);
  await page.getByRole("button", {name:"1M, 1 month",exact:true}).click();
  await expect(page.getByRole("button", {name:"1M, 1 month",exact:true})).toHaveAttribute("aria-pressed","true");
  await assertFits(page);
  await page.evaluate(() => globalThis.fixtureApp.renderDetail());
  await expect(receipts).toHaveAttribute("open","");
  expect(calls).toEqual([["?keys=en.28.psa.6", undefined]]);
  expect(other).toHaveLength(0);
  await page.evaluate(() => {
    const {state,renderDetail} = globalThis.fixtureApp;
    state.detailValuationContext = { ...state.detailValuationContext, grade: "7" };
    renderDetail();
  });
  await expect.poll(() => calls.length).toBe(2);
  await expect(receipts).toHaveCount(0);
  await expect(page.locator(".slab-market-estimate")).toHaveCount(0);
  expect(errors).toEqual([]);
});


test("the bundled guide has a separate EUR history with no provider request or slab repricing", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-16T22:00:00Z"));
  const reads = [];
  await page.route("**/api/cards?guideShard=*", route => { reads.push(route.request().url()); return route.abort(); });
  let shards = 0;
  await page.route("**/assets/cardmarket/01.json", route => {
    shards++;
    return route.fulfill({ path: root + "assets/cardmarket/01.json", contentType:"application/json" });
  });
  await openCatalog(page, { id:"swsh7-215", name:"Umbreon VMAX", number:"215/203", set:"Evolving Skies",
    externalIds:{ cardmarket:574273 }, cardState:"graded", gradingCompany:"PSA", grade:"10", gradeQualifier:"" });
  const guide = page.locator(".cardmarket-guide");
  const primary = page.locator(".exact-sold-value > strong");
  const price = await primary.innerText();
  expect(shards).toBe(0);
  await page.locator(".sold-price-details > summary").click();
  await guide.locator(":scope > summary").click();
  await expect(guide.locator(".reference-chart svg").first()).toBeVisible();
  const dates = guide.locator(".reference-dates").first();
  await dates.locator("summary").click();
  await expect(dates.locator("dd").first()).toContainText("€");
  expect(await dates.locator("dt").count()).toBeGreaterThanOrEqual(70);
  await expect(primary).toHaveText(price);
  expect(shards).toBe(1);
  expect(reads).toEqual([]);
});

test("reported Japanese prices use the shared archive read without changing the verified sales chart", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-16T22:00:00Z"));
  const reads = [];
  const row = { name:"Umbreon VMAX", set:"Eevee Heroes", number:"95/69", language:"ja", year:2021,
    edition:"unlimited", finish:"holofoil", special:"", source:"site_s", currency:"JPY", grader:"PSA", grade:"10",
    qualifier:"", path:"/card/pokemon/eevee-heroes/95-umbreon-vmax-psa-10-japanese-f6aea4cc",
    points:[["2026-12-15",700000],["2026-12-16",710000]] };
  await page.route("**/api/market-sales?keys=*", route => {
    reads.push(new URL(route.request().url()).searchParams.get("keys"));
    return route.fulfill({json:{sales:[],references:{"ja.95.psa.10":[row,{...row, grade:"9"}]}}});
  });
  await openCatalog(page, { id:"tcgdex:ja:S6a-095", name:"Umbreon VMAX", set:"Eevee Heroes", language:"ja",
    number:"095/069", cardState:"graded", gradingCompany:"PSA", grade:"10", gradeQualifier:"" });
  const details = page.locator('[data-detail-tool="market-references"]');
  await details.locator(":scope > summary").click({ timeout:4000 });
  await expect(details.locator("b")).toHaveText("¥710,000");
  await expect(details.getByRole("link",{name:"Renaiss Index"})).toHaveAttribute("href","https://index.renaissos.com" + row.path);
  await expect(details.locator("svg")).toBeVisible();
  await expect(page.locator("#cardPriceHistory")).not.toContainText("710");
  await expect(page.locator(".exact-sold-value")).not.toContainText("710");
  expect(reads).toEqual(["ja.95.psa.10"]);
});

test("a sealed product shows attributed dated store offers only for its product ID", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-16T22:00:00Z"));
  const row = {source:"tcgprices",sku:"644298",name:"Mega Evolution Booster Box",market:"US",currency:"USD",language:"en",
    points:[["2026-12-16",27999,20]]};
  await page.route("**/api/market-sales?keys=sealed.644298", route =>
    route.fulfill({json:{sales:[],references:{"sealed.644298":[row,{...row,sku:"244290"}]}}}));
  await openDetail(page, { id:"sealed:20", name:row.name, set:"Mega Evolution", externalIds:{tcgplayer:644298}, number:"",
    cardState:"sealed", condition:"Sealed", variant:"Sealed product", productType:"Booster Box" });
  const details = page.locator('[data-detail-tool="market-references"]');
  await details.locator(":scope > summary").click({ timeout:4000 });
  await expect(details.locator("b")).toHaveText("$279.99");
  await expect(details).toContainText("20 stores");
  await expect(details.getByRole("link",{name:/TCG Prices/})).toHaveAttribute("href","https://tcgprices.app/data");
  await expect(page.locator("#cardPriceHistory")).not.toContainText("279.99");
});


test("a Japanese slab can inspect separate shop asks without a second request or a new comp", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-16T14:00:00Z"));
  const reads = [];
  const tokyo = {source:"tokyo", code:"M4", language:"ja", name:"メガゲッコウガex", number:"120",
    currency:"JPY", asOf:"2026-12-16", points:[["2026-12-13",41000],["2026-12-16",39800]], stock:"×", buyback:28000};
  await page.route("**/api/market-sales?keys=*", route => {
    reads.push(new URL(route.request().url()).searchParams.get("keys"));
    return route.fulfill({json:{buckets:{"ja.120.psa.10":[],"tokyo.m4.120":[]},references:{"tokyo.m4.120":[tokyo]}}});
  });
  await openCatalog(page, { id:"tcgdex:ja:M4-120", name:tokyo.name, set:"ニンジャスピナー", language:"ja",
    number:"120/083", cardState:"graded", gradingCompany:"PSA", grade:"10", gradeQualifier:"" });
  const details = page.locator('[data-detail-tool="shop-references"]');
  await details.locator(":scope > summary").click({timeout:4000});
  await expect(details).toContainText("Ungraded shop prices");
  await expect(details.locator("b")).toHaveText("¥39,800");
  await expect(details).toContainText("Out of stock");
  await expect(details).toContainText("Buyback offer · ¥28,000");
  await expect(details.getByRole("link",{name:"Tokyo Card Report"})).toHaveAttribute("href","https://tokyocardreport.com/prices/");
  await expect(page.locator(".exact-sold-value")).not.toContainText("39,800");
  expect(reads).toEqual(["ja.120.psa.10,tokyo.m4.120"]);
});


test("multi-year guides are on demand, isolate currencies and keep timeframe changes local", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T22:00:00Z"));
  const days = Array.from({length:1043},(_,i)=> new Date(Date.UTC(2024,1,8+i)).toISOString().slice(0,10));
  const data = {
    product: {language:"en", number:"215/203", names:["Umbreon VMAX"], sets:["Evolving Skies"], variant:null},
    days, through:days.at(-1), copies: {
      holo:{tcgplayer:days.map((_,i)=>i === days.length-1 ? null : 2000+i),
        cardmarket:days.map((_,i)=>i < 980 ? null : 1700+i/10)},
      "first-edition-holo":{tcgplayer:days.map(()=>9999)},
    },
  };
  let loads = 0;
  await page.route("**/api/market-sales?guide=*", route => {
    loads++;
    expect(new URL(route.request().url()).search).toBe("?guide=t246723");
    return route.fulfill({json:data});
  });
  await openCatalog(page,{ id:"swsh7-215", name:"Umbreon VMAX", number:"215/203", set:"Evolving Skies",
    externalIds:{tcgplayer:246723}, cardState:"graded", gradingCompany:"PSA", grade:"10",gradeQualifier:"" });
  const guide = page.locator(".product-guide");
  const primary = page.locator(".exact-sold-value > strong");
  const before = await primary.textContent();
  expect(loads).toBe(0);
  await page.getByRole("button",{name:"Raw market",exact:true}).click({ timeout:4000 });
  await expect(guide.locator(".market-guide-value b")).toHaveText("$3,041.00");
  await expect(guide.locator("figcaption")).toContainText("Feb 8, 2024");
  await expect(guide.locator(".reference-dates summary")).toHaveText("1,042 daily prices");
  await guide.locator(".reference-dates summary").click();
  await guide.getByRole("button",{name:"Show earlier prices"}).click();
  await expect(guide.locator("dl dt")).toHaveCount(80);
  const month = guide.locator('[data-range="1m"]');
  await month.click();
  await expect(month).toHaveAttribute("aria-pressed","true");
  await expect(guide.locator("figcaption")).not.toContainText("2024");
  await month.press("End");
  await expect(guide.locator("figcaption")).toContainText("2024");
  await guide.getByLabel("Guide market").selectOption("1");
  await expect(guide.locator(".market-guide-value b")).toHaveText("€1,804.20");
  await expect(guide.getByRole("link",{name:"CardCorpus"})).toHaveAttribute("href","https://www.cardcorpus.com/docs/prices");
  await expect(guide).not.toContainText("9,999");
  await expect(primary).toHaveText(before);
  expect(loads).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("an exact catalog ID can load an ungraded guide while a matching slab report stays separate", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T18:00:00Z"));
  const reads = [];
  const row = {name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",language:"en",year:2021,
    edition:"unlimited",finish:"holofoil",special:"",source:"site_a",currency:"USD",grader:"PSA",grade:"10",
    qualifier:"",path:"/card/pokemon/evolving-skies/215-umbreon-vmax-psa-10-c0663a17",
    points:[["2026-12-13",315000],["2026-12-15",320000]]};
  await page.route("**/api/market-sales?keys=*", route => route.fulfill({json:{
    sales:[],references:{"en.215.psa.10":[row,{...row,grade:"9"},{...row,qualifier:"OC"},{...row,language:"ja"}]}
  }}));
  await page.route("**/api/market-sales?guide=*", route => {
    reads.push(new URL(route.request().url()).searchParams.get("guide"));
    return route.fulfill({json:{product:{language:"en",number:row.number,names:[row.name],sets:[row.set]},
      days:["2026-12-14","2026-12-15"],through:"2026-12-15",copies:{holo:{tcgplayer:[1288,1411]}}}});
  });
  await openCatalog(page,{id:"tcgdex:en:swsh7-215",name:row.name,set:row.set,number:row.number,
    externalIds:{tcgdex:"swsh7-215"},cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  const report = page.locator('[data-detail-tool="market-references"]');
  await report.locator(":scope > summary").click({timeout:4000});
  await expect(report.locator("b")).toHaveText("$3,200.00");
  expect(reads).toEqual([]);
  const guide = page.locator(".product-guide");
  await page.getByRole("button",{name:"Raw market",exact:true}).click();
  await expect(guide.locator("b")).toHaveText("$1,411.00");
  expect(reads).toEqual(["d.en.swsh7-215"]);
  await expect(page.locator(".exact-sold-value")).not.toContainText(/3,200|1,411/);
  await expect(page.locator("#cardPriceHistory")).not.toContainText(/3,200|1,411/);
});

test("recovered sales populate the selected promo and keep another product off the chart", async ({page}) => {
  const requests = [], paid = [];
  const common = {name:"Pikachu",set:"Temporal Forces",number:"051/162",language:"en",finish:"cosmos_holofoil",
    edition:"unlimited",grader:"PSA",grade:"9",qualifier:"",venue:"collectorcrypt",saleType:"purchase",currency:"USDC",
    usdRate:1,printingSource:"cardcorpus",setYear:2024,year:2026,sku:"673358",special:"cosmos-holo-pokemon-day-2026-stamp"};
  const rows = ["a","b","c","d"].map((id, i) => ({...common, id:id.repeat(87)+":2",mint:id.repeat(44),
    soldAt:new Date(Date.now() - (i+1)*86400000).toISOString().replace(/\.\d+Z$/,"Z"),
    micros:[16,17,18,900][i] * 1e6, ...(i === 3 ? {sku:"599656",special:"cosmos-holo"} : {})}));
  await page.route("**/api/market-sales?keys=*", route => {
    const req = route.request();
    requests.push([new URL(req.url()).searchParams.get("keys"),req.headers().authorization]);
    return route.fulfill({json:{sales:rows}});
  });
  await page.route("**/api/sales?*", route => {
    paid.push(route.request().url());
    return route.fulfill({json:{sales:[]}});
  });
  await openDetail(page, {id:"pokemon-day-2026", name:common.name, set:common.set, number:common.number,
    cardState:"graded", gradingCompany:"PSA", grade:"9", gradeQualifier:"", referencePrice:null,
    condition:null, pricingStatus:"unavailable", release:"2024-03-22", externalIds:{tcgplayer:673358},
    finish:common.finish, variant:"Cosmos Holofoil"});
  await expect(page.locator(".collection-price")).toContainText("Mica Price");
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("$17.00");
  await expect(page.locator(".direct-sales,.owned-banner,.slab-market-estimate")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => globalThis.fixtureApp.chartInstance?.data.datasets[0]?.data.map(p=>p.y))).toEqual([18,17,16]);
  await expect(page.locator(".collection-price")).not.toContainText("900");
  expect(requests).toEqual([["en.sku673358.psa.9",undefined]]);
  expect(paid).toEqual([]);
});

test("a raw archive is a different chart, survives a refresh and keeps multi-year controls and the cursor usable", async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  let reads=0;
  const paid=[];
  await page.route("**/api/market-sales?guide=*",route=>{
    reads++;
    return route.fulfill({json:{
      product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},
      archive:{credit:"TCGdex",currency:"USD",unit:"cents"},
      days:["2024-02-08","2024-02-09","2026-12-15","2026-12-16"],through:"2026-12-16",
      copies:{holo:{averages:[["2022-11-12",30890],["2022-11-13",31000],["2024-02-08",101]],
        tcgplayer:[443,505,910,965],cardmarket:[260,280,620,650]}},
    }});
  });
  await page.route(/\/api\/(?:pricing|sales|price-history|prices)(?:[/?]|$)/,route=>{
    paid.push(route.request().url());
    return route.abort();
  });
  await openDetail(page,{id:"swsh7-215",name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",
    externalIds:{tcgplayer:246723},cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  const raw = page.getByRole("button",{name:"Raw market",exact:true});
  const selected = page.locator("#selectedHistory");
  const guide = page.locator("#guideHistory");
  const saved = await page.locator(".exact-sold-value > strong").textContent();
  await expect(guide).toBeHidden();
  await raw.click();
  await expect(selected).toBeHidden();
  const usd=guide.locator('[data-guide="USD"]'), eur=guide.locator('[data-guide="EUR"]');
  const slider=usd.getByRole("slider");
  await expect(guide.getByLabel("Guide market")).toHaveCount(0);
  await expect(slider).toHaveAttribute("aria-valuetext",/Dec 16, 2026.*965/);
  await expect(eur.getByRole("slider")).toHaveAttribute("aria-valuetext",/Dec 16, 2026.*650/);
  expect(await slider.evaluate(el=>getComputedStyle(el).color))
    .not.toBe(await eur.getByRole("slider").evaluate(el=>getComputedStyle(el).color));
  await slider.press("Home");
  // Simulate a stationary pointer crossing either plot as keyboard focus
  // scrolls the chart into view. An explicit press takes control again.
  for (const plot of [slider,eur.getByRole("slider")]) {
    const event = {pointerType:"mouse",clientX:1400,buttons:0};
    await plot.dispatchEvent("pointermove",event);
    await plot.dispatchEvent("pointerleave",event);
  }
  await expect(usd.locator("b")).toHaveText("$308.90");
  await expect(guide.locator(".source-credit,.guide-sources,a")).toHaveCount(0);
  await expect(guide).not.toContainText(/CardCorpus|TCGdex|Sutton/);
  await expect(eur.locator("b")).toHaveText("—");
  await expect(slider).toHaveAttribute("aria-valuetext",/Nov 12, 2022.*Historical average/);
  await slider.press("ArrowRight");
  await expect(usd.locator("b")).toHaveText("$310.00");
  await slider.press("ArrowRight");
  await expect(usd.locator("b")).toHaveText("$443.00");
  await expect(eur.locator("b")).toHaveText("€260.00");
  await slider.dispatchEvent("pointerdown",{pointerType:"touch",buttons:1,clientX:1400});
  await expect(usd.locator("b")).toHaveText("$965.00");
  await expect(eur.locator("b")).toHaveText("€650.00");
  await expect(usd.locator("figcaption")).not.toContainText("%");
  await expect(slider).toHaveAttribute("aria-valuemax","5");
  await expect(usd.locator(".guide-scale svg > g")).toHaveCount(3);
  const three=guide.locator('[data-range="3y"]');
  await three.click();
  for(const plot of [usd,eur]) await expect(plot.locator("figcaption")).not.toContainText("2022");
  await page.evaluate(()=>globalThis.fixtureApp.renderDetail());
  await expect(three).toHaveAttribute("aria-pressed","true");
  await expect(raw).toHaveAttribute("aria-pressed","true");
  await guide.locator('[data-range="all"]').click();
  await expect(usd.locator("figcaption")).toContainText("Nov 2022");
  await expect(eur.locator("figcaption")).toContainText("Feb 2024");
  for (const plot of [usd,eur]) {
    await expect(plot.locator(".price-ticks span").first()).toBeVisible();
    await expect(plot.locator(".date-ticks")).toContainText("Dec 2026");
  }
  await expect(three).toHaveCount(1);
  await page.getByRole("button",{name:"PSA 10 sales",exact:true}).click();
  await expect(guide).toBeHidden();
  await expect(selected).toBeVisible();
  await expect(page.locator(".exact-sold-value > strong")).toHaveText(saved);
  await raw.click();
  await expect(eur.locator("b")).toHaveText("€650.00");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(reads).toBe(1);
  expect(paid).toEqual([]);
});

test("retrying an unavailable history only retries the public guide", async ({page})=>{
  let calls=0;
  await page.route("**/api/market-sales?guide=*", route=>{
    if (++calls===1) return route.fulfill({status:503});
    return route.fulfill({json:{product:{language:"en",number:"4/102",names:["Charizard"],sets:["Base Set"]},
      days:["2024-08-05"],through:"2024-08-05",copies:{"unlimited-holo":{tcgplayer:[237]}}}});
  });
  await openDetail(page, {externalIds:{tcgplayer:42382}});
  await page.getByRole("button",{name:"Raw market",exact:true}).click();
  const raw=page.locator("#guideHistory");
  await raw.getByRole("button",{name:"Try again"}).click();
  await expect(raw.locator("b")).toHaveText("$237.00");
  expect(calls).toBe(2);
});

test("All time restores older exact receipts without repricing the slab or reviving corrections", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  const validatedContext = {
    clientId:"base1-4", name:"Charizard", set:"Base Set", number:"4/102",
    language:"en", variant:"Holofoil", finish:"holofoil", edition:"unlimited", promoType:"none",
    grader:"PSA", grade:"10", gradeQualifier:"", currency:"USD", providerCardId:"99999",
    canonicalValidated:true, completedSaleValidated:true,
  };
  function sale(id, amount, soldAt) {
    return {
      provider:"pkmnprices", providerSaleId:id, source:"ebay", sourceUrl:"https://www.ebay.com/itm/"+id,
      attribution:"exact", evidenceKind:"completed_sale", saleType:"auction", gradingCompany:"PSA",
      grade:"10", gradeQualifier:"", printing:"Holofoil", language:"English", currency:"USD", amount, soldAt,
    };
  }
  const stored = {
    contextValidated:true, verifiedExactSold:true, currency:"USD", gradingCompany:"PSA", grade:"10",
    gradeQualifier:"", recordedAt:"2023-04-03T10:00:00Z", amount:900, contributingEvidenceIds:["ebay:500000000003"],
    saleEvidence:{ salesStatus:"live", validatedContext, retrievedAt:"2023-04-03T10:00:00Z",
      sales:[sale("500000000001",421,"2018-05-30"),sale("500000000002",500,"2022-03-28"),
        sale("500000000003",904,"2023-04-01")] },
  };
  const latest = {
    salesStatus:"live", validatedContext, retrievedAt:"2026-12-16T06:00:00Z",
    correctionsThrough:"2026-12-16T05:00:00Z", correctedSaleIds:["500000000003"],
    sales:[sale("500000000004",1245,"2026-12-15")],
  };
  const paid = [];
  await page.route("**/api/market-sales?*",route=>route.fulfill({json:{sales:[]}}));
  await page.route(/\/api\/(?:pricing|sales|price-history|prices)(?:[/?]|$)/,route=>{
    paid.push(route.request().url());
    return route.abort();
  });
  await openDetail(page,{cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:"",
    gradedValuations:[stored],exactSaleEvidence:latest});
  const chart = page.locator("#cardPriceHistory");
  const plotted=()=>page.evaluate(() => fixtureApp.chartInstance?.data.datasets[0].data.filter(p=>p.y!=null).map(p=>p.y));
  await expect(chart.locator("canvas")).toHaveAccessibleName(/3 recorded sales/);
  await expect.poll(plotted).toEqual([421,500,1245]);
  await chart.getByRole("button",{name:/5 years/}).click();
  await expect(chart.locator("canvas")).toHaveAccessibleName(/2 recorded sales/);
  await expect.poll(plotted).toEqual([500,1245]);
  await chart.getByRole("button",{name:"All time"}).click();
  await expect(chart.locator("canvas")).toHaveAccessibleName(/3 recorded sales/);
  await expect(page.locator(".exact-sold-value > strong")).toHaveText("$1,245.00");
  expect(paid).toEqual([]);
});

test("on-demand grade trends keep the selected slab, separate labels and never request paid comps", async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  const calls=[], paid=[];
  const matrix={
    "PSA 10":[["2022-01-09",48350,3,90,"median"],["2023-07-09",56000,1,1095,"last"],["2026-12-13",80000,8,30,"median"]],
    "CGC 10":[["2026-10-22",9181,1,1095,"last"]],
    "CGC Pristine 10":[["2025-03-23",27500,3,180,"median"],["2026-12-14",37000,4,365,"median"]],
    RAW:[["2023-10-22",8204,3,365,"median"]],
  };
  await page.route("**/api/market-sales?trend=*",async route=>{
    const params=new URL(route.request().url()).searchParams, track=params.get("track");
    expect(params.get("trend")).toBe("t246723");
    expect(params.get("print")).toBe("unlimited-holo");
    calls.push(track);
    return route.fulfill({json:{
      product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},
      currency:"USD", variant:"holo", track, available:Object.keys(matrix), points:matrix[track] || [],
      ...(track === "PSA 10" ? {daily:[["2024-10-01",52300,1],["2026-12-14",71225,2]]} : {}),
    }});
  });
  await page.route(/\/api\/(?:pricing|sales|price-history|prices)(?:[/?]|$)/,route=>{
    paid.push(route.request().url());
    return route.abort();
  });
  await openDetail(page,{id:"swsh7-215",name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",
    externalIds:{tcgplayer:246723},cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  const chart=page.locator("#trendHistory"), primary=page.locator(".exact-sold-value > strong");
  const before=await primary.textContent();
  // A single archive read fills the first chart, then supplies the trend.
  const view=page.getByRole("button",{name:"Market trend",exact:true});
  await expect.poll(()=>calls).toEqual(["PSA 10"]);
  await view.click();
  const selector=chart.getByLabel("Compare market grades");
  await expect(selector).toHaveValue("PSA 10");
  await expect(chart.getByRole("link",{name:"Prices by PokeInvest"})).toHaveAttribute("href","https://www.pokeinvest.io");
  const slider=chart.getByRole("slider");
  await expect(slider).toHaveAttribute("aria-valuetext",/Dec 13, 2026.*800.*Median.*8 sales in 30 days/);
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext",/Jan 9, 2022.*483.50/);
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext",/Jul 9, 2023.*Last sale/);
  await expect(chart.locator("summary, .trend-kind, .reference-dates")).toHaveCount(0);
  await expect(chart.locator(".estimate-label")).toHaveText("Estimates");
  await expect(slider).toHaveAttribute("aria-valuemax","2");
  await expect(chart.locator("svg > g")).toHaveCount(0);
  await chart.locator('[data-range="3y"]').click();
  await expect(slider).toHaveAttribute("aria-valuemax","0");
  await chart.locator('[data-range="all"]').click();
  await selector.selectOption("CGC 10");
  await expect(chart.locator("b")).toHaveText("$91.81");
  await expect(chart.getByRole("button",{name:"Daily sales"})).toBeHidden();
  await selector.selectOption("CGC Pristine 10");
  await expect(chart.locator("b")).toHaveText("$370.00");
  await page.evaluate(()=>globalThis.fixtureApp.renderDetail());
  await expect(selector).toHaveValue("CGC Pristine 10");
  await expect(chart.locator("b")).toHaveText("$370.00");
  await selector.selectOption("RAW");
  await expect(chart.locator("b")).toHaveText("$82.04");
  await selector.selectOption("PSA 10");
  await expect(chart.locator("b")).toHaveText("$800.00");
  await page.getByRole("button",{name:"PSA 10 sales",exact:true}).click();
  await expect(chart).toBeHidden();
  await expect(primary).toHaveText(before);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  expect(calls).toEqual(["PSA 10","CGC 10","CGC Pristine 10","RAW"]);
  expect(paid).toEqual([]);
});

test("missing exact market grade stays blank until the user selects another, then ignores a late reply", async ({page})=>{
  let resolve;
  const gate=new Promise(r=>{resolve=r;});
  let late;
  const sent=new Promise(r=>{late=r;});
  await page.route("**/api/market-sales?trend=*",async route=>{
    const track=new URL(route.request().url()).searchParams.get("track");
    if(track==="PSA 9") await gate;
    await route.fulfill({json:{
      product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},
      currency:"USD",variant:"holo",track,available:["PSA 9","BGS Black Label 10"],
      points:track==="PSA 10"?[]:[["2022-04-03",track==="PSA 9"?2300:12125,3,180,"median"]],
    }});
    if(track==="PSA 9")late();
  });
  await openDetail(page,{id:"swsh7-215",name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",
    externalIds:{tcgplayer:246723},cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  await page.getByRole("button",{name:"Market trend",exact:true}).click();
  const chart=page.locator("#trendHistory"), selector=chart.getByLabel("Compare market grades");
  await expect(chart).toContainText("No estimates for PSA 10");
  await expect(chart.getByRole("slider")).toHaveCount(0);
  await selector.selectOption("PSA 9");
  await selector.selectOption("BGS Black Label 10");
  await expect(chart.locator("b")).toHaveText("$121.25");
  resolve();
  await sent;
  await expect(chart.getByRole("slider")).toHaveAccessibleName("BGS Black Label 10 market estimates");
  await expect(chart.locator("b")).toHaveText("$121.25");
});

test("All time surfaces longer cached grade history without authorizing a lookup",async ({page})=>{
  const requests=[];
  await page.route("**/api/market-sales?trend=*",route=>{
    requests.push(route.request().headers().authorization);
    return route.fulfill({json:{
      product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},
      currency:"USD",variant:"holo",track:"PSA 10",available:["PSA 10"],starts:["2022-07-03"],
      raw:{product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},variant:"holo",first:"2021-08-31"},
      points:[["2022-07-03",40050,3,180,"median"],["2023-08-31",80350,4,90,"median"]],
    }});
  });
  await openCatalog(page,{id:"swsh7-215",name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",
    externalIds:{tcgplayer:246723},cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  await page.locator('#cardHistoryRange [data-range="all"]').click();
  const earlier=page.locator("#selectedHistory .history-earlier");
  await expect(earlier).toContainText("PSA 10 estimates from Jul 2022");
  const rawStamp = page.getByRole("button",{name:"Raw market",exact:true}).locator("small");
  await expect(rawStamp).toHaveText("From Aug 2021");
  await expect(page.getByRole("button",{name:"Market trend",exact:true}).locator("small")).toHaveText("From Jul 2022");
  await page.locator('#cardHistoryRange [data-range="1m"]').click();
  await expect(earlier).toBeHidden();
  await expect(rawStamp).toBeHidden();
  await page.locator('#cardHistoryRange [data-range="all"]').click();
  await earlier.getByRole("button").click();
  await expect(page.locator("#trendHistory").getByRole("slider")).toBeVisible();
  await expect(page.locator("#trendHistory figcaption")).toContainText("Jul 3, 2022");
  expect(requests).toEqual([undefined]);
});

test("All time offers the dated raw archive even where a slab series is absent", async ({page})=>{
  const hits=[];
  await page.route("**/api/market-sales?guide=*", route=>{
    hits.push(route.request().url());
    return route.fulfill({status:404,json:{}});
  });
  await page.route("**/api/market-sales?trend=*", route=>route.fulfill({status:404,json:{
    error:"No chart for this printing",
    raw:{product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},
      variant:"holo",first:"2021-08-31"}
  }}));
  await openCatalog(page,{id:"swsh7-215",name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",
    externalIds:{tcgplayer:246723},cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  await page.locator('#cardHistoryRange [data-range="all"]').click();
  const raw=page.getByRole("button",{name:"Raw market",exact:true});
  await expect(raw).toHaveAccessibleDescription("From Aug 2021");
  await expect(page.locator('[data-history-source="trend"] small')).toHaveCount(0);
  await expect(page.locator("#selectedHistory .history-earlier")).toHaveCount(0);
  expect(hits).toHaveLength(0);
});

test("a nearly expired CDN hit never freezes newly ingested receipts for another half hour", async ({page})=>{
  const key="en.215.psa.10";
  let reads=0;
  await page.route("**/api/market-sales?keys="+key,route=>{
    reads++;
    return route.fulfill({headers:{Age:reads===1?"285":"0"},json:{sales:reads===1?[]:[{id:"new"}]}});
  });
  await openDetail(page);
  const proof=await page.evaluate(async k=>{
    const {loadMarketBuckets,publicMarketBuckets}=globalThis.fixtureApp;
    const previous=Date.now;
    const start=Date.now();
    try {
      const read=async delta=>{
        Date.now=()=>start+delta;
        loadMarketBuckets([k,k]);
        return (await publicMarketBuckets.get(k).result).map(row=>row.id);
      };
      return [await read(0),await read(14000),await read(16000),await read(300000)];
    } finally { Date.now=previous; }
  },key);
  expect(proof).toEqual([[],[],["new"],["new"]]);
  expect(reads).toBe(2);
});

test("late settlement receipts fill only missing days on the same slab's calendar", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  let proceed;
  const paused = new Promise(resolve => { proceed = resolve; });
  const sales = ["2026-11-11","2026-11-10","2026-11-09"].map((d,i) => ({
    id:"abc"[i].repeat(87)+":0", mint:"abc"[i].repeat(44), soldAt:d+"T05:00:00Z",
    name:"Umbreon VMAX", set:"Evolving Skies", year:2021, number:"215",
    language:"en", finish:"holofoil", edition:"unlimited", special:"",
    grade:i===2?"9":"10", qualifier:"", grader:"PSA",saleType:"purchase",
    venue:"collectorcrypt",currency:"USDC",micros:(3001+i)*1000000,usdRate:1,
  }));
  await page.route("**/api/market-sales?keys=*",async route=>{
    await paused;
    return route.fulfill({json:{sales}});
  });
  await page.route("**/api/market-sales?trend=*",route=>{
    const track=new URL(route.request().url()).searchParams.get("track");
    return route.fulfill({json:{
      product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},
      currency:"USD",variant:"holo",track,available:["PSA 10","PSA 9","RAW"],
      points:[["2026-12-01",110111,3,90,"median"]],
      daily:[["2026-09-10",102000,2],["2026-11-10",184000,4]],
    }});
  });
  await openCatalog(page,{id:"swsh7-215",name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",release:"2021-08-27",
    externalIds:{tcgplayer:246723},cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  const trend=page.locator("#trendHistory"), summary=trend.locator("summary"), select=trend.locator("select").first();
  try {
    await page.getByRole("button",{name:"Market trend",exact:true}).click();
    await trend.getByRole("button",{name:"Daily sales"}).click();
    await expect(summary).toHaveText("6 sales · 2 days");
  } finally { proceed(); }
  await expect(summary).toHaveText("7 sales · 3 days");
  await summary.click();
  await expect(trend.locator("dl")).toContainText("Collector Crypt");
  await expect(trend.locator("dl")).toContainText("$1,840.00");
  await expect(trend.locator("dl")).not.toContainText("$3,002.00");
  await assertFits(page);
  for(const track of ["PSA 9","RAW"]) {
    await select.selectOption(track);
    await expect(summary).toHaveText("6 sales · 2 days");
    await expect(trend).not.toContainText("Collector Crypt");
  }
  await select.selectOption("PSA 10");
  await expect(summary).toHaveText("7 sales · 3 days");
});

for (const first of ["receipts","statistics"]) test(`the selected grade includes missing dates with ${first} arriving first`, async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  let proceed;
  const paused = new Promise(resolve => { proceed = resolve; });
  const sales = ["2026-11-11","2026-11-10","2026-11-09"].map((day,index) => ({
    id:"abc"[index].repeat(87)+":0", mint:"abc"[index].repeat(44), soldAt:day+"T05:00:00Z",
    name:"Umbreon VMAX", set:"Evolving Skies", year:2021, number:"215",
    language:"en", finish:"holofoil", edition:"unlimited", special:"",
    grade:index === 2 ? "9" : "10", qualifier:"", grader:"PSA",saleType:"purchase",
    venue:"collectorcrypt",currency:"USDC",micros:(3001+index)*1000000,usdRate:1,
  }));
  const reads=[];
  await page.route("**/api/market-sales?keys=*",async route=>{
    if (first === "statistics") await paused;
    return route.fulfill({json:{sales}});
  });
  await page.route("**/api/market-sales?trend=*",async route=>{
    reads.push(route.request().headers().authorization);
    if (first === "receipts") await paused;
    return route.fulfill({json:{
      product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},
      currency:"USD",variant:"holo",track:"PSA 10",available:["PSA 10"],
      points:[["2022-08-15",110111,3,90,"median"],["2022-10-01",116500,5,90,"median"]],
      daily:[["2026-09-10",102000,2],["2026-11-10",184000,4]],
    }});
  });
  await openCatalog(page,{id:"swsh7-215",name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",release:"2021-08-27",
    externalIds:{tcgplayer:246723},cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  const chart=page.locator("#cardPriceHistory");
  const table=chart.locator(".history-values");
  try {
    await expect(chart.locator(".history-coverage")).toContainText(first === "receipts" ? "2 recorded sales" : "2 sale dates");
    await table.locator("summary").click();
    await table.locator("summary").focus();
  } finally { proceed(); }
  await expect(chart.locator(".history-coverage")).toContainText("Daily median · 3 sale dates");
  await expect(table.locator("summary")).toBeFocused();
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(table.locator("tbody tr").first()).toContainText("PokeInvest · daily median · 2 sales");
  await expect(table.locator("tbody")).toContainText("$3,002.00");
  await expect(table.locator("tbody")).not.toContainText("$1,840.00");
  await expect(table.locator("tbody")).not.toContainText("$3,003.00");
  await expect(chart).not.toContainText("$1,101.11");
  await expect(chart.getByRole("link",{name:"Prices by PokeInvest"})).toBeVisible();
  await expect(page.locator("#selectedHistory .history-earlier")).toContainText("PSA 10 estimates from Aug 2022");
  await expect(page.locator(".exact-sold-value").first()).toContainText("$3,001.00");
  await chart.locator('[data-range="1m"]').click();
  await expect(chart.locator(".history-coverage")).toHaveCount(0);
  await chart.locator('[data-range="all"]').click();
  await expect(chart.locator(".history-coverage")).toContainText("3 sale dates");
  expect(reads).toEqual([undefined]);
  await assertFits(page);
});

test("dense graded history can switch to each daily median without changing the price or range", async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  const daily=Array.from({length:60},(_,i)=>[
    new Date(Date.UTC(2026,9,10+i)).toISOString().slice(0,10),10000+100*i,3]);
  await page.route("**/api/market-sales?keys=*",route=>route.fulfill({json:{sales:[]}}));
  await page.route("**/api/market-sales?trend=*",route=>route.fulfill({json:{
    product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},
    currency:"USD",variant:"holo",track:"PSA 10",available:["PSA 10"],daily,
    points:[["2022-08-15",999500,3,90,"median"]],
  }}));
  await openDetail(page,{id:"swsh7-215",name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",release:"2021-08-27",
    externalIds:{tcgplayer:246723},cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  const chart=page.locator("#cardPriceHistory");
  const price=page.locator(".exact-sold-value > strong").first();
  const before=await price.textContent();
  const button=chart.locator("[data-history-daily]");
  await expect(button).toHaveText("Show daily prices");
  await expect(chart.locator(".history-period-change")).toContainText("+$56.00");
  await expect(chart.locator("canvas")).toHaveAccessibleName(/7-day average of daily medians/);
  await expect(chart.locator("canvas")).toHaveAccessibleName(/60 sale dates/);
  await expect(chart.locator("tbody")).toHaveCount(0);
  await button.press("Enter");
  await expect(button).toBeFocused();
  await expect(button).toHaveText("Show 7-day average");
  await expect(chart.locator(".history-period-change")).toContainText("+$59.00");
  const plotted = await page.evaluate(()=>fixtureApp.chartInstance.data.datasets[0].data.map(p=>p.y));
  expect(plotted).toEqual(daily.map(d=>d[1]/100));
  await expect(chart.locator('[data-range="all"]')).toHaveAttribute("aria-pressed","true");
  await button.click();
  await chart.locator('[data-range="1m"]').click();
  await expect(button).toHaveCount(0);
  await expect(chart.locator("canvas")).toHaveAccessibleName(/Daily median/);
  await chart.locator('[data-range="all"]').click();
  await expect(button).toHaveText("Show daily prices");
  await expect(price).toHaveText(before);
  await assertFits(page);
});

for (const signedIn of [true,false]) {
  test("historical sale calendar respects sign-in and printing · " + (signedIn ? "member" : "guest"), async ({page}) => {
    await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
    const calls=[];
    await page.route("**/api/market-sales?keys=*",route=>route.fulfill({json:{sales:[]}}));
    await page.route("**/api/market-sales?trend=*",route=>route.fulfill({status:404,json:{stored:true}}));
    await page.route("**/api/market-sales?calendar=*", route=>{
      const req=route.request(), query=new URL(req.url()).searchParams;
      const track = query.get("track");
      calls.push([query.get("calendar"),query.get("print"),track,req.headers().authorization]);
      return route.fulfill({json:{
        product:{set:"english/neo-discovery",card:"1",language:"en",number:"1/75",names:["Espeon"],sets:["Neo Discovery"]},
        variant:"first-edition-holo",currency:"USD",track,through:"2026-11-30",
        starts:{"PSA 10":"2021-01-28","PSA 9":"2024-10-15"},
        days:track==="PSA 10" ? [["2021-01-28",150000,1],["2024-10-01",255000,2],["2026-08-05",570000,1]] :
          [["2024-10-15",35000,1],["2025-12-01",58000,1]],
      }});
    });
    await openCatalog(page,{id:"neo2-1",name:"Espeon",set:"Neo Discovery",number:"1/75",release:"2001-06-01",
      variant:"1st Edition Holofoil",edition:"first_edition",externalIds:{tcgplayer:85316},
      cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""}, signedIn);
    const source = page.locator("#selectedHistory"), trend = page.locator("#trendHistory");
    if (signedIn) {
      await expect(source).toContainText("3 sale dates");
      await expect(source).toContainText("eBay via PkmnPrices");
    }
    await page.locator('[data-history-source="trend"]').click();
    if (!signedIn) {
      await expect(trend).toContainText("No market trend matches");
      expect(calls).toEqual([]);
      return;
    }
    await expect(trend.locator("summary")).toHaveText("4 sales · 3 days");
    await expect(trend).toContainText("from 2021");
    await expect(trend).not.toContainText("Prices by PokeInvest");
    expect(calls).toEqual([["t85316","first-edition-holo","PSA 10","Bearer fixture"]]);
    const track=trend.locator("select").first();
    await track.selectOption("PSA 9");
    await expect(trend.locator("summary")).toHaveText("2 sales · 2 days");
    await track.selectOption("PSA 10");
    await expect(trend.locator("summary")).toHaveText("4 sales · 3 days");
    expect(calls.length).toBe(2);
    await assertFits(page);
  });
}

test("an earlier raw guide can be opened directly from All when there is no grade index", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  const product={language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"],variant:null};
  const raw={product,variant:"holo",first:"2021-08-31"};
  let requests=0;
  await page.route("**/api/market-sales?trend=*",route=>route.fulfill({status:404,json:{raw}}));
  await page.route("**/api/market-sales?guide=*",route=>{
    requests++;
    return route.fulfill({status:404,json:{}});
  });
  await openCatalog(page,{id:"swsh7-215",name:"Umbreon VMAX",set:"Evolving Skies",number:"215/203",
    externalIds:{tcgplayer:246723},cardState:"raw"});
  await page.locator('#cardHistoryRange [data-range="all"]').click();
  const earlier=page.locator("#selectedHistory .history-earlier button");
  await expect(earlier).toContainText("Ungraded prices from Aug 2021");
  expect(requests).toBe(0);
  await earlier.click();
  await expect(page.locator(".product-guide")).toContainText("No raw market history");
  await expect(page.locator('[data-history-source="raw"]')).toBeFocused();
  await page.locator('[data-history-source="selection"]').click();
  await expect(earlier).toHaveCount(0);
  expect(requests).toBe(1);
});

test("an unspecified finish is optional context only in the USD all-time raw guide", async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  await page.route("**/api/market-sales?guide=*",route => route.fulfill({json:{
    product:{language:"en",number:"106/203",names:["Altaria"],sets:["Evolving Skies"]},
    productGuide:{credit:"Will Sutton",currency:"USD",unit:"cents",values:[["2021-08-31",24],["2021-09-01",22]]},
    days:["2024-02-08","2026-12-15","2026-12-16"],through:"2026-12-16",
    copies:{"non-holo":{tcgplayer:[0.65,0.33,0.31],cardmarket:[0.51,0.28,0.25]}}
  }}));
  await openCatalog(page,{id:"swsh7-106",name:"Altaria",set:"Evolving Skies",number:"106/203",
    externalIds:{tcgplayer:246906},variant:"Non-Holo",finish:"non_holo"});
  const guide=page.locator("#guideHistory");
  const price=page.getByRole("status").filter({hasText:"Older matching price"}).getByText("$125.00",{exact:true});
  await expect(price).toHaveText("$125.00");
  await page.getByRole("button",{name:"Raw market",exact:true}).click();
  await guide.locator('[data-range="all"]').click();
  const extra=guide.getByText("2021 guide · Finish unspecified");
  await expect(guide.locator("figcaption")).not.toContainText("2021");
  await expect(guide.getByText("3 daily prices")).toBeVisible();
  const list=guide.getByLabel("Guide prices with unspecified finish");
  await expect(list).toBeHidden();
  await extra.click();
  await expect(list.locator("dd")).toHaveText(["$0.22","$0.24"]);
  await expect(price).toHaveText("$125.00");
  await guide.locator('[data-range="1y"]').click();
  await expect(extra).toHaveCount(0);
  await guide.locator('[data-range="all"]').click();
  await expect(extra).toBeVisible();
  await guide.getByLabel("Guide market").selectOption("1");
  await expect(extra).toHaveCount(0);
});

test("collection shows the seven-sale mean and return together, with grades and no audit panels", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-19T20:00:00Z"));
  const requests = [];
  await page.route("**/api/market-sales?*", route => route.fulfill({ json: { sales: [] } }));
  await page.route(/\/api\/(?:sales|pricing|prices|price-history)(?:[/?]|$)/, route => {
    const url = new URL(route.request().url());
    requests.push(url.searchParams.get("phase"));
    if (url.searchParams.get("phase") !== "population") return route.abort();
    const grades = [22247,9567,427,90,27,15,10,2,0,1].map((count, i) => ({ label:String(10-i), count }));
    return route.fulfill({ json: { population: { selectedCount:22247, grades } } });
  });
  const validatedContext = {
    clientId:"base1-4", name:"Charizard", set:"Base Set", number:"4/102",
    language:"en", variant:"Holofoil", finish:"holofoil", edition:"unlimited", promoType:"none",
    grader:"PSA", grade:"10", gradeQualifier:"", currency:"USD", providerCardId:"99999",
    canonicalValidated:true, completedSaleValidated:true,
  };
  // The latest, median, most recent seven and all eight must have different prices.
  const sales = [200,160,155,148,140,135,112,190].map((amount, i) => ({
    provider:"pkmnprices", providerSaleId:String(500000000000 + i), source:"ebay",
    sourceUrl:"https://www.ebay.com/itm/" + (500000000000 + i), attribution:"exact",
    saleType:"auction", gradingCompany:"PSA", grade:"10", gradeQualifier:"", printing:"Holofoil",
    language:"English", currency:"USD", amount, soldAt:"2026-12-" + (18 - i),
  }));
  await openDetail(page, {
    cardState:"graded", gradingCompany:"PSA", grade:"10", gradeQualifier:"",
    certificationNumber:"000214", notes:"Keep this note private", costBasis:100, price:200,
    exactSaleEvidence:{ salesStatus:"live", validatedContext, retrievedAt:"2026-12-19T19:00:00Z",
      sales:sales.reverse(), upstreamExclusions:[{id:"sensitive-row-999",reason:"context_mismatch"}] },
  }, true);
  const card = page.locator("#detailContent");
  await expect(card.locator(".collection-price > span")).toHaveText("Mica Price · USD");
  await expect(card.locator(".collection-price > strong")).toHaveText("$150.00");
  await expect(card.locator(".detail-performance strong")).toHaveText("+50%");
  await expect(card.locator(".detail-performance")).toContainText("+$50.00");
  const sold = card.getByRole("link", { name:/Sold on eBay/ });
  await expect(sold).toHaveAttribute("href", /LH_Sold=1/);
  expect((await sold.boundingBox()).height).toBeGreaterThanOrEqual(48);
  const population = card.getByRole("button", { name:/All PSA grades/ });
  await expect(population).toContainText("22,247");
  await expect(population).toHaveAttribute("aria-expanded", "false");
  await population.click();
  await expect(card.locator("#populationGrades tbody tr")).toHaveCount(10);
  await expect(card.locator("#populationGrades tr[aria-current] td")).toHaveText("22,247");
  await expect(card.locator("#populationGrades tbody tr").nth(8).locator("td")).toHaveText("0");
  await population.click();
  await expect(card.locator("#populationGrades")).toBeHidden();
  await expect(card.locator("#positionChart")).toHaveAccessibleName(/8 recorded sales/);
  await expect(card.locator(".sale-comps, .sold-price-details, #exactSaleEvidence, .slab-market-estimate, .history-values, .owned-banner, .identity-details, .transaction-list, #detailMoreToolsButton")).toHaveCount(0);
  await expect(card).not.toContainText(/Last matching sale|Last 5 sales|Your copy|Selected physical copy|Purchase value|More options|sensitive-row-999|Keep this note private/);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height:844 });
    const metrics = await card.evaluate(el => {
      const box = selector => el.querySelector(selector).getBoundingClientRect();
      return {
        width:document.documentElement.scrollWidth, priceEnd:box(".collection-price strong").right,
        buttonStart:box(".sold-actions a").left, toolbar:box(".detail-navigation").height,
        chartStart:box("#positionChart").top,
        priceSize:parseFloat(getComputedStyle(el.querySelector(".collection-price strong")).fontSize),
        returnSize:parseFloat(getComputedStyle(el.querySelector(".detail-performance strong")).fontSize),
      };
    });
    expect(metrics.width).toBeLessThanOrEqual(width);
    expect(metrics.priceEnd).toBeLessThanOrEqual(metrics.buttonStart);
    expect(metrics.toolbar).toBeLessThan(70);
    expect(metrics.chartStart).toBeLessThan(760);
    expect(metrics.priceSize).toBeGreaterThanOrEqual(width === 390 ? 38 : 28);
    expect(metrics.returnSize).toBeGreaterThanOrEqual(width === 390 ? 32 : 25);
  }
  await card.locator("#editCopyButton").click();
  await expect(page.locator("#editCertification")).toHaveValue("000214");
  await expect(page.locator("#editNotes")).toHaveValue("Keep this note private");
  await page.locator("#editCancel").click();
  await expect(card.locator(".collection-price > strong")).toHaveText("$150.00");
  expect(requests).toEqual(["population"]);
});

const savedRawCard = {
  id:"swsh7-215", name:"Umbreon VMAX", set:"Evolving Skies", number:"215/203",
  externalIds:{tcgplayer:246723}, price:125, costBasis:100, pricingStatus:"live",
  pricingUpdatedAt:"2026-12-18T12:00:00Z",
};
function rawCardDay(day, amount) {
  return {recordedAt:"2026-12-" + day, provider:"tcgplayer", condition:"Near Mint",
    finish:"holofoil", currency:"USD", amount};
}
async function rawDailyPreview(page, variant = "holo") {
  const requests = [], paid = [];
  await page.clock.setFixedTime(new Date("2026-12-19T18:00:00Z"));
  await page.route("**/api/market-sales?*", route => {
    const url = new URL(route.request().url());
    requests.push([Object.fromEntries(url.searchParams), !!route.request().headers().authorization]);
    return route.fulfill({json:{
      product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},
      currency:"USD", variant, track:"RAW", stored:true, available:["RAW"],
      points:[["2023-10-22",8204,3,365,"median"]],
      daily:[["2024-01-01",6080,1],["2026-12-15",12160,3]],
    }});
  });
  await page.route(/\/api\/(?:pricing|sales|prices|price-history)(?:[/?]|$)/, route => {
    paid.push(route.request().url());
    return route.abort();
  });
  return {requests,paid};
}

test("raw collection replaces a sparse chart with public daily sales while preserving the copy's value", async ({page}) => {
  const {requests,paid} = await rawDailyPreview(page);
  await openDetail(page, {...savedRawCard, priceHistory:[rawCardDay(18,125)]}, true);
  const tab = page.locator('[data-history-source="selection"]');
  await expect(tab).toHaveText("All raw sales");
  await expect(page.locator("#cardPriceHistory canvas")).toHaveAccessibleName(/Ungraded sales across all conditions/);
  const plotted = () => page.evaluate(() => fixtureApp.chartInstance?.data.datasets[0].data.filter(p => p.y != null).map(p => p.y));
  await expect.poll(plotted).toEqual([60.8,121.6]);
  expect(requests).toEqual([[{trend:"t246723", print:"unlimited-holo", track:"RAW"}, false]]);
  await page.locator('[data-history-source="trend"]').click();
  await expect(page.locator("#trendHistory select")).toHaveValue("RAW");
  await tab.click();
  await expect.poll(plotted).toEqual([60.8,121.6]);
  await expect(page.locator(".collection-price > strong")).toHaveText("$125.00");
  await expect(page.locator(".detail-performance strong")).toHaveText("+25%");
  expect(await page.evaluate(() => fixtureApp.state.detailCard.priceHistory.map(p => p.amount))).toEqual([125]);
  expect(paid).toEqual([]);
});

test("raw collection preserves existing condition-specific dates without any preview", async ({page}) => {
  const {requests,paid} = await rawDailyPreview(page);
  await openDetail(page, {...savedRawCard, priceHistory:[rawCardDay(14,92),rawCardDay(18,125)]}, true);
  await expect.poll(() => page.evaluate(() => fixtureApp.chartInstance?.data.datasets[0].data.map(p => p.y))).toEqual([92,125]);
  await expect(page.locator('[data-history-source="selection"]')).toHaveText("Card prices");
  expect(requests).toEqual([]);
  const toggle = page.locator(".raw-history-switch button");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed","true");
  await expect(page.locator("#cardPriceHistory canvas")).toHaveAccessibleName(/Ungraded sales across all conditions/);
  const plotted = () => page.evaluate(() => fixtureApp.chartInstance?.data.datasets[0].data.filter(p=>p.y!=null).map(p=>p.y));
  await expect.poll(plotted).toEqual([60.8,121.6]);
  await toggle.click();
  await expect.poll(plotted).toEqual([92,125]);
  await expect(toggle).toHaveAttribute("aria-pressed","false");
  await expect(page.locator('[data-history-source="selection"]')).toHaveText("Card prices");
  expect(requests).toEqual([[{trend:"t246723",print:"unlimited-holo",track:"RAW"},false]]);
  expect(paid).toEqual([]);
});

test("raw collection rejects public dates for a different finish", async ({page}) => {
  const {requests,paid} = await rawDailyPreview(page, "reverse-holo");
  await openDetail(page, savedRawCard, true);
  await expect.poll(() => requests.length).toBe(1);
  await page.locator('[data-history-source="trend"]').click();
  await expect(page.locator("#trendHistory")).toContainText(/unavailable|No market trend/);
  await page.locator('[data-history-source="selection"]').click();
  await expect(page.locator("#cardPriceHistory canvas")).toHaveCount(0);
  await expect(page.locator(".collection-price > strong")).toHaveText("$125.00");
  expect(paid).toEqual([]);
});

test("a saved exact grade exposes dated auction history without changing its value", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-20T05:00:00Z"));
  await page.route("**/api/**", route=>route.fulfill({json:{sales:[]}}));
  await openDetail(page,{cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:"",
    variant:"1st Edition Holofoil",edition:"first_edition",
    variantOptions:[{label:"1st Edition Holofoil",finish:"holofoil",edition:"first_edition",promoType:"none",language:"en",status:"exact"}]});
  const auction = page.locator("#selectedHistory .archived-auctions");
  const price = page.locator(".collection-price > strong");
  const before = await price.textContent();
  await expect(auction.locator("summary")).toHaveText("Auction results · 2016–2026");
  await auction.locator("summary").click();
  const chart=auction.getByRole("slider",{name:/PSA 10 auctions/});
  await chart.press("Home");
  await expect(chart).toHaveAttribute("aria-valuetext", /Sep 28, 2016.*8,800.*PWCC/);
  await chart.press("ArrowRight");
  await expect(chart).toHaveAttribute("aria-valuetext",/Jul 23, 2017.*18,900.*PWCC/);
  await chart.press("End");
  await expect(chart).toHaveAttribute("aria-valuetext",/2026/);
  await expect(price).toHaveText(before);
  await page.evaluate(()=>{fixtureApp.state.detailValuationContext.grade="9";fixtureApp.renderDetail();});
  await expect(auction).toHaveCount(0);
});

test("All keeps actual dates and prices when a years-long gap is shortened", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-19T15:00:00Z"));
  const daily = Array.from({length:11},(_,i)=>["2026-12-"+(i+1).toString().padStart(2,"0"),12300+i*10,2]);
  const older = [["2023-12-22",8000,2],["2023-12-23",8200,1]];
  await page.route("**/api/market-sales?*",route=>route.fulfill({json:{
    product:{language:"en",number:"215/203",names:["Umbreon VMAX"],sets:["Evolving Skies"]},
    currency:"USD",variant:"holo",track:"PSA 10",available:["PSA 10"],daily,older,
    points:[["2026-06-01",32000,3,90,"median"]],
  }}));
  await openDetail(page,{...savedRawCard,cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:""});
  const chart = page.locator("#cardPriceHistory");
  const canvas=chart.locator("canvas");
  await expect(canvas).toHaveAttribute("aria-description",/shortened gaps/);
  const read = () => page.evaluate(() => {
    const c=fixtureApp.chartInstance;
    const x=c.scales.x;
    const values=c.data.datasets[0].data.filter(p=>p.y!=null);
    const pixels=values.map(v=>x.getPixelForValue(v.x));
    return {values:values.map(p=>p.y),dates:values.map(p=>new Date(p.x).toISOString().slice(0,10)),
      pixels,roundTrip:pixels.every((p,i)=>Math.abs(x.getValueForPixel(p)-values[i].x)<1),
      rail:c.scales.y.ticks.map(t=>t.label),labels:x.ticks.map(t=>t.label)};
  });
  const state=await read();
  expect(state.roundTrip).toBe(true);
  expect(state.dates).toEqual([...older,...daily].map(r=>r[0]));
  expect(state.values).toEqual([...older,...daily].map(r=>r[1]/100));
  expect(state.pixels[2]-state.pixels[1]).toBeLessThan((state.pixels.at(-1)-state.pixels[0])*.2);
  expect(new Set(state.rail).size).toBeGreaterThanOrEqual(3);
  expect(state.labels[0]).toContain("2023");
  expect(state.labels.at(-1)).toContain("2026");
  await canvas.press("Home");
  await expect.poll(()=>page.evaluate(()=>fixtureApp.chartInstance.tooltip?.title?.[0])).toBe("$80.00");
  await canvas.press("End");
  await expect.poll(()=>page.evaluate(()=>fixtureApp.chartInstance.tooltip?.title?.[0])).toBe("$124.00");
  await chart.locator('[data-range="1m"]').click();
  await expect.poll(async ()=>(await read()).dates).toEqual(daily.map(v=>v[0]));
  await chart.locator('[data-range="all"]').click();
  await expect.poll(async ()=>(await read()).dates).toEqual(state.dates);
  await expect(page.locator(".collection-price > strong")).not.toHaveText("$80.00");
});

test("the original 2015 auction stays first when the newer PSA 10 history arrives", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-20T04:00:00Z"));
  const daily = [["2025-02-01",1000000,2],["2026-12-01",2000000,1]];
  let resume;
  const later = new Promise(resolve => { resume = resolve; });
  await page.route("**/api/**", async route => {
    if (!route.request().url().includes("/api/market-sales?")) return route.fulfill({json:{}});
    await later;
    return route.fulfill({json:{
      product:{set:"english/ex-dragon-frontiers",language:"en",number:"100/101",names:["Charizard ☆ δ"],sets:["EX Dragon Frontiers"]},
      currency:"USD",variant:"holo",track:"PSA 10",available:["PSA 10"],daily,
      points:[["2026-06-01",3200000,3,90,"median"]],
    }});
  });
  const card = {id:"tcgdex:en:ex15-100",externalIds:{tcgdex:"ex15-100",tcgplayer:84198},
    cardState:"graded",name:"Charizard ☆ δ",set:"Dragon Frontiers",number:"100/101",
    grade:"10",gradeQualifier:"",gradingCompany:"PSA",price:null};
  const chart = page.locator("#cardPriceHistory");
  const canvas = chart.locator("#positionChart");
  const price = page.locator(".collection-price > strong");
  const points = () => page.evaluate(() => fixtureApp.chartInstance?.data.datasets[0].data
    .filter(p=>p.y!=null).map(p=>[new Date(p.x).toISOString().slice(0,10),p.y]));
  let before;
  try {
    await openDetail(page,card);
    await expect(chart.getByRole("link",{name:"PWCC archive"})).toBeVisible();
    await expect.poll(async () => (await points())?.[0]).toEqual(["2015-09-28",665]);
    await expect.poll(async () => (await points())?.at(-1)).toEqual(["2020-03-31",5182]);
    before = await price.textContent();
  } finally {
    resume();
  }
  await expect.poll(async () => (await points())?.at(-1)).toEqual(["2026-12-01",20000]);
  const all = await points();
  expect(all[0]).toEqual(["2015-09-28",665]);
  expect(all.length).toBe(new Set(all.map(([date])=>date)).size);
  expect(all.every(([,v])=>v!==32000)).toBe(true);
  await canvas.press("Home");
  await expect(chart.locator("canvas + [role=status]")).toContainText(/665\.00.*Sep 28, 2015.*PWCC archive/);
  await expect.poll(() => page.evaluate(() => {
    const {scales:{x}, data, tooltip, chartArea} = fixtureApp.chartInstance;
    const days = data.datasets[0].data.filter(p=>p.y!=null).map(p=>p.x);
    const datesMatch = days.every(day => Math.abs(x.getValueForPixel(x.getPixelForValue(day)) - day) < 1);
    const marks = days.map(day=>x.getPixelForValue(day));
    return x.type === "saleDates" && datesMatch && tooltip.opacity > 0 &&
      tooltip.y + tooltip.height <= chartArea.bottom + 1 &&
      marks.every((mark,i) => !i || mark > marks[i-1]) &&
      marks[1] - marks[0] > (marks.at(-1) - marks[0]) * .04;
  })).toBe(true);
  await canvas.press("ArrowRight");
  await expect(chart.locator("canvas + [role=status]")).toContainText(/Mar 29, 2018/);
  await chart.locator('[data-range="5y"]').click();
  await expect.poll(points).toEqual([["2025-02-01",10000],["2026-12-01",20000]]);
  await expect(chart.getByRole("link",{name:"PWCC archive"})).toHaveCount(0);
  await chart.locator('[data-range="all"]').click();
  await expect.poll(points).toEqual(all);
  await expect(price).toHaveText(before);
  await expect(price).not.toContainText(/665|5,182|20,000/);
  await expect(chart.locator("table")).toHaveCount(0);
  await assertFits(page);
  await page.evaluate(()=>{fixtureApp.state.detailValuationContext.grade="7";fixtureApp.renderDetail();});
  await expect(chart.getByRole("link",{name:"PWCC archive"})).toHaveCount(0);
  await expect(canvas).toHaveCount(0);
});

test("a dated auction and the later matching sale span years without filling in missing prices", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-20T12:00:00Z"));
  const seen = [];
  await page.route("**/api/**", route => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has("trend")) return route.fulfill({json:{}});
    seen.push([url.searchParams.get("trend"),url.searchParams.get("print"),url.searchParams.get("track")]);
    if (url.searchParams.get("track") !== "PSA 8") return route.fulfill({status:404,json:{}});
    return route.fulfill({json:{
      product:{set:"english/skyridge",card:"h5",language:"en",number:"H5/H32",names:["Crobat"],sets:["Skyridge"]},
      currency:"USD",variant:"holo",track:"PSA 8",available:[],points:[],starts:[],stale:true,
      comparison:{last:"2018-12-18",days:[["2024-01-17",14500,1]]},
    }});
  });
  const card = {id:"tcgdex:en:ecard3-H05",externalIds:{tcgdex:"ecard3-H05",tcgplayer:84483},
    cardState:"graded",name:"Crobat",set:"Skyridge",number:"H05/144",
    grade:"8",gradeQualifier:"",gradingCompany:"PSA",price:null};
  await openDetail(page,card);
  const chart = page.locator("#cardPriceHistory");
  const canvas = chart.locator("#positionChart");
  const points = () => page.evaluate(() => fixtureApp.chartInstance?.data.datasets[0].data
    .filter(p=>p.y!=null).map(p=>[new Date(p.x).toISOString().slice(0,10),p.y]));
  const expected = [["2018-12-18",36.81],["2024-01-17",145]];
  await expect.poll(points).toEqual(expected);
  expect(seen).toEqual([["t84483","unlimited-holo","PSA 8"]]);
  await expect(chart.getByRole("link",{name:"PWCC archive"})).toBeVisible();
  await canvas.press("Home");
  await expect(chart.locator("canvas + [role=status]")).toContainText(/36\.81.*Dec 18, 2018.*PWCC/);
  await canvas.press("End");
  await expect(chart.locator("canvas + [role=status]")).toContainText(/145\.00.*Jan 17, 2024.*eBay/);
  await expect(page.locator(".collection-price > strong")).not.toContainText(/36\.81|145/);
  await chart.locator('[data-range="5y"]').click();
  await expect(chart.locator(".single-sale-day")).toContainText(/Jan 17, 2024.*145\.00/);
  await expect(canvas).toHaveCount(0);
  await chart.locator('[data-range="all"]').click();
  await expect.poll(points).toEqual(expected);
  await assertFits(page);
  await page.evaluate(()=>{fixtureApp.state.detailValuationContext.grade="7";fixtureApp.renderDetail();});
  await expect.poll(() => seen.at(-1)?.[2]).toEqual("PSA 7");
  await expect(canvas).toHaveCount(0);
});

test("PSA 10 Claydol compares two verified dates and keeps the PSA 9 sale separate", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-21T12:00:00Z"));
  const {trendTarget,trendProjection} = await import("../../lib/trend-source.js");
  const seen=[];
  await page.route("**/api/**",route=>{
    const q=new URL(route.request().url()).searchParams;
    if (!q.has("trend")) return route.fulfill({json:{}});
    const product=trendTarget(q.get("trend"),q.get("print"));
    const chart=trendProjection(product,null,q.get("track"));
    seen.push(q.get("track"));
    return route.fulfill({status:chart ? 200 : 404,json:chart || {}});
  });
  await openDetail(page,{id:"tcgdex:en:ex8-5",externalIds:{tcgdex:"ex8-5",tcgplayer:84334},
    cardState:"graded",name:"Claydol",set:"Deoxys",number:"5/107",year:2005,
    grade:"10",gradeQualifier:"",gradingCompany:"PSA",price:null});
  const chart=page.locator("#cardPriceHistory");
  const canvas=chart.locator("#positionChart");
  const focus=chart.locator("canvas + [role=status]");
  await expect(canvas).toBeVisible();
  await canvas.press("Home");
  await expect(focus).toContainText(/26\.54.*May 24, 2017/);
  await canvas.press("End");
  await expect(focus).toContainText(/80\.00.*Jan 11, 2024/);
  await expect(page.locator(".collection-price > strong")).not.toContainText(/26\.54|80\.00/);
  await page.evaluate(()=>{fixtureApp.state.detailValuationContext.grade="9";fixtureApp.renderDetail();});
  await expect(chart.locator(".single-sale-day")).toContainText(/Dec 24, 2019.*11\.50/);
  await expect(canvas).toHaveCount(0);
  expect(seen).toEqual(["PSA 10","PSA 9"]);
});

test("historic archive separates the 2017 promo sale from later premium-inclusive auctions", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**",route=>route.fulfill({json:{}}));
  await openDetail(page,{id:"tcgdex:en:dpp-DP45",externalIds:{tcgdex:"dpp-DP45",tcgplayer:84202},
    name:"Charizard G",set:"DP Black Star Promos",number:"DP45",release:"2007-05-01",
    cardState:"graded",grade:"9",gradeQualifier:"",gradingCompany:"PSA",promoType:"black_star"});
  const chart=page.locator("#cardPriceHistory");
  const price=page.locator(".collection-price > strong");
  const initial=await price.textContent();
  const canvas=chart.locator("#positionChart");
  await canvas.press("Home");
  await expect(chart.locator("canvas + [role=status]")).toContainText(/75\.00.*Nov 30, 2017.*PWCC archive/);
  await canvas.press("End");
  await expect(chart.locator("canvas + [role=status]")).toContainText(/560\.00.*Apr 28, 2021/);
  const sales=page.locator("[data-archive-results]");
  await expect(sales.locator("summary")).toHaveText("Auction prices · 2022–2024");
  await sales.locator("summary").click();
  const slider=sales.getByRole("slider");
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext",/Dec 5, 2022.*312/);
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext",/May 20, 2024.*228/);
  await expect(price).toHaveText(initial);
  await assertFits(page);
});

test("historic archive never mixes a missing edition into exact PSA sales",async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**",route=>route.fulfill({json:{}}));
  await openDetail(page,{id:"tcgdex:en:base1-10",externalIds:{tcgdex:"base1-10",tcgplayer:107005},
    name:"Mewtwo",set:"Base Set",number:"10/102",grade:"9",gradeQualifier:"",gradingCompany:"PSA",cardState:"graded",
    variant:"1st Edition Holofoil",edition:"first_edition",
    variantOptions:[{label:"1st Edition Holofoil",finish:"holofoil",edition:"first_edition",promoType:"none",language:"en",status:"exact"}]});
  const dates=()=>page.evaluate(()=>fixtureApp.chartInstance?.data.datasets[0].data
    .filter(p=>p.y!=null).map(p=>[new Date(p.x).toISOString().slice(0,10),p.y]));
  await expect.poll(dates).toHaveLength(4);
  const exact=await dates();
  expect(exact[0]).toEqual(["2019-07-31",491.86]);
  const broad=page.locator('[data-detail-tool="unspecified-auctions"]');
  await expect(broad.locator("summary")).toContainText("PSA 9 · Edition unspecified");
  await broad.locator("summary").click();
  const slider=broad.getByRole("slider");
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext",/Jun 28, 2019.*26\.00/);
  expect(await dates()).toEqual(exact);
  await assertFits(page);
  await page.evaluate(()=>{fixtureApp.state.detailValuationContext.grade="4";fixtureApp.renderDetail();});
  await expect(broad).toHaveCount(0);
});

test("historic archive keeps early raw edition comparisons out of exact prices",async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**",route=>route.fulfill({json:{}}));
  await page.route("**/api/market-sales?guide=*",route=>route.fulfill({json:{
    product:{set:"english/neo-genesis",card:"9",language:"en",sets:["Neo Genesis"],names:["Lugia"],number:"9/111"},
    days:["2025-01-01","2026-12-10"],through:"2026-12-10",copies:{"unlimited-holo":{tcgplayer:[250,325]}},
    editionGuide:{dexId:"neo1-9",sku:"86903",total:"111",finish:"holo",snapshots:{credit:"Will Sutton",currency:"USD",
      unit:"cents",values:[["2021-05-21",38987],["2021-08-31",38245]]}},
  }}));
  await openDetail(page,{...savedRawCard,id:"tcgdex:en:neo1-9",externalIds:{tcgdex:"neo1-9",tcgplayer:86903},
    name:"Lugia",set:"Neo Genesis",number:"9/111",priceHistory:[rawCardDay(18,125)]});
  await page.locator('[data-history-source="raw"]').click();
  const raw=page.locator("[data-product-guide]");
  const edition=raw.locator("[data-edition-guide]");
  await expect(edition.locator("summary")).toHaveText("2021 · Edition unspecified");
  const exact=raw.getByRole("slider").first();
  await exact.press("Home");
  await expect(exact).toHaveAttribute("aria-valuetext",/Jan 1, 2025.*250/);
  await edition.locator("summary").click();
  const slider=edition.getByRole("slider");
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext",/May 21, 2021.*389\.87/);
  await expect(exact).toHaveAttribute("aria-valuetext",/Dec 10, 2026.*325/);
  await expect(page.locator(".collection-price > strong")).toHaveText("$125.00");
  await assertFits(page);
});

test("historic archive offers a single raw sale while preserving the condition and P/L",async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**",route=>route.fulfill({json:{}}));
  await page.route("**/api/market-sales?trend=*",route=>route.fulfill({json:{
    product:{set:"english/aquapolis",card:"h11",number:"H11/H32",names:["Houndoom"],sets:["Aquapolis"],language:"en"},
    track:"RAW",currency:"USD",variant:"holo",available:[],points:[],archived:[["2023-12-25",9600,1]],
  }}));
  await openDetail(page,{...savedRawCard,id:"ecard2-H11",externalIds:{tcgplayer:86199},
    name:"Houndoom",number:"H11/H32",set:"Aquapolis",priceHistory:[rawCardDay(18,125)]});
  const toggle=page.locator(".raw-history-switch button");
  const point=page.locator("#cardPriceHistory .single-sale-day");
  await expect(page.locator("#cardPriceHistory")).toContainText("One price recorded");
  await toggle.click();
  await expect(point).toContainText(/Dec 25, 2023.*96\.00/);
  await expect(page.locator(".collection-price > strong")).toHaveText("$125.00");
  await expect(page.locator(".detail-performance strong")).toHaveText("+25%");
  await toggle.click();
  await expect(page.locator("#cardPriceHistory")).toContainText("One price recorded");
  await assertFits(page);
});

test("historic archive has a separate 2021 chart for products sold in multiple finishes",async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**",route=>route.fulfill({json:{}}));
  await page.route("**/api/market-sales?guide=*",route=>route.fulfill({json:{
    product:{set:"english/evolving-skies",card:"106",language:"en",sets:["Evolving Skies"],names:["Altaria"],number:"106/203"},
    days:["2025-03-01","2026-11-10"],through:"2026-11-10",copies:{"non-holo":{tcgplayer:[0.55,0.23]}},
    productGuide:{sku:"246906",standard:"non-holo",credit:"Will Sutton",currency:"USD",
      unit:"cents",values:[["2021-08-31",24],["2021-09-01",22]]},
  }}));
  await openDetail(page,{id:"swsh7-106",externalIds:{tcgplayer:246906},name:"Altaria",set:"Evolving Skies",
    number:"106/203",variant:"Non-Holo",finish:"non_holo"});
  await page.locator('[data-history-source="raw"]').click();
  const raw=page.locator("[data-product-guide]");
  const separate=raw.locator("[data-finish-guide]");
  await expect(separate.locator("summary")).toHaveText("2021 · Finish unspecified");
  const exact=raw.locator(".raw-comparison").getByRole("slider");
  await exact.press("Home");
  await expect(exact).toHaveAttribute("aria-valuetext",/Mar 1, 2025.*0\.55/);
  await separate.locator("summary").click();
  const slider=separate.getByRole("slider");
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext",/Aug 31, 2021.*0\.24/);
  await assertFits(page);
});

test("historic archive isolates 2024 German raw sales and keeps their recorded condition", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**",route => route.fulfill({json:{}}));
  await openDetail(page, {id:"tcgdex:de:base1-4", externalIds:{tcgdex:"base1-4"}, name:"Glurak",
    set:"Grundset", language:"de", number:"4/102"});
  const section = page.locator('[data-detail-tool="field-sales"]');
  await expect(section.locator("b")).toBeVisible();
  await expect(section).toContainText("€145.00");
  await expect(section).toContainText("Jun 25, 2024");
  await expect(section).toContainText("Excellent");
  await expect(page.locator("#cardPriceHistory")).toBeHidden();
  await section.locator("summary").click();
  await expect(section.locator("b")).toBeHidden();
});

test("historic archive displays exact BGS singles without treating a three-card lot as a sale", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**", route => route.fulfill({json:{sales:[]}}));
  await openDetail(page,{cardState:"graded",gradingCompany:"BGS",grade:"9",gradeQualifier:""});
  const archive = page.locator('#selectedHistory [data-detail-tool="auction-references"]');
  await archive.locator("summary").click();
  await expect(archive).toContainText("Oct 17, 2020");
  await expect(archive).toContainText("$5,160.00");
  await expect(archive).not.toContainText("7,500");
  await expect(archive.getByRole("link")).toHaveAttribute("href",/^https:\/\/antiquesandthearts.com\//);
  await assertFits(page);
});

test("historic archive distinguishes a Lugia acquisition from the share offering", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**", route => route.fulfill({json:{sales:[]}}));
  await openDetail(page,{id:"tcgdex:en:neo1-9",name:"Lugia",set:"Neo Genesis",number:"9/111",
    cardState:"graded",gradingCompany:"PSA",grade:"10",gradeQualifier:"",
    variant:"1st Edition Holofoil",edition:"first_edition",
    variantOptions:[{label:"1st Edition Holofoil",finish:"holofoil",edition:"first_edition",promoType:"none",language:"en",status:"exact"}]});
  const archive = page.locator('#selectedHistory [data-detail-tool="auction-references"]');
  await archive.locator("summary").click();
  const chart = archive.getByRole("slider",{name:/PSA 10 sales/});
  await chart.press("Home");
  await chart.press("ArrowRight");
  await expect(chart).toHaveAttribute("aria-valuetext",/Jan 26, 2021.*95,000.*Rally purchase/);
  await expect(archive).not.toContainText("110,000");
  await assertFits(page);
});

test("historic archive keeps a Japanese Pikachu M promo on its original label", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**",route=>route.fulfill({json:{}}));
  await openDetail(page,{id:"canonical-pikachu-m",externalIds:{tcgplayer:613236},
    name:"Pikachu M LV.X",set:"Platinum Promos",number:"043/DPt-P",release:"2009-07-18",
    language:"ja",cardState:"graded",grade:"10",gradeQualifier:"",gradingCompany:"PSA",promoType:"promo"});
  const chart=page.locator("#cardPriceHistory");
  const canvas=chart.locator("#positionChart");
  await canvas.press("Home");
  await expect(chart.locator("canvas + [role=status]")).toContainText(/587\.00.*Nov 26, 2020.*PWCC archive/);
  await canvas.press("End");
  await expect(chart.locator("canvas + [role=status]")).toContainText(/799\.00.*Jul 29, 2021/);
  await expect(page.locator("[data-archive-results] summary")).toHaveText("Auction prices · 2023–2024");
});

test("historic archive keeps September 2019 Shiny Vault reports exclusive to BGS Black Label", async ({page}) => {
  await page.route("**/api/**",route=>route.fulfill({json:{}}));
  await openCatalog(page,{id:"tcgdex:en:sma-SV49",externalIds:{tcgplayer:197780,tcgdex:"sma-SV49"},
    name:"Charizard GX",set:"Hidden Fates Shiny Vault",number:"SV49/94",release:"2019-08-23",
    cardState:"graded",gradingCompany:"BGS",grade:"10",gradeQualifier:"Black Label"});
  const archive=page.locator('[data-detail-tool="auction-references"]');
  await expect(archive.locator("summary")).toContainText("BGS 10 Black Label");
  await archive.locator("summary").click();
  await expect(archive.getByRole("link")).toHaveCount(2);
  await expect(archive).toContainText("Sep 12, 2019");
  await expect(archive).toContainText("$6,900.00");
  await expect(archive).toContainText("$4,350.00");
  for (const gradeQualifier of ["Pristine","",null]) {
    await page.evaluate(value => {
      fixtureApp.state.detailValuationContext.gradeQualifier = value;
      fixtureApp.renderDetail();
    },gradeQualifier);
    await expect(archive).toHaveCount(0);
  }
});

test("historic archive shows only recorded French guide months, separate from saved valuation",async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  const archive = JSON.parse(await readFile(new URL("../../lib/fr-guide.json",import.meta.url),"utf8"));
  const dexId = "swsh7-215";
  const [name,set,number,release,sku,market,months] = archive[dexId];
  const guides = [];
  await page.route("**/api/**",route=>route.fulfill({json:{}}));
  await page.route("**/api/market-sales?guide=*",route=>{
    guides.push(new URL(route.request().url()).searchParams.get("guide"));
    return route.fulfill({json:{
      product:{names:[name],sets:[set],number,language:"fr",variant:"holo"},
      through:months.at(-1)[0],
      frGuide:{dexId,release,sku,market,months,currency:"EUR",unit:"cents",condition:"Good"},
    }});
  });
  await openDetail(page,{id:"tcgdex:fr:"+dexId, externalIds:{tcgdex:dexId,tcgplayer:sku,cardmarket:market},
    name,set,number,release,language:"fr",cost:1500});
  const price = page.locator(".detail-identity");
  const before = await price.innerText();
  await page.locator('[data-history-source="raw"]').click();
  const raw = page.locator("[data-product-guide]");
  const slider = raw.getByRole("slider",{name:/eBay France · Good monthly raw guide/});
  await expect(slider).toBeVisible();
  expect(guides).toEqual(["d.fr.swsh7-215"]);
  await expect(raw).toContainText("EUR");
  await expect(raw.locator("[data-reporting-gaps], #guideHistoryRange")).toHaveCount(0);
  await expect(slider).toHaveAttribute("aria-valuemax","3");
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext","Nov 2022, €664.00, Monthly guide median, 4 days of prices");
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext",/Dec 2022, €701.75/);
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext",/Jan 2023, €680.69/);
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext",/Sep 2024, €722.45/);
  await assertFits(page);
  await page.locator('[data-history-source="selection"]').click();
  await expect(raw).toBeHidden();
  expect(await price.innerText()).toBe(before);
  await expect(page.locator("#selectedHistory")).not.toContainText("€722.45");
});

test("historic archive keeps the earliest PSA auction and the intervening study on All",async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**",route=>route.fulfill({json:{}}));
  await page.route("**/api/market-sales?trend=*",route=>route.fulfill({json:{
    product:{set:"english/base-set",card:"11",number:"11/102",names:["Nidoking"],sets:["Base Set"],language:"en"},
    track:"PSA 9",currency:"USD",variant:"first-edition-holo",available:[],points:[],
    early:{alias:"base1-11",sku:"107006",release:"1999-01-09",track:"PSA 9",rows:[["2016-12-21",15750,1]]},
    archived:[["2024-01-17",20000,1]],
  }}));
  await openDetail(page,{id:"tcgdex:en:base1-11",externalIds:{tcgplayer:107006,tcgdex:"base1-11"},year:1999,
    name:"Nidoking",set:"Base Set",number:"11/102",grade:"9",gradeQualifier:"",gradingCompany:"PSA",
    cardState:"graded",variant:"1st Edition Holofoil",edition:"first_edition",
    variantOptions:[{label:"1st Edition Holofoil",finish:"holofoil",edition:"first_edition",promoType:"none",language:"en",status:"exact"}]});
  const chart=page.locator("#cardPriceHistory");
  const canvas=chart.locator("#positionChart");
  const values=()=>page.evaluate(()=>fixtureApp.chartInstance?.data.datasets[0].data.filter(p=>p.y!=null).map(p=>p.y));
  await expect.poll(values).toHaveLength(11);
  const points=await values();
  expect(points.slice(0,2)).toEqual([157.5,510]);
  expect(points.at(-1)).toEqual(200);
  const price=page.locator(".collection-price > strong");
  const previous=await price.textContent();
  await canvas.press("Home");
  await expect(chart.locator("canvas + [role=status]")).toContainText(/157\.50.*Dec 21, 2016/);
  await chart.locator('[data-range="5y"]').click();
  await expect(chart.locator(".single-sale-day")).toContainText(/Jan 17, 2024.*200\.00/);
  await chart.locator('[data-range="all"]').click();
  await expect.poll(values).toEqual(points);
  await expect(price).toHaveText(previous);
  await assertFits(page);
});

test("historic archive keeps raw 2017 auction separate from the selected copy, valuation and P/L",async ({page})=>{
  await page.clock.setFixedTime(new Date("2026-12-20T18:00:00Z"));
  await page.route("**/api/**",route=>route.fulfill({json:{}}));
  await page.route("**/api/market-sales?trend=*",route=>route.fulfill({json:{
    product:{set:"english/base-set",card:"4",number:"4/102",names:["Charizard"],sets:["Base Set"],language:"en"},
    track:"RAW",currency:"USD",variant:"unlimited-holo",available:[],points:[],
    early:{alias:"base1-4",sku:"42382",release:"1999-01-09",track:"RAW",rows:[["2017-06-22",3275,1]]},
    archived:[["2024-01-17",8500,1]],
  }}));
  await openDetail(page,{...savedRawCard,id:"base1-4",externalIds:{tcgplayer:42382,tcgdex:"base1-4"},
    name:"Charizard",number:"4/102",set:"Base Set",priceHistory:[rawCardDay(18,125)]});
  const chart=page.locator("#cardPriceHistory");
  const toggle=page.locator(".raw-history-switch button");
  await expect(toggle).toHaveAttribute("aria-pressed","true");
  await chart.locator("#positionChart").press("Home");
  await expect(chart.locator("canvas + [role=status]")).toContainText(/32\.75.*Jun 22, 2017/);
  await chart.locator('[data-range="5y"]').click();
  await expect(chart.locator(".single-sale-day")).toContainText(/Jan 17, 2024.*85\.00/);
  await toggle.click();
  await expect(chart).toContainText("One price recorded");
  await expect(page.locator(".collection-price > strong")).toHaveText("$125.00");
  await expect(page.locator(".detail-performance strong")).toHaveText("+25%");
  await assertFits(page);
});
