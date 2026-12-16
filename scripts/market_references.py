"""Publish independent reference series, never estimates or settlement receipts.

Inputs are the CC BY TCG Prices and Tokyo Card Report downloads and the documented
anonymous Renaiss Index API. No user collection, paid provider or browser state.
"""
import base64
from collections import Counter, defaultdict
import csv
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import hashlib
import io
import json
import os
import re
import sqlite3
import subprocess
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit, urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from public_sales import ROOT, send_cache_sql

REFERENCE_DB = ROOT / "benchmarks/private/market-references.sqlite3"
STORE_FILE = "https://tcgprices.app/data/sealed-prices.csv"
TOKYO_FILE = "https://tokyocardreport.com/data/prices.json"
TOKYO_SETS = {"M4": ("Ninja Spinner", 120), "M5": ("Abyss Eye", 118),
              "M6": ("Storm Emeralda", 113), "M6a": ("30th CELEBRATION", 176)}
INDEX = "https://api.renaissos.com/v1/"
RECENT = INDEX + "trades/recent?limit=50"
MAX_BYTES = 6 * 1024 * 1024
REGIONS = {"US":"USD", "CA":"CAD", "UK":"GBP", "AU":"AUD", "EU":"EUR", "SG":"SGD"}
FINISH = {"Normal":"non_holo", "Holofoil":"holofoil", "Reverse Holofoil":"reverse_holofoil"}
CONDITION = {"Near Mint", "Lightly Played", "Moderately Played", "Heavily Played", "Damaged"}
PRODUCT = re.compile(r"[1-9][0-9]{0,9}")
CARD = re.compile(r"/card/pokemon/([a-z0-9-]{1,90})/([a-zA-Z0-9-]{1,128}-[a-f0-9]{8})")
# Set, number and label are independent of the grade in a source page's slug.
# Slab feeds require reviewed printing metadata. Never infer a foil or a grade
# from a thumbnail, an asking price or a page's default grade.
JP_PATH = "/card/pokemon/eevee-heroes/95-umbreon-vmax-psa-10-japanese-f6aea4cc"
EN_PATH = "/card/pokemon/evolving-skies/215-umbreon-vmax-psa-10-c0663a17"
SEEDS = {
    JP_PATH: dict(name="Umbreon VMAX", set="Eevee Heroes", number="95/69", language="ja", year=2021,
                  edition="unlimited", finish="holofoil", special=""),
    EN_PATH: dict(name="Umbreon VMAX", set="Evolving Skies", number="215/203", language="en", sku="246723"),
}
SLAB = {
    ("PSA", "10 Gem Mint", "PSA 10"): ("PSA", "10", ""),
    ("PSA", "9 Mint", "PSA 9"): ("PSA", "9", ""),
    ("PSA", "8 NM-MT", "PSA 8"): ("PSA", "8", ""),
    ("BGS", "10 Black Label", "BGS 10 Black Label"): ("BGS", "10", "black label"),
}
SOURCES = {"site_s": ("snkrdunk", "JPY"), "site_a": ("alt_xyz", "USD"), "tcgplayer": ("tcgplayer", "USD")}
SCHEMA = """
create table if not exists attempts(day text, feed text, primary key(day,feed));
create table if not exists catalog(path text primary key, item text not null, checked text);
create table if not exists marks(bucket text, context text, day text, amount integer, stores integer,
  primary key(bucket,context,day,amount));
create table if not exists published(bucket text primary key, digest text not null);
create table if not exists japan(bucket text primary key, series text not null);
create table if not exists slabs(path text primary key, language text, item text unique, first_seen text);
create table if not exists explored(query text primary key, checked text);
create table if not exists followed(path text, source text, checked text, primary key(path,source));
"""


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def slab_printings():
    """One ordinary finish, one catalog identity, no inference from the index price."""
    rows = json.loads((ROOT/"scripts/card-finishes.json").read_bytes())["slabs"]
    result = {}
    for ident, (year, code, total, title, cards) in rows.items():
        lang = "ja" if ident.startswith("japanese/") else "en"
        for number, name in cards.items():
            key = lang, title, number
            entry = dict(language=lang, name=name, set=title, number=number+"/"+str(total),
                         year=year, edition="unlimited", finish="holofoil", special="")
            result[key] = None if key in result else (entry, code)
    return {key:row for key,row in result.items() if row}


