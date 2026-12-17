"""Build a server-only archive of dated, ungraded TCGplayer daily averages.

Source: TCGdex/price-history (MIT), English TCGplayer files only. Use the same
reviewed CardCorpus (CC BY 4.0) identities as build-market-index.py. No requests
or extraction to disk. Licenses and rebuild notes in docs/MICA_HISTORY_DEPTH.md.
"""
import argparse
import base64
from collections import Counter, defaultdict
from datetime import date
import hashlib
import json
from pathlib import Path
import re
import tarfile
from zipfile import ZipFile
import zlib

ROOT = Path(__file__).resolve().parents[1]
REV = "a1edbb96a4d5eac727bf77ab6bd2a28fadc919b5"
ENGLISH_TREE = "7067761917a1ef3b804a7f854528a70ea85740e0c2cf982df188f3f7678222b1"
SNAPSHOT = "9c4500638d9a91ca84cb605ec204643f01391ec5df8a747c45103729ab1abc39"
PREFIX = "cardcorpus-dataset-2026-12-16/v1/"
START = date(2022, 11, 12)
END = date(2024, 9, 24)
FINISH = {"normal": "non_holo", "holo": "holo", "reverse": "reverse_holo"}
CONDITIONS = {"nearmint", "good", "played", "used", "poor"}


def files(archive):
    # Bind the names AND contents. codeload's compression/timestamps can change.
    digest = hashlib.sha256()
    seen = set()
    prefix = "price-history-" + REV + "/en/"
    with tarfile.open(archive, "r|gz") as folder:
        for member in folder:
            if member.isdir() or not member.name.startswith(prefix):
                continue
            path = member.name[len(prefix):]
            if (not member.isfile() or not 0 < member.size < 131072 or
                    not re.fullmatch(r"[A-Za-z0-9.]+/[A-Za-z0-9]+\.tcgplayer\.json", path)):
                raise ValueError("Unexpected ungraded price file")
            key = path.removesuffix(".tcgplayer.json").replace("/", "-")
            if key in seen:
                raise ValueError("Duplicate card")
            seen.add(key)
            body = folder.extractfile(member).read()
            digest.update(key.encode() + b"\0" + hashlib.sha256(body).digest())
            yield key, json.loads(body)["data"]
    if digest.hexdigest() != ENGLISH_TREE:
        raise ValueError("Unreviewed English TCGdex history")


def serial(value):
    # H01 and H1 refer to the same number. Preserve prefixes and suffixes.
    return re.sub(r"^([a-z]*)0+(?=[0-9])", r"\1", value.casefold())


def catalog(snapshot):
    with snapshot.open("rb") as handle:
        if hashlib.sha256(handle.read()).hexdigest() != SNAPSHOT:
            raise ValueError("Unreviewed CardCorpus snapshot")
    with ZipFile(snapshot) as z:
        def load(path):
            return json.loads(z.read(PREFIX + path + ".json"))
        aliases = load("ids/tcgdex")["cards"]["en"]
        cards = {}
        for item in load("sets/english")["sets"]:
            if item["type"] not in ("expansion", "special_expansion"):
                continue
            group = load("sets/" + item["id"])
            if group["id"] != item["id"] or group["language"] != "en":
                raise ValueError("Conflicting sets")
            for card in group["cards"]:
                cards[item["id"], card["id"]] = (card, group["released"]["date"])
    result = {}
    for key, ref in aliases.items():
        product = ref["set"], ref["id"]
        if ref["$kind"] != "card" or product not in cards:
            continue
        card, released = cards[product]
        if serial(key.split("-")[-1]) == serial(card["number"]["short"]):
            result[key] = (*product, card["variants"], released)
    return result


def daily(groups, variants, released, counts):
    # Keys supply only the finish. Two same-finish editions must not share
    # this history, even if one is the set's default or is more valuable.
    accepted = {}
    for finish, target in FINISH.items():
        choices = [v for v in variants if v.get("finish") == target]
        if len(choices) == 1 and choices[0]["id"] == target.replace("_", "-"):
            accepted[finish] = choices[0]["id"]
    totals = defaultdict(dict)
    for attr, group in groups.items():
        finish, condition = attr.split("-")
        if finish not in FINISH or condition not in CONDITIONS:
            raise ValueError("Unsupported finish or condition")
        for day, row in group["history"].items():
            stamp = date.fromisoformat(day)
            avg, count = row["avg"], row["count"]
            if (not START <= stamp <= END or stamp.isoformat() != day or
                    type(count) is not int or not 0 < count <= 1_000_000 or
                    type(avg) is not int or not 0 < avg <= 10**10 or
                    not row.get("min", avg) <= avg <= row.get("max", avg)):
                raise ValueError("Invalid daily average")
            if finish not in accepted or day < released:
                counts["unsupported"] += 1
                continue
            # Counts are weights, never presented as transaction counts.
            rec = totals[accepted[finish]].setdefault((stamp - START).days, [0, 0])
            rec[0] += avg * count
            rec[1] += count
            counts["input"] += 1
    return {key: [[day, (2 * cost + n) // (2 * n)] for day, (cost, n) in sorted(rows.items())]
            for key, rows in totals.items()}


def encode(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode()


def build(archive, snapshot):
    known = catalog(snapshot)
    counts, blocks = Counter(), defaultdict(dict)
    for alias, data in files(archive):
        if alias not in known:
            counts["unsupported"] += sum(len(group["history"]) for group in data.values())
            continue
        series, card, variants, released = known[alias]
        histories = daily(data, variants, released, counts)
        if not histories:
            continue
        key = series + "/" + card
        if key in blocks:
            raise ValueError("Conflicting identities")
        # Independent blocks keep each request small. Store day differences
        # and integer cents. Never carry an observation onto a missing day.
        for variant, rows in histories.items():
            counts["daily"] += len(rows)
            prior = 0
            values = []
            for day, cents in rows:
                values.extend((day - prior, cents))
                prior = day
            blocks[key][variant] = values
            counts["printings"] += 1
    if not blocks or any(len(encode(record)) > 65536 for record in blocks.values()):
        raise ValueError("Unexpected record size")
    return {"revision": REV, "start": START.isoformat(), "end": END.isoformat(),
            "credit": "TCGdex/price-history (MIT). Product mapping adapted from CardCorpus (CC BY 4.0).",
            "cards": len(blocks), "counts": dict(counts),
            "blocks": {key: base64.b64encode(zlib.compress(encode(value), 9)).decode("ascii")
                       for key, value in blocks.items()}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tcgdex_archive", type=Path)
    parser.add_argument("cardcorpus_zip", type=Path)
    args = parser.parse_args()
    output = build(args.tcgdex_archive, args.cardcorpus_zip)
    print(output["cards"], output["counts"])
    (ROOT / "lib/raw-history.json").write_bytes(encode(output) + b"\n")
