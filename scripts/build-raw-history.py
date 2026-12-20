"""Build a server-only archive of dated, ungraded TCGplayer daily averages.

Source: TCGdex/price-history or wjsutton/pokemon_tcg_stockmarket (MIT), English TCGplayer files only. Use the same
reviewed CardCorpus (CC BY 4.0) identities as build-market-index.py. No requests
or extraction to disk. Licenses and rebuild notes in docs/MICA_HISTORY_DEPTH.md.
"""
import argparse
import base64
from calendar import monthrange
from collections import Counter, defaultdict
import csv
from datetime import date
from decimal import Decimal
import unicodedata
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


# The English archive also tracks boxed, promotional and prize releases.
# Only these reviewed numbered series have a stable product crosswalk. A
# normal release ID must still match the individual finish and card number.
ADDITIONAL_DAILY = re.compile(
    r"english/(?:pop-series-[1-9]|southern-islands|kalos-starter-set|"
    r"mcdonald-s-(?:25th-anniversary-2021|black-white-2011|collection-201[25689]|xy-2014|sun-moon-2017)|"
    r"(?:xy|sm|swsh)-black-star-promos)"
)


# A few older printings have a serial or foil pattern in the variant ID.
# This list is reviewed against the independent TCGdex card database. Never
# infer a finish from a substring, the default copy, or a price.
FINISH_LINKS = "10d32bc0b87774d8ef0e4d01e70d62537fe88949c6fdac9f8c4bb84f2b594557"
SERIAL_LINKS = "feb86e54a20b57f4d02892ef2a1193facf4f5bee5f8ce26611e02060c31297a5"
HGSS = "english/hgss-black-star-promos"
SPECIAL_SETS = re.compile(r"english/(?:pokemon-rumble|(?:nintendo|dp|wizards|bw)-black-star-promos)")
SET_LINKS = "a6d5a7d3907fa6f36c586613df614282c9285994abd4ba5960b29c6710832c85"


def linked_finish(variants, finish, variant):
    if finish == "reverse":
        eligible = [v for v in variants if v["role"] == "parallel"]
        allowed = {"reverse_holo", "energy_symbol"}
    else:
        eligible = variants if len(variants) == 1 and variants[0]["role"] == "standard" else []
        allowed = {None} if finish == "normal" else {None, "cosmos_holo", "cracked_ice_holo", "pixel_cosmos_holo"}
    if len(eligible) != 1 or finish not in FINISH:
        return False
    copy = eligible[0]
    return (copy["id"] == variant and copy.get("finish") in allowed
            and not copy.get("edition") and not copy.get("stamp") and copy.get("printRun") in (None, "unlimited")
            and sum(v.get("finish") == copy.get("finish") for v in variants) == 1)


def standard_codes(variants, pack, card):
    """One EX non-foil issue in several codes, with one separate parallel."""
    bases = [v for v in variants if v["role"] == "standard"]
    if len(bases) != 1 or len(variants) not in (3, 4):
        return False
    main = bases[0]
    ref = {"$kind": "variant", "set": pack, "card": card, "id": main["id"]}
    if len({v["id"] for v in variants}) != len(variants):
        return False
    for v in variants:
        if v.get("edition") or v.get("stamp") or v.get("printRun") not in (None, "unlimited"):
            return False
        if v["role"] == "parallel":
            if v.get("finish") not in ("reverse_holo", "energy_symbol"):
                return False
            continue
        code = v.get("serialCode", "")
        if (v.get("finish") != "non_holo" or not re.fullmatch(r"[A-Z0-9]{3}(?:-[A-Z0-9]{3}){2}", code)
                or v["id"] != "non-holo-" + code.lower()):
            return False
        if v is not main and (v["role"] != "serial_code" or v.get("serialCodeVariantOf") != ref
                              or v.get("differsFromStandard") != {"serialCode": code}):
            return False
    return sum(v["role"] == "parallel" for v in variants) == 1


def market_products(snapshot, packs):
    with ZipFile(snapshot) as z:
        return {pack: json.loads(z.read(PREFIX + "marketplaces/" + pack + ".json"))["cards"]
                for pack in set(packs)}


