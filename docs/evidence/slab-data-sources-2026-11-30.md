# Expanding Mica’s slab data

## Population

PkmnPrices Pro already includes weekly GemRate-sourced populations. Authenticated reads of card IDs 25487 and 128475 returned HTTP 200 and separate printing and grader objects on November 30. The latter is Awakening Legends Ho-Oh. Its across-grader total was 3,403. That number is unsuitable for a PSA 9 population label.

Use the exact provider card ID, printing, grader, numeric grade and premium designation. Distinguish CGC Pristine and BGS Black Label from ordinary 10s. Read the grader’s own count. Preserve nulls, source link, fetch date and last population change as separate fields. Cache weekly by card ID, share the response across copies and fetch after identity and price. Do not infer a missing grade count, assume the reported last change is the fetch date, sum duplicate providers, or use population to calculate market value. Public-facing presentation remains subject to release scope and display/cache terms. The existing internal certificate UI uses fixtures.

[PkmnPrices plans](https://www.pkmnprices.com/pricing) · [PkmnPrices population response and refresh schedule](https://www.pkmnprices.com/blog/pokemon-card-population-reports) · [GemRate partner API](https://www.gemrate.com/partner)

## Independent sales

HobbyCardIndex advertises listing-level eBay, Fanatics Collect, Goldin and Heritage sales. Its developer terms distinguish internal use and a commercial data license for a customer-facing app. Ask for a licensed sample with marketplace, transaction/listing ID, sale date, actual or unknown accepted offer, currency, shipping and buyer’s premium. Document display, retention, attribution and correction rights. PokéTT offers Japanese-first licensed data with Japanese auction/market coverage. Test both against the same difficult Japanese slabs and French CGC controls before contracting. No contract, paid account or added production provider has been created.

Deduplicate marketplace plus underlying transaction ID across feeds. Require exact printing, language, grader, grade and qualifier. Identify relistings, lots, offers without a verified amount and hammer versus premium-inclusive auction prices. Compare the incremental number of distinct qualified sales and age of the newest match over the current feed, and sample rejections manually. Preserve old successful observations through outages. Keep each source off the scan’s latency-critical path.

[HobbyCardIndex sales coverage](https://hobbycardindex.com/developers/ebay-sold-comps-api/) · [Commercial usage](https://hobbycardindex.com/developers) · [PokéTT licensing](https://pokett.app/data-licensing)

A scraper is worth considering only for an auction partner that grants automated access, display and retention rights and lacks a suitable feed. Public lot pages are already useful QA evidence. Search snippets, asking prices and paywalled charts are poor transaction feeds.
