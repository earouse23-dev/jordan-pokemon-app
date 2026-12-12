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
