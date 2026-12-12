"""Refresh the attributed CardTrack auction references before a reviewed release."""
import csv
import io
import json
import re
from datetime import date
from functools import lru_cache
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

BASE = "https://cardtrack.com/data/"
OUTPUT = Path(__file__).resolve().parents[1] / "lib/auction-references.json"
# Numbered holo issues with an explicit edition in the source. A blank
# printing in the published table is insufficient to distinguish finishes.
EDITION_HOLOS = {
    "Base": {"3", "4", "5", "10"}, "Fossil": {"5"}, "Jungle": {"11"},
    "Neo Genesis": {"9", "12", "14"}, "Neo Discovery": {"13", "17"},
    "Neo Revelation": {"2", "65"}, "Gym Heroes": {"14"},
}
VENUES = {"Fanatics Collect", "Goldin", "Alt", "Heritage Auctions", "PWCC", "eBay"}


# English retail expansion identifiers. Unmarked rows are accepted only when
# the English catalog independently documents one standard holo printing.
SET_IDS = {
    "Deoxys": "ex8", "Team Rocket Returns": "ex7", "Dragon Frontiers": "ex15",
    "Holon Phantoms": "ex13", "Delta Species": "ex11", "Unseen Forces": "ex10",
    "FireRed & LeafGreen": "ex6", "Plasma Storm": "bw8", "Plasma Freeze": "bw9",
    "Next Destinies": "bw4", "Dragons Exalted": "bw6", "Furious Fists": "xy3",
    "Double Crisis": "dc1", "Majestic Dawn": "dp5", "Great Encounters": "dp4",
    "Legends Awakened": "dp6", "Rising Rivals": "pl2", "Arceus": "pl4",
    "Platinum": "pl1", "Call of Legends": "col1", "Diamond & Pearl": "dp1",
}
# Additional numbered register entries whose original English lots identify
# the printing independently of the rankings, including reverse holos.
RECORD_SETS = {**SET_IDS, "Legendary Collection": "lc", "Aquapolis": "ecard2", "Base Set": "base1"}
RAYQUAZA_REPORT = "https://www.cgccards.com/news/article/15580/rayquaza-gold-star-record/"
RAYQUAZA_LOT = "https://www.fanaticscollect.com/premier/2e2a0268-92b2-11f1-b9c1-0a58a9feac02"


@lru_cache(maxsize=160)
def catalog_card(identifier):
    if catalog_card.cache_info().misses > 160:
        raise ValueError("Catalog cross-check budget exceeded")
    request = Request("https://api.tcgdex.net/v2/en/cards/" + identifier, headers={"User-Agent": "Mica auction identity review"})
    try:
        with urlopen(request, timeout=10) as response:
            content = response.read(150_001)
    except HTTPError as err:
        if err.code == 404:
            return None
        raise
    if len(content) > 150_000:
        raise ValueError("Unexpected catalog response size")
    return json.loads(content)


def name_key(name):
    return re.sub(r" star(?= δ$|$)", " ☆", " ".join(name.casefold().replace("gold star", "☆").replace("★", "☆").split()))


def set_key(name):
    return {"Base": "Base Set"}.get(name, name.removeprefix("EX "))


def matched_card(set_name, card_name, number, set_ids):
    normalized = set_key(set_name)
    if normalized not in set_ids:
        return None
    identifier = set_ids[normalized] + "-" + number.upper()
    card = catalog_card(identifier)
    if (not card or card.get("id") != identifier or card.get("localId", "").upper() != number.upper() or
            set_key(card["set"]["name"]) != normalized or name_key(card_name) != name_key(card["name"])):
        return None
    return card


def single_standard_holo(card):
    if not card or card.get("variants") != dict(firstEdition=False, holo=True, normal=False, reverse=False, wPromo=False):
        return False
    variants = card.get("variants_detailed", [])
    if len(variants) != 1:
        return False
    v = variants[0]
    return (v.get("type") == "holo" and v.get("size") == "standard" and not v.get("stamp")
            and not v.get("foil") and v.get("subtype", "unlimited") == "unlimited"
            and ("languages" not in v or "en" in v["languages"]))


