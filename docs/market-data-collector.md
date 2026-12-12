# Pokémon market data collection

Run from the repository root with Python 3.9 or newer. The public import requires no API key. It joins Cardmarket's official Pokémon singles catalog and daily EUR price guide by numeric product ID, retains dated snapshots in SQLite, and exports the current guide used by the app.

```sh
python3 scripts/collect-market-data.py --export-guide assets/cardmarket
```

Keep the database on persistent storage. The default is the git-ignored `benchmarks/private/market-archive.sqlite3`. Use `--db /path/to/market-archive.sqlite3` to choose another location. Keep the same file across runs to build history. The import uses two bulk requests on a fresh day. Repeated runs reuse each feed once its publication date matches the UTC day. If an early run sees yesterday’s data, a later run can check again 15 minutes after the previous publication’s usual time. If the feed is still late, the next retry waits at least six hours. Failed imports roll back their source transaction. A revised same-day guide replaces that day's rows. An older publication cannot roll the guide back.

The existing Mac launch agent `~/Library/LaunchAgents/app.mica.public-market-archive.plist` runs the public import at 08:15 local time in the signed-in session. It updates the private archive only. Check `benchmarks/private/market-archive-run.log` and `benchmarks/private/market-archive-errors.log` for results. No login or provider token is kept in this job. The app reads a cached daily feed and falls back to the reviewed guide shards included with each release. Updating the archive does not publish a release or update customer records.

## Owned and watched cards

With a signed-in `MICA_ACCESS_TOKEN`, `--my-inventory` reads owned, listed and watched cards for that account through row-level security, selecting card and printing fields. For a local export, use **Account → Download backup** and supply the downloaded JSON. A public card identity array is also accepted. Set `MICA_ACCESS_TOKEN` to a valid user session in the process environment for licensed sources. Licensed calls go to Mica's production sales and offers routes. Account inventory reads go to Mica's Supabase service under the signed-in user ID. These share the application's provider budget, durable deduplication and caching. Holding counts, costs, notes, certificate numbers, transaction history and contact information are excluded from the collector's lookup and storage.

```sh
python3 scripts/collect-market-data.py --my-inventory
python3 scripts/collect-market-data.py --inventory /private/path/mica-collection-backup.json --resolve-products
```

Each distinct printing, language and slab grade has its own inventory context. Incomplete or conflicting identities are counted under `needs_identity`. Older backups may lack edition or finish. Export a current backup to retain those fields. Sealed products have a separate market and are outside the single-card import.

| Data | Tables and matching scope |
| --- | --- |
| Cardmarket catalog and EUR price guide | `products` stores published product metadata. `guide` stores raw field names and source day by product ID. Price fields are pan-European, ungraded product references. |
| eBay sold history through PkmnPrices | `sales` stores provider-validated sales by source sale ID within an exact card context. Provider withdrawals remove invalidated sales. The app route retains the provider pagination cursor. |
| TCGplayer and Cardmarket listings through PkmnPrices | `evidence.source = 'offers'` stores dated asking-price snapshots for eligible raw lookups. These are distinct from sold prices. |
| Grader populations through PkmnPrices | `population` snapshots retain the selected grade count, all published grades for that grader and provider date where supplied. Missing counts remain unknown. An explicit reported zero is retained. The app caches the complete report for seven days. |
| Attributed auction results | `auction_references` snapshots reuse the reviewed CardTrack subset for exact language, printing, grader, grade and qualifier. Results identify the venue, date and amount as reported. Refresh the source with `python3 scripts/refresh-auction-references.py` before a reviewed release. |
| Historical US raw market prices | `tcgplayer_raw_history` stores source-day USD market prices with the archive URL. Requires exact TCGplayer product ID, language category and printing subtype. A slab's raw underlying product reference is always identified as raw. |

`partial` means the server has saved a continuation. The default run takes up to eight passes for active cards, stopping on no progress, errors or a throttle. Set `--archive-passes 1` for a single pass. On a rate limit, wait the reported interval and resume. Network errors retain prior records. `needs_session` means no authorized request was made. `no_records` means a successful lookup had no matching evidence.

## All grades and raw sales

```sh
python3 scripts/collect-market-data.py --my-inventory --coverage-batches 8
```

The optional second pass uses Mica's authenticated sales endpoint with `phase=coverage`. It first groups confirmed printings across copies, watches and grade labels. It then rotates among the least recently checked printings, following up to two 20-row pages per batch. The existing daily provider limit, pacing and shared request cache still apply. Budget for catalog resolution in addition to listing pages. The public bulk job makes no authenticated requests.

PkmnPrices' [sold listings endpoint](https://www.pkmnprices.com/docs/ebay-listings) returns both graded and ungraded sales when the grade filters are omitted. A private archive per provider product retains the original dated observations. Backfill, ingestion and correction cursors are independent. Regrades and withdrawals supersede previous versions by provider ID and eBay item number. Each app request checks the resolved card, language, printing, grader, grade and qualifier again. Partial archives leave targeted lookups available. Complete fresh archives can serve additional grades without buying another set of listing pages.

The local `coverage` evidence contains counts, date bounds and the longest interval between sales for each populated tier and currency. A missing grade has no qualifying sale in the scanned data. A gap in this feed does not prove there were no sales elsewhere. Raw eBay condition is unspecified. Keep these transactions separate from raw condition-specific quotes, asking prices, auction references and population counts. The app preserves sale dates and counts, including when the chart connects widely separated observations.

