import { test } from "node:test";
import assert from "node:assert/strict";
import dispatch from "../lib/held-routes.js";
import { SCAN_PERMISSION, withoutPhotoMetadata } from "../lib/cloud-scan.js";

const owner = "f4512539-1698-4957-b2e2-c98afd6fa0b1";
const requestId = "f4512539-10f9-4232-b985-c98afd6fa0b2";
const jpeg = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2Q==";
const valid = {
  mode: "identify",
  permission: SCAN_PERMISSION,
  requestId,
  images: [jpeg],
};
const request = async (overrides = {}, options = {}) => {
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
      this.body = body;
      return this;
    },
  };
  await dispatch(
    {
      url: "/api/vision",
      method: "POST",
      signal: options.signal,
      headers: {
        origin: "capacitor://localhost",
        authorization: "Bearer private-fixture-token",
        ...options.headers,
      },
      body: { ...valid, ...overrides },
    },
    res,
  );
  assert.match(res.headers["Cache-Control"], /no-store/);
  return res;
};
function services(t) {
  const prior = process.env;
  process.env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://mica-fixture.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-public",
    SUPABASE_SECRET_KEY: "private-fixture-service",
    AI_GATEWAY_API_KEY: "private-fixture-gateway",
  };
  t.after(() => {
    process.env = prior;
  });
  const calls = { auth: 0, claims: [], gateway: [], unexpected: [], logs: [] };
  for (const method of ["info", "warn", "log", "error"])
    t.mock.method(console, method, (...args) => calls.logs.push(args));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const dest = new URL(url.url ?? url);
    if (dest.hostname === "mica-fixture.supabase.co") {
      if (!init.signal) calls.unexpected.push("unbounded request");
      if (dest.pathname === "/auth/v1/user") {
        calls.auth++;
        return Response.json(
          calls.failedAuth
            ? { message: "private-fixture-identity" }
            : { id: owner },
          { status: calls.failedAuth || 200 },
        );
      }
      if (dest.pathname === "/rest/v1/rpc/claim_ai_usage") {
        calls.claims.push(JSON.parse(init.body));
        return Response.json(calls.usage ?? { allowed: true }, {
          status: calls.failedClaim || 200,
        });
      }
    }
    if (
      dest.origin === "https://ai-gateway.vercel.sh" &&
      dest.pathname === "/v1/responses"
    ) {
      calls.gateway.push(JSON.parse(init.body));
      return Response.json(
        {
          error: {
            message: "private-fixture-scan",
            code: "private-fixture-error",
          },
        },
        { status: 503 },
      );
    }
    calls.unexpected.push(dest.pathname);
    throw new Error("Unexpected test service");
  });
  t.after(() => {
    assert.deepEqual(calls.unexpected, []);
    const logs = JSON.stringify(calls.logs);
    for (const sentinel of [
      owner,
      requestId,
      jpeg,
      "private-fixture",
      "Bearer ",
      "data:image/",
    ])
      assert(!logs.includes(sentinel));
  });
  return calls;
}

test("old clients and malformed scans are stopped before account, quota and model work", async (t) => {
  const calls = services(t);
  for (const [fields, expected] of [
    [{ permission: null }, 428],
    [{ permission: "v0" }, 428],
    [{ mode: "grade" }, 503],
    [{ images: [jpeg, jpeg] }, 400],
    [{ images: [] }, 400],
    [{ images: ["data:image/jpeg;base64,bm90LWEtanBlZw=="] }, 400],
    [{ images: [[jpeg]] }, 400],
    [{ requestId: "" }, 400],
    [{ legacyLabelText: "x".repeat(4097) }, 400],
    [{ images: [jpeg + "A".repeat(1_800_000)] }, 413],
  ])
    assert.equal((await request(fields)).statusCode, expected);
  assert.equal(
    (await request({}, { headers: { "content-length": "2400000" } }))
      .statusCode,
    413,
  );
  assert.equal(
    (await request({}, { headers: { origin: "https://unrelated.invalid" } }))
      .statusCode,
    403,
  );
  assert.equal(
    (await request({}, { headers: { authorization: "" } })).statusCode,
    401,
  );
  assert.equal(calls.auth + calls.claims.length + calls.gateway.length, 0);
});

