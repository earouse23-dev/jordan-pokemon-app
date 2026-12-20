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


def grade_details(row, *, extended=False, unnumbered=False):
    # Older auction exports have blank grade columns. Require agreement between
    # the title, the numeric grade and both service fields in the same row.
    title = normalize(row["title"]).removesuffix(" (PWCC)")
    # Two Skyridge entries give the full H-series denominator. No other
    # numbered subset or denominator can be stripped this way.
    title = re.sub(r"^(2003 POKEMON SKYRIDGE HOLO [A-Z]+ #H[0-9]{1,2})/H32 ", r"\1 ", title)
    title = title.replace(" LV X#", " LV X #")
    match = re.fullmatch(r"(.+?) #((?:H|DP|SWSH)?[0-9]{1,3}) (PSA|BGS|CGC|SGC) (10|[1-9](?:\.5)?)(?: (.+))?", title)
    if not match and extended and unnumbered:
        # Only this exact format can omit the number. Validate all other
        # fields normally. Require the entire LV.X title in a unique set slot.
        match = re.fullmatch(r"(200[78] POKEMON DIAMOND (?:& )?PEARL .+ HOLO (?:LV\.X [A-Z]+|[A-Z]+ LV\.X))() (PSA) (10|[1-9])(?: (.+))?", title)
    if not match:
        return None
    description, number, issuer, grade, label = match.groups()
    if (issuer != row["gradingService"] or issuer != row["grader"] or row["grade_num"] != str(float(grade))
            or row["grade"] not in ("", row["grade_num"])
            or (not extended and (issuer == "SGC" or number.startswith(("DP", "SWSH"))))):
        return None
    if extended and grade == "10" and issuer in ("CGC", "BGS"):
        if issuer == "BGS" and label == "BLACK LABEL":
            return description, number, "BGS Black Label 10"
        if issuer == "CGC" and label == "PRISTINE":
            return description, number, "CGC Pristine 10"
        if issuer == "CGC" and label in ("GEM MINT", "GEM") and row["soldDate"] >= "2023-08":
            return description, number, "CGC 10"
        return None
    spellings = GRADES.get(grade)
    if extended and issuer == "BGS" and grade == "9.5":
        spellings = ("GEM", "GEM MINT")
    if not spellings or (issuer != "PSA" and grade == "10") or (label and label not in spellings):
        return None
    return description, number, issuer + " " + grade


def paid_day(row, *, limit_language=True):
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
            or (limit_language and any(row[k] != "False" for k in ("is_jp", "is_other_lang", "is_promo")))
            or not re.fullmatch(r"[1-9][0-9]{6,9}", row["serial"]) or row["cert_num"] != row["serial"] + ".0"):
        return None
    return price_and_day(row)


def price_and_day(row):
    if not re.fullmatch(r"[1-9][0-9]{0,5}\.[0-9]{2}", row["purchasePrice"]):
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


def read_dex(data, *, extended=False, extra_sets=()):
    # Read just the English set facts, card name and finish. Never execute
    # downloaded code, follow symlinks or extract archive members to disk.
    folders, cards = {}, {}
    series = {"Base", "Neo", "EX", "E-Card", "Diamond & Pearl", "Platinum"}
    codes = set(SETS)
    if extra_sets:
        codes.update(extra_sets)
        series.update(("Black & White", "XY", "Gym", "Legendary Collection"))
    if extended:
        series.add("Sword & Shield")
        codes.update(("dpp", "cel25cc", "swshp"))

    def text(raw, field):
        found = re.search(r"\b" + field + r""":\s*(["'])(.*?)\1\s*(?:,|$)""", raw, re.M)
        return found[2] if found else ""

    with tarfile.open(fileobj=io.BytesIO(data), mode="r|gz") as archive:
        for member in archive:
            parts = member.name.split("/")
            if (not member.isfile() or len(parts) not in (4, 5) or parts[1] != "data"
                    or parts[2] not in series
                    or not parts[-1].endswith(".ts")):
                continue
            raw = archive.extractfile(member).read().decode()
            if len(parts) == 4:
                code = text(raw, "id")
                if code in codes:
                    total = re.search(r"official:\s*(\d+)", raw)[1]
                    folders[parts[2], parts[3][:-3]] = code, text(raw, "en"), total, text(raw, "releaseDate")
                continue
            variants = raw.partition("variants:")[2]
            surfaces = re.findall(r"""\btype:\s*["'](holo|reverse|normal)["']""", variants)
            # Dragon Frontiers marks its parallel as a second copy
            # with the expansion logo. This check is limited to that set.
            if (extended and parts[2:4] == ["EX", "Dragon Frontiers"]
                    and surfaces in (["normal", "normal"], ["holo", "holo"])
                    and variants.count('stamp: ["set-logo"]') == 1):
                surfaces.append("reverse")
            cards[parts[2], parts[3], parts[4][:-3]] = text(raw, "en"), surfaces
    if len(folders) != len(codes):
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


