# Mica engineering handoff · 12 December 2026

## Read this first

Mica helps collectors identify a Pokémon card, check prices, and track their own copies and watches. Jordan's primary use case is graded slabs. Opening a saved card should immediately show its last trustworthy value. New sales can improve the price history only when the printing and grading label actually match.

The main model owns sequencing, cross-file review, release decisions and the final report. A worker should take **one numbered assignment** below, run the specified checks and return evidence. Keep a short checkpoint after each assignment. Never assume a previous model's test is a pass on changed code.

**Start here when resuming.** Read `AGENTS.md`, `docs/MICA_SOFTWARE_ROADMAP.md`, `docs/MICA_CLIENT_PIVOT_2026-09-17.md`, `docs/MICA_CLIENT_RESET_2026-10-02.md` and `docs/market-data-collector.md`. Follow the most recent owner directions. For a Sol handoff, read the installed `ponytail:ponytail` skill in full mode and reuse existing implementations. Use Unslop, Taste and UI/UX Pro Max for visual reviews if available. Report unavailable skills honestly. Do not introduce new approval gates.

```sh
git status --short --branch
git -c core.fileMode=false diff --stat
git diff --cached --stat
git log -7 --oneline
curl -fsS https://jordan-pokemon-app.vercel.app/api/health
```

Work on the existing `codex/mica-baseline-reconciliation` branch unless directed otherwise. Compare the health response's release with the runtime commit. A newer commit may change only tests and documentation. Inspect its diff. The owner has unrelated changes in the working tree, including provider code, request tests and historical evidence. Avoid bulk staging, resetting the tree, replacing private databases, replaying migrations or treating mode changes as product work. No new paid services, production dependencies, provider budget increases, platform changes, destructive migrations or store submissions. Only use synthetic fixtures or the authorized isolated demo account for writes. No customer edits.

## What is implemented

| Area | Where to look | What to preserve |
| --- | --- | --- |
| Earlier price work | `2dbbc4b`, `3b74cdd`, `12aa815`, `57a82f6` | Exact saved and watched labels, raw catalog product recovery, responsive details, removal of the automatic paid provider sweep. |
| Public sales | `c2906bd`, `scripts/public_sales.py`, `scripts/collect-market-data.py`, `api/market-sales.js` | Independent finalized purchases and accepted offers, private local archive, shared public sales in Supabase. No paid pricing provider in this job. |
| Screens and charts | `0274d83`, `index.html`, `themes.css`, `assets/mica-valley.svg`, `app.js`, `lib/price-history.js` | Illustrated green landscape, concise screens, reduced motion, responsive navigation, card trends and a compact single-day summary. |
| Catalog and previews | `cbdfbb0`, `lib/market-catalog.js`, `lib/market-sales.js` | Exact Japanese names and English set aliases, grade-specific sales, bounded preview cache for Collection and Watching. |
| Recovery and watches | `945250a`, `lib/pricing.js`, `lib/portfolio-service.js`, `lib/supabase-data.js`, `app.js` | Full sale history after compact previews, corrected printing confirmation for legacy watches, responsive readable actions, English galleries and Celebrations. |

The public importer reads finalized transactions for a specific vaulted physical card collection sold through Collector Crypt, Magic Eden and Tensor. This is a subset of their activity. It does not crawl every listing or cover every card. The public Cardmarket EUR singles guide is separate from individual sales. Existing pricing and population providers are separate too. Their ordinary on-demand requests can consume the existing allowance.

**How the data gets to a collector.** The existing Mac job runs at 08:15 local time on a signed-in, connected Mac with a working Supabase CLI session. It first checks for new receipts, then works backwards within a limit of 800 transactions per run. The transaction and item must agree. The publisher uploads changed records under `public-sales:v1:`. Opening a card reads the archive. It does not launch a marketplace crawl. The endpoint accepts up to 16 keys at once. A key selects possible matches by language, number, grader and grade. It is never sufficient by itself. The app rechecks name, set, edition, finish, release, special printing and qualifier. Exact sales appear in detail, history and eligible MICA Price calculations. The latest receipt can fill an empty graded preview. It cannot change portfolio totals, cost basis or alerts by itself.

`loadMarketBuckets` in `app.js` caches responses for 30 minutes in a tab and retries failures after a minute. The endpoint also uses browser and CDN caching. A new sale can take a subsequent visit or cache refresh to show. The account preview cache stores up to 128 latest receipts. Signing out must clear account data. Keep the normal 24-hour pricing workflow separate. Never use a missing edition, unknown label, generic PSA 10 or adjacent grade as permission to borrow another price.

## 1. Check the next scheduled import before changing anything

This is the first operational check. Do it after the next scheduled window, not by launching another bulk job. Run from the linked machine and project.

