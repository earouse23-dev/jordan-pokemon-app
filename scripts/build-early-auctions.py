"""Replay private, pinned 2015–17 auction pages into per-print daily USD medians.

No networking. See docs/MICA_HISTORY_DEPTH.md for input provenance and scope.
"""

import argparse
import base64
from collections import Counter, defaultdict
import csv
from datetime import datetime, timezone
from decimal import Decimal
import gzip
import io
import json
from pathlib import Path
import re
import runpy
from statistics import median
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
study = runpy.run_path(str(ROOT / "scripts/build-study-days.py"))
checked = study["checked"]
normalize = study["normalize"]
PAGES = [
    ("2015-01-01", "2016-12-31", "62d7ea734ef9e5f3468275d9cc4b599ca69726b3dc90b43c7e645981e6818d84"),
    ("2017-01-01", "2017-04-30", "8950ed1d04a5153671ae7c8d27e975cbb28cacdffcff12a523aec69f6ec50c81"),
    ("2017-05-01", "2017-08-27", "0d3310e96aac9ec7faccf8a6648f8b4aeae5e51337de2bc78c8cb489bbfc8a27"),
]
PHOTOS = "b2c23e9657391cd1b4788058fefec33256c22d44920c921b87f8883518d26fa3"
INDEX = "0c0c93821dfcfd6e1ba5913d8260f834e7b657d5d6c1b09991c60af30606d1b6"
SETS = {
    "base1": "GAME",
    "base3": "FOSSIL",
    "base5": "ROCKET",
    "lc": "LEGENDARY COLLECTION",
    "gym2": "GYM CHALLENGE",
    "base4": "BASE 2",
    "neo3": "NEO REVELATION",
    "neo4": "NEO DESTINY",
    "ex4": "EX TEAM MAGMA VS AQUA",
    "ex6": "EX FIRE RED LEAF GREEN",
    "ex10": "EX UNSEEN FORCES",
    "ex13": "EX HOLON PHANTOMS",
    "ex14": "EX CRYSTAL GUARDIANS",
    "ex15": "EX DRAGON FRONTIERS",
    "ex16": "EX POWER KEEPERS",
    "dp3": "DIAMOND & PEARL SECRET WONDERS",
    "g1": "GENERATIONS",
    "bw1": "B&W",
    "xy1": "XY",
    "xy3": "XY FURIOUS FIST",
}
SERIES = {**{"bw" + str(i): "B&W " for i in range(2, 12)}, **{"xy" + str(i): "XY " for i in range(2, 13)}}
# Exceptional SKUs from the reviewed TCGplayer product lists. Black Dot,
# pre-release, Staff and promo SKUs must never join a standard printing.
STANDARD = {"xy2-69": "91206", "base1-4": "106999", "xy12-11": "124026"}


def payment(item):
    raw = item["raw"]
    if (
        item.get("source") != "fanatics"
        or item.get("venue") != "ebay"
        or item.get("format") != "AUCTION"
        or item["item_id"] != raw["sale_id"]
        or raw["sale_id"] != "MONTHLY" + str(raw["ref_id"])
        or raw["auction_type"] != "MONTHLY"
        or raw["payment_status"] != "PAID"
        or raw["price_realised"] is not True
        or item.get("payment_confirmed") is not True
        or raw["price_basis"] != "buyer_paid_total"
        or item["price_paid_basis"] != "price"
        or item["native_currency"] not in (None, "USD")
        or item["native_price"] is not None
        or item["price_paid"] != item["price"]
        or item["units_sold"] != 1
        or item["flags"]
    ):
        return None
    amount = item["price_paid"]
    if (
        not isinstance(amount, (Decimal, int))
        or not 0 < amount <= 100000
        or int(amount * 100) != amount * 100
    ):
        return None
    if not re.fullmatch(r"20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.000 P[DS]T", raw["sold_date_local"]):
        return None
    try:
        local = datetime.fromisoformat(raw["sold_date_local"][:19]).replace(tzinfo=study["PACIFIC"])
    except ValueError:
        return None
    utc = local.astimezone(timezone.utc)
    if (
        local.tzname() != raw["sold_date_local"][-3:]
        or utc.astimezone(study["PACIFIC"]) != local
        or item["last_sold"] != utc.strftime("%Y-%m-%dT%H:%M:%SZ")
        or not "2015" <= item["last_sold"] < "2017-08-28"
    ):
        return None
    return item["last_sold"][:10], int(amount * 100)