def catalog(corpus, dex, *, parallels=False):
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
            if alias not in dex or ref["$kind"] != "card" or alias.split("-", 1)[0] not in SETS:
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
                # Older EX sets give the parallel foil a unique serial code.
                # Only one unstamped reverse finish may occupy this slot.
                if (parallels and code in ("ex1", "ex8") and not variant.get("stamp")
                        and variant.get("finish") == "reverse_holo" and variant["role"] == "parallel"
                        and variant["id"].startswith("reverse-holo-")
                        and sum(v.get("finish") == "reverse_holo" for v in card["variants"]) == 1):
                    finish = "reverse-holo"
                if not finish or ("reverse" if finish == "reverse-holo" else "holo") not in surfaces:
                    continue
                skus = [sku for sku, item in products[ref["set"], ref["id"]]
                        if (item["$kind"] == "variant" and item["id"] == finish)
                        or (item["$kind"] == "card" and not (code == "base1" and finish == "unlimited-holo"))]
                # The two shadowless Base Set Mewtwo editions share the TCGdex
                # SKU. The listing must still explicitly say 1st Edition and
                # the catalog must have this precise print run. Rayquaza's
                # other two SKUs belong to the Cosmos and Gym printings.
                if parallels and alias == "base1-10" and finish == "first-edition-holo":
                    skus = [sku for sku, item in products[ref["set"], ref["id"]]
                            if sku == "107005" and item["id"] == "shadowless-holo"]
                if parallels and alias == "ex8-22" and finish == "reverse-holo":
                    skus = [sku for sku in skus if sku == "88625"]
                if len(skus) != 1:
                    continue
                key = code, number, finish
                if key in result:
                    raise ValueError("Ambiguous printing")
                result[key] = dict(alias=alias, set=local, name=name, title=card["name"],
                                   total=total, year=int(year), sku=skus[0], variant=finish,
                                   spellings=titles(card, code, finish))
                if (parallels and code in ("dp2", "dp3", "dp4", "dp6") and finish == "holo"
                        and card["name"].endswith(" LV.X") and len(card["variants"]) == 1
                        and sum(c["name"] == card["name"] for c in group["cards"]) == 1):
                    result[key]["unique_level"] = True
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


# For these Japanese products, CC maps the same numbered printing to a
# unique TCGplayer product and Cardmarket product. Many have no TCGdex
# card ID. No use of the number alone, or of English sets, to resolve them.
JAPANESE_SETS = {
    "intense-fight-in-the-destroyed-sky": ("DP6", "STORMFRONT"),
    "galactic-s-conquest": ("Pt1", "GALACTIC'S CONQUEST"),
    "bonds-to-the-end-of-time": ("Pt2", r"BONDS TO THE END(?: (?:OF )?TIME)?"),
    "beat-of-the-frontier": ("Pt3", "BEAT OF (?:THE )?FRONTIER"),
    "advent-of-arceus": ("Pt4", "ADVENT OF ARCEUS"),
    "infernape-vs-gallade-sp-deck-kit-gallade": ("", "GALLADE HALF DECK"),
    "infernape-vs-gallade-sp-deck-kit-infernape": ("", "INFERNAPE HALF DECK"),
    "garchomp-vs-charizard-sp-deck-kit-charizard": ("", "HALF DECK"),
    "garchomp-vs-charizard-sp-deck-kit-garchomp": ("", "HALF DECK"),
    "arceus-lv-x-deck-grass-fire": ("", r"(?:ARCEUS (?:LV.X )?(?:DECK:? )?|LV.X (?:DECK )?)?GRASS (?:& )?FIRE"),
    "arceus-lv-x-deck-lightning-psychic": ("", r"(?:ARCEUS (?:LV.X )?(?:DECK:? )?|LV.X (?:DECK )?)?LIGHTNING (?:& )?PSYCHIC"),
    **{name + "-lv-x-collection-pack": (code, name.upper() + " LV.X (?:COLLECTION(?: PACK)?|PACK)")
       for name, code in (("mewtwo", "PtM"), ("shaymin", "PtS"), ("regigigas", "PtR"))},
}


