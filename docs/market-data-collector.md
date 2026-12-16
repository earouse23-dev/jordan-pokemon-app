# Pokémon market data collection

Run from the repository root with Python 3.9 or newer. The public import requires no API key. It joins Cardmarket's official Pokémon singles catalog and daily EUR price guide by numeric product ID, retains dated snapshots in SQLite, and exports the current guide used by the app.

```sh
python3 scripts/collect-market-data.py --export-guide assets/cardmarket
```

Keep the database on persistent storage. The default is the git-ignored `benchmarks/private/market-archive.sqlite3`. Use `--db /path/to/market-archive.sqlite3` to choose another location. Keep the same file across runs to build history. The import uses two bulk requests on a fresh day. Repeated runs reuse each feed once its publication date matches the UTC day. If an early run sees yesterday’s data, a later run can check again 15 minutes after the previous publication’s usual time. If the feed is still late, the next retry waits at least six hours. Failed imports roll back their source transaction. A revised same-day guide replaces that day's rows. An older publication cannot roll the guide back.

## Daily public sales

The existing Mac job `app.mica.public-market-archive` runs at 08:15 local time in the signed-in session. Its only script argument is `--public-sales`. It reads the Cardmarket guide, gathers store and reported prices, and independently collects recent completed purchases. It cannot take an inventory, enable provider coverage, or request any paid sales, population or vision data. The normal in-app 24-hour provider refresh stays separate. The full guide archive stays local. A reviewed export bundles its compact trend history. Verified purchases and public references go directly to separate keys in Mica’s existing Supabase project. See [source coverage, daily limits and rebuild instructions](MICA_MARKET_COVERAGE_2026-12-16.md).

The machine must be available with network access, a working Supabase CLI login and the linked project. Check `benchmarks/private/market-archive-run.log` and `benchmarks/private/market-archive-errors.log` for the counters and `launchctl print gui/$(id -u)/app.mica.public-market-archive` for the last exit code. No provider token, database password or customer identifier belongs in the job. Keep both SQLite archives private and backed up.

