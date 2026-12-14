import { execFileSync } from "node:child_process";
import { readFile, writeFile, mkdir, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  root,
  selectedProfile,
  productionServices,
  settings,
} from "./ios-release.mjs";

const store = process.argv.includes("--store");
if (store === process.argv.includes("--device"))
  throw new Error("Choose --device or --store");
// A failed preparation must not leave a previous team's Store build enabled.
const configFile = new URL("ios/Store.local.xcconfig", root);
await unlink(configFile).catch((e) => {
  if (e.code !== "ENOENT") throw e;
});
const profile = store ? await selectedProfile() : null;
const services = await productionServices();
const run = (script, ...args) =>
  execFileSync(process.execPath, [script, ...args], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, CAPACITOR_DISABLE_TELEMETRY: "1" },
  });
const dir = new URL("ios/App/output/", root);
await mkdir(dir, { recursive: true });
const config = new URL("native-public.json", dir);
await writeFile(config, JSON.stringify(services) + "\n");
run(
  "scripts/build.mjs",
  "--native",
  "--public-config=" + fileURLToPath(config),
);
run("node_modules/@capacitor/cli/bin/capacitor", "copy", "ios");
if (store) {
  const file = new URL("ios/App/App/capacitor.config.json", root);
  const copied = JSON.parse(await readFile(file, "utf8"));
  await writeFile(
    file,
    JSON.stringify({ ...copied, appId: profile.bundleId }, null, 2) + "\n",
  );
}
if (store) await writeFile(configFile, settings(profile, services));
try {
  run("scripts/verify-native-artifact.mjs", store ? "--store" : "--device");
} catch (e) {
  if (store) await unlink(configFile);
  throw e;
}
console.log(
  store
    ? "Release inputs prepared. Archive validation and signing are separate."
    : "Local device build prepared with the approved service settings.",
);