# PWCC omits DP-P/DPt-P after the number. The approved release name,
# individual release year, holographic title, number and two one-to-one
# product links must all agree. No fallback to the similarly named sets.
JAPANESE_PROMOS = {
    # printed number: release year, product, card title, allowed title prefixes
    "004/DP-P": (2006, "613355", "Lucario", ("PROMO",)),
    "058/DP-P": (2007, "613347", "Garchomp", ("PROMO SL/SD OFFICIAL BOOK", "DP PROMO SL/SD OFFICIAL BOOK")),
    "071/DP-P": (2007, "613352", "Infernape", ("PROMO WINTER CHALLENGE",)),
    "075/DP-P": (2007, "613372", "Porygon-Z", ("PROMO MP/DD OFFICIAL VISUAL",)),
    "076/DP-P": (2008, "613328", "Torterra", ("PROMO SECRET OF THE LAKES", "DP PROMO SECRET OF THE LAKES",
                                               "PROMO DP SECRET OF THE LAKES")),
    "078/DP-P": (2008, "613344", "Empoleon", ("PROMO SHINING DARKNESS", "DP PROMO SHINING DARKNESS")),
    "092/DP-P": (2008, "613351", "Heatran", ("PROMO OFFICIAL VISUAL",)),
    "105/DP-P": (2008, "613364", "Palkia", ("PROMO SPECIAL PACK", "SPECIAL PACK PROMO")),
    "107/DP-P": (2008, "613338", "Dialga", ("PROMO CM/TA SPECIAL PACK", "PROMO CM TA SPECIAL PACK",
                                             "DP PROMO CM/TA SPECIAL PACK", "PROMO SPECIAL PACK")),
    "123/DP-P": (2008, "613339", "Drapion", ("DP PROMO INTENSE FIGHT",)),
    "127/DP-P": (2008, "613327", "Snorlax", ("PROMO DOMINO'S PIZZA", "DOMINO'S PIZZA PROMO")),
    "011/DPt-P": (2009, "613232", "Mismagius GL", ("PROMO SPECIAL PACK", "PROMO SPECIAL")),
    "043/DPt-P": (2009, "613236", "Pikachu M", ("PLATINUM MOVIE PROMO", "PLATINUM PROMO MOVIE",
                                                "PROMO ADVENT OF ARCEUS")),
    "017/025": (2021, "594635", "Luxray GL", ("25TH ANNIVERSARY PROMO", "SWSH 25TH ANNIVERSARY PROMO")),
    "018/025": (2021, "594634", "Garchomp C", ("25TH ANNIVERSARY PROMO", "25TH ANNIVERSARY PROMO ED.",
                                                "PCP 25TH ANNIVERSARY PROMO", "PROMO CARD PACK 25TH")),
}


