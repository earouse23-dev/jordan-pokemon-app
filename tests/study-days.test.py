"""Offline fixture checks. Run with python3 -B tests/study-days.test.py."""
from pathlib import Path
import runpy
import tempfile
import unittest

study = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/build-study-days.py"))
ROW = dict(id="MONTHLY123456", category="Non-Sport", paymentStatus="PAID", auctionType="MONTHLY",
           serial="12345678", cert_num="12345678.0", is_jp="False", is_other_lang="False",
           is_promo="False", price_usd="125.0", purchasePrice="125.00", sold_yr_int="2016",
           soldDate="2016-12-20T19:00:00.000 PST", sold_dt="2016-12-20 19:00:00",
           title="1999 Pokemon Game 1st Edition Holo Gyarados #6 PSA 9 Mint",
           gradingService="PSA", grader="PSA", grade_num="9.0", grade="", year="1999.0")
KEY = "first-edition-holo"
CARD = dict(alias="base1-6", name="Gyarados", title="Gyarados", set="Base Set", year=1999,
            total="102", variant=KEY, sku="107000", spellings={"HOLO GYARADOS"})


def group(*rows):
    return study["summarize"](rows, {("base1", "6", KEY): CARD})


class StudyDays(unittest.TestCase):
    def test_payment_utc_median_and_no_evidence_leaks(self):
        other = dict(ROW, id="MONTHLY123457", serial="10000000", cert_num="10000000.0",
                     grade="9.0", purchasePrice="120.01", price_usd="120.01")
        archive = group(ROW, other)
        expected = {k: CARD[k] for k in ("set", "name", "year", "total", "sku")}
        expected["days"] = {"PSA 9": [["2016-12-21", 12251, 2]]}
        self.assertEqual(archive, {"base1-6": {KEY: expected}})
        self.assertEqual(group(ROW, ROW), {})
        with self.assertRaises(ValueError):
            group(ROW, dict(ROW, id="MONTHLY123458"))

    def test_require_exact_agreement(self):
        for k, v in dict(paymentStatus="ACTIVE", auctionType="WEEKLY", is_jp="True", is_promo="True",
                         is_other_lang="True", price_usd="105", purchasePrice="0.00", cert_num="",
                         serial="", soldDate=ROW["soldDate"].replace("PST", "PDT"),
                         sold_dt="2016-12-21 19:00:00", sold_yr_int="2015", grade="8.0",
                         grade_num="8.0", gradingService="CGC", grader="BGS", year="2000.0").items():
            with self.subTest(k=k):
                self.assertEqual(group(dict(ROW, **{k: v})), {})
        for before, after in [("1st Edition ", ""), ("1st Edition", "Unlimited"), ("Holo", "Reverse Holo"),
                              ("Game", "Jungle"), ("Gyarados", "Charizard"), ("#6", "#7"), ("Mint", "OC"),
                              ("PSA 9", "BGS 9"), ("PSA 9", "PSA 8"), ("Mint", "GEM MT")]:
            with self.subTest(after=after):
                self.assertEqual(group(dict(ROW, title=ROW["title"].replace(before, after))), {})

    def test_ambiguous_grades_and_unpinned_sources_are_excluded(self):
        for grader in ("BGS", "CGC"):
            changed = dict(ROW, grader=grader, gradingService=grader, grade_num="10.0", grade="10.0",
                           title=ROW["title"].replace("PSA 9 Mint", grader + " 10 GEM"))
            self.assertIsNone(study["grade_details"](changed))
        with tempfile.TemporaryDirectory() as temp:
            other = Path(temp) / "other.csv"
            other.write_bytes(b"unreviewed")
            with self.assertRaisesRegex(ValueError, "Unreviewed input"):
                study["build"](other, other, other)


if __name__ == "__main__":
    unittest.main()
