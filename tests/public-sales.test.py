"""The archive must prove a purchase without calling a pricing provider."""
import base64
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import struct
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import public_sales as sales

STAMP = 1797104447
SIG = "a" * 88
MINT = "b" * 43


def encoded(data):
    n, out = int.from_bytes(data, "big"), ""
    while n:
        n, digit = divmod(n, 58)
        out = sales.ALPHABET[digit] + out
    return out


def transfer(dest, amount):
    return dict(programId=sales.TOKEN, stackHeight=2, parsed=dict(type="transfer",
                info=dict(source="from", destination=dest, amount=str(amount))))


def purchase(accepted=False):
    accounts = ["buyer", "seller", "-", "-", sales.MARKET, "-", MINT, sales.COLLECTION, "-", sales.USDC,
                "from", "to", sales.TREASURY, sales.FEE_ACCOUNT]
    if accepted:
        accounts[:2] = ["seller", "buyer"]
        accounts[5:9] = [MINT, sales.COLLECTION, "-", sales.USDC]
    instruction = "accept_offer_for_core" if accepted else "buy_core"
    data = hashlib.sha256(("global:" + instruction).encode()).digest()[:8] + (10000000).to_bytes(8, "little")
    ix = dict(programId=sales.PROGRAM, accounts=accounts, data=encoded(data))
    balances = [dict(accountIndex=i, mint=sales.USDC, owner=owner)
                for i, owner in enumerate(["escrow" if accepted else "buyer", "seller", sales.TREASURY])]
    inner = [transfer("to", 9800000), transfer(sales.FEE_ACCOUNT, 200000),
             dict(programId=sales.CORE, data="24o", accounts=[MINT, sales.COLLECTION, "-", "-", "buyer"], stackHeight=2)]
    message = dict(accountKeys=[dict(pubkey=x) for x in ("from", "to", sales.FEE_ACCOUNT)], instructions=[ix])
    return dict(transaction=dict(signatures=[SIG], message=message), blockTime=STAMP,
                meta=dict(err=None, preTokenBalances=balances, postTokenBalances=deepcopy(balances),
                          innerInstructions=[dict(index=0, instructions=inner)], logMessages=[f"Program {sales.PROGRAM} success"]))


def metadata(**edits):
    traits = {"Category": "Pokemon", "Status": "Valid", "Type": "Card", "Set": "VSTAR Universe - s12a - Japanese",
              "Card Name": "Entei V", "The Grade": "MINT 9", "Serial Number": "019", "Grading Company": "CGC",
              "Year": "2022", "Parallel": "Holo", "Authenticated": "true", "Autographed": "false",
              "Insured Value": "$13.00", "Grading ID": "never-export", **edits}
    return {"attributes": [{"trait_type": key, "value": value} for key, value in traits.items()]}


