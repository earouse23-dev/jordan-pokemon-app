import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { build } from "esbuild";
import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

let source = readFileSync("app.js", "utf8");
if (process.env.MICA_RECOVERY_BASELINE === "1") {
  source = source.replace(
    /      const sessionLoad = applySession\(session\);[\s\S]*?      await sessionLoad;/,
    '      await applySession(session);\n      if (event === "PASSWORD_RECOVERY") openPasswordResetDialog();',
  );
}
const bundled = await build({
  stdin: { contents: `${source}\nexport { state };`, resolveDir: process.cwd(), sourcefile: "app.js" },
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  define: { __MICA_NATIVE__: "false", __MICA_INTERNAL_CERTIFICATES__: "false" },
});
const origin = "https://mica-recovery-fixture.supabase.co";
const user = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "recovery@example.invalid",
  aud: "authenticated",
  role: "authenticated",
  app_metadata: {},
  user_metadata: {},
};

async function setup(page, account = null) {
  const calls = [];
  let failUpdate = true;
  await page.route("**/app-config.js*", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `globalThis.__APP_CONFIG__=${JSON.stringify({ supabaseUrl: origin, supabasePublishableKey: "sb_publishable_synthetic_only", authReturnOrigin: "https://jordan-pokemon-app.vercel.app" })};`,
    }),
  );
  await page.route("**/app.js*", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: bundled.outputFiles[0].text,
    }),
  );
  await page.route(
    /^https:\/\/mica-recovery-fixture\.supabase\.co\//,
    async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      const headers = {
        "Access-Control-Allow-Origin": new URL(page.url()).origin,
        "Access-Control-Allow-Headers":
          "authorization, apikey, x-client-info, content-type, x-supabase-api-version",
        "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
      };
      if (request.method() === "OPTIONS")
        return route.fulfill({ status: 204, headers });
      calls.push({
        path: url.pathname,
        method: request.method(),
        body: request.postDataJSON(),
        redirect: url.searchParams.get("redirect_to"),
      });
      const json = (body, status = 200) =>
        route.fulfill({
          status,
          headers,
          contentType: "application/json",
          body: JSON.stringify(body),
        });
      if (account && url.pathname.startsWith("/rest/")) {
        if (url.pathname.endsWith("/profiles")) {
          if (request.method() === "POST") {
            account.completedAt = request.postDataJSON().onboarding_completed_at;
          }
          return json({id:user.id, display_name:"Collector", preferences:{}, onboarding_completed_at:account.completedAt || null});
        }
        return json([]);
      }
      if (account && ["/auth/v1/signup","/auth/v1/token"].includes(url.pathname)) {
        if (account.confirmEmail) return json(user);
        return json({access_token:"fixture-token",token_type:"bearer",expires_in:3600,refresh_token:"test-refresh-token",user});
      }
      if (url.pathname.startsWith("/rest/")) return; // Deliberately stalled collection; teardown closes intercepted requests.
      if (url.pathname === "/auth/v1/user" && request.method() === "PUT") {
        if (failUpdate) {
          failUpdate = false;
          return json(
            { code: "weak_password", message: "Choose a stronger password." },
            422,
          );
        }
        return json(user);
      }
      if (url.pathname === "/auth/v1/user") return json(user);
      return json({});
    },
  );
  return calls;
}

test("password reset request needs only email and uses the public return even from localhost", async ({
  page,
}) => {
  const calls = await setup(page);
  await page.goto("/");
  await page.locator("#authEmail").fill(user.email);
  await page.locator("#forgotPassword").click();
  await expect(page.locator("#authMessage")).toContainText(
    "instructions are on the way",
  );
  const requests = calls.filter((call) => call.path.endsWith("/recover"));
  expect(requests).toHaveLength(1);
  expect(requests[0].body.email).toBe(user.email);
  expect(requests[0].redirect).toBe(
    "https://jordan-pokemon-app.vercel.app/?auth=reset",
  );
  await expect(page.locator("#passwordResetDialog")).not.toBeVisible();
});