def edition_links(snapshot, aliases, cards):
    """Same card and finish. A quote with no subtype proves neither edition."""
    path = ROOT / "scripts" / "raw-editions.csv"
    if hashlib.sha256(path.read_bytes()).hexdigest() != "1a4fb42768a16b0e2b21618c33e7f2fa6b3ccd843ced023b81fc0398a661e7c1":
        raise ValueError("Unreviewed edition links")
    with ZipFile(snapshot) as z:
        tcg, market = [json.loads(z.read(PREFIX + "ids/" + name + ".json"))["cards"]
                       for name in ("tcgplayer", "cardmarket")]
    with path.open(encoding="ascii", newline="") as stream:
        rows = list(csv.reader(stream))[1:]
    mappings = market_products(snapshot, (aliases[r[0]]["set"] for r in rows))
    results = {}
    for alias, sku, cm, number, finish in rows:
        ref = aliases[alias]
        key = pack, slot = ref["set"], ref["id"]
        card = cards[key][0]
        product = mappings[pack][slot]
        actual = {v["id"]: (v["role"], v.get("edition")) for v in card["variants"]
                  if v.get("finish") == finish.replace("-", "_") and not v.get("stamp")
                  and v.get("printRun") == v.get("edition")}
        target = {"unlimited-" + finish: ("standard", "unlimited"),
                  "first-edition-" + finish: ("print_run", "first_edition")}
        suffix = "-holofoil" if finish == "holo" else ""
        variants = {v + "-" + finish: {"tcgplayer": {"product": int(sku), "subtype": sub + suffix},
                                        "cardmarket": {"product": int(cm)}}
                    for v, sub in (("unlimited", "unlimited"), ("first-edition", "1st-edition"))}
        # Fossil has a third non-holo copyright run. It has no separate
        # TCGplayer series. Only the unqualified comparison can show it.
        if pack == "english/fossil" and finish == "non-holo":
            run = "fossil-1999-2000-print-non-holo"
            # The Raichu #29 copyright variant has no marketplace mapping.
            target[run] = ("special" if alias == "base3-29" else "print_run", "fossil_1999_2000_print")
            if alias != "base3-29":
                variants[run] = {"cardmarket": {"product": int(cm)}}
        if (not re.fullmatch(r"(?:base[235]|gym[12]|neo[1-4])-[1-9]\d*", alias) or key in results
                or ref["$kind"] != "card" or tcg.get(sku) != ref or market.get(cm) != ref
                or card["number"]["printed"] != number or number.split("/")[0] != alias.split("-")[1]
                or finish not in ("non-holo", "holo") or len(card["variants"]) != len(target) or actual != target
                or product["tcgplayer"] != [int(sku)] or product["cardmarket"] != [int(cm)]
                or product["variants"] != variants):
            raise ValueError("Conflicting edition link " + alias)
        results[key] = [alias, sku, number.split("/")[1], finish]
    return results


def finish_links(snapshot, aliases, cards, serials=None):
    path = ROOT / "scripts" / "raw-finishes.csv"
    if hashlib.sha256(path.read_bytes()).hexdigest() != FINISH_LINKS:
        raise ValueError("Unreviewed finish links")
    with ZipFile(snapshot) as z:
        tcg, market = [json.loads(z.read(PREFIX + "ids/" + name + ".json"))["cards"]
                       for name in ("tcgplayer", "cardmarket")]
    counts = Counter((v["set"], v.get("card", v["id"])) for v in tcg.values())
    links = {}
    with path.open(encoding="ascii", newline="") as stream:
        for alias, finish, variant, sku, cm in list(csv.reader(stream))[1:]:
            ref = aliases[alias]
            key = ref["set"], ref["id"]
            card = cards[key][0]
            if (alias in links or ref["$kind"] != "card" or tcg.get(sku) != ref or market.get(cm) != ref
                    or counts[key] != 1 or serial(alias.split("-")[-1]) != serial(card["number"]["short"])
                    or card["released"]["date"][:4] >= str(START.year)
                    or not linked_finish(card["variants"], finish, variant)):
                raise ValueError("Ambiguous finish " + alias)
            links[alias] = (finish, variant)
    if serials is not None:
        path = ROOT / "scripts" / "raw-serials.csv"
        if hashlib.sha256(path.read_bytes()).hexdigest() != SERIAL_LINKS:
            raise ValueError("Unreviewed serial links")
        with path.open(encoding="ascii", newline="") as stream:
            rows = list(csv.reader(stream))[1:]
            mappings = market_products(snapshot, (aliases[r[0]]["set"] for r in rows))
            for alias, sku, cm, total in rows:
                ref = aliases[alias]
                pack, slot = ref["set"], ref["id"]
                card = cards[pack, slot][0]
                if (not re.fullmatch(r"ex(?:[1-9]|10)-[1-9]\d*", alias) or alias in serials
                        or ref["$kind"] != "card" or tcg.get(sku) != ref or market.get(cm) != ref
                        or counts[pack, slot] != 1 or not pack.startswith("english/ex-")
                        or card["number"]["printed"] != alias.split("-")[1] + "/" + total
                        or not standard_codes(card["variants"], pack, slot)):
                    raise ValueError("Ambiguous standard printing " + alias)
                main = next(v["id"] for v in card["variants"] if v["role"] == "standard")
                mapping = mappings[pack][slot]["variants"]
                if len(mapping) != 2 or mapping.get(main) != {
                        "tcgplayer": {"product": int(sku), "subtype": "normal"}, "cardmarket": {"product": int(cm)}}:
                    raise ValueError("Conflicting standard price subtype " + alias)
                serials[alias] = [alias, sku, total, main]
    return links


def released_by(value):
    # Individual promos can come years after the start of the set.
    if len(value) == 4:
        value += "-12"
    if len(value) == 7:
        value += f"-{monthrange(*map(int, value.split('-')))[1]:02d}"
    return date.fromisoformat(value).isoformat()


def single_printing(variants, finish, variant):
    allowed = {"normal": {None, "non_holo"}, "reverse": {None, "reverse_holo"},
               "holo": {None, "holo", "cosmos_holo", "pixel_cosmos_holo", "cracked_ice_holo",
                        "sheen_holo", "tinsel_holo", "vertical_line_holo"}}
    if len(variants) != 1:
        return False
    copy = variants[0]
    return (copy["id"] == variant and copy["role"] == "standard" and copy.get("finish") in allowed.get(finish, ())
            and not copy.get("edition") and not copy.get("stamp") and copy.get("printRun") in (None, "unlimited"))