def label(item, review):
    card, auth = item["card"], item["authenticity"]
    if (
        card["flags"]
        or card["is_autographed"] is not False
        or card["is_memorabilia"] is not False
        or card["language"] not in (None, "en")
        or card["first_edition"] is not None
        or card["year"] != item["attributes"]["year"]
        or not item["title"].startswith(str(card["year"]) + " Pokemon ")
    ):
        return None
    title = normalize(item["title"])
    # A missing grader cannot establish that a card is ungraded. Only a
    # reviewed single, visible outside a slab, with the exact number qualifies.
    if "raw" in review:
        name = {2: "1ST EDITION HOLO BLASTOISE", 15: "1ST EDITION HOLO VENUSAUR", 4: "HOLO CHARIZARD"}[
            review["raw"]
        ]
        if (
            title == f"1999 POKEMON GAME {name} #{review['raw']} (PWCC)"
            and auth["basis"] == "seller_declared"
            and all(auth[k] is None for k in ("grader", "grade", "cert_number"))
            and not auth["verified"]
            and card["graded"] is None
            and card["grader"] is None
            and card["grade"] is None
            and item["condition"] is None
        ):
            return "1999 POKEMON GAME " + name, str(review["raw"]), "RAW", item["item_id"]
        return None
    issuer = auth["grader"]
    cert = review.get("cert", auth["cert_number"])
    grade = card["grade"] or review.get("grade")
    # BGS numbers and the former SGC 100-point scale were absent or
    # truncated in the export. Require the corresponding photographed slab.
    if issuer in ("BGS", "SGC"):
        if issuer != review.get("issuer") or not review.get("cert"):
            return None
    elif issuer != "PSA" or auth["verified"] is not True:
        return None
    if (
        auth["basis"] != "graded"
        or card["grader"] != issuer
        or item["condition"] not in (None, issuer)
        or card["graded"] is not True
        or not re.fullmatch(r"[1-9][0-9]{6,9}", cert or "")
        or not re.fullmatch(r"10|[1-9](?:\.5)?", grade or "")
        or auth["grade"] not in (None, grade)
    ):
        return None
    title = re.sub(
        r" \(PWCC\)(?: POPULATION 1 OF [1-9]\d*(?: - (?:NONE|(?:JUST )?(?:ONE|TWO)) GRADED HIGHER)?)?$",
        "",
        title,
    )
    if issuer == "BGS" and grade == "9.5":
        title = title.removesuffix(" (PWCC) IMPRESSIVE SUBS (9.5, 9.5, 9.5, 9.5)")
    if issuer == "BGS" and grade in ("8.5", "9"):
        title = re.sub(
            r" \(PWCC\) SUBS \((9\.0, 9\.0, 9\.0, 8\.0|9\.5, 9\.5, 9\.0, 9\.0)\) - 0\.5 AWAY$", "", title
        )
    if issuer == "SGC" and grade == "8.5":
        title = title.replace("SGC 8.5/92 NM-MT+", "SGC 8.5 NM-MT+")
    if review.get("feature") and grade == "10" and issuer == "PSA":
        title = title.partition(" (PWCC) ")[0]
    radiant = review.get("number", "").startswith("RC")
    if radiant:
        if " RADIANT " not in title:
            return None
        number = review["number"][2:]
        title = title.replace(" RADIANT COLLECTION ", " ").replace(" RADIANT ", " ")
        if " #" not in title:
            title = title.replace(" PSA ", " #" + number + " PSA ")
        elif " #RC" + number + " " in title:
            title = title.replace(" #RC", " #")
        else:
            return None
    if review.get("number") == "108":
        title = re.sub(
            r"FLASHFIRE ULTRA RARE HOLO M CHARIZARD(?: EX)? PSA",
            "FLASHFIRE HOLO M CHARIZARD EX #108 PSA",
            title,
        )
    if review.get("number") == "107":
        title = title.replace("SHINING CHARIZARD PSA", "SHINING CHARIZARD #107 PSA")
    row = dict(
        title=title,
        gradingService=issuer,
        grader=issuer,
        grade_num=str(float(grade)),
        grade="",
        soldDate=item["last_sold"],
    )
    parsed = study["grade_details"](row, extended=True)
    if parsed and parsed[2] == issuer + " " + grade:
        return parsed[0], ("RC" if radiant else "") + parsed[1], parsed[2], issuer + ":" + cert


