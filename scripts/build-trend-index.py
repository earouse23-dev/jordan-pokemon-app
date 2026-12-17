"""Build the release-date and printing allowlist for market trend lookups.

The snapshot is CC BY 4.0 CardCorpus. Only identifiers are written, never
prices or downloaded payloads. See docs/MICA_HISTORY_DEPTH.md.
"""
from collections import defaultdict
from datetime import date
from pathlib import Path
from zipfile import ZipFile
import argparse
import base64
import gzip
import hashlib
import json
import re

ROOT = Path(__file__).resolve().parents[1]
SHA256 = '9c4500638d9a91ca84cb605ec204643f01391ec5df8a747c45103729ab1abc39'
PREFIX = 'cardcorpus-dataset-2026-12-16/v1/'
PRINT = re.compile(r'(?:(?:unlimited|first-edition|shadowless)-)?(?:non-holo|holo|reverse-holo)')


def build(path, *, sale_facts=False):
    with path.open('rb') as handle:
        if hashlib.file_digest(handle, "sha256").hexdigest() != SHA256:
            raise ValueError("Unreviewed catalog")
    with ZipFile(path) as z:
        def read(key):
            return json.loads(z.read(PREFIX + key + '.json'))

        names = defaultdict(set)
        if sale_facts:
            for key, card in read("ids/tcgdex")["cards"]["en"].items():
                prefix = key.split("-")[0]
                if re.fullmatch(r"(?:swsh|sv)[0-9]+", prefix):
                    names[card["set"]].add(prefix)
        skus = defaultdict(list)
        for key, link in read('ids/tcgplayer')['cards'].items():
            if link['$kind'] == 'variant':
                skus[link['set'], link['card'], link['id']].append(int(key))
            elif link['$kind'] == 'card':
                skus[link['set'], link['id'], None].append(int(key))
        blocks = {}
        for lang in ('english', 'japanese'):
            for entry in read('sets/' + lang)['sets']:
                if entry['type'] not in ('expansion', 'special_expansion', 'deck') and \
                        entry['id'] != 'japanese/movie-commemoration-vs-pack-sky-splitting-deoxys':
                    continue
                group = read('sets/' + entry['id'])
                if group['id'] != entry['id']:
                    raise ValueError("Set mismatch")
                released = group.get("released", {}).get("date")
                if not released or len(released) != 10:
                    continue
                date.fromisoformat(released)
                rows = {}
                for card in group['cards']:
                    variants, default = {}, None
                    loose = skus[group['id'], card['id'], None]
                    for variant in card['variants']:
                        label = variant['id']
                        if not PRINT.fullmatch(label) or variant["role"] not in ("standard", "print_run", "parallel"):
                            continue
                        picks = skus[group['id'], card['id'], label] + loose
                        if not picks:
                            continue
                        variants[label] = sorted(set(picks))
                        # Japanese printings can default to first edition in
                        # the catalog. Require explicit edition evidence there.
                        if variant['role'] == "standard" and \
                                variant.get('edition') in (None, 'unlimited') and \
                                not label.startswith(('first-edition', 'shadowless', 'reverse')):
                            if default:
                                raise ValueError("Ambiguous default")
                            default = label
                    if variants:
                        rows[card['id']] = [default, variants]
                if rows and sale_facts:
                    blocks[group["id"]] = {
                        "era": group.get("era", {}).get("name"), "codes": sorted(names[group["id"]]),
                        "rarities": {c["id"]: c.get("rarity") for c in group["cards"] if c["id"] in rows},
                    }
                elif rows:
                    block = json.dumps([released, rows], sort_keys=True, separators=(',', ':')).encode()
                    blocks[group['id']] = base64.b64encode(gzip.compress(block, mtime=0)).decode()
    return blocks


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--sale-facts", type=Path, help="Write private matching metadata instead of the runtime index")
    args = parser.parse_args()
    blocks = build(args.snapshot, sale_facts=bool(args.sale_facts))
    target = args.sale_facts or ROOT / 'lib/trend-index.json'
    with target.open("x" if args.sale_facts else "w", encoding="utf-8") as handle:
        handle.write(json.dumps(blocks, sort_keys=True, separators=(',', ':')) + '\n')
    print(len(blocks), "sets")