def additional_catalog(corpus, dex):
    with ZipFile(io.BytesIO(corpus)) as archive:
        def read(name):
            return json.loads(archive.read(SNAPSHOT + name + ".json"))

        products = defaultdict(list)
        for source in ("tcgplayer", "cardmarket"):
            for sku, item in read("ids/" + source)["cards"].items():
                if item["$kind"] == "card":
                    products[source, item["set"], item["id"]].append(sku)

        def unique_sku(group, card):
            items = [products[s, group["id"], card["id"]] for s in ("tcgplayer", "cardmarket")]
            return items[0][0] if all(len(ids) == 1 for ids in items) else None

        result = {}
        for pack, (code, pattern) in JAPANESE_SETS.items():
            group = read("sets/japanese/" + pack)
            assert group["id"] == "japanese/" + pack and group["language"] == "ja"
            for card in group["cards"]:
                number = card["number"]["short"]
                sku = unique_sku(group, card)
                # The two 2008 SP half decks have no Cardmarket key.
                # Require the specific deck, full set number, title, and
                # TCGplayer's unique 1st Edition SKU for that deck.
                if pack.startswith("infernape-vs-gallade-sp-deck-kit-"):
                    name, expected, product = {
                        "GALLADE HALF DECK": ("Gallade E4 LV.X", "009/018", "608769"),
                        "INFERNAPE HALF DECK": ("Infernape E4 LV.X", "004/018", "608777"),
                    }[pattern]
                    if (card.get("englishName") != name or card["number"].get("printed") != expected
                            or products["tcgplayer", group["id"], card["id"]] != [product]):
                        continue
                    offer = read("marketplaces/" + group["id"])["cards"][card["id"]]["variants"]
                    if offer.get("first-edition-holo", {}).get("tcgplayer") != {
                            "product": int(product), "subtype": "1st-edition"}:
                        raise ValueError("Conflicting half deck")
                    sku = product
                if (not sku or card["language"] != "ja" or not card.get("englishName")
                        or not re.fullmatch(r"\d{3}", number)
                        or card["number"]["printed"] != number + "/" + str(group["printedTotal"]).zfill(3)
                        or card["released"]["date"] != group["released"]["date"]):
                    continue
                single = pack.endswith("-collection-pack")
                target = "holo" if single else "first-edition-holo"
                if single and len(card["variants"]) != 1:
                    continue
                if not any(v["id"] == target and v.get("finish") == "holo" and not v.get("stamp")
                           and v.get("edition") == (None if single else "first_edition") for v in card["variants"]):
                    continue
                # Distinct deck names and printed numbers remain mandatory.
                if pattern == "HALF DECK" and card["englishName"] not in ("Charizard G LV.X", "Garchomp C LV.X"):
                    continue
                name = normalize(card["englishName"]).replace(" E4 LV.X", " 4 LV.X")
                spellings = {"HOLO " + name} | ({name} if name.endswith(" LV.X") else set())
                if pattern == "GALLADE HALF DECK":
                    spellings.add("HOLO GALLADE LV.X")
                result[pack, str(int(number))] = dict(
                    alias="ja:" + sku, sku=sku, variant=target, name=card["name"], title=card["englishName"],
                    set=group["name"], englishSet=group["englishName"], year=int(card["released"]["date"][:4]),
                    printed=card["number"]["printed"], catalogId=code + "-" + number if code else "",
                    spellings=spellings)

        for pack, suffix in (("diamond-pearl-promos", "DP-P"), ("platinum-promos", "DPt-P"),
                             ("promo-card-pack-25th-anniversary-edition", "025")):
            group = read("sets/japanese/" + pack)
            for card in group["cards"]:
                printed = card.get("number", {}).get("printed", "")
                if not printed.endswith("/" + suffix) or printed not in JAPANESE_PROMOS:
                    continue
                year, sku, species, prefixes = JAPANESE_PROMOS[printed]
                title = species + " LV.X"
                stamped = suffix == "025"
                # The set-level year in the corpus for Mismagius precedes its
                # January 2009 special pack. Only accept the actual release.
                expected = 2008 if printed == "011/DPt-P" else year
                if (group["id"] != "japanese/" + pack or card["language"] != "ja"
                        or unique_sku(group, card) != sku or card["englishName"] != title
                        or int(card["released"]["date"][:4]) != expected
                        or [v["id"] for v in card["variants"]] != ["holo-25th-anniversary-stamp" if stamped else "plain"]):
                    raise ValueError("Conflicting Japanese promo " + printed)
                spellings = {prefix + " HOLO " + normalize(title) for prefix in prefixes}
                if printed == "043/DPt-P":
                    spellings.update({"PROMO ADVENT OF ARCEUS HOLO " + label + " LV.X"
                                      for label in ("PIKACHU", "M PIKACHU")})
                key = ("ja-promo", year, str(int(printed.split("/")[0])))
                if key in result:
                    raise ValueError("Ambiguous Japanese promo")
                result[key] = dict(alias="ja:" + sku, sku=sku, variant="holo", promo=True,
                                   name=card["name"], title=title, set=group["name"], englishSet=group["englishName"],
                                   year=year, printed=printed, spellings=spellings)

        aliases = read("ids/tcgdex")["cards"]["en"]
        groups = {}
        for alias, ref in aliases.items():
            if not (alias.startswith("dpp-DP") or alias in ("cel25cc-CC017", "cel25cc-CC018", "swshp-SWSH135")):
                continue
            if ref["set"] not in groups:
                groups[ref["set"]] = read("sets/" + ref["set"])
            group = groups[ref["set"]]
            card = next(c for c in group["cards"] if c["id"] == ref["id"])
            sku = unique_sku(group, card)
            if not sku or not card["name"].endswith(" LV.X") or len(card["variants"]) != 1:
                continue
            local, total, _, name, finishes = dex[alias]
            variant = card["variants"][0]
            code, number = alias.split("-")
            classic = code == "cel25cc"
            if (card["language"] != "en" or card["name"] not in (name, name + " LV.X") or finishes != ["holo"]
                    or local != ("Celebrations Classic Collection" if classic else group["name"])
                    or not classic and card["number"]["printed"] != number):
                continue
            if code == "dpp":
                if variant["id"] != "cosmos-holo" or variant.get("stamp"):
                    continue
            elif variant.get("stamp") != "25th_anniversary_stamp":
                continue
            result[code, card["number"]["short"]] = dict(
                alias=alias.lower(), sku=sku, variant="holo", name=name, title=card["name"], set=local,
                total=total, printed=card["number"]["printed"], year=int(card["released"]["date"][:4]),
                setYear=int(group["released"]["date"][:4]),
                spellings={"HOLO " + normalize(card["name"]), normalize(card["name"])})
    return result


