// End-to-end data checks use two disposable accounts. No external API, real mail or hosted rows.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { rehearsal } from "./local-rehearsal.mjs";
import account from "../api/account.js";
import { accountBackupJson } from "../lib/core.js";
import {
  beginCollectionImport,
  stageCollectionImportRows,
  previewCollectionImport,
  commitCollectionImport,
  rollbackCollectionImport,
  createPosition,
  loadPortfolio,
  createWatchlistEntry,
  updateWatchlistEntry,
  loadWatchlist,
  updatePosition,
  recordSale,
  saveGradingResearchConsent,
  uploadCollectionPositionAttachment,
  loadCollectionPositionAttachments,
  createCollectionAttachmentDownloadUrl,
} from "../lib/supabase-data.js";

const { api, admin, client, sql, confined, data } = rehearsal();
globalThis.fetch = confined;
process.env.NEXT_PUBLIC_SUPABASE_URL = api;
process.env.SUPABASE_SECRET_KEY = data.SERVICE_ROLE_KEY;
const users = [];
const files = new Map();
const bytes = await readFile(
  new URL("../assets/coach-frame-pass.jpg", import.meta.url),
);
const buckets = [
  "grading-research",
  "grading-report-thumbnails",
  "grading-outcome-proofs",
  "collection-item-files",
];
const settings = {
  cardState: "graded",
  grader: "PSA",
  grade: "10",
  quantity: 1,
  transactionDate: "2026-09-05",
  unitPrice: 50,
  currency: "USD",
  acquisitionMethod: "direct_purchase",
};
async function person() {
  const email = "release-" + randomUUID() + "@example.invalid",
    password = randomUUID() + "-K9!";
  const made = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert(!made.error, "Could not create a local owner");
  const user = {
    email,
    id: made.data.user.id,
    async login() {
      const sb = client();
      const { data, error } = await sb.auth.signInWithPassword({
        email,
        password,
      });
      assert(!error && data.user.id === user.id);
      return { sb, token: data.session.access_token };
    },
  };
  users.push(user);
  return Object.assign(user, await user.login());
}
async function remove(user, confirmation = user.email) {
  const reply = {
    setHeader(name, value) {
      if (name === "Cache-Control") assert.equal(value, "no-store");
    },
    status(n) {
      this.code = n;
      return this;
    },
    json(body) {
      this.ok = body.ok;
      return this;
    },
  };
  await account(
    {
      method: "DELETE",
      headers: { authorization: "Bearer " + user.token },
      body: { confirmation },
    },
    reply,
  );
  return reply.code;
}
async function read(object, who) {
  const result = await who.sb.storage.from(object.bucket).download(object.path);
  return (
    result.data && Buffer.from(await result.data.arrayBuffer()).equals(bytes)
  );
}
async function attach(owner, positionId, label) {
  const payload = {
    ownerId: owner.id,
    positionId,
    file: new File([bytes], label + ".jpg", { type: "image/jpeg" }),
    caption: label,
  };
  const id = await uploadCollectionPositionAttachment(owner.sb, payload);
  assert.equal(await uploadCollectionPositionAttachment(owner.sb, payload), id);
  const rows = await loadCollectionPositionAttachments(owner.sb, positionId);
  assert(rows.length === 1 && rows[0].caption === label);
  const record = { bucket: buckets[3], path: rows[0].storage_path };
  files.set(record.path, record);
  return record;
}
try {
  const one = await person(),
    two = await person(),
    otherDevice = await one.login();
  const identity = {
    name: "Synthetic collector",
    set: "Rehearsal",
    number: "005/025",
    language: "en",
    variant: "Holofoil",
    finish: "holo",
    edition: "unlimited",
    providerCardId: "release-" + randomUUID(),
    externalIds: {},
    gradeClaimSource: "official",
    acquisitionCostKnown: true,
    acquisitionDateKnown: true,
  };
  const ids = {},
    images = {};
  for (const [label, owner] of [
    ["A", one],
    ["B", one],
    ["C", one],
    ["D", two],
  ]) {
    const payload = {
      ...settings,
      identity,
      certificationNumber: "000" + randomUUID().slice(0, 8),
      notes: label,
      idempotencyKey: randomUUID(),
    };
    ids[label] = await createPosition(owner.sb, payload);
    const reopened = owner === one ? otherDevice.sb : two.sb;
    assert.equal(
      await createPosition(reopened, payload),
      ids[label],
      "A retry must return the same copy",
    );
    images[label] = await attach(owner, ids[label], label);
  }
  assert.equal(new Set(Object.values(ids)).size, 4);
  const watch = await createWatchlistEntry(one.sb, {
    ...settings,
    userId: one.id,
    grader: "CGC",
    grade: "8.5",
    identity: { ...identity, gradeQualifier: "Standard" },
    notes: "watch only",
    targetPrice: 90,
  });
  assert.equal((await loadPortfolio(otherDevice.sb, one.id)).length, 3);
  await Promise.all([
    updatePosition(one.sb, ids.B, { notes: "edited B" }),
    updateWatchlistEntry(otherDevice.sb, watch.watchlistId, {
      notes: "edit on second device",
      targetPrice: 94,
    }),
  ]);
  // One device stages a file. A second confirms it and loses the response.
  // Retrying on either device must not apply the same file a second time.
  const job = await beginCollectionImport(one.sb, {
    sourceName: "Release rehearsal",
    fileSha256: createHash("sha256").update(randomUUID()).digest("hex"),
    headerSignature: "name|quantity",
    mapping: { name: "name", quantity: "quantity" },
    preview: { validRows: 1 },
  });
  const imported = {
    rowNumber: 2,
    idempotencyKey: randomUUID(),
    payload: {
      identity: {
        name: "Synthetic import",
        set: "Rehearsal",
        number: "006/025",
        language: "en",
        variant: "Normal",
        ingestion: { version: "mica-ingestion-v1", channel: "csv" },
      },
      cardState: "raw",
      rawCondition: "near_mint",
      quantity: 2,
      transactionDate: "2026-09-01",
      unitPrice: "5.00",
      currency: "USD",
      acquisitionMethod: "unknown",
      notes: "import only",
    },
  };
  assert.equal(await stageCollectionImportRows(one.sb, job, [imported]), 1);
  assert.equal(
    (await previewCollectionImport(otherDevice.sb, job)).validRows,
    1,
  );
  assert.equal((await loadPortfolio(one.sb, one.id)).length, 3);
  await assert.rejects(commitCollectionImport(two.sb, job));
  for (const client of [otherDevice.sb, one.sb]) {
    assert.equal(
      (await commitCollectionImport(client, job)).status,
      "committed",
    );
    const merged = await loadPortfolio(client, one.id);
    assert.equal(merged.length, 4);
    assert.equal(
      merged.find((row) => row.notes === "import only")?.quantity,
      2,
    );
  }
  await assert.rejects(rollbackCollectionImport(two.sb, job));
  assert.equal(
    (await rollbackCollectionImport(one.sb, job)).status,
    "rolled_back",
  );
  assert.equal((await loadPortfolio(otherDevice.sb, one.id)).length, 3);
  const sale = {
    collectionItemId: ids.B,
    cardState: "graded",
    transactionDate: "2026-10-01",
    quantity: 1,
    unitPrice: 80,
    currency: "USD",
    idempotencyKey: randomUUID(),
  };
  await recordSale(otherDevice.sb, sale);
  await recordSale(one.sb, sale);
  const reopened = await one.login();
  const items = await loadPortfolio(reopened.sb, one.id);
  const watchlist = await loadWatchlist(reopened.sb, one.id);
  assert.equal(watchlist.length, 1);
  assert.equal(watchlist[0].gradeQualifier, "Standard");
  assert.equal(watchlist[0].notes, "edit on second device");
  const rows = await one.sb
    .from("collection_items")
    .select("id,notes,quantity")
    .eq("user_id", one.id);
  assert(!rows.error && rows.data.length === 3);
  for (const label of ["A", "B", "C"]) {
    const item = rows.data.find((r) => r.id === ids[label]);
    assert(
      item &&
        item.quantity === (label === "B" ? 0 : 1) &&
        item.notes === (label === "B" ? "edited B" : label),
    );
    const attachments = await loadCollectionPositionAttachments(
      reopened.sb,
      ids[label],
    );
    assert(
      attachments.length === 1 &&
        attachments[0].storage_path === images[label].path,
    );
  }
  assert.equal(
    sql(
      "select count(*) from collection_transactions where collection_item_id='" +
        ids.B +
        "'",
    ),
    "2",
    "One purchase and exactly one sale",
  );
  const backup = JSON.parse(
    accountBackupJson({ items, watchlist, accountEmail: one.email }),
  );
  assert(
    backup.account.email === one.email &&
      backup.collection.length === 3 &&
      backup.watchlist.length === 1,
  );
  assert(
    backup.watchlist[0].gradingCompany === "CGC" &&
      backup.watchlist[0].gradeQualifier === "Standard" &&
      backup.watchlist[0].targetPrice === 94,
  );
  assert(
    !JSON.stringify(backup).includes(two.email) &&
      !JSON.stringify(backup).includes(one.token),
  );
  assert(
    backup.collection.find((c) => c.positionId === ids.B)?.transactions
      .length === 2,
  );
  console.info(
    "PASS two clients, lost-response retries, three copies, one sale of B, notes, photos, separate watch and JSON backup",
  );

  for (const table of [
    "collection_items",
    "collection_transactions",
    "collection_item_attachments",
    "card_watchlist",
    "import_jobs",
    "import_staged_rows",
    "import_job_items",
  ]) {
    const result = await two.sb.from(table).select("*").eq("user_id", one.id);
    assert(
      !result.error && result.data.length === 0,
      "Read isolation " + table,
    );
  }
  for (const query of [
    two.sb.from("collection_items").update({ notes: "other" }),
    two.sb.from("collection_items").delete(),
  ]) {
    const result = await query.eq("id", ids.A).select("id");
    assert(result.error || result.data.length === 0);
  }
  const checked = await one.sb
    .from("collection_items")
    .select("notes")
    .eq("id", ids.A)
    .single();
  assert(checked.data?.notes === "A");
  await saveGradingResearchConsent(one.sb, true);
  for (const bucket of buckets.slice(0, 3)) {
    const path = one.id + "/" + randomUUID() + "/front.jpg";
    const stored = await admin.storage
      .from(bucket)
      .upload(path, bytes, { contentType: "image/jpeg" });
    assert(!stored.error, "Could not stage synthetic photo");
    files.set(path, { path, bucket });
  }
  for (const { bucket, path } of files.values()) {
    if (!path.startsWith(one.id + "/")) continue;
    const handle = two.sb.storage.from(bucket);
    assert(await read({ bucket, path }, one));
    assert(!(await read({ bucket, path }, two)));
    assert((await handle.createSignedUrl(path, 60)).error);
    assert(
      (await handle.update(path, bytes, { contentType: "image/jpeg" })).error,
    );
    await handle.remove([path]);
    assert(
      await read({ bucket, path }, one),
      "Non-owner delete changed a private object",
    );
  }
  const used = await one.sb.storage
    .from(images.A.bucket)
    .createSignedUrl(images.A.path, 1);
  assert(!used.error && (await fetch(used.data.signedUrl)).ok);
  await delay(2600);
  assert(
    !(await fetch(used.data.signedUrl)).ok,
    "Expired private link still works",
  );
  console.info(
    "PASS private rows, unauthorized writes and deletes, all four photo stores and signed link expiration",
  );
  const oldLink = await createCollectionAttachmentDownloadUrl(
    one.sb,
    images.C.path,
  );
  assert.equal(await remove(one, two.email), 400);
  assert(await read(images.B, one));
  // Fail a real deletion in the middle, then repeat through the production handler.
  let failed = false;
  globalThis.fetch = async (input, init) => {
    if (
      init?.method === "DELETE" &&
      String(input).includes("/storage/v1/object/grading-report-thumbnails")
    ) {
      failed = true;
      return Response.json({ error: "synthetic outage" }, { status: 503 });
    }
    return confined(input, init);
  };
  assert.equal(await remove(one), 500);
  globalThis.fetch = confined;
  assert(failed && (await one.sb.auth.getUser()).data.user?.id === one.id);
  assert.equal(await remove(one), 200, "Expected safe retry");
  assert((await admin.auth.admin.getUserById(one.id)).error);
  for (const old of [one, otherDevice, reopened]) {
    assert((await old.sb.auth.getUser(old.token)).error);
    assert((await old.sb.auth.refreshSession()).error);
  }
  assert(!(await fetch(oldLink)).ok);
  assert.equal(
    sql(
      "select count(*) from storage.objects where split_part(name,'/',1)='" +
        one.id +
        "'",
    ),
    "0",
  );
  for (const table of [
    "collection_items",
    "collection_transactions",
    "collection_item_attachments",
    "card_watchlist",
    "import_jobs",
    "import_staged_rows",
    "import_job_items",
  ])
    assert.equal(
      sql(
        "select count(*) from public." +
          table +
          " where user_id='" +
          one.id +
          "'",
      ),
      "0",
    );
  assert(await read(images.D, two));
  assert.equal((await loadPortfolio(two.sb, two.id)).length, 1);
  console.info(
    "PASS wrong confirmation, interrupted cleanup, safe retry, session invalidation, private files, linked data and second account",
  );
} finally {
  globalThis.fetch = confined;
  for (const object of files.values())
    await admin.storage.from(object.bucket).remove([object.path]);
  for (const owner of users) await admin.auth.admin.deleteUser(owner.id);
}