def catalog(corpus, dex, blocks):
    products, sets, result = defaultdict(list), {}, {}
    with ZipFile(io.BytesIO(corpus)) as archive:

        def read(name):
            return json.loads(archive.read(study["SNAPSHOT"] + name + ".json"))

        for sku, ref in read("ids/tcgplayer")["cards"].items():
            products[ref["set"], ref.get("card", ref["id"])].append((sku, ref))
        for alias, ref in read("ids/tcgdex")["cards"]["en"].items():
            code, number = alias.split("-", 1)
            if (
                code not in SETS
                and code not in SERIES
                or alias not in dex
                or not re.fullmatch(r"(RC)?\d+", number)
                or ref["$kind"] != "card"
            ):
                continue
            if ref["set"] not in sets:
                group = read("sets/" + ref["set"])
                released, entries = json.loads(gzip.decompress(base64.b64decode(blocks[ref["set"]])))
                if group["released"]["date"] != released or group["id"] != ref["set"]:
                    raise ValueError("Invalid set")
                sets[ref["set"]] = group, entries
            group, entries = sets[ref["set"]]
            card = next((a for a in group["cards"] if a["id"] == ref["id"]), None)
            local, total, day, name, finishes = dex[alias]
            if number.startswith("RC"):
                total = {"g1": "RC32", "bw11": "RC25"}.get(code)
                if not total:
                    continue
            if (
                not card
                or not name
                or card["language"] != "en"
                or card["id"] not in entries
                or group["released"]["date"][:4] != day[:4]
                or (
                    group["name"] not in (local, "EX " + local)
                    and (code, local, group["name"]) != ("xy1", "XY", "XY Base Set")
                )
                or normalize(card["name"]).replace("-EX", " EX")
                != normalize(name).replace("-EX", " EX").replace(" STAR", " ☆")
                or card["number"]["printed"].lstrip("0") != number + "/" + total
            ):
                continue
            expansion = SETS.get(code) or SERIES[code] + normalize(local)
            title = day[:4] + " POKEMON " + expansion + " "
            for variant in card["variants"]:
                vid, finish = variant["id"], variant.get("finish")
                if (
                    variant.get("stamp")
                    or variant["role"] not in ("standard", "print_run", "parallel")
                    or vid not in entries[card["id"]][1]
                ):
                    continue
                edition = variant.get("edition")
                prefix = {
                    "first_edition": "1ST EDITION ",
                    "shadowless": "SHADOWLESS ",
                    "unlimited": "UNLIMITED ",
                    None: "",
                }.get(edition)
                if (
                    prefix is None
                    or bool(prefix) != (code in ("base1", "base3", "base5", "neo3", "neo4", "gym2"))
                    or finish not in ("holo", "non_holo", "reverse_holo")
                    or vid
                    != (prefix.lower().replace("1st", "first").replace(" ", "-") + finish.replace("_", "-"))
                ):
                    continue
                skus = [
                    k
                    for k, v in products[ref["set"], card["id"]]
                    if (v["$kind"] == "variant" and v["id"] == vid)
                    or (v["$kind"] == "card" and not (code == "base1" and edition == "unlimited"))
                ]
                if len(skus) > 1 and alias in STANDARD:
                    skus = [k for k in skus if k == STANDARD[alias]]
                if len(skus) != 1 or int(skus[0]) not in entries[card["id"]][1][vid]:
                    continue
                key = "market-trends:v1:" + group["id"] + "/" + card["id"] + "/" + vid
                for tail in descriptions(card, code, finish, alias):
                    lookup = title + prefix + tail, number
                    if lookup in result:
                        raise ValueError("Ambiguous printing " + str(lookup))
                    result[lookup] = (key, skus[0], alias, max(day, group["released"]["date"]))
    return result


