// Read-only smoke check. No sign-in, paid provider, customer data or outbound notifications.
import { pathToFileURL } from "node:url";
const origin = "https://jordan-pokemon-app.vercel.app";
export async function checkRelease({ expected = "", fetchImpl = fetch } = {}) {
  if (expected && !/^[0-9a-f]{12,40}$/.test(expected))
    throw new Error("Use a 12–40 character commit ID.");
  const failures = [];
  const check = async (name, path, checkBody) => {
    try {
      const response = await fetchImpl(origin + path, {
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status !== 200 || !(await checkBody(response)))
        failures.push(name);
    } catch {
      failures.push(name);
    }
  };
  const isPrivate = (res) =>
    /\bno-store\b/i.test(res.headers.get("Cache-Control") || "");
  const started = Date.now();
  await Promise.all([
    check("shell", "/", async (res) => {
      const html = await res.text();
      return (
        html.includes('id="authGate"') &&
        html.includes('id="cloudPermissionDialog"')
      );
    }),
    check("services", "/api/health?scope=core", async (res) => {
      const { status, services, release } = await res.json();
      return (
        isPrivate(res) &&
        status === "healthy" &&
        services?.auth === "healthy" &&
        services.database === "healthy" &&
        services.pricingProvider === "not_checked" &&
        services.grading === "release_hold" &&
        (!expected || release === expected.slice(0, 12))
      );
    }),
    check("features", "/api/capabilities", async (res) => {
      const data = await res.json();
      return (
        isPrivate(res) &&
        data.catalog?.status === "active" &&
        data.vision?.identification === "configured_unverified" &&
        data.vision.grading === "release_hold" &&
        data.advisor?.status === "release_hold" &&
        data.notifications?.email === "release_hold" &&
        data.notifications?.webPush === "release_hold"
      );
    }),
    check(
      "email-fallback",
      "/auth/native-return",
      async (res) =>
        isPrivate(res) &&
        res.headers.get("Referrer-Policy") === "no-referrer" &&
        /noindex/.test(res.headers.get("X-Robots-Tag") || "") &&
        (await res.text()).includes("/auth/clear-return.js"),
    ),
  ]);
  return {
    ok: failures.length === 0,
    failures: failures.sort(),
    elapsedMs: Date.now() - started,
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = await checkRelease({ expected: process.argv[2] });
  console.log(
    result.ok
      ? "PASS core health and release controls"
      : "ALERT " + result.failures.join(", "),
    result.elapsedMs + " ms",
  );
  if (!result.ok) process.exitCode = 1;
}
