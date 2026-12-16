"""Archive Pokémon market data. Uses only the Python standard library."""
import argparse
import hashlib
import io
import json
import math
import os
import re
import sqlite3
import subprocess
import sys
import tarfile
from tempfile import NamedTemporaryFile, TemporaryFile
from threading import Timer
import time
import unicodedata
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
MICA = "https://jordan-pokemon-app.vercel.app"
S3 = "https://downloads.s3.cardmarket.com/productCatalog/"
FEEDS = {"products": S3 + "productList/products_singles_6.json",
         "priceGuides": S3 + "priceGuide/price_guide_6.json"}
FIELDS = ("avg", "low", "trend", "avg1", "avg7", "avg30")
PRICE_FIELDS = FIELDS + tuple(field + "-holo" for field in FIELDS)
DAY = 86400


def compact(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_bytes(url, token=None, limit=64 * 1024 * 1024):
    headers = {"Accept": "application/json", "User-Agent": "Mica market collector/1"}
    if token:
        if not url.startswith(MICA + "/api/"):
            raise ValueError("Refusing to forward a session to another origin")
        headers["Authorization"] = "Bearer " + token
    with build_opener(NoRedirect).open(Request(url, headers=headers), timeout=60) as response:
        payload = response.read(limit + 1)
    if len(payload) > limit:
        raise ValueError("Source exceeded the expected response size")
    return payload


def fetch(url, token=None):
    return json.loads(fetch_bytes(url, token))


SCHEMA = """
CREATE TABLE IF NOT EXISTS products (product_id INTEGER PRIMARY KEY, metadata TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS guide (
    day TEXT, product_id INTEGER, prices TEXT NOT NULL, PRIMARY KEY(day, product_id)
);
CREATE INDEX IF NOT EXISTS guide_by_product ON guide(product_id, day);
CREATE TABLE IF NOT EXISTS inventory (context TEXT PRIMARY KEY, identity TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cardmarket_links (lookup TEXT PRIMARY KEY, product_id INTEGER, checked REAL NOT NULL);
CREATE TABLE IF NOT EXISTS tcgplayer_links (lookup TEXT PRIMARY KEY, product_id INTEGER, checked REAL NOT NULL);
CREATE TABLE IF NOT EXISTS sales (
    context TEXT, source TEXT, sale_id TEXT, payload TEXT NOT NULL, PRIMARY KEY(context, source, sale_id)
);
CREATE TABLE IF NOT EXISTS evidence (
    context TEXT, source TEXT, observed TEXT, payload TEXT NOT NULL, PRIMARY KEY(context, source, observed)
);
CREATE TABLE IF NOT EXISTS checks (
    context TEXT, source TEXT, checked REAL NOT NULL, status TEXT NOT NULL, as_of TEXT,
    PRIMARY KEY(context, source)
);
"""


def checkpoint(db, key, source, status, as_of=None):
    db.execute("INSERT OR REPLACE INTO checks VALUES(?,?,?,?,?)", (key, source, time.time(), status, as_of))


def fresh(db, key, source, ttl=DAY):
    row = db.execute("SELECT checked,status FROM checks WHERE context=? AND source=?", (key, source)).fetchone()
    return row and row[0] > time.time() - ttl and row[1] in ("ok", "no_records")


def valid_id(value):
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def import_feed(db, source, data):
    rows = data[source]
    timestamp = datetime.fromisoformat(re.sub(r"([+-]\d{2})(\d{2})$", r"\1:\2", data["createdAt"]))
    if data.get("version") != 1 or not rows or not timestamp.tzinfo:
        raise ValueError("Unexpected Cardmarket " + source + " feed")
    observed = timestamp.astimezone(timezone.utc).isoformat()
    latest = db.execute("SELECT as_of FROM checks WHERE context='' AND source=?", (source,)).fetchone()
    if latest and latest[0] and observed < latest[0]:
        raise ValueError("Cardmarket returned an older snapshot")
    if source == "priceGuides":
        # A revised publication on the same day supersedes the earlier rows atomically.
        db.execute("DELETE FROM guide WHERE day=?", (observed[:10],))
    imported = 0
    seen = set()
    for row in rows:
        pid = row["idProduct"]
        if not valid_id(pid) or pid in seen:
            raise ValueError("Invalid or duplicate Cardmarket product ID")
        seen.add(pid)
        if source == "products":
            db.execute("INSERT OR REPLACE INTO products VALUES(?,?)", (pid, compact(row)))
            imported += 1
            continue
        if row.get("idCategory") != 51:  # The price feed also contains decks, boosters and accessories.
            continue
        if not db.execute("SELECT 1 FROM products WHERE product_id=?", (pid,)).fetchone():
            continue
        prices = {field: row[field] for field in PRICE_FIELDS if isinstance(row.get(field), (int, float))
                  and not isinstance(row[field], bool) and math.isfinite(row[field]) and row[field] > 0}
        if prices:
            db.execute("INSERT OR REPLACE INTO guide VALUES(?,?,?)", (observed[:10], pid, compact(prices)))
            imported += 1
    if not imported:
        raise ValueError("No recognized Cardmarket products in " + source)
    checkpoint(db, "", source, "ok", observed)


def feed_due(last, now):
    if not last:
        return True
    checked, as_of = last
    start = now // DAY * DAY
    if checked < start or not as_of:
        return True
    published = datetime.fromisoformat(as_of).timestamp()
    if published >= start:
        return False
    # A check just after midnight can still see yesterday's publication.
    # Each feed has its own publication time. Allow one check after that
    # time, then back off if the publisher is late. No scheduled polling.
    expected = start + published % DAY + 15 * 60
    return now >= expected and (checked < expected or now - checked >= 6 * 3600)


def collect_bulk(db, get=fetch):
    for source, url in FEEDS.items():
        last = db.execute("SELECT checked,as_of FROM checks WHERE context='' AND source=? AND status='ok'", (source,)).fetchone()
        if feed_due(last, time.time()):
            body = get(url)
            with db:
                import_feed(db, source, body)


def export_guide(db, directory, mirror=None):
    import guide_history
    directory.mkdir(parents=True, exist_ok=True)
    if directory.resolve() == ROOT / "assets/cardmarket":
        directory.chmod(0o755)
    as_of = db.execute("SELECT as_of FROM checks WHERE context='' AND source='priceGuides'").fetchone()[0]
    history = guide_history.build(db, directory, as_of, mirror)
    shards = [{} for _ in range(64)]
    for pid, payload in db.execute("SELECT product_id,prices FROM guide WHERE day=? ORDER BY product_id", (as_of[:10],)):
        shards[pid % 64][str(pid)] = json.loads(payload)
    for i, products in enumerate(shards):
        target = directory / ("%02x.json" % i)
        with NamedTemporaryFile(mode="w", dir=directory, delete=False) as staging:
            payload = {"asOf": as_of, "currency": "EUR", "products": products}
            if history[i]:
                payload["trendHistory"] = history[i]
            staging.write(compact(payload) + "\n")
        staged_file = Path(staging.name)
        staged_file.chmod(0o644)
        staged_file.replace(target)


def own_inventory(token):
    if not token:
        raise ValueError("--my-inventory requires a signed-in MICA_ACCESS_TOKEN")
    config = json.loads((ROOT / "docs/evidence/sol-release-activation-04/public-config.json").read_text())
    origin = "https://kdkzdflrxajfdcithrfj.supabase.co"
    if config["supabaseUrl"] != origin:
        raise ValueError("Unrecognized Mica authentication origin")
    def read(path):
        req = Request(origin + path, headers={"Accept": "application/json", "apikey": config["supabasePublishableKey"],
                                              "Authorization": "Bearer " + token, "User-Agent": "Mica market collector/1"})
        with build_opener(NoRedirect).open(req, timeout=30) as resp:
            return json.load(resp)
    owner = read("/auth/v1/user")["id"]
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", owner):
        raise ValueError("Invalid signed-in account")
    fields = ["cardState:card_state", "rawCondition:raw_condition", "grader", "grade", "currency",
              "externalIds:identity_snapshot->externalIds", "catalogMatchPending:identity_snapshot->catalogMatchPending"]
    fields += [f"{k}:identity_snapshot->>{k}" for k in ("name", "set", "number", "language", "finish", "edition",
                                                          "promoType", "variant", "gradeQualifier", "identityStatus")]
    rows = []
    for table in ("collection_items", "card_watchlist"):
        offset = 0
        while True:
            query = {"select": ",".join(fields), "user_id": "eq." + owner, "order": "id", "offset": offset, "limit":200}
            if table == "collection_items":
                query["status"] = "in.(owned,listed)"
            page = read("/rest/v1/" + table + "?" + urlencode(query))
            rows.extend(page)
            if len(page) < 200:
                break
            offset += len(page)
    return rows


def inventory(inputs):
    if isinstance(inputs, dict):
        if inputs.get("format") != "mica-account-backup":
            raise ValueError("Pass a Mica account backup or an array of public card identities")
        inputs = inputs["collection"] + inputs.get("watchlist", [])
    if not isinstance(inputs, list):
        raise ValueError("Invalid inventory")
    cards = {}
    for item in inputs:
        ids = item.get("externalIds") or {}
        # No owner, quantity, position ID, certification, cost basis, notes or transactions are collected.
        c = {key: str(item.get(key) or "").strip()
             for key in ("name", "set", "number", "language", "finish", "edition", "promoType",
                         "grade", "gradeQualifier", "variant", "condition", "currency")}
        c["grader"] = str(item.get("grader") or item.get("gradingCompany") or "").strip().upper()
        c["gradeQualifier"] = re.sub(r"[\s_-]+", " ", c["gradeQualifier"].casefold())
        if re.fullmatch(r"[1-9]\d?\.0+", c["grade"]):
            c["grade"] = c["grade"].split(".")[0]
        c["condition"] = "" if c["grader"] else str(item.get("rawCondition") or c["condition"])
        c["cardState"] = item.get("cardState") or ("graded" if c["grader"] else "raw")
        c["pending"] = bool(item.get("catalogMatchPending") or item.get("identityStatus") in ("needs_review", "conflict")
                            or c["grader"] and (not isinstance(item.get("gradeQualifier"), str) or c["gradeQualifier"] == "unknown"))
        c["language"] = {"english": "en", "japanese": "ja", "jp": "ja", "german": "de", "spanish": "es"}.get(c["language"].lower(), c["language"].lower())
        c["currency"] = c["currency"].upper() or "USD"
        for key in ("pkmnprices", "tcgplayer", "cardmarket"):
            value = str(ids.get(key) or item.get(key + "Id") or "")
            if re.fullmatch(r"[1-9][0-9]{0,11}", value):
                c[key + "Id"] = value
        catalog_id = str(ids.get("tcgdex") or item.get("tcgdexId") or "")
        legacy = str(item.get("providerCardId") or item.get("id") or "")
        prefix = "tcgdex:" + c["language"] + ":"
        if not catalog_id and legacy.startswith(prefix):
            catalog_id = legacy[len(prefix):]
        if re.fullmatch(r"[a-zA-Z0-9.-]+-[a-zA-Z0-9.-]+", catalog_id.removeprefix(prefix)):
            c["tcgdexId"] = catalog_id.removeprefix(prefix)
        key = hashlib.sha256(compact(c).encode()).hexdigest()
        cards[key] = c
    return cards


def store_snapshot(db, key, source, observed, value):
    db.execute("INSERT OR REPLACE INTO evidence VALUES(?,?,?,?)", (key, source, observed, compact(value)))


def requested_card(db, key):
    row = db.execute("SELECT identity FROM inventory WHERE context=?", (key,)).fetchone()
    if row is None:
        raise ValueError("No matching inventory context")
    return json.loads(row[0])


def sold(db, key, body):
    # The shared Mica route checks name/number, printing, language, company and exact grade.
    # Corrections can replace a sale or withdraw it without a replacement.
    rows = body["sales"]
    if rows or body.get("correctedSaleIds"):
        context = body.get("validatedContext") or {}
        if (context.get("canonicalValidated") is not True or context.get("completedSaleValidated") is not True
                or context.get("clientId") != key):
            raise ValueError("Sales did not return the requested card context")
        expected = requested_card(db, key)
        identity = ("name", "set", "number", "language", "variant", "finish", "edition", "promoType",
                    "grader", "grade", "gradeQualifier", "currency")
        if any(context.get(field) != expected[field] for field in identity):
            raise ValueError("Sale context changed the requested printing or slab label")
    for sale_id in body.get("correctedSaleIds", []):
        db.execute("DELETE FROM sales WHERE context=? AND source='ebay' AND sale_id=?", (key, str(sale_id)))
    for row in rows:
        amount = row.get("amount")
        if (not row.get("source") or not row.get("providerSaleId") or not row.get("soldAt")
                or type(amount) not in (float, int) or not math.isfinite(amount) or amount <= 0):
            raise ValueError("Invalid completed sale")
        if (str(row.get("gradingCompany") or "").upper() != context.get("grader", "")
                or str(row.get("grade") or "") != str(context.get("grade") or "")
                or re.sub(r"[\s_-]+", " ", str(row.get("gradeQualifier") or "").strip().casefold()) != context.get("gradeQualifier", "")):
            raise ValueError("Sale belongs to a different grade or slab label")
        db.execute("INSERT OR REPLACE INTO sales VALUES(?,?,?,?)",
                   (key, row["source"], str(row["providerSaleId"]), compact(row)))
    return "partial" if body.get("hasMore") else "ok" if rows else "no_records"


def store_provider(db, key, source, body):
    if source == "sales":
        return sold(db, key, body)
    if source == "population":
        report = body["population"]
        if report is None:
            return "no_records"
        expected = requested_card(db, key)
        if (not isinstance(report, dict) or report.get("grader") != expected["grader"] or
                not isinstance(report.get("grades"), list) or
                any(not isinstance(g, dict) or not isinstance(g.get("label"), str) or type(g.get("count")) is not int or g["count"] < 0
                    for g in report["grades"])):
            raise ValueError("Invalid grade population")
        labels = {g["label"].strip().casefold(): g["count"] for g in report["grades"]}
        selected = (expected["grade"] + " " + expected["gradeQualifier"]).strip()
        count = report.get("selectedCount")
        if (len(labels) != len(report["grades"]) or count != labels.get(selected)
                or (count is not None and type(count) is not int)):
            raise ValueError("Population does not match the selected grade and label")
        day = report.get("updatedAt") or datetime.now(timezone.utc).date().isoformat()
        store_snapshot(db, key, source, day, report)
        return "ok" if report["grades"] else "no_records"
    if source == "offers":
        # These are currently listed raw ASK prices, not sold comps. A source can fail independently.
        states = body["statuses"]
        offers = body["offers"]
        if offers:
            store_snapshot(db, key, source, body["retrievedAt"][:10], offers)
        if "rate_limited" in states.values():
            return "rate_limited"
        if "plan_required" in states.values() and "live" not in states.values():
            return "plan_required"
        return "ok" if offers else "no_records"
    raise ValueError("Unknown source")


def exact(card):
    required = ("name", "set", "number", "language", "variant", "finish", "edition", "promoType")
    return (not card["pending"] and card["cardState"] in ("graded", "raw")
            and all(card[k] and card[k].lower() != "unknown" for k in required)
            and (card["cardState"] == "raw" and not card["grader"] or card["cardState"] == "graded"
                 and card["grader"] and re.fullmatch(r"(?:[1-9](?:\.5)?|10)", card["grade"])))


def public_auction_snapshot(db, key, card, auctions):
    if card["promoType"] != "none":
        return 0
    def norm(value):
        return unicodedata.normalize("NFKC", str(value)).strip().replace("’", "'").replace("‘", "'").casefold()
    def name(value):
        return re.sub(r" star(?= δ$|$)", " ☆", norm(value).replace("gold star", "☆").replace("★", "☆"))
    wanted_name = name(card["name"])
    if not wanted_name:
        return 0
    wanted_number = re.sub(r"^0+(?=\d)", "", card["number"].split("/")[0]).upper()
    wanted_slab = (card["language"], card["grader"], card["grade"], norm(card["gradeQualifier"]))
    for row in auctions["contexts"]:
        slab = (row.get("language", "en"), row.get("grader", "PSA"), str(row.get("grade", "10")),
                norm(row.get("qualifier", "")))
        if (slab == wanted_slab and wanted_number in (str(row["number"]).upper(), row.get("sourceNumber")) and
                (name(row["name"]) == wanted_name or (row.get("sourceName") and name(row["sourceName"]) == wanted_name)) and
                norm(row["set"]).removeprefix("ex ") == norm(card["set"]).removeprefix("ex ") and
                (not row.get("catalogId") or not card.get("tcgdexId") or norm(card["tcgdexId"]) == norm(row["catalogId"])) and
                all(row[k] == card[k] for k in ("edition", "finish"))):
            observed = row.get("periodEnd") or (auctions["periodEnd"] if row.get("median") is not None
                                               else max(sale["date"] for sale in row["results"]))
            store_snapshot(db, key, "auction_references", observed, row)
            return len(row["results"])
    return 0


def guide_link(db, card, get, pause):
    # Only the public printing is shared with the catalog. A grader, label,
    # account, position ID or private notes must never enter this request.
    number = card["number"]
    if not re.fullmatch(r"[A-Za-z]{0,3}\d{1,4}[A-Za-z]?(?:/[A-Za-z]{0,3}\d{1,4}[A-Za-z]?)?", number):
        return None
    query = {"q": number, "set": card["set"], "language": card["language"], "guideCard": card["name"]}
    if card.get("tcgdexId"):
        if not re.fullmatch(r"[A-Za-z0-9.]{1,40}-[A-Za-z0-9]{1,24}", card["tcgdexId"]):
            return None
        query["tcgdex"] = card["tcgdexId"]
    elif "/" not in number:
        return None
    lookup = urlencode(query)
    cached = db.execute("SELECT product_id FROM cardmarket_links WHERE lookup=? AND checked>?",
                        (lookup, time.time() - DAY)).fetchone()
    if cached:
        return str(cached[0]) if cached[0] else None
    try:
        body = get(MICA + "/api/catalog?" + lookup, None)
        product_id = body["productId"]
        if product_id is not None and (not valid_id(product_id) or product_id > 9999999999):
            raise ValueError("Invalid Cardmarket product")
        with db:
            db.execute("INSERT OR REPLACE INTO cardmarket_links VALUES(?,?,?)", (lookup, product_id, time.time()))
        return str(product_id) if product_id else None
    finally:
        pause(0.5)


def collect_inventory(db, cards, token=None, get=fetch, pause=time.sleep, sales_only=False, resolve_products=False,
                      continuations=None):
    counts = Counter()
    auctions = json.loads((ROOT / "lib/auction-references.json").read_text())
    paused = False
    for key, card in cards.items():
        with db:
            db.execute("INSERT OR REPLACE INTO inventory VALUES(?,?)", (key, compact(card)))
            if not exact(card):
                counts["needs_identity"] += 1
                continue
            if not sales_only:
                counts["auction_references"] += public_auction_snapshot(db, key, card, auctions)
        # Keep catalog lookups outside the database write transaction. A raw
        # reference never changes the slab context or its sale checkpoints.
        market_id = card.get("cardmarketId")
        if not market_id and resolve_products and not sales_only and not paused:
            try:
                market_id = guide_link(db, card, get, pause)
            except HTTPError as exc:
                counts["guide_http_" + str(exc.code)] += 1
                if exc.code == 429:
                    paused = True
            except (OSError, ValueError, KeyError, TypeError) as exc:
                counts["guide_error_" + type(exc).__name__] += 1
        if market_id and not sales_only:
            with db:
                guide = db.execute("SELECT day,prices FROM guide WHERE product_id=? ORDER BY day DESC LIMIT 1",
                                   (int(market_id),)).fetchone()
                if guide:
                    store_snapshot(db, key, "cardmarket_product_reference", guide[0],
                                   {"productId": market_id, "currency": "EUR", "scope": "raw_product",
                                    "prices": json.loads(guide[1])})
                    counts["cardmarket_matches"] += 1
        sources = ["sales", "population"] if card["grader"] else ["sales"]
        # The offers endpoint only filters by finish and condition; exclude editions or promotions it can't distinguish.
        if not card["grader"] and card["edition"] == "unlimited" and card["promoType"] == "none" and card.get("pkmnpricesId"):
            sources.append("offers")
        for source in (["sales"] if sales_only else sources):
            if fresh(db, key, source, (7 if source == "population" else 1) * DAY):
                counts["cached_" + source] += 1
                continue
            if paused:
                counts["deferred_" + source] += 1
                continue
            if not token:
                counts["needs_session_" + source] += 1
                continue
            lookup = {**card, "clientId": key}
            lookup["condition"] = lookup["condition"].replace("_", " ").title()
            query = {"lookup": compact(lookup)}
            if source == "sales":
                query["phase"] = "archive"
            if source == "population":
                query["phase"] = "population"
            endpoint = "/api/offers" if source == "offers" else "/api/sales"
            try:
                body = get(MICA + endpoint + "?" + urlencode(query), token)
                with db:
                    status = store_provider(db, key, source, body)
                    checkpoint(db, key, source, status)
                if source == "sales" and status == "partial" and continuations is not None:
                    continuations[key] = (body.get("receivedCount", 0), len(body["sales"]))
                counts[source + "_" + status] += 1
                if status == "rate_limited":
                    paused = True
            except HTTPError as exc:
                counts["http_" + str(exc.code)] += 1
                if exc.code in (401, 429):
                    paused = True
                    if exc.code == 429:
                        retry = str(exc.headers.get("Retry-After", ""))
                        counts["retry_after_seconds"] = int(retry) if retry.isdigit() else 60
            except (OSError, ValueError, KeyError, TypeError) as exc:
                counts[source + "_error_" + type(exc).__name__] += 1
            pause(3.1)
    return counts


def collect_history(db, cards, token, *, passes=8, resolve_products=False, get=fetch, pause=time.sleep):
    """Finish active cursors only. A stalled, failed or throttled run is resumable."""
    counts, pending = Counter(), {}
    for n in range(passes):
        batch = cards if not n else {key: cards[key] for key in pending}
        following = {}
        outcome = collect_inventory(db, batch, token, get, pause, sales_only=n > 0,
                                    resolve_products=resolve_products, continuations=following)
        counts.update(outcome)
        if not token or not following or any(k.startswith("http_") or "rate_limited" in k for k in outcome):
            break
        for key in list(following):
            if key in pending and not any(a > b for a, b in zip(following[key], pending[key])):
                del following[key]
                counts["sales_stalled"] += 1
        if not following:
            break
        pending = following
    return counts


def coverage_printings(cards):
    """One key per confirmed printing, shared by every slab label and raw condition."""
    result = {}
    for card in cards.values():
        if not exact(card):
            continue
        printing = {k: card[k] for k in ("name", "set", "number", "language", "variant",
                                         "finish", "edition", "promoType")}
        key = hashlib.sha256(compact(printing).encode()).hexdigest()
        for field in ("pkmnpricesId", "tcgplayerId"):
            if field in card:
                printing[field] = card[field]
        if key not in result or "pkmnpricesId" in printing:
            result[key] = printing
    return result


def collect_coverage(db, cards, token, batches, get=fetch, pause=time.sleep):
    """Use the app's shared per-product archive. Never send a customer identifier."""
    counts = Counter()
    queue = []
    for key, printing in coverage_printings(cards).items():
        if fresh(db, key, "coverage"):
            counts["cached_coverage"] += 1
            continue
        last = db.execute("SELECT checked FROM checks WHERE context=? AND source='coverage'", (key,)).fetchone()
        queue.append((last[0] if last else 0, key, printing))
    queue.sort()
    if not token:
        counts["needs_session_coverage"] = len(queue)
        return counts
    progress = {}
    for _ in range(batches):
        if not queue:
            break
        _, key, printing = queue.pop(0)
        args = {"phase": "coverage", "lookup": compact({**printing, "clientId": key})}
        try:
            result = get(MICA + "/api/sales?" + urlencode(args), token)
            if result.get("clientId") != key:
                raise ValueError("Different card returned")
            report = result["coverage"]
            if report is None:
                counts["coverage_unmatched"] += 1
                with db:
                    checkpoint(db, key, "coverage", "no_records")
            else:
                pages = report["pagesRead"]
                if (not str(report["cardId"]).isdigit() or type(pages) is not int or pages < 1 or
                        type(report["hasMore"]) is not bool or not isinstance(report["groups"], list)):
                    raise ValueError("Unusable market coverage")
                status = "partial" if report["hasMore"] else "ok"
                with db:
                    checkpoint(db, key, "coverage", status, report["retrievedAt"])
                    # Counts are diagnostics. The shared server archive keeps the actual
                    # sales and revalidates each label when a user requests a price.
                    store_snapshot(db, key, "coverage", report["retrievedAt"][:10],
                                   {"printing": printing, **report})
                counts["coverage_batches"] += 1
                if not report["hasMore"]:
                    counts["coverage_complete"] += 1
                    counts["coverage_tiers"] += len(report["groups"])
                elif pages <= progress.get(key, 0):
                    counts["coverage_stalled"] += 1
                else:
                    progress[key] = pages
                    queue.append((0, key, printing))
        except HTTPError as exc:
            counts["coverage_http_" + str(exc.code)] += 1
            if exc.code in (401, 403, 429) or exc.code >= 500:
                break
        except (OSError, ValueError, KeyError, TypeError) as exc:
            counts["coverage_error_" + type(exc).__name__] += 1
            break
        if queue:
            pause(3.1)
    counts["coverage_remaining"] = len(queue)
    return counts


PRINTINGS = {"normal": "normal", "nonholo": "normal", "nonholofoil": "normal",
             "holofoil": "holofoil", "reverseholofoil": "reverseholofoil"}
TCG_CATEGORIES = {"en": 3, "ja": 85}


def tcg_subtype(card):
    finish = PRINTINGS.get(re.sub(r"[ _-]+", "", card["finish"].lower()))
    if not finish or card["promoType"] != "none" or card["edition"] not in ("first_edition", "unlimited"):
        return None
    variant = re.sub(r"[ _-]+", "", card["variant"].lower())
    for marker, edition in (("1stedition", "first_edition"), ("firstedition", "first_edition"), ("unlimited", "unlimited")):
        if variant.startswith(marker):
            if card["edition"] != edition:
                return None
            variant = variant[len(marker):]
            break
    if PRINTINGS.get(variant) != finish:
        return None
    return ("1stedition" if card["edition"] == "first_edition" else "") + finish


def tcg_name(value):
    return " ".join(unicodedata.normalize("NFKC", value).replace("’", "'").casefold().split())


def tcg_set(value):
    # Remove a category code only. Keep qualifiers such as Shadowless, Base Set 2
    # and Trainer Gallery, even when the card and collector number are identical.
    name = re.sub(r"^(?:(?:sv|swsh|me)\d*: |ex )", "", tcg_name(value))
    return "151" if name == "scarlet & violet 151" else name


def tcg_number(value):
    parts = [part.strip() for part in tcg_name(value).removeprefix("#").split("/")]
    if len(parts) != 2 or not all(re.fullmatch(r"[a-z]{0,5}\d{1,6}[a-z]?", p) for p in parts):
        return None
    return "/".join(re.sub(r"^([a-z]*)0+(?=\d)", r"\1", p) for p in parts)


def tcg_index(products, category, group):
    result = {}
    for item in products:
        if item.get("categoryId") != category or item.get("groupId") != group or not valid_id(item.get("productId")):
            continue
        numbers = {tcg_number(prop["value"]) for prop in item.get("extendedData") or []
                   if prop.get("name") == "Number" and isinstance(prop.get("value"), str)}
        if len(numbers) != 1 or None in numbers:
            continue
        number = numbers.pop()
        name = tcg_name(item["name"])
        aliases = {name, re.sub(r" \((?:alternate (?:full art|art secret)|delta species)\)$", "", name)}
        base, separator, printed = name.rpartition(" - ")
        if separator and tcg_number(printed) == number:
            aliases.add(base)
        suffix = re.fullmatch(r"(.+) \((\d+)\)", name)
        if suffix and str(int(suffix[2])) == number.split("/")[0]:
            aliases.add(suffix[1])
        for alias in aliases:
            result.setdefault((alias, number), set()).add(item["productId"])
    return result


def resolve_tcg_products(db, cards, counts, get=fetch, pause=time.sleep):
    """Resolve missing IDs for raw history only. No user data goes to TCGCSV."""
    result = dict(cards)
    catalogs, indexes = {}, {}

    def read(path):
        response = get("https://tcgcsv.com/tcgplayer/" + path)
        pause(1)
        if not isinstance(response.get("results"), list) or not response["results"]:
            raise ValueError("TCGCSV catalog unavailable")
        return response["results"]

    for key, card in cards.items():
        category = TCG_CATEGORIES.get(card["language"])
        number = tcg_number(card["number"])
        if card.get("tcgplayerId") or not category or not number or not exact(card) or not tcg_subtype(card):
            continue
        name, expansion = tcg_name(card["name"]), tcg_set(card["set"])
        lookup = compact([category, expansion, name, number])
        cached = db.execute("SELECT product_id FROM tcgplayer_links WHERE lookup=? AND checked>?",
                            (lookup, time.time() - DAY)).fetchone()
        if cached:
            product = cached[0]
        else:
            try:
                if category not in catalogs:
                    catalogs[category] = read(f"{category}/groups")
                groups = {row["groupId"] for row in catalogs[category]
                          if row.get("categoryId") == category and valid_id(row.get("groupId"))
                          and tcg_set(row["name"]) == expansion}
                product = None
                if len(groups) == 1:
                    group = groups.pop()
                    if (category, group) not in indexes:
                        indexes[category, group] = tcg_index(read(f"{category}/{group}/products"), category, group)
                    ids = indexes[category, group].get((name, number), set())
                    if len(ids) == 1:
                        product = next(iter(ids))
            except HTTPError as exc:
                counts["tcg_catalog_http_" + str(exc.code)] += 1
                break
            except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
                counts["tcg_catalog_error_" + type(exc).__name__] += 1
                break
            with db:
                db.execute("INSERT OR REPLACE INTO tcgplayer_links VALUES(?,?,?)", (lookup, product, time.time()))
        if product:
            result[key] = {**card, "tcgplayerId": str(product)}
            counts["tcg_history_resolved"] += 1
        else:
            counts["tcg_history_unmatched"] += 1
    return result


BSDTAR = Path("/usr/bin/bsdtar")


def pokemon_price_stream(day, payload):
    """Repack just the two Pokémon categories. Never extract paths to disk."""
    if not payload.startswith(b"7z\xbc\xaf'\x1c"):
        raise ValueError("Invalid original TCGCSV archive")
    limit = 64 * 1024 * 1024
    command = [str(BSDTAR), "-cf", "-", "--format=ustar"]
    for category in TCG_CATEGORIES.values():
        command.extend(["--include", f"{day}/{category}/*/prices"])
    # A seekable input lets the system reader handle solid 7z archives.
    with TemporaryFile() as source:
        source.write(payload)
        source.seek(0)
        with subprocess.Popen([*command, "@-"], stdin=source, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as reader:
            timer = Timer(60, reader.kill)
            timer.start()
            try:
                data = reader.stdout.read(limit + 1)
                if len(data) > limit or reader.wait() != 0:
                    raise ValueError("Failed to read original TCGCSV archive")
                return data
            finally:
                timer.cancel()
                if reader.poll() is None:
                    reader.kill()


def import_tcg_day(db, cards, day, download=fetch_bytes):
    if date.fromisoformat(day).isoformat() != day:
        raise ValueError("Expected a calendar date")
    source = "tcgplayer_raw_history"
    targets = {}
    for key, card in cards.items():
        product, subtype = card.get("tcgplayerId"), tcg_subtype(card)
        category = TCG_CATEGORIES.get(card["language"])
        if (not exact(card) or not product or not category or not subtype or
            db.execute("SELECT 1 FROM checks WHERE context=? AND source=?", (key, source + ":" + day)).fetchone()):
            continue
        targets.setdefault((str(category), int(product), subtype), []).append(key)
    if not targets:
        return 0
    url = ("https://raw.githubusercontent.com/landonrroy/pokefolio-data/main/data/"
           + day[:4] + "/prices-" + day + ".tar.gz")
    mode = "r|gz"
    try:
        payload = download(url, limit=8 * 1024 * 1024)
    except HTTPError as exc:
        # The smaller Pokémon-only mirror occasionally misses entire weeks.
        # Only a missing day warrants a fallback. Never retry a throttle here.
        if exc.code != 404 or not BSDTAR.is_file():
            raise
        url = f"https://tcgcsv.com/archive/tcgplayer/prices-{day}.ppmd.7z"
        payload = pokemon_price_stream(day, download(url, limit=16 * 1024 * 1024))
        mode = "r|"
    matches = {}
    read_bytes = categories = 0
    with tarfile.open(fileobj=io.BytesIO(payload), mode=mode) as archive:
        for member in archive:
            read_bytes += member.size
            if read_bytes > 64 * 1024 * 1024:
                raise ValueError("Unexpected TCGCSV archive size")
            parts = member.name.removeprefix("./").split("/")
            if len(parts) != 4 or parts[0] != day or parts[1] not in ("3", "85") or parts[3] != "prices":
                continue
            if not member.isfile() or not parts[2].isdigit() or member.size > 8 * 1024 * 1024:
                raise ValueError("Invalid Pokémon price archive")
            categories += 1
            for row in json.load(archive.extractfile(member))["results"]:
                subtype = re.sub(r"[ _-]+", "", str(row.get("subTypeName", "")).lower())
                # Early TCGplayer releases explicitly name the unlimited edition.
                if subtype.startswith("unlimited1stedition"):
                    continue
                subtype = subtype.removeprefix("unlimited")
                if not valid_id(row.get("productId")):
                    continue
                source_id = (parts[1], row["productId"], subtype)
                if source_id not in targets:
                    continue
                amount = row.get("marketPrice")
                if isinstance(amount, bool) or not isinstance(amount, (float, int)) or not math.isfinite(amount) or amount <= 0:
                    continue
                record = {"productId": row["productId"], "subTypeName": row["subTypeName"],
                          "marketPrice": amount, "currency": "USD", "scope": "raw_product", "archiveUrl": url}
                if source_id in matches and matches[source_id] != record:
                    raise ValueError("Conflicting prices for one product and subtype")
                matches[source_id] = record
    if not categories:
        raise ValueError("No Pokémon group files found in archive")
    with db:
        for target, keys in targets.items():
            for key in keys:
                if target in matches:
                    store_snapshot(db, key, source, day, matches[target])
                checkpoint(db, key, source + ":" + day, "ok" if target in matches else "no_records")
    # The same underlying observation may be linked to several different slabs.
    return len(matches)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=ROOT / "benchmarks/private/market-archive.sqlite3")
    inventory_source = parser.add_mutually_exclusive_group()
    inventory_source.add_argument("--public-sales", action="store_true",
                                  help="Import public guide, store references, Index observations and finalized sales")
    inventory_source.add_argument("--my-inventory", action="store_true", help="Read only signed-in account's public card identities")
    inventory_source.add_argument("--inventory", type=Path, help="Mica account backup or JSON public card identity array")
    parser.add_argument("--export-guide", type=Path, help="Export 64 sharded current raw EUR product-reference files")
    parser.add_argument("--trend-archive", type=Path, help="Reviewed local Cardmarket mirror for a one-time backfill")
    parser.add_argument("--history-from", type=date.fromisoformat, help="Optional first day of TCGplayer USD raw price backfill (from 2024-02-08)")
    parser.add_argument("--history-through", type=date.fromisoformat, help="Last backfill day, inclusive; defaults to --history-from")
    parser.add_argument("--archive-passes", type=int, default=8, help="Maximum rounds per invocation of resumable sold-history backfill (1 to 50)")
    parser.add_argument("--coverage-batches", type=int, default=0,
                        help="Also collect all grades and raw sales by printing, capped at this many server batches (0 to 100)")
    parser.add_argument("--history-step", type=int, default=1, help="Days between observations; e.g. 7 for weekly samples")
    parser.add_argument("--resolve-products", action="store_true",
                        help="Look up missing Cardmarket IDs and, for historical imports, TCGplayer product IDs")
    args = parser.parse_args()
    if args.trend_archive and not args.export_guide:
        parser.error("--trend-archive requires --export-guide")
    if args.public_sales and sys.argv[1:] != ["--public-sales"]:
        parser.error("--public-sales runs alone, without inventory or provider lookups")
    if not 1 <= args.archive_passes <= 50:
        parser.error("--archive-passes must be from 1 to 50")
    if not 0 <= args.coverage_batches <= 100 or (args.coverage_batches and not (args.inventory or args.my_inventory)):
        parser.error("--coverage-batches requires an inventory and a number from 0 to 100")
    if args.history_through and not args.history_from or args.history_step < 1:
        parser.error("Provide --history-from and a positive --history-step")
    if args.history_from and (not (args.inventory or args.my_inventory) or args.history_from < date(2024, 2, 8) or
                              not args.history_from <= (args.history_through or args.history_from) <= datetime.now(timezone.utc).date()):
        parser.error("Historical imports require an inventory and valid archive dates beginning 2024-02-08")
    os.umask(0o077)
    args.db.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(args.db, timeout=30) as db:
        db.executescript(SCHEMA)
        counts = Counter()
        try:
            collect_bulk(db)
            if args.export_guide:
                export_guide(db, args.export_guide, args.trend_archive)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            counts["cardmarket_error_" + type(exc).__name__] += 1
            print("Cardmarket refresh failed; the previous publication is retained.", file=sys.stderr)
        if args.inventory or args.my_inventory:
            token = os.environ.get("MICA_ACCESS_TOKEN")
            items = own_inventory(token) if args.my_inventory else json.loads(args.inventory.read_text())
            cards = inventory(items)
            batch = collect_history(db, cards, token, passes=args.archive_passes,
                                    resolve_products=args.my_inventory or args.resolve_products)
            counts.update(batch)
            if args.coverage_batches and not any(k.startswith("http_") or "rate_limited" in k for k in batch):
                counts.update(collect_coverage(db, cards, token, args.coverage_batches))
            counts["inventory_contexts"] = len(cards)
            for key in cards:
                if db.execute("SELECT 1 FROM sales WHERE context=? LIMIT 1", (key,)).fetchone():
                    counts["contexts_with_saved_sales"] += 1
                if db.execute("SELECT 1 FROM evidence WHERE context=? AND source='population' LIMIT 1", (key,)).fetchone():
                    counts["contexts_with_population"] += 1
                if db.execute("SELECT 1 FROM checks WHERE context=? AND source='sales' AND status='partial'", (key,)).fetchone():
                    counts["backfills_to_resume"] += 1
            day = args.history_from
            if day and (args.my_inventory or args.resolve_products):
                cards = resolve_tcg_products(db, cards, counts)
            while day and day <= (args.history_through or args.history_from):
                try:
                    counts["archived_raw_prices_added"] += import_tcg_day(db, cards, day.isoformat())
                except HTTPError as exc:
                    counts["history_http_" + str(exc.code)] += 1
                    if exc.code in (403, 429):
                        break
                except (OSError, ValueError, KeyError, TypeError, tarfile.TarError) as exc:
                    counts["history_error_" + type(exc).__name__] += 1
                    break
                day += timedelta(days=args.history_step)
                if day <= (args.history_through or args.history_from):
                    time.sleep(0.5)
        counts["catalog_products"] = db.execute("SELECT count(*) FROM products").fetchone()[0]
        counts["daily_product_snapshots"] = db.execute("SELECT count(*) FROM guide").fetchone()[0]
        counts["completed_sales"] = db.execute("SELECT count(*) FROM sales").fetchone()[0]
        counts["population_snapshots"] = db.execute("SELECT count(*) FROM evidence WHERE source='population'").fetchone()[0]
        print(json.dumps(counts, sort_keys=True), flush=True)
        status = int(any("error_" in key or "http_" in key or key.endswith("_rate_limited") for key in counts))
    if args.public_sales:
        import market_references
        import public_sales
        status |= market_references.run()
        status |= public_sales.run(public_sales.PUBLIC_DB, publish_sales=True)
    return status


if __name__ == "__main__":
    sys.exit(main())
