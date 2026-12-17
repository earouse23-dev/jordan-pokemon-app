"""Manual, offline-first history backfill. Never runs on the daily job.

A private work database stores cursor checkpoints and a sample spread across
UTC dates. The script has no account, provider, valuation or publication path.
"""
import argparse
from datetime import date
import os
from pathlib import Path
import sqlite3
import time

import public_sales as sales

HISTORY = """
create table if not exists history_candidates (
    signature text primary key, sold_at integer not null, height integer not null
);
create table if not exists history_progress (
    page integer primary key, last_id text not null, oldest integer not null, size integer not null
);
"""


def index_pages(db, net, pages):
    """Use a separate, resumable tail. A successful signature is only a candidate."""
    progress = db.execute("select page, last_id, oldest, size from history_progress order by page desc limit 1").fetchone()
    if not progress:
        tail = db.execute("select signature from cursors where name='tail'").fetchone()
        if not tail or not sales.SIGNATURE.fullmatch(tail[0]):
            raise ValueError("Start from a snapshot of the working public receipt archive")
        progress = 0, tail[0], int(time.time()) + 60, 1000
    page, before, oldest, size = progress
    while pages > 0 and size == 1000:
        rows = net.rpc("getSignaturesForAddress", [sales.TREASURY, {
            "before": before, "limit": 1000, "commitment": "finalized",
        }])
        if not isinstance(rows, list) or len(rows) > 1000:
            raise ValueError("Invalid public signature response")
        valid = []
        for row in rows:
            stamp, height, sig = row["blockTime"], row["slot"], row["signature"]
            if (row["confirmationStatus"] != "finalized" or type(stamp) is not int or
                    not 1609459200 <= stamp <= oldest + 3600 or type(height) is not int or
                    height < 1 or not sales.SIGNATURE.fullmatch(sig) or sig == before):
                raise ValueError("Invalid historical signature")
            if row["err"] is None:
                valid.append((sig, stamp, height))
        page += 1
        size = len(rows)
        if rows:
            oldest, before = rows[-1]["blockTime"], rows[-1]["signature"]
        with db:
            db.executemany("insert into history_candidates values (?,?,?)", valid)
            db.execute("insert into history_progress values (?,?,?,?)", (page, before, oldest, size))
        pages -= 1
    return page


def select_batch(db, before, limit, now):
    """Round-robin days instead of exhausting newer busy days first.

    The signature acts as a stable within-day tie-break. No monetary amount,
    card rating, side of a transaction or asking price affects sampling.
    """
    rows = db.execute("""
        with ranked as (
            select signature, sold_at, row_number() over (
              partition by sold_at / 86400 order by signature
            ) as ordinal from history_candidates where sold_at < ?
        )
        select ranked.signature, ranked.sold_at from ranked left join signatures using (signature)
        where status is null or (status='pending' and retry_at<=?)
        order by ordinal, ranked.sold_at, ranked.signature limit ?
    """, (before, now, limit)).fetchall()
    with db:
        db.executemany("insert or ignore into signatures(signature,sold_at) values (?,?)", rows)
    return rows


def run(work, pages, limit, before):
    os.umask(0o077)
    if not work.is_file() or work.resolve() == sales.PUBLIC_DB.resolve() or (sales.PUBLIC_DB.exists() and work.samefile(sales.PUBLIC_DB)) or not 0 <= pages <= 250 or not 0 <= limit <= 1000:
        raise ValueError("Use a private working copy, 0–250 pages and 0–1000 transactions")
    with sqlite3.connect(work) as db:
        db.executescript(HISTORY)
        net = sales.Network()
        page = index_pages(db, net, pages)
        now = int(time.time())
        cutoff = (before - date(1970, 1, 1)).days * 86400
        batch = select_batch(db, cutoff, limit, now) if limit else []
        counts = sales.verify_transactions(db, net, batch, now)
        if batch and not counts["paused"]:
            sales.collect_rates(db, net)
        print({"pages": page, **counts})
        return int(bool(counts["paused"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--before", type=date.fromisoformat, required=True, help="Exclusive UTC day, YYYY-MM-DD")
    parser.add_argument("--pages", type=int, default=0)
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()
    raise SystemExit(run(args.work, args.pages, args.limit, args.before))
