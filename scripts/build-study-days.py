"""Build chart-only UTC medians from the pinned historical study.

Offline. Reads the three reviewed files without unpacking them. Only derived
dates, medians, sample counts and public printing keys leave this process.
See docs/MICA_HISTORY_DEPTH.md for the provenance, versions and scope.
"""
import argparse
from collections import Counter, defaultdict
import csv
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import io
import json
from pathlib import Path
import re
from statistics import median
import tarfile
from zipfile import ZipFile
from zoneinfo import ZoneInfo

STUDY = "16f809807d09c84f32e8e751374c822f716e9d7423d3c073e2711209a5451b02"
CORPUS = "9c4500638d9a91ca84cb605ec204643f01391ec5df8a747c45103729ab1abc39"
DEX = "cc6793546f8cadd9d485dd8a40f35ea179407aed054e7e3b8d996339a9e8003a"
SNAPSHOT = "cardcorpus-dataset-2026-12-16/v1/"
PACIFIC = ZoneInfo("America/Los_Angeles")

# The label, when supplied, must agree with the numerical grade. Do not
# normalize certifications, special labels or qualifiers into ordinary grades.
GRADES = {
    "1": ("PR",), "2": ("GD",), "3": ("VG",), "4": ("VGEX",), "5": ("EX",),
    "5.5": ("EX+",), "6": ("EXMT", "EXNM"), "6.5": ("EXMT+", "EXNM+"),
    "7": ("NRMT",), "7.5": ("NRMT+",), "8": ("NM-MT", "NMMT"), "8.5": ("NM-MT+",),
    "9": ("MINT", "MT"), "10": ("GEM MINT", "GEM MT", "GEM"),
}
SETS = {
    "base1": (1999, r"GAME(?: BASE(?: SET)?)?"),
    "base2": (1999, r"(?:GAME )?JUNGLE"),
    "neo1": (2000, "NEO GENESIS"),
    "ecard3": (2003, "SKYRIDGE"),
    "ex1": (2003, r"EX RUBY (?:& |AND )?SAPPHIRE"),
    "ex8": (2005, r"EX DEOXYS"),
    "ex9": (2005, "EX EMERALD"),
    "ex13": (2006, "EX HOLON PHANTOMS"),
    "ex15": (2006, "EX DRAGON FRONTIERS"),
    "dp1": (2007, r"DIAMOND (?:& )?PEARL"),
    "dp2": (2007, r"(?:(?:DIAMOND (?:& )?PEARL|D & P) )?MYSTERIOUS TREASURES"),
    "dp3": (2007, r"(?:DIAMOND (?:& )?PEARL )?SECRET WONDERS"),
    "dp4": (2008, r"(?:DIAMOND (?:& )?PEARL )?GREAT ENCOUNTERS"),
    "dp5": (2008, r"(?:DIAMOND (?:& )?PEARL )?MAJESTIC DAWN"),
    "dp6": (2008, r"(?:DIAMOND (?:& )?PEARL )?LEGENDS AWAKENED"),
    "dp7": (2008, r"(?:DIAMOND (?:& )?PEARL )?STORMFRONT"),
    "pl1": (2009, "PLATINUM"),
    "pl2": (2009, r"(?:PLATINUM )?RISING RIVALS"),
    "pl3": (2009, r"(?:PLATINUM )?SUPREME VICTORS"),
    "pl4": (2009, r"(?:PLATINUM )?ARCEUS"),
}
PRINT_RUNS = {"first-edition-holo": "first_edition", "shadowless-holo": "shadowless",
              "unlimited-holo": "unlimited"}


def checked(path, digest):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Unreviewed input " + path.name)
    return data


def normalize(value):
    return " ".join(value.upper().replace("É", "E").replace("’", "'").split())