def printing_key(row):
    return (set_key(row["set"]), name_key(row["name"]), row["number"].upper(), row["edition"], row["finish"],
            row.get("grader", "PSA"), row.get("grade", "10"), row.get("qualifier", ""), row.get("language", "en"))


def register_printing(row):
    if row["status"] != "verified" or row["sale_type"] != "auction" or row["venue"] not in VENUES:
        return None
    key = row["cardtrack_id"]
    if not re.fullmatch(r"[a-z0-9]+-[a-zA-Z0-9]+", key):
        return None
    number = key.split("-")[-1].upper()
    grade = {"PSA 10": ("PSA", "10", ""), "CGC Pristine 10": ("CGC", "10", "pristine")}.get(row["grade"])
    if not grade or grade[0] != row["grader"]:
        return None
    source = row["source_url"]
    parsed = urlsplit(source)
    if parsed.scheme != "https" or parsed.netloc != parsed.hostname or parsed.query or parsed.fragment:
        return None
    name = row["card"]
    edition, finish = "unlimited", "holofoil"
    if name.endswith(", reverse holo"):
        name = name.removesuffix(", reverse holo")
        finish = "reverse_holofoil"
    elif name.endswith(", 1st Edition"):
        name = name.removesuffix(", 1st Edition")
        edition = "first_edition"
    elif name.endswith(" " + number):
        name = name.removesuffix(" " + number)
    card = matched_card(row["set"], name, number, RECORD_SETS)
    # The English Legendary Collection has ID base6 in CardTrack and lc in TCGdex.
    dex_id = "lc-" + number if key.startswith("base6-") else key
    if not card or dex_id.casefold() != card["id"].casefold():
        return None
    if source == RAYQUAZA_REPORT and key == "ex8-107" and grade == ("CGC", "10", "pristine") and row["date"] == "2026-08-28" and float(row["price_usd"]) == 1020000:
        source = RAYQUAZA_LOT
    elif parsed.hostname == "comics.ha.com" and parsed.path.startswith("/itm/"):
        if "holo" not in parsed.path or (finish == "reverse_holofoil") != ("reverse-holo" in parsed.path):
            return None
    elif parsed.hostname == "www.fanaticscollect.com" and parsed.path.startswith(("/weekly/", "/premier/")):
        if "holo" not in parsed.path or not single_standard_holo(card):
            return None
    elif key == "base1-4" and edition == "first_edition" and grade[0] == "PSA":
        source = BASE + "record-sales"
    else:
        return None
    return dict(catalogId=card["id"], name=card["name"], set=card["set"]["name"], number=number, finish=finish,
                edition=edition, language="en", grader=grade[0], grade=grade[1], qualifier=grade[2]), source


def dataset(path):
    url = BASE + path
    with urlopen(Request(url, headers={"User-Agent": "Mica auction reference refresh"}), timeout=20) as response:
        content = response.read(1_000_001).decode("utf-8-sig")
    if len(content.encode()) > 1_000_000 or "CC-BY 4.0" not in content[:1000]:
        raise ValueError("Unexpected dataset or missing license")
    return content, csv.DictReader(io.StringIO("\n".join(line for line in content.splitlines() if not line.startswith("#"))))


def valid_date(value):
    return date.fromisoformat(value).isoformat()


