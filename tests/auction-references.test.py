"""Offline provenance and refresh regression checks for the graded auction reference archive."""
from copy import deepcopy
from email.message import Message
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("auctions", ROOT / "scripts/refresh-auction-references.py")
auctions = importlib.util.module_from_spec(spec)
spec.loader.exec_module(auctions)


class Auctions(unittest.TestCase):
    def setUp(self):
        self.card = dict(id="ex8-107", localId="107", name="Rayquaza ☆", set={"name": "Deoxys"},
                         variants=dict(firstEdition=False, holo=True, normal=False, reverse=False, wPromo=False),
                         variants_detailed=[dict(type="holo", size="standard")])
        self.record = dict(status="verified", sale_type="auction", venue="Fanatics Collect", cardtrack_id="ex8-107",
                           grade="CGC Pristine 10", grader="CGC", source_url=auctions.RAYQUAZA_REPORT,
                           date="2026-08-28", price_usd="1020000", card="Rayquaza Gold Star", set="EX Deoxys")

    def test_day_resolution_matches_exactly_one_historical_result(self):
        rows = json.loads(auctions.OUTPUT.read_text())["contexts"]
        card = next(r for r in rows if r["set"]=="Base Set" and r["name"]=="Charizard"
                    and r["edition"]=="first_edition" and r.get("grader", "PSA")=="PSA"
                    and r.get("grade", "10")=="10")
        days = [r["date"] for r in card["results"] if r["venue"]=="PWCC" and r["amount"]==420000]
        self.assertEqual(days, ["2022-03-19"])
        self.assertEqual(auctions.record_date(card,"PWCC","2022-03",420000),days[0])
        for override in (dict(edition="unlimited"),dict(grade="9"),dict(grader="CGC"),dict(language="ja")):
            self.assertEqual(auctions.record_date({**card,**override},"PWCC","2022-03",420000),"2022-03")
        self.assertEqual(auctions.record_date(card,"PWCC","2022-03",410000),"2022-03")
        self.assertEqual(auctions.record_date(card,"Heritage Auctions","2022-03",420000),"2022-03")

    def test_unique_finish_requires_one_standard_variant(self):
        self.assertTrue(auctions.single_standard_holo(self.card))
        for extra in [{"stamp": ["prerelease"]}, {"size": "jumbo"}, {"foil": "cosmos"}, {"languages": ["ja"]}]:
            changed = deepcopy(self.card)
            changed["variants_detailed"][0].update(extra)
            self.assertFalse(auctions.single_standard_holo(changed))
        self.assertFalse(auctions.single_standard_holo({**self.card, "variants": {**self.card["variants"], "reverse": True}}))

    def test_download_requires_a_known_file_csv_and_license_in_comments(self):
        with patch.object(auctions, "build_opener") as opener:
            with self.assertRaises(ValueError):
                auctions.dataset("other/data.csv")
            opener.assert_not_called()
            response = opener.return_value.open.return_value.__enter__.return_value
            response.headers = Message()
            response.headers["Content-Type"] = "text/csv; charset=utf-8"
            response.status = 200
            response.read.return_value = b"# CC-BY 4.0, https://cardtrack.com/data/top-100\ncard\nGlaceon\n"
            _, rows = auctions.dataset("top-100/data.csv")
            self.assertEqual(list(rows), [{"card": "Glaceon"}])
            for body in [b"card\nCC-BY 4.0", b"# CC-BY 4.01\ncard\n", b"# CC-BY 4.0\n" + b"a" * 1_000_000]:
                response.read.return_value = body
                with self.assertRaises(ValueError):
                    auctions.dataset("top-100/data.csv")
            response.read.return_value = b"# CC-BY 4.0\ncard\n"
            response.headers.replace_header("Content-Type", "text/html")
            with self.assertRaises(ValueError):
                auctions.dataset("record-sales/records.csv")

    def test_venue_refresh_excludes_blended_prices_preserves_history_and_replays_cleanly(self):
        # A dated sale can be published after a later full rankings snapshot.
        previous = dict(periodStart="2024-01-01", periodEnd="2026-01-01", contexts=[
            dict(name="Mewtwo", set="Base Set", number="10", finish="holofoil", edition="first_edition",
                 median=129, sales=12, results=[dict(venue="Goldin", date="2025-08-10", amount=100, url="old")])])
        row = dict(card="Mewtwo", set="Base", printing="1st Edition", grade="PSA 10", language="English",
                   last_sale_date="2025-12-31", last_sale_usd="165", last_sale_venue="Alt",
                   median_usd="9999", sales="200", url="https://cardtrack.com/card/base/mewtwo-10")
        added = dict(row, card="Charizard", url="https://cardtrack.com/card/base/charizard-4")
        excluded = [dict(row, last_sale_venue=v, last_sale_usd="bad")
                    for v in ("Goldin", "Fanatics Collect", "eBay", "PWCC", "Alt (eBay)", "Other")]
        excluded.extend(dict(row, url=u, last_sale_usd="bad") for u in (
            "https://cardtrack.com/redirect/mewtwo-10", "https://cardtrack.com/card/base/mewtwo-10?next=other",
            "https://other.example/card/base/mewtwo-10"))
        def tables(path):
            if path == "top-100/data.csv":
                return "sales 2024-02-01 to 2026-02-01", [row, added, *excluded]
            return "", [self.record]
        with TemporaryDirectory() as tmp, patch.object(auctions, "OUTPUT", Path(tmp) / "data.json") as dest, \
             patch.object(auctions, "dataset", side_effect=tables), \
             patch.object(auctions, "catalog_card", side_effect=AssertionError("excluded venue requested")):
            dest.write_text(json.dumps(previous))
            for selection in [[], ["Unknown"]]:
                with self.assertRaises(ValueError):
                    auctions.build(venues=selection)
            self.assertEqual(set(auctions.DEFAULT_VENUES), {"Alt", "Heritage Auctions"})
            auctions.build()
            saved = dest.read_bytes()
            data = json.loads(saved)
            self.assertEqual((data["periodStart"], data["periodEnd"]), ("2024-01-01", "2026-01-01"))
            old, new = data["contexts"]
            self.assertEqual((old["median"], old["sales"]), (129, 12))
            self.assertEqual([x["venue"] for x in old["results"]], ["Alt", "Goldin"])
            self.assertEqual(old["results"][1], previous["contexts"][0]["results"][0])
            self.assertEqual([x["venue"] for x in new["results"]], ["Alt"])
            self.assertNotIn("median", new)
            self.assertNotIn("sales", new)
            auctions.build(venues=["Alt", "Heritage Auctions"])
            self.assertEqual(dest.read_bytes(), saved)
            auctions.build(venues=["Alt"])
            self.assertEqual(dest.read_bytes(), saved)
            for invalid in ("2026-03-01", "2025-02-30"):
                added["last_sale_date"] = invalid
                with self.assertRaises(ValueError):
                    auctions.build(venues=["Alt"])
                self.assertEqual(dest.read_bytes(), saved)

    def test_catalog_aliases_require_exact_set_number_and_level(self):
        level = dict(self.card, id="dp5-98", localId="98", name="Glaceon", stage="LEVEL-UP",
                     rarity="Rare Holo LV.X", set={"name":"Majestic Dawn", "id":"dp5"})
        def match():
            return auctions.matched_card("Majestic Dawn", "Glaceon LV.X", "98", auctions.SET_IDS)
        with patch.object(auctions, "catalog_card", return_value=level) as lookup:
            self.assertEqual(match(), level)
            for changed in ({"stage":"Stage1"}, {"rarity":"Rare"}, {"id":"dp5-20"}, {"name":"Leafeon"},
                            {"localId":"20"}, {"set":{"name":"Majestic Dawn","id":"dp4"}}):
                lookup.return_value = {**level, **changed}
                self.assertIsNone(match())
            gengar = dict(self.card, id="ecard3-H09", localId="H09", name="Gengar", set={"name":"Skyridge","id":"ecard3"})
            lookup.return_value = gengar
            self.assertEqual(auctions.matched_card("Skyridge", "Gengar", "H9", auctions.SET_IDS), gengar)
            lookup.assert_called_with("ecard3-H09")
            self.assertIsNone(auctions.matched_card("Skyridge", "Gengar", "9", auctions.SET_IDS))
            self.assertIsNone(auctions.matched_card("Aquapolis", "Gengar", "H9", auctions.RECORD_SETS))

    def test_pristine_record_joins_by_verified_grade_printing_and_source(self):
        with patch.object(auctions, "catalog_card", return_value=self.card):
            identity, lot = auctions.register_printing(self.record)
            self.assertEqual((identity["grader"], identity["grade"], identity["qualifier"], identity["finish"]),
                             ("CGC", "10", "pristine", "holofoil"))
            self.assertEqual(lot, auctions.RAYQUAZA_LOT)
            for wrong in [{"grader": "PSA"}, {"grade": "CGC 10"}, {"source_url": "https://example.com/lot"},
                          {"venue": "Alt"}, {"venue": "Heritage Auctions"},
                          {"venue": "Alt", "source_url": "https://comics.ha.com/itm/rare-holo"},
                          {"venue": "Heritage Auctions", "source_url": "https://www.fanaticscollect.com/weekly/rare-holo"},
                          {"card": "Rayquaza"}, {"status": "reported"}, {"sale_type": "private"}, {"cardtrack_id": "ex8-22"}]:
                self.assertIsNone(auctions.register_printing({**self.record, **wrong}))

    def test_retention_preserves_summary_dates_without_mixing_grade_tiers(self):
        basic = dict(name="Rayquaza ☆", set="Deoxys", number="107", finish="holofoil", edition="unlimited")
        old_sale = dict(date="2024-02", amount=100, venue="PWCC", url="https://cardtrack.com/data/record-sales")
        new_sale = dict(date="2026-10-02", amount=150, venue="Goldin", url="https://cardtrack.com/data/record-sales")
        old = dict(periodStart="2024-01-01", periodEnd="2025-01-01",
                   contexts=[dict(**basic, sales=4, median=110, results=[old_sale])])
        current = dict(periodStart="2025-01-01", periodEnd="2026-01-01",
                       contexts=[dict(**basic, results=[new_sale]), dict(**basic, grader="CGC", qualifier="pristine", results=[new_sale])])
        output = auctions.retain_results(current, old)["contexts"]
        self.assertEqual(output[0]["periodEnd"], old["periodEnd"])
        self.assertEqual(output[0]["results"], [new_sale, old_sale])
        self.assertNotIn("median", output[1])
        self.assertEqual(output[1]["results"], [new_sale])
        self.assertEqual(auctions.retain_results(current, old), current)
        with self.assertRaises(ValueError):
            auctions.retain_results(old, current)

    def test_early_results_are_bound_to_the_correct_psa_10_first_editions(self):
        archive = json.loads((ROOT / "lib/auction-references.json").read_text())
        rows = {auctions.printing_key(r): r for r in archive["contexts"]}
        for name, number, records in [
            ("blastoise", "2", [("2020-11-26", 45100), ("2026-11-02", 108000)]),
            ("chansey", "3", [("2020-11-26", 36877), ("2020-12-13", 32433)]),
            ("charizard", "4", [("2016-09-28", 8800), ("2020-10-10", 220574), ("2020-11-26", 295300)]),
            ("mewtwo", "10", [("2020-11-26", 20100)]),
            ("lugia", "9", [("2020-11-26", 129000), ("2021-01-26", 95000)]),
        ]:
            card_set = "Neo Genesis" if name == "lugia" else "Base Set"
            row = rows[(card_set, name, number, "first_edition", "holofoil", "PSA", "10", "", "en")]
            results = [(r["date"], r["amount"]) for r in row["results"]]
            self.assertEqual(results, sorted(set(results), reverse=True))
            for record in records:
                self.assertIn(record, results)
            if name == "blastoise":
                self.assertEqual(row["catalogId"], "base1-2")
                self.assertNotIn("median", row)

    def test_historical_references_exclude_lots_and_offering_proceeds(self):
        data = json.loads(auctions.OUTPUT.read_text())
        for name, number, edition, expected in [("Blastoise", "2", "shadowless", 5520),
                                                ("Charizard", "4", "unlimited", 5160)]:
            row, = [r for r in data["contexts"] if r.get("catalogId") == "base1-" + number
                    and r.get("grader") == "BGS" and r.get("grade") == "9" and r["edition"] == edition]
            self.assertEqual(row["name"], name)
            self.assertEqual([(s["date"], s["amount"]) for s in row["results"]], [("2020-10-17", expected)])
        row, = [r for r in data["contexts"] if r.get("catalogId") == "neo1-9" and r.get("grader", "PSA") == "PSA"
                and r.get("grade", "10") == "10" and r["edition"] == "first_edition"]
        self.assertEqual([s["amount"] for s in row["results"] if s.get("kind") == "purchase"], [95000])
        self.assertNotIn(110000, [s["amount"] for s in row["results"]])

    def test_earlier_slab_reports_keep_original_labels_and_survive_a_ranking_refresh(self):
        previous = json.loads((ROOT / "lib/auction-references.json").read_text())
        archive = auctions.retain_results(dict(periodEnd=previous["periodEnd"], contexts=[]), deepcopy(previous))
        cards = {auctions.printing_key(row): row for row in archive["contexts"]}
        def find(grader, grade, qualifier="", edition="first_edition"):
            return cards[("Base Set", "charizard", "4", edition, "holofoil", grader, grade, qualifier, "en")]

        legacy = find("CGC", "9.5", "gem mint")
        modern = find("CGC", "10", "gem mint")
        for row in (legacy, modern, find("CGC","9"), find("CGC","9",edition="shadowless")):
            self.assertEqual(row["printedTotal"], "102")
            self.assertTrue(all(s["url"].startswith("https://www.cgcgrading.com/news/articles/") for s in row["results"]))
            self.assertNotIn("median", row)
        self.assertIn(("2023-07-07", 87500), [(s["date"], s["amount"]) for s in legacy["results"]])
        self.assertNotIn(87500, [s["amount"] for s in modern["results"]])
        self.assertIn(("2024-03", 33600), [(s["date"], s["amount"]) for s in modern["results"]])
        self.assertEqual({s["amount"] for s in find("CGC", "9")["results"]
                          if s["date"] == "2023-02-06"}, {19800, 16200})
        self.assertIn(("2017-08", 55650), [(s["date"], s["amount"]) for s in find("BGS","10","pristine")["results"]])

    def test_bundled_archive_has_unique_contexts_and_linkable_independent_sales(self):
        rows = json.loads((ROOT / "lib/auction-references.json").read_text())["contexts"]
        self.assertEqual(len(rows), len({auctions.printing_key(r) for r in rows}))
        ray = next(r for r in rows if r.get("catalogId") == "ex8-107" and r.get("qualifier") == "pristine")
        self.assertTrue(any(s["url"] == auctions.RAYQUAZA_LOT for s in ray["results"]))
        self.assertNotIn("median", ray)
        mudkip = next(r for r in rows if r.get("catalogId") == "ex7-107" and r.get("grader") == "PSA")
        self.assertTrue(any(s["venue"] == "Fanatics Collect" and s["amount"] == 1020000 for s in mudkip["results"]))