- Discovery reads finalized [Solana receipts](https://solana.com/docs/rpc/http/getsignaturesforaddress) for the [Collector Crypt](https://docs.collectorcrypt.com/marketplace/program) treasury. A mention alone proves nothing. The importer checks program identifiers, instructions, settled transfers, fees and the transferred collectible. It ignores unsuccessful transactions, listings, insurance amounts and unsupported trades.
- Coverage includes Collector Crypt USDC purchases and accepted offers, supported Magic Eden Core purchases and [Tensor Core purchases and accepted bids](https://github.com/tensor-foundation/marketplace/blob/main/program/src/event.rs) for this collection. These are sales of tokens representing vaulted physical cards. This covers a subset of each venue. It does not cover every Pokémon card or unrelated collections.
- [Issuer traits](https://docs.collectorcrypt.com/metadata) retain just printing and grading facts. No owner, certificate number or photo is published. The receipt ID combines transaction signature and instruction position. The mint prevents counting repeat trades of one asset as independent observations in MICA Price. The original amount stays visible. Indicative USD conversions use a matching UTC date in the [public exchange-rate archive](https://github.com/fawazahmed0/exchange-api). An HTTP 404 for an unpublished day allows a same-date rate from [Frankfurter](https://frankfurter.dev/). Missing or invalid rates exclude the event from dollar medians.
- The public endpoint `GET /api/market-sales?keys=en.28.psa.6` only reads namespaced, hashed archive buckets. Up to 16 distinct keys share a single read. Set, name, year if supplied, number, language, finish, edition, grader, grade and label are checked again in the app. Unconfirmed variants stay out. Ungraded receipts have no verified wear condition and are kept separate from condition-specific valuations. A receipt cannot overwrite an eBay sale, modify a user's collection or change portfolio accounting.
- The daily run scans forward first, then checks at most 800 finalized transactions with a minimum 3.2 seconds between RPC requests. It pauses historical discovery while two runs of eligible work are queued. Heavy activity can leave a backlog. A failed network request preserves the cursor or queues a retry. Publication uses the existing restricted response table and only the `public-sales:v1:` namespace. Acknowledged hashes skip unchanged records. When a parser correction moves or invalidates a receipt, the old assignment is removed. The public route can serve the last record even when an import fails.
- Japanese entries can use English grading labels. `lib/market-catalog.js` resolves complete names against a local table of [TCGdex](https://tcgdex.dev/) set titles, counts and years and [bilingual species names](https://github.com/sindresorhus/pokemon). Unsupported names stay unmatched. A successful title comparison still requires the same collector number, printing, grader, grade and qualifier.
- English grading labels often use the parent expansion. Match [Galarian Gallery](https://www.pokemon.com/us/pokemon-tcg/crown-zenith/), [Trainer Gallery](https://www.pokemon.com/us/pokemon-tcg/sword-shield-silver-tempest/) and [Shiny Vault](https://assets.pokemon.com/assets/cms2/pdf/trading-card-game/checklist/swsh45_web_cardlist_en.pdf) by exact number prefix and release. [Celebrations Classic Collection](https://www.pokemon.com/static-assets/content-assets/cms2-en-uk/pdf/trading-card-game/checklist/25th_web_cardlist_en.pdf) uses the original printed numbers. The catalog mapping applies only within that release and never prices a Base Set card as a reprint.
- A compact portfolio entry keeps the latest price. Opening it restores the full saved sales list from a matching account, revision, printing and grade. A shorter rolling response preserves older receipts for the same identity. An unresolved watch can use the matching copy after the collector confirms the version. That confirmation keeps the existing target and notes.
- Collection and Watching show a dated sale per card when the normal valuation is missing. A bounded account cache holds at most 128 public receipts and rechecks each receipt against the displayed card. A successful empty result clears the fallback. Network failures retain it. Sign-out clears it. A single cached receipt does not set portfolio totals, gains, alerts or the MICA Price. History and the independent-sales estimate use the complete matching result from the archive.

For local verification and recovery, run the following from the linked repository.

```sh
python3 -B tests/public-sales.test.py
python3 -B tests/market-references.test.py
node --test tests/market-sales.test.js
python3 -B scripts/public_sales.py --limit 0            # assess existing archive
python3 -B scripts/public_sales.py --limit 0 --publish  # retry outstanding publications
python3 -B scripts/collect-market-data.py --public-sales # same job as launchd
```

Only the last two commands publish. The first publication for a new machine needs an authenticated Supabase CLI session. If publication fails, keep the SQLite database. Fix access and rerun the publication command. Each batch can safely be repeated.

## Auction references from selected venues

For the Alt and Heritage review, run this command manually before a release.

```sh
python3 -B scripts/refresh-auction-references.py --venue Alt --venue 'Heritage Auctions'
git diff -- lib/auction-references.json
python3 -B tests/auction-references.test.py
python3 -B tests/market-collector.test.py
```

The importer reads CardTrack’s [Top 100](https://cardtrack.com/data/top-100) and [record sales](https://cardtrack.com/data/record-sales) CSV files under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The files contain multiple venues. The default selection is Alt and Heritage Auctions. Supplying one or more `--venue` flags replaces that selection with the exact names supplied. The importer drops other rows before catalog lookups. The older broad refresh, including cross-market statistics, now requires an explicit `--all-venues` and is outside this review.

The ranking supplies one latest result per listed printing. The register supplies selected high-value results with source links. These are partial reports. Mica shows them under **Auction references** on matching card details, separately from the MICA Price, portfolio, alerts and sales chart. An amount can include a buyer’s premium. The import never contacts the marketplaces, uses a paid pricing key or runs in the daily job. A reviewed build publishes the bundled archive.

Check that the diff adds only the requested venues. A scoped refresh keeps earlier results and the previous summary period, excludes blended medians and counts from this download, and deduplicates by printing, grade, label, date, amount and venue. Repeating the command against the same exports should produce the same file. A catalog mismatch, ambiguous finish or unsupported grade stays out. The LV.X name variant requires both the level-up stage and the LV.X rarity in TCGdex. The H9/H09 adjustment applies only to Skyridge holos. Preserve the source spelling for display matching.

The December 16, 2026 review added seven Alt results to the existing 66 references. Four printings gained their first reference. No new Heritage result passed beyond those already stored. The review used the offline tools from [Reverse API Engineer](https://github.com/kalil0321/reverse-api-engineer) to inspect the two licensed downloads. The app and importer have no dependency on that tool or on a browser session.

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
| Attributed auction results | `auction_references` snapshots reuse the reviewed CardTrack subset for exact language, printing, grader, grade and qualifier. Results identify the venue, date and amount as reported. Follow the [selected venue review](#auction-references-from-selected-venues) before release. |
| Historical US raw market prices | `tcgplayer_raw_history` stores source-day USD market prices with the archive URL. Requires exact TCGplayer product ID, language category and printing subtype. A slab's raw underlying product reference is always identified as raw. |

`partial` means the server has saved a continuation. The default run takes up to eight passes for active cards, stopping on no progress, errors or a throttle. Set `--archive-passes 1` for a single pass. On a rate limit, wait the reported interval and resume. Network errors retain prior records. `needs_session` means no authorized request was made. `no_records` means a successful lookup had no matching evidence.

## All grades and raw sales

```sh
python3 scripts/collect-market-data.py --my-inventory --coverage-batches 8
```

The optional second pass uses Mica's authenticated sales endpoint with `phase=coverage`. It first groups confirmed printings across copies, watches and grade labels. It then rotates among the least recently checked printings, following up to two 20-row pages per batch. The existing daily provider limit, pacing and shared request cache still apply. Budget for catalog resolution in addition to listing pages. The public bulk job makes no authenticated requests.

PkmnPrices' [sold listings endpoint](https://www.pkmnprices.com/docs/ebay-listings) returns both graded and ungraded sales when the grade filters are omitted. A private archive per provider product retains the original dated observations. Backfill, ingestion and correction cursors are independent. Regrades and withdrawals supersede previous versions by provider ID and eBay item number. Each app request checks the resolved card, language, printing, grader, grade and qualifier again. Partial archives leave targeted lookups available. Complete fresh archives can serve additional grades without buying another set of listing pages.

The local `coverage` evidence contains counts, date bounds and the longest interval between sales for each populated tier and currency. A missing grade has no qualifying sale in the scanned data. A gap in this feed does not prove there were no sales elsewhere. Raw eBay condition is unspecified. Keep these transactions separate from raw condition-specific quotes, asking prices, auction references and population counts. The app preserves sale dates and counts, including when the chart connects widely separated observations.

### Daily refresh

The daily job processes due portfolios only. It never crawls previously viewed products. The optional coverage command above consumes provider credits and runs only when explicitly invoked.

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