PRINTINGS = slab_printings()
QUERIES = sorted({f"{card['name']} {number.zfill(3)}" for (_,_,number),(card,_) in PRINTINGS.items()
                  if len(card["name"]) < 70})


def search_url(query):
    if query not in QUERIES:
        raise ValueError("Unknown catalog query")
    return INDEX + "search?" + urlencode(dict(q=query, include="cards", game="pokemon", limit=30))


def known_slab(path, card):
    if not path or not card or not CARD.fullmatch(path) or not all(k in card for k in ("number","language","set")):
        return False
    number = card["number"].split("/")[0]
    expected = PRINTINGS.get((card["language"], card["set"], number))
    return bool(expected and card == expected[0] and
                path.split("/")[-1].split("-")[0].lstrip("0") == number)


def discover_slabs(db, query, data, day):
    # Search discovers product IDs only. Index valuations include blended
    # sources and must never be published or used as transactions.
    response = json.loads(data)
    rows = response["results"]
    if response["query"] != query or not isinstance(rows,list) or len(rows) > 30:
        raise ValueError("Unexpected search response")
    found = {}
    for row in rows:
        if not isinstance(row,dict):
            continue
        lang = {"English":"en", "Japanese":"ja"}.get(str(row.get("language")))
        title, number = str(row.get("setName")), str(row.get("cardNumber")).lstrip("0")
        expected = PRINTINGS.get((lang, title, number))
        if not expected or row.get("game") != "pokemon" or row.get("type") != "POKEMON" or row.get("variation"):
            continue
        card, code = expected
        path = str(row.get("href"))
        uid = str(row.get("id"))
        if (card["name"] != row.get("name") or not known_slab(path,card) or
                not re.fullmatch(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}",uid) or
                not path.endswith("-"+uid[:8]) or "-psa-10-" not in path or
                (lang == "ja") != ("-japanese-" in path) or
                re.search(r"stamp|promo|prerelease|staff|korean|chinese|jumbo|mirror|deck|error|reverse|edition",path) or
                (row.get("company"),row.get("grade"),row.get("gradeLabel")) != ("PSA","10 Gem Mint","PSA 10") or
                ((lang == "ja" or row.get("setCode")) and str(row.get("setCode")).upper() != code)):
            continue
        found.setdefault((lang,packed(card)),set()).add(path)
    added = 0
    for (lang,item), paths in found.items():
        if len(paths) == 1:
            added += db.execute("insert or ignore into slabs values(?,?,?,?)",
                                (next(iter(paths)),lang,item,day)).rowcount
    return added


def next_slab(db, source, today):
    # The Japanese marketplace covers Japanese printings. The second
    # venue can cover both. Revisit checked cards as the catalog grows.
    return db.execute(
        "select s.path,s.item from slabs s left join followed f on f.path=s.path and f.source=? "
        "where (?='site_a' or s.language='ja') order by (f.checked is null)=?,f.checked,s.first_seen,s.path limit 1",
        (source,source,int(today.toordinal()%3 == 0))).fetchone()


def trade_url(path, source):
    if not CARD.fullmatch(path) or source not in SOURCES:
        raise ValueError("Unexpected Index route")
    return INDEX + "items/" + path.removeprefix("/card/") + "/trades?scope=all&limit=200&source=" + SOURCES[source][0]


