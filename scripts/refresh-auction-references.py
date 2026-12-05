"""Refresh the attributed CardTrack auction references before a reviewed release."""
import csv
import io
import json
import re
from datetime import date
from pathlib import Path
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


def dataset(path):
    url = BASE + path
    with urlopen(Request(url, headers={"User-Agent": "Mica auction reference refresh"}), timeout=20) as response:
        content = response.read(1_000_001).decode("utf-8-sig")
    if len(content.encode()) > 1_000_000 or "CC-BY 4.0" not in content[:1000]:
        raise ValueError("Unexpected dataset or missing license")
    return content, csv.DictReader(io.StringIO("\n".join(line for line in content.splitlines() if not line.startswith("#"))))


def valid_date(value):
    return date.fromisoformat(value).isoformat()


def build():
    metadata, rows = dataset("top-100/data.csv")
    window = re.search(r"sales (\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d)", metadata)
    if not window:
        raise ValueError("Unrecognized sale window")
    contexts = []
    for row in rows:
        link = urlsplit(row["url"])
        number = re.search(r"-(\d+[a-z]?)$", link.path, re.I)
        if link.scheme != "https" or link.hostname != "cardtrack.com" or not number:
            continue
        if row["language"] != "English" or row["grade"] != "PSA 10" or row["last_sale_venue"] not in VENUES:
            continue
        number = number[1]
        edition, finish = "unlimited", "reverse_holofoil"
        if row["printing"] != "Reverse Holo":
            if row["printing"] not in {"1st Edition", "Shadowless"} or number not in EDITION_HOLOS.get(row["set"], set()):
                continue
            edition = "first_edition" if row["printing"] == "1st Edition" else "shadowless"
            finish = "holofoil"
        count, amount, median = int(row["sales"]), float(row["last_sale_usd"]), float(row["median_usd"])
        if count < 2 or not (0 < amount < 100_000_000 and 0 < median < 100_000_000):
            raise ValueError("Invalid reference amount or sale count")
        contexts.append(dict(name=row["card"], set={"Base": "Base Set", "Deoxys": "EX Deoxys"}.get(row["set"], row["set"]),
                             number=number, edition=edition, finish=finish, median=median, sales=count,
                             results=[dict(date=valid_date(row["last_sale_date"]), amount=amount, venue=row["last_sale_venue"], url=row["url"])]))
    _, records = dataset("record-sales/records.csv")
    for row in records:
        if row["status"] != "verified" or row["grade"] != "PSA 10" or row["venue"] not in VENUES:
            continue
        # Both tables must identify the same numbered printing. Preserve month precision.
        number = row["cardtrack_id"].rsplit("-", 1)[-1]
        for item in contexts:
            suffix = {"first_edition": ", 1st Edition", "unlimited": ", reverse holo"}.get(item["edition"])
            if not suffix or (row["card"], row["set"], number) != (item["name"] + suffix, item["set"], item["number"]):
                continue
            day = row["date"]
            valid_date(day + "-01" if len(day) == 7 else day)
            amount = float(row["price_usd"])
            if not 0 < amount < 100_000_000:
                raise ValueError("Invalid record price")
            if not any(r["date"] == day and r["amount"] == amount and r["venue"] == row["venue"] for r in item["results"]):
                item["results"].append(dict(date=day, amount=amount, venue=row["venue"], url=BASE + "record-sales"))
    if not contexts:
        raise ValueError("No matching printings returned")
    for item in contexts:
        item["results"].sort(key=lambda r: r["date"], reverse=True)
    data = dict(periodStart=window[1], periodEnd=window[2], contexts=contexts)
    OUTPUT.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
    print(f"Refreshed {len(contexts)} graded printings")


if __name__ == "__main__":
    build()
