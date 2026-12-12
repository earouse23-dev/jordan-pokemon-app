import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { hydrateWatchlistEntry } from "../lib/supabase-data.js";
import {
  IDENTITY_RULE_VERSION,
  canonicalCollectorNumber,
  canonicalEdition,
  canonicalFinish,
  cardListingTitle,
  canonicalLanguage,
  canonicalPromoType,
  collectibleIdentitySnapshot,
  normalizeVariantOption,
  resolveIdentityCandidates,
  sealedProductMatches,
  selectVariantOption,
  variantDifferenceFields,
  variantOptionSummary,
} from "../lib/identity.js";

test("sealed provider refresh cannot substitute language, type or package variant", () => {
  const saved = { id: "sealed:42", cardState: "sealed", name: "Crown Zenith Elite Trainer Box", set: "Crown Zenith", language: "ja", productType: "elite_trainer_box", sealedVariant: "Pokemon Center", sealedRegion: "JP" };
  assert.equal(sealedProductMatches(saved, { ...saved, language: "Japanese" }), true);
  for (const change of [{ language: "en" }, { productType: "booster_box" }, { sealedVariant: "Standard" }, { sealedRegion: null }, { name: "Another Box" }])
    assert.equal(sealedProductMatches(saved, { ...saved, ...change }), false);
});

const benchmark = JSON.parse(
  await readFile(
    new URL("./fixtures/identity-benchmark-v1.json", import.meta.url),
    "utf8",
  ),
);

test("Add card keeps the watched printing and catalog ID when the user changes the slab label", () => {
  const identity = {
    name: "Umbreon VMAX", set: "Evolving Skies", number: "215/203", language: "en",
    variant: "Holofoil", variantId: "013f583f-beb7-4a37-bd64-76e36418e1cf", finish: "holofoil",
    edition: "unlimited", promoType: "none", identityStatus: "exact", gradeQualifier: "Pristine",
    externalIds: { tcgdex: "swsh7-215" }, providerCardId: "swsh7-215",
  };
  const watch = hydrateWatchlistEntry({ id: "watch-id", identity_snapshot: identity, grader: "CGC", grade: 10, card_state: "graded" });
  const first = selectVariantOption(watch, watch.variantId);
  const chosen = selectVariantOption({ ...watch, variantOptions: [first] }, first.id);
  const snapshot = collectibleIdentitySnapshot(watch, chosen.id);
  for (const key of ["variantId", "variant", "edition", "finish", "promoType", "language", "identityStatus"])
    assert.equal(snapshot[key], identity[key], key);
  assert.equal(watch.gradeQualifier, "Pristine");
  assert.equal(Object.hasOwn(snapshot, "gradeQualifier"), false, "the new label is a separate choice");
  for (const patch of [{ edition: "unknown" }, { promoType: "unknown" }, { variantId: null }, { catalogMatchPending: true }, { identityStatus: "needs_review" }])
    assert.equal(collectibleIdentitySnapshot({ ...watch, ...patch }, watch.variant).identityStatus, "needs_review");
  assert.equal(selectVariantOption({ ...watch, variantOptions: [] }, first.id).status, "needs_review");
});

test("copy snapshots preserve saved legacy printing without inferring edition or verification", () => {
  const saved = {
    uid: "owned-copy", collectibleId: "saved-unresolved-identity", variantId: null,
    name: "Pikachu", set: "Synthetic beta", number: "01", language: "en",
    variant: "holo", finish: "holo", edition: "unlimited", promoType: "unknown",
    cardState: "graded", identityStatus: "needs_review", variantMetadata: {},
  };
  const option = selectVariantOption(saved, saved.variant);
  assert.equal(option.id, null);
  assert.equal(normalizeVariantOption(option).id, null, "an unresolved collectible is not a variant ID");
  const copy = collectibleIdentitySnapshot(saved, option.label);
  for (const field of ["collectibleId", "variantId", "variant", "finish", "edition", "promoType", "language"])
    assert.equal(copy[field], saved[field], field);
  assert.equal(copy.identityStatus, "needs_review");
  assert.equal(selectVariantOption({ ...saved, finish: null, edition: null }, saved.variant).finish, "unknown");
  assert.equal(selectVariantOption({ ...saved, finish: null, edition: null }, saved.variant).edition, "unknown");
  const removed = selectVariantOption({ ...saved, variantOptions: [] }, saved.variant);
  assert.notEqual(removed.status, "exact");
  assert.equal(removed.finish, "unknown");
});