def download(url):
    if url.startswith(INDEX+"search?"):
        fields = parse_qs(urlsplit(url).query)
        if url != search_url(fields.get("q",[""])[0]):
            raise ValueError("Unknown catalog query")
    elif url not in (STORE_FILE, TOKYO_FILE, RECENT) and not (
            url.startswith(INDEX + "items/") and
            any(url == trade_url("/card/" + url[len(INDEX + "items/"):].split("/trades?")[0], source)
                for source in SOURCES)):
        raise ValueError("Unknown public source")
    req = Request(url, headers={"User-Agent":"Mica market references/1.0", "Accept":"text/csv" if url == STORE_FILE else "application/json"})
    with build_opener(NoRedirect).open(req, timeout=20) as response:
        body = response.read(MAX_BYTES + 1)
        if response.status != 200 or len(body) > MAX_BYTES:
            raise ValueError("Invalid reference response")
        return body


def text(value, limit=120):
    return isinstance(value, str) and 0 < len(value) <= limit and value.strip() == value and value.isprintable()


def cents(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{1,8}(\.\d{1,2})?", value):
        raise ValueError("Expected decimal money")
    amount = int(Decimal(value) * 100)
    if not amount:
        raise ValueError("Expected a positive price")
    return amount


def retail_rows(data, today):
    seen = set()
    days = set()
    for row in csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True):
        if row["game"] not in ("Pokémon", "Pokémon Japan"):
            continue
        sku, market = row["tcgplayer_product_id"], row["market"]
        day = date.fromisoformat(row["date"])
        days.add(day)
        if (not PRODUCT.fullmatch(sku) or (sku, market) in seen or market not in REGIONS or
                row["currency"] != REGIONS[market] or not text(row["product"]) or not text(row["set"]) or
                not re.fullmatch(r"[1-9]\d{0,4}", row["stores_in_stock"]) or
                not re.fullmatch(r"https://tcgprices\.app/card/[a-zA-Z0-9-]{1,180}", row["url"]) or
                not 0 <= (today-day).days <= 3):
            raise ValueError("Invalid store snapshot")
        seen.add((sku, market))
        context = dict(source="tcgprices", sku=sku, name=row["product"], set=row["set"],
                       language="ja" if row["game"] == "Pokémon Japan" else "en",
                       market=market, currency=row["currency"])
        yield "sealed." + sku, context, day.isoformat(), cents(row["cheapest_store_price"]), int(row["stores_in_stock"])
    if len(days) != 1:
        raise ValueError("Missing or mixed store snapshots")


def store_tokyo(db, data, today):
    """Yuyu-tei shop quotes. A buyback or stock flag describes only the snapshot date."""
    doc = json.loads(data)
    days = doc["days"]
    updated = date.fromisoformat(doc["updated"])
    if (doc.get("license") != "https://creativecommons.org/licenses/by/4.0/" or
            doc.get("page") != "https://tokyocardreport.com/prices/" or
            not doc["source"].startswith("yuyu-tei.jp ") or
            not days or len(days) > 3660 or days[-1] != updated.isoformat() or
            days != sorted(set(days)) or any(date.fromisoformat(d).isoformat() != d for d in days) or
            not 0 <= (today - updated).days <= 3):
        raise ValueError("Unexpected Tokyo Card Report snapshot")
    seen, added = set(), 0
    for group in doc["sets"]:
        code = group["code"]
        if code not in TOKYO_SETS:
            continue
        label, maximum = TOKYO_SETS[code]
        if label != group["label"] or len(group["cards"]) != group["cardCount"]:
            raise ValueError("Incomplete shop set")
        released = date.fromisoformat(group["released"]).isoformat()
        for card in group["cards"]:
            number = card["no"]
            buy, stock, sell = card["buyback"], card["stock"], card["sell"]
            if (not re.fullmatch(r"[0-9]{3}", number) or not 1 <= int(number) <= maximum or
                    not text(card["name"]) or not (card.get("nameEn") is None or text(card["nameEn"])) or
                    not isinstance(sell, list) or len(sell) != len(days) or
                    any(a is not None and (type(a) is not int or not 0 < a < 10**10) for a in sell+[buy]) or
                    (stock not in ("◯", "×", None) and not re.fullmatch(r"[1-9]\d{0,4}", stock))):
                raise ValueError("Invalid shop price row")
            key = f"tokyo.{code.lower()}.{int(number)}"
            if key in seen:
                raise ValueError("Duplicate card")
            seen.add(key)
            existing = db.execute("select series from japan where bucket=?", (key,)).fetchone()
            prior = json.loads(existing[0]) if existing else {}
            if prior and (prior["name"] != card["name"] or prior["asOf"] > days[-1]):
                raise ValueError("Conflicting Tokyo Card Report identity or date")
            # Keep dates that have aged out of the source window. A correction
            # within the current window, including a withdrawn value, wins.
            points = {d:v for d,v in prior.get("points", []) if d < days[0]}
            points.update({d:v for d,v in zip(days, sell) if v is not None and d >= released})
            previous = dict(prior.get("points", []))
            added += sum(previous.get(d) != v for d,v in points.items())
            row = dict(source="tokyo", currency="JPY", language="ja", number=str(int(number)), code=code,
                       name=card["name"], nameEn=card.get("nameEn"), asOf=days[-1],
                       buyback=buy, stock=stock, points=sorted(points.items()))
            db.execute("insert or replace into japan values(?,?)", (key, packed(row)))
    if not seen:
        raise ValueError("No supported Japanese sets")
    return added