# The standard surface of these EXs was confirmed against the photos.
REVIEW_HOLO = {"xy2-13", "xy2-69", "xy1-30", "xy5-55", "xy7-97", "xy7-98", "xy8-63", "xy8-92"}


def descriptions(card, code, finish, alias):
    name = normalize(card["name"]).replace("-EX", " EX")
    if finish == "non_holo":
        return {name}
    if finish == "reverse_holo":
        return {"REVERSE FOIL " + name}
    tails = study["titles"](card, code, "holo")
    if code.startswith(("bw", "xy")) or code == "g1":
        names = {name, name.removesuffix(" EX")}
        # A number unique to the set, with only one possible surface, can
        # disambiguate a short auction name, including the M and EX suffixes.
        if len(card["variants"]) == 1 or alias in REVIEW_HOLO:
            names.add(name.removeprefix("M "))
            names.add(name.removeprefix("PRIMAL ").removesuffix(" EX"))
            names.add(name.removeprefix("M ").removeprefix("PRIMAL ").removesuffix(" EX"))
            if alias in ("bw4-96", "bw7-145", "bw7-146"):
                names.add("KYUREM")
            if alias == "bw9-116":
                names.add("PROF. JUNIPER")
            tails.update(names)
        tails.update("HOLO " + s for s in names)
        if code == "xy2":
            tails.update("HOLO ULTRA RARE " + s for s in names)
            tails.update("EX-HOLO " + s for s in names)
    if code == "neo4" and name.startswith("SHINING "):
        tails.add(name)
    if alias == "base1-8":
        return {"HOLO SHADOWLESS BASE MACHAMP"}
    return tails


def identify(parsed, review, index):
    title, number, track, serial = parsed
    title = title.replace(" HOLOGRAM ", " HOLO ")
    title = re.sub(r" POKEMON GAME (?=NEO DESTINY |EX )", " POKEMON ", title)
    if review.get("edition") == "unlimited":
        title = re.sub(
            r"^(1999 POKEMON GAME|2000 POKEMON (?:GYM CHALLENGE|ROCKET)) ", r"\1 UNLIMITED ", title
        )
    if review.get("set") == "bw1":
        title = title.replace("B&W NOBLE VICTORIES HOLO ", "B&W HOLO ")
    if (
        review.get("issuer") == "BGS"
        and number == "5"
        and title == "2000 POKEMON BASE 2 UNLIMITED HOLO CLEFABLE R"
    ):
        title = "2000 POKEMON BASE 2 HOLO CLEFABLE"
    if review.get("name") == "ALTARIA":
        title = title.replace(" SLTARIA", " ALTARIA")
    if review.get("name") == "TEAM MAGMA'S HOUNDOOM":
        title = title.replace(" AQUA MAGMA'S HOUNDOOM", " AQUA TEAM MAGMA'S HOUNDOOM")
    if review.get("finish") == "holo":
        title = title.replace(
            "REVELATION HOLO REVELATION SHINING GYARADOS", "REVELATION UNLIMITED HOLO SHINING GYARADOS"
        )
        title = title.replace("FLASHFIRE M CHARIZARD EX HOLO", "FLASHFIRE HOLO M CHARIZARD EX")
        title = title.replace("EVOLUTIONS M HOLO CHARIZARD EX", "EVOLUTIONS HOLO M CHARIZARD EX")
        title = title.replace("BREAKPOINT FULL ESPEON", "BREAKPOINT ESPEON")
        title = title.replace("FATES COLLIDE SECRET ALAKAZAM", "FATES COLLIDE ALAKAZAM")
    if review.get("finish") == "reverse-holo":
        title = title.replace("COLLECTION REVISED FOIL ", "COLLECTION REVERSE FOIL ")
        title = title.replace("EVOLUTIONS REVOLUTION FOIL ", "EVOLUTIONS REVERSE FOIL ")
    if review.get("release") == "2013":
        title = title.replace("2012 POKEMON B&W PLASMA STORM ", "2013 POKEMON B&W PLASMA STORM ")
    hit = index.get((title, number))
    if hit:
        if hit[2] in REVIEW_HOLO and review.get("finish") != "holo":
            return None
        if hit[2] in {"base1-8", "xy5-35", "bw9-102", "bw1-115"}:
            return None
    return hit