test("verified recovery permits password retry while collection reads are stalled", async ({
  page,
}, testInfo) => {
  const calls = await setup(page);
  const claims = Buffer.from(
    JSON.stringify({
      sub: user.id,
      exp: Math.floor(Date.now() / 1000) + 3600,
      role: "authenticated",
    }),
  ).toString("base64url");
  const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString("base64url")}.${claims}.synthetic-not-signed`;
  await page.goto(
    `/?auth=reset#access_token=${token}&refresh_token=synthetic-refresh&expires_in=3600&token_type=bearer&type=recovery`,
  );
  await expect(page.locator("#passwordResetDialog")).toBeVisible();
  expect(await page.evaluate(async () => {
    const { state } = await import("/app.js?v=155");
    return [state.portfolioHistoryRange, state.portfolioPnlRange];
  })).toEqual(["all", "all"]);
  await mkdir("docs/evidence/client-reset-2026-10-03/screenshots", {
    recursive: true,
  });
  await page.screenshot({
    path: `docs/evidence/client-reset-2026-10-03/screenshots/checkpoint-43-${testInfo.project.name}-password-reset.png`,
    animations: "disabled",
  });
  await expect
    .poll(() => calls.some((call) => call.path.startsWith("/rest/")))
    .toBe(true);
  await page.locator("#newAccountPassword").fill("synthetic-new-password");
  await page.locator("#passwordResetForm button[type=submit]").click();
  await expect(page.locator("#passwordResetMessage")).toContainText(
    "Use a password with at least 8 characters",
  );
  await expect(page.locator("#newAccountPassword")).toHaveValue(
    "synthetic-new-password",
  );
  await expect(page.locator("#passwordResetDialog")).toBeVisible();
  await page.locator("#passwordResetForm button[type=submit]").click();
  await expect(page.locator("#passwordResetMessage")).toHaveText(
    "Password updated.",
  );
  await expect(page.locator("#newAccountPassword")).toHaveValue("");
  await expect(page.locator("#passwordResetDialog")).not.toBeVisible();
  expect(
    calls.filter((call) => call.method === "PUT").map((call) => call.body),
  ).toEqual(
    Array.from({ length: 2 }, () => ({
      password: "synthetic-new-password",
      code_challenge: null,
      code_challenge_method: null,
    })),
  );
  expect(
    calls.some(
      (call) =>
        /\/(collection_items|position_transactions|storage)\b/.test(
          call.path,
        ) && !["GET", "HEAD"].includes(call.method),
    ),
  ).toBe(false);
});

test("reset query alone never authorizes a password update", async ({
  page,
}) => {
  const calls = await setup(page);
  await page.goto("/?auth=reset");
  await expect(page.locator("#authEmail")).toBeVisible();
  await expect(page.locator("#passwordResetDialog")).not.toBeVisible();
  expect(calls.some((call) => call.method === "PUT")).toBe(false);
});

test('account creation is explicit, password-manager friendly, and preserves email through confirmation', async ({page}) => {
  const calls = await setup(page);
  await page.goto('/');
  await page.locator('#authEmail').fill(user.email);
  await page.locator('#passwordSignUp').click();
  expect(calls.filter(call => call.path.endsWith('/signup'))).toHaveLength(0);
  await expect(page.locator('#authTitle')).toHaveText('Create your collection');
  await expect(page.locator('#authPassword')).toHaveAttribute('autocomplete','new-password');
  await expect(page.locator('#authPasswordHint')).toBeVisible();
  await page.locator('#authPassword').fill('synthetic-onboarding-password');
  await page.locator('#passwordSignIn').click();
  await expect(page.locator('#authMessage')).toContainText('Check your email');
  expect(calls.filter(call => call.path.endsWith('/signup'))).toHaveLength(1);
  await expect(page.locator('#resendConfirmation')).toBeVisible();
  await expect(page.locator('#authPassword')).toHaveValue('');
  await expect(page.locator('#authEmail')).toHaveValue(user.email);
  await page.locator('#passwordSignUp').click();
  await expect(page.locator('#authTitle')).toHaveText('Sign in to Mica');
  await expect(page.locator('#authPassword')).toHaveAttribute('autocomplete','current-password');
  await expect(page.locator('#authEmail')).toHaveValue(user.email);
});