test("auth outage, unusable quota, cancellation, throttling and replay cannot spend a scan", async (t) => {
  const calls = services(t);
  calls.failedAuth = 503;
  assert.equal((await request()).statusCode, 503);
  calls.failedAuth = 401;
  assert.equal((await request()).statusCode, 401);
  calls.failedAuth = 0;
  const aborted = AbortSignal.abort();
  const canceled = await request({}, { signal: aborted });
  assert.equal(canceled.statusCode, 408);
  assert.equal(calls.claims.length, 0);
  calls.usage = { message: "private-fixture-error" };
  calls.failedClaim = 503;
  assert.equal((await request()).statusCode, 503);
  calls.failedClaim = 0;
  assert.equal((await request()).statusCode, 503);
  calls.usage = { allowed: false, retryAfter: 53 };
  const busy = await request();
  assert.equal(busy.statusCode, 429);
  assert.equal(busy.headers["Retry-After"], "53");
  calls.usage = { allowed: true, reused: true };
  assert.equal((await request()).statusCode, 409);
  assert.equal(calls.gateway.length, 0);
  for (const body of calls.claims) {
    assert.equal(body.p_user_id, owner);
    assert.equal(body.p_idempotency_key, requestId);
    assert.equal(body.p_event_type, "vision_analysis");
    assert.equal(body.p_window_seconds, 3600);
  }
});

test("approved scan has one provider attempt, no store instruction or raw account ID, and a safe outage response", async (t) => {
  const calls = services(t);
  const result = await request();
  assert.equal(result.statusCode, 502);
  assert.equal(calls.claims.length, 1);
  assert.equal(calls.gateway.length, 1);
  const [sent] = calls.gateway;
  assert.equal(sent.store, false);
  assert.deepEqual(sent.providerOptions.gateway.only, ["openai", "azure"]);
  assert.match(sent.safety_identifier, /^[0-9a-f]{64}$/);
  assert(!JSON.stringify(sent).includes(owner));
  assert(JSON.stringify(sent).includes(jpeg));
  assert(!JSON.stringify(result.body).includes("private-fixture"));
});

test("JPEG metadata stripping preserves the color profile and compressed image bytes", async () => {
  const original = new Blob(
    [
      Uint8Array.from([
        255, 216, 255, 225, 0, 4, 1, 2, 255, 226, 0, 4, 3, 4, 255, 237, 0, 4, 5,
        6, 255, 254, 0, 4, 7, 8, 255, 218, 0, 2, 1, 2, 3, 4, 255, 217,
      ]),
    ],
    { type: "image/jpeg" },
  );
  const clean = await withoutPhotoMetadata(original);
  assert.deepEqual(
    [...new Uint8Array(await clean.arrayBuffer())],
    [255, 216, 255, 226, 0, 4, 3, 4, 255, 218, 0, 2, 1, 2, 3, 4, 255, 217],
  );
  await assert.rejects(
    withoutPhotoMetadata(
      new Blob([Uint8Array.from([255, 216, 255, 225, 0, 68])], {
        type: "image/jpeg",
      }),
    ),
  );
});

test("a server pause blocks cloud scans across clients and leaves the catalog active", async (t) => {
  const { default: capabilities } = await import("../api/capabilities.js");
  const calls = services(t);
  process.env.MICA_PAUSE_CLOUD_SCANS = "1";
  const result = await request(
    { pause: false },
    { headers: { "x-pause-scans": "0" } },
  );
  assert.equal(result.statusCode, 503);
  assert.equal(result.body.code, "scan_paused");
  assert.equal(calls.auth + calls.claims.length + calls.gateway.length, 0);
  const output = {
    setHeader() {},
    status(n) {
      this.statusCode = n;
      return this;
    },
    json(body) {
      this.body = body;
    },
  };
  await capabilities(
    { url: "/api/capabilities", method: "GET", query: {}, headers: {} },
    output,
  );
  assert.equal(output.statusCode, 200);
  assert.equal(output.body.recognition.status, "paused");
  assert.equal(output.body.recognition.photoUpload, false);
  assert.equal(output.body.catalog.status, "active");
  assert.equal(output.body.vision.grading, "release_hold");
  delete process.env.MICA_PAUSE_CLOUD_SCANS;
  assert.equal((await request({ permission: null })).statusCode, 428);
  assert.equal(calls.gateway.length, 0);
});