def load_pages(folder):
    items = []
    for i, (first, last, digest) in enumerate(PAGES, 1):
        data = json.loads(checked(folder / f"history-{i}.json", digest), parse_float=Decimal)
        if (
            data["ok"] is not True
            or data["source"] != "fanatics"
            or data["page"] != 1
            or data["count"] != len(data["items"])
            or data["window"] != {"start": first, "end": last}
            or any(not first <= r["last_sold"][:10] <= last for r in data["items"])
        ):
            raise ValueError("Invalid window")
        items.extend(data["items"])
    if len({r["item_id"] for r in items}) != len(items):
        raise ValueError("Repeated lot")
    return items


def build(folder, review_folder, panel, corpus, dex):
    originals = {x["id"]: x for x in csv.DictReader(io.StringIO(checked(panel, study["STUDY"]).decode()))}
    review = json.loads(checked(review_folder / "review.json", PHOTOS))
    for key, facts in review.items():
        checked(review_folder / (key + ".jpg"), facts["image"])
    lookup = catalog(
        checked(corpus, study["CORPUS"]),
        study["read_dex"](checked(dex, study["DEX"]), extra_sets=SETS.keys() | SERIES.keys()),
        json.loads(checked(ROOT / "lib/trend-index.json", INDEX)),
    )
    observations = []
    for item in load_pages(folder):
        paid = payment(item)
        if not paid:
            continue
        rid = item["item_id"]
        if rid in originals:
            same = originals[rid]
            if (
                same["serial"] != item["authenticity"]["cert_number"]
                or same["soldDate"] != item["raw"]["sold_date_local"]
                or Decimal(same["purchasePrice"]) != item["price_paid"]
            ):
                raise ValueError("Inconsistent study record")
            continue
        facts = review.get(rid, {})
        parsed = label(item, facts)
        hit = parsed and identify(parsed, facts, lookup)
        if hit and hit[-1] <= paid[0]:
            observations.append((hit, parsed[2], parsed[3], *paid))
    repeated = Counter((cert, day) for _, _, cert, day, _ in observations)
    dates = defaultdict(list)
    for (key, sku, alias, _), track, cert, day, cents in observations:
        if repeated[cert, day] == 1:
            dates[key, sku, alias, track, day].append(cents)
    archive = {}
    for (key, sku, alias, track, day), values in sorted(dates.items()):
        row = archive.setdefault(key, dict(sku=sku, alias=alias, tracks={}))
        if sku != row["sku"] or alias != row["alias"]:
            raise ValueError("Inconsistent product")
        row["tracks"].setdefault(track, []).append([day, int(median(values) + 0.5), len(values)])
    return archive


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("folder", "reviews", "study", "corpus", "dex"):
        parser.add_argument(key, type=Path)
    data = build(*vars(parser.parse_args()).values())
    print(
        "{\n"
        + ",\n".join(
            "  " + json.dumps(k) + ":" + json.dumps(r, separators=(",", ":")) for k, r in data.items()
        )
        + "\n}"
    )