test("canonical identity normalizes supported language and variant aliases", () => {
  assert.equal(canonicalLanguage("Japanese"), "ja");
  assert.equal(canonicalLanguage("zh-TW"), "zh-tw");
  assert.equal(canonicalLanguage("not a language"), null);
  assert.equal(canonicalCollectorNumber("025 / 165"), "25/165");
  assert.equal(canonicalCollectorNumber("SM01"), "sm01");
  assert.equal(canonicalFinish("Reverse Holo"), "reverse_holofoil");
  assert.equal(canonicalFinish("1st Edition Holofoil"), "holofoil");
  assert.equal(canonicalEdition("1st Edition Holofoil"), "first_edition");
  assert.equal(canonicalPromoType("Black Star Promo"), "black_star");
});

test("variant options keep stable IDs and expose the fields that differ", () => {
  const options = [
    normalizeVariantOption({
      id: "normal-id",
      finish: "normal",
      edition: "",
      language: "en",
    }),
    normalizeVariantOption({
      id: "reverse-id",
      finish: "reverse holofoil",
      edition: "",
      language: "en",
    }),
  ];
  assert.equal(options[0].id, "normal-id");
  assert.equal(options[1].finish, "reverse_holofoil");
  assert.deepEqual(variantDifferenceFields(options), ["finish"]);
  assert.equal(
    selectVariantOption({ variantOptions: options }, "reverse-id").id,
    "reverse-id",
  );
});

test("snapshots separate stable identity fields from condition and grade state", () => {
  const snapshot = collectibleIdentitySnapshot(
    {
      id: "provider-card",
      cardId: "card-id",
      name: "Pikachu",
      set: "151",
      number: "025/165",
      language: "en",
      variantOptions: [
        {
          id: "variant-id",
          collectibleId: "variant-id",
          finish: "reverse_holofoil",
          edition: "unlimited",
          language: "en",
        },
      ],
    },
    "variant-id",
  );
  assert.equal(snapshot.collectibleId, "variant-id");
  assert.equal(snapshot.variantId, "variant-id");
  assert.equal(snapshot.finish, "reverse_holofoil");
  assert.equal(snapshot.identityRuleVersion, IDENTITY_RULE_VERSION);
  assert.equal("grade" in snapshot, false);
  assert.equal("condition" in snapshot, false);
});

for (const fixture of benchmark) {
  test(`identity benchmark: ${fixture.caseId}`, () => {
    const result = resolveIdentityCandidates(
      fixture.observed,
      fixture.candidates,
    );
    assert.equal(result.recommendedId, fixture.expectedId);
    assert.equal(result.requiresConfirmation, true);
    if (fixture.expectedId) assert.equal(result.status, "exact");
    else {
      assert.equal(result.status, "review");
      assert.ok(result.ambiguity.length > 0);
    }
  });
}

test("a close variant can never win when an observed discriminator conflicts", () => {
  const result = resolveIdentityCandidates(
    {
      name: "Pikachu",
      set: "151",
      number: "025/165",
      language: "ja",
      finish: "reverse holo",
      edition: "unlimited",
      promoType: "none",
    },
    [
      {
        id: "wrong-language",
        name: "Pikachu",
        set: "151",
        number: "025/165",
        language: "en",
        finish: "reverse holo",
        edition: "unlimited",
        promoType: "none",
      },
    ],
  );
  assert.equal(result.status, "unsupported");
  assert.equal(result.recommendedId, null);
});