def iso_time(raw):
    # macOS Python 3.9 only accepts 3 or 6 fractional digits in fromisoformat.
    match = re.fullmatch(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:[.](\d{1,6}))?(?:Z|\+00:00)", raw)
    if not match:
        raise ValueError("Expected a UTC date")
    return datetime.fromisoformat(match[1] + "." + (match[2] or "").ljust(6, "0") + "+00:00")


def recent_card(item, sku):
    # A TCGplayer product id, name, number and set must all agree in Mica.
    # Recent sample and followed history both use the same validated path.
    match = CARD.fullmatch(item.get("href") or "")
    number = item.get("cardNumber") or ""
    if (item.get("game") != "pokemon" or item.get("type") != "POKEMON" or not match or
            not text(item.get("name")) or not re.fullmatch(r"[0-9]{1,4}", number) or
            not match[2].startswith(str(int(number))+"-") or "-raw-" not in match[2] or
            item.get("language") not in (None, "English") or item.get("variation") or
            re.search(r"japan|korean|chinese|promos?|prerelease|stamp|edition|jumbo|world-champ", item["href"])):
        return None
    return dict(name=item["name"], number=str(int(number)), set=match[1].replace("-", " "), language="en", sku=sku)


def transaction(row, now, source=None, path=None, card=None):
    if (row.get("kind") != "transaction" or row.get("category") != "public" or row.get("bucket") != "public" or
            row.get("source") != (source or "tcgplayer")):
        return None
    source = row["source"]
    amount = row["priceMinor"]
    currency = SOURCES[source][1]
    observed = iso_time(row["observedAt"])
    if (type(amount) is not int or not 0 < amount < 10**10 or row.get("currency") != currency or
            (currency == "USD" and row.get("priceUsdCents") != amount) or observed.year < 1996 or observed > now):
        return None
    if source == "tcgplayer":
        if row.get("company") != "RAW":
            return None
        sku, rest = row["detail"].split(":", 1)
        stamp, price, condition, finish, qty = rest.rsplit(":", 4)
        if (not PRODUCT.fullmatch(sku) or row["sourceUrl"] != "https://www.tcgplayer.com/product/" + sku or
                qty != "1" or cents(price) != amount or iso_time(stamp) != observed or
                condition not in CONDITION or finish not in FINISH):
            return None
        if card is None:
            item = row["item"]
            card, path = recent_card(item, sku), item["href"]
        if not card or card.get("sku") != sku or not CARD.fullmatch(path):
            return None
        context = dict(card, condition=condition, finish=FINISH[finish], grader="RAW", grade="0", qualifier="")
    else:
        label = SLAB.get((row.get("company"), row.get("grade"), row.get("gradeLabel")))
        if (not label or not known_slab(path,card) or
                (source == "site_s" and card["language"] != "ja")):
            return None
        context = dict(card, grader=label[0], grade=label[1], qualifier=label[2])
    context.update(source=source, currency=currency, path=path)
    key = ".".join((context["language"], str(int(context["number"].split("/")[0])),
                    context["grader"].lower(), context["grade"]))
    return key, context, observed.date().isoformat(), amount, None


