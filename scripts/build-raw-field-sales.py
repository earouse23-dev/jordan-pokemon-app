"""Derive daily EUR history from the 2024 portion of Heck et al., PLOS One.
Run offline on the pin-checked S1 spreadsheet and the reviewed TCGdex archive.
No buyer, location, listing price, projection or unconfirmed order is exported.
"""
import argparse
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import tarfile
import xml.etree.ElementTree as ET
from zipfile import ZipFile

SHEET = "bfdf6bb383e5c2e33a64dd64c359882ad09e340140a1fab7c79da3007bd6e7fd"
DEX = "cc6793546f8cadd9d485dd8a40f35ea179407aed054e7e3b8d996339a9e8003a"
SETS = {"base1", "base2", "base3", "base4", "base5", "neo1", "gym2"}
LANGUAGES = {"German": "de", "Italian": "it", "English": "en"}
CONDITIONS = {"Excellent", "Very Good", "Near Mint or Better"}


def checked(path, digest):
    source = path.read_bytes()
    if hashlib.sha256(source).hexdigest() != digest:
        raise ValueError("Unreviewed source")
    return BytesIO(source)


def sales(path):
    # Read labels, card identity, condition, achieved price and sale date only.
    with ZipFile(checked(path, SHEET)) as book:
        def xml(name):
            return ET.fromstring(book.read("xl/" + name + ".xml"))

        labels = [s.findtext("{*}t") for s in xml("sharedStrings")]
        rows = xml("worksheets/sheet1").findall("{*}sheetData/{*}row")
        if len(rows) != 301:
            raise ValueError("Study size changed")
        for row in rows[1:]:
            record = {}
            for cell in row.findall("{*}c"):
                field = re.sub("[0-9]+", "", cell.get("r"))
                if field not in tuple("ABCDGHIJOPQR"):
                    continue
                value = cell.findtext("{*}v")
                record[field] = labels[int(value)] if cell.get("t") == "s" else value
            if record.get("P") == "Yes":
                yield record


def catalog(path):
    def text(raw, field):
        found = re.search(r"\b" + field + r""":\s*(["'])(.*?)\1\s*(?:,|$)""", raw, re.M)
        return found[2] if found else ""

    groups, cards = {}, {}
    with tarfile.open(fileobj=checked(path, DEX), mode="r|gz") as archive:
        for member in archive:
            parts = member.name.split("/")
            if (not member.isfile() or len(parts) not in (4, 5) or parts[1] != "data"
                    or parts[2] not in {"Base", "Gym", "Neo"} or not parts[-1].endswith(".ts")):
                continue
            raw = archive.extractfile(member).read().decode()
            names = {lang: text(raw, lang) for lang in LANGUAGES.values()}
            if len(parts) == 4:
                code = text(raw, "id")
                if code in SETS:
                    groups[names["en"]] = (code, re.search(r"official:\s*(\d+)", raw)[1], names)
            else:
                variants = raw.partition("variants:")[2]
                surfaces = set(re.findall(r"""\btype:\s*["'](.*?)["']""", variants))
                cards[parts[3], parts[4][:-3]] = names, surfaces
    if {v[0] for v in groups.values()} != SETS:
        raise ValueError("Missing sets")
    return groups, cards


def entry(row, groups, cards):
    # A Japanese gym card uses a Pokédex number, the promo has no printed
    # set fraction and the Machamp stamp is ambiguous. Hold all four rows.
    if (row.get("P") != "Yes" or row.get("H") != "Unlimited edition"
            or row.get("J") != "Correctly printed" or row.get("I") not in CONDITIONS
            or row.get("D") not in LANGUAGES or row.get("C") not in groups or row.get("B") == "8/102"):
        return
    sale = date(1899, 12, 30) + timedelta(days=int(row["Q"]))
    if not date(2024, 5, 28) <= sale <= date(2024, 12, 31) or int(row["O"]) > int(row["Q"]):
        return
    lang = LANGUAGES[row["D"]]
    code, total, titles = groups[row["C"]]
    number = row["B"].split("/")[0]
    if row["B"] != number + "/" + total or not titles[lang]:
        return
    names, finishes = cards[row["C"], number]
    title = row["A"].replace(" female", " ♀")
    surface = {"Holofoil": "holo", "Non-holofoil": "normal"}.get(row["G"])
    if title != names[lang] or surface not in finishes:
        return
    price = Decimal(row["R"]) * 100
    cents = int(price.quantize(Decimal(1), rounding=ROUND_HALF_UP))
    if not 0 < cents < 1000000 or abs(price - cents) > Decimal("0.00001"):
        return
    key = lang + ":" + code + "-" + number
    printing = [names[lang], titles[lang], row["C"], row["B"], surface]
    return key, printing, (sale.isoformat(), cents, row["I"])


def build(sheet, dex):
    groups, cards = catalog(dex)
    by_card = defaultdict(set)
    identities = {}
    for row in sales(sheet):
        match = entry(row, groups, cards)
        if not match:
            continue
        key, identity, result = match
        if identities.setdefault(key, identity) != identity:
            raise ValueError("Conflicting identity")
        by_card[key].add(result)
    if len(by_card) != 94 or sum(map(len, by_card.values())) != 110:
        raise ValueError("Unexpected coverage")
    lines = []
    for key in sorted(by_card):
        values = sorted(by_card[key])
        if len({v[0] for v in values}) != len(values):
            raise ValueError("Ambiguous sale day")
        data = json.dumps([*identities[key], values], ensure_ascii=False, separators=(",", ":"))
        lines.append("  " + json.dumps(key) + ": " + data)
    return "{\n" + ",\n".join(lines) + "\n}\n"


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("sheet", type=Path)
    args.add_argument("dex", type=Path)
    options = args.parse_args()
    print(build(options.sheet, options.dex), end="")
