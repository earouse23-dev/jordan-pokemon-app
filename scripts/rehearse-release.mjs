// macOS release drill. The fixed ports are intentionally different from the normal stack.
// Only ever start/stop an isolated stack created by this process.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { basename, join } from "node:path";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rehearsal } from "./local-rehearsal.mjs";

process.umask(0o077);
assert.equal(
  process.platform,
  "darwin",
  "These disposable database checks expect the Mac development environment",
);
const context = "colima-mica-dev";
const workdir = mkdtempSync("/tmp/mica-client-06c-");
const project = basename(workdir).toLowerCase();
const base = join(workdir, "supabase");
const env = {
  HOME: process.env.HOME,
  PATH: process.env.PATH,
  DOCKER_CONTEXT: context,
  MICA_CLIENT_06_DOCKER_CONTEXT: context,
  MICA_CLIENT_06_PROJECT_ID: project,
  MICA_CLIENT_06_WORKDIR: workdir,
  MICA_CLIENT_06_DISPOSABLE: "1",
  MICA_CLIENT_05I_DOCKER_CONTEXT: context,
  MICA_CLIENT_05I_PROJECT_ID: project,
  MICA_CLIENT_05I_WORKDIR: workdir,
  MICA_CLIENT_05I_DISPOSABLE: "1",
};
function run(cmd, args, input) {
  try {
    return execFileSync(cmd, args, {
      input,
      encoding: "utf8",
      env,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 10e6,
      timeout: 300000,
    });
  } catch (err) {
    // Never print the command environment, database keys, auth codes or Mailpit payloads.
    const file = args.find((a) => /\.(mjs|js)$/.test(a));
    const location = err.stderr?.match(
      /(?:scripts|tests)\/[\w-]+\.m?js:\d+:\d+/,
    )?.[0];
    if (args.includes("node_modules/@playwright/test/cli.js")) {
      console.error(
        err.stdout?.match(
          /^[\w.-]+\.spec\.js \d+ (?:timedOut|failed) attempt \d+$/gm,
        ),
      );
    }
    throw new Error(
      [cmd, file ?? args[0], "failed", err.status ?? err.code, location]
        .filter(Boolean)
        .join(" "),
    );
  }
}
const dbOpts = ["--project-id", project, "--workdir", workdir];
let created = false;
try {
  const socket = run("docker", [
    "context",
    "inspect",
    context,
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]).trim();
  assert(socket.startsWith("unix://"));
  assert(
    !run("docker", [
      "ps",
      "-a",
      "--filter",
      "label=com.supabase.cli.project=" + project,
      "-q",
    ]).trim(),
  );
  assert(
    !run("docker", [
      "volume",
      "ls",
      "-q",
      "--filter",
      "name=" + project,
    ]).trim(),
  );
  mkdirSync(base);
  cpSync("supabase/migrations", join(base, "migrations"), { recursive: true });
  const auth = readFileSync("supabase/config.toml", "utf8").split(
    "[auth]\n",
  )[1];
  assert(
    auth?.includes('site_url = "https://jordan-pokemon-app.vercel.app"') &&
      !/\[auth\.email\.smtp\]/.test(auth),
  );
  writeFileSync(
    join(base, "config.toml"),
    `project_id = "${project}"
[api]
port=56821
[db]
port=56822
major_version=17
shadow_port=56820
[db.seed]
enabled=false
[realtime]
enabled=false
[studio]
enabled=false
port=56823
[inbucket]
enabled=true
port=56824
[analytics]
enabled=false
[edge_runtime]
enabled=false
[storage]
enabled=true
file_size_limit="12MiB"
[auth]
${auth.replace('site_url = "https://jordan-pokemon-app.vercel.app"', 'site_url = "http://127.0.0.1:56891"').replace('max_frequency = "1m"', 'max_frequency = "1s"')}`,
  );
  console.log("Creating a new disposable Supabase stack with local mail");
  created = true;
  run("supabase", [
    "start",
    "--workdir",
    workdir,
    "-x",
    "realtime,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor",
  ]);
  Object.assign(process.env, env);
  const { data } = rehearsal();
  const dir = "supabase/tests/database";
  const suites = readdirSync(dir)
    .filter((f) => f.endsWith(".test.sql"))
    .sort();
  assert(suites.length >= 7);
  let count = 0;
  for (const name of suites) {
    const output = run(
      "docker",
      [
        "exec",
        "-i",
        "supabase_db_" + project,
        "psql",
        "-X",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
        "-Atq",
      ],
      readFileSync(join(dir, name)),
    );
    const n = Number(output.match(/^1\.\.(\d+)\s*$/m)?.[1]);
    assert(n > 0 && !/^not ok|Bail out!|# (?:TODO|SKIP)/im.test(output), name);
    assert.equal(output.match(/^ok \d+/gm)?.length, n, name);
    count += n;
  }
  console.log("PASS", count, "SQL assertions across", suites.length, "suites");
  Object.assign(env, {
    MICA_LOCAL_SUPABASE_URL: data.API_URL,
    MICA_LOCAL_SUPABASE_ANON_KEY: data.ANON_KEY,
    MICA_LOCAL_SUPABASE_SERVICE_KEY: data.SERVICE_ROLE_KEY,
  });
  const out = run(process.execPath, [
    "--test",
    "--test-reporter=tap",
    "--test-concurrency=1",
    "tests/graded-copy-persistence.test.js",
    "tests/portfolio-history-persistence.test.js",
    "tests/detailed-printing-persistence.test.js",
  ]);
  assert(/^# skipped 0$/m.test(out) && /^# fail 0$/m.test(out));
  console.log("PASS disposable database persistence cases with no skips");
  for (const name of ["accounts", "lifecycle"]) {
    run(process.execPath, ["scripts/verify-release-" + name + ".mjs"]);
    console.log("PASS", name);
  }
  Object.assign(env, {
    MICA_CLIENT_07E_PROJECT_ID: project,
    MICA_CLIENT_07E_WORKDIR: workdir,
    MICA_CLIENT_07E_DISPOSABLE: "1",
    CI: "1",
  });
  const drill = run(process.execPath, [
    "node_modules/@playwright/test/cli.js",
    "test",
    "tests/browser/physical-copies.spec.js",
    "tests/browser/sealed-collector.spec.js",
    "--grep",
    "form saves to disposable database|disposable sealed form",
    "--project",
    "desktop-chromium",
    "--project",
    "mobile-webkit",
    "--workers=1",
    "--retries=0",
    "--output",
    join(workdir, "test-results"),
  ]);
  assert.match(drill, /expected: 3,\s*skipped: 1,\s*flaky: 0,\s*unexpected: 0/);
  console.log(
    "PASS printing details in two browsers and interrupted sealed save in Chromium",
  );
  const restore = JSON.parse(
    run(process.execPath, ["scripts/verify-beta-restore.mjs"]),
  );
  assert(
    restore.ownerDownloadVerified &&
      restore.encryptedRoundTrip &&
      restore.postSnapshotDeletionReplayed &&
      restore.restoredOtherAccountReadsDenied,
  );
  console.log(
    "PASS synthetic database and private file restore in",
    restore.rehearsalMs,
    "ms",
  );
} finally {
  if (created) run("supabase", ["stop", ...dbOpts, "--no-backup"]);
  rmSync(workdir, { recursive: true, force: true });
}