def set_printings(snapshot, aliases, cards):
    """Exact single-print products corroborated by both marketplaces and TCGdex."""
    path = ROOT / "scripts" / "raw-sets.csv"
    if hashlib.sha256(path.read_bytes()).hexdigest() != SET_LINKS:
        raise ValueError("Unreviewed set links")
    with ZipFile(snapshot) as z:
        sources = [json.loads(z.read(PREFIX + "ids/" + name + ".json"))["cards"]
                   for name in ("tcgplayer", "cardmarket")]
    counts = [Counter((p["set"], p.get("card", p["id"])) for p in items.values()) for items in sources]
    result = {}
    with path.open(encoding="ascii", newline="") as stream:
        for alias, finish, variant, sku, cm, pack, total in list(csv.reader(stream))[1:]:
            ref = aliases[alias]
            key = ref["set"], ref["id"]
            card, start = cards[key]
            published = card["number"].get("printed", "").partition("/")[2]
            if not total.isdigit() or int(total) < 1 or published and serial(published) != total:
                raise ValueError("Contradictory set size")
            if (alias in result or ref["$kind"] != "card" or sources[0].get(sku) != ref or sources[1].get(cm) != ref
                    or any(c[key] != 1 for c in counts) or serial(alias.split("-")[-1]) != serial(card["number"]["short"])
                    or not single_printing(card["variants"], finish, variant)):
                raise ValueError("Ambiguous printing " + alias)
            result[alias] = (finish, variant, pack, total, max(released_by(start), released_by(card["released"]["date"])))
    return result


def products(snapshot, provider):
    with snapshot.open("rb") as handle:
        if hashlib.sha256(handle.read()).hexdigest() != SNAPSHOT:
            raise ValueError("Unreviewed CardCorpus snapshot")
    with ZipFile(snapshot) as z:
        def load(path):
            return json.loads(z.read(PREFIX + path + ".json"))
        aliases = load("ids/" + provider)["cards"]
        cards = {}
        for item in load("sets/english")["sets"]:
            if (item["type"] not in ("expansion", "special_expansion") and
                    not (provider == "tcgdex" and (item["id"] == HGSS or SPECIAL_SETS.fullmatch(item["id"]) or
                                                  ADDITIONAL_DAILY.fullmatch(item["id"])))):
                continue
            group = load("sets/" + item["id"])
            if group["id"] != item["id"] or group["language"] != "en":
                raise ValueError("Conflicting sets")
            for card in group["cards"]:
                cards[item["id"], card["id"]] = (card, group["released"]["date"])
    return aliases, cards


def catalog(snapshot, *, links=None, serials=None, editions=None):
    aliases, cards = products(snapshot, "tcgdex")
    reviewed = {}
    if editions is not None:
        editions.update(edition_links(snapshot, aliases["en"], cards))
    if links is not None:
        links.update(finish_links(snapshot, aliases["en"], cards, serials))
        reviewed = set_printings(snapshot, aliases["en"], cards)
        for alias, (finish, source, _, _, _) in reviewed.items():
            if links.setdefault(alias, (finish, source)) != (finish, source):
                raise ValueError("Disagreeing finish links")
    result = {}
    for key, ref in aliases["en"].items():
        product = ref["set"], ref["id"]
        if ref["$kind"] != "card" or product not in cards:
            continue
        if key in reviewed:
            result[key] = (*product, [], reviewed[key][4])
            continue
        if SPECIAL_SETS.fullmatch(product[0]):
            continue
        card, released = cards[product]
        if serial(key.split("-")[-1]) == serial(card["number"]["short"]):
            # Only specifically reviewed finishes from HGSS promos qualify.
            variants = [] if product[0] == HGSS else card["variants"]
            # McDonald's 2021 needs both surfaces, including the parallel,
            # checked together in anniversary().
            if ADDITIONAL_DAILY.fullmatch(product[0]) and product[0] != "english/mcdonald-s-25th-anniversary-2021":
                # Count competing special printings before dropping them.
                # An omitted promo or parallel must not disambiguate a finish.
                unique = Counter(v.get("finish") for v in variants)
                variants = [v for v in variants if v["role"] == "standard" and
                            v.get("finish") in FINISH.values() and unique[v["finish"]] == 1]
            result[key] = (*product, variants, released)
    return result


def anniversary(alias, series, card, variants):
    """Only the two numbered English 2021 sets have this standard stamp."""
    prefix, _, local = alias.partition("-")
    if not re.fullmatch(r"[1-9]|1[0-9]|2[0-5]", local):
        return {}
    if (prefix, series, card) == ("cel25", "english/celebrations", local.zfill(3)):
        expected = {"holo": ("holo", "standard")}
    elif ((prefix, series, card) == ("2021swsh", "english/mcdonald-s-25th-anniversary-2021", local)
          and local not in {"4", "5", "15", "16"}):
        # In the independent TCGdex card file each of these two pairs
        # shares a TCGplayer ID. Neither side of a conflict is eligible.
        expected = {"normal": ("non_holo", "standard"), "holo": ("confetti_holo", "parallel")}
    else:
        return {}
    ids = {k: finish.replace("_", "-") + "-25th-anniversary-stamp" for k, (finish, _) in expected.items()}
    actual = {v["id"]: (v.get("finish"), v["role"]) for v in variants
              if v.get("stamp") == "25th_anniversary_stamp" and not v.get("edition")}
    return ids if len(ids) == len(variants) and actual == {ids[k]: v for k, v in expected.items()} else {}


