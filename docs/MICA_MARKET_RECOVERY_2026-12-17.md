# Recovering graded marketplace sales · 17 December 2026 UTC

## What changed

The matching rules now recover **1,206 of 2,335 previously unmatched purchases** from the 6,102 public Pokémon transactions archived at the start of this review. All 3,767 existing receipts and their routing keys are unchanged. The new projection contains 4,973 eligible sales, 1,874 lookup keys and 3,359 distinct token IDs. A key narrows the lookup by language, collector number or issue, company and grade. It never establishes a match by itself.

| Added evidence | Count |
| --- | ---: |
| Collector Crypt | 1,200 |
| Magic Eden | 4 |
| Tensor | 2 |
| PSA | 641 |
| CGC | 542 |
| BGS | 23 |
| English | 833 |
| Japanese | 308 |
| Simplified Chinese | 65 |

The three breakdowns describe the same 1,206 transactions. They cover 785 distinct tokens and 521 exact card, printing and grade combinations. The new receipts span November 19 to December 16, 2026 UTC. With no other pricing provider in the replay, 236 combinations had at least two dated history points and 49 met the existing MICA Price thresholds. A receipt can be valid yet insufficient to support an estimate.

## How to interpret a match

1. The original importer still verifies finalized settlement, program, payment, amounts and fees. A transaction ID and instruction index identify a single purchase. Quoted prices, transfers and insured values cannot establish sales.
2. The original printing rules run first. For unresolved PSA, CGC and BGS cards, `scripts/receipt_catalog.py` matches explicitly supported release names, collector numbers, issue years, grader labels, foils, editions and distribution metadata. For promos with the same number and different stamps, it requires an exact distribution and one variant-level product ID. Gem Pack pattern digits must survive intact. Unconfirmed printings, oversized copies or ambiguous vintage labels stay out.
3. The importer uses `scripts/card-finishes.json` offline. Printing facts adapted from [CardCorpus](https://www.cardcorpus.com/docs/download) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The public catalog index for guide prices is unchanged. Independent [TCGdex](https://tcgdex.dev/) card and set metadata cross-checked 863 of the recovered receipt contexts. The remaining checks used constructed exact identities. No price, certificate, private collection or paid provider lookup is needed for this replay.
4. `lib/market-sales.js` verifies the selected printing again, including grader, numeric grade and label. Conflicting product IDs fail closed. A reviewable mapping in `lib/market-catalog.js` limits special products. The API still returns receipts separately from guide and reference values. The signed-in app can show the last matching receipt for a selected holding with no saved valuation. It does not write that price to the ledger or use it as an acquisition cost.
5. Qualifying exact PkmnPrices eBay comps can combine with multiple matching marketplace receipts. MICA Price counts each traded token once. The existing USD estimator requires three independent eligible recent observations over 90 days and at least one within 30 days. It uses a recency-weighted median of the latest seven, including ties on the cutoff date. Daily guides, asking prices and reported auction references remain separate. No new eBay, Goldin, PWCC or Fanatics crawler was added.

## Reproduce without a pricing call

Use the [December 16 dataset](https://github.com/cardcorpus/pokemon-card-dataset/releases/tag/2026-12-16). The builder verifies the ZIP digest before it reads any member. Catalog changes require a new review of alias collisions, special-product IDs, atypical printings and ambiguous numbers.

```sh
python3 -B scripts/build-market-index.py /path/to/cardcorpus-dataset.zip
git diff --exit-code -- scripts/card-finishes.json lib/cardcorpus-index.json
python3 -B tests/public-sales.test.py
python3 -B tests/market-references.test.py
python3 -B tests/market-collector.test.py
python3 -B tests/auction-references.test.py
node --test tests/market-sales.test.js
npx playwright test tests/browser/price-evidence.spec.js --grep 'recovered sales'
```

With an authorized local copy of the public archive, `python3 -B scripts/public_sales.py --db /path/to/copy.sqlite3 --limit 0` computes eligibility without network discovery or publication. Compare projected IDs, sale bodies and published hashes before publishing. Stop on a changed previous assignment or a retraction. For this batch a shadow replay added 1,206 rows, removed none and wrote nothing on the second pass. The browser checks used synthetic positions and watches, never customer collections.

## Operation and limits

The [existing public collection job](MICA_MARKET_COVERAGE_2026-12-16.md) uses the same local importer at 08:15 local time on the signed-in Mac. No schedule, paid request budget, database schema, provider secret, app account or runtime dependency changed. Newly settled events depend on the public archive keeping up. This is neither a continuous worldwide feed nor a historical archive of every auction house.

1,129 transactions are still held. Examples include missing collectible numbers, unmarked editions, foil variants, stamps and promos with multiple possible distributions. Preserve these records for later evidence. Do not substitute the closest selling grade, copy another card's price, or count guide snapshots as sales.

A separate local review tool adapts the MIT-licensed domain reader in [Reverse API Engineer](https://github.com/kalil0321/reverse-api-engineer/tree/3e14ceb7f92e4dba2af129f7380fbd29c05ab904). It checks public exports from [CardTrack](https://cardtrack.com/data) and daily [CardCorpus histories](https://www.cardcorpus.com/docs/prices). That review does not supply new auction receipts, credentials or private marketplace access. The production importer does not require that tool.