```sh
launchctl print "gui/$(id -u)/app.mica.public-market-archive" | grep -E 'state =|runs =|last exit code|Hour|Minute|--public-sales'
tail -n 5 benchmarks/private/market-archive-run.log
tail -n 5 benchmarks/private/market-archive-errors.log
python3 -B scripts/public_sales.py --limit 0
curl -fsS 'https://jordan-pokemon-app.vercel.app/api/market-sales?keys=ja.168.psa.10,en.2.psa.9' | python3 -c 'import sys,json; print({k:len(v) for k,v in json.load(sys.stdin)["buckets"].items()})'
```

Keep logs local. Report counts, dates and errors without secrets. Confirm the scheduled argument is exactly `--public-sales`. No inventory matching, provider history flags, paid price or population lookups belong in that job. Preserve the 3.2-second RPC spacing, retry cursor and stop on rate limits. The script's checked, settled, archived, eligible and published counts differ. Only receipts acknowledged by the database and visible at the public endpoint count as live.

Use a read-only comparison to check the local publication state.

```sh
python3 -B - <<'PY'
import collections, sqlite3, sys
sys.path.insert(0, "scripts")
import public_sales as p
db=sqlite3.connect("file:"+str(p.PUBLIC_DB)+"?mode=ro", uri=True)
rows=[(k,r) for k,r,h,ack in p.projection(db) if h==ack]
print("published",len(rows),"unique",len({r["id"] for k,r in rows}))
for key in ("venue","grader","currency"):
    print(key,collections.Counter(r[key] for k,r in rows))
print("unconverted",sum(not r.get("usdRate") for k,r in rows))
print("queue",db.execute("select status,count(*) from signatures group by status").fetchall())
PY
```

**Acceptance.** Confirm a successful exit, recent incoming receipts or an explained quiet interval, no duplicate IDs, no wrong-variant matches and no paid requests from the importer. Compare actual receipt IDs and values on a sample of keys against the live response. Test one empty result and one malformed key. If the database upload alone failed, verify credentials and the linked project, then use `python3 -B scripts/public_sales.py --limit 0 --publish` for the reviewed archive only. Repeating it should write zero unchanged rows. Preserve both SQLite files and never delete the cursor to force a refresh.

## 2. Finish acceptance on Elliott's iPhone

Use the isolated demo. Elliott handles physical Safari and installed-app camera checks. Browser WebKit verifies layout and interaction but cannot certify hardware, the native camera, iOS text scaling or an upgraded home-screen install. Record iOS version, screen width, color mode, installed vs Safari, build and connection. Test both normal and large text.

1. Upgrade in place. Preserve the existing login and saved data. Reopen from Portfolio, Collection and Watching. Never ask the user to clear all site data to fix an update.
2. Reproduce the original Blastoise Base Set Unlimited #2/102 PSA 9 case with the approved fixture. A compact preview must expand to the full saved evidence. The recorded fixture has $885 and 36 sales. Live amounts can change. Base Set 2 #2/130 and Celebrations Classic Collection CC001 are distinct cards.
3. Open Espeon Neo Discovery #1/75 CGC 8.5 with unknown edition and label. If one compatible owned copy exists, inspect its proposed edition and label. Use **Use this version** only if correct. Otherwise choose another or confirm the specific fields. Verify the existing $160 target and notes survive. Refresh, reopen, test an interrupted save, and verify stale edits cannot overwrite newer changes. Never guess an edition or change Jordan's watch for testing.
4. Check the alert text, Edit alert, Edit watch and Add card contrast in both themes. Scroll behind the header. Verify content starts below it, the last control clears the home indicator, the keyboard does not cover actions, and a back gesture returns to the original scroll position.
5. Scan a clear PSA slab, a Japanese first edition, a rotated slab, a CGC half-grade, a special label and a raw control. Use the supplied Charizard, Rayquaza, Ninetales, sideways Topps and ungraded Eevee images only where access is authorized. Never commit photos or certificates. For an ambiguous label request the missing field only. Do not auto-confirm a cropped or unverified certificate.
6. Record tap-to-preview, identification, first correct price and complete history separately, with cold and warm cache labeled. Keep a responsive preview and cancel/retry. Avoid new paid calls just for benchmarking. Compare fixture results separately from real phone times.

**Acceptance.** No wrong edition, grade, qualifier or currency. No duplicate adds or watches. No loss of saved values while refreshing. Unsupported products and insufficient evidence remain clear. Send the orchestrator a short matrix of steps, actual results and reproducible failures before modifying code.

## 3. Address UI defects in this order

Use the local screen review next to the release notes if it was handed over. Start with 390 px dark, repeat in light, then 320, 768, 1440 and 1920 px. Check the intermediate widths where the header, grid or chart switches layout. The gallery uses a test collection. Its prices are examples. Capture fresh before and after screenshots from the same state for every change.

