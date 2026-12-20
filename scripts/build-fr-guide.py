"""Offline import of TCGdex's historical French normal-good guides (EUR).
The archive doesn't establish individual sales. Never put these in a sale feed.
"""
import argparse
import base64
from collections import Counter, defaultdict
from datetime import date
import gzip
import hashlib
import json
from pathlib import Path
import re
from statistics import median
import tarfile


HISTORY = "4e6bc5de0b112f4466a669a8795e53ccd26f81493582f862c59d689f5cfdd4eb"
CARDS = "cc6793546f8cadd9d485dd8a40f35ea179407aed054e7e3b8d996339a9e8003a"
INDEX = Path(__file__).resolve().parents[1] / "lib/cardcorpus-index.json"


def archive(path, expected):
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError("Unreviewed archive")
    with tarfile.open(path, "r|gz") as folder:
        for member in folder:
            if member.isfile():
                yield member.name.split("/")[1:], lambda: folder.extractfile(member).read()


def history(path):
    prices = {}
    for parts, read in archive(path, HISTORY):
        if len(parts) != 3 or parts[0] != "fr" or not parts[2].endswith(".ebay.json"):
            continue
        alias = parts[1] + "-" + parts[2].removesuffix(".ebay.json")
        raw = json.loads(read())["data"]
        if alias in prices:
            raise ValueError("Repeated price file")
        prices[alias] = raw
    return prices


def field(text, key):
    match = re.search(r"^\s*" + key + r""":\s*(["'])(.*?)\1\s*,?\s*$""", text, re.M)
    return match[2] if match else ""


def catalog(path, prices):
    # Read literal fields from the pinned database without executing TypeScript.
    sets, cards = {}, {}
    for parts, read in archive(path, CARDS):
        if parts[0] != "data" or len(parts) not in (3, 4) or not parts[-1].endswith(".ts"):
            continue
        text = read().decode()
        parts[-1] = parts[-1][:-3]
        localized = re.search(r"^\s*name:\s*\{([^}]+)\}", text, re.M)
        name = field(localized[1], "fr") if localized else ""
        if not name:
            continue
        if len(parts) == 3:
            total = re.search(r"cardCount:\s*\{[^}]*?official:\s*([1-9]\d*)", text)
            released = field(text, "releaseDate")
            if total and released:
                sets[tuple(parts[1:])] = field(text, "id"), name, total[1], released
        else:
            slot = parts[-1]
            if (not slot.isdigit() or not int(slot) or field(text, "localId") not in ("", slot)
                    or field(text, "rarity") == "Promo"):
                continue
            block = text.partition("variants:")[2]
            if (sorted(re.findall(r"([A-Za-z]+):", block)) != ["cardmarket", "tcgplayer", "thirdParty", "type"]
                    or field(block, "type") != "holo"):
                continue
            ids = [re.search(label + r":\s*([1-9]\d*)\b", block) for label in ("tcgplayer", "cardmarket")]
            if all(ids):
                cards[tuple(parts[1:])] = name, ids[0][1], ids[1][1]
    result = {}
    for (era, group, slot), (name, sku, market) in cards.items():
        if (era, group) not in sets:
            continue
        code, title, total, released = sets[era, group]
        alias = code + "-" + slot
        if (alias not in prices or "Promo" in title or alias.startswith(("cel25-", "base", "pop", "2013", "2021", "tk-"))
                or any(day < released for group in prices[alias].values() for day in group["history"])):
            continue
        if alias in result:
            raise ValueError("Ambiguous French ID")
        result[alias] = name, title, slot + "/" + total, released, sku, market
    return result


def crosswalk():
    # All three references must select the same catalog product. The English
    # index validates only the shared IDs and number. No foreign price is used.
    ids, products = {}, {}
    for key, value in json.loads(INDEX.read_bytes())["blocks"].items():
        if key.startswith("d.en."):
            ids.update(json.loads(gzip.decompress(base64.b64decode(value))))
        elif key[0] in "tm":
            for sku, row in json.loads(gzip.decompress(base64.b64decode(value))).items():
                if row[2] == "en":
                    products[key[0] + sku] = row

    def agrees(alias, number, sku, market):
        product = products.get("t" + sku)
        if not product or any(products.get(key, [])[:3] != product[:3] for key in ("m" + market, ids.get(alias))):
            return False
        return (re.fullmatch(r"\d+/\d+", product[3]) and
                list(map(int, number.split("/"))) == list(map(int, product[3].split("/"))))
    return agrees


def monthly(records, release):
    bins = defaultdict(list)
    for day, row in records.items():
        if not max("2022-11-01", release) <= day <= "2024-12-31" or date.fromisoformat(day).isoformat() != day:
            continue
        if (any(type(row.get(k)) is not int or row[k] < 1 for k in ("avg", "count", "min", "max"))
                or not row["min"] <= row["avg"] <= row["max"] <= 2 * row["min"]):
            continue
        bins[day[:7]].append(row["avg"])
    result = []
    for month, values in sorted(bins.items()):
        center = median(values)
        close = sum(center * 5 <= v * 7 and v * 5 <= center * 7 for v in values)
        if close >= 3 and 4 * close >= 3 * len(values):
            result.append([month, int(center + .5), len(values)])
    # Hold out whole series with possible unit or identity shifts. Keep
    # every qualifying month of an accepted series, even across long gaps.
    if not result or not result[-1][0].startswith("2024-") or result[0][0] > result[-1][0].replace("2024-", "2023-"):
        return []
    amounts = [row[1] for row in result]
    return result if max(amounts) * 2 <= min(amounts) * 5 else []


def build(history_path, cards_path):
    prices = history(history_path)
    candidates = catalog(cards_path, prices)
    agrees = crosswalk()
    skus = Counter(row[4] for row in candidates.values())
    markets = Counter(row[5] for row in candidates.values())
    guides = {}
    for alias, (name, title, number, released, sku, market) in candidates.items():
        if skus[sku] != 1 or markets[market] != 1 or not agrees(alias, number, sku, market):
            continue
        months = monthly(prices[alias].get("normal-good", {}).get("history", {}), released)
        if months:
            guides[alias] = [name, title, number, released, sku, market, months]
    return guides


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("history", type=Path)
    parser.add_argument("cards", type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.history, args.cards), sort_keys=True, ensure_ascii=False, separators=(",", ":")))
