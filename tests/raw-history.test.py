"""Exercise the offline archive filters without downloading provider data."""
from collections import Counter
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

archive = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/build-raw-history.py"))


class RawArchive(unittest.TestCase):
    def test_special_products_are_single_issues_and_dates_use_the_card_release(self):
        single = archive["single_printing"]
        regular = {"role": "standard", "finish": "cosmos_holo", "id": "cosmos-holo"}
        self.assertTrue(single([regular], "holo", "cosmos-holo"))
        self.assertFalse(single([regular], "reverse", "cosmos-holo"))
        self.assertFalse(single([regular], "holo", "plain"))
        self.assertFalse(single([regular, regular], "holo", "cosmos-holo"))
        for patch in ({"stamp": "staff"}, {"role": "parallel"}, {"edition": "1st-edition"},
                      {"finish": "non_holo"}, {"printRun": "limited"}):
            self.assertFalse(single([{**regular, **patch}], "holo", "cosmos-holo"))
        released = archive["released_by"]
        self.assertEqual(released("2021"), "2021-12-31")
        self.assertEqual(released("2020-02"), "2020-02-29")
        self.assertEqual(released("2021-09-03"), "2021-09-03")
        with self.assertRaises(ValueError):
            released("2021-02-29")

    def test_special_product_needs_the_reviewed_pack_and_card_title(self):
        match = archive["snapshot_target"]
        key = ("english/xy-black-star-promos", "xy89")
        ids = {"108619": {"$kind": "card", "set": key[0], "id": key[1]}}
        item = {"PRODUCT": "Pikachu (Collector Chest)", "pack": "xy-promos",
                "card_urls": "https://shop.tcgplayer.com/pokemon/xy-promos/pikachu",
                "img_urls": "https://product-images.tcgplayer.com/108619.jpg"}
        card = {"set": key[0], "name": "Pikachu", "number": {"short": "XY89"}}
        cards = {key: (card, "2015-12-31")}
        scope = {key: ("xy-promos", "holo")}
        self.assertEqual(match(item, ids, cards, reviewed=scope), ("/".join(key), "holo"))
        self.assertIsNone(match(item, ids, cards))
        for patch in ({"PRODUCT": "Pikachu (Staff)"}, {"PRODUCT": "Pikachu - XY88"},
                      {"pack": "sm-promos", "card_urls": item["card_urls"].replace("xy-", "sm-")},
                      {"img_urls": item["img_urls"].replace("108619", "108618")}):
            self.assertIsNone(match({**item, **patch}, ids, cards, reviewed=scope))

    def test_qualifiers_are_specific_and_numbers_must_still_match(self):
        match = archive["title_matches"]
        card = {"name": "Altaria ex δ", "number": {"short": "90"}, "set": "english/ex-dragon-frontiers"}
        self.assertTrue(match("Altaria ex (Delta Species)", card))
        self.assertFalse(match("Altaria ex", card))
        for symbol, phrase in [("☆", "Star"), ("◇", "Prism Star")]:
            row = {**card, "name": "Entei " + symbol}
            self.assertTrue(match("Entei " + phrase, row))
            self.assertFalse(match("Entei", row))
        plasma = {**card, "name": "Deoxys-EX", "set": "english/plasma-freeze"}
        self.assertTrue(match("Deoxys EX (Team Plasma)", plasma))
        self.assertFalse(match("Deoxys EX (Team Plasma)", {**plasma, "set": "english/xy-base-set"}))
        self.assertTrue(match("Deoxys EX (90) (Full Art)", plasma))
        self.assertFalse(match("Deoxys EX (91) (Full Art)", plasma))

    def test_single_finish_is_required_even_when_a_set_alias_matches(self):
        match = archive["snapshot_target"]
        key = ("english/generations", "rc1")
        ids = {"999": {"$kind": "card", "set": key[0], "id": key[1]}}
        item = {"PRODUCT": "Chikorita", "pack": "generations-radiant-collection",
                "card_urls": "https://shop.tcgplayer.com/pokemon/generations-radiant-collection/chikorita",
                "img_urls": "https://product-images.tcgplayer.com/999.jpg"}
        finish = {"id": "non-holo", "role": "standard"}
        card = {"set": key[0], "name": "Chikorita", "variants": [finish]}
        self.assertEqual(match(item, ids, {key: (card, "2016-02-22")}), ("english/generations/rc1", "non-holo"))
        self.assertIsNone(match(item, ids, {key: (card, "2023-01-01")}))
        card["variants"].append({**finish, "id": "holo"})
        self.assertIsNone(match(item, ids, {key: (card, "2016-02-22")}))

    def test_two_finish_product_requires_a_number_and_never_picks_a_printing(self):
        key = ("english/evolving-skies", "106")
        ids = {"246906": {"$kind": "card", "set": key[0], "id": key[1]}}
        item = {"PRODUCT": "Altaria", "pack": "swsh07-evolving-skies",
                "card_urls": "https://shop.tcgplayer.com/pokemon/swsh07-evolving-skies/altaria",
                "img_urls": "https://product-images.tcgplayer.com/246906.jpg"}
        card = {"set": key[0], "name": "Altaria", "number": {"printed": "106/203"}, "variants": [
            {"id": "non-holo", "role": "standard", "finish": "non_holo"},
            {"id": "reverse-holo", "role": "parallel", "finish": "reverse_holo"}]}
        match = archive["snapshot_target"]
        cards = {key: (card, "2021-08-27")}
        self.assertIsNone(match(item, ids, cards))
        self.assertEqual(match(item, ids, cards, include_product=True), ("english/evolving-skies/106", None))
        for changed in [{"number": {}}, {"variants": card["variants"] + [{"id": "promo"}]},
                        {"variants": [card["variants"][0], {**card["variants"][1], "role": "standard"}]}]:
            self.assertIsNone(match(item, ids, {key: ({**card, **changed}, "2021-08-27")}, include_product=True))
        self.assertIsNone(match({**item, "PRODUCT": "Altaria 107"}, ids, cards, include_product=True))

    def test_legends_and_unown_cannot_cross_halves_or_letters(self):
        match = archive["title_matches"]
        legend = {"name": "Ho-Oh LEGEND", "set": "english/heartgold-soulsilver",
                  "rarity": "LEGEND", "number": {"short": "111"}}
        self.assertTrue(match("Ho-Oh LEGEND (Top)", legend))
        self.assertFalse(match("Ho-Oh LEGEND (Bottom)", legend))
        letter = {"name": "Unown", "set": "english/ex-unseen-forces", "number": {"short": "Q"}}
        self.assertTrue(match("Unown (Q)", letter))
        self.assertFalse(match("Unown (O)", letter))

    def test_may_only_uses_issued_same_sku_printings(self):
        check = archive["matches_may"]
        url = "https://shop.tcgplayer.com/pokemon/base-set/blastoise"
        card = {"name": "Blastoise", "number": {"short": "2", "printed": "2/102"}, "set": "english/base-set"}
        metadata = {"img_urls": "https://product-images.tcgplayer.com/42360.jpg", "card_urls": url, "pack": "base-set"}
        row = {"last_updated": "2021-05-21", "PRODUCT": "Blastoise", "Number": "002/102", "card_url": url,
               "page_url": "https://shop.tcgplayer.com/price-guide/pokemon/base-set",
               "fullsize_img_url": "https://tcgplayer-cdn.tcgplayer.com/product/42360.jpg",
               "img_url": "https://tcgplayer-cdn.tcgplayer.com/product/42360_25w.jpg"}
        self.assertTrue(check(row, metadata, card, "1999-01-09"))
        self.assertFalse(check(row, metadata, card, "2021-05-22"))
        for key, bad in [("last_updated", "2021-08-31"), ("PRODUCT", "Blastoise ex"), ("Number", "2/100"),
                         ("Number", "3/102"), ("card_url", url + "-ex"), ("page_url", row["page_url"] + "-2"),
                         ("img_url", "wrong"), ("fullsize_img_url", row["fullsize_img_url"].replace("42360", "42382"))]:
            self.assertFalse(check({**row, key: bad}, metadata, card, "1999-01-09"))

    def test_special_finish_cannot_be_mistaken_for_the_only_standard_finish(self):
        catalog = archive["catalog"]
        aliases = {"en": {"pop1-1": {"set": "english/pop-series-1", "id": "1", "$kind": "card"}}}
        regular = {"role": "standard", "finish": "non_holo", "id": "non-holo"}
        card = {"number": {"short": "1"}, "variants": [regular]}
        products = (aliases, {("english/pop-series-1", "1"): (card, "2004-09-01")})
        with patch.dict(catalog.__globals__, products=lambda *_: products):
            self.assertEqual(catalog(None)["pop1-1"][2], [regular])
            card["variants"].append({**regular, "role": "special", "id": "stamped"})
            self.assertEqual(catalog(None)["pop1-1"][2], [])

    def test_reviewed_serial_and_promo_links_reject_new_competitors(self):
        check = archive["linked_finish"]
        rev = {"id": "reverse-holo-wh7-vh0-dux", "role": "parallel", "finish": "reverse_holo"}
        regular = {"id": "non-holo-wh7-vh0-dux", "role": "standard", "finish": "non_holo"}
        self.assertTrue(check([rev, regular], "reverse", rev["id"]))
        self.assertFalse(check([rev], "reverse", regular["id"]))
        for change in ({"stamp": "winner"}, {"edition": "first"}, {"printRun": "limited"},
                       {"role": "special"}, {"finish": "non_holo"}):
            self.assertFalse(check([{**rev, **change}], "reverse", rev["id"]))
        for extra in ({"id": "other", "role": "parallel"}, {**rev, "role": "special"}):
            self.assertFalse(check([rev, extra], "reverse", rev["id"]))
        promo = {"id": "cosmos-holo", "role": "standard", "finish": "pixel_cosmos_holo"}
        self.assertTrue(check([promo], "holo", promo["id"]))
        self.assertFalse(check([promo], "normal", promo["id"]))
        self.assertFalse(check([promo, regular], "holo", promo["id"]))


    def test_anniversary_requires_the_exact_set_and_print_list(self):
        surfaces = archive["anniversary"]
        group = "english/mcdonald-s-25th-anniversary-2021"
        pair = [{"finish": f, "id": f.replace("_", "-") + "-25th-anniversary-stamp",
                 "stamp": "25th_anniversary_stamp", "role": r}
                for f, r in (("non_holo", "standard"), ("confetti_holo", "parallel"))]
        self.assertEqual(surfaces("2021swsh-25", group, "25", pair),
                         {"normal": pair[0]["id"], "holo": pair[1]["id"]})
        for bad in (pair[:1], pair * 2, pair + [{"id": "metal"}], [pair[0], {**pair[1], "stamp": "winner"}]):
            self.assertFalse(surfaces("2021swsh-25", group, "25", bad))
        for n in ("4", "5", "15", "16", "26"):
            self.assertFalse(surfaces("2021swsh-" + n, group, n, pair))
        self.assertFalse(surfaces("cel25-25", group, "25", pair))
        self.assertFalse(surfaces("2021swsh-25", group, "24", pair))

    def test_weighted_conditions_only_count_once_and_never_fill_missing_days(self):
        groups = {f"holo-{condition}": {"history": {"2022-11-14": {"avg": val, "count": n}}}
                  for condition, val, n in [("nearmint", 3100, 2), ("played", 1000, 1)]}
        variant = {"finish": "holo", "id": "holo"}
        build = archive["daily"]
        self.assertEqual(build(groups, [variant], "2020-01-01", Counter()), {"holo": [[2, 2400]]})
        self.assertFalse(build(groups, [variant], "2023-01-01", Counter()))
        self.assertFalse(build(groups, [variant, {**variant, "id": "first-edition-holo"}], "2020-01-01", Counter()))


if __name__ == "__main__":
    unittest.main()
