import fs from "node:fs";
import { execFileSync } from "node:child_process";
import {
  createHash,
  randomUUID,
  randomBytes,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import assert from "node:assert/strict";
import { rehearsal } from "./local-rehearsal.mjs";
import { createPosition } from "../lib/supabase-data.js";
const { admin, client: createOwner } = rehearsal();
const context = process.env.MICA_CLIENT_06_DOCKER_CONTEXT,
  container = "supabase_db_" + process.env.MICA_CLIENT_06_PROJECT_ID;
const restoreDb = "mica_beta_restore_" + randomBytes(8).toString("hex");
const privateDir = "/tmp/mica-beta-recovery-" + randomUUID();
fs.mkdirSync(privateDir, { mode: 0o700 });
const started = Date.now();
// Exercise encrypted backups with an ephemeral test key. The key never leaves
// this process. Real recovery requires separately managed, durable key custody.
const key = randomBytes(32);
function save(name, bytes) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(name));
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
  fs.writeFileSync(
    privateDir + "/" + name,
    Buffer.concat([nonce, cipher.getAuthTag(), encrypted]),
    { mode: 0o600, flag: "wx" },
  );
}
function recover(name, bytes = fs.readFileSync(privateDir + "/" + name)) {
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}
const run = (args, options = {}) =>
  execFileSync(
    "docker",
    [
      "--context",
      context,
      "exec",
      ...(options.input ? ["-i"] : []),
      container,
      ...args,
    ],
    { encoding: "utf8", ...options },
  );
const sql = (q) =>
  run([
    "psql",
    "-U",
    "postgres",
    "-d",
    "postgres",
    "-Atq",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    q,
  ]).trim();