def grade_details(row):
    # Older auction exports have blank grade columns. Require agreement between
    # the title, the numeric grade and both service fields in the same row.
    title = normalize(row["title"]).removesuffix(" (PWCC)")
    # Two Skyridge entries give the full H-series denominator. No other
    # numbered subset or denominator can be stripped this way.
    title = re.sub(r"^(2003 POKEMON SKYRIDGE HOLO [A-Z]+ #H[0-9]{1,2})/H32 ", r"\1 ", title)
    title = title.replace(" LV X#", " LV X #")
    match = re.fullmatch(r"(.+?) #(H?[0-9]{1,3}) (PSA|BGS|CGC) (10|[1-9](?:\.5)?)(?: (.+))?", title)
    if not match:
        return None
    description, number, issuer, grade, label = match.groups()
    if (issuer != row["gradingService"] or issuer != row["grader"] or row["grade_num"] != str(float(grade))
            or row["grade"] not in ("", row["grade_num"]) or grade not in GRADES
            or (issuer != "PSA" and grade == "10") or (label and label not in GRADES[grade])):
        return None
    return description, number, issuer + " " + grade


def paid_day(row):
    # Monthly auctions before the format change, plus paid 2021 fixed-price
    # sales with an explicit second grade field. Never use asking prices,
    # offers or weekly results. The serial is a consistency check only.
    if row["auctionType"] == "MONTHLY":
        if (not re.fullmatch(r"MONTHLY[1-9][0-9]{5,6}", row["id"])
                or row["category"] not in ("Non-Sport", "Collectible Card Games")
                or not "2014-07" <= row["soldDate"] < "2021-08"):
            return None
    elif row["auctionType"] == "FIXED":
        if (not re.fullmatch(r"FIXED[1-9][0-9]{4,5}", row["id"])
                or row["category"] != "Collectible Card Games"
                or not row["grade"] or row["grade"] != row["grade_num"]
                or not "2021-02" <= row["soldDate"] < "2022-01"):
            return None
    else:
        return None
    if (row["paymentStatus"] != "PAID"
            or any(row[k] != "False" for k in ("is_jp", "is_other_lang", "is_promo"))
            or not re.fullmatch(r"[1-9][0-9]{6,9}", row["serial"]) or row["cert_num"] != row["serial"] + ".0"
            or not re.fullmatch(r"[1-9][0-9]{0,5}\.[0-9]{2}", row["purchasePrice"])):
        return None
    amount = Decimal(row["purchasePrice"])
    if not re.fullmatch(r"\d+(?:\.\d+)?", row["price_usd"]) or amount != Decimal(row["price_usd"]) or amount > 100000:
        return None
    stamp = row["soldDate"]
    if not re.fullmatch(r"20[12]\d-\d\d-\d\dT\d\d:\d\d:\d\d\.000 P[DS]T", stamp):
        return None
    try:
        local = datetime.fromisoformat(stamp.split(".")[0]).replace(tzinfo=PACIFIC)
    except ValueError:
        return None
    utc = local.astimezone(timezone.utc)
    if (local.tzname() != stamp[-3:] or utc.astimezone(PACIFIC) != local
            or local.strftime("%Y-%m-%d %H:%M:%S") != row["sold_dt"] or row["sold_yr_int"] != str(local.year)):
        return None
    return utc.date().isoformat(), int(amount * 100)


def number_of(num):
    return "H" + num[1:].zfill(2) if re.fullmatch(r"H[1-9]", num) else num


def titles(card, code, variant):
    name = normalize(card["name"]).removesuffix(" Δ")
    if variant == "reverse-holo":
        return {"REVERSE FOIL " + name, "REVERSE HOLO " + name}
    if name.endswith(" ☆") and card["rarity"] == "Gold Star":
        base = name.removesuffix(" ☆")
        return {"HOLO " + base, "GOLD STAR HOLO " + base, "HOLO GOLD STAR " + base, "HOLO " + base + " GOLD STAR"}
    if name.endswith(" LV.X"):
        short = name.removesuffix(" LV.X")
        if code == "pl2":
            short = short.removesuffix(" E4") + " 4" if short.endswith(" E4") else short
        return {prefix + pattern for tag in ("LV.X", "LV. X", "LV X")
                for pattern in (short + " " + tag, tag + " " + short)
                for prefix in ("HOLO ", "")}
    options = {"HOLO " + name}
    if name.endswith(" EX"):
        options.add("HOLO " + name.removesuffix(" EX"))
    if code == "ecard3" and card["number"]["short"] in ("145", "146", "147", "148", "149", "150"):
        options.add("HOLO CRYSTAL " + name)
    return options


