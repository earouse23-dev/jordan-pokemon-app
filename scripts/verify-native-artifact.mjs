import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync, execFileSync } from "node:child_process";
import { checkPublicAsset } from "./public-asset-check.mjs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  root,
  json,
  localId,
  selectedProfile,
  productionServices,
  settings,
  verifyAppIdentity,
} from "./ios-release.mjs";

const store = process.argv.includes("--store");
const device = process.argv.includes("--device");
const archive = process.argv.includes("--archive");
assert(
  !(store && device) && (!archive || store),
  "Choose one verification mode",
);
const profile = store ? await selectedProfile() : null;
const services = store || device ? await productionServices() : null;
async function files(path) {
  const base = typeof path === "string" ? path : fileURLToPath(path);
  const names = [];
  for (const entry of await readdir(base, {
    recursive: true,
    withFileTypes: true,
  })) {
    assert(
      entry.isDirectory() || entry.isFile(),
      "Unexpected special file or symlink",
    );
    if (entry.isFile())
      names.push(relative(base, join(entry.parentPath, entry.name)));
  }
  return names.sort();
}
const read = (path) => readFile(new URL(path, root), "utf8");
const packageJson = JSON.parse(await read("package.json"));
const lock = JSON.parse(await read("package-lock.json"));
const pins = {
  core: "8.5.2",
  ios: "8.5.2",
  app: "8.1.1",
  preferences: "8.0.1",
  cli: "8.7.1",
};
for (const [name, version] of Object.entries(pins)) {
  const field = name === "cli" ? "devDependencies" : "dependencies";
  assert.equal(packageJson[field][`@capacitor/${name}`], version);
  assert.equal(lock.packages[""][field][`@capacitor/${name}`], version);
  assert.equal(
    lock.packages[`node_modules/@capacitor/${name}`].version,
    version,
  );
  assert(lock.packages[`node_modules/@capacitor/${name}`].integrity);
  const installed = await json(
    new URL(`node_modules/@capacitor/${name}/package.json`, root),
  );
  assert.equal(
    installed.version,
    version,
    "Install the locked dependencies before building",
  );
}
assert(!packageJson.dependencies["@capacitor/camera"]);
assert(!packageJson.dependencies["@capacitor/network"]);
const config = JSON.parse(await read("capacitor.config.json"));
const copied = JSON.parse(await read("ios/App/App/capacitor.config.json"));
assert.equal(config.webDir, "dist-native");
assert.equal(config.appId, localId);
const intended = {
  ...config,
  appId: profile?.bundleId ?? localId,
  packageClassList: ["AppPlugin", "PreferencesPlugin"],
};
assert.deepEqual(
  copied,
  intended,
  "Unexpected copied identity, Capacitor settings or plugins",
);
assert(!config.server?.url && !copied.server?.url);
assert.equal(config.loggingBehavior, "none");
assert.equal(config.ios.webContentsDebuggingEnabled, false);
const icon = await readFile(
  new URL(
    "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png",
    root,
  ),
);
assert.equal(icon.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
assert(
  icon.readUInt32BE(16) === 1024 &&
    icon.readUInt32BE(20) === 1024 &&
    icon[25] === 2,
  "Expected a 1024px opaque RGB app icon",
);
const manifest = [];
const notices = await read("dist-native/ThirdPartyNotices.txt");
for (const name of ["Capacitor Swift Package Manager", "@capacitor/ios", "@supabase/supabase-js", "chart.js", "tesseract.js-core"])
  assert(notices.includes(name), "Missing distribution notice for " + name);
const assets = await files(new URL("dist-native/", root));
for (const name of assets) {
  assert(
    !/\.env|private|fixture|internal|\.map$/i.test(name),
    `Unexpected native asset ${name}`,
  );
  const bytes = await readFile(new URL(`dist-native/${name}`, root));
  const copy = await readFile(new URL(`ios/App/App/public/${name}`, root));
  assert(bytes.equals(copy), `Unsynced asset ${name}`);
  checkPublicAsset(name, bytes);
  manifest.push({
    path: name,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
}
const copiedAssets = await files(new URL("ios/App/App/public/", root));
// Capacitor copy supplies these two empty Cordova compatibility files even without Cordova plugins.
for (const name of ["cordova.js", "cordova_plugins.js"]) {
  assert.equal((await read(`ios/App/App/public/${name}`)).trim(), "");
}
assert.deepEqual(
  copiedAssets
    .filter((name) => !["cordova.js", "cordova_plugins.js"].includes(name))
    .sort(),
  manifest.map((entry) => entry.path).sort(),
);
const publicConfig = await read("dist-native/app-config.js");
assert(!/secret|service.role|pkmnprices/i.test(publicConfig));
if (services) {
  assert(
    publicConfig ===
      "globalThis.__APP_CONFIG__=Object.freeze(" +
        JSON.stringify(services) +
        ");\n",
    "Native service settings must match the approved hosts, key and callback",
  );
} else {
  assert(
    publicConfig.includes('"supabaseUrl":""'),
    "Use --device or --store to verify configured builds",
  );
}
if (store)
  assert(
    (await read("ios/Store.local.xcconfig")) === settings(profile, services),
    "Re-run ios:prepare after changing profile",
  );
const project = await read("ios/App/App.xcodeproj/project.pbxproj");
assert(project.includes("IPHONEOS_DEPLOYMENT_TARGET = 15.0;"));
for (const file of ["MicaKeychain.swift", "MicaViewController.swift", "MicaFileExport.swift"])
  assert(project.includes(`${file} in Sources`));
assert(project.includes("PrivacyInfo.xcprivacy in Resources"));
assert(
  (await read("ios/App/CapApp-SPM/Package.swift")).includes('exact: "8.5.2"'),
);
assert(
  (await read("ios/App/App/SceneDelegate.swift")).includes(
    "MicaViewController()",
  ),
);
assert(
  (await read("ios/App/App/Base.lproj/Main.storyboard")).includes(
    'customClass="MicaViewController"',
  ),
);
assert(
  (await read("ios/App/App/Info.plist")).includes("NSCameraUsageDescription"),
);
const controller = await read("ios/App/App/MicaViewController.swift");
for (const plugin of ["MicaKeychain", "MicaFileExport"])
  assert(controller.includes(`registerPluginInstance(${plugin}())`));
const keychain = await read("ios/App/App/MicaKeychain.swift");
assert(keychain.includes("kSecAttrAccessibleWhenUnlockedThisDeviceOnly"));
assert(!/UserDefaults|print\(/.test(keychain));
const exclusion = spawnSync(
  process.execPath,
  ["scripts/verify-certificate-exclusion.mjs", "--root=dist-native"],
  { cwd: new URL("../", import.meta.url), encoding: "utf8" },
);
assert.equal(exclusion.status, 0, exclusion.stdout + exclusion.stderr);
await writeFile(
  new URL("dist-native-verified.json", new URL("ios/App/", root)),
  JSON.stringify(
    {
      pins,
      neutralPublicConfiguration: publicConfig.includes('"supabaseUrl":""'),
      assets: manifest,
    },
    null,
    2,
  ) + "\n",
);
console.info(
  `Native artifact, exact pins, shipping exclusion and copied-asset hashes verified: ${manifest.length} assets. Swift build/device validation is separate.`,
);

function verifyBundlePrivacy(app) {
  const manifest = (file) =>
    JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", file]));
  const actual = manifest(join(app, "PrivacyInfo.xcprivacy"));
  assert.deepEqual(
    actual,
    manifest(fileURLToPath(new URL("ios/App/App/PrivacyInfo.xcprivacy", root))),
  );
  assert.equal(actual.NSPrivacyTracking, false);
  assert.deepEqual(actual.NSPrivacyTrackingDomains, []);
  assert.deepEqual(actual.NSPrivacyAccessedAPITypes, [
    {
      NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
      NSPrivacyAccessedAPITypeReasons: ["CA92.1"],
    },
  ]);
  const kinds = [
    "Name",
    "EmailAddress",
    "UserID",
    "PhotosorVideos",
    "OtherUserContent",
    "PurchaseHistory",
    "OtherFinancialInfo",
    "ProductInteraction",
  ];
  assert.deepEqual(
    actual.NSPrivacyCollectedDataTypes,
    kinds.map((name) => ({
      NSPrivacyCollectedDataType: "NSPrivacyCollectedDataType" + name,
      NSPrivacyCollectedDataTypeLinked: true,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: [
        "NSPrivacyCollectedDataTypePurposeAppFunctionality",
      ],
    })),
  );
  for (const framework of ["Capacitor", "Cordova"]) {
    const bundled = manifest(
      join(
        app,
        "Frameworks",
        framework + ".framework",
        "PrivacyInfo.xcprivacy",
      ),
    );
    assert.equal(bundled.NSPrivacyTracking, false);
    for (const field of [
      "NSPrivacyTrackingDomains",
      "NSPrivacyCollectedDataTypes",
      "NSPrivacyAccessedAPITypes",
    ])
      assert.deepEqual(bundled[field], [], "Review SDK privacy changes");
  }
  const catalog = JSON.parse(
    execFileSync("xcrun", ["assetutil", "--info", join(app, "Assets.car")]),
  );
  const icons = catalog.filter(
    (item) => item.Name === "AppIcon" && item.PixelWidth === 1024,
  );
  assert(
    icons.length > 0 && icons.every((item) => item.Opaque),
    "Use an opaque compiled application icon",
  );
}
if (process.argv.includes("--compiled")) {
  const app = process.env.MICA_IOS_APP;
  assert(
    !archive && app?.endsWith(".app"),
    "Point MICA_IOS_APP at the local Xcode build",
  );
  verifyBundlePrivacy(app);
  assert.deepEqual(await json(join(app, "capacitor.config.json")), intended);
  console.info(
    "Compiled icon and application, Capacitor and Cordova privacy manifests verified. Signing remains separate.",
  );
}

if (archive) {
  const folder = process.env.MICA_IOS_ARCHIVE;
  assert(
    folder?.endsWith(".xcarchive"),
    "Set MICA_IOS_ARCHIVE to the signed archive",
  );
  const apps = join(folder, "Products", "Applications");
  const entries = await readdir(apps);
  assert.equal(entries.length, 1);
  assert(entries[0].endsWith(".app"));
  const app = join(apps, entries[0]);
  const run = (command, args, input) =>
    execFileSync(command, args, {
      encoding: "utf8",
      input,
      stdio: ["pipe", "pipe", "pipe"],
    });
  const plist = (file, input) =>
    JSON.parse(run("plutil", ["-convert", "json", "-o", "-", file], input));
  run("codesign", ["--verify", "--deep", "--strict", app]);
  const info = plist(join(app, "Info.plist"));
  const signed = plist(
    "-",
    run("codesign", ["-d", "--entitlements", ":-", app]),
  );
  verifyAppIdentity(profile, services, info, signed);
  assert.deepEqual(await json(join(app, "capacitor.config.json")), intended);
  const archivedAssets = join(app, "public");
  assert.deepEqual(await files(archivedAssets), copiedAssets);
  for (const name of copiedAssets) {
    const expected = await readFile(
      new URL("ios/App/App/public/" + name, root),
    );
    assert(
      expected.equals(await readFile(join(archivedAssets, name))),
      "Archive differs from prepared build in " + name,
    );
  }
  verifyBundlePrivacy(app);
  for (const framework of ["Capacitor", "Cordova"]) {
    run("codesign", [
      "--verify",
      "--strict",
      join(app, "Frameworks", framework + ".framework"),
    ]);
  }
  const ids = (path) =>
    run("dwarfdump", ["--uuid", path])
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(" ")[1])
      .sort();
  const binary = ids(join(app, info.CFBundleExecutable));
  assert(binary.length);
  assert.deepEqual(binary, ids(join(folder, "dSYMs", entries[0] + ".dSYM")));
  console.info(
    "Signed iOS identity, entitlements, app manifest, copied resources and matching crash symbols verified. Apple validation remains separate.",
  );
}
