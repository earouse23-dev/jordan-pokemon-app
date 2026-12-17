"""Build the server-only CC BY 4.0 CardCorpus product map from public JSON.

Read the documented card, set and product catalogs only. No prices, images or
customer records. Histories are fetched only for a chosen product, on demand.
See https://www.cardcorpus.com/docs/download and /docs/prices.
"""
import argparse
import base64
import gzip
import hashlib
import json
from pathlib import Path
import re
from zipfile import ZipFile

from receipt_catalog import build_issues, build_releases, build_specials, dex_aliases, labeled_products

ROOT = Path(__file__).resolve().parents[1]
# Reviewed daily snapshot from github.com/cardcorpus/pokemon-card-dataset/releases.
# The offline build reads only the expected JSON members, never extracts the zip.
SNAPSHOT = "9c4500638d9a91ca84cb605ec204643f01391ec5df8a747c45103729ab1abc39"
PREFIX = "cardcorpus-dataset-2026-12-16/v1/"
CATALOGS = {"english":"en", "japanese":"ja", "zh-hans":"zh-cn", "french":"fr"}
SOURCES = {"t":"tcgplayer", "m":"cardmarket"}
MAX = 20 * 1024 * 1024


def compact(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def build(read):
    hashes = {}
    def load(path, field, catalog=None):
        body = read(path)
        if len(body) > MAX:
            raise ValueError("Oversized catalog")
        hashes[path] = hashlib.sha256(body).hexdigest()
        data = json.loads(body)
        if ((catalog and data["catalog"] != catalog) or len(data[field]) != data[field[:-1]+"Count"]):
            raise ValueError("Catalog mismatch")
        return data[field]

    sets, cards = {}, {}
    for catalog, language in CATALOGS.items():
        for row in load("sets/"+catalog+".json","sets",catalog):
            key = row["id"]
            if key in sets or not re.fullmatch(catalog + "/[a-z0-9-]{1,100}", key):
                raise ValueError("Invalid set")
            sets[key] = list(dict.fromkeys(s for s in (row["name"],row.get("englishName")) if s))
        for row in load("cards/"+catalog+".json","cards",catalog):
            key, card = row["set"], row["id"]
            if key not in sets or not key.startswith(catalog+"/") or not re.fullmatch("[a-z0-9-]{1,64}",card):
                raise ValueError("Invalid card")
            number = row.get("number",{}).get("printed") or row.get("number",{}).get("short")
            names = list(dict.fromkeys(s for s in (row["name"],row.get("englishName")) if s))
            if (key,card) in cards:
                raise ValueError("Duplicate catalog id")
            cards[key,card] = [key,card,language,number,names,sets[key]]
    # Inflate just one small block on demand, without shipping an ID map to browsers.
    blocks, primary = {}, {}
    for prefix, market in SOURCES.items():
        for sku, item in load(f"ids/{market}.json","cards").items():
            if (not re.fullmatch(r"[1-9]\d{0,9}", sku) or item["$kind"] not in ("card","variant") or
                    (item["$kind"] == "variant") != ("card" in item)):
                raise ValueError("Invalid product mapping")
            key = item["set"], item.get("card",item["id"])
            copy = item["id"] if "card" in item else None
            blocks.setdefault(prefix+str(int(sku)//1024), {})[sku] = [*cards[key],copy]
            if copy is None:
                primary.setdefault(key, prefix+sku)
    sizes = {k:sum(len(block) for name,block in blocks.items() if name.startswith(k)) for k in SOURCES}
    if sizes["t"] < 50000 or sizes["m"] < 50000:
        raise ValueError("Unexpected product coverage drop")
    # A card-level alias must not silently pin the first variant. Keep the
    # language in the key, even when different releases share a set code.
    body = read("ids/tcgdex.json")
    hashes["ids/tcgdex.json"] = hashlib.sha256(body).hexdigest()
    dex = json.loads(body)
    if sum(map(len,dex["cards"].values())) != dex["cardCount"]:
        raise ValueError("Invalid card alias count")
    count = 0
    for language in CATALOGS.values():
        for dex_id, item in dex["cards"][language].items():
            key = item["set"], item["id"]
            if (item["$kind"] != "card" or key not in primary or cards[key][2] != language or
                    not re.fullmatch(r"[A-Za-z0-9.]{1,40}-[A-Za-z0-9]{1,24}",dex_id)):
                continue
            blocks.setdefault("d."+language+"."+dex_id.split("-")[0], {})[dex_id] = primary[key]
            count += 1
    sizes["d"] = count
    return {"credit":"Product mapping adapted from CardCorpus • https://www.cardcorpus.com • CC BY 4.0",
            "sha256":hashes,"counts":sizes,
            "blocks":{name:base64.b64encode(gzip.compress(compact(b), compresslevel=6, mtime=0)).decode()
                      for name,b in blocks.items()}}


def expansions(read, catalog):
    for item in json.loads(read("sets/"+catalog+".json"))["sets"]:
        key = item["id"]
        if item["type"] not in ("expansion", "special_expansion"):
            continue
        data = json.loads(read("sets/" + key + ".json"))
        if (data["id"] != key or data["language"] != CATALOGS[catalog] or
                data["cardCount"] != len(data["cards"])):
            raise ValueError("Set identity mismatch")
        if data.get("printedTotal") and data.get("released",{}).get("date"):
            yield data


def slab_catalog(data):
    # Recent expansions without an edition split. Only ordinary, uniquely
    # printed holos. A label, stamp or second parallel makes the card ineligible.
    year = int(data["released"]["date"][:4])
    code = (data.get("code") or "").upper()
    title = data.get("englishName") or (data["name"] if data["language"] == "en" else "")
    if year < 2017 or not re.fullmatch("[A-Z0-9]{1,10}",code) or not title:
        return None
    cards = {}
    total = data["printedTotal"]
    for row in data["cards"]:
        info = row.get("number",{})
        name = row.get("englishName") or (row["name"] if data["language"] == "en" else "")
        number = info.get("short","")
        if (not name or row.get("cardType") != "pokemon" or row["set"] != data["id"] or
                row["language"] != data["language"] or not re.fullmatch(r"\d{1,4}",number) or
                not re.fullmatch(r"0*"+str(int(number))+"/0*"+str(total),info.get("printed") or "")):
            continue
        serial = str(int(number))
        variants = row["variants"]
        if serial in cards:
            cards[serial] = None
        elif len(variants) == 1 and variants[0].get("id") == variants[0].get("finish") == "holo" and (
                variants[0].get("role") == "standard" and not variants[0].get("edition")):
            cards[serial] = name
        else:
            cards[serial] = None
    if any(cards.values()):
        return [year, code, total, title, {k:v for k,v in cards.items() if v}]


def printing_map(read):
    def load_set(key):
        data = json.loads(read("sets/" + key + ".json"))
        language = {"zh-hans": "zh-Hans"}.get(data["catalog"], CATALOGS[data["catalog"]])
        if data["id"] != key or data["language"] != language or data["cardCount"] != len(data["cards"]) or any(
                row["set"] != key or row["language"] != language for row in data["cards"]):
            raise ValueError("Contradictory release or card language")
        return data

    aliases = dex_aliases(read)
    products = labeled_products(read)
    sets, slabs = {}, {}
    for catalog in ("japanese","english"):
        for data in expansions(read,catalog):
            candidates = slab_catalog(data)
            if candidates:
                slabs[data["id"]] = candidates
    for data in expansions(read,"english"):
        key = data["id"]
        unique = {}
        for row in data["cards"]:
            if row["set"] != key or row["language"] != "en":
                continue
            number = row.get("number",{}).get("short","")
            if not re.fullmatch(r"[0-9]{1,4}",number) or int(number) > data["actualTotal"]:
                continue
            for edition in ("first_edition", "shadowless", "unlimited"):
                if edition == "unlimited" and data["released"]["date"][:4] <= "2002" and key != "english/base-set-2":
                    continue
                variants = [v for v in row["variants"] if v.get("edition","unlimited") == edition]
                if len(variants) != 1:
                    continue
                v = variants[0]
                finish = {"holo":"holofoil","non_holo":"non_holo"}.get(v.get("finish"))
                if (not finish or v["role"] not in ("standard","print_run") or
                        not re.fullmatch(r"(?:(?:unlimited|shadowless|first-edition)-)?(?:non-)?holo",v["id"])):
                    continue
                serial = f"{edition}.{int(number)}"
                unique[serial] = None if serial in unique else [row["name"],finish]
        name = data["name"].casefold()
        if unique and name not in sets:
            sets[name] = [data["released"]["date"][:4],data["printedTotal"],data["name"],
                          {n:r for n,r in unique.items() if r}]
        elif name in sets:
            sets[name] = None
    return {"credit":"Printing facts adapted from CardCorpus • https://www.cardcorpus.com • CC BY 4.0",
            "sets":{k:v for k,v in sets.items() if v},"slabs":slabs, "issues":build_issues(load_set, aliases, products),
            "releases":build_releases(load_set, aliases), "specials": build_specials(load_set, products)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot",type=Path,help="Verified CardCorpus release ZIP")
    args = parser.parse_args()
    with args.snapshot.open("rb") as handle:
        digest = hashlib.sha256()
        for part in iter(lambda:handle.read(1024*1024),b""):
            digest.update(part)
        if digest.hexdigest() != SNAPSHOT:
            parser.error("Review the new CardCorpus snapshot before updating the index")
        with ZipFile(handle) as archive:
            def read(name):
                if archive.getinfo(PREFIX + name).file_size > MAX:
                    raise ValueError("Unexpected member size")
                return archive.read(PREFIX + name)
            index = build(read)
            printings = printing_map(read)
    (ROOT / "scripts/card-finishes.json").write_bytes(compact(printings) + b"\n")
    (ROOT / "lib/cardcorpus-index.json").write_bytes(compact(index) + b"\n")
    print(index["counts"],len(printings["sets"]),"sets",sum(len(row[4]) for row in printings["slabs"].values()),"slab candidates")
