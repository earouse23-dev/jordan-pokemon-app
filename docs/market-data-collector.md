# Pokémon market data collection

Run from the repository root with Python 3.9 or newer. The public import requires no API key. It joins Cardmarket's official Pokémon singles catalog and daily EUR price guide by numeric product ID, retains dated snapshots in SQLite, and exports the current guide used by the app.

```sh
python3 scripts/collect-market-data.py --export-guide assets/cardmarket
```

Keep the database on persistent storage. The default is the git-ignored `benchmarks/private/market-archive.sqlite3`. Use `--db /path/to/market-archive.sqlite3` to choose another location. Keep the same file across runs to build history. The import uses two bulk requests on a fresh day. Repeated runs on the same UTC day reuse the saved result. Failed imports roll back their source transaction. A revised same-day guide replaces that day's rows. An older publication cannot roll the guide back.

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

`partial` sales have a saved continuation. Re-run to collect the next bounded batch, or pass `--archive-passes 5` to drain up to five batches during one run. Backfill polling follows the same provider limits as the app. Network errors and rate limits retain prior data. On a rate limit, wait the reported interval and resume. `needs_session` means no authorized request was made. A product marked `no_records` received a successful response without matching evidence. A public listing can still have no sold evidence for a specific edition, company or grade.

## Missing Cardmarket product IDs

The app resolves a missing product ID when the collector opens the ungraded guide. Signed-in inventory imports do the same. For backup files, add `--resolve-products` to enable this step. Only the public card name, set, language, number and optional TCGdex ID go to the catalog. If there is no saved TCGdex ID, resolution requires one unique catalog match by set, language and full collector number. The detail record must match the card's name, set, number, language and catalog ID before its Cardmarket product ID can be used. The local `cardmarket_links` table reuses results across copies and grades for 24 hours. These links do not change the slab price or replace the sales history.

## Prices older than one year

Optional TCGplayer raw snapshots begin on February 8, 2024. Each day is fetched once for the requested inventory, regardless of card count. Only dates with a matching observation are stored. Use step 1 for daily observations or step 7 for a weekly sample. Completed card/date lookups are skipped on reruns.

```sh
python3 scripts/collect-market-data.py --inventory /private/path/mica-collection-backup.json \
  --history-from 2024-02-08 --history-through 2024-03-08 --history-step 7
```

For example, Umbreon VMAX 215/203 is TCGplayer product 246723, English, Holofoil. Its February 8, 2024 raw market price was $540.24. This is an underlying raw product observation. The PSA 10 comparison relies on exact graded sale evidence.

## Sources and checks

Cardmarket publishes a [Pokémon price guide](https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json) and [singles catalog](https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_6.json). See its [publisher guidance on downloads](https://insight.cardmarket.com/en/Articles/the-state-of-cardmarket-2024). Daily TCGplayer observations come from the [TCGCSV daily archive](https://tcgcsv.com/faq) via the [Pokémon-only repack](https://github.com/landonrroy/pokefolio-data). The curated auction subset comes from [CardTrack](https://cardtrack.com/data) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Marketplace and auction coverage depends on the exact products and sales each source publishes.

```sh
python3 -B tests/market-collector.test.py
node --test tests/core.test.js tests/pricing.test.js
```