def additional_card(row, description, number, catalog, extra):
    year = row["year"].removesuffix(".0")
    if not re.fullmatch(r"(?:1999|20\d\d)", year) or not description.startswith(year + " POKEMON "):
        return None
    text = description[len(year + " POKEMON "):].replace("LV. X", "LV.X").replace("LV X", "LV.X")
    if row["is_jp"] == "True" and row["is_promo"] == "True" and number.isdigit() and text.startswith("JAPANESE "):
        card = extra.get(("ja-promo", int(year), str(int(number))))
        return card if card and text[9:] in card["spellings"] else None
    if row["is_jp"] == "True" and row["is_promo"] == "False" and number.isdigit():
        matches = []
        for pack, (_, pattern) in JAPANESE_SETS.items():
            card = extra.get((pack, str(int(number))))
            if not card or card["year"] != int(year):
                continue
            edition = "" if card["variant"] == "holo" else r" 1ST (?:EDITION|ED\.?)"
            match = re.fullmatch("JAPANESE " + pattern.replace("LV.X", r"LV\.X") + edition + r" (.+)", text)
            if match and match[1] in card["spellings"]:
                matches.append(card)
        return matches[0] if len(matches) == 1 else None
    if row["is_jp"] != "False":
        return None
    if row["is_promo"] == "True":
        if text == "SUPREME VICTORS TIN CHARIZARD G LV.X P" and number == "DP45" and year == "2009":
            return extra.get(("dpp", "DP45"))
        if number.startswith("DP") or number.isdigit() and year in ("2007", "2008", "2009"):
            match = re.fullmatch(r"(?:D ?& ?P|DP|DIAMOND (?:& )?PEARL) (?:FALL COLLECTOR'S TIN )?"
                                 r"(?:BLACK STAR )?PROMO (?:(?:TINS|COLLECTOR'?S TIN) )?(.+)", text)
            if number.startswith("DP"):
                match = match or re.fullmatch(r"BLACK STAR PROMOS? (?:COLLECTOR'S TIN )?(.+)", text)
            card = extra.get(("dpp", number if number.startswith("DP") else "DP" + number.zfill(2)))
        elif number in ("135", "SWSH135"):
            match = re.fullmatch(r"SWSH BLACK STAR PROMO CELEBRATION(?: COLLECTION| COLL\.)? (.+)", text)
            card = extra.get(("swshp", "SWSH135"))
        else:
            return None
    elif row["is_promo"] == "False" and year == "2021":
        match = re.fullmatch(r"(?:SWSH )?CELEBRATIONS CLASSIC(?: COLLECTION| COLL\.)? (.+)", text)
        card = extra.get(("cel25cc", number))
    elif row["is_promo"] == "False":
        normalized = re.sub(r"^(200[78] POKEMON )(?:DP|D ?& ?P) ", r"\1DIAMOND & PEARL ", description)
        normalized = re.sub(r"^2009 POKEMON (?:PLATINUM )?ADVENT OF ARCEUS ", "2009 POKEMON ARCEUS ", normalized)
        normalized = normalized.replace("EX RUBY & SAPPHIRE ENERGY REMOVAL 2 REVERSE HOLO",
                                        "EX RUBY & SAPPHIRE REVERSE HOLO ENERGY REMOVAL 2")
        if number == "88" and normalized == "2006 POKEMON EX DRAGON FRONTIERS REVERSE FOIL RAINBOW ENERGY":
            normalized = normalized.replace("RAINBOW ENERGY", "Δ RAINBOW ENERGY")
        extended = extra.get("parallels", catalog)
        if not number:
            candidates = [v for (code, n, finish), v in extended.items() if v.get("unique_level")
                          and identify(row, normalized, n, extended) is v]
            return candidates[0] if len(candidates) == 1 else None
        card = identify(row, normalized, number, extended)
        # Empoleon 120 has corrected and error printings.
        if card and (row["auctionType"] == "FLASH" or card["variant"] == "reverse-holo" or
                     (card["alias"], card["variant"]) == ("base1-10", "first-edition-holo")):
            return card
        if card and card["alias"] != "dp1-120" and card["alias"].startswith(("dp", "pl", "ex1-")):
            return card
        return None
    else:
        return None
    return card if match and card and card["year"] == int(year) and match[1] in card["spellings"] else None