| Screen | Exact next check and fix if needed | Regression spec under `tests/browser` |
| --- | --- | --- |
| Card details and Watching | Check pale mint on white, white on mint, status-bar overlap, doubled unavailable messages, sticky actions and open disclosures. Keep a single relevant action. Use surface and foreground tokens together. Keep the grade visible and show the precise edition once. | `physical-copies.spec.js` and `card-profile.spec.js` |
| Portfolio and charts | Exercise every time selector with zero, one, sparse, dense and year-plus histories. Check axis labels and cursor position near both edges. The chart may join actual observations visually. Never manufacture dated prices, fill missing periods with zeros or invent an all-time history. A single date should show one compact summary. | `portfolio-history.spec.js` and `price-evidence.spec.js` |
| Collection and catalog | Check one and multiple copies, five-digit prices, long Japanese names, raw/graded filters and return from detail. A trend needs two dated observations for that exact context. Keep price and sparkline aligned. Verify sticky filters do not cover the first result. | `collection-continuity.spec.js` and `unslop.spec.js` |
| Add cards | Check camera permission denied, photo upload, cancellation, retry, queue, duplicate certificate and successful save. Keep the chosen image visible during recognition. Do not make secondary history or population block the first useful result. | `document-capture.spec.js`, `search-recovery.spec.js` and `add-save-recovery.spec.js` |
| Login, first visit and settings | Preserve the approved login illustration. Check password autofill, reset links, guest search, account return, theme, display currency and first save. Keep optional teaching short. | `password-reset.spec.js`, `collector-home.spec.js` and `mobile-workspaces.spec.js` |
| Sheets, menus and navigation | Verify safe areas, focus return, keyboard dismissal, swipe vs scroll and reduced motion. Use short opacity or transform transitions that can be interrupted. No repeated entrance animation on background refresh. | `ui-regression.spec.js` and `whiteboard-polish.spec.js` |

Edit the existing rules in `themes.css` and markup in `index.html` or `app.js`. Search by selector before appending a competing override. Use the existing landscape asset sparingly with sufficient contrast. Aim for 44 CSS px interactive targets and at least 4.5 to 1 contrast for ordinary text. Test keyboard focus, labels, text enlargement, long strings, light, dark and reduced motion. Reject clipping, layout jumps and information conveyed only by red or green. Preserve user-approved layouts that already pass.

## 4. Expand the public sales archive safely

Work in this order. A worker should submit evidence for each subtask separately. No automated provider sweep, paid historical backfill, credentials from user browser sessions, private endpoints or attempts to work around access restrictions.

- **Coverage measurement.** Use `scripts/public_sales.py` and its private SQLite output. Report by venue, language, set, raw vs graded, grader, grade, qualifier, transaction date, conversion availability and reason withheld. Distinguish database records from receipts that matched an app card. Many settled events still lack trustworthy printing metadata. Measure why before adjusting rules.
- **Missing rates.** On 12 December the configured exchange archive returned 404 for USDC on 3 December 2026. Retain native amounts and receipt links. Verify exact sale-day rates via the existing trusted feed. Validate date, currency, finite numeric value and bounds. Never assume parity or use a different day's rate. `collect_rates` runs during ingestion, not a publish-only pass. A corrected receipt should replace the same ID once. Test partial outages and no-rate display.
- **Catalog accuracy.** Trace `traits_for`, `grade_of` and `card_identity`, then `marketBucket`, `matchingMarketSales` and `matchesJapanesePrinting` or `matchesEnglishPrinting`. Verify any new aliases against an official checklist and the canonical catalog. Require the same year, set, number, finish, language, edition, company, grade and label. Keep ambiguous forms such as an unspecified Mystery Plate separate from its β variant. Test wrong prefixes, totals, set years, OC, Pristine, Perfect, qualifiers, reverse patterns and mixed currencies.
- **New sources.** Prioritize lawful public sold archives with raw condition and conventional fiat auction results. First document the source's public access rules, reuse permission, transaction ID, historical depth, date, native price, fees, status and collector metadata. Reject asking prices, unsold or canceled lots, private offers without a known settlement, mixed lots and content with unclear reuse rights. Never count a syndicated copy twice. Bring a small, reproducible evidence sample and an explicit gap report to the orchestrator before integrating. Stop at new paid, platform, dependency or material-risk boundaries.
- **Raw cards.** The current verified receipts are overwhelmingly graded. Cardmarket guide data is a reference. Keep conditionless raw sales separate from Near Mint and other condition-specific prices. Only add raw comparisons if the product, edition, language, finish and actual condition can be checked. Never substitute a raw value for a slab.
- **Pricing and population.** Review `micaSlabPrice`, `mergeExactSaleHistory` and `combineSaleHistory` in the existing modules. Require three eligible independent comparisons for MICA Price. Keep repeat trades of the same asset from overweighting the estimate. Preserve provider corrections. For a formula change, evaluate against later unseen sales with time-separated samples by price band, market, volume, label and grade. Report sample size, median absolute percentage error, signed bias and coverage against the current formula. Do not claim higher accuracy from more data alone. Population comes from its own exact grader report. Keep selected grade first and other grades behind disclosure. A missing grade is unknown, never zero or borrowed from another company.
- **Operations.** Check that the queue trends down while recent receipts keep arriving. The current Mac must be available. A move to an always-on host requires an owner decision. Until then do not enable another cron, provider sync, a second writer or an unbounded catch-up loop.

