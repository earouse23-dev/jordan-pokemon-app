# Mica market coverage · 16 December 2026

## Reading the card page

A completed purchase with its own settlement receipt can contribute to the sales history and, if it meets the existing rules, MICA Price. The receipt records the original amount. A dated exchange rate makes a USD estimate possible. A user can inspect the source without exposing their own collection.

**Ungraded market history** displays daily guide prices for the selected printing. Choose the market and time range, then expand the dates to check individual values. The card's grade and its sales chart stay intact. **Cardmarket ungraded guide** also provides an independently archived EUR trend under Price details. Both views can refer to Cardmarket. Counting them as independent sales would inflate volume.

**Reported transactions**, **Japan · Ungraded shop prices**, **Store price history** and **Auction references** are separate evidence. Offers, grade-level reports without individual verifiable receipts, shop buybacks and index estimates cannot change a user's saved value, alerts, profit or portfolio.

## What the public data adds

These counts refer to the validated import and local archive at the review date. The number of identifiers is different from the number of cards with observations. Never add unlike units.

| Source | Coverage at review | How it reaches Mica |
| --- | --- | --- |
| [Collector Crypt](https://docs.collectorcrypt.com/marketplace/program), Magic Eden Core and [Tensor Core](https://github.com/tensor-foundation/marketplace/blob/main/program/src/event.rs) | Of 6,102 archived purchases, 3,767 qualify for publication. They include 3,754 Collector Crypt, 7 Magic Eden and 6 Tensor receipts for vaulted cards. By grader, 2,093 PSA, 1,667 CGC and 7 BGS. | Existing finalized Solana receipt importer and account-independent market cache. Newly resolved printings recover 144 PSA sales across 107 printing and grade combinations. 2,335 remain unmatched. |
| [Exchange API](https://github.com/fawazahmed0/exchange-api) and [Frankfurter](https://frankfurter.dev/) | Restores 247 previously published receipts without a conversion. Five newly matched receipts also use the fallback for December 3. | The secondary dated public rate is used only on an HTTP 404 from the primary date archive. Amount, day, base, quote and effective dates must validate. Preserve the original and the rate source. |
| TCGplayer and Cardmarket via [CardCorpus](https://www.cardcorpus.com/docs/prices) | 58,155 TCGplayer IDs and 62,278 Cardmarket IDs map to 63,797 distinct catalog cards. Another 33,736 language-specific TCGdex aliases link into those IDs. Dates depend on the exact copy. English Evolving Skies Umbreon VMAX 215/203 returned 1,042 USD daily prices from February 8, 2024 to December 15, 2026. | Opt-in history uses a local server index, then an anonymous first-party file request only for the selected product. No extra paid lookups. |
| [Cardmarket](https://www.cardmarket.com/en/Pokemon/Data/Price-Guide) and a [dated archive](https://github.com/ZyzyThePizi/pokemon-price-data/tree/7fe24f246be6f43f0623ffa62ed388d1f6bcb141) | 6,988,738 positive trend observations across 68,401 Pokémon single products and 75 recorded dates from September 16 to December 16, 2026. 4,799,048 standard and 2,189,690 foil values. | Official daily snapshots plus one offline backfill. Data across conditions and languages. No interpolation in the stored values. The trend archive is bundled on reviewed releases. |
| Yuyu-tei via [Tokyo Card Report](https://tokyocardreport.com/prices/) | 46,215 dated Japanese shop asks for 516 cards across M4, M5, M6 and M6a, with 201 quoted buybacks. | A daily licensed bulk file. Prices stay in yen. A stock flag or buyback only describes its snapshot date. |
| [TCG Prices](https://tcgprices.app/data) | 2,816 in-stock regional lows across 855 English and Japanese sealed products. US 775, Canada 671, UK 356, Australia 354, EU 461, Singapore 199. | Daily sealed CSV. Require exact product ID, language and title. One observed low per region and day. Preserve local currencies. |
| [Renaiss Index](https://index.renaissos.com/api-docs) | 57 distinct reported observations, including 38 Site S, 4 Site A and 15 TCGplayer. The initial public searches identified eight eligible slab paths. 6,330 catalog candidates across 149 releases can support ongoing discovery. | Use public transaction rows only. Preserve published source labels, grading company, numeric grade, label, condition and currency. Search results supply identifiers only. Individual availability will vary. |
| [CardTrack](https://cardtrack.com/data/top-100) | Existing curated auction archive of 73 references, including seven previously added Alt results. | Existing reviewed CSV importer. This patch leaves the auction archive untouched. |

The two marketplace ID maps overlap. A valid map entry may lead to an empty history for a particular finish, language, edition or date. The reported series are samples. No inference of grade from the page title, assumed USD to USDC parity, zero prices for missing days, synthetic sales, or reassignment across graders.

## Collection and operation

The existing signed-in Mac job runs at **08:15 local** with `python3 -B scripts/collect-market-data.py --public-sales`. Keep the Mac available, online and linked to the intended Supabase project. This is a local schedule. Deploying the site alone does not keep the job running. No additional scheduled Vercel task was added. The paid providers and their user-driven cache settings remain independent.

1. Cardmarket snapshots accumulate in `benchmarks/private/market-archive.sqlite3`. The app can also refresh its latest official guide independently.
2. `market_references.py` imports the two licensed bulk files. It reserves at most five anonymous [Renaiss](https://index.renaissos.com/terms) reads per UTC day on this machine. One search rotates through public catalog names, two history reads rotate through eligible slabs, one samples recent reports and one refreshes a raw product. Discovery does not examine user collections. Authorization and quota errors pause remaining index reads. Already reserved reads do not repeat on restart.
3. `benchmarks/private/market-references.sqlite3` retains dates, rotation and acknowledged digests. Changed groups are sent through the existing linked-project CLI in batches of 50, under hashed `market-references:v1:` keys. Publication retry uses local data. The original receipt collector runs independently and merges event IDs under `public-sales:v1:`. No remote migration or client write is involved.
4. `GET /api/market-sales?keys=ja.95.psa.10,tokyo.m4.120` returns verified receipt buckets and a separate references object. It does not use paid data. The card checks printing, language, number, grade and qualifier again. An empty or conflicting report stays out.
5. `GET /api/market-sales?guide=t246723`, `?guide=m574273` or `?guide=d.en.swsh7-215` resolves the selected product. The server accepts a bounded catalog key and uses a fixed host. It rejects arbitrary URLs, unexpected currencies, malformed dates and invalid prices. A warm server shares concurrent requests and caches good responses for a day. A client retains its last good reference in memory across failed refreshes. This cache is separate from saved collection values.
6. Inspect `benchmarks/private/market-archive-run.log`, `benchmarks/private/market-archive-errors.log` and `launchctl print gui/$(id -u)/app.mica.public-market-archive`. Run the existing job once to retry pending publications if needed. Do not delete the archives or run a second copy on a different host.

## Rebuilding reviewed data

The [CardCorpus license](https://www.cardcorpus.com/docs/download) covers the catalog under CC BY 4.0. These files adapt printing facts and product IDs only. The application credits the source wherever prices or additional identities are displayed. No images or card text are sourced from this dataset.

Download the [December 16 dataset ZIP](https://github.com/cardcorpus/pokemon-card-dataset/releases/download/2026-12-16/cardcorpus-dataset.zip) outside the checkout. Verify the checksum below. The script reads only expected JSON members. Review a new snapshot before updating the pinned digest and prefix.

```sh
shasum -a 256 /path/to/cardcorpus-dataset.zip
# 9c4500638d9a91ca84cb605ec204643f01391ec5df8a747c45103729ab1abc39
python3 -B scripts/build-market-index.py /path/to/cardcorpus-dataset.zip
```

The Cardmarket archive uses the MIT-licensed history at commit `7fe24f246be6f43f0623ffa62ed388d1f6bcb141`. The build includes its license in ThirdPartyNotices.txt. For the initial import, download only the history files and price manifest. The builder verifies each Git blob against the reviewed revision. At least two overlap dates each need 50,000 matching products. A single conflicting trend aborts import. The reviewed snapshots agreed on all four overlap dates. The routine export reuses existing compressed history and appends Mica's official snapshots.

```sh
git clone --filter=blob:none --no-checkout https://github.com/ZyzyThePizi/pokemon-price-data.git /path/to/history-repo
git -C /path/to/history-repo checkout 7fe24f246be6f43f0623ffa62ed388d1f6bcb141 -- history prices/manifest.json
python3 -B scripts/collect-market-data.py --export-guide assets/cardmarket --trend-archive /path/to/history-repo
# Later reviewed exports
python3 -B scripts/collect-market-data.py --export-guide assets/cardmarket
```

## Source limits and verification

[Reverse API Engineer](https://github.com/kalil0321/reverse-api-engineer/tree/3e14ceb7f92e4dba2af129f7380fbd29c05ab904) assisted offline domain checks and extraction briefs for sanitized, permitted public responses. Its browser recorder and account replay mechanisms are absent from production. Published feeds and API documentation define each adapter. Exclude new data from eBay, Goldin and Fanatics, including PWCC. Do not import Card Ladder's account data, blended indices, unlabeled presale estimates, bundles, or restricted auction histories. Existing user-initiated price checks remain available. Keep an unavailable source on hold until its access terms and an auditable match are available.

```sh
python3 -B tests/market-collector.test.py
python3 -B tests/market-references.test.py
python3 -B tests/public-sales.test.py
python3 -B tests/auction-references.test.py
node --test tests/market-sales.test.js tests/guide-history.test.js
npm run test:native
CI=1 npm run release:check
```

Verify an English graded card with separate USD and EUR guides, an exact Japanese slab and a Japanese shop quote. Changing the guide timeframe or currency must leave the primary price and transaction chart untouched. A genuine receipt can add a dated sale. Repeated publication must report no outstanding writes. Releasing a new build is separate from acknowledging database updates. Preserve both the release revision and post-publication counts in the operator's private verification report.