class PublicSalesTest(unittest.TestCase):
    def test_only_missing_releases_use_an_exact_day_rate_once(self):
        day = "2026-12-12"
        observed = dict(base="USDC", quote="USD", date=day, rate=0.99956,
                        providers=[dict(key="CM", date=day, rate=0.99956)])
        calls = []
        network = sales.Network()
        def get(host, payload=None, path=""):
            calls.append(host)
            if host == sales.RATE:
                raise sales.HTTPError(host, error_code, "test response", {}, None)
            self.assertEqual(host, sales.BLENDED_RATES)
            self.assertEqual(path, "?date=2026-12-12&base=USDC&quotes=USD&expand=providers")
            return [current]
        network.request = get
        with sqlite3.connect(":memory:") as db:
            db.executescript(sales.SCHEMA)
            trade, = sales.settled_trades(purchase(), SIG, STAMP)
            facts = sales.traits_for(metadata())
            db.execute("insert into sales values(?,?,?,null)", (trade["id"], json.dumps(trade), json.dumps(facts)))
            batches = []
            send = lambda batch: batches.append(deepcopy(batch))
            self.assertEqual(sales.publish(db, send)["published"], 1)
            self.assertIsNone(batches[0]["ja.19.cgc.9"][SIG+":0"]["usdRate"])
            for error_code in (401, 403, 429, 500):
                calls.clear()
                sales.collect_rates(db, network)
                self.assertEqual(calls, [sales.RATE])
            error_code = 404
            for invalid in (dict(date="2026-12-11"), dict(base="SOL"), dict(quote="JPY"),
                            dict(rate=True), dict(rate=0.92), dict(rate=float("nan")), dict(providers=[]),
                            dict(providers=[dict(key="CM", date="2026-12-11")])):
                current = {**observed, **invalid}
                sales.collect_rates(db, network)
                self.assertEqual(db.execute("select count(*) from daily_rates").fetchone()[0], 0)
            calls.clear()
            current = observed
            sales.collect_rates(db, network)
            sales.collect_rates(db, network)
            self.assertEqual(calls, [sales.RATE, sales.BLENDED_RATES])
            self.assertEqual(sales.publish(db, send)["published"], 1)
            self.assertEqual(sales.publish(db, send)["published"], 0)
            receipt = batches[-1]["ja.19.cgc.9"][SIG+":0"]
            self.assertEqual(receipt["usdRateSource"], "frankfurter")
            self.assertEqual(receipt["usdRate"], observed["rate"])
            self.assertNotIn("providers", receipt)

    def test_settled_not_quoted(self):
        for accepted in (False, True):
            tx = purchase(accepted)
            trade, = sales.settled_trades(tx, SIG, STAMP)
            self.assertEqual(trade["micros"], 10000000)
            self.assertEqual(trade["saleType"], "offer" if accepted else "purchase")
            self.assertEqual(trade["mint"], MINT)
            self.assertEqual(trade["id"], SIG + ":0")
        changes = [
            lambda tx: tx["meta"].update(err={"failed": 1}),
            lambda tx: tx["transaction"]["message"]["instructions"][0].update(programId="someone else"),
            lambda tx: tx["transaction"]["message"]["instructions"][0].update(data="24o"),
            lambda tx: tx["meta"]["innerInstructions"][0].update(index=1),
            lambda tx: tx["meta"]["innerInstructions"][0]["instructions"].pop(),
            lambda tx: tx["meta"]["innerInstructions"][0]["instructions"][0]["parsed"]["info"].update(amount="9799999"),
            lambda tx: tx["meta"]["preTokenBalances"][1].update(mint="not USDC"),
            lambda tx: tx["meta"]["innerInstructions"][0]["instructions"][2]["accounts"].__setitem__(4, "other"),
            lambda tx: tx["meta"]["logMessages"].clear(),
            lambda tx: tx.update(blockTime=STAMP + 999),
        ]
        for change in changes:
            tx = purchase()
            change(tx)
            self.assertEqual(sales.settled_trades(tx, SIG, STAMP), [])

    def test_magic_eden_sale_excludes_fees_and_royalties(self):
        tx = purchase()
        accounts = ["buyer","buyer","seller","-",sales.AUTHORITY,MINT,"-","fees","-","-",
                    "escrow","-","-",sales.CORE,sales.SYSTEM,sales.COLLECTION,"-","-","-","-","-",sales.TREASURY]
        ix = tx["transaction"]["message"]["instructions"][0]
        ix.update(programId=sales.MAGIC, accounts=accounts, data="E83UiFHzJvCHDH9PaVfdPfzWR38kP")
        tx["meta"]["logMessages"] = [f"Program {sales.MAGIC} success"]
        instructions = tx["meta"]["innerInstructions"][0]["instructions"]
        del instructions[:2]
        for dest, amount in [("seller",350000000), ("fees",7000000), (sales.TREASURY,7000000)]:
            instructions.append(dict(programId=sales.SYSTEM,stackHeight=2,parsed=dict(type="transfer",
                info=dict(source="escrow",destination=dest,lamports=amount))))
        trade, = sales.settled_trades(tx, SIG, STAMP)
        self.assertEqual((trade["currency"], trade["lamports"]), ("SOL", 350000000))
        instructions.pop()
        self.assertEqual(sales.settled_trades(tx, SIG, STAMP), [])

    def test_tensor_uses_the_event_principal_and_verifies_payment(self):
        # The buyer authorizes 0.468 SOL. The card sold for 0.45 SOL.
        buyer, mint = encoded(b"X"*32), encoded(b"Y"*32)
        accounts = ["fee", "state", mint, sales.COLLECTION, buyer, buyer, "seller",
                    "broker", "broker", "seller", sales.CORE, sales.TENSOR, sales.SYSTEM,
                    sales.TENSOR, sales.TREASURY]
        event = (sales.TENSOR_EVENT + bytes([1]) + b"X"*32 + bytes(2) + b"Y"*32 + bytes(2) +
                 struct.pack("<QI4Q",450000000,0,4500000,900000,3600000,9000000) + bytes([0,1]) + b"Y"*32)
        inner = [dict(programId=sales.TENSOR,data=encoded(event),accounts=["state"],stackHeight=2),
                 dict(programId=sales.CORE,data="24o",accounts=[mint,sales.COLLECTION,"-", "state",buyer],stackHeight=2)]
        for dest, value in [("fee",4500000),("broker",3600000),("broker",900000),("seller",450000000),(sales.TREASURY,9000000)]:
            inner.append(dict(programId=sales.SYSTEM,stackHeight=2,parsed=dict(type="transfer",
                         info=dict(source=buyer,destination=dest,lamports=value))))
        data = sales.TENSOR_BUY + (468000000).to_bytes(8, "little")
        deltas = {"fee":4500000,sales.TREASURY:9000000}
        self.assertEqual(sales.tensor_sale(accounts,data,inner,deltas)["lamports"],450000000)
        self.assertIsNone(sales.tensor_sale(accounts,data,inner,{**deltas, "fee":0}))
        inner[0]["data"] = encoded(event[:-1] + b"Z")
        self.assertIsNone(sales.tensor_sale(accounts,data,inner,deltas))

    def test_printing_and_qualification(self):
        facts = sales.traits_for(metadata())
        self.assertNotIn("Grading ID", facts)
        self.assertNotIn("Insured Value", facts)
        key, identity = sales.card_identity(facts)
        self.assertEqual(key, "ja.19.cgc.9")
        self.assertEqual(identity["set"], "VSTAR Universe")
        for name in ("One Piece", "Baseball"):
            self.assertFalse(sales.traits_for(metadata(Category=name)))
        for edits in ({"Set":"Japanese S Promo"}, {"Parallel":"World Championships"}, {"The Grade":"10"},
                      {"The Grade":"MINT 9 OC"}, {"The Grade":"MINT 9", "Authenticated":"false"},
                      {"Parallel":"Staff Holo"}, {"Set":"Gym Heroes - English","Year":"2000"}):
            self.assertIsNone(sales.card_identity({**facts, **edits}))
        key, identity = sales.card_identity({**facts,"The Grade":"PRISTINE 10","Parallel":"Master Ball Reverse Holo"})
        self.assertEqual((key,identity["qualifier"], identity["special"]), ("ja.19.cgc.10","pristine","master ball"))
        self.assertIsNone(sales.card_identity({**facts, "Gemrate Grade":"g10"}))
        self.assertIsNone(sales.card_identity({**facts, "Set":"VSTAR Universe - Japanese English"}))
        self.assertIsNone(sales.card_identity({**facts, "Parallel":"Master Ball Promo Reverse Holo"}))

    def test_each_grade_label_has_to_agree_with_the_grading_company(self):
        facts = sales.traits_for(metadata())
        for label, code, number in (("EX/NM+ 6.5", "g6_5", "6.5"), ("VERY GOOD+ 3.5", "g3_5", "3.5"),
                                    ("NEAR MINT 7", "g7", "7"), ("MINT 9.0", "g9", "9")):
            self.assertEqual(sales.grade_of({**facts, "The Grade": label, "Gemrate Grade": code}), ("CGC", number, ""))
        for grader, label in (("PSA", "9.5"), ("CGC", "BLACK LABEL 10"), ("CGC", "MINT 8"),
                              ("CGC", "NM/MINT 8.5"), ("Beckett", "PERFECT 10"), ("CGC", "8.5.0")):
            self.assertIsNone(sales.grade_of({**facts, "Grading Company": grader, "The Grade": label}))
        self.assertEqual(sales.grade_of({**facts, "Grading Company": "Beckett", "The Grade": "BLACK LABEL 10"}),
                         ("BGS", "10", "black label"))

    def test_a_single_catalog_surface_still_requires_grade_title_number_year_and_edition(self):
        facts = sales.traits_for(metadata(**{"Set":"Pokemon Fossil", "Year":"1999", "Grading Company":"PSA",
            "Serial Number":"50", "Card Name":"Kabuto", "Parallel":"1st Edition", "Subset":""}))
        key, identity = sales.card_identity(facts)
        self.assertEqual((key,identity["finish"],identity["edition"],identity["printingSource"]),
                         ("en.50.psa.9","non_holo","first_edition","cardcorpus"))
        for changes in [{"Serial Number":"50/64"},{"Set":"Pokemon Jungle"},{"Card Name":"Kabutops"},
                        {"Parallel":"Base"},{"Year":"2000"},{"Subset":"Prerelease"},{"Parallel":"Shadowless"},
                        {"Set":"Pokemon Japanese Fossil"},{"Grading Company":"BGS"},{"The Grade":"Mint 9 OC"}]:
            self.assertIsNone(sales.card_identity({**facts, **changes}))
        modern = {**facts,"Set":"Pokemon Sword & Shield Vivid Voltage", "Year":"2020", "Card Name":"Celebi",
                  "Serial Number":"009", "Parallel":"Base"}
        self.assertEqual(sales.card_identity(modern)[1]["finish"], "holofoil")
        # An ordinary issue with both regular and reverse copies stays ambiguous.
        self.assertIsNone(sales.card_identity({**modern,"Card Name":"Weedle","Serial Number":"001"}))

    def test_distinct_vintage_printings_and_explicit_foils(self):
        card = sales.traits_for(metadata(**{"Set": "Pokemon Game Base II", "Year":"2000", "Grading Company":"PSA",
            "Serial Number":"2", "Card Name":"Blastoise-Holo", "Parallel":"Base"}))
        key, identity = sales.card_identity(card)
        self.assertEqual((key, identity["set"], identity["name"], identity["finish"], identity["edition"]),
                         ("en.2.psa.9", "Base Set 2", "Blastoise", "holofoil", "unlimited"))
        for edits in ({"Year":"1999"}, {"Serial Number":"2/102"}, {"Set":"Pokemon Game", "Year":"1999"},
                      {"Parallel":"1st Edition"}, {"Parallel":"Shadowless"}, {"Set":"Pokemon Expedition"}):
            self.assertIsNone(sales.card_identity({**card, **edits}))
        for title, name, number, expected, finish in (
                ("Pokemon Legendary Collection", "Raticate-Reverse Foil", "61", "Legendary Collection", "reverse_holofoil"),
                ("Pokemon Expedition", "Venusaur-Holo", "30", "Expedition Base Set", "holofoil")):
            _, identity = sales.card_identity({**card, "Set":title, "Card Name":name, "Serial Number":number, "Year":"2002"})
            self.assertEqual((identity["set"], identity["finish"]), (expected, finish))
        _, identity = sales.card_identity({**card, "Set":"Base Set (Shadowless) - English", "Year":"1999",
            "Card Name":"Abra", "Serial Number":"43", "Parallel":"Shadowless", "Subset":"Common"})
        self.assertEqual((identity["edition"], identity["finish"], identity["set"]), ("shadowless", "non_holo", "Base Set"))
        for parallel in ("Secret Rare Holo", "Rainbow Rare Holo", "Hyper Rare Holo"):
            _, identity = sales.card_identity(sales.traits_for(metadata(Parallel=parallel)))
            self.assertEqual(identity["finish"], "holofoil")

    def test_forward_discovery_continues_while_history_waits(self):
        class Feed:
            def __init__(self):
                self.calls = []

            def rpc(self, method, params):
                assert method == "getSignaturesForAddress"
                self.calls.append(params[1])
                return [dict(signature=SIG,blockTime=STAMP,err=None,confirmationStatus="finalized")]

        with sqlite3.connect(":memory:") as db:
            db.executescript(sales.SCHEMA)
            db.executemany("insert into cursors values (?,?)", [("head","x"*88), ("tail","z"*88)])
            db.execute("insert into signatures(signature,sold_at) values (?,?)", ("y"*88, STAMP-1))
            net = Feed()
            self.assertEqual(sales.discover(db, net, 1, queue_target=2), 1)
            self.assertEqual(len(net.calls), 1)
            self.assertEqual(net.calls[0]["until"], "x"*88)
            self.assertEqual(dict(db.execute("select * from cursors")), {"head":SIG,"tail":"z"*88})
            db.execute("update signatures set status='settled'")
            sales.discover(db, net, 1, queue_target=2)
            self.assertEqual(net.calls[-1]["before"], "z"*88)

    def test_ledger_resume_no_duplicates_no_pricing_reads(self):
        class Network:
            def __init__(self):
                self.tx_count = 0

            def rpc(self, method, params):
                if method == "getSignaturesForAddress":
                    assert params[0] == sales.TREASURY
                    if params[1].get("until") == SIG:
                        return []
                    return [dict(signature=SIG,blockTime=STAMP,err=None,confirmationStatus="finalized"),
                            dict(signature="c"*88,blockTime=STAMP,err=True,confirmationStatus="finalized")]
                assert method == "getTransaction" and params[0] == SIG
                self.tx_count += 1
                return purchase()

            def metadata(self, mint):
                assert mint == MINT
                return metadata()

            def rate(self, day, currency):
                assert day == "2026-12-12" and currency == "USDC"
                return 0.9999

        with sqlite3.connect(":memory:") as db:
            db.executescript(sales.SCHEMA)
            network = Network()
            self.assertEqual(sales.ingest(db, network, 1)["pokemon"], 1)
            self.assertEqual(sales.ingest(db, network, 1)["pokemon"], 0)
            self.assertEqual(network.tx_count, 1)
            self.assertIsNone(next(sales.projection(db))[1]["usdRate"])
            sales.collect_rates(db, network)
            batches=[]
            with self.assertRaises(OSError):
                sales.publish(db, lambda batch: (_ for _ in ()).throw(OSError()))
            send = lambda batch: batches.append(deepcopy(batch))
            self.assertEqual(sales.publish(db, send)["published"], 1)
            self.assertEqual(sales.publish(db, send)["published"], 0)
            self.assertEqual(batches[0]["ja.19.cgc.9"][SIG+":0"]["usdRate"], 0.9999)
            sql = sales.publication_sql(batches[0])
            self.assertNotIn("Entei", sql)
            self.assertNotIn("provider_request_usage", sql)
            payload = re.search("decode\\('([^']+)'",sql)[1]
            self.assertEqual(json.loads(base64.b64decode(payload)),batches[0])

            def revise(grade):
                db.execute("update sales set facts=?", (json.dumps(sales.traits_for(metadata(**{"The Grade":grade}))),))
                return sales.publish(db, send)

            self.assertEqual(revise("NM-MT 8")["retracted"], 1)
            self.assertIsNone(batches[-1]["ja.19.cgc.9"][SIG+":0"])
            self.assertEqual(batches[-1]["ja.19.cgc.8"][SIG+":0"]["grade"],"8")
            self.assertEqual(revise("Unreadable")["retracted"], 1)
            self.assertIsNone(batches[-1]["ja.19.cgc.8"][SIG+":0"])
            self.assertFalse(revise("Unreadable")["retracted"])


if __name__ == "__main__":
    unittest.main()
