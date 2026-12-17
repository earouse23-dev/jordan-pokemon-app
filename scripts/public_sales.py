"""Collect finalized marketplace trades independently of Mica's pricing providers.

A treasury mention locates candidates. Each purchase requires a successful market
instruction, verified payments and transfer of the same collectible.
"""
import argparse
import base64
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from receipt_catalog import issue_identity, release_identity, special_identity

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_DB = ROOT / "benchmarks/private/public-sales.sqlite3"
RPC = "https://api.mainnet-beta.solana.com"
METADATA = "https://nft.collectorcrypt.com/metadata/"
RATE = "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@"
BLENDED_RATES = "https://api.frankfurter.dev/v2/rates"
PROGRAM = "CcmRKTuZCGJBWQwMHvDYApBRvSZNHqGJXkznqpDTSQUr"
MARKET = "4cPGpxA6CQgMmvr5MAVA4ApyW7T8oT6nkFdw9J4MVV3k"
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
# v5 Market PDA (treasury at byte 109), and its mainnet USDC token account.
TREASURY = "8373hLiAEXxaJ3oV7SRzx4KHwurEg9rEG98tUPj1sdtX"
FEE_ACCOUNT = "8YgmKPVmnnf4emLHVTbbyJKDXBLHWnf6NoajF6ELQRZK"
TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
CORE = "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
COLLECTION = "CCryptUfeFSZ3Fgc9FLeKrhLVAP67FSqi1GuVoj9CRac"
MAGIC = "M2mx93ekt1fmXSVkTrUL9xVFHkmME8HTUi5Cyc5aF7K"
AUTHORITY = "1BWutmTvYPwDtmw9abTkS4Ssr8no61spGAvW1X6NDix"
MAGIC_SALE = hashlib.sha256(b"global:core_execute_sale_v2").digest()[:8]
TENSOR = "TCMPhJdwDryooaGtiocG1u3xcYbRpiJzb283XfCZsDp"
TENSOR_ESCROW = "TSWAPaqyCSx2KABk68Shruf4rp7CxcNi8hAsbdwmHbN"
TENSOR_BUY, TENSOR_BID, TENSOR_EVENT = (hashlib.sha256(("global:" + name).encode()).digest()[:8]
                                        for name in ("buy_core", "take_bid_core", "tcomp_noop"))
SYSTEM = "11111111111111111111111111111111"
ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
MINT = re.compile(r"[1-9A-HJ-NP-Za-km-z]{32,44}")
SIGNATURE = re.compile(r"[1-9A-HJ-NP-Za-km-z]{85,88}")
TRADES = {
    hashlib.sha256(("global:" + verb + asset).encode()).digest()[:8]: (verb, asset)
    for verb in ("buy_", "accept_offer_for_", "accept_offer_for_listed_")
    for asset in ("core", "pnft", "nft")
}


