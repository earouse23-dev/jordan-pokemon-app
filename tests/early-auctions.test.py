"""Offline auction safety checks. All identifiers and amounts here are synthetic."""

from copy import deepcopy
from decimal import Decimal
from pathlib import Path
import runpy
import unittest

parser = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/build-early-auctions.py"))
payment, label, identify = (parser[n] for n in ("payment", "label", "identify"))

ITEM = {
    "source": "fanatics",
    "venue": "ebay",
    "format": "AUCTION",
    "item_id": "MONTHLY123456",
    "title": "1999 Pokemon Game 1st Edition Holo Blastoise #2 PSA 9 MINT (PWCC)",
    "price_paid_basis": "price",
    "price": Decimal("123.45"),
    "price_paid": Decimal("123.45"),
    "payment_confirmed": True,
    "native_currency": None,
    "native_price": None,
    "units_sold": 1,
    "flags": [],
    "last_sold": "2017-03-28T02:15:30Z",
    "attributes": {"year": 1999},
    "condition": "PSA",
    "card": {
        "flags": [],
        "year": 1999,
        "graded": True,
        "grade": "9",
        "grader": "PSA",
        "language": "en",
        "is_autographed": False,
        "is_memorabilia": False,
        "first_edition": None,
    },
    "authenticity": {
        "verified": True,
        "basis": "graded",
        "grader": "PSA",
        "cert_number": "1234567",
        "grade": "9",
    },
    "raw": {
        "sale_id": "MONTHLY123456",
        "ref_id": 123456,
        "payment_status": "PAID",
        "sold_date_local": "2017-03-27T19:15:30.000 PDT",
        "auction_type": "MONTHLY",
        "price_realised": True,
        "price_basis": "buyer_paid_total",
    },
}


class EarlyAuctions(unittest.TestCase):
    def test_amount_date_and_payment(self):
        self.assertEqual(payment(ITEM), ("2017-03-28", 12345))
        for changes in [
            {"source": "other"},
            {"venue": "other"},
            {"format": "OFFER"},
            {"item_id": "MONTHLY123457"},
            {"units_sold": 2},
            {"flags": ["bundle"]},
            {"native_currency": "EUR"},
            {"native_price": Decimal("5")},
            {"payment_confirmed": False},
            {"price_paid_basis": "ask"},
            {"price": 100},
            {"price_paid": Decimal("1.255"), "price": Decimal("1.255")},
            {"price_paid": 0, "price": 0},
            {"last_sold": "2017-03-27T02:15:30Z"},
        ]:
            self.assertIsNone(payment({**ITEM, **changes}), changes)
        for k, v in [
            ("price_realised", False),
            ("payment_status", "PENDING"),
            ("auction_type", "WEEKLY"),
            ("price_basis", "seller_proceeds"),
            ("ref_id", 123457),
            ("sold_date_local", "2017-03-27T19:15:30.000 PST"),
            ("sold_date_local", "2017-02-30T19:15:30.000 PST"),
        ]:
            self.assertIsNone(payment({**ITEM, "raw": {**ITEM["raw"], k: v}}), k)

    def test_partial_and_conflicting_labels(self):
        title = "1999 POKEMON GAME 1ST EDITION HOLO BLASTOISE"
        self.assertEqual(label(ITEM, {}), (title, "2", "PSA 9", "PSA:1234567"))
        for key, vals in [
            (
                "authenticity",
                {
                    "grader": "BGS",
                    "basis": "seller_declared",
                    "grade": "8",
                    "verified": False,
                    "cert_number": "123",
                },
            ),
            (
                "card",
                {
                    "graded": False,
                    "grade": "8",
                    "grader": "BGS",
                    "year": 2000,
                    "flags": ["altered"],
                    "language": "ja",
                    "is_autographed": True,
                    "is_memorabilia": True,
                },
            ),
        ]:
            for k, v in vals.items():
                self.assertIsNone(label({**ITEM, key: {**ITEM[key], k: v}}, {}), k)
        self.assertIsNone(label({**ITEM, "title": ITEM["title"].replace("PSA 9", "PSA 8")}, {}))
        self.assertIsNone(label({**ITEM, "title": ITEM["title"] + " SIGNED"}, {}))

    def test_ungraded_needs_a_pictured_single(self):
        row = deepcopy(ITEM)
        row["title"] = row["title"].replace(" PSA 9 MINT", "")
        row["card"].update(graded=None, grade=None, grader=None)
        row["authenticity"].update(
            basis="seller_declared", verified=False, grade=None, grader=None, cert_number=None
        )
        row["condition"] = None
        self.assertIsNone(label(row, {}))
        self.assertIsNone(label(row, {"raw": 15}))
        self.assertEqual(label(row, {"raw": 2})[2], "RAW")
        row["authenticity"]["cert_number"] = "12345678"
        self.assertIsNone(label(row, {"raw": 2}))

    def test_photographed_issuer_and_grade(self):
        row = deepcopy(ITEM)
        row["card"].update(grader="SGC", grade=None)
        row["title"] = row["title"].replace("PSA 9 MINT", "SGC 8.5/92 NM-MT+")
        row["condition"] = "SGC"
        row["authenticity"].update(grader="SGC", grade=None, verified=False, cert_number=None)
        review = {"issuer": "SGC", "grade": "8.5", "cert": "1234567890"}
        self.assertIsNone(label(row, {}))
        self.assertIsNone(label(row, {**review, "issuer": "BGS"}))
        self.assertIsNone(label(row, {**review, "grade": "9"}))
        self.assertEqual(label(row, review)[2], "SGC 8.5")

    def test_missing_edition_and_multiple_surfaces_do_not_default(self):
        pid = ("key", "12", "base1-2", "1999-01-09")
        title = "1999 POKEMON GAME HOLO BLASTOISE"
        indexed = {("1999 POKEMON GAME UNLIMITED HOLO BLASTOISE", "2"): pid}
        record = (title, "2", "PSA 9", "PSA:1234567")
        self.assertIsNone(identify(record, {}, indexed))
        self.assertEqual(identify(record, {"edition": "unlimited"}, indexed), pid)
        title = "2014 POKEMON XY FLASHFIRE HOLO CHARIZARD"
        record = (title, "69", "PSA 9", "PSA:1234567")
        other = {(title, "69"): ("key", "91206", "xy2-69", "2014-05-07")}
        self.assertIsNone(identify(record, {}, other))
        self.assertIsNotNone(identify(record, {"finish": "holo"}, other))


if __name__ == "__main__":
    unittest.main()
