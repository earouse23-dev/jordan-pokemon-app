"""Build optional, compressed Cardmarket trend history from public product data only.

The offline backfill accepts a reviewed Git tree, never arbitrary URLs or its code.
Cardmarket's own archive wins on every date we have collected directly.
"""
import base64
from array import array
from collections import Counter
from datetime import date
import gzip
from hashlib import sha1
import io
import json
import math
import re
import subprocess

# https://github.com/ZyzyThePizi/pokemon-price-data/tree/7fe24f246be6f43f0623ffa62ed388d1f6bcb141
REVISION = "7fe24f246be6f43f0623ffa62ed388d1f6bcb141"
FIELDS = ["date", "low", "trend", "avg1", "avg7", "avg30", "lowHolo", "trendHolo", "avg30Holo"]
MAX_UNCOMPRESSED = 8 * 1024 * 1024


def cents(amount):
    if amount is None:
        return None
    if type(amount) not in (float, int) or not math.isfinite(amount) or not 0 <= amount <= 100_000_000:
        raise ValueError("Invalid guide trend")
    if round(amount, 2) != amount:
        raise ValueError("Unexpected fractional cent in guide")
    return round(amount * 100) or None


def archive_files(root):
    files = {}
    tree = subprocess.check_output(["git", "-C", str(root), "--no-lazy-fetch", "ls-tree", "-r", REVISION,
                                    "--", "history", "prices/manifest.json"], text=True)
    for line in tree.splitlines():
        mode, kind, digest, name = line.split()
        if (mode, kind) != ("100644", "blob") or not re.fullmatch(r"history/\d{1,3}\.json|prices/manifest\.json", name):
            raise ValueError("Unexpected history file")
        files[name] = digest

    def read(name):
        path = root / name
        if path.is_symlink() or path.stat().st_size > MAX_UNCOMPRESSED:
            raise ValueError("Invalid guide archive file")
        body = path.read_bytes()
        # Git's object identifier for a blob, checked against the pinned commit.
        if sha1(f"blob {len(body)}\0".encode() + body).hexdigest() != files[name]:
            raise ValueError("Guide archive differs from reviewed snapshot")
        return json.loads(body)

    manifest = read("prices/manifest.json")
    if len(files) != 1001 or manifest["historyFields"] != FIELDS or manifest["shardCount"] != 1000:
        raise ValueError("Unexpected archive schema")
    for shard in range(1000):
        for key, rows in read(f"history/{shard}.json").items():
            if not re.fullmatch(r"[1-9]\d{0,9}", key) or int(key) % 1000 != shard:
                raise ValueError("Mismatched history product")
            yield int(key), rows


def packed(days, series):
    raw = json.dumps([days, series], separators=(",", ":"), sort_keys=True).encode()
    if len(raw) > MAX_UNCOMPRESSED:
        raise ValueError("Guide history shard exceeds the release limit")
    return base64.b64encode(gzip.compress(raw, compresslevel=6, mtime=0)).decode("ascii")


def unpacked(blob):
    with gzip.GzipFile(fileobj=io.BytesIO(base64.b64decode(blob, validate=True))) as source:
        raw = source.read(MAX_UNCOMPRESSED + 1)
    if len(raw) > MAX_UNCOMPRESSED:
        raise ValueError("Guide history expansion exceeds limit")
    return json.loads(raw)


def aligned(days, pairs):
    return [[pairs.get(day, (None, None))[pos] for day in days]
            if any(values[pos] for values in pairs.values()) else [] for pos in (0, 1)]


def compact_pairs(calendars, pairs):
    # Reuse the few calendars present across millions of observations. Never
    # keep a dictionary per point in memory during a whole-catalog export.
    days = tuple(pairs)
    return calendars.setdefault(days, days), array("Q", (x or 0 for pair in pairs.values() for x in pair))


def build(db, directory, as_of, mirror=None):
    """Preserve previously released dates across routine --export-guide runs."""
    allowed = {pid for pid, in db.execute(
        "select product_id from products where json_extract(metadata,'$.idCategory')=51")}
    direct = {}
    for day, pid, prices in db.execute("select day,product_id,prices from guide"):
        if pid in allowed:
            fields = json.loads(prices)
            direct.setdefault(day, {})[pid] = cents(fields.get("trend")), cents(fields.get("trend-holo"))
    if not direct:
        return [None] * 64
    cutoff = as_of[:10]
    if max(direct) > cutoff:
        raise ValueError("Guide history is newer than the current guide")
    other = [dict() for _ in range(64)]
    calendars = {}
    days = set(direct)
    if mirror:
        comparisons = Counter()
        for pid, rows in archive_files(mirror):
            if pid not in allowed:
                continue
            pairs = {}
            for row in rows:
                if len(row) != len(FIELDS):
                    raise ValueError("Invalid trend row")
                day = row[0]
                if day in pairs or not re.fullmatch(r"\d{4}-\d\d-\d\d", day) or not "2026-09-16" <= day <= cutoff:
                    raise ValueError("Unexpected or duplicate trend day")
                pair = cents(row[2]), cents(row[7])
                if day in direct:
                    if direct[day].get(pid, (None, None)) != pair:
                        raise ValueError("Archived trend conflicts with a direct download")
                    if any(pair):
                        comparisons[day] += 1
                pairs[day] = pair
                days.add(day)
            other[pid % 64][pid] = compact_pairs(calendars, pairs)
        if sum(count >= 50_000 for count in comparisons.values()) < 2:
            raise ValueError("Insufficient matching dates to verify this backfill")
    else:
        for i, shard in enumerate(other):
            path = directory / f"{i:02x}.json"
            blob = json.loads(path.read_bytes()).get("trendHistory") if path.is_file() else None
            if not blob:
                continue
            old_days, old_series = unpacked(blob)
            if sorted(set(old_days)) != old_days or old_days[-1] > cutoff:
                raise ValueError("Invalid prior guide dates")
            days.update(old_days)
            for key, (standard, holo) in old_series.items():
                pid = int(key)
                if pid not in allowed or pid % 64 != i:
                    continue
                if any(row and len(row) != len(old_days) for row in (standard, holo)):
                    raise ValueError("Misaligned guide history")
                if any(v is not None and (type(v) is not int or not 0 < v <= 10**10) for row in (standard, holo) for v in row):
                    raise ValueError("Invalid price history")
                shard[pid] = compact_pairs(calendars, {
                    day: (standard[j] if standard else None, holo[j] if holo else None)
                    for j, day in enumerate(old_days)})
    days = sorted(days)
    if len(days) > 3660 or any(date.fromisoformat(day).isoformat() != day for day in days):
        raise ValueError("Invalid price guide dates")
    if len(days) < 2:
        return [None] * 64
    result = []
    for i, shard in enumerate(other):
        series = {}
        for pid in allowed:
            if pid % 64 != i:
                continue
            prior, amounts = shard.pop(pid, ((), ()))
            pairs = {d: (amounts[2*j] or None, amounts[2*j+1] or None) for j, d in enumerate(prior)}
            for day, rows in direct.items():
                pairs[day] = rows.get(pid, (None, None))
            tracks = aligned(days, pairs)
            if any(tracks):
                series[str(pid)] = tracks
        result.append(packed(days, series))
    return result
