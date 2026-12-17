# Price history coverage · 17 December 2026

## Reading the chart

Open the card, select a source and choose **All**. The left edge is the first observation for the selected series. A first day varies by printing, grade, currency and source. There is no fixed July cutoff.

| Tab | Interpretation | Use in valuations |
| --- | --- | --- |
| Sales or Card prices | Exact, dated comps or existing price records for the selected card. Archived eBay receipts are rechecked against the current identity and joined to the appropriate history. A repeated transaction counts once. | Existing eligibility rules still apply. A historical receipt alone cannot become the latest quote. |
| Market trend | A USD series for a particular printing and grade, or the provider's RAW estimate. Changing the comparison leaves the collection, watch, grade and price untouched. | Chart only. The provider uses overlapping sale windows and can carry a last sale into an estimate. |
| Raw market | Ungraded guides across conditions. Older daily averages and newer market prices have separate keys on the graph. EUR and USD stay separate. | Chart only. Never substitute raw for a missing slab, edition, label, finish or condition. |

A gap in published data is different from a day with zero sales. Do not count an interpolated segment, a window's sample count, a repeated quote or a source's high/low as additional transactions. A rolling estimate is dated when reported, which can be different from the sale date.

## Evidence and attribution

- The earlier [Cardmarket summary](MICA_MARKET_COVERAGE_2026-12-16.md) counted 6,988,738 guide values over 75 observation dates across 68,401 products. That describes breadth. It cannot supply five years of graded sales.
- Historical TCGplayer daily aggregates from [TCGdex/price-history](https://github.com/tcgdex/price-history/tree/a1edbb96a4d5eac727bf77ab6bd2a28fadc919b5) are distributed under the [MIT notice](../scripts/tcgdex-price-history.LICENSE). Mica adapts [CardCorpus](https://www.cardcorpus.com/docs/download) product, edition, finish, identifier and release-date data under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The merge retains one date per printing. Existing [CardCorpus market values](https://www.cardcorpus.com/docs/prices) have priority on overlapping days.
- The TCGdex file spans 12 Nov 2022 to 24 Sep 2024. Mica kept 1,660,690 condition entries, weighted by observation count into 1,516,962 daily averages on 21,267 finishes across 12,217 English products. It held 558,387 source entries. **765,812 averages** on 19,973 finishes of 11,404 products precede 8 Feb 2024, the start of the newer file. Counts exclude no-data days. The 1,516,962 includes overlap with the newer source.
- [Prices by PokeInvest](https://www.pokeinvest.io) under its [commercial display and attribution terms](https://www.pokeinvest.io/data/commercial-use). The initial chart import covers 218 printings in 64 sets, 7,221 raw estimates and 83,087 graded estimates on 6,851 grade series across PSA, CGC, BGS, SGC, TAG, ACE and HGA. Of these, 432 graded series span at least 1,460 days and 290 span at least 1,095 days with 30 or more points. The median is only four observations per grade. Recent cards cannot have older history than their release. Leave the linked credit visible. Do not publish source files or expose a bulk export.
- Individual marketplace sales follow the [existing settlement checks](MICA_MARKET_RECOVERY_2026-12-17.md). A successful signature is a lead. A sale needs an eligible purchase, public card metadata, exact grade and printing, corroborated currency and same-day conversion. Keep foreign exchange audit information. Do not use bids, mints, vault transfers, unresolved labels, guesses at transaction dates or guessed editions.

## How data enters Mica

1. `lib/cardcorpus-guide.js` looks up a single card in server-only compressed blocks. It can return verified historical USD averages when the current guide is unavailable. A missing observation is never filled with a synthetic value. The raw index is excluded from the browser shell.
2. `api/market-sales.js` accepts an explicit product, edition/finish and track. `lib/trend-source.js` requires a supported catalog identity. On ingestion it also checks external product ID, set, number, title, variant, release date, estimator, windows, currency, price range, dates and sequence. Ambiguous or conflicting responses are held. `lib/market-sales.js` validates the projection again against the card before display.
3. Guest reads and earlier-history hints use Mica's cache only. On a signed-in user's explicit chart request, an uncached or expired, unambiguous SKU can use the provider's public keyless REST lookup. `lib/trend-cache.js` uses the existing Supabase cache lease, a shared rolling cap of 32 reservations per 24 hours, at most one per SKU a day, and a seven-day success TTL. A 401, 403 or 429 pauses the shared lookup. Failed refreshes leave the last usable data in place. A mismatched variant never replaces an exact history. No scanning loop, paid provider keys, new scheduled jobs or schema changes.
4. Cached grade charts retain one estimate series per grade under the hashed exact variant. Only the requested projection and an index of available labels and start dates are returned. The provider's [public MCP](https://www.pokeinvest.io/pokemon-card-mcp-server) supplied the initial batch within its free cap. Snapshot input, intermediate files, transaction evidence, and database credentials must stay private.
5. `scripts/public_history.py` uses the existing importer in a separate SQLite snapshot. It checkpoints the historical signature cursor, validates finalized pages and spreads requests across UTC dates without looking at price. Existing daily cursors are independent. It cannot publish. Pause on upstream limits. Before importing a delta, take a current backup, require an idle writer, compare every existing ID and amount, reject conflicts or retractions, replay the exact-client matcher and negative controls, and prove a second pass adds zero. Only promote reviewed additive receipts through the existing publisher. Confirm remote readback.

## Reproduction and verification

Use the pinned [English TCGdex archive](https://codeload.github.com/tcgdex/price-history/tar.gz/a1edbb96a4d5eac727bf77ab6bd2a28fadc919b5) and CardCorpus 2026-12-16 snapshot. The builders validate the source revision, content hashes and identifiers. Use Python 3.12 and Node 24. Keep the input and trend output outside the checkout.

```sh
python3 -B scripts/build-raw-history.py "$TCGDEX_ARCHIVE" "$CARDCORPUS_ZIP"
python3 -B scripts/build-trend-index.py "$CARDCORPUS_ZIP"
node scripts/stage-market-trends.mjs "$PRIVATE_RESPONSES" "$NEW_PRIVATE_FILE"
python3 -B tests/public-history.test.py
python3 -B tests/public-sales.test.py
node --test tests/guide-history.test.js tests/market-trends.test.js tests/market-sales.test.js tests/price-history.test.js tests/exact-sold-valuation.test.js
npx playwright test tests/browser/price-evidence.spec.js
```

Review conflicted and omitted IDs, batch hash, date ranges, raw and grade counts before seeding chart rows. Require insert-only writes and identical-content verification. Keep existing rows on conflict. Read back a sample on mobile WebKit and desktop Chromium with paid calls disabled. Check that changing grade, currency, period and tab preserves the selected card and price. Verify negative cases for unconfirmed editions and slab labels. Recheck release routing, third-party notices and the service-worker shell when the archive or client changes.

Coverage is source-specific. Report the earliest and last observations, unique days, long gaps and transaction counts separately. These figures do not establish equivalence to Card Ladder or a ten-year transaction feed.