test('auth requests cannot be duplicated while pending and failure keeps entered values', async ({page}) => {
  await setup(page);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let requests = 0;
  await page.route('**/auth/v1/token*', async route => {
    if(route.request().method() === 'OPTIONS') return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'}});
    requests++;
    await pending;
    return route.fulfill({status:400,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify({code:'invalid_credentials',message:'Invalid login credentials'})});
  });
  await page.goto('/');
  await page.locator('#authEmail').fill(user.email);
  await page.locator('#authPassword').fill('synthetic-onboarding-password');
  await page.locator('#passwordSignIn').click();
  await expect(page.locator('#passwordSignIn')).toBeDisabled();
  await page.locator('#passwordAuthForm').dispatchEvent('submit');
  await expect.poll(()=>requests).toBe(1);
  release();
  await expect(page.locator('#authMessage')).toHaveText('The email or password is incorrect.');
  await expect(page.locator('#passwordSignIn')).toBeEnabled();
  await expect(page.locator('#authPassword')).toHaveValue('synthetic-onboarding-password');
});

test('sign-in and account creation fit narrow and wide screens in both appearances', async ({page},testInfo) => {
  await setup(page);
  await page.goto('/');
  for(const theme of ['light','dark']) {
    await page.emulateMedia({colorScheme:theme});
    for(const [width,height] of [[320,568],[390,844],[667,375],[768,1024],[1440,1000],[1920,1080]]) {
      await page.setViewportSize({width,height});
      for(const creating of [false,true]) {
        if(creating) await page.locator('#passwordSignUp').click();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
        await expect(page.locator('#passwordSignIn')).toBeVisible();
        await page.locator('#passwordSignIn').scrollIntoViewIfNeeded();
        expect(await page.locator('#passwordSignIn').evaluate(el=>{const r=el.getBoundingClientRect();return r.width>=44&&r.height>=44&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
        if(width===390&&creating&&testInfo.project.name==='desktop-chromium') {
          await mkdir('docs/evidence/onboarding-chart-audit-2026-10-29',{recursive:true});
          await page.screenshot({path:`docs/evidence/onboarding-chart-audit-2026-10-29/signup-${theme}.png`,fullPage:true});
        }
      }
      await page.locator('#passwordSignUp').click();
    }
  }
});

for (const mode of ["sign in", "sign up", "confirm email", "guest signup", "returning"]) {
  test(`first scan follows authentication in the real startup flow · ${mode}`, async ({ page }) => {
    const account = {
      confirmEmail: mode === "confirm email",
      completedAt: mode === "returning" ? "2026-10-15T00:00:00Z" : null,
    };
    await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
    const calls = await setup(page, account);
    await page.goto("/");
    const start = page.locator("#firstScan");
    await expect(start).toBeHidden();
    if (mode === "guest signup") {
      await page.locator("#tryCardSearch").click();
      await start.locator("[data-first=sample]").click();
      await start.locator("[data-first=shutter]").click();
      await start.locator("[data-first=explore]").click();
      await page.locator("#publicCatalogBack").click();
    }
    const creating = !["sign in", "returning"].includes(mode);
    if (creating) await page.locator("#passwordSignUp").click();
    await page.locator("#authEmail").fill(user.email);
    await page.locator("#authPassword").fill("synthetic-onboarding-password");
    await expect(start).toBeHidden();
    await page.locator("#passwordSignIn").click();
    await expect
      .poll(() => calls.some((call) => call.path.endsWith(creating ? "/signup" : "/token")))
      .toBe(true);
    if (account.confirmEmail) {
      await expect(page.locator("#authMessage")).toContainText("Check your email");
      await expect(start).toBeHidden();
      await expect(page.locator("#appShell")).toBeHidden();
      return;
    }
    if (!account.completedAt && mode !== "guest signup") {
      await expect(start).toHaveAttribute("data-stage", "welcome");
      await expect(start.getByRole("button", { name: "Sign out" })).toBeVisible();
      await expect(page.locator("#appShell")).toBeHidden();
      expect(account.completedAt).toBeNull();
      await start.locator("[data-first=sample]").click();
      await start.locator("[data-first=shutter]").click();
      await start.locator("[data-first=explore]").click();
    }
    await expect.poll(() => Boolean(account.completedAt)).toBe(true);
    await expect(page.locator("#appShell")).toBeVisible();
    await expect(start).toBeHidden();
    await expect(page.locator("#positionForm")).toHaveCount(0);
    const markers = () => calls.filter((call) => call.path.endsWith("/profiles") && call.method === "POST");
    expect(markers()).toHaveLength(mode === "returning" ? 0 : 1);
    await page.reload();
    await expect(page.locator("#appShell")).toBeVisible();
    await expect(start).toBeHidden();
    expect(markers()).toHaveLength(mode === "returning" ? 0 : 1);
  });
}