def archive_payment(row):
    if (row["paymentStatus"] != "PAID" or row["is_other_lang"] != "False"
            or not "2015" <= row["soldDate"] < "2025"):
        return None
    if row["auctionType"] == "WEEKLY":
        if (row["category"] != "Pokémon" or not re.fullmatch(r"WEEKLY[1-9]\d{6}", row["id"])
                or row["soldDate"] < "2022-01-30" or row["soldDate"][10:19] != "T19:00:00"
                or row["grade"] or row["serial"] or row["cert_num"]):
            return None
        paid = price_and_day(row)
        # The published total includes the buyer's premium. Never back out
        # a guessed hammer price or turn this into a standard daily comp.
        return paid if paid and paid[1] % 120 == 0 else None
    if (row["auctionType"] == "FIXED" and row["soldDate"].startswith("2020-12") or
            row["auctionType"] == "FLASH" and row["soldDate"].startswith("2021-")):
        if (row["category"] != "Collectible Card Games"
                or not re.fullmatch(row["auctionType"] + r"[1-9]\d{3,4}", row["id"])
                or not row["grade"] or row["grade"] != row["grade_num"]
                or not re.fullmatch(r"[1-9]\d{6,9}", row["serial"]) or row["cert_num"] != row["serial"] + ".0"):
            return None
        return price_and_day(row)
    if row["auctionType"] == "FIXED" and row["soldDate"] >= "2022":
        if (not re.fullmatch(r"FIXED[1-9]\d{4,5}", row["id"]) or row["category"] != "Pokémon"
                or not row["grade"] or row["grade"] != row["grade_num"]
                or not re.fullmatch(r"[1-9]\d{6,12}", row["serial"]) or row["cert_num"] != row["serial"] + ".0"):
            return None
        return price_and_day(row)
    if row["auctionType"] not in ("FIXED", "MONTHLY"):
        return None
    # Existing period and certificate checks, with language and promo
    # checked independently by additional_card instead of the legacy gate.
    return paid_day(row, limit_language=False)


