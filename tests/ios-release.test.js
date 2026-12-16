import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  releaseProfile,
  settings,
  productionServices,
  association,
  localId,
  verifyAppIdentity,
} from "../scripts/ios-release.mjs";

const example = {
  teamId: "KJ4T3ST001",
  appIdPrefix: "KJ4T3ST002",
  bundleId: "org.mica.rehearsal",
  build: 9,
  version: "1.0.1",
  devices: "universal",
};
const profile = releaseProfile(example);
const services = await productionServices();
test("iOS profile rejects local, missing, ambiguous, secret and settings-injection inputs", () => {
  for (const patch of [
    { bundleId: localId },
    { teamId: "123" },
    { bundleId: "com.example.mica" },
    { appIdPrefix: "" },
    { token: "private" },
    { build: 0 },
    { build: "001" },
    { version: "1" },
    { version: "3.0\nOTHER=1" },
    { devices: undefined },
    { devices: "all" },
    { teamId: "KJ4T3ST001\n" },
  ])
    assert.throws(() => releaseProfile({ ...example, ...patch }));
  const { appIdPrefix, ...basic } = example;
  assert.equal(releaseProfile(basic).appIdPrefix, example.teamId);
  assert(services.supabasePublishableKey.startsWith("sb_publishable_"));
  assert.equal(
    services.authCallback,
    services.apiOrigin + "/auth/native-return",
  );
  const config = settings(profile, services);
  assert(!config.includes(services.supabasePublishableKey));
  assert(config.includes("MICA_DEVICES = 1,2"));
  assert(
    settings({ ...profile, devices: "iphone" }, services).includes(
      "MICA_DEVICES = 1\n",
    ),
  );
});
test("only Release uses the Store identity and the single native email callback", async () => {
  const project = await readFile(
    new URL("../ios/App/App.xcodeproj/project.pbxproj", import.meta.url),
    "utf8",
  );
  assert.equal(
    project.split("PRODUCT_BUNDLE_IDENTIFIER = " + localId + ";").length,
    2,
  );
  assert(project.includes('PRODUCT_BUNDLE_IDENTIFIER = "$(MICA_BUNDLE_ID)";'));
  assert(project.includes("CODE_SIGN_ENTITLEMENTS = App/Mica.entitlements;"));
  assert.deepEqual(association(profile), {
    applinks: {
      details: [
        {
          appIDs: [example.appIdPrefix + "." + example.bundleId],
          components: [{ "/": "/auth/native-return" }],
        },
      ],
    },
  });
});
test("unsigned, debug, wrong team, host, ID, build or device family cannot pass archive verification", () => {
  const info = {
    CFBundleIdentifier: example.bundleId,
    CFBundleVersion: "9",
    CFBundleShortVersionString: "1.0.1",
    NSCameraUsageDescription: "Scan a card",
    UIDeviceFamily: [1, 2],
    CFBundleSupportedPlatforms: ["iPhoneOS"],
  };
  const rights = {
    "application-identifier": example.appIdPrefix + "." + example.bundleId,
    "com.apple.developer.team-identifier": profile.teamId,
    "com.apple.developer.associated-domains": [
      "applinks:" + new URL(services.apiOrigin).hostname,
    ],
  };
  verifyAppIdentity(profile, services, info, rights);
  for (const patch of [
    { CAPACITOR_DEBUG: "true" },
    { CFBundleIdentifier: localId },
    { CFBundleVersion: "8" },
    { CFBundleShortVersionString: "2.0" },
    { CFBundleSupportedPlatforms: ["iPhoneSimulator"] },
    { UIDeviceFamily: [1] },
    { NSCameraUsageDescription: " " },
    { NSAppTransportSecurity: { NSAllowsArbitraryLoads: true } },
  ])
    assert.throws(() =>
      verifyAppIdentity(profile, services, { ...info, ...patch }, rights),
    );
  for (const patch of [
    { "application-identifier": undefined },
    { "com.apple.developer.team-identifier": "KJ4T3ST003" },
    { "get-task-allow": true },
    { "com.apple.developer.associated-domains": ["applinks:wrong.invalid"] },
  ])
    assert.throws(() =>
      verifyAppIdentity(profile, services, info, { ...rights, ...patch }),
    );
});

test("email fallback strips codes before loading content, and link association needs explicit setup", async (t) => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { pathToFileURL } = await import("node:url");
  const { join } = await import("node:path");
  const { buildAppLinks } = await import("../scripts/build-app-links.mjs");
  const { runInNewContext } = await import("node:vm");
  const out = pathToFileURL(
    (await mkdtemp(join(tmpdir(), "mica-link-test-"))) + "/",
  );
  t.after(() => rm(out, { recursive: true, force: true }));
  const old = { ...process.env };
  t.after(() => {
    for (const k of ["MICA_IOS_PROFILE", "MICA_INCLUDE_APP_LINKS"]) {
      if (k in old) process.env[k] = old[k];
      else delete process.env[k];
    }
  });
  delete process.env.MICA_INCLUDE_APP_LINKS;
  delete process.env.MICA_IOS_PROFILE;
  await buildAppLinks(out);
  const file = new URL(".well-known/apple-app-site-association", out);
  await assert.rejects(readFile(file), { code: "ENOENT" });
  const html = await readFile(new URL("auth/native-return.html", out), "utf8");
  assert.match(html, /no-referrer/);
  assert.match(html, /noindex/);
  assert(html.indexOf('src="/auth/clear-return.js"') < html.indexOf("<body>"));
  const replaced = [];
  runInNewContext(
    await readFile(new URL("auth/clear-return.js", out), "utf8"),
    {
      history: {
        replaceState(...args) {
          replaced.push(args);
        },
      },
    },
  );
  assert.deepEqual(replaced, [[null, "", "/auth/native-return"]]);
  process.env.MICA_INCLUDE_APP_LINKS = "1";
  await assert.rejects(buildAppLinks(out), /MICA_IOS_PROFILE/);
  const fixture = new URL("fixture.json", out);
  await writeFile(fixture, JSON.stringify(example));
  process.env.MICA_IOS_PROFILE = fixture.pathname;
  await buildAppLinks(out);
  assert.deepEqual(
    JSON.parse(await readFile(file, "utf8")),
    association(profile),
  );
});

test("notices follow actual bundle inputs and stay independent of the install path", async () => {
  const { packageNotices } = await import("../scripts/pack-notices.mjs");
  const from = (path, native = false) => packageNotices({
    outputs: { "app.js": { inputs: {
      [path]: { bytesInOutput: 123 },
      "node_modules/not-shipped/index.js": { bytesInOutput: 0 },
      "app.js": { bytesInOutput: 7 },
    } } },
  }, native);
  const file = "node_modules/@supabase/supabase-js/dist/index.mjs";
  const web = await from(file);
  assert.equal(await from("../../installation/" + file), web);
  assert.match(web, /@supabase\/supabase-js /);
  assert.match(web, /tesseract\.js-core /);
  assert.match(web, /ZyzyThePizi\/pokemon-price-data[\s\S]+MIT License/);
  assert.doesNotMatch(web, /@capacitor\/ios|node_modules|installation|not-shipped/);
  const native = await from(file, true);
  assert.match(native, /@capacitor\/ios /);
  assert.match(native, /Capacitor Swift Package Manager/);
  await assert.rejects(from("node_modules/missing/index.js"), /unexpected runtime/);
  await assert.rejects(from("node_modules/@capacitor/cli/index.js"), /unexpected runtime/);
});