def daily(groups, variants, released, counts, *, surfaces=None):
    # Keys supply only the finish. Two same-finish editions must not share
    # this history, even if one is the set's default or is more valuable.
    accepted = dict(surfaces or {})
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


def delta_cents(rows):
    prior = 0
    values = []
    for day, cents in rows:
        values.extend((day - prior, cents))
        prior = day
    return values


def compressed(value):
    return base64.b64encode(zlib.compress(encode(value), 9)).decode("ascii")


def build(archive, snapshot):
    links, names = {}, {}
    serials, groups = {}, {}
    editions, averages = {}, {}
    known = catalog(snapshot, links=links, serials=serials, editions=editions)
    counts, blocks = Counter(), defaultdict(dict)
    for alias, data in files(archive):
        if alias not in known:
            counts["unsupported"] += sum(len(group["history"]) for group in data.values())
            continue
        series, card, variants, released = known[alias]
        surfaces = anniversary(alias, series, card, variants)
        key = series + "/" + card
        if alias in links:
            finish, source = links[alias]
            target = FINISH[finish].replace("_", "-")
            if surfaces or any(v["id"] in (target, "unlimited-" + target) for v in variants):
                raise ValueError("Conflicting finish link")
            surfaces[finish] = target
            if source != target:
                names[key] = {target: source}
        if alias in serials:
            # These prices describe the common non-foil issue only. Never
            # relabel the standard serial or combine prices of its codes.
            if "normal" in surfaces or surfaces and "reverse" not in surfaces:
                raise ValueError("Overlapping non-foil link")
            surfaces["normal"] = "non-holo"
            groups[key] = serials[alias]
        edition = editions.get((series, card))
        if edition:
            if surfaces or alias != edition[0] or key in averages:
                raise ValueError("Overlapping edition link")
            # The older normal series cannot establish a holo or an edition.
            if edition[3] == "non-holo":
                rows = daily(data, [], released, counts, surfaces={"normal": "issue"}).get("issue", [])
                if rows:
                    averages[key] = compressed(delta_cents(rows))
                    counts["editionDays"] += len(rows)
                continue
        histories = daily(data, variants, released, counts, surfaces=surfaces)
        if histories and edition:
            raise ValueError("Overlapping edition history")
        if (alias in links or alias in serials) and not set(surfaces.values()) <= histories.keys():
            raise ValueError("Missing reviewed history")
        if not histories:
            continue
        if key in blocks:
            raise ValueError("Conflicting identities")
        # Independent blocks keep each request small. Store day differences
        # and integer cents. Never carry an observation onto a missing day.
        for variant, rows in histories.items():
            counts["daily"] += len(rows)
            blocks[key][variant] = delta_cents(rows)
            counts["printings"] += 1
    if not blocks or any(len(encode(record)) > 65536 for record in blocks.values()):
        raise ValueError("Unexpected record size")
    return {"revision": REV, "start": START.isoformat(), "end": END.isoformat(),
            "finishes": names, "serials": groups, "editionAverages": averages,
            "credit": "TCGdex/price-history (MIT). Product mapping adapted from CardCorpus (CC BY 4.0).",
            "cards": len(blocks), "counts": dict(counts),
            "blocks": {key: compressed(value)
                       for key, value in blocks.items()}}


# https://github.com/wjsutton/pokemon_tcg_stockmarket (MIT). This archive
# contains only eleven dates. Do not carry prices into the following year.
REV21 = "2a0c5fa997ee04c7c61380c3e64498fc3da0ea81"
MAY_REV = "e6b654eb32f439a4d44f64d20be66253648e6e4a"
SNAP_FILES = {
    "may": "54806b09e167e3b949ff60d53f18009a5bd047b16d2b73faf93e685856ff8f83",
    "metadata": "8b61fea1f9b15cd5c898769f2148ed3b4d123bb9dbef9e5fabaecb5a1f125062",
    "prices": "254809135399bb6eda107175946eaa38dd94ad6d8658713656c61bd21fb59c30",
}
PACK_NAMES = {
    "shining-fates-shiny-vault": "shining-fates", "hidden-fates-shiny-vault": "hidden-fates",
    "champions-path": "champion-s-path", "swsh01-sword-and-shield-base-set": "sword-shield",
    "sm-base-set": "sun-moon", "expedition": "expedition-base-set",
    "firered-and-leafgreen": "ex-firered-leafgreen", "ruby-and-sapphire": "ex-ruby-sapphire",
    "generations-radiant-collection": "generations",
    "legendary-treasures-radiant-collection": "legendary-treasures",
    "xy-base-set": "xy-base-set", "black-and-white": "black-white", "diamond-and-pearl": "diamond-pearl",
}


def records(path, kind):
    with path.open("rb") as handle:
        if hashlib.sha256(handle.read()).hexdigest() != SNAP_FILES[kind]:
            raise ValueError("Unreviewed 2021 " + kind)
    with path.open(encoding="utf-8-sig", newline="") as handle:
        yield from csv.DictReader(handle)