**Regression examples.** Japanese Charmander 151 #168 PSA 10 should show matching receipts and support an independent estimate when eligible. A PSA 10 OC control must reject those. Test Galarian Gallery Suicune V GG38, CGC 6.5 M Steelix EX 68 and Base Set 2 versus Celebrations Blastoise. The live counts are expected to change. Assert the receipt IDs, dates and amounts in that run rather than hard-coding a permanent price.

## 5. Preserve speed and data integrity

Start at `refreshSavedPortfolio`, `refreshWatchedSlabs` and `refreshWatchlistPricing` in `app.js`. Check `savedSlabHistory`, `loadSavedPricingRow` and `loadWatchHistory` when a preview shows only one result. A compact summary can hold the last value while the full row loads. Verify owner, revision, copy ID and context before reuse. For a short rolling response, carry forward eligible older sales. A correction or explicit withdrawal must still win. Test a different account, an expired quote, a failed refresh, a changed grade and a stale save racing a second device. Fresh saved prices must not trigger a new provider price lookup within 24 hours. Log public archive, saved database, price, population and recognition requests separately.

For photo speed, measure the actual upload workflow first. Compare photo selection, preprocessing, recognition, catalog resolution, first displayed price and full history. Use `performance.now()` locally with anonymous timings and never log images, certificates, tokens or user data. Reuse the existing preview, cancellation and request deduplication. Improve the slowest measured segment and repeat the same photo, network and cache conditions. Avoid switching models on a mock benchmark.

## 6. Test, publish and report

Use a clean snapshot of the exact candidate with the existing toolchain. Run focused tests first. Run browser suites sequentially when sharing the same port. Keep skipped tests separate.

```sh
python3 -B tests/auction-references.test.py
python3 -B tests/market-collector.test.py
python3 -B tests/public-sales.test.py
node --test tests/market-sales.test.js tests/exact-sold-valuation.test.js
npx playwright test tests/browser/card-profile.spec.js tests/browser/physical-copies.spec.js --workers=2
npm run beta:check
npx playwright test --workers=2
git diff --cached --check
```

Before any push, check that `.github/workflows/beta-candidate.yml`, `vercel.json` and the build scripts still implement the expected branch, cron and provider behavior. Stage specific reviewed files only. When frontend assets change, update the script and theme version references and service worker cache together, including matching browser test URLs. Check the diff for secrets, private files and unrelated work.

For a runtime change, build from the exact commit with `MICA_RELEASE_COMMIT` set to its SHA using `npm run build:release` and `npm run verify:release-routing`. Verify the linked Vercel project and build output before deploying. Use the existing protected prebuilt deployment flow with `--prod --skip-domain`, test the staged SHA, wait for GitHub checks and promote only that reviewed deployment. A test-only change need not redeploy the same runtime. Check production health, script and CSS hashes, a cold and warm session, one valid and one rejected sale, and a saved watch. Verify no customer writes, additional paid collection traffic or runtime errors. If a new release breaks these, restore the previous known good deployment, retain the archive and report the failing invariant. Never roll back user records to solve a frontend issue.

## Copy this prompt for a lower-cost worker

> You are implementing one Mica task under the main model's direction. Read AGENTS.md and this handoff, then read the referenced files for assignment [number and narrow scope]. Use ponytail:ponytail in full mode for Sol. Check the working tree and deployed revision. Reproduce the failure or document the baseline first. Preserve the existing provider budget, 24-hour refresh, exact slab identity, user data and the approved Mica design. Use the smallest correct change. Do not run a provider collector or edit customer data. Do not expand the assignment. Return your diagnosis with file and symbol, exact files changed, tests run with passed/failed/skipped counts, before and after evidence, limitations, remaining risks and the recommended next action. Distinguish local, staged, live and physical-device results. The main model reviews the evidence, handles release decisions and assigns the next task.

The orchestrator should send the worker this file, the current runtime SHA, failing screenshots, the acceptance criteria for just one task and the relevant test paths. Inspect the diff and independently repeat the critical workflow. Record a dated checkpoint and give the next worker only the next verified dependency. Keep the implementation separate from commercial or product decisions.