def missing_edition(row, description, number, catalog):
    # A plain English auction without an edition is informative only
    # as a separate reference. Never guess Unlimited from a missing mark.
    if (row["auctionType"] not in ("MONTHLY", "FIXED") or row["is_promo"] != "False"
            or row["is_jp"] != "False" or row["grader"] != "PSA"):
        return None
    for code in ("base1", "base2", "neo1"):
        year, expansion = SETS[code]
        card = catalog.get((code, number, "unlimited-holo"))
        if (not card or row["year"] != str(year) + ".0" or not re.fullmatch(
                str(year) + r" POKEMON " + expansion + r" HOLO " + re.escape(normalize(card["title"])), description)):
            continue
        allowed = {k: v["sku"] for (series, n, k), v in catalog.items()
                   if series == code and n == number and k in PRINT_RUNS}
        if len(allowed) >= 2:
            return {**card, "variant": "edition-unspecified", "skus": allowed}
    return None


def supplement(rows, catalog, extra):
    unique = Counter(row["id"] for row in rows)
    candidates = []
    for row in rows:
        paid = archive_payment(row)
        grade = grade_details(row, extended=True, unnumbered=True) if paid and unique[row["id"]] == 1 else None
        if not grade:
            continue
        description, number, track = grade
        if (paid_day(row) and (old := grade_details(row)) and identify(row, *old[:2], catalog)):
            continue
        card = additional_card(row, description, number, catalog, extra)
        if not card:
            card = missing_edition(row, description, number, extra.get("parallels", catalog))
        if not card:
            continue
        day, cents = paid
        kind = "premium" if row["auctionType"] == "WEEKLY" else "days"
        if card["variant"] == "edition-unspecified":
            kind = "unspecified"
        key = card["alias"].lower(), card["variant"]
        identity = (row["serial"], day) if row["serial"] else (key, track, day, cents)
        candidates.append((identity, card, key, kind, track, day, cents))
    # Repeats without distinct certificates cannot safely count twice.
    stamps = Counter(item[0] for item in candidates)
    values, cards = defaultdict(list), {}
    for identity, card, key, kind, track, day, cents in candidates:
        if stamps[identity] != 1:
            continue
        cards[key] = card
        values[key, kind, track, day].append(cents)
    output = {}
    for (key, kind, track, day), cents in sorted(values.items()):
        alias, variant = key
        record = output.setdefault(alias, {}).setdefault(variant, {
            k: v for k, v in cards[key].items() if k not in ("spellings", "alias", "variant", "unique_level") and (k != "sku" or kind != "unspecified")})
        record.setdefault(kind, {}).setdefault(track, []).append([day, int(median(cents) + 0.5), len(cents)])
    return output


def build(study, corpus, dex, *, additional=False):
    rows = list(csv.DictReader(io.StringIO(checked(study, STUDY).decode())))
    if len(rows) != 10187:
        raise ValueError("Incomplete study")
    source = checked(corpus, CORPUS)
    source_dex = checked(dex, DEX)
    originals = catalog(source, read_dex(source_dex))
    if additional:
        cards = read_dex(source_dex, extended=True)
        extra = additional_catalog(source, cards)
        extra["parallels"] = catalog(source, cards, parallels=True)
        data = supplement(rows, originals, extra)
    else:
        data = summarize(rows, originals)
    if not data:
        raise ValueError("No exact matches")
    return "{\n" + ",\n".join("  " + json.dumps(key) + ":" + json.dumps(card, ensure_ascii=False,
                              separators=(",", ":"), sort_keys=True) for key, card in data.items()) + "\n}\n"


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    for filename in ("study", "corpus", "dex"):
        args.add_argument(filename, type=Path)
    args.add_argument("--supplement", action="store_true", help="Build the separate 2015–24 archive")
    options = args.parse_args()
    print(build(options.study, options.corpus, options.dex, additional=options.supplement), end="")