# A title can distinguish two forms with the same printed name. Keep these
# reviewed Sutton aliases local to the pinned export, set and collector number.
SNAPSHOT_TITLES = {
    "bw-black-star-promos/BW74": ("Giratina (Team Plasma)", "Giratina"),
    "bw-black-star-promos/BW76": ("Electrode (Team Plasma)", "Electrode"),
    "bw-black-star-promos/BW79": ("Landorus (Team Plasma)", "Landorus"),
    "bw-black-star-promos/BW81": ("Thundurus EX (Team Plasma)", "Thundurus-EX"),
    "bw-black-star-promos/BW82": ("Deoxys EX (Team Plasma)", "Deoxys-EX"),
    "bw-black-star-promos/BW83": ("Lugia EX (Team Plasma)", "Lugia-EX"),
    "xy-black-star-promos/XY149": ("Xerneas EX - XY149 (Shiny)", "Xerneas-EX"),
    "xy-black-star-promos/XY74": ("Reshiram (Full Art Promo)", "Reshiram"),
    "xy-black-star-promos/XY75": ("Palkia (Full Art Promo)", "Palkia"),
    "xy-black-star-promos/XY76": ("Zekrom (Full Art Promo)", "Zekrom"),
    "xy-black-star-promos/XY77": ("Dialga (Full Art Promo)", "Dialga"),
    "xy-black-star-promos/XY78": ("Latias (Full Art Promo)", "Latias"),
    "xy-black-star-promos/XY79": ("Latios (Full Art Promo)", "Latios"),
    "xy-black-star-promos/XY80": ("Black Kyurem (Full Art Promo)", "Black Kyurem"),
    "xy-black-star-promos/XY81": ("White Kyurem (Full Art Promo)", "White Kyurem"),
    "xy-black-star-promos/XY82": ("Regigigas (Full Art Promo)", "Regigigas"),
    "xy-black-star-promos/XY85": ("Hoopa EX (Collection Promo)", "Hoopa-EX"),
    "xy-black-star-promos/XY88": ("Chespin (Collector Chest)", "Chespin"),
    "xy-black-star-promos/XY89": ("Pikachu (Collector Chest)", "Pikachu"),
    "xy-black-star-promos/XY90": ("Hoopa (Collector Chest)", "Hoopa"),
    "base-set-2/82": ("Nidoran F", "Nidoran ♀"),
    "base-set-2/83": ("Nidoran M", "Nidoran ♂"),
    "base-set/55": ("Nidoran M", "Nidoran ♂"),
    "base-set/73": ("Imposter Professor Oak", "Impostor Professor Oak"),
    "breakthrough/163": ("Mewtwo EX (163 Secret Full Art)", "Mewtwo-EX"),
    "breakthrough/164": ("Mewtwo EX (164 Secret Full Art)", "Mewtwo-EX"),
    "cosmic-eclipse/215": ("Blastoise & Piplup GX (Alternate Art)", "Blastoise & Piplup-GX"),
    "cosmic-eclipse/221": ("Arceus & Dialga & Palkia GX (Alternate Art)", "Arceus & Dialga & Palkia-GX"),
    "cosmic-eclipse/224": ("Naganadel & Guzzlord GX (Alternate Art)", "Naganadel & Guzzlord-GX"),
    "cosmic-eclipse/226": ("Mega Lopunny & Jigglypuff GX (Alternate Art)", "Mega Lopunny & Jigglypuff-GX"),
    "dark-explorers/111": ("Pokemon Catcher (Gold)", "Pokémon Catcher"),
    "evolving-skies/175": ("Glaceon V (Alternate Art Full)", "Glaceon V"),
    "ex-deoxys/97": ("Deoxys ex (Normal Forme)", "Deoxys ex"),
    "ex-deoxys/98": ("Deoxys ex (Attack Forme)", "Deoxys ex"),
    "ex-deoxys/99": ("Deoxys ex (Defense Forme)", "Deoxys ex"),
    "ex-dragon-frontiers/100": ("Charizard Star (Delta Species)", "Charizard ☆ δ"),
    "ex-dragon-frontiers/101": ("Mew Star (Delta Species)", "Mew ☆ δ"),
    "ex-emerald/93": ("Deoxys ex (Speed Forme)", "Deoxys ex"),
    "ex-holon-phantoms/102": ("Gyarados Star (Delta Species)", "Gyarados ☆ δ"),
    "flashfire/107": ("M Charizard EX (Y) (Secret)", "M Charizard-EX"),
    "flashfire/108": ("M Charizard EX (X) (Secret)", "M Charizard-EX"),
    "flashfire/69": ("M Charizard EX (X)", "M Charizard-EX"),
    "legendary-treasures/102": ("Lugia EX (Team Plasma)", "Lugia-EX"),
    "legendary-treasures/114": ("Reshiram (114 Full Art Secret Rare)", "Reshiram"),
    "legendary-treasures/115": ("Zekrom (115 Full Art Secret Rare)", "Zekrom"),
    "noble-victories/101": ("N (Supporter) (Full Art)", "N"),
    "plasma-blast/100": ("Palkia EX (Team Plasma) (100 Full Art)", "Palkia-EX"),
    "plasma-blast/97": ("Genesect EX (Team Plasma) (97 Full Art)", "Genesect-EX"),
    "plasma-blast/99": ("Dialga EX (Team Plasma) (99 Full Art)", "Dialga-EX"),
    "plasma-freeze/109": ("Heatran EX (Team Plasma) (Full Art)", "Heatran-EX"),
    "plasma-freeze/110": ("Thundurus EX (Team Plasma) (110 Full Art)", "Thundurus-EX"),
    "plasma-freeze/111": ("Deoxys EX (Team Plasma) (Full Art)", "Deoxys-EX"),
    "plasma-freeze/114": ("Tornadus EX (Team Plasma) (114 Full Art)", "Tornadus-EX"),
    "plasma-freeze/115": ("Ghetsis (Team Plasma) (Full Art)", "Ghetsis"),
    "plasma-storm/132": ("Articuno EX (Team Plasma) (132 Full Art)", "Articuno-EX"),
    "plasma-storm/134": ("Lugia EX (Team Plasma) (134 Full Art)", "Lugia-EX"),
    "plasma-storm/135": ("Colress (Team Plasma) (135 Full Art)", "Colress"),
    "platinum/126": ("Shaymin Lv.X (Land Forme)", "Shaymin LV.X"),
    "platinum/127": ("Shaymin Lv.X (Sky Forme)", "Shaymin LV.X"),
    "primal-clash/149": ("Primal Kyogre EX (Alpha - 149 Full Art)", "Primal Kyogre-EX"),
    "primal-clash/151": ("Primal Groudon EX (Omega - 151 Full Art)", "Primal Groudon-EX"),
    "shining-legends/78": ("Mewtwo GX (Secret Shining)", "Mewtwo-GX"),
    "unbroken-bonds/192": ("Pheromosa & Buzzwole GX (192) (Alternate Full Art)", "Pheromosa & Buzzwole-GX"),
    "unified-minds/226": ("Mega Sableye & Tyranitar GX (Alternate Art)", "Mega Sableye & Tyranitar-GX"),
}