try {
  const users = [];
  const removed = await admin.auth.admin.createUser({
    email: "deleted-" + randomUUID() + "@example.invalid",
    password: randomUUID() + "Q2!",
    email_confirm: true,
  });
  assert.ifError(removed.error);
  const removedId = removed.data.user.id;
  const password = "Mica-" + randomUUID() + "-9a!";
  const owner = await admin.auth.admin.createUser({
    email: "beta-restore-" + randomUUID() + "@example.invalid",
    password,
    email_confirm: true,
  });
  assert.ifError(owner.error);
  users.push(owner.data.user.id);
  const uid = owner.data.user.id,
    client = createOwner();
  assert.ifError(
    (
      await client.auth.signInWithPassword({
        email: owner.data.user.email,
        password,
      })
    ).error,
  );
  await createPosition(client, {
    identity: {
      name: "Synthetic restore",
      set: "Recovery fixture",
      number: "1/100",
      language: "en",
      variant: "Holofoil",
      providerCardId: "beta-restore-" + randomUUID(),
      externalIds: {},
      acquisitionCostKnown: true,
      acquisitionDateKnown: true,
    },
    cardState: "raw",
    rawCondition: "near_mint",
    quantity: 3,
    transactionDate: "2026-01-01",
    unitPrice: 25,
    currency: "USD",
    idempotencyKey: randomUUID(),
    acquisitionMethod: "direct_purchase",
  });
  const item = sql(
    `select id from public.collection_items where user_id='${uid}' limit 1`,
  );
  sql(
    `insert into public.position_price_observations(user_id,collection_item_id,provider,currency,valuation_type,finish,card_state,raw_condition,amount,observed_at) values('${uid}','${item}','synthetic','USD','market','holo','raw','near_mint',200,'2026-01-01'),('${uid}','${item}','synthetic','USD','market','holo','raw','near_mint',250,'2026-01-02'); update public.portfolio_views set view='{"checkedDay":"2026-01-02","total":750,"history":[{"date":"2026-01-01","value":600},{"date":"2026-01-02","value":750}]}' where user_id='${uid}'`,
  );
  const bucket = admin.storage.from("collection-item-files"),
    object = uid + "/restore/photo.png",
    bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+y5WQAAAAASUVORK5CYII=",
      "base64",
    );
  assert.ifError(
    (await bucket.upload(object, bytes, { contentType: "image/png" })).error,
  );
  const downloaded = await bucket.download(object);
  assert.ifError(downloaded.error);
  const saved = Buffer.from(await downloaded.data.arrayBuffer());
  save("photo.enc", saved);
  const archivedFile = removedId + "/restore/private.png";
  assert.ifError(
    (await bucket.upload(archivedFile, bytes, { contentType: "image/png" }))
      .error,
  );
  save("removed-photo.enc", bytes);
  assert.deepEqual(saved, bytes);
  const snapshot = sql(
    `select jsonb_build_object('copies',(select count(*) from public.collection_items where user_id='${uid}'),'quantity',(select sum(quantity) from public.collection_items where user_id='${uid}'),'transactions',(select count(*) from public.collection_transactions where user_id='${uid}'),'history',(select jsonb_agg(jsonb_build_array(amount,observed_at) order by observed_at) from public.position_price_observations where user_id='${uid}'),'view',(select view from public.portfolio_views where user_id='${uid}'),'cost',(select sum(quantity*unit_price) from public.collection_transactions where user_id='${uid}'))`,
  );
  const original = run(
    [
      "pg_dump",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-Fc",
      "--exclude-schema=cron",
      "--exclude-schema=net",
      "--exclude-schema=vault",
      // Rebuild the object index through Storage when restoring encrypted files.
      "--exclude-table-data=storage.objects",
    ],
    { encoding: "buffer", maxBuffer: 100e6 },
  );
  save("snapshot.enc", original);
  // Exercise authentication before the restore sees any untrusted bytes.
  const damaged = fs.readFileSync(privateDir + "/snapshot.enc");
  assert.throws(() => recover("photo.enc", damaged), "Swapped archive accepted");
  damaged[damaged.length - 1] ^= 1;
  assert.throws(() => recover("snapshot.enc", damaged), "Damaged archive accepted");
  assert.ifError((await bucket.remove([archivedFile])).error);
  assert.ifError((await admin.auth.admin.deleteUser(removedId)).error);
  // This in-memory list stands in for the independently retained deletion register.
  const excluded = new Set([removedId]);
  const dump = recover("snapshot.enc");
  assert(dump.equals(original));
  const toc = run(["pg_restore", "-l"], { input: dump })
    .split("\n")
    .filter(
      (line) =>
        !/EXTENSION.*(pg_cron|pg_net|supabase_vault)|\b(cron|net|vault)\b/.test(
          line,
        ),
    )
    .join("\n");

  run(["createdb", "-U", "postgres", restoreDb]);
  run(["sh", "-c", "cat > /tmp/mica-beta-restore.list"], { input: toc });
  try {
    run(
      [
        "pg_restore",
        "-U",
        "supabase_admin",
        "-d",
        restoreDb,
        "--exit-on-error",
        "--use-list=/tmp/mica-beta-restore.list",
      ],
      { input: dump, maxBuffer: 5e6 },
    );
  } catch (e) {
    throw new Error(
      "Isolated database restore failed. The raw dump and diagnostics stay private.",
    );
  }
  // Never bring up the restored service before applying post-snapshot deletions.
  // Only these two synthetic users and the non-serving test database are involved.
  const offlineQuery = (q) =>
    run([
      "psql",
      "-X",
      "-U",
      "postgres",
      "-d",
      restoreDb,
      "-Atq",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      q,
    ]).trim();
  for (const id of excluded) {
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(
      offlineQuery("select count(*) from auth.users where id='" + id + "'"),
      "1",
    );
    offlineQuery("delete from auth.users where id='" + id + "'");
    assert.equal(
      offlineQuery("select count(*) from auth.users where id='" + id + "'"),
      "0",
    );
    assert.equal(
      offlineQuery(
        "select count(*) from storage.objects where split_part(name,'/',1)='" +
          id +
          "'",
      ),
      "0",
    );
  }
  const restored = run([
    "psql",
    "-U",
    "postgres",
    "-d",
    restoreDb,
    "-Atq",
    "-c",
    `select jsonb_build_object('copies',(select count(*) from public.collection_items where user_id='${uid}'),'quantity',(select sum(quantity) from public.collection_items where user_id='${uid}'),'transactions',(select count(*) from public.collection_transactions where user_id='${uid}'),'history',(select jsonb_agg(jsonb_build_array(amount,observed_at) order by observed_at) from public.position_price_observations where user_id='${uid}'),'view',(select view from public.portfolio_views where user_id='${uid}'),'cost',(select sum(quantity*unit_price) from public.collection_transactions where user_id='${uid}'))`,
  ]).trim();
  assert.equal(restored, snapshot);
  const isolated = run([
    "psql",
    "-U",
    "postgres",
    "-d",
    restoreDb,
    "-Atq",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `begin;set local role authenticated;select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);select count(*) from public.collection_items where user_id='${uid}';select count(*) from public.position_price_observations where user_id='${uid}';select count(*) from public.portfolio_views where user_id='${uid}';rollback;`,
  ])
    .trim()
    .split("\n")
    .slice(-3);
  assert.deepEqual(isolated, ["0", "0", "0"]);
  assert.ifError((await bucket.remove([object])).error);
  for (const [path, name] of [
    [object, "photo.enc"],
    [archivedFile, "removed-photo.enc"],
  ]) {
    if (excluded.has(path.split("/")[0])) continue;
    assert.ifError(
      (await bucket.upload(path, recover(name), { contentType: "image/png" }))
        .error,
    );
  }
  assert((await bucket.download(archivedFile)).error);
  const recovered = await client.storage
    .from("collection-item-files")
    .download(object);
  assert.ifError(recovered.error);
  assert.deepEqual(Buffer.from(await recovered.data.arrayBuffer()), bytes);
  const result = {
    checkedAt: new Date().toISOString(),
    source: "owned synthetic local database",
    restoredDatabase: restoreDb,
    reconciled: JSON.parse(snapshot),
    databaseBytes: dump.length,
    storageSha256: createHash("sha256").update(bytes).digest("hex"),
    storageRestored: true,
    ownerDownloadVerified: true,
    encryptedRoundTrip: true,
    postSnapshotDeletionReplayed: true,
    rehearsalMs: Date.now() - started,
    restoredOtherAccountReadsDenied: true,
    productionData: false,
    productionBackupNotEstablished: true,
  };

  assert.ifError((await bucket.remove([object])).error);
  for (const id of users)
    assert.ifError((await admin.auth.admin.deleteUser(id)).error);
  run(["dropdb", "-U", "postgres", restoreDb]);
  console.log(JSON.stringify(result));
} finally {
  key.fill(0);
  fs.rmSync(privateDir, { recursive: true, force: true });
}