test("profile action snapshots keep language, finish, and unknown distinctions exact", () => {
  const base = {
    id: "shared-provider-id",
    name: "Pikachu",
    set: "Test Set",
    number: "25/100",
  };
  const snapshots = [
    ["en-reverse", "en", "reverse_holofoil"],
    ["en-holo", "en", "holofoil"],
    ["ja-reverse", "ja", "reverse_holofoil"],
    ["ja-holo", "ja", "holofoil"],
  ].map(([id, language, finish]) =>
    collectibleIdentitySnapshot(
      {
        ...base,
        language,
        variantId: id,
        variantOptions: [
          {
            id,
            collectibleId: id,
            label: finish,
            finish,
            edition: "unknown",
            promoType: "unknown",
            language,
            status: "needs_review",
          },
        ],
      },
      id,
    ),
  );
  assert.equal(new Set(snapshots.map((item) => item.variantId)).size, 4);
  assert.deepEqual(
    snapshots.map(({ language, finish, edition, promoType }) => ({
      language,
      finish,
      edition,
      promoType,
    })),
    [
      { language: "en", finish: "reverse_holofoil", edition: "unknown", promoType: "unknown" },
      { language: "en", finish: "holofoil", edition: "unknown", promoType: "unknown" },
      { language: "ja", finish: "reverse_holofoil", edition: "unknown", promoType: "unknown" },
      { language: "ja", finish: "holofoil", edition: "unknown", promoType: "unknown" },
    ],
  );
});

test("variant summary removes repeated display fragments without clearing printing facts", () => {
  const option = normalizeVariantOption({ label: "Holofoil", finish: "holofoil", language: "en", edition: "first_edition", promoType: "stamped", status: "needs_review" });
  const before = structuredClone(option);
  const summary = variantOptionSummary(option);
  assert.equal(summary.split(" · ").filter(value => value === "Holofoil").length, 1);
  assert.match(summary, /EN/); assert.match(summary, /confirm details/);
  assert.deepEqual(option, before);
  assert.equal(option.edition, "first_edition"); assert.equal(option.promoType, "stamped");
});

test("identity snapshots retain an explicit release year without deriving purchase dates", () => {
  assert.equal(collectibleIdentitySnapshot({ releaseYear: 1999 }).release, 1999);
  assert.equal(collectibleIdentitySnapshot({ release: "2000-04-01", releaseYear: 1999 }).release, "2000-04-01");
  assert.equal(collectibleIdentitySnapshot({ purchaseDate: "2026-01-01" }).release, null);
});

test("listing titles distinguish finish, edition, language and exact slab grade without guessing", () => {
 const item = { name: "Blastoise", set: "Base Set", number: "2/102", language: "en", release: "1999-01-09" };
 const printing = { finish: "holofoil", edition: "unlimited", promoType: "none" };
 assert.equal(cardListingTitle(item, printing, { cardState: "graded", gradingCompany: "PSA", grade: "9" }), "1999 · Blastoise · Base Set · #2/102 · Holofoil · Unlimited · English · PSA 9");
 assert.match(cardListingTitle(item, { ...printing, finish: "non_holo", edition: "first_edition" }), /Non-Holo · 1st Edition/);
 assert.match(cardListingTitle(item, {}), /Finish unconfirmed · Edition unconfirmed/);
 const saved = { ...item, gradingCompany: "CGC", grade: "10", gradeQualifier: "Pristine" };
 assert.match(cardListingTitle(saved, printing), /CGC 10 Pristine$/);
 assert.match(cardListingTitle(saved, printing, {cardState:"graded", gradeQualifier:""}), /CGC 10$/);
 assert.doesNotMatch(cardListingTitle(saved, printing, {cardState:"raw"}), /CGC|Pristine/);
});


test("PSA abbreviated first-edition labels use the same printing context", () => {
  for (const edition of ["1st Ed", "1ST ED.", "first ed.", "1st Ed Holofoil", "first_edition"]) assert.equal(canonicalEdition(edition),"first_edition");
  assert.equal(canonicalEdition("unlimited"),"unlimited");
  assert.notEqual(canonicalEdition("limited edition"),"first_edition");
  assert.equal(normalizeVariantOption({label:"Holofoil",finish:"holofoil",edition:"1st Ed",language:"ja"}).edition,"first_edition");
});

test("unknown and free-text scanner fields cannot become exact printing facts", async () => {
  const {observedScanPrinting} = await import("../lib/identity.js");
  assert.deepEqual(observedScanPrinting({finish:"Holo",edition:"2006",promoType:null}),
    {finish:"holofoil",edition:"unknown",promoType:"unknown"});
  assert.equal(observedScanPrinting({edition:"1ST ED."}).edition,"first_edition");
});