def printed_alias(text, card):
    name = card["name"]
    group = card["set"].removeprefix("english/")
    number = card.get("number", {}).get("short", "")
    if group == "ex-unseen-forces" and name == "Unown" and re.fullmatch(r"[A-Z]", number):
        return text == f"Unown ({number})"
    if name in ("Darkness Energy", "Metal Energy") and card.get("rarity") == "Common":
        return text == name + " (Basic)"
    if name.endswith(" LEGEND") and card.get("rarity") == "LEGEND":
        # Match both the Pokémon pair and the position in the pair.
        tops = {"unleashed": (90, 92, 94), "undaunted": (87, 89),
                "heartgold-soulsilver": (111, 113), "triumphant": (99, 101)}
        for top in tops.get(group, ()):
            for n, side in ((top, "Top"), (top + 1, "Bottom")):
                if number == str(n):
                    return text.casefold() == f"{name} ({side})".casefold()
        return False
    return SNAPSHOT_TITLES.get(group + "/" + number) == (text, name)


def title_matches(text, card):
    if printed_alias(text, card):
        return True
    # Prefer rejection over fuzzy matching. Only drop known art descriptors,
    # and corroborate any printed number, even when the SKU agrees.
    def letters(value):
        return "".join(c for c in unicodedata.normalize("NFKD", value.casefold()) if c.isalnum() or c in "☆◇")
    if card["name"].endswith(" ☆"):
        text = re.sub(r" Star$", " ☆", text)
    if card["name"].endswith(" ◇"):
        text = re.sub(r" Prism Star$", " ◇", text)
    if card["name"].endswith(" δ") and text.endswith(" (Delta Species)"):
        text = text.removesuffix(" (Delta Species)") + " δ"
    if card["set"] in ("english/plasma-blast", "english/plasma-freeze", "english/plasma-storm"):
        text = text.removesuffix(" (Team Plasma)")
    if card["set"] == "english/detective-pikachu":
        text = text.removesuffix(" (Holo " + card["rarity"] + ")")
    text = re.sub(r" (\(\d+\)) \(Full Art\)$", r" \1", text)
    match = re.fullmatch(
        r"(.+?)(?: \((?:([A-Z]*\d+[a-z]?) ?)?(?:Alternate Art Secret|Alternate Full Art|Full Art|"
        r"Secret(?: Rare)?|Shiny|Prime)?\)| - ([A-Z]*\d+[a-z]?)(?:/(\d+))?)?", text)
    if not match or letters(match[1]) != letters(card["name"]):
        return False
    number = match[2] or match[3]
    if number and serial(number) != serial(card["number"]["short"]):
        return False
    return not match[4] or card["number"].get("printed", "").endswith("/" + match[4])


def snapshot_target(row, ids, cards, *, include_product=False, reviewed=None, additional=None):
    pack = row["pack"]
    if not row["card_urls"].startswith(f"https://shop.tcgplayer.com/pokemon/{pack}/"):
        return None
    image = re.fullmatch(r"https://product-images\.tcgplayer\.com/([1-9]\d*)\.jpg", row["img_urls"])
    ref = ids.get(image[1]) if image else None
    if not ref or ref["$kind"] not in ("card", "variant"):
        return None
    key = ref["set"], ref["id"] if ref["$kind"] == "card" else ref["card"]
    if reviewed and key in reviewed:
        allowed_pack, variant = reviewed[key]
        if (pack != allowed_pack or ref["$kind"] != "card" or
                not title_matches(row["PRODUCT"], cards[key][0])):
            return None
        return "/".join(key), variant
    actual = key[0].removeprefix("english/")
    pack = PACK_NAMES.get(pack, re.sub(r"^(?:swsh0[1-7]|sm|xy)-", "", pack))
    if key not in cards or actual not in {pack, "ex-" + pack}:
        return None
    card, released = cards[key]
    if released > "2021-08-31" or not title_matches(row["PRODUCT"], card):
        return None
    # The aggregate itself doesn't specify a finish. Never choose the
    # default of several variants unless the SKU itself pins the printing.
    variants = card["variants"]
    if ref["$kind"] == "variant":
        variants = [v for v in variants if v["id"] == ref["id"]]
    elif include_product and additional and image[1] in additional:
        finish, exact = additional[image[1]]
        return "/".join(key), finish if exact else None
    elif include_product and len(variants) == 2 and card.get("number", {}).get("printed"):
        # A card SKU with only a regular and a reverse finish can be
        # identified to the product, never to an individual printing.
        options = {(v["id"], v["role"], v.get("finish")) for v in variants}
        for standard in ("holo", "non-holo"):
            if options == {(standard, "standard", standard.replace("-", "_")),
                           ("reverse-holo", "parallel", "reverse_holo")}:
                return "/".join(key), None
    if len(variants) != 1 or variants[0]["role"] != "standard":
        return None
    variant = variants[0]["id"]
    if variant not in ("holo", "non-holo", "unlimited-holo", "unlimited-non-holo"):
        return None
    return "/".join(key), variant