class FrenchArchive(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = importlib.util.spec_from_file_location("french", ROOT / "scripts/build-fr-guide.py")
        cls.archive = importlib.util.module_from_spec(source)
        source.loader.exec_module(cls.archive)

    def test_months_require_distinct_consistent_days_and_half_up_rounding(self):
        rows = {}

        def month(key, amounts):
            rows.update({f"{key}-{day:02}": {"avg": cents, "min": cents, "max": cents, "count": 1}
                         for day, cents in enumerate(amounts, 1)})

        month("2022-10", [100, 100, 100])
        month("2023-01", [101, 101, 102, 102])
        month("2023-02", [101, 102])
        month("2023-03", [100, 100, 600, 800])
        month("2023-04", [2, 100, 100, 140])
        month("2023-05", [150, 150, 150])
        rows["2023-05-03"]["min"] = 70
        month("2023-06", [107, 107, 107])
        rows["2023-06-02"]["count"] = 0
        month("2024-01", [150, 200, 155])
        month("2025-01", [5, 5, 5])
        self.assertEqual(self.archive.monthly(rows, "2022-09-01"),
                         [["2023-01", 102, 4], ["2023-04", 100, 4], ["2024-01", 155, 3]])
        self.assertEqual(self.archive.monthly(rows, "2023-02-01"), [])
        month("2024-07", [251, 251, 251])
        self.assertEqual(self.archive.monthly(rows, "2022-09-01"), [])

    def test_unreviewed_tarballs_cannot_replace_the_guide(self):
        with self.assertRaisesRegex(ValueError, "Unreviewed archive"):
            self.archive.history(Path(__file__))

    def test_catalog_crosswalk_matches_the_slot_and_both_product_ids(self):
        agrees = self.archive.crosswalk()
        self.assertTrue(agrees("swsh7-215", "215/203", "246723", "574273"))
        self.assertFalse(agrees("swsh7-215", "215/202", "246723", "574273"))
        self.assertFalse(agrees("swsh7-215", "215/203", "246723", "574274"))
        self.assertFalse(agrees("swsh7-214", "215/203", "246723", "574273"))


if __name__ == "__main__":
    unittest.main()