def retain_results(current, previous):
    if current["periodEnd"] < previous["periodEnd"]:
        raise ValueError("Refusing to replace a newer auction snapshot")
    indexed = {printing_key(row): row for row in current["contexts"]}
    for old in previous["contexts"]:
        item = indexed.get(printing_key(old))
        if item is None:
            # A card leaving the ranking still has real, dated auction results.
            retained = dict(old)
            if "median" in retained:
                retained.setdefault("periodStart", previous["periodStart"])
                retained.setdefault("periodEnd", previous["periodEnd"])
            current["contexts"].append(retained)
            continue
        if "median" not in item and "median" in old:
            item.update(median=old["median"], sales=old["sales"], periodStart=old.get("periodStart", previous["periodStart"]),
                        periodEnd=old.get("periodEnd", previous["periodEnd"]))
        known = {(r["date"], r["amount"], r["venue"]) for r in item["results"]}
        item["results"].extend(r for r in old["results"] if (r["date"], r["amount"], r["venue"]) not in known)
        item["results"].sort(key=lambda r: r["date"], reverse=True)
    return current


def build():
    metadata, rows = dataset("top-100/data.csv")
    window = re.search(r"sales (\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d)", metadata)
    if not window:
        raise ValueError("Unrecognized sale window")
    contexts = []
    for row in rows:
        link = urlsplit(row["url"])
        number = re.search(r"-([a-z]*[0-9]+[a-z]?)$", link.path, re.I)
        if link.scheme != "https" or link.netloc != "cardtrack.com" or link.query or link.fragment or not number:
            continue
        if row["language"] != "English" or row["grade"] != "PSA 10" or row["last_sale_venue"] not in VENUES:
            continue
        number = number[1].upper()
        identity = {}
        edition, finish = "unlimited", "reverse_holofoil"
        if not row["printing"]:
            card = matched_card(row["set"], row["card"], number, SET_IDS)
            if not single_standard_holo(card):
                continue
            finish = "holofoil"
            identity = dict(catalogId=card["id"], grader="PSA", grade="10", qualifier="", language="en")
        elif row["printing"] != "Reverse Holo":
            if row["printing"] not in {"1st Edition", "Shadowless"} or number not in EDITION_HOLOS.get(row["set"], set()):
                continue
            edition = "first_edition" if row["printing"] == "1st Edition" else "shadowless"
            finish = "holofoil"
        count, amount, median = int(row["sales"]), float(row["last_sale_usd"]), float(row["median_usd"])
        if count < 2 or not (0 < amount < 100_000_000 and 0 < median < 100_000_000):
            raise ValueError("Invalid reference amount or sale count")
        contexts.append(dict(name=row["card"], set={"Base": "Base Set", "Deoxys": "EX Deoxys"}.get(row["set"], row["set"]),
                             number=number, edition=edition, finish=finish, median=median, sales=count, **identity,
                             results=[dict(date=valid_date(row["last_sale_date"]), amount=amount, venue=row["last_sale_venue"], url=row["url"])]))
    _, records = dataset("record-sales/records.csv")
    by_printing = {printing_key(item): item for item in contexts}
    for row in records:
        matched = register_printing(row)
        if not matched:
            continue
        printing, url = matched
        day = row["date"]
        valid_date(day + "-01" if len(day) == 7 else day)
        amount = float(row["price_usd"])
        if not 0 < amount < 100_000_000:
            raise ValueError("Invalid record price")
        item = by_printing.get(printing_key(printing))
        if item is None:
            item = {**printing, "results": []}
            by_printing[printing_key(printing)] = item
            contexts.append(item)
        result = dict(date=day, amount=amount, venue=row["venue"], url=url)
        existing = next((r for r in item["results"] if (r["date"], r["amount"], r["venue"]) == (day, amount, row["venue"])), None)
        if existing:
            existing.update(result)
        else:
            item["results"].append(result)
    if not contexts:
        raise ValueError("No matching printings returned")
    for item in contexts:
        item["results"].sort(key=lambda r: r["date"], reverse=True)
    data = dict(periodStart=window[1], periodEnd=window[2], contexts=contexts)
    if OUTPUT.exists():
        data = retain_results(data, json.loads(OUTPUT.read_text()))
    stage = OUTPUT.with_suffix(".json.tmp")
    stage.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
    stage.replace(OUTPUT)
    print(f"Refreshed {len(contexts)} graded printings")


if __name__ == "__main__":
    build()
