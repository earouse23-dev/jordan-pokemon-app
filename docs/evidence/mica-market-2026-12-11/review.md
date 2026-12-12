# Mica market data and interface review

Reviewed December 11, 2026.

## What we learned from Komp

In the installed Komp app, the Pokémon analytics list put each slab's grade, change and sales activity beside its trend. Opening Charizard #146 PSA 10 showed its population and let the user inspect recent sales, see which were unverified and look at current listings separately. A collector could answer “what sold?” directly from the price. The public product description also identifies sold listings and slab scanning as central workflows. [Komp on the App Store](https://apps.apple.com/us/app/komp-tcg-comp-cards/id6757382005)

Mica now lets a collector expand MICA Price to see each supporting transaction, its date and its original listing. The headline estimate continues to use its existing weighted median. The ungraded Cardmarket guide has its own disclosure. Graded population shows the selected grade first, with the full reported distribution one tap below.

## Saved and watched slabs

Each saved slab keeps its grading company, grade and specific label with its printing. A standard label and an unconfirmed label are distinct. Changing a watched label invalidates the old comparison. A saved CGC Pristine 10 can only use a Pristine 10 sale for the same card. Clearing the label suppresses its sales and auction links while retaining the rest of the watch. The price guide, live listings, venue references and population counts are kept separate from the MICA Price calculation.

On older positions that predate the label field, Mica can restore a standard label only from the prior validated comparison for that exact saved position, printing, grader, grade and currency. It leaves explicit unknowns and ambiguous CGC and BGS 10 labels unresolved. This read-time recovery leaves the collection record intact.

Each portfolio publish now stores a small price summary alongside its full evidence. The collection restores a matching on-device snapshot first. On a new device it can read the signed-in owner’s summary while loading the inventory. A different inventory revision, a missing preview or a failed read follows the existing recovery path. The client retries interrupted read-only summary requests without replaying edits.

Watches restore a matching price from an account-specific device cache. Checks run after 24 hours, measured from retrieval. If a check fails, the last matching price stays visible. For Umbreon VMAX 215/203 the standard CGC 10 had 24 matching eBay sales and the Pristine 10 had 26. The two lists shared no listing IDs. Population counts were 1,291 and 425 respectively.

## Price charts

The old preview retained both extremes of each sampling interval. A dense history could therefore look like a sequence of spikes. The preview now selects a representative bend in each interval. Each curve passes through the retained observations and stays within the range between its endpoints. Long, dense slab histories use weekly medians calculated from the underlying matched sales. Short ranges keep the daily values. Dense daily card and portfolio series use monotone curves through their original values. Sparse observations use straight lines. A gap longer than 30 days breaks the slab sale line. The dated sale records remain available for inspection. If the chart library fails to download, the portfolio shows recorded endpoints when present and the card opens its dated price table.

Both screenshots replay the same 188 retained Umbreon VMAX PSA 10 sales. The previous chart connected 78 daily medians. The new full-range chart shows 17 weekly medians, so its percentage compares the first and last weekly medians. Weeks without a sale add no points. The browser test recomputed the medians for each week and verified all 188 dated records remained available. The amount at each point can be checked against the sales in that calendar week. Light and dark appearances, chart controls, sparse data and touch interaction were exercised on mobile WebKit and desktop Chromium. [Previous chart](chart-before.png) · [Updated chart](chart-after.png)

## Collection and add-card workflow

Camera, photo upload and name search sit together. On desktop the Add cards sidebar link focuses search, and Scan card starts the camera. A collector can reach all three on a phone without scrolling past secondary actions. Collection favorites use a distinct filled state, keyboard users can open the price and population disclosures, and reduced-motion preferences are respected. Checks covered widths from 320 to 1920 CSS pixels. [Add cards on a phone](add-cards-phone.png) · [Grade population](population-by-grade.png)

## Data coverage

The December 11 Cardmarket import matched 71,575 singles with prices out of 76,362 catalog products. A live guide and a bundled fallback use the same exact product IDs. A separate historical check recovered a $540.24 USD raw market observation for Umbreon VMAX 215/203 on February 8, 2024. The local verification archive completed 27 distinct lookups with 2,527 unique eBay sales, including 2,090 graded sales and 437 raw sales. The 25 graded population reports contained 461 grade counts. The historical sample covered 35 months. The app and collector share the authenticated sales archive route. The private historical sample remains local and separate from the published charts. A live population check returned 13,050 for the selected Charizard ex PSA 10 and 18 grade rows. These are observations from their respective sources on particular dates. The collector records unresolved identities and source coverage for each inventory run. [Collector usage and sources](../../market-data-collector.md)

The attributed auction import matched 66 dated results across five venues and 58 distinct printing and grade combinations, including a CGC Pristine 10. Period medians and individual reported sales are labeled independently. [CardTrack public data](https://cardtrack.com/data)