### Background collection

After it processes the due portfolios, the existing daily portfolio job can spend up to 27 seconds collecting sales for active products. It reads only endpoint paths from the latest 1,000 successful card, history, population and offer requests in the past 30 days. It discards unrelated paths and duplicates. The collector's own eBay requests cannot put a product back into rotation. A saved cursor advances before each product so a busy or discontinued card cannot block the rest of the list.

Only the scheduled job can start this pass. A manual refresh or a retry on the same UTC day does not run another pass. The job skips collection when customer updates fail, owners remain in the queue, time is short, or the existing allowance cannot leave half of the daily budget for the app. Each pass has at most eight products with two pages of 20 records each. The maximum reservation is 320 credits from the existing 20,000 daily allocation. Every request still uses the shared rate and credit limits. The backfill resumes at the saved page on another pass. A partial archive cannot replace a targeted quote.

Sales remain separate by printing, language, company, grade, slab label and currency. The selector supports PSA, BGS, CGC, TAG, SGC, ACE, DSG, GSG, KSA and PGS. A market match does not imply that population or certificate information is available for that grader. Listings that name an additional grading company or conflict with the provider grade are excluded. A raw listing's wear shorthand never establishes a verified condition.

### Matching and chart intervals

For exact sold prices, retain collector-number series and suffixes (TG01, GG01 and 1 are different). Compare grade, grader and label independently. A PSA grade cannot stand in for a missing collector number. An explicit 9.0 is equivalent to 9. Raw condition and population data do not imply a sale price.

Charts use the matched transactions in the selected range. With at least 12 sale dates spanning at least 42 days, the full transaction rows can support weekly medians. If at least eight weeks have sales and the median number per active week is below three, use the trailing 14-day median as of the last sale in each active week. Count each physical sale once in the reported totals. Long breaks use a lighter solid connection between known values, with no synthetic date, hover value or area fill inside the gap. Dated sales remain available.

For a title rule update, run `scripts/prepare-sales-replay.sql` in preview mode first. It queues only IDs previously rejected on canonical identity, matching them to the latest retained exact provider records. With `apply_review` enabled it writes candidates to unlocked derived caches only. The API screens each candidate again, preserves correction and freshness boundaries and never returns the queue to a client. No previous SQL migration is needed.

## Missing Cardmarket product IDs

The app resolves a missing product ID when the collector opens the ungraded guide. Signed-in inventory imports do the same. For backup files, add `--resolve-products` to enable this step. Only the public card name, set, language, number and optional TCGdex ID go to the catalog. If there is no saved TCGdex ID, resolution requires one unique catalog match by set, language and full collector number. The detail record must match the card's name, set, number, language and catalog ID before its Cardmarket product ID can be used. The local `cardmarket_links` table reuses results across copies and grades for 24 hours. These links do not change the slab price or replace the sales history.

## Prices older than one year

Optional TCGplayer raw snapshots begin on February 8, 2024. Each day is fetched once for the requested inventory, regardless of card count. Only dates with a matching observation are stored. Use step 1 for daily observations or step 7 for a weekly sample. Completed card/date lookups are skipped on reruns.

With a history date, `--my-inventory` and `--resolve-products` also look up missing TCGplayer IDs. The collector reads the public English and Japanese set and product catalogs from [TCGCSV](https://tcgcsv.com/faq). It sends only category and set IDs. Each set is downloaded at most once per run. The local database remembers matches and misses for 24 hours. Throttling and service errors stop further catalog requests for that run without caching a miss.

Resolution requires a unique set, card name and full collector number including denominator. The historical row must also match the language category, finish and edition. Unresolved printings, special stamps and ambiguous products stay out. A missing date remains a gap. The local import preserves the original collection and watchlist entries. These USD observations are ungraded product references for internal review. They never count as individual sales, slab estimates or verified raw-condition comps.

If the Pokémon mirror returns HTTP 404 and the host has `/usr/bin/bsdtar`, the collector tries the [original TCGCSV file for that date](https://tcgcsv.com/faq). It streams only Pokémon prices through the same checks and records the actual source URL. The fallback requires no installation on macOS. A throttle or authorization failure never triggers this fallback. Multiple grades referring to one underlying raw product contribute a single observation per price subtype and date.

```sh
python3 scripts/collect-market-data.py --inventory /private/path/mica-collection-backup.json --resolve-products \
  --history-from 2024-02-08 --history-through 2024-03-08 --history-step 7
```

For example, Umbreon VMAX 215/203 is TCGplayer product 246723, English, Holofoil. Its February 8, 2024 raw market price was $540.24. This is an underlying raw product observation. The PSA 10 comparison relies on exact graded sale evidence.

## Sources and checks

Cardmarket publishes a [Pokémon price guide](https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json) and [singles catalog](https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_6.json). See its [publisher guidance on downloads](https://insight.cardmarket.com/en/Articles/the-state-of-cardmarket-2024). Daily TCGplayer observations come from the [TCGCSV daily archive](https://tcgcsv.com/faq) via the [Pokémon-only repack](https://github.com/landonrroy/pokefolio-data). The curated auction subset comes from [CardTrack](https://cardtrack.com/data) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Marketplace and auction coverage depends on the exact products and sales each source publishes.

```sh
python3 -B tests/market-collector.test.py
node --test tests/core.test.js tests/pricing.test.js
```
