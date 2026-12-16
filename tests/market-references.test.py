"""No external calls. Exercise the same parser, caps and cache writes as the daily job."""
from datetime import datetime, timezone, timedelta
import json
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import Mock
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import market_references as m

NOW = datetime(2026, 12, 16, 22, tzinfo=timezone.utc)
CSV = """tcgplayer_product_id,game,set,product,product_type,market,currency,cheapest_store_price,stores_in_stock,url,date
644298,Pokémon,ME01,Mega Evolution Booster Box,Booster Box,US,USD,279.99,20,https://tcgprices.app/card/mega-evolution-booster-box,2026-12-16
644298,Pokémon,ME01,Mega Evolution Booster Box,Booster Box,CA,CAD,320,1,https://tcgprices.app/card/mega-evolution-booster-box,2026-12-16
"""
RAW = dict(kind="transaction", category="public", bucket="public", company="RAW", source="tcgplayer",
           priceMinor=15, priceUsdCents=15, currency="USD", observedAt="2026-12-16T18:45:26.400Z",
           detail="704808:2026-12-16T18:45:26.4+00:00:0.15:Near Mint:Normal:1",
           sourceUrl="https://www.tcgplayer.com/product/704808",
           item=dict(name="Inkay", game="pokemon", type="POKEMON", cardNumber="51",
                     href="/card/pokemon/pitch-black/51-inkay-raw-A-6ff84b8f"))
JP = dict(kind="transaction", bucket="public", category="public", source="site_s", company="PSA",
          grade="10 Gem Mint", gradeLabel="PSA 10", observedAt="2026-12-16T03:00:00Z",
          currency="JPY", priceMinor=710000)
TOKYO = dict(page="https://tokyocardreport.com/prices/", source="yuyu-tei.jp — shop prices",
             license="https://creativecommons.org/licenses/by/4.0/", updated="2026-12-16",
             days=["2026-12-14","2026-12-15","2026-12-16"],
             sets=[dict(code="M4", label="Ninja Spinner", released="2026-03-13", cardCount=1,
                        cards=[dict(no="120", name="メガゲッコウガex", sell=[41000,None,39800], buyback=28000, stock="1")])])


