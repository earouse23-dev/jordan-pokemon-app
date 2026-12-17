"""Historical discovery must be resumable without touching the daily cursor."""
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import public_history as history
import public_sales as sales

START = 1735689600


def sig(n):
    return sales.ALPHABET[n] * 88


class Archive(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript(sales.SCHEMA + history.HISTORY)
        self.db.execute("insert into cursors(name,signature) values('tail',?)", (sig(0),))
        self.net = Mock()

    def test_only_successful_finalized_hints_are_queued(self):
        row = dict(blockTime=START, slot=5, err=None, confirmationStatus="finalized", signature=sig(1))
        for bad in [dict(confirmationStatus="confirmed"), dict(signature=sig(0)), dict(slot=-2),
                    dict(signature=""), dict(blockTime=0)]:
            self.net.rpc.return_value = [row, {**row,**bad}]
            with self.assertRaises(ValueError):
                history.index_pages(self.db, self.net, 1)
            self.assertEqual(self.db.execute("select count(*) from history_progress").fetchone()[0], 0)
        self.net.rpc.return_value = [row, {**row,"slot":4,"signature":sig(2),"err":{"failed":True}}]
        calls = self.net.rpc.call_count
        self.assertEqual(history.index_pages(self.db, self.net, 2), 1)
        self.assertEqual(history.index_pages(self.db, self.net, 2), 1)
        self.assertEqual(self.net.rpc.call_count, calls+1)
        self.net.rpc.assert_called_with("getSignaturesForAddress", [sales.TREASURY,
            dict(before=sig(0),limit=1000,commitment="finalized")])
        self.assertEqual(self.db.execute("select * from history_candidates").fetchall(),[(sig(1),START,5)])
        self.assertEqual(self.db.execute("select signature from cursors where name='tail'").fetchone()[0], sig(0))
        self.assertEqual(self.db.execute("select count(*) from sales").fetchone()[0], 0)

    def test_covers_different_days_and_skips_newer_done_and_deferred(self):
        rows = [(sig(i), START + i//3*86400, 50+i) for i in range(10)]
        self.db.executemany("insert into history_candidates values(?,?,?)", rows)
        batch = history.select_batch(self.db, START + 86400*3, 3, START)
        self.assertEqual(batch,[r[:2] for r in rows[0:9:3]])
        self.db.execute("update signatures set status='settled' where signature=?", (sig(0),))
        self.db.execute("update signatures set status='not_a_purchase' where signature=?", (sig(3),))
        self.db.execute("update signatures set retry_at=? where signature=?", (START+60,sig(6)))
        more = history.select_batch(self.db, START + 86400*3, 9, START)
        self.assertEqual(len(more),6)
        self.assertTrue(set(more).isdisjoint(batch))
        self.assertEqual(history.select_batch(self.db,START + 86400*3,1,START+60),batch[-1:])

    def test_stops_on_throttle_and_does_not_contact_a_provider(self):
        rows = [(sig(i), START, i+1) for i in range(2)]
        self.db.executemany("insert into history_candidates values(?,?,?)", rows)
        batch = history.select_batch(self.db,START+1,2,START+1)
        self.net.rpc.side_effect = sales.HTTPError("fixture",429,"slow down",{},None)
        result = sales.verify_transactions(self.db,self.net,batch,START+1)
        self.assertEqual(result["paused"],1)
        self.assertEqual(result["pending"],2)
        self.assertEqual(len(self.net.method_calls),1)
        self.assertEqual(self.net.rpc.call_args.args[0],"getTransaction")
        self.assertEqual(self.net.rpc.call_args.args[1][1]["commitment"],"finalized")
        self.assertEqual(self.db.execute("select count(*) from sales").fetchone()[0],0)

    def test_work_copy_required(self):
        for path in [sales.PUBLIC_DB, Path("/invalid/no-history")]:
            with self.assertRaises(ValueError):
                history.run(path,0,0,None)


if __name__=="__main__":
    unittest.main()