def index_rows(data, now, source=None, path=None, card=None):
    trades = json.loads(data)["trades"]
    if not isinstance(trades, list) or len(trades) > (200 if source else 50):
        raise ValueError("Unexpected trade response")
    for row in trades:
        try:
            result = transaction(row, now, source, path, card)
        except (ValueError, AttributeError, TypeError, KeyError):
            continue
        if result:
            yield result


def packed(value):
    return json.dumps(value, separators=(",", ":"), sort_keys=True, ensure_ascii=False)


def store(db, rows):
    # A reference can lack an individually verifiable lot ID. Collapse equal
    # observations conservatively. Never infer volume or insert a settlement.
    added = 0
    for bucket, context, day, amount, stores in rows:
        key = packed(context)
        if stores is not None:
            db.execute("delete from marks where bucket=? and context=? and day=? and (amount<>? or stores<>?)",
                       (bucket, key, day, amount, stores))
        elif context["source"] == "tcgplayer" and context["path"] != EN_PATH:
            fields = {field:context[field] for field in ("sku","language","name","set","number")}
            db.execute("insert or ignore into catalog(path,item) values(?,?)", (context["path"], packed(fields)))
        added += db.execute("insert or ignore into marks values(?,?,?,?,?)",
                            (bucket, key, day, amount, stores)).rowcount
    return added


def collect(db, fetch=download, now=None):
    now = now or datetime.now(timezone.utc)
    day = now.date().isoformat()
    counts = Counter()
    # Reserve slots durably before I/O. A restart or a failed publication
    # must not spend more API calls. No retries or credential fallback.
    with db:
        db.execute("insert or ignore into catalog(path,item) values(?,?)", (EN_PATH, packed(SEEDS[EN_PATH])))
        if known_slab(JP_PATH,SEEDS[JP_PATH]):
            db.execute("insert or ignore into slabs values(?,?,?,?)", (JP_PATH,"ja",packed(SEEDS[JP_PATH]),day))
    jobs = [
        ("stores", STORE_FILE, None, None),
        ("tokyo", TOKYO_FILE, None, None),
    ]
    for source in ("site_s","site_a"):
        row = next_slab(db, source, now.date())
        if row:
            jobs.append((source,trade_url(row[0],source),row[0],json.loads(row[1])))
    jobs.append(("recent",RECENT,None,None))
    # Alternate newly observed products with older histories to avoid starving either.
    path, metadata = db.execute(
        "select path,item from catalog order by checked is not null = ?, checked, rowid limit 1",
        (now.date().toordinal() % 2,)).fetchone()
    jobs.append(("tcgplayer", trade_url(path, "tcgplayer"), path, json.loads(metadata)))
    # A fifth anonymous Index request widens the queue. No API key, login,
    # inventory data or paid fallback. Never repeat an attempt after restart.
    checked = dict(db.execute("select query,checked from explored"))
    if QUERIES:
        # Validate the startup printing first. Prefer unseen searches after
        # that, with no customer names, holdings or IDs in any search term.
        seed = SEEDS[JP_PATH]
        initial = seed["name"] + " " + seed["number"].split("/")[0].zfill(3)
        query = initial if not checked and initial in QUERIES else min(
            QUERIES, key=lambda q:(checked.get(q,""),hashlib.sha256((day+q).encode()).digest()))
        jobs.append(("discover",search_url(query),query,None))
    for feed, url, path, card in jobs:
        index = url.startswith(INDEX)
        with db:
            if index and db.execute("select 1 from attempts where day=? and feed='pause'", (day,)).fetchone():
                break
            if not db.execute("insert or ignore into attempts values(?,?)", (day, feed)).rowcount:
                continue
            if feed in ("site_s","site_a"):
                db.execute("insert or replace into followed values(?,?,?)",(path,feed,day))
            if feed=="discover":
                db.execute("insert or replace into explored values(?,?)",(path,day))
        try:
            data = fetch(url)
            if feed=="discover":
                with db:
                    counts["discovered"] += discover_slabs(db,path,data,day)
                continue
            if feed == "tokyo":
                with db:
                    counts[feed] += store_tokyo(db, data, now.astimezone(timezone(timedelta(hours=9))).date())
                continue
            if feed == "stores":
                rows = list(retail_rows(data, now.date()))
            else:
                rows = list(index_rows(data, now, feed if path else None, path, card))
            with db:
                if feed == "tcgplayer":
                    db.execute("update catalog set checked=? where path=?", (day, path))
                counts[feed] += store(db, rows)
        except HTTPError as exc:
            counts[f"{feed}_error_http_{exc.code}"] += 1
            if index and exc.code in (401,403,429):
                with db:
                    db.execute("insert or ignore into attempts values(?,'pause')", (day,))
                break
        except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, csv.Error) as exc:
            counts[feed+"_error_"+type(exc).__name__] += 1
    return counts