def matches_may(row, metadata, card, released):
    # The May export has a different layout. Check both images, product URL,
    # printed number and set against the reviewed product SKU.
    sku = metadata["img_urls"].rsplit("/", 1)[1].split(".")[0]
    cdn = f"https://tcgplayer-cdn.tcgplayer.com/product/{sku}"
    number, slash, total = row["Number"].partition("/")
    return (row["last_updated"] == "2021-05-21" and released <= row["last_updated"]
            and row["card_url"] == metadata["card_urls"]
            and row["page_url"] == "https://shop.tcgplayer.com/price-guide/pokemon/" + metadata["pack"]
            and row["fullsize_img_url"] == cdn + ".jpg" and row["img_url"] == cdn + "_25w.jpg"
            and title_matches(row["PRODUCT"], card)
            and serial(number) == serial(card["number"]["short"])
            and (not slash or serial(total) == serial(card["number"]["printed"].split("/")[-1])))


def additional_skus(snapshot, aliases, cards, ids):
    """Validate both finishes on the actual SKU, ignoring separately sold specials."""
    serials = {}
    finish_links(snapshot, aliases, cards, serials)
    by_card = defaultdict(list)
    for alias, ref in aliases.items():
        if ref["$kind"] == "card":
            by_card[ref["set"], ref["id"]].append(alias)
    mapping = market_products(snapshot, (pack for pack, _ in cards))
    approved = {}
    for key, (card, released) in cards.items():
        pack, slot = key
        variants = card["variants"]
        printed = card.get("number", {}).get("printed")
        if (released > "2021-08-31" or not printed or len(by_card[key]) != 1
                or not re.fullmatch(r"\d+/\d+", printed)):
            continue
        alias = by_card[key][0]
        if serial(alias.split("-")[-1]) != serial(printed.split("/")[0]):
            continue
        market = mapping[pack].get(slot, {})
        for sku in market.get("tcgplayer", []):
            if ids.get(str(sku)) != aliases[alias]:
                continue
            links = {code: link["tcgplayer"]["subtype"] for code, link in market.get("variants", {}).items()
                     if link.get("tcgplayer", {}).get("product") == sku}
            attached = [v for v in variants if v["id"] in links]
            if len(attached) != len(links) or any(v.get("edition") or v.get("stamp") or
                                                  v.get("printRun") not in (None, "unlimited") for v in attached):
                continue
            if len(variants) == 2 and links == {"holo": "holofoil"}:
                roles = {(v["role"], v.get("finish"), v.get("material")) for v in variants}
                if roles == {("standard", "holo", None), ("oversized", None, "jumbo")}:
                    approved[str(sku)] = ("holo", True)
                continue
            if len(links) != 2 or len(variants) < 3:
                continue
            standard = [v for v in attached if v["role"] == "standard"]
            parallel = [v for v in attached if v["role"] == "parallel"]
            if len(standard) != 1 or len(parallel) != 1 or parallel[0].get("finish") != "reverse_holo":
                continue
            main, foil = standard[0], parallel[0]
            if links[foil["id"]] != "reverse-holofoil":
                continue
            finish = main.get("finish")
            if (finish, links[main["id"]]) not in {("holo", "holofoil"), ("non_holo", "normal")}:
                continue
            if alias in serials and serials[alias][1] == str(sku) and main["id"] == serials[alias][3]:
                approved[str(sku)] = ("non-holo", False)
            elif main["id"] == finish.replace("_", "-") and foil["id"] == "reverse-holo":
                approved[str(sku)] = (main["id"], False)
    return approved


