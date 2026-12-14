import { test } from "node:test";
import assert from "node:assert/strict";
import health from "../api/health.js";
import capabilities from "../api/capabilities.js";
import { checkRelease } from "../scripts/check-release-health.mjs";

test("release health detects outages and the wrong server version without logging diagnostics or touching providers", async (t) => {
  const before = process.env;
  const expected = "22ac67e000ee975d2a17";
  t.after(() => {
    process.env = before;
  });
  process.env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://release-fixture.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-public",
    SUPABASE_SECRET_KEY: "test-key",
    AI_GATEWAY_API_KEY: "test-gateway",
    PKMNPRICES_API_KEY: "test-price",
    PKMNPRICES_PLAN: "pro",
    MICA_RELEASE_COMMIT: expected,
  };
  const unexpected = [];
  let up = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === "https://release-fixture.supabase.co/auth/v1/health")
      return Response.json({}, { status: up ? 200 : 503 });
    if (
      url ===
      "https://release-fixture.supabase.co/rest/v1/collections?select=id&limit=0"
    )
      return Response.json({ code: "42501" }, { status: 401 });
    unexpected.push("unapproved service");
    throw new Error("redaction-fixture");
  });
  const fetchImpl = async (input, opts) => {
    const url = new URL(input);
    if (
      url.origin !== "https://jordan-pokemon-app.vercel.app" ||
      opts.credentials !== "omit" ||
      opts.redirect !== "error"
    )
      unexpected.push("unapproved origin or credentials");
    if (url.pathname === "/")
      return new Response(
        '<div id="authGate"></div><dialog id="cloudPermissionDialog"></dialog>',
      );
    if (url.pathname === "/auth/native-return")
      return new Response("/auth/clear-return.js", {
        headers: {
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Robots-Tag": "noindex",
        },
      });
    const handler = {
      "/api/capabilities": capabilities,
      "/api/health": health,
    }[url.pathname];
    if (!handler) unexpected.push("unapproved API");
    const res = {
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v;
      },
      status(n) {
        this.statusCode = n;
        return this;
      },
      json(body) {
        return Response.json(body, {
          status: this.statusCode,
          headers: this.headers,
        });
      },
    };
    return handler(
      {
        method: "GET",
        query: Object.fromEntries(url.searchParams),
        url: input,
        headers: {},
      },
      res,
    );
  };
  assert.deepEqual((await checkRelease({ fetchImpl, expected })).failures, []);
  up = false;
  assert.deepEqual((await checkRelease({ fetchImpl, expected })).failures, [
    "services",
  ]);
  up = true;
  assert.deepEqual(
    (await checkRelease({ fetchImpl, expected: "123456789abc" })).failures,
    ["services"],
  );
  process.env.MICA_PAUSE_CLOUD_SCANS = "1";
  assert.deepEqual((await checkRelease({ fetchImpl, expected })).failures, [
    "features",
  ]);
  delete process.env.MICA_PAUSE_CLOUD_SCANS;
  assert.equal((await checkRelease({ fetchImpl, expected })).ok, true);
  const bad = await checkRelease({
    fetchImpl: () => {
      throw new Error("redaction-fixture");
    },
  });
  assert.equal(bad.failures.length, 4);
  assert(!JSON.stringify(bad).includes("redaction-fixture"));
  assert.deepEqual(unexpected, []);
});

test("web and native account links, signed images and private actions never populate the app shell", async () => {
  const { readFile } = await import("node:fs/promises");
  const { runInNewContext } = await import("node:vm");
  let handler;
  const origin = "https://mica.invalid";
  const fetched = [];
  runInNewContext(
    await readFile(new URL("../sw.js", import.meta.url), "utf8"),
    {
      self: {
        location: { origin },
        addEventListener(name, fn) {
          if (name === "fetch") handler = fn;
        },
      },
      URL,
      Response,
      caches: {
        open() {
          throw new Error("Unexpected cache access");
        },
        keys() {
          throw new Error("Unexpected cache access");
        },
      },
      fetch(request, options) {
        fetched.push(options);
        return Promise.resolve(new Response("OK"));
      },
    },
  );
  for (const url of [
    origin + "/auth/native-return?state=test&code=test",
    origin + "/?code=test",
    origin + "/?recovery=1&token_hash=test",
    origin + "/?error_description=test",
    origin + "/?actionId=private",
    origin + "/.well-known/apple-app-site-association",
    "https://cdn.supabase.co/storage/v1/object/sign/private/test.jpg?token=test",
  ]) {
    let response;
    const image = url.includes(".jpg");
    handler({
      request: {
        method: "GET",
        url,
        mode: image ? "cors" : "navigate",
        destination: image ? "image" : "document",
      },
      respondWith(p) {
        response = p;
      },
    });
    assert.equal((await response).status, 200);
    assert.equal(fetched.at(-1).cache, "no-store");
    if (!image) assert.equal(fetched.at(-1).referrerPolicy, "no-referrer");
  }
  const config = JSON.parse(
    await readFile(new URL("../vercel.json", import.meta.url), "utf8"),
  );
  const global = config.headers.find((r) => r.source === "/(.*)");
  assert.equal(
    global.headers.find((h) => h.key === "Referrer-Policy").value,
    "strict-origin",
  );
});

test("both release targets reject test data and private artifacts without reproducing them", async () => {
  const { checkPublicAsset } =
    await import("../scripts/public-asset-check.mjs");
  for (const name of [
    ".env",
    "credentials/key.p8",
    "assets/.env.local",
    "benchmarks/private/data.json",
    "bundle.js.map",
    "app.log",
    "tokens.har",
    "App.mobileprovision",
  ])
    assert.throws(
      () => checkPublicAsset(name, Buffer.from("x")),
      /Private or development/,
    );
  for (const value of [
    "sb_secret_" + "x".repeat(19),
    "gh" + "p_" + "p".repeat(16),
    "-----BEGIN EC PRIVATE KEY-----",
    "__nativeBridge",
  ])
    assert.throws(
      () => checkPublicAsset("app.js", Buffer.from(value)),
      (error) =>
        !error.message.includes(value) && /public assets/.test(error.message),
    );
  assert.doesNotThrow(() =>
    checkPublicAsset(
      "app-config.js",
      Buffer.from("sb_publishable_" + "x".repeat(24)),
    ),
  );
});