def groups(db):
    for key, data in db.execute("select bucket,series from japan order by bucket"):
        yield key, [json.loads(data)]
    bucket, rows = None, defaultdict(list)
    for key, context, day, amount, stores in db.execute(
            "select bucket,context,day,amount,stores from marks order by bucket,context,day,amount"):
        if bucket and key != bucket:
            yield bucket, [dict(json.loads(meta), points=values) for meta, values in rows.items()]
            rows.clear()
        bucket = key
        rows[context].append([day, amount] if stores is None else [day, amount, stores])
    if bucket:
        yield bucket, [dict(json.loads(meta), points=values) for meta, values in rows.items()]


def publication_sql(batch):
    # Replace only our own reference namespace; never write a sales bucket.
    data = base64.b64encode(packed(batch).encode()).decode("ascii")
    return f"""
with payload as (
  select encode(sha256(convert_to('market-references:v1:' || key, 'utf8')),'hex') as bucket, value as tracks
  from jsonb_each(convert_from(decode('{data}', 'base64'), 'utf8')::jsonb)
  where key ~ '^(sealed[.][1-9][0-9]{{0,9}}|tokyo[.]m(4|5|6a?)[.][1-9][0-9]{{0,2}}|(en|ja)[.][0-9]{{1,4}}[.](raw|psa|bgs)[.][0-9]{{1,2}})$'
), written as (
  insert into public.provider_response_cache(cache_key,body,fetched_at,expires_at)
  select bucket,jsonb_build_object('series',tracks),now(),now()+interval '1 day' from payload
  on conflict (cache_key) do update set body=excluded.body,
    fetched_at=excluded.fetched_at, expires_at=excluded.expires_at
  returning cache_key
)
select count(*) as buckets from written;
"""


def publish(db, send=send_cache_sql):
    known = dict(db.execute("select bucket,digest from published"))
    batch, acknowledgments = {}, []
    count = 0

    def flush():
        send(publication_sql(batch), len(batch))
        with db:
            db.executemany("insert or replace into published values(?,?)", acknowledgments)
        batch.clear()
        acknowledgments.clear()

    for key, tracks in groups(db):
        digest = hashlib.sha256(packed(tracks).encode()).hexdigest()
        if known.pop(key, None) != digest:
            batch[key] = tracks
            acknowledgments.append((key, digest))
            count += 1
        if len(batch) >= 50:
            flush()
    if batch:
        flush()
    return count


def run(db_path=REFERENCE_DB):
    os.umask(0o077)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    counts = Counter()
    try:
        with sqlite3.connect(db_path, timeout=30) as db:
            db.executescript(SCHEMA)
            counts.update(collect(db))
            counts["published"] = publish(db)
    except (OSError, ValueError, TypeError, KeyError, sqlite3.Error, subprocess.SubprocessError) as exc:
        counts["reference_error_"+type(exc).__name__] += 1
    print(json.dumps({"references":dict(counts)}, sort_keys=True), flush=True)
    return int(any("_error_" in key for key in counts))
