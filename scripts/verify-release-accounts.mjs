import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { rehearsal } from "./local-rehearsal.mjs";
import { productionServices } from "./ios-release.mjs";
import {
  createNativeRuntime,
  AUTH_STORAGE_KEY,
} from "../lib/native-runtime.js";
import {
  signInWithPassword,
  updateAccountPassword,
} from "../lib/supabase-data.js";

const { api, mail, admin, client, confined } = rehearsal();
globalThis.fetch = confined;
const config = await productionServices();
const email = "rehearsal-" + randomUUID() + "@example.invalid";
const password = () => randomUUID() + "Z2!";
const oldPass = password(),
  newPass = password();
function phone(values = new Map()) {
  const runtime = createNativeRuntime(config, {
    keychain: {
      async get({ key }) {
        return { value: values.get(key) ?? null };
      },
      async set({ key, value }) {
        values.set(key, value);
      },
      async remove({ key }) {
        values.delete(key);
      },
    },
  });
  const sb = client({
    persistSession: true,
    storageKey: AUTH_STORAGE_KEY,
    storage: runtime.storage,
    flowType: "pkce",
  });
  return { runtime, sb, values };
}
const checked = new Set();
async function message() {
  for (let i = 0; i < 30; i++) {
    const { messages } = await (await fetch(mail + "/api/v1/messages")).json();
    const entry = messages.find(
      (m) => m.To.some((r) => r.Address === email) && !checked.has(m.ID),
    );
    if (entry) {
      checked.add(entry.ID);
      const body = await (
        await fetch(mail + "/api/v1/message/" + encodeURIComponent(entry.ID))
      ).json();
      const href = body.HTML.match(
        /href=["']([^"']+\/auth\/v1\/verify[^"']+)["']/i,
      )?.[1]?.replaceAll("&amp;", "&");
      assert(href, "Expected verification link in private test inbox");
      assert(new URL(href).origin === api);
      return href;
    }
    await delay(200);
  }
  throw new Error("Test delivery timed out");
}
async function verify(link, purpose) {
  const response = await fetch(link, { redirect: "manual" });
  assert([302, 303].includes(response.status));
  const url = new URL(response.headers.get("location"));
  assert(
    url.origin + url.pathname === config.authCallback,
    "Native callback must be allow-listed",
  );
  assert(
    url.searchParams.get("purpose") === purpose &&
      url.searchParams.has("state") &&
      url.searchParams.has("code"),
    "Missing scoped callback fields",
  );
  return url.href;
}
const first = phone();
let uid;
try {
  const challenge = await first.runtime.returnUrl("signup");
  const registration = await first.sb.auth.signUp({
    email,
    password: oldPass,
    options: { emailRedirectTo: challenge },
  });
  assert(
    !registration.error &&
      !registration.data.session &&
      registration.data.user?.id,
    "Require signup confirmation",
  );
  uid = registration.data.user.id;
  const signup = await verify(await message(), "signup");
  const cold = phone(first.values);
  await assert.rejects(
    phone().runtime.handleReturn(signup, cold.sb),
    /expired/,
  );
  assert.equal(await cold.runtime.handleReturn(signup, cold.sb), "signup");
  await assert.rejects(cold.runtime.handleReturn(signup, cold.sb));
  assert((await cold.sb.auth.getUser()).data.user?.id === uid);
  assert(!(await cold.sb.auth.signOut()).error);
  console.info(
    "PASS isolated inbox, cold signup, wrong-device rejection and single use",
  );
  async function reset() {
    await delay(1150);
    const redirectTo = await cold.runtime.returnUrl("recovery");
    const sent = await cold.sb.auth.resetPasswordForEmail(email, {
      redirectTo,
    });
    assert(!sent.error, "Local recovery delivery failed");
    return verify(await message(), "recovery");
  }
  const expired = await reset();
  const state = JSON.parse(first.values.get("mica.auth-return"));
  first.values.set(
    "mica.auth-return",
    JSON.stringify({ ...state, expires: Date.now() - 1 }),
  );
  await assert.rejects(cold.runtime.handleReturn(expired, cold.sb), /expired/);
  const superseded = await reset();
  const valid = await reset();
  await assert.rejects(
    cold.runtime.handleReturn(superseded, cold.sb),
    /expired/,
  );
  assert.equal(await cold.runtime.handleReturn(valid, cold.sb), "recovery");
  await assert.rejects(cold.runtime.handleReturn(valid, cold.sb));
  assert(
    !(await updateAccountPassword(cold.sb, newPass)).error,
    "Password update rejected",
  );
  assert(!(await cold.sb.auth.signOut()).error);
  assert((await signInWithPassword(client(), email, oldPass)).error);
  assert(
    (await signInWithPassword(client(), email, newPass)).data.user?.id === uid,
  );
  console.info(
    "PASS isolated inbox, expired and superseded links, warm reset, old password rejection and new login",
  );
} finally {
  if (uid) assert(!(await admin.auth.admin.deleteUser(uid)).error);
}
