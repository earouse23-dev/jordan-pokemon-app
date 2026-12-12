"""Regression checks for the public archive and the authorized inventory workflow."""
import importlib.util
import io
import json
import sqlite3
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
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

    def test_archive_uses_exact_product_language_and_subtype_and_skips_cached_days(self):
        rows = [{"productId":1,"subTypeName":"Holofoil","marketPrice":48},
                {"productId":1,"subTypeName":"Reverse Holofoil","marketPrice":2},
                {"productId":99,"subTypeName":"Holofoil","marketPrice":8}]
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode="w:gz") as archive:
            for category, data in (("3", rows), ("85", [{**rows[0], "marketPrice":200}])):
                payload = json.dumps({"results":data}).encode()
                info = tarfile.TarInfo("2024-02-08/" + category + "/1337/prices")
                info.size = len(payload)
                archive.addfile(info, io.BytesIO(payload))
        lookup = m.inventory([CARD])
        self.assertEqual(m.import_tcg_day(self.db, lookup, "2024-02-08", lambda *a, **kw:raw.getvalue()), 1)
        self.assertEqual(m.import_tcg_day(self.db, lookup, "2024-02-08", lambda *_:self.fail("unexpected download")), 0)
        row = json.loads(self.db.execute("select payload from evidence").fetchone()[0])
        self.assertEqual((row["marketPrice"], row["scope"]), (48,"raw_product"))


if __name__ == "__main__":
    unittest.main()