def feed(url):
    if url.startswith(m.INDEX+"search?"):
        return json.dumps(dict(query=m.parse_qs(m.urlsplit(url).query)["q"][0],results=[])).encode()
    if url == m.TOKYO_FILE:
        return json.dumps(TOKYO).encode()
    if url == m.STORE_FILE:
        return CSV.encode()
    rows = [RAW] if url == m.RECENT else [JP, JP, dict(JP, kind="listing")]
    return json.dumps(dict(trades=rows)).encode()


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript(m.SCHEMA)
        self.addCleanup(self.db.close)

    def test_restart_and_publication_do_not_repeat_calls(self):
        http = Mock(side_effect=feed)
        m.collect(self.db, http, NOW)
        m.collect(self.db, http, NOW)
        self.assertEqual(http.call_count, 7)
        self.assertEqual({call.args[0] for call in http.call_args_list}, {
            m.STORE_FILE, m.TOKYO_FILE, m.RECENT, m.trade_url(m.JP_PATH, "site_s"),
            m.trade_url(m.JP_PATH, "site_a"), m.trade_url(m.EN_PATH, "tcgplayer"), m.search_url("Umbreon VMAX 095")})
        groups = dict(m.groups(self.db))
        self.assertEqual(set(groups), {"sealed.644298","ja.95.psa.10","en.51.raw.0","tokyo.m4.120"})
        self.assertEqual(len(groups["sealed.644298"]), 2)
        self.assertEqual(groups["ja.95.psa.10"][0]["points"], [["2026-12-16",710000]])
        sql = Mock(side_effect=ValueError("No acknowledgment"))
        with self.assertRaises(ValueError):
            m.publish(self.db, sql)
        sql.side_effect = None
        self.assertEqual(m.publish(self.db, sql), 4)
        statement, total = sql.call_args.args
        self.assertEqual(total, 4)
        self.assertIn("market-references:v1:", statement)
        self.assertNotIn("public-sales:v1:", statement)
        self.assertNotIn("Inkay", statement)
        self.assertEqual(m.publish(self.db, sql), 0)

    def test_market_caps_hold_across_clock_days_and_429(self):
        def throttled(url):
            if url not in [m.STORE_FILE, m.TOKYO_FILE]:
                raise HTTPError(url, 429, "Limited", {}, None)
            return feed(url)
        http = Mock(side_effect=throttled)
        for _ in range(2):
            m.collect(self.db, http, NOW)
        self.assertEqual(http.call_count, 3)
        http.side_effect = feed
        m.collect(self.db, http, NOW + timedelta(days=1))
        self.assertEqual(http.call_count, 10)
        self.assertIn("ja.95.psa.10", dict(m.groups(self.db)))

    def test_newly_seen_products_get_a_bounded_turn(self):
        http = Mock(side_effect=feed)
        for day in range(3):
            m.collect(self.db, http, NOW + timedelta(days=day))
        self.assertEqual(http.call_count, 21)
        http.assert_any_call(m.trade_url(RAW["item"]["href"], "tcgplayer"))
        self.assertEqual(len(dict(m.groups(self.db))["en.51.raw.0"]), 1)

    def test_cannot_substitute_other_markets_private_data_or_lots(self):
        for change in [dict(kind="listing"),dict(source="ebay"),dict(source="goldin"),dict(source="fanatics"),
                       dict(source="cardladder"),dict(category="private"),dict(priceMinor=150),dict(priceUsdCents=5),
                       dict(currency="JPY"),dict(sourceUrl="https://www.tcgplayer.com/product/704800"),
                       dict(detail=RAW["detail"][:-1]+"2"),dict(item=dict(RAW["item"],game="other")),
                       dict(item=dict(RAW["item"],href="/card/pokemon/x/../redirect")),
                       dict(observedAt="2027-01-01T00:00:00Z")]:
            self.assertIsNone(m.transaction(dict(RAW, **change), NOW))
        self.assertIsNone(m.transaction(RAW, NOW, "tcgplayer", m.EN_PATH, m.SEEDS[m.EN_PATH]))
        for url in ("https://api.renaissos.com/user", "https://tcgprices.app/data/../",
                    m.RECENT + "&token=example", "https://wrong.example"):
            with self.assertRaises(ValueError):
                m.download(url)

    def test_search_discovers_products_and_rotates_without_ingesting_index_prices(self):
        route = "/card/pokemon/vmax-climax/95-rapid-strike-urshifu-vmax-psa-10-japanese-541c9da1"
        product = dict(id="541c9da1-dc3e-43f1-b2c9-f1f74102d1ee",name="Rapid Strike Urshifu VMAX",
                       setName="VMAX Climax",setCode="S8B",cardNumber="95",language="Japanese",
                       game="pokemon",type="POKEMON",href=route,company="PSA",grade="10 Gem Mint",
                       gradeLabel="PSA 10",priceUsdCents=9999999)
        query = "Umbreon VMAX 095"
        for change in [dict(setCode="S6A"),dict(variation="Holo"),dict(language="Korean"),
                       dict(href=route+"?test"),dict(setName="Eevee Heroes"),dict(id="unknown")]:
            data = json.dumps(dict(query=query,results=[dict(product,**change)]))
            self.assertEqual(m.discover_slabs(self.db,query,data,NOW.date().isoformat()),0)
        with self.assertRaises(ValueError):
            m.download(m.search_url(query)+"&api_key=test")
        def fetch(url):
            if url==m.search_url(query):
                return json.dumps(dict(query=query,results=[product])).encode()
            if url==m.trade_url(route,"site_s"):
                return json.dumps(dict(trades=[dict(JP,grade="8 NM-MT",gradeLabel="PSA 8")])).encode()
            return feed(url)
        http = Mock(side_effect=fetch)
        self.assertEqual(m.collect(self.db,http,NOW)["discovered"],1)
        self.assertNotIn("ja.95.psa.8",dict(m.groups(self.db)))
        for d in (1,2,3):
            m.collect(self.db,http,NOW+timedelta(days=d))
        http.assert_any_call(m.trade_url(route,"site_s"))
        self.assertEqual(1,sum(c.args[0]==m.search_url(query) for c in http.call_args_list))
        rows = dict(m.groups(self.db))["ja.95.psa.8"]
        self.assertEqual(rows[0]["set"],"VMAX Climax")
        self.assertEqual(rows[0]["points"],[["2026-12-16",710000]])

    def test_slab_grade_never_inferred_from_listing_or_page_slug(self):
        def parse(change):
            return m.transaction(dict(JP, **change), NOW, "site_s", m.JP_PATH, m.SEEDS[m.JP_PATH])
        self.assertEqual(parse(dict(grade="9 Mint", gradeLabel="PSA 9"))[0], "ja.95.psa.9")
        for change in [dict(company="RAW"),dict(grade=None),dict(gradeLabel="PSA 8"),dict(kind="listing"),
                       dict(gradeLabel="PSA 10 OC"),dict(priceMinor=True),dict(currency="USD"),dict(source="site_a")]:
            self.assertIsNone(parse(change))

    def test_japan_shop_missing_dates_rolling_retention_and_bad_data(self):
        def put(data):
            with self.db:
                return m.store_tokyo(self.db, json.dumps(data), NOW.date())
        self.assertEqual(put(TOKYO),2)
        self.assertEqual(put(TOKYO),0)
        row = json.loads(json.dumps(TOKYO))
        row["days"] = ["2026-12-16"]
        card = row["sets"][0]["cards"][0]
        card.update(sell=[39000], buyback=None, stock="×")
        self.assertEqual(put(row),1)
        for change in (dict(license="unknown"),dict(updated="2027-01-01"),dict(days=[]),dict(sets=[])):
            with self.assertRaises(ValueError):
                put(dict(TOKYO,**change))
        card.update(sell=[False])
        with self.assertRaises(ValueError):
            put(row)
        stored = dict(m.groups(self.db))["tokyo.m4.120"][0]
        self.assertEqual(stored["points"], [["2026-12-14",41000],["2026-12-16",39000]])
        self.assertIsNone(stored["buyback"])
        self.assertEqual(stored["stock"],"×")

    def test_store_file_is_atomic_and_preserves_earlier_days(self):
        def store(body):
            with self.db:
                m.store(self.db, list(m.retail_rows(body.encode(), NOW.date())))
        store(CSV.replace("12-16","12-15"))
        store(CSV)
        store(CSV.replace("279.99","281.00"))
        for invalid in ("", CSV.replace("USD","CAD"), CSV.replace("320","NaN"), CSV.replace("12-16","12-17"),
                        CSV.replace("320,1","320,0"), CSV.replace("279.99","279.995")):
            with self.assertRaises(ValueError):
                store(invalid)
        us = next(row for row in dict(m.groups(self.db))["sealed.644298"] if row["market"] == "US")
        self.assertEqual(us["points"], [["2026-12-15",27999,20],["2026-12-16",28100,20]])


if __name__ == "__main__":
    unittest.main()