def read_dex(data):
    # Read just the English set facts, card name and finish. Never execute
    # downloaded code, follow symlinks or extract archive members to disk.
    folders, cards = {}, {}

    def text(raw, field):
        found = re.search(r"\b" + field + r""":\s*(["'])(.*?)\1\s*(?:,|$)""", raw, re.M)
        return found[2] if found else ""

    with tarfile.open(fileobj=io.BytesIO(data), mode="r|gz") as archive:
        for member in archive:
            parts = member.name.split("/")
            if (not member.isfile() or len(parts) not in (4, 5) or parts[1] != "data"
                    or parts[2] not in ("Base", "Neo", "EX", "E-Card", "Diamond & Pearl", "Platinum")
                    or not parts[-1].endswith(".ts")):
                continue
            raw = archive.extractfile(member).read().decode()
            if len(parts) == 4:
                code = text(raw, "id")
                if code in SETS:
                    total = re.search(r"official:\s*(\d+)", raw)[1]
                    folders[parts[2], parts[3][:-3]] = code, text(raw, "en"), total, text(raw, "releaseDate")
                continue
            variants = raw.partition("variants:")[2]
            surfaces = re.findall(r"""\btype:\s*["'](holo|reverse|normal)["']""", variants)
            cards[parts[2], parts[3], parts[4][:-3]] = text(raw, "en"), surfaces
    if len(folders) != len(SETS):
        raise ValueError("Missing catalog sets")
    return {folders[a, b][0] + "-" + number: (*folders[a, b][1:], *card)
            for (a, b, number), card in cards.items() if (a, b) in folders}


def printing_id(code, variant):
    key = variant["id"]
    if variant.get("stamp"):
        return None
    if code in ("base1", "base2", "neo1"):
        if (key in PRINT_RUNS and variant["role"] in ("standard", "print_run")
                and variant.get("edition") == PRINT_RUNS[key] and variant["finish"] == "holo"):
            return key
        return None
    if variant.get("edition") or variant.get("printRun") not in (None, "unlimited"):
        return None
    if (key == "holo" and variant["role"] == "standard" and variant["finish"] == "holo"
            or key == "reverse-holo" and variant["role"] == "parallel" and variant["finish"] == "reverse_holo"):
        return key
    return None


def catalog(corpus, dex):
    result = {}
    with ZipFile(io.BytesIO(corpus)) as archive:
        def read(filename):
            return json.loads(archive.read(SNAPSHOT + filename + ".json"))

        ids = read("ids/tcgdex")["cards"]["en"]
        products = defaultdict(list)
        for sku, item in read("ids/tcgplayer")["cards"].items():
            products[item["set"], item.get("card", item["id"])].append((sku, item))
        sets = {}
        for alias, ref in ids.items():
            if alias not in dex or ref["$kind"] != "card":
                continue
            code, number = alias.split("-", 1)
            year = str(SETS[code][0])
            if ref["set"] not in sets:
                sets[ref["set"]] = read("sets/" + ref["set"])
            group = sets[ref["set"]]
            card = next((c for c in group["cards"] if c["id"] == ref["id"]), None)
            local, total, release, name, surfaces = dex[alias]
            if (not card or not name or group["id"] != ref["set"] or card["language"] != "en"
                    or number_of(card["number"]["short"].upper()) != number
                    or not group["released"]["date"].startswith(year) or not release.startswith(year)
                    or group["name"] not in (local, "EX " + local)
                    or card["name"] not in (name, name + " LV.X")):
                continue
            # TCGdex gives Skyridge H01 the set denominator 144. The printed
            # holo subset reads H1/H32. Only the reviewed H-series has both.
            printed = card["number"]["printed"].split("/")
            if len(printed) != 2 or number_of(printed[0].upper()) != number:
                continue
            if (printed[1] != total and not
                    (code == "ecard3" and number.startswith("H") and printed[1] == "H32" and total == "144")):
                continue
            for variant in card["variants"]:
                finish = printing_id(code, variant)
                if not finish or ("reverse" if finish == "reverse-holo" else "holo") not in surfaces:
                    continue
                skus = [sku for sku, item in products[ref["set"], ref["id"]]
                        if (item["$kind"] == "variant" and item["id"] == finish)
                        or (item["$kind"] == "card" and not (code == "base1" and finish == "unlimited-holo"))]
                if len(skus) != 1:
                    continue
                key = code, number, finish
                if key in result:
                    raise ValueError("Ambiguous printing")
                result[key] = dict(alias=alias, set=local, name=name, title=card["name"],
                                   total=total, year=int(year), sku=skus[0], variant=finish,
                                   spellings=titles(card, code, finish))
    return result


