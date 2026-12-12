"""Offline provenance and refresh regression checks for the graded auction reference archive."""
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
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

    def test_unique_finish_requires_one_standard_variant(self):
        self.assertTrue(auctions.single_standard_holo(self.card))
        for extra in [{"stamp": ["prerelease"]}, {"size": "jumbo"}, {"foil": "cosmos"}, {"languages": ["ja"]}]:
            changed = deepcopy(self.card)
            changed["variants_detailed"][0].update(extra)
            self.assertFalse(auctions.single_standard_holo(changed))
        self.assertFalse(auctions.single_standard_holo({**self.card, "variants": {**self.card["variants"], "reverse": True}}))

    def test_pristine_record_joins_by_verified_grade_printing_and_source(self):
        with patch.object(auctions, "catalog_card", return_value=self.card):
            identity, lot = auctions.register_printing(self.record)
            self.assertEqual((identity["grader"], identity["grade"], identity["qualifier"], identity["finish"]),
                             ("CGC", "10", "pristine", "holofoil"))
            self.assertEqual(lot, auctions.RAYQUAZA_LOT)
            for wrong in [{"grader": "PSA"}, {"grade": "CGC 10"}, {"source_url": "https://example.com/lot"},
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

    def test_bundled_archive_has_unique_contexts_and_linkable_independent_sales(self):
        rows = json.loads((ROOT / "lib/auction-references.json").read_text())["contexts"]
        self.assertEqual(len(rows), len({auctions.printing_key(r) for r in rows}))
        ray = next(r for r in rows if r.get("catalogId") == "ex8-107" and r.get("qualifier") == "pristine")
        self.assertTrue(any(s["url"] == auctions.RAYQUAZA_LOT for s in ray["results"]))
        self.assertNotIn("median", ray)
        mudkip = next(r for r in rows if r.get("catalogId") == "ex7-107" and r.get("grader") == "PSA")
        self.assertTrue(any(s["venue"] == "Fanatics Collect" and s["amount"] == 1020000 for s in mudkip["results"]))


if __name__ == "__main__":
    unittest.main()