def snapshots(meta, prices, snapshot, may):
    ids, cards = products(snapshot, "tcgplayer")
    aliases, extra = products(snapshot, "tcgdex")
    additional = additional_skus(snapshot, aliases["en"], extra, ids)
    reviewed, printings = {}, {}
    for alias, (finish, source, pack, total, release) in set_printings(snapshot, aliases["en"], extra).items():
        ref = aliases["en"][alias]
        key = ref["set"], ref["id"]
        if key in cards:
            raise ValueError("Duplicate printing")
        cards[key] = (extra[key][0], release)
        variant = FINISH[finish].replace("_", "-")
        reviewed[key] = (pack, variant)
        printings["/".join(key)] = [alias, source, variant, total]
    editions = edition_links(snapshot, aliases["en"], cards)
    for key in editions:
        if key in reviewed:
            raise ValueError("Overlapping edition product")
        reviewed[key] = (key[0].removeprefix("english/"), None)
    metadata, matches, seen = {}, {}, set()
    for row in records(meta, "metadata"):
        dest = snapshot_target(row, ids, cards, include_product=True, reviewed=reviewed, additional=additional)
        if row["card_urls"] in matches or dest in seen:
            raise ValueError("Ambiguous 2021 product")
        metadata[row["card_urls"]] = row
        matches[row["card_urls"]] = dest
        if dest:
            seen.add(dest)
    blocks = defaultdict(dict)
    products_only = defaultdict(dict)
    counts = Counter()
    for row in records(prices, "prices"):
        target = matches.get(row["card_urls"])
        val = row["market_price_in_dollars"]
        if not val:
            counts["blank"] += 1
            continue
        if not target:
            counts["unmatched"] += 1
            continue
        day, month, year = map(int, row["date"].split("/"))
        stamp = date(year, month, day).isoformat()
        if not "2021-08-31" <= stamp <= "2021-09-11" or not re.fullmatch(r"\d+(?:\.\d{1,2})?", val):
            raise ValueError("Invalid 2021 price")
        cents = int(Decimal(val) * 100)
        key, variant = target
        if stamp < cards[tuple(key.rsplit("/", 1))][1]:
            raise ValueError("Pre-release quote")
        rows = products_only[key] if variant is None else blocks[key].setdefault(variant, {})
        if not 0 < cents <= 10**10 or stamp in rows:
            raise ValueError("Invalid or duplicate quote")
        rows[stamp] = cents
        counts["productPoints" if variant is None else "points"] += 1
    for row in records(may, "may"):
        url = row["card_url"]
        target = matches.get(url)
        val = row["market_price_in_dollars"]
        if not target or not re.fullmatch(r"\d+(?:\.\d{1,2})?", val) or Decimal(val) <= 0:
            counts["maySkipped"] += 1
            continue
        key, variant = target
        if not matches_may(row, metadata[url], *cards[tuple(key.rsplit("/", 1))]):
            counts["maySkipped"] += 1
            continue
        stamp = row["last_updated"]
        cents = int(Decimal(val) * 100)
        rows = products_only[key] if variant is None else blocks[key].setdefault(variant, {})
        if not 0 < cents <= 10**10 or stamp in rows:
            raise ValueError("Invalid or duplicate May quote")
        rows[stamp] = cents
        counts["mayProductPoints" if variant is None else "mayPoints"] += 1
        counts["productPoints" if variant is None else "points"] += 1
    if products_only.keys() & blocks.keys():
        raise ValueError("Conflicting product and printing snapshots")
    if any(variant is not None and variant not in blocks.get("/".join(key), {}) for key, (_, variant) in reviewed.items()):
        raise ValueError("Missing reviewed quote")
    days = sorted({day for track in products_only.values() for day in track})
    edition_prices = {}
    for key, link in editions.items():
        product = "/".join(key)
        track = products_only.pop(product, {})
        if not track:
            raise ValueError("Missing reviewed edition quote " + product)
        edition_prices[product] = [*link, [track.get(d) for d in days]]
        counts["editionPoints"] += len(track)
        counts["productPoints"] -= len(track)
        if "2021-05-21" in track:
            counts["mayEditionPoints"] += 1
            counts["mayProductPoints"] -= 1
    # For an aggregate across finishes, keep the exact SKU and the two
    # evidenced finishes. A reverse + normal product cannot explain a holo.
    product_finishes = {}
    for url, target in matches.items():
        if not target or target[0] not in products_only:
            continue
        key = target[0]
        sku = metadata[url]["img_urls"].split("/")[-1].split(".")[0]
        if sku in additional:
            product_finishes[key] = [sku, additional[sku][0]]
            continue
        finishes = {v["id"] for v in cards[tuple(key.rsplit("/", 1))][0]["variants"]}
        finishes.remove("reverse-holo")
        if len(finishes) != 1 or not finishes <= {"non-holo", "holo"}:
            raise ValueError("Unexpected product finishes")
        product_finishes[key] = [sku, finishes.pop()]
    if product_finishes.keys() != products_only.keys():
        raise ValueError("Missing product identity")
    return {"productFinishes": product_finishes, "editionPrices": edition_prices, "revision": REV21, "mayRevision": MAY_REV, "cards": len(blocks), "counts": dict(counts),
            "printings": printings, "productDays": days, "productPrices": {k: [t.get(d) for d in days] for k, t in products_only.items()},
            "credit": "Will Sutton (MIT). Product mapping adapted from CardCorpus (CC BY 4.0).",
            "blocks": {k: {v: sorted(x.items()) for v, x in tracks.items()} for k, tracks in blocks.items()}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="TCGdex archive, or the 2021 metadata CSV")
    parser.add_argument("cardcorpus_zip", type=Path)
    parser.add_argument("--prices-2021", type=Path, help="Associated 2021 prices CSV for the snapshot build")
    parser.add_argument("--may-2021", type=Path, help="Top Pokémon TCG May 21 market snapshot")
    args = parser.parse_args()
    if bool(args.prices_2021) != bool(args.may_2021):
        parser.error("Provide both 2021 price files")
    if args.prices_2021:
        output = snapshots(args.source, args.prices_2021, args.cardcorpus_zip, args.may_2021)
        target = "raw-2021.json"
    else:
        output = build(args.source, args.cardcorpus_zip)
        target = "raw-history.json"
    print(output["cards"], output["counts"])
    (ROOT / "lib" / target).write_bytes(encode(output) + b"\n")