def unpack(value, limit=30):
    if not isinstance(value, str) or len(value) > limit:
        return b""
    number = 0
    for char in value:
        digit = ALPHABET.find(char)
        if digit < 0:
            return b""
        number = number * 58 + digit
    return bytes(len(value) - len(value.lstrip("1"))) + number.to_bytes((number.bit_length() + 7) // 8, "big")


def transfers(instructions, balances, buyer, seller, mint, kind, direct, price):
    payments = {}
    sources = set()
    received = 0
    for ix in instructions:
        accounts = ix.get("accounts", [])
        if (kind == "core" and ix.get("programId") == CORE and unpack(ix.get("data")) == b"\x0e\x00"
                and accounts[:2] == [mint, COLLECTION] and accounts[4:5] == [buyer]):
            received += 1
        if ix.get("programId") != TOKEN:
            continue
        parsed = ix.get("parsed", {})
        if parsed.get("type") not in ("transfer", "transferChecked"):
            continue
        info = parsed["info"]
        source, dest = info["source"], info["destination"]
        units = int(info.get("amount") or info["tokenAmount"]["amount"])
        origin, destination = balances.get(source), balances.get(dest)
        if not origin or not destination or origin[0] != destination[0] or units <= 0:
            return False
        if origin[0] == mint and kind != "core":
            if units != 1 or origin[1] != seller or destination[1] != buyer:
                return False
            received += 1
        elif origin[0] == USDC and ix.get("stackHeight") == 2:
            if direct and origin[1] != buyer:
                return False
            if dest == FEE_ACCOUNT and destination[1] == TREASURY:
                payee = "fee"
            elif destination[1] == seller:
                payee = "seller"
            else:
                return False
            if payee in payments or source == dest:
                return False
            payments[payee] = units
            sources.add(source)
        else:
            return False
    return (received == 1 and len(sources) == 1 and set(payments) == {"fee", "seller"}
            and sum(payments.values()) == price and payments["fee"] <= price * 2 // 100)


def magic_sale(accounts, data, instructions):
    # Restrict to the observed single-card Core order. Buyer fees and creator
    # royalties appear as separate escrow transfers and are not the sale price.
    if (len(data) != 21 or data[:8] != MAGIC_SALE or len(accounts) < 22 or
            accounts[4] != AUTHORITY or accounts[13:16] != [CORE, SYSTEM, COLLECTION] or
            accounts[21] != TREASURY or accounts[0] != accounts[1] or accounts[1] == accounts[2]):
        return None
    buyer, seller, mint, fees, escrow = (accounts[i] for i in (1, 2, 5, 7, 10))
    amount = int.from_bytes(data[8:16], "little")
    if (not MINT.fullmatch(mint) or not 0 < amount <= 10**14 or
            len(set([seller, buyer, fees, escrow, TREASURY])) != 5):
        return None
    payments, received = {}, 0
    for ix in instructions:
        if ix.get("stackHeight") != 2:
            continue
        if ix.get("programId") == CORE and unpack(ix.get("data")) == b"\x0e\x00":
            keys = ix.get("accounts", [])
            if keys[:2] != [mint, COLLECTION] or keys[4:5] != [buyer]:
                return None
            received += 1
        elif ix.get("programId") == SYSTEM and ix["parsed"]["type"] == "transfer":
            info = ix["parsed"]["info"]
            if info["source"] != escrow or info["destination"] in payments:
                return None
            payments[info["destination"]] = info["lamports"]
        else:
            return None
    if (received == 1 and payments == {seller: amount, TREASURY: amount * 2 // 100, fees: amount * 2 // 100}):
        return dict(mint=mint, currency="SOL", lamports=amount, saleType="purchase")
    return None


def tensor_sale(accounts, data, instructions, deltas):
    # Only a single settled Core asset. The outer instruction contains a limit
    # including fees. The exact principal is in the program's Taker event.
    bid = data[:8] == TENSOR_BID
    if len(data) != 16 or data[:8] not in (TENSOR_BID, TENSOR_BUY):
        return None
    if bid:
        if len(accounts) != 18 or accounts[9:14] != [COLLECTION, CORE, SYSTEM, TENSOR, TENSOR_ESCROW]:
            return None
        seller, buyer, mint, payer = (accounts[i] for i in (1, 3, 8, 6))
    else:
        if len(accounts) != 15 or accounts[3] != COLLECTION or accounts[10:14] != [CORE, TENSOR, SYSTEM, TENSOR]:
            return None
        seller, buyer, mint, payer = (accounts[i] for i in (6, 4, 2, 5))
    if accounts[-1] != TREASURY or buyer == seller or not MINT.fullmatch(mint):
        return None
    inner = [ix for ix in instructions if ix.get("stackHeight") == 2]
    expected = [CORE, TENSOR, TENSOR_ESCROW] if bid else [TENSOR, CORE] + [SYSTEM] * 5
    if [ix.get("programId") for ix in inner] != expected:
        return None
    transfer, noop = inner[:2] if bid else inner[1::-1]
    if (transfer["accounts"][:2] != [mint, COLLECTION] or transfer["accounts"][4:5] != [buyer] or
            unpack(transfer.get("data")) != b"\x0e\x00" or noop["accounts"] != [accounts[2 if bid else 1]]):
        return None
    event = unpack(noop["data"], 260)
    # Borsh TakeEvent v1 with no optional fields or SPL currency, one asset ID.
    if (len(event) != (187 if bid else 155) or event[:9] != TENSOR_EVENT + b"\x01" or
            event[9:41] != unpack(seller if bid else buyer, 44) or event[41] != int(bid) or
            event[-80:-78] != b"\0\0" or event[-34:-32] != b"\0\x01" or event[-32:] != unpack(mint, 44)):
        return None
    amount, _, fee, taker, maker, royalty = struct.unpack("<QI4Q", event[-78:-34])
    if (not 0 < amount <= 10**14 or royalty != amount * 2 // 100 or fee + taker + maker != amount * 2 // 100
            or deltas.get(TREASURY) != royalty or deltas.get(accounts[0]) != fee):
        return None
    if bid:
        if deltas.get(payer) != -amount or deltas.get(seller) != amount - fee - taker - maker - royalty:
            return None
    else:
        payments = Counter()
        for ix in inner[2:]:
            parsed = ix["parsed"]
            if parsed["type"] != "transfer" or parsed["info"]["source"] != payer:
                return None
            payments[parsed["info"]["destination"]] += parsed["info"]["lamports"]
        if (payments[seller] != amount or payments[TREASURY] != royalty or
                sum(payments.values()) != amount + fee + maker + taker + royalty):
            return None
    return dict(mint=mint, venue="tensor", currency="SOL", lamports=amount, saleType="offer" if bid else "purchase")


def settled_trades(tx, signature, now):
    """Return only per-instruction purchases. Bundled transactions may have unrelated transfers."""
    meta = tx["meta"]
    when = tx["blockTime"]
    if (meta["err"] is not None or not SIGNATURE.fullmatch(signature) or
            tx["transaction"]["signatures"][0] != signature or type(when) is not int or
            not 1609459200 <= when <= now + 60):
        return []
    message = tx["transaction"]["message"]
    balances = {}
    for account in (meta.get("preTokenBalances") or []) + (meta.get("postTokenBalances") or []):
        key = message["accountKeys"][account["accountIndex"]]["pubkey"]
        entry = account["mint"], account["owner"]
        if balances.setdefault(key, entry) != entry:
            return []
    inner = {row["index"]: row["instructions"] for row in meta["innerInstructions"]}
    purchases = []
    for index, ix in enumerate(message["instructions"]):
        program = ix.get("programId")
        if program not in (PROGRAM, MAGIC, TENSOR) or f"Program {program} success" not in (meta["logMessages"] or []):
            continue
        data = unpack(ix.get("data"))
        event = dict(id=f"{signature}:{index}", soldAt=datetime.fromtimestamp(
            when, timezone.utc).isoformat().replace("+00:00", "Z"))
        if program in (MAGIC, TENSOR):
            if program == TENSOR:
                deltas = {key["pubkey"]: after - before for key, before, after in
                          zip(message["accountKeys"], meta["preBalances"], meta["postBalances"])}
                # Exclude the separate network fee paid by the first signer.
                deltas[message["accountKeys"][0]["pubkey"]] += meta["fee"]
                receipt = tensor_sale(ix["accounts"], data, inner.get(index, []), deltas)
            else:
                receipt = magic_sale(ix["accounts"], data, inner.get(index, []))
            if receipt:
                purchases.append(dict(event, **receipt))
            continue
        if len(data) != 16 or data[:8] not in TRADES:
            continue
        verb, kind = TRADES[data[:8]]
        price = int.from_bytes(data[8:], "little")
        accounts = ix["accounts"]
        direct = verb == "buy_"
        listed = verb == "accept_offer_for_listed_"
        if len(accounts) < 14 or accounts[5 if listed else 4] != MARKET or not 0 < price <= 10**14:
            continue
        buyer, seller = accounts[:2] if direct else accounts[1::-1]
        mint = accounts[7 if listed else 6 if direct else 5]
        if (buyer == seller or not MINT.fullmatch(mint) or USDC not in accounts or
                FEE_ACCOUNT not in accounts or TREASURY not in accounts):
            continue
        if transfers(inner.get(index, []), balances, buyer, seller, mint, kind, direct, price):
            purchases.append(dict(event, mint=mint, currency="USDC", micros=price,
                                  saleType="purchase" if direct else "offer"))
    return purchases


def traits_for(data):
    facts = {}
    for attribute in data["attributes"]:
        key, val = attribute["trait_type"], attribute["value"]
        if type(key) is not str or not isinstance(val, (str, int, float)):
            continue
        if key in facts and facts[key] != str(val).strip():
            return {}
        facts[key] = str(val).strip()
    if (facts.get("Category") not in ("Pokémon", "Pokemon") or facts.get("Type") != "Card" or
            facts.get("Status") not in ("Valid", "Burned") or facts.get("Autographed", "").lower() != "false"):
        return {}
    # No photos, wallet owners, certificate numbers, asking prices or insured values.
    return {k: facts.get(k, "") for k in ("Year", "Card Name", "Set", "Serial Number", "Parallel", "Subset",
                                          "Authenticated", "The Grade", "Grading Company", "Gemrate Grade")}


# A number never overrides a conflicting printed label. In particular a CGC
# Perfect, Pristine and Gem Mint slab must be three distinct comparisons.
# https://www.cgccards.com/card-grading/grading-scale/
# https://www.psacard.com/gradingstandards
PRINTED_GRADES = {
    "10": {"GEM MT", "GEM MINT"}, "9.5": {"MINT+"}, "9": {"MINT"},
    "8.5": {"NM MT+", "NM/MINT+"}, "8": {"NM MT", "NM/MINT"},
    "7.5": {"NM+", "NEAR MINT+"}, "7": {"NM", "NEAR MINT"},
    "6.5": {"EX MT+", "EX/NM+"}, "6": {"EX MT", "EX/NM"},
    "5.5": {"EX+", "EXCELLENT+"}, "5": {"EX", "EXCELLENT"},
    "4.5": {"VG EX+", "VG/EX+"}, "4": {"VG EX", "VG/EX"},
    "3.5": {"VG+", "VERY GOOD+"}, "3": {"VG", "VERY GOOD"},
    "2.5": {"GOOD+"}, "2": {"GOOD"}, "1.5": {"FAIR"}, "1": {"PR", "POOR"},
}


def grade_of(facts):
    company = facts["Grading Company"].upper()
    company = {"BECKETT": "BGS"}.get(company, company)
    grade = facts["The Grade"].upper().replace("-", " ")
    secondary = facts.get("Gemrate Grade", "").lower()
    if not company and not grade and not secondary and facts["Authenticated"].lower() == "false":
        return "RAW", "0", ""
    if company not in {"PSA", "BGS", "CGC", "TAG", "SGC", "ACE", "GSG", "DSG", "KSA", "PGS"} or facts["Authenticated"].lower() != "true":
        return None
    match = re.fullmatch(r"([A-Z /+]+? )?(10|[1-9](?:\.[05])?|10\.0)", grade)
    if not match:
        return None
    number = match[2].removesuffix(".0")
    label = (match[1] or "").strip()
    qualifier = ""
    if company == "PSA" and number == "9.5":
        return None
    if number == "10" and company in ("CGC", "BGS"):
        labels = ({"GEM MINT": "", "GEM MT": "", "PRISTINE": "pristine", "PERFECT": "perfect"}
                  if company == "CGC" else {"PRISTINE": "pristine", "BLACK LABEL": "black label"})
        qualifier = labels.get(label)
        if qualifier is None:
            return None
    elif number == "9.5" and company == "BGS":
        if label and label not in ("GEM MINT", "GEM MT"):
            return None
    elif label and label not in PRINTED_GRADES[number]:
        return None
    code = "g" + number.replace(".", "_")
    allowed = {"pristine": {"g10pristine", "g10p"}, "perfect": {"g10perfect"},
               "black label": {"g10black", "g10blacklabel"}}.get(qualifier, {code})
    if secondary and secondary not in allowed:
        return None
    return company, number, qualifier


# English releases that never had a First Edition run. In particular, never
# infer this for the original 1999 Base Set or a Japanese printing.
# https://www.poke-life.com/research/first-edition-pokemon-cards/
SINGLE_EDITION = {
    "game base ii": ("2000", "Base Set 2", 130),
    "base set 2": ("2000", "Base Set 2", 130),
    "legendary collection": ("2002", "Legendary Collection", 110),
    "expedition": ("2002", "Expedition Base Set", 165),
    "expedition base set": ("2002", "Expedition Base Set", 165),
}

CATALOG = json.loads((ROOT / "scripts/card-finishes.json").read_bytes())
PRINTINGS = CATALOG["sets"]


def verified_finish(series, name, number, year, edition):
    """An unknown edition must never become a standard printing by default."""
    title = re.sub(r"^pok[eé]mon | 1st edition$", "", series.casefold())
    title = re.sub(r"^(?:sword (?:and|&) shield|xy) ", "", title)
    title = {"game":"base set", "rocket":"team rocket", "go":"pokemon go",
             "ex fire red & leaf green":"ex firered & leafgreen"}.get(title, title)
    entry = PRINTINGS.get(title)
    numerator, _, total = number.partition("/")
    if (not entry or year != entry[0] or not numerator.isdecimal() or
            (total and total != str(entry[1]))):
        return None
    printing = entry[3].get(f"{edition}.{int(numerator)}")
    def key(value):
        return re.sub(r"-ex$", " ex", value.casefold().replace("’", "'"))
    if not printing or key(printing[0]) != key(name):
        return None
    return entry[2], printing[1]


def card_identity(facts):
    """Map only explicit language/printing evidence. Keep unsupported lots in the archive."""
    grade = grade_of(facts)
    if not grade or not re.fullmatch(r"(?:19|20)\d{2}", facts["Year"]):
        return None
    ordinary = standard_identity(facts, grade)
    if ordinary or grade[0] not in ("PSA", "CGC", "BGS"):
        return ordinary
    if any(len(facts[k]) > 128 for k in ("Set", "Serial Number", "Card Name", "Parallel", "Subset")):
        return None
    recovered = (issue_identity(CATALOG["issues"], facts, grade[0]) or
                 release_identity(CATALOG["releases"], facts, grade[0]) or
                 special_identity(CATALOG["specials"], facts))
    if not recovered:
        return None
    serial, card = recovered
    company, value, qualifier = grade
    key = ".".join((card["language"], serial, company.lower(), value))
    return key, dict(**card, grader=company, grade=value, qualifier=qualifier, printingSource="cardcorpus")


def standard_identity(facts, grade):
    company, value, qualifier = grade
    name = facts["Card Name"]
    series = facts["Set"]
    number = facts["Serial Number"].upper()
    if (not name or not series or max(map(len, [name, series, facts["Parallel"]])) > 128 or
            not re.fullmatch(r"[A-Z]{0,4}\d{1,4}[A-Z]?(?:/[A-Z]{0,4}\d{1,4})?", number)):
        return None
    tokens = f" {series.casefold()} "
    languages = {"japanese": "ja", "jpn": "ja", "german": "de", "deutsch": "de", "english": "en",
                 "en": "en", "french": "fr", "italian": "it", "spanish": "es", "portuguese": "pt",
                 "korean": "ko", "thai": "th", "indonesian": "id", "simplified chinese": "zh-cn",
                 "traditional chinese": "zh-tw"}
    found = {languages[k] for k in re.findall(r"\b(?:" + "|".join(languages) + r")\b", tokens)}
    if len(found) > 1 or ("chinese" in tokens and not found.intersection({"zh-cn", "zh-tw"})):
        return None
    if found:
        language = found.pop()
    elif company == "PSA" and re.fullmatch(r"pok[eé]mon (?:game base ii|legendary collection|expedition)", series, re.I):
        language = "en"
    elif (company == "PSA" and re.match(r"^pok[eé]mon (?:game$|jungle$|rocket$|fossil$|gym |neo |ex |heartgold & soulsilver |(?:sun (?:&|and) moon|sword (?:&|and) shield|xy|swsh|black (?:&|and) white|celebrations)\b)", tokens.strip())):
        language = "en"
    else:
        return None
    detail = (" | ".join((series, name, facts["Parallel"], facts["Subset"]))).casefold()
    if re.search(r"\b(?:stamp(?:ed)?|staff|promo[s]?|pok[eé]mon center|misprint|error|jumbo|deck|non tcg|signed|prerelease|metal|world championships?|sample|no rarity|4th print|cosmo[s]?|edition [a-z])\b", detail):
        return None
    edition = "first_edition" if re.search(r"\b(?:1st|first) ed(?:ition)?\b", detail) else "shadowless" if "shadowless" in detail else "unlimited"
    if "unlimited" in detail and edition != "unlimited":
        return None
    title = re.sub(r"^pok[eé]mon |(?: -)? english$", "", series.casefold())
    single = SINGLE_EDITION.get(title) if language == "en" else None
    if single:
        year, series, count = single
        numerator, _, denominator = number.partition("/")
        if (facts["Year"] != year or edition != "unlimited" or not numerator.isdecimal()
                or not 1 <= int(numerator) <= count or (denominator and denominator != str(count))):
            return None
    elif edition == "unlimited" and int(facts["Year"]) <= (2016 if language == "ja" else 2002) and "unlimited" not in detail:
        return None
    parallel = re.sub(r"\s+", " ", facts["Parallel"].casefold().replace("(", "").replace(")", "")).strip()
    if edition == "shadowless" and language == "en" and facts["Year"] == "1999" and title in ("game", "base set (shadowless)"):
        series = "Base Set"
        if parallel == "shadowless":
            parallel = "base"
    special = ""
    evidence = {}
    if re.fullmatch(r"(?:master|pok[eé]) ?ball(?: reverse holo(?:foil)?)?", parallel):
        special = "master ball" if "master" in parallel else "poke ball"
        finish = "reverse_holofoil"
    elif parallel in ("reverse holo", "reverse foil", "reverse holofoil", "rev. foil") or (
            parallel in ("", "base") and re.search(r"[- ](?:rev\.foil|reverse foil)$", name, re.I)):
        finish = "reverse_holofoil"
    elif parallel in ("holo", "holofoil", "holo rare", "special illustration rare holo", "special illustration rare",
                      "illustration rare", "illustration rare holo", "art rare", "art rare holo", "special art rare", "character rare holo",
                      "super rare", "super rare holo", "special art rare holo", "ultra rare holo", "full art holo",
                      "double rare holo", "mega attack rare", "mega attack rare holo", "rare holo", "holo-1st edition",
                      "rainbow rare holo", "hyper rare holo", "secret rare holo", "trainer gallery holo", "galarian gallery holo"):
        finish = "holofoil"
    elif re.match(r"^(full art|fa)/", name, re.I) and parallel in ("base", "secret", "full art", "ultra rare"):
        finish = "holofoil"
    elif parallel == "ultra rare" and int(facts["Year"]) >= 2017 and re.search(r" (?:v|vmax|vstar|gx|ex)$", name, re.I):
        finish = "holofoil"
    elif parallel in ("", "base", "1st edition", "unlimited"):
        if re.search(r"[- ]holo$", name, re.I) or (int(facts["Year"]) >= 2017 and
                re.search(r" (?:vmax|vstar|gx|ex|sar)$", name, re.I)):
            finish = "holofoil"
        elif facts["Subset"].lower() in ("common", "uncommon"):
            finish = "non_holo"
        else:
            match = verified_finish(series, name, number, facts["Year"], edition) if (
                language == "en" and company == "PSA" and not facts["Subset"].strip()) else None
            if not match:
                return None
            series, finish = match
            evidence["printingSource"] = "cardcorpus"
    elif parallel in ("non holo", "non-holo", "non holofoil"):
        finish = "non_holo"
    else:
        return None
    language_label = "(?:" + "|".join(languages) + ")"
    series = re.sub(r"^(?:pok[eé]mon\s+)?(?:" + language_label + r"\s+)?", "", series, flags=re.I)
    series = re.sub(r"^(?:[a-z0-9]{1,6} en|(?:s|sv|sm|m|xy|bw)\d+[a-z]?)\s*-\s*", "", series, flags=re.I)
    series = re.sub(r"(?:\s+-)?\s+" + language_label + "$", "", series, flags=re.I)
    series = re.sub(r"\s+-\s+(?:[a-z0-9]{1,6}(?: en)?|1st edition|unlimited)$", "", series, flags=re.I)
    series = series.partition(" | ")[0].strip()
    if language == "en" and series in ("Game", "Rocket", "GO"):
        series = {"Game": "Base Set", "Rocket": "Team Rocket", "GO": "Pokémon GO"}[series]
    name = re.sub(r"^(?:full art|fa)/|[- ](?:holo|rev\.foil|reverse foil|sar)$", "", name, flags=re.I).strip()
    if not series or not name:
        return None
    local = number.partition("/")[0].lower()
    local = str(int(local)) if local.isdecimal() else local
    key = ".".join((language, local, company.lower(), value))
    return key, dict(name=name, set=series, number=number, year=int(facts["Year"]), language=language,
                     finish=finish, edition=edition, special=special, grader=company, grade=value, qualifier=qualifier, **evidence)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Network:
    """Public, fixed origins. Never use an app token or follow a remote data URL."""
    def __init__(self):
        self.opener = build_opener(NoRedirect)
        self.last = {}

    def request(self, host, payload=None, path=""):
        wait = (3.2 if host == RPC else 1.0) - (time.monotonic() - self.last.get(host, -100))
        if wait > 0:
            time.sleep(wait)
        self.last[host] = time.monotonic()
        request = Request(host + path, json.dumps(payload).encode() if payload else None,
                          {"Content-Type": "application/json", "Accept": "application/json",
                           "User-Agent": "Mica public marketplace research/1.0"})
        with self.opener.open(request, timeout=15) as response:
            body = response.read(1_048_577)
        if len(body) > 1_048_576:
            raise ValueError("Public response too large")
        return json.loads(body)

    def rpc(self, method, params):
        response = self.request(RPC, dict(jsonrpc="2.0", id=1, method=method, params=params))
        if not isinstance(response, dict) or response.get("error") or response.get("result") is None:
            raise ValueError("No finalized result")
        return response["result"]

    def metadata(self, mint):
        if not MINT.fullmatch(mint):
            raise ValueError("Invalid mint")
        return self.request(METADATA, path=mint)

    def rate(self, day, currency):
        if currency not in ("SOL", "USDC") or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
            raise ValueError("Invalid settlement date")
        data = self.request(RATE, path=day + "/v1/currencies/" + currency.lower() + ".min.json")
        rate = data[currency.lower()]["usd"]
        low, high = (0.95, 1.05) if currency == "USDC" else (0.01, 10000)
        if data.get("date") != day or type(rate) not in (float, int) or not low <= rate <= high:
            raise ValueError("No reliable rate for this sale day")
        return rate

    def missing_rate(self, day, currency):
        """Only for a missing daily release. Reject stale or carried-forward base rates."""
        if currency not in ("SOL", "USDC") or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
            raise ValueError("Invalid rate request")
        datetime.strptime(day, "%Y-%m-%d")
        rows = self.request(BLENDED_RATES, path=f"?date={day}&base={currency}&quotes=USD&expand=providers")
        if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
            raise ValueError("Expected a single rate")
        row = rows[0]
        rate, providers = row.get("rate"), row.get("providers")
        low, high = (0.95, 1.05) if currency == "USDC" else (0.01, 10000)
        if (row.get("date") != day or row.get("base") != currency or row.get("quote") != "USD" or
                type(rate) not in (int, float) or not low <= rate <= high or
                not isinstance(providers, list) or not providers or
                any(not isinstance(p, dict) or p.get("date") != day or not p.get("key") for p in providers)):
            raise ValueError("No same-day blended rate")
        return rate, json.dumps(providers, allow_nan=False)


SCHEMA = """
create table if not exists daily_rates (day text, currency text, rate real not null, primary key(day,currency));
create table if not exists blended_rate_audit (
    day text, currency text, components text not null, primary key(day,currency)
);
create table if not exists cursors (name text primary key, signature text not null);
create table if not exists signatures (
    signature text primary key, sold_at integer not null, status text not null default 'pending',
    attempts integer not null default 0, retry_at integer not null default 0
);
create index if not exists work on signatures(status, sold_at desc);
create table if not exists sales (
    event_id text primary key, sale text not null, facts text not null,
    published_hash text
);
"""


def discover(db, net, backfill, queue_target=None):
    """Persist candidate pages before moving cursors. A busy day may span multiple pages."""
    state = dict(db.execute("select name, signature from cursors"))
    head, tail = state.get("head"), state.get("tail")
    cursor = state.get("catchup")
    newest = state.get("next_head")
    added = 0

    def page(before, until=None):
        nonlocal added
        options = {"commitment": "finalized", "limit": 1000}
        if before:
            options["before"] = before
        if until:
            options["until"] = until
        rows = net.rpc("getSignaturesForAddress", [TREASURY, options])
        if not isinstance(rows, list) or len(rows) > 1000 or any(
                not SIGNATURE.fullmatch(row["signature"]) or row["confirmationStatus"] != "finalized"
                or type(row["blockTime"]) is not int for row in rows):
            raise ValueError("Invalid signature page")
        with db:
            added += db.executemany("insert or ignore into signatures(signature, sold_at) values (?,?)",
                                    [(r["signature"], r["blockTime"]) for r in rows if r["err"] is None]).rowcount
        return rows

    def save(key, signature):
        db.execute("insert or replace into cursors values(?,?)", (key, signature))

    for _ in range(5):
        rows = page(cursor, head)
        if not head and not rows:
            raise ValueError("Empty first page")
        newest = newest or (rows and rows[0]["signature"]) or head
        with db:
            if not tail:
                tail = rows[-1]["signature"]
                save("tail", tail)
            if not head or len(rows) < 1000:
                save("head", newest)
                db.execute("delete from cursors where name in ('next_head','catchup')")
                break
            cursor = rows[-1]["signature"]
            save("catchup", cursor)
            save("next_head", newest)
    for _ in range(backfill):
        # Always scan forward first. Don't keep growing the historical queue
        # when it already covers the next two runs. Deferred rows don't count.
        if queue_target and db.execute(
                "select count(*) from signatures where status='pending' and retry_at<=?",
                (int(time.time()),)).fetchone()[0] >= queue_target:
            break
        rows = page(tail)
        if not rows:
            break
        tail = rows[-1]["signature"]
        with db:
            save("tail", tail)
    return added


def ingest(db, net, limit, backfill=0):
    counts = Counter()
    now = int(time.time())
    counts["queued"] = discover(db, net, backfill, queue_target=2 * limit)
    work = db.execute("select signature, sold_at from signatures where status='pending' and retry_at<=? "
                      "order by sold_at desc limit ?", (now, limit)).fetchall()
    counts.update(verify_transactions(db, net, work, now))
    return counts


def verify_transactions(db, net, work, now):
    """Settle a bounded queue using exactly the same proof for live and older events."""
    counts = Counter()
    for signature, timestamp in work:
        try:
            tx = net.rpc("getTransaction", [signature, {"encoding": "jsonParsed",
                         "maxSupportedTransactionVersion": 1, "commitment": "finalized"}])
            if tx["blockTime"] != timestamp:
                raise ValueError("Mismatch in settlement time")
            events = settled_trades(tx, signature, now)
            results = []
            for sale in events:
                facts = traits_for(net.metadata(sale["mint"]))
                if facts:
                    results.append((sale["id"], json.dumps(sale), json.dumps(facts)))
            with db:
                counts["pokemon"] += db.executemany(
                    "insert or ignore into sales(event_id,sale,facts) values(?,?,?)", results).rowcount
                db.execute("update signatures set status=? where signature=?",
                           ("settled" if events else "not_a_purchase", signature))
            counts["checked"] += 1
            counts["settled"] += len(events)
            counts["other"] += len(events) - len(results)
        except (HTTPError, OSError, ValueError, TypeError, KeyError, IndexError, AttributeError) as error:
            code = getattr(error, "code", None)
            counts["deferred"] += 1
            with db:
                db.execute("update signatures set attempts=attempts+1, retry_at=? + min(86400*7, 3600*(1 << min(attempts, 8))) where signature=?",
                           (int(time.time()), signature))
            # A provider throttle ends this run. Keep the queue for the next scheduled window.
            if code in (401, 403, 429) or counts["deferred"] >= 5:
                counts["paused"] += 1
                break
    counts["pending"] = db.execute("select count(*) from signatures where status='pending'").fetchone()[0]
    return counts


def collect_rates(db, net):
    # A missing or depegged daily rate leaves the sale in its native currency only.
    days = db.execute("""select distinct substr(json_extract(sale,'$.soldAt'),1,10), json_extract(sale,'$.currency')
                         from sales except select day,currency from daily_rates order by 1 desc limit 16""").fetchall()
    for day, currency in days:
        try:
            audit = None
            try:
                rate = net.rate(day, currency)
            except HTTPError as error:
                if error.code != 404:
                    raise
                rate, audit = net.missing_rate(day, currency)
            with db:
                written = db.execute("insert or ignore into daily_rates values(?,?,?)", (day, currency, rate))
                if written.rowcount and audit:
                    db.execute("insert into blended_rate_audit values(?,?,?)", (day, currency, audit))
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
            if getattr(error, "code", None) in (401, 403, 429):
                break


def archived_sales(db):
    # Do not keep a SELECT cursor open across a remote batch. An overlapping
    # import needs to commit while the publisher waits for acknowledgement.
    last = 0
    upper = db.execute("select coalesce(max(rowid),0) from sales").fetchone()[0]
    while last < upper:
        page = db.execute("select rowid,event_id,sale,facts,published_hash from sales "
                          "where rowid>? and rowid<=? order by rowid limit 500", (last, upper)).fetchall()
        if not page:
            break
        last = page[-1][0]
        for row in page:
            yield row[1:]


def projection(db):
    rates = {(day, currency): rate for day, currency, rate in db.execute("select * from daily_rates")}
    blended = set(db.execute("select day,currency from blended_rate_audit")) if db.execute(
        "select 1 from sqlite_master where type='table' and name='blended_rate_audit'").fetchone() else set()
    for event_id, sale, facts, published in archived_sales(db):
        identity = card_identity(json.loads(facts))
        if identity:
            key, card = identity
            record = dict(json.loads(sale), **card)
            if card.get("printingSource") == "cardcorpus" and card["year"] > int(record["soldAt"][:4]):
                continue
            record.setdefault("venue", "magiceden" if record["currency"] == "SOL" else "collectorcrypt")
            rate_key = (record["soldAt"][:10], record["currency"])
            record["usdRate"] = rates.get(rate_key)
            if rate_key in blended:
                record["usdRateSource"] = "frankfurter"
            digest = key + "|" + hashlib.sha256(json.dumps(record, sort_keys=True).encode()).hexdigest()
            yield key, record, digest, published


def publication_sql(batch):
    # The only variable in the SQL is base64. Neither traits nor source strings become SQL.
    encoded = base64.b64encode(json.dumps(batch, separators=(",", ":")).encode()).decode("ascii")
    return f"""
with payload as (
  select encode(sha256(convert_to('public-sales:v1:' || key, 'utf8')), 'hex') as bucket, value as events
  from jsonb_each(convert_from(decode('{encoded}', 'base64'), 'utf8')::jsonb)
  where key ~ '^[a-z]{{2}}(-[a-z]{{2}})?[.][a-z0-9]{{1,9}}[.][a-z]{{3}}[.][0-9]{{1,2}}([.]5)?$'
), written as (
  insert into public.provider_response_cache(cache_key,body,fetched_at,expires_at)
  select bucket,jsonb_strip_nulls(events),now(),now()+interval '1 day' from payload
  on conflict (cache_key) do update set body=jsonb_strip_nulls(provider_response_cache.body ||
      (select events from payload where bucket=excluded.cache_key)),
      fetched_at=excluded.fetched_at, expires_at=excluded.expires_at
  returning cache_key
)
select count(*) as buckets from written;
"""


def publish_batch(batch):
    send_cache_sql(publication_sql(batch), len(batch))


def send_cache_sql(sql, expected):
    cli = shutil.which("supabase") or "/opt/homebrew/bin/supabase"
    target = (ROOT / "supabase/.temp/project-ref").read_text().strip()
    if target != "kdkzdflrxajfdcithrfj":
        raise ValueError("Unexpected Supabase project")
    with tempfile.NamedTemporaryFile(mode="w", suffix=".sql") as query:
        query.write(sql)
        query.flush()
        process = subprocess.run([cli, "db", "query", "--linked", "--file", query.name, "-o", "json"],
                                 cwd=ROOT, capture_output=True, timeout=75, check=False)
    result = json.loads(process.stdout) if process.returncode == 0 else []
    rows = result.get("rows") if isinstance(result, dict) else result
    if rows != [{"buckets": expected}]:
        raise ValueError("Market cache publication not acknowledged")


def publish(db, send=publish_batch):
    batch, changes = {}, []
    counts = Counter()
    # An event moving between grades must retract the old assignment in the
    # same remote statement. Its local acknowledgement follows the commit.
    previous = {event: digest.partition("|")[0] for event, digest in db.execute(
        "select event_id,published_hash from sales where published_hash is not null")}

    def flush():
        if not changes:
            return
        send(batch)
        with db:
            db.executemany("update sales set published_hash=? where event_id=?", changes)
        counts["published"] += sum(bool(digest) for digest, _ in changes)
        changes.clear()
        batch.clear()

    for key, record, digest, old in projection(db):
        counts["eligible"] += 1
        prior = previous.pop(record["id"], None)
        if old == digest:
            continue
        if prior and prior != key:
            batch.setdefault(prior, {})[record["id"]] = None
            counts["retracted"] += 1
        batch.setdefault(key, {})[record["id"]] = record
        changes.append((digest, record["id"]))
        if len(changes) >= 100:
            flush()
    for event_id, key in previous.items():
        batch.setdefault(key, {})[event_id] = None
        changes.append((None, event_id))
        counts["retracted"] += 1
        if len(changes) >= 100:
            flush()
    flush()
    return counts


DAILY_LIMIT = 800


def run(db_path, limit=DAILY_LIMIT, backfill=1, publish_sales=False):
    os.umask(0o077)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(db_path, timeout=30) as db:
        db.executescript(SCHEMA)
        counts = Counter()
        try:
            if limit:
                net = Network()
                counts.update(ingest(db, net, limit, backfill))
                collect_rates(db, net)
        except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError) as error:
            counts["discovery_error_" + type(error).__name__] += 1
        counts["archived"] = db.execute("select count(*) from sales").fetchone()[0]
        if publish_sales:
            try:
                counts.update(publish(db))
            except (OSError, ValueError, KeyError, TypeError, sqlite3.Error, subprocess.SubprocessError) as error:
                counts["publication_error_" + type(error).__name__] += 1
        else:
            counts["eligible"] = sum(1 for _ in projection(db))
        print(json.dumps({"public_sales": dict(counts)}, sort_keys=True), flush=True)
        return int(any("_error_" in key or key == "paused" for key in counts))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=PUBLIC_DB)
    parser.add_argument("--limit", type=int, default=DAILY_LIMIT, help="Max finalized transactions, 0 to use archive only")
    parser.add_argument("--backfill", type=int, default=1, help="Older pages to queue after checking for new sales")
    parser.add_argument("--publish", action="store_true", help="Publish verified facts to the linked Mica project")
    args = parser.parse_args()
    if not 0 <= args.limit <= 1000 or not 0 <= args.backfill <= 4:
        parser.error("Use 0–1000 transactions and 0–4 pages")
    sys.exit(run(args.db, args.limit, args.backfill, args.publish))