def identify(row, description, number, catalog):
    # Accept exact alternate word orders from the same auction catalog.
    # Keep every printing marker and still check year, set, name and number.
    description = (description.replace("GOLD STAR EX DEOXYS ", "EX DEOXYS GOLD STAR ")
                   .replace("POKEMON CARD EX DRAGON FRONTIERS ", "POKEMON EX DRAGON FRONTIERS ")
                   .replace("GAME SHADOWLESS BASE SET ", "GAME BASE SET SHADOWLESS ")
                   .replace("SUPREME VICTORS LV. X HOLO ", "SUPREME VICTORS HOLO LV. X "))
    for code, (year, expansion) in SETS.items():
        if row["year"] != str(year) + ".0":
            continue
        match = re.fullmatch(str(year) + " POKEMON " + expansion + r" (.+)", description)
        if not match:
            continue
        tail = match[1]
        finish = "holo"
        if code in ("base1", "base2", "neo1"):
            mark = re.fullmatch(r"(1ST (?:EDITION|ED\.?)|SHADOWLESS|UNLIMITED) (.+)", tail)
            if not mark:
                continue
            finish = "first-edition-holo" if mark[1].startswith("1ST") else mark[1].lower() + "-holo"
            tail = mark[2]
            if code == "base1" and finish == "first-edition-holo":
                tail = tail.removeprefix("BASE SET SHADOWLESS ").removeprefix("SHADOWLESS ")
        elif tail.startswith(("REVERSE FOIL ", "REVERSE HOLO ")):
            finish = "reverse-holo"
        card = catalog.get((code, number_of(number), finish))
        if card and tail in card["spellings"]:
            return card
    return None


def summarize(rows, catalog):
    unique = Counter(row["id"] for row in rows)
    seen = set()
    results, targets = defaultdict(list), {}
    for row in rows:
        paid = paid_day(row)
        grade = grade_details(row) if paid and unique[row["id"]] == 1 else None
        if not grade:
            continue
        description, number, track = grade
        card = identify(row, description, number, catalog)
        if not card:
            continue
        day, amount = paid
        if (row["serial"], day) in seen:
            raise ValueError("Repeated certificate on the same day")
        seen.add((row["serial"], day))
        key = card["alias"].lower(), card["variant"]
        targets[key] = card
        results[key, track, day].append(amount)
    output = {}
    for (key, track, day), cents in sorted(results.items()):
        card = targets[key]
        alias, finish = key
        fields = {k: card[k] for k in ("set", "name", "year", "total", "sku")}
        if card["name"] != card["title"]:
            fields["title"] = card["title"]
        record = output.setdefault(alias, {}).setdefault(finish, {**fields, "days": {}})
        # An even sample can place a median half-way between two cents.
        record["days"].setdefault(track, []).append([day, int(median(cents) + 0.5), len(cents)])
    return output


def build(study, corpus, dex):
    rows = list(csv.DictReader(io.StringIO(checked(study, STUDY).decode())))
    if len(rows) != 10187:
        raise ValueError("Incomplete study")
    data = summarize(rows, catalog(checked(corpus, CORPUS), read_dex(checked(dex, DEX))))
    if not data:
        raise ValueError("No exact matches")
    return "{\n" + ",\n".join("  " + json.dumps(key) + ":" + json.dumps(card, ensure_ascii=False,
                              separators=(",", ":"), sort_keys=True) for key, card in data.items()) + "\n}\n"


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    for filename in ("study", "corpus", "dex"):
        args.add_argument(filename, type=Path)
    options = args.parse_args()
    print(build(options.study, options.corpus, options.dex), end="")
