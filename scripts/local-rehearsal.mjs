// Only a newly created, uniquely named local test stack may receive synthetic accounts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

export function rehearsal() {
  const env = process.env,
    project = env.MICA_CLIENT_06_PROJECT_ID;
  const context = env.MICA_CLIENT_06_DOCKER_CONTEXT;
  assert.equal(env.MICA_CLIENT_06_DISPOSABLE, "1");
  assert.equal(env.DOCKER_CONTEXT, context);
  assert(context && context !== "production");
  const run = (cmd, args) =>
    execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  assert(
    run("docker", [
      "context",
      "inspect",
      context,
      "--format",
      "{{.Endpoints.docker.Host}}",
    ])
      .trim()
      .startsWith("unix://"),
  );
  const dir = realpathSync(env.MICA_CLIENT_06_WORKDIR);
  assert.match(dir, /^\/(?:private\/)?tmp\/mica-client-06c-[a-zA-Z0-9]+$/);
  assert.equal(project, dir.split("/").pop().toLowerCase());
  const data = JSON.parse(
    run("supabase", ["status", "--workdir", dir, "-o", "json"]),
  );
  const api = data.API_URL,
    mail = data.MAILPIT_URL;
  const sql = (query) =>
    run("docker", [
      "exec",
      "supabase_db_" + project,
      "psql",
      "-X",
      "-Atq",
      "-v",
      "ON_ERROR_STOP=on",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-c",
      query,
    ]).trim();
  for (const [name, origin, bind] of [
    ["db"],
    ["kong", api, "8000/tcp"],
    ["inbucket", mail, "8025/tcp"],
  ]) {
    const [entry] = JSON.parse(
      run("docker", ["inspect", "supabase_" + name + "_" + project]),
    );
    assert.equal(entry.Config.Labels["com.supabase.cli.project"], project);
    assert.equal(
      realpathSync(entry.Config.Labels["com.supabase.cli.workdir"]),
      dir,
    );
    if (name === "db")
      assert(entry.Mounts.some((m) => m.Name?.includes(project)));
    else {
      assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.notEqual(new URL(origin).port, "54321");
      assert.equal(
        entry.HostConfig.PortBindings[bind][0].HostPort,
        new URL(origin).port,
      );
    }
  }
  assert(data.SERVICE_ROLE_KEY && data.ANON_KEY);
  const transport = globalThis.fetch;
  const confined = (input, init = {}) => {
    const origin = new URL(input instanceof Request ? input.url : input).origin;
    assert(
      origin === api || origin === mail,
      "Test request left the isolated stack",
    );
    return transport(input, {
      ...init,
      redirect: init.redirect === "manual" ? "manual" : "error",
      signal: init.signal ?? AbortSignal.timeout(12000),
    });
  };
  const client = (auth = {}, key = data.ANON_KEY) =>
    createClient(api, key, {
      global: { fetch: confined },
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
        ...auth,
      },
    });
  return {
    api,
    mail,
    client,
    sql,
    admin: client({}, data.SERVICE_ROLE_KEY),
    confined,
    data,
  };
}
