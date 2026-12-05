# Slab pricing and populations, December 4, 2026

## Estimate accuracy

The customer-facing MICA Price uses distinct completed transactions for the exact printing, edition, language, grader, grade, qualifier and currency. It requires three eligible sales within 90 days and a sale within 30 days. It weights the latest seven sales by recency with a 30-day half-life and includes all eligible sales on the cutoff day. The last sale remains available separately.

| Replay panel | Targets | Priced | Median absolute error, MICA / last sale | 90th percentile, MICA / last sale |
| --- | ---: | ---: | ---: | ---: |
| Development | 414 | 336 | 4.94% / 6.79% | 14.67% / 24.30% |
| Separate cards and grades | 243 | 189 | 7.05% / 7.57% | 23.71% / 28.18% |

Scores use earlier-day observations ingested before the target day and exclude subsequent corrections. The holdout had twelve card/grade contexts. Nine supplied comparable forecasts, all PSA. Errors describe individual sales. Coverage and accuracy on rare issues, CGC and BGS need independent validation. Run `node scripts/evaluate-mica-price.mjs <private-snapshot-directory>` on files named `sales0.json`, etc., containing the requested lookup and authenticated sales response.

## Auction evidence

The reviewed CardTrack snapshot matches 29 English PSA 10 printings, with 208 sales underlying published medians and 34 dated references across Fanatics Collect, Goldin, Alt, PWCC and Heritage Auctions. A median's sale count can include a displayed sale. Keep these figures separate. Some sources give the month only. The curated high-end archive includes results back to 2022 for first-edition Base Set Charizard. These references are available on matching card details, separate from the eBay-based forecast and daily price chart.

Refresh with `python3 scripts/refresh-auction-references.py`, review changes in dates, amounts, identity matches and source attribution, and publish the reviewed snapshot. Collection and scan requests reuse the bundled data. The two exports are one attributed source and do not provide complete venue histories or transaction identities for the aggregate sales.

[CardTrack licensed exports](https://cardtrack.com/data) · [Top 100](https://cardtrack.com/data/top-100/data.csv) · [Record sales](https://cardtrack.com/data/record-sales/records.csv) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

## Population coverage

The PkmnPrices population capability returns GemRate reports by printing and grader. The detail page selects the exact grade and expands to all reported grades for that same printing and grader. A recorded zero is distinct from an absent count. The provider report caches separately from the sales feed for seven days and is shared across grades. An unmatched printing, a missing grade, or an ambiguous variant must never borrow another population.

[PkmnPrices population documentation](https://www.pkmnprices.com/docs/population) · [Registered sale types](https://www.pkmnprices.com/docs/ebay-listings)
