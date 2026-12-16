"""Regression checks for the public archive and the authorized inventory workflow."""
import importlib.util
import io
import json
import sqlite3
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import guide_history
spec = importlib.util.spec_from_file_location("collector", ROOT / "scripts/collect-market-data.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

CARD = dict(name="Charizard ex", set="Obsidian Flames", number="223/197", language="en", variant="Holofoil",
            finish="holofoil", edition="unlimited", promoType="none", grader="PSA", grade="10",
            gradeQualifier="", externalIds={"tcgplayer": 1, "cardmarket": 65})
DATE = "2026-12-11T02:42:31+0100"


class CollectorTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript(m.SCHEMA)
        self.addCleanup(self.db.close)

    def test_missing_product_resolves_once_per_printing_and_never_leaks_slab_fields(self):
        card = {**CARD, "externalIds": {"tcgdex": "sv03-223"}, "notes": "not public"}
        inputs = m.inventory([card, {**card, "grade": "9"}])
        self.db.execute("insert into guide values (?,?,?)", ("2026-12-11", 65, '{"trend":10}'))
        urls = []
        def get(url, token):
            self.assertIsNone(token)
            self.assertTrue(url.startswith(m.MICA + "/api/catalog?"))
            urls.append(parse_qs(urlparse(url).query))
            return {"productId":65}
        for _ in range(2):
            counts = m.collect_inventory(self.db, inputs, None, get, lambda _: None, resolve_products=True)
            self.assertEqual(counts["cardmarket_matches"], 2)
        self.assertEqual(urls, [{"q":["223/197"],"guideCard":["Charizard ex"],"set":["Obsidian Flames"],
                                 "tcgdex":["sv03-223"],"language":["en"]}])
        self.assertEqual(self.db.execute("select count(*) from sales").fetchone()[0], 0)
        reports = self.db.execute("select payload from evidence").fetchall()
        self.assertEqual([json.loads(r[0])["scope"] for r in reports], ["raw_product", "raw_product"])

    def test_no_guide_guess_for_missing_ambiguous_or_corrupt_product_id(self):
        card = next(iter(m.inventory([{**CARD, "externalIds": {}}]).values()))
        pause = lambda _: None
        self.assertIsNone(m.guide_link(self.db, {**card, "number":"223"}, lambda *_: self.fail("bare number"), pause))
        with self.assertRaises(ValueError):
            m.guide_link(self.db, card, lambda *_: {"productId": True}, pause)
        self.assertIsNone(m.guide_link(self.db, card, lambda *_: {"productId": None}, pause))
        self.assertIsNone(m.guide_link(self.db, card, lambda *_: self.fail("negative cache"), pause))

    def test_bulk_snapshots_only_join_single_products_and_are_resumable(self):
        calls = []
        def get(url):
            calls.append(url)
            products = [{"idProduct": 65, "idCategory": 51, "name": "Charmander"}]
            prices = [{"idProduct": 65, "idCategory": 51, "trend": 24, "avg": None, "avg-holo": 0},
                      {"idProduct": 66, "idCategory": 52, "low": 100}]
            return dict(version=1, createdAt=DATE, products=products, priceGuides=prices)
        m.collect_bulk(self.db, get)
        m.collect_bulk(self.db, get)
        self.assertEqual(len(calls), 2)
        with patch.object(m.time, "time", return_value=(int(m.time.time() / m.DAY) + 1) * m.DAY + 1):
            m.collect_bulk(self.db, get)
        self.assertEqual(len(calls), 4)
        with tempfile.TemporaryDirectory() as d:
            m.export_guide(self.db, Path(d))
            files = list(Path(d).glob("*.json"))
            self.assertEqual(len(files), 64)
            shard = json.loads((Path(d) / "01.json").read_text())
            self.assertEqual(shard["products"], {"65": {"trend": 24}})
            self.assertEqual(shard["currency"], "EUR")
        prices = dict(version=1, createdAt="2026-12-12T02:42:31+0100",
                      priceGuides=[{"idProduct": 65, "idCategory": 51, "trend": 30}])
        with self.db:
            m.import_feed(self.db, "priceGuides", prices)
        with self.assertRaises(ValueError), self.db:
            m.import_feed(self.db, "priceGuides", {**prices, "priceGuides": [{"idProduct": None}]})
        self.assertEqual(self.db.execute("select count(*) from guide").fetchone()[0], 2)

    def test_guide_backfill_is_bounded_preserves_prior_days_and_corrects_same_day(self):
        with tempfile.TemporaryDirectory() as d:
            directory = Path(d)
            old = {"trendHistory": guide_history.packed(["2026-10-10","2026-12-11"],
                                                       {"65":[[540,999],[]],"129":[[40,55],[]]})}
            file = directory/"01.json"
            file.write_text(json.dumps(old))
            with self.db:
                m.import_feed(self.db, "products", dict(version=1, createdAt=DATE,
                              products=[dict(idProduct=65,idCategory=51,name="Charmander")]))
                m.import_feed(self.db, "priceGuides", dict(version=1, createdAt=DATE,priceGuides=[
                    {"idProduct":65,"idCategory":51,"trend":24.19,"trend-holo":63.41}]))
            data = guide_history.build(self.db,directory,"2026-12-11")
            self.assertEqual(guide_history.unpacked(data[1]),
                             [["2026-10-10","2026-12-11"],{"65":[[540,2419],[None,6341]]}])
            file.write_text(json.dumps({"trendHistory":data[1]}))
            self.assertEqual(data,guide_history.build(self.db,directory,"2026-12-11"))
            with self.assertRaises(ValueError):
                guide_history.build(self.db,directory,"2026-12-10")
            with patch.object(guide_history, "archive_files", return_value=[(65,[["2026-12-11",0,41.5,0,0,0,0,63.41,0]])]):
                with self.assertRaisesRegex(ValueError,"conflicts"):
                    guide_history.build(self.db,directory,"2026-12-11",directory)
            with patch.object(guide_history, "archive_files", return_value=[]), self.assertRaisesRegex(ValueError,"Insufficient"):
                guide_history.build(self.db,directory,"2026-12-11",directory)
            for price in (False, -1, 0.001, float("inf"),"300",float("nan")):
                with self.assertRaises(ValueError):
                    guide_history.cents(price)

    def test_midnight_check_before_publication_does_not_hide_todays_guide(self):
        start = m.datetime(2026, 12, 12, tzinfo=m.timezone.utc).timestamp()
        calls = []
        def get(url):
            calls.append(url)
            if url == m.FEEDS["products"]:
                return dict(version=1, createdAt="2026-12-11T12:23:23+0000", products=[{"idProduct":65}])
            fresh = m.time.time() >= start + 3 * 3600
            return dict(version=1, createdAt="2026-12-12T03:00:00+0000" if fresh else DATE,
                        priceGuides=[{"idProduct":65, "idCategory":51, "trend":30 if fresh else 24}])
        def run(hour):
            with patch.object(m.time, "time", return_value=start + hour * 3600):
                m.collect_bulk(self.db, get)
        run(0.5)
        run(1)
        self.assertEqual(len(calls), 2)
        run(2)  # late guide, catalog has a different publishing time
        run(2.1)
        self.assertEqual(calls[2:], [m.FEEDS["priceGuides"]])
        run(8.1)
        run(8.2)
        self.assertEqual(calls[3:], [m.FEEDS["priceGuides"]])
        self.assertEqual(list(self.db.execute("SELECT day,prices FROM guide ORDER BY day")),
                         [("2026-12-11", '{"trend":24}'), ("2026-12-12", '{"trend":30}')])
        run(14)
        self.assertEqual(calls[4:], [m.FEEDS["products"]])

    def test_validated_sales_and_all_pops_are_retained_and_corrected(self):
        lookup = m.inventory({"format": "mica-account-backup", "collection": [dict(CARD, notes="secret", quantity=2)],
                              "watchlist": [dict(CARD, positionId="private")]})
        self.assertEqual(len(lookup), 1)
        self.assertNotIn("private", str(lookup))
        self.assertNotIn("secret", str(lookup))
        sales = [{"providerSaleId": "old", "source": "ebay", "amount": 100, "soldAt": "2026-12-01",
                  "gradingCompany":"PSA", "grade":"10"}]
        context = {**next(iter(lookup.values())), "canonicalValidated":True, "completedSaleValidated":True,
                   "clientId":next(iter(lookup))}
        calls = []
        def get(url, token):
            calls.append(url)
            if "population" in url:
                return {"population": {"grader": "PSA", "selectedCount": 0, "grades": [{"label": "10", "count": 0}, {"label": "9", "count": 12}]}}
            return {"sales": sales, "validatedContext": context, "hasMore": False}
        m.collect_inventory(self.db, lookup, "session", get, lambda _: None)
        m.collect_inventory(self.db, lookup, "session", get, lambda _: None)
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.db.execute("select count(*) from sales").fetchone()[0], 1)
        pop = json.loads(self.db.execute("select payload from evidence where source='population'").fetchone()[0])
        self.assertEqual(pop["grades"][0]["count"], 0)
        for changes in ({"gradeQualifier":"Pristine"}, {"grade":"9"}, {"gradingCompany":"BGS"}, {"amount":True}):
            with self.assertRaises(ValueError), self.db:
                m.sold(self.db, next(iter(lookup)), {"sales":[{**sales[0], **changes}], "correctedSaleIds":["old"], "validatedContext":context})
        for changes in ({"gradeQualifier":"pristine"}, {"grade":"9"}, {"grader":"BGS"}, {"edition":"first_edition"}):
            with self.assertRaises(ValueError), self.db:
                m.sold(self.db, next(iter(lookup)), {"sales":[], "correctedSaleIds":["old"], "validatedContext":{**context, **changes}})
        for changes in ({"selectedCount":12}, {"grader":"BGS"}, {"selectedCount":False}, {"grades":[{"label":"10","count":-1}]}):
            with self.assertRaises(ValueError), self.db:
                m.store_provider(self.db, next(iter(lookup)), "population", {"population":{**pop, **changes}})
        self.assertEqual(self.db.execute("select count(*) from sales").fetchone()[0], 1)
        m.sold(self.db, next(iter(lookup)), {"sales": [], "correctedSaleIds": ["old"], "validatedContext": context})
        self.assertEqual(self.db.execute("select count(*) from sales").fetchone()[0], 0)

    def test_uncertain_or_mismatched_data_is_excluded(self):
        for change in ({"edition":"unknown"}, {"catalogMatchPending":True}, {"gradeQualifier":None}, {"grader":"CGC","gradeQualifier":None}):
            lookup = m.inventory([{**CARD, **change}])
            counts = m.collect_inventory(self.db, lookup, "session", lambda *_: self.fail("unexpected request"))
            self.assertEqual(counts["needs_identity"], 1)
        with self.assertRaises(ValueError):
            m.sold(self.db, "x", {"sales": [{"amount": 20}]})

    def test_history_keeps_partial_data_and_stops_repeated_batches(self):
        cards = m.inventory([CARD])
        key, card = next(iter(cards.items()))
        context = dict(card, canonicalValidated=True, completedSaleValidated=True, clientId=key)
        calls = []
        def get(url, token):
            phase = parse_qs(urlparse(url).query)["phase"][0]
            if phase == "population":
                return {"population": {"grader": "PSA", "grades": [{"label":"10", "count":1}], "selectedCount":1}}
            calls.append(phase)
            n = min(len(calls), 2)
            sales = [dict(providerSaleId=str(i+1), source="ebay", amount=123, soldAt="2026-02-02",
                          gradingCompany="PSA", grade="10") for i in range(n)]
            return dict(sales=sales, validatedContext=context, hasMore=len(calls) < 4, receivedCount=n)
        outcome = m.collect_history(self.db, cards, "session", get=get, pause=lambda _:None)
        self.assertEqual(calls, ["archive"] * 3)
        self.assertEqual(outcome["sales_stalled"], 1)
        self.assertEqual(self.db.execute("select count(*) from sales").fetchone()[0], 2)
        outcome = m.collect_history(self.db, cards, "session", get=get, pause=lambda _:None)
        self.assertEqual(outcome["sales_ok"], 1)
        self.assertEqual(outcome["cached_population"], 1)
        self.assertTrue(m.fresh(self.db, key, "sales"))

    def test_all_grades_collector_deduplicates_printings_and_never_uses_coverage_as_a_quote(self):
        cards = m.inventory([CARD, dict(CARD, grade="9", notes="secret"),
                             dict(CARD, grader="CGC", gradeQualifier="Pristine"),
                             dict(CARD, grader="", grade=""), dict(CARD, edition="unknown")])
        calls = []
        def get(url, token):
            args = parse_qs(urlparse(url).query)
            self.assertEqual(args["phase"], ["coverage"])
            lookup = json.loads(args["lookup"][0])
            for field in ("grade", "grader", "gradeQualifier", "condition", "notes"):
                self.assertNotIn(field, lookup)
            calls.append(lookup["clientId"])
            return {"clientId": calls[-1], "coverage": {"cardId":"42", "pagesRead":len(calls),
                "hasMore":len(calls) < 2, "groups":[{"grader":"CGC", "grade":"10", "gradeQualifier":"pristine"}],
                "retrievedAt":"2026-12-10T00:00:00Z"}}
        self.assertEqual(m.collect_coverage(self.db, cards, "x", 1, get, lambda _: None)["coverage_remaining"], 1)
        self.assertEqual(m.collect_coverage(self.db, cards, "x", 8, get, lambda _: None)["coverage_complete"], 1)
        self.assertEqual(m.collect_coverage(self.db, cards, "x", 8, get, lambda _: None)["cached_coverage"], 1)
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(set(calls)), 1)
        self.assertEqual(self.db.execute("select count(*) from sales").fetchone()[0], 0)
        self.assertEqual(self.db.execute("select count(*) from evidence where source='coverage'").fetchone()[0], 1)

    def test_coverage_throttle_and_stale_replies_stop_immediately(self):
        cards = m.inventory([CARD, dict(CARD, edition="first_edition")])
        calls = []
        def get(url, token):
            calls.append(url)
            raise m.HTTPError(url, 429, "Rate limited", {}, None)
        self.assertEqual(m.collect_coverage(self.db, cards, "s", 10, get)["coverage_http_429"], 1)
        self.assertEqual(len(calls), 1)
        stale = m.collect_coverage(self.db, cards, "s", 10, lambda *_: {"clientId":"wrong"})
        self.assertEqual(stale["coverage_error_ValueError"], 1)
        self.assertEqual(self.db.execute("select count(*) from evidence").fetchone()[0], 0)

    def test_rate_limit_checkpoints_other_cards_without_spending_more(self):
        requests = []
        def limited(url, token):
            requests.append(url)
            raise m.HTTPError(url, 429, "Too many requests", {"Retry-After":"120"}, None)
        inputs = m.inventory([CARD, {**CARD, "number":"101/197"}])
        counts = m.collect_inventory(self.db, inputs, "session", limited, lambda _:None)
        self.assertEqual(len(requests), 1)
        self.assertEqual(counts["retry_after_seconds"], 120)
        self.assertEqual(counts["deferred_population"], 2)
        self.assertEqual(self.db.execute("select count(*) from inventory").fetchone()[0], 2)

    def test_auction_record_only_uses_actual_sale_date_and_confirmed_qualifier(self):
        card = next(iter(m.inventory([{**CARD, "grader":"CGC", "gradeQualifier":"pristine"}]).values()))
        row = {k: card[k] for k in ("name", "set", "edition", "finish", "grader", "grade", "language")}
        row.update(number="223", qualifier="pristine", results=[{"date":"2025-11","amount":100,"venue":"Goldin"}])
        source = {"periodEnd":"2026-12-11", "contexts":[row]}
        self.assertEqual(m.public_auction_snapshot(self.db, "x", card, source), 1)
        self.assertEqual(self.db.execute("select observed from evidence").fetchone()[0], "2025-11")
        self.assertEqual(m.public_auction_snapshot(self.db, "x", {**card,"gradeQualifier":""}, source), 0)

    def test_auction_aliases_do_not_lose_the_holo_prefix_or_grade(self):
        archive = json.loads((ROOT / "lib/auction-references.json").read_text())
        for name, expansion, number, catalog_id in [
            ("Glaceon LV.X", "Majestic Dawn", "98/100", "dp5-98"),
            ("Palkia", "Great Encounters", "106/106", "dp4-106"),
            ("Dialga LV.X", "Great Encounters", "105/106", "dp4-105"),
            ("Gengar", "Skyridge", "H9/144", "ecard3-H09"),
        ]:
            card = dict(CARD, name=name, set=expansion, number=number, tcgdexId=catalog_id)
            self.assertGreater(m.public_auction_snapshot(self.db, catalog_id, card, archive), 0)
            for wrong in [dict(name="  "), dict(grade="9"), dict(grader="CGC"), dict(language="ja"), dict(gradeQualifier="oc"),
                          dict(number="9/144"), dict(finish="reverse_holofoil"), dict(tcgdexId="dp5-20")]:
                self.assertEqual(m.public_auction_snapshot(self.db, catalog_id, {**card, **wrong}, archive), 0)

    def test_tcg_lookup_reuses_one_public_set_across_cards_and_grades_and_preserves_the_input(self):
        first = {**CARD, "externalIds": {}, "certNumber": "private", "notes": "private"}
        second = {**first, "name": "Pidgeot ex", "number": "225/197", "grade": "9"}
        items = m.inventory([first, second, {**first, "grade": "9"}, CARD])
        calls = []
        def get(url):
            calls.append(url)
            if url == "https://tcgcsv.com/tcgplayer/3/groups":
                return {"results": [{"name":"SV03: Obsidian Flames", "groupId":23228, "categoryId":3}]}
            self.assertEqual(url, "https://tcgcsv.com/tcgplayer/3/23228/products")
            return {"results": [
                dict(name=name, categoryId=3, groupId=23228, productId=product,
                     extendedData=[{"name":"Number", "value":number}])
                for name, product, number in [
                    ("Charizard ex - 223/197", 509980, "223/197"),
                    ("Charizard ex - 223/198", 2, "223/197"),
                    ("Charizard - 223/197", 3, "223/197"),
                    ("Pidgeot ex", 4, "225/197"),
                ]
            ]}
        c = m.Counter()
        data = m.resolve_tcg_products(self.db, items, c, get, lambda _: None)
        self.assertEqual(len(calls), 2)
        self.assertEqual(c["tcg_history_resolved"], 3)
        self.assertEqual(sorted(d["tcgplayerId"] for d in data.values()), ["1","4","509980","509980"])
        self.assertEqual(sum("tcgplayerId" in d for d in items.values()), 1)
        self.assertEqual(m.resolve_tcg_products(self.db, items, c, lambda _: self.fail("cache miss")), data)
        self.assertFalse(self.db.execute("SELECT 1 FROM sales").fetchone())

    def test_tcg_unknown_or_conflicting_prints_never_resolve_and_ambiguous_products_are_held(self):
        base = {**CARD, "externalIds": {}}
        invalid = [dict(base, **patch) for patch in (
            {"edition":"unknown"}, {"number":"223"}, {"promoType":"prerelease"},
            {"edition":"unlimited","variant":"1st Edition Holofoil"},
            {"variant":"Reverse Holofoil"}, {"variant":"Cosmos Holofoil"},
            {"language":"es"}, {"catalogMatchPending":True})]
        items = m.inventory(invalid)
        self.assertEqual(m.resolve_tcg_products(self.db, items, m.Counter(),
                                               lambda _:self.fail("unexpected request")), items)
        products = [dict(name="Charizard ex", categoryId=3, groupId=123, productId=n,
                         extendedData=[{"name":"Number","value":"223/197"}]) for n in (20,21)]
        def get(url):
            if url.endswith("/groups"):
                return {"results":[dict(name=base["set"],categoryId=3,groupId=123),
                                   dict(name=base["set"]+" Trainer Gallery",categoryId=3,groupId=124)]}
            return {"results":products}
        items = m.inventory([base])
        stats = m.Counter()
        self.assertEqual(m.resolve_tcg_products(self.db, items, stats, get, lambda _:None), items)
        self.assertEqual(stats["tcg_history_unmatched"], 1)
        self.assertEqual(m.resolve_tcg_products(self.db, items, stats, lambda _:self.fail("cache miss")), items)

    def test_tcg_numeric_aliases_require_exact_number_set_and_category(self):
        def card(name, number, product, group=1434, category=3):
            return dict(name=name, productId=product, groupId=group, categoryId=category,
                        extendedData=[{"name":"Number","value":number}])
        products = [card("Espeon (1)", "01/75", 85316), card("Espeon (17)", "1/75", 42),
                    card("Espeon","1/75",43,group=100),card("Espeon","1/75",44,category=85),
                    card("Umbreon VMAX (Alternate Art Secret)", "215/203", 246723)]
        idx = m.tcg_index(products,3,1434)
        self.assertEqual(idx[("espeon","1/75")], {85316})
        self.assertEqual(idx[("umbreon vmax","215/203")], {246723})
        self.assertEqual(m.tcg_number("TG01/TG30"),"tg1/tg30")
        self.assertEqual(m.tcg_number("#001 / 075"),"1/75")
        self.assertNotEqual(m.tcg_set("Base Set"),m.tcg_set("Base Set (Shadowless)"))
        self.assertEqual(m.tcg_set("SV: Scarlet & Violet 151"),"151")

    def test_tcg_throttle_does_not_cache_a_negative_or_fall_through_to_another_group(self):
        items = m.inventory([{**CARD,"externalIds":{}},{**CARD,"externalIds":{},"language":"ja"}])
        def limited(url):
            raise m.HTTPError(url,429,"rate limit",{},None)
        counts = m.Counter()
        self.assertEqual(m.resolve_tcg_products(self.db, items, counts, limited), items)
        self.assertEqual(counts["tcg_catalog_http_429"], 1)
        self.assertFalse(self.db.execute("SELECT 1 FROM tcgplayer_links").fetchone())

    def test_only_a_missing_mirror_date_uses_the_original_archive_and_keeps_provenance(self):
        lookup = m.inventory([CARD])
        requests = []
        def download(url, **opts):
            requests.append(url)
            if "githubusercontent" in url:
                raise m.HTTPError(url, 404, "missing", {}, None)
            return b"fixture"
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode="w") as archive:
            payload = json.dumps({"results":[dict(productId=1,subTypeName="Holofoil",marketPrice=99)]}).encode()
            info = tarfile.TarInfo("2026-10-08/3/23228/prices")
            info.size = len(payload)
            archive.addfile(info, io.BytesIO(payload))
        with patch.object(m, "BSDTAR") as tool, patch.object(m,"pokemon_price_stream",return_value=raw.getvalue()):
            tool.is_file.return_value = False
            with self.assertRaises(m.HTTPError):
                m.import_tcg_day(self.db, lookup, "2026-10-08", download)
            self.assertEqual(len(requests),1)
            tool.is_file.return_value = True
            self.assertEqual(m.import_tcg_day(self.db, lookup, "2026-10-08", download),1)
            self.assertEqual(len(requests),3)
            self.assertEqual(requests[-1],"https://tcgcsv.com/archive/tcgplayer/prices-2026-10-08.ppmd.7z")
            observed, value = self.db.execute("select observed,payload from evidence").fetchone()
            self.assertEqual((observed,json.loads(value)["archiveUrl"]),("2026-10-08",requests[-1]))
            def throttle(url, **opts):
                requests.append(url)
                raise m.HTTPError(url,429,"limited",{},None)
            with self.assertRaises(m.HTTPError):
                m.import_tcg_day(self.db, lookup, "2026-10-09", throttle)
            self.assertEqual(len(requests),4)
            self.assertEqual(self.db.execute("SELECT count(*) FROM checks").fetchone()[0],1)
        with self.assertRaises(ValueError):
            m.pokemon_price_stream("2026-10-09",b"not an archive")

    def test_archive_uses_exact_product_language_and_subtype_and_skips_cached_days(self):
        rows = [{"productId":1,"subTypeName":"Holofoil","marketPrice":48},
                {"productId":1,"subTypeName":"Reverse Holofoil","marketPrice":2},
                {"productId":1,"subTypeName":"Unlimited 1st Edition Holofoil","marketPrice":999},
                {"productId":1,"subTypeName":"1st Edition Holofoil","marketPrice":140},
                {"productId":99,"subTypeName":"Holofoil","marketPrice":8},
                {"productId":True,"subTypeName":"Holofoil","marketPrice":500}]
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode="w:gz") as archive:
            for category, data in (("3", rows), ("85", [{**rows[0], "marketPrice":200}])):
                payload = json.dumps({"results":data}).encode()
                info = tarfile.TarInfo("2024-02-08/" + category + "/1337/prices")
                info.size = len(payload)
                archive.addfile(info, io.BytesIO(payload))
        # Two different grade lookups share the same ungraded observation.
        lookup = m.inventory([CARD, dict(CARD, grade="8")])
        self.assertEqual(m.import_tcg_day(self.db, lookup, "2024-02-08", lambda *a, **kw:raw.getvalue()), 1)
        self.assertEqual(m.import_tcg_day(self.db, lookup, "2024-02-08", lambda *_:self.fail("unexpected download")), 0)
        row = json.loads(self.db.execute("select payload from evidence").fetchone()[0])
        self.assertEqual((row["marketPrice"], row["scope"]), (48,"raw_product"))
        self.assertEqual(self.db.execute("SELECT count(*) FROM evidence").fetchone()[0], 2)
        first = m.inventory([dict(CARD, edition="first_edition", variant="1st Edition Holofoil")])
        self.assertEqual(m.import_tcg_day(self.db, first, "2024-02-08", lambda *a, **kw:raw.getvalue()), 1)
        priced = json.loads(self.db.execute("SELECT payload FROM evidence WHERE context=?", (next(iter(first)),)).fetchone()[0])
        self.assertEqual(priced["marketPrice"], 140)


if __name__ == "__main__":
    unittest.main()
