"""Local, versioned printing evidence for otherwise unresolved public sales.

The release builder reads only the pinned CardCorpus snapshot. At runtime the
importer never looks up a card, collector, or price. A missing fact is a hold.
"""
import json
import re
import unicodedata
from collections import defaultdict


def text(value):
    return unicodedata.normalize("NFKC", value).casefold().replace("é", "e").replace("’", "'").strip()


def title(value):
    value = re.sub(r"^(?:full art|fa)/", "", text(value))
    return re.sub(r"-(ex|gx)$", r" \1", value.replace("-gold star", " ☆"))


def product(value):
    # Punctuation varies between labels. Never remove words such as Center,
    # staff, jumbo, winner, or the series number from a distribution name.
    return re.sub(r"[\s'.,!/()‐‑–—-]+", "", text(value))


# The code separates overlapping numbers (MEP 023, SVP 023, etc.) in both
# the archive and browser. A label must identify one release, in one language.
PROMOS = {
    "mep": ("english/me-black-star-promos", (
        "Pokemon MEP EN-ME Black Star Promo", "Pokemon MEP EN-Mega Evolution Black Star Promos",
        "Black Star Promos - Mega Evolution MEP EN - English")),
    "svp": ("english/sv-black-star-promos", (
        "Pokemon SVP EN-SV Black Star Promo", "Pokemon SVP EN-Scarlet & Violet Black Star Promos",
        "Black Star Promos - Scarlet & Violet SVP EN - English", "Black Star Promos - Scarlet & Violet SVPEN - English")),
    "swsh": ("english/swsh-black-star-promos", (
        "Pokemon SWSH Black Star Promo", "Black Star Promos - Sword & Shield - English")),
    "sm": ("english/sm-black-star-promos", (
        "Pokemon SM Black Star Promo", "Black Star Promos - Sun & Moon - English")),
    "xy": ("english/xy-black-star-promos", (
        "Pokemon XY Black Star Promo", "Pokemon XY Black Star Promos", "Black Star Promos - XY - English")),
    "dp": ("english/dp-black-star-promos", (
        "Pokemon Diamond & Pearl Black Star Promo", "Black Star Promos - Diamond & Pearl - English")),
    "jsvp": ("japanese/scarlet-violet-promos", (
        "Pokemon Japanese SV-P Promo", "Scarlet & Violet Promos - Japanese")),
    "mp": ("japanese/mega-evolution-promos", (
        "Pokemon Japanese M-P Promo", "Mega Evolution Promos - Japanese")),
    "sapp": ("japanese/promo-card-pack-25th-anniversary-edition", (
        "Pokemon Japanese Promo Card Pack 25th Anniversary Edition", "25th Anniversary Promo Pack - S8a-P - Japanese")),
}
PROMO_LABELS = {text(label): code for code, (_, labels) in PROMOS.items() for label in labels}
DECKS = {
    "clv": ("english", "Venusaur & Lugia ex"), "clc": ("english", "Charizard & Ho-Oh ex"),
    "clb": ("english", "Blastoise & Suicune ex"), "clf": ("japanese", "Venusaur & Lugia ex"),
    "cll": ("japanese", "Charizard & Ho-Oh ex"), "clk": ("japanese", "Blastoise & Suicune ex"),
}
GEM_PACKS = {"gpa": "zh-hans/gem-pack-volume-1", "gpb": "zh-hans/gem-pack-volume-2"}

# All these numbers have a single standard size. Where the catalog says only
# "plain", a second check of /v2/en/cards/{id} at TCGdex confirmed holo as the
# sole standard finish. Never promote an arbitrary "plain" card to foil.
DEX_FOILS = {
    "smp-SM192", "smp-SM210", "swshp-SWSH050", "swshp-SWSH064", "swshp-SWSH087",
    "swshp-SWSH109", "swshp-SWSH110", "swshp-SWSH144", "swshp-SWSH146", "swshp-SWSH203",
    "swshp-SWSH229", "swshp-SWSH260", "swshp-SWSH261", "swshp-SWSH262", "swshp-SWSH291",
    "swshp-SWSH302", "swshp-SWSH306",
}
# Each alias points to a whole, verified catalog distribution, never a substring.
DISTRIBUTIONS = {
    "chaosrisingtriplepackblister": "chaosrising3packblister",
    "evolvingskiesthreepackblister": "evolvingskiesthreepackblisters",
    "trainerstoolkit2023": "trainerstoolkit",
    "megacharizardtins": "megacharizardtin", "vstrikerstins": "vstrikerstin",
    "chaosrisingthreepackblister": "chaosrising3packblister",
    "ascendedheroespremiumpostercollectionmegagardevoir": "ascendedheroespremiumpostercollection",
    "ascendedheroespremiumpostercollectionmegalucario": "ascendedheroespremiumpostercollection",
    "vpowerstins": "vpowertin", "paldealegendstins": "paldealegendstin",
    "championspathspecialpincollectionstowonside": "championspathspecialpincollection",
    "shroudedfablegreninjaexspecialillustrationcollection": "shroudedfablespecialillustrationcollection",
    "shroudedfablekingdraexspecialillustrationcollection": "shroudedfablespecialillustrationcollection",
    "shroudedfablekingambitspecialillustrationcollection": "shroudedfablespecialillustrationcollection",
    "scarlet&violetelitetrainerboxkoraidon": "scarlet&violetelitetrainerbox",
    "destinedrivalssinglepackblister": "destinedrivals1packblister",
    "celebrationsspecialcollectionpikachuvunion": "celebrationscollection",
    "detectivepikachucharizardgxcasefile": "detectivepikachucharizardgx",
}
# Japanese releases have no product links in this snapshot. Keep the exact
# label keyed by the printed suffix and number, in addition to name and year.
JAPANESE_LABELS = {
    "jsvp": {120: ("Gym Event Campaign", "Gift Campaign"), 197: ("Gym Participation", "Gym Event Campaign"),
              291: ("Gym Event Campaign",), 193: ("Start Deck Generations Special Battle Set",),
              49: ("Sealed Battle Promo Card Pack",), 260: ("Special Box Pokemon Center Tohoku",),
              261: ("Special Box Pokemon Center Hiroshima",), 289: ("Special Box Pokemon Center Fukuoka",),
              **{n: ("Yu Nagaba x Pokemon Card Game Campaign", "Yu Nagaba x Pokemon") for n in range(62, 71)}},
    "mp": {n: ("McDonald's", "McDonald's Promotion") for n in range(20, 23)},
    "sapp": {16: ("Dawn Dash Holo",), 18: ("Garchomp vs Charizard SP Deck Kit Holo",),
             25: ("Alolan Moonlight Holo",)},
}
GEM_FINISHES = {
    "holo": ("holofoil", "", "holo"), "stars": ("holofoil", "stars", "stars holo"),
    "rotary": ("holofoil", "geometric pattern", "geometric pattern holo"),
    "energy-symbol": ("reverse_holofoil", "energy symbol", "energy symbol reverse holo"),
    "poke-ball": ("reverse_holofoil", "poke ball", "poke ball reverse holo"),
    "master-ball": ("reverse_holofoil", "master ball", "master ball reverse holo"),
}
SURFACES = {"holo": "holofoil", "non_holo": "non_holo", "cosmos_holo": "cosmos_holofoil",
            "mirror_holo": "reverse_holofoil"}


def issue_entry(code, row, local, dex):
    if code in GEM_PACKS:
        if len(row["variants"]) != 1:
            return None
        spec = GEM_FINISHES.get(row["variants"][0]["id"])
        return [*spec[:2], [product(spec[2])]] if spec else None
    variants = {v["id"]: v for v in row["variants"]}
    # A regular ETB and its Pokémon Center stamp need distinct distribution
    # labels. The buyer of a Center box can receive *both* versions.
    center = set(variants) == {"holo", "holo-pokemon-center-stamp"}
    if center:
        variant = variants["holo"]
    elif set(variants) == {"holo", "jumbo"} and variants["jumbo"]["role"] == "oversized":
        variant = variants["holo"]
    elif len(variants) == 1:
        variant = next(iter(variants.values()))
    else:
        return None
    if (variant.get("role") != "standard" or variant.get("edition") or
            variant["id"] not in {"holo", "cosmos-holo", "non-holo", "mirror-holo", "plain",
                                  "holo-30th-anniversary-stamp", "holo-25th-anniversary-stamp", "25th-anniversary-stamp"}):
        return None
    stamp = variant.get("stamp")
    if stamp and stamp not in ("30th_anniversary_stamp", "25th_anniversary_stamp", "mcdonalds_stamp"):
        return None
    finish = SURFACES.get(variant.get("finish"))
    if not finish and dex in DEX_FOILS and not variant.get("finish"):
        finish = "holofoil"
    if not finish:
        return None
    if code in DECKS:
        if "jumbo" in variants and (code, local) != ("clv", 17):
            return None
        return [finish, "", []]
    if code in JAPANESE_LABELS:
        labels = JAPANESE_LABELS[code].get(local, ())
        if code == "sapp":
            labels = (*labels, "Base")
    else:
        labels = [d["name"] for d in variant.get("distributions", []) if "pokemon center" not in text(d["name"])]
        if center:
            labels = [label for label in labels if "elite trainer box" in text(label)]
        if "jumbo" in variants:
            oversized = {product(d["name"]) for d in variants["jumbo"].get("distributions", [])}
            labels = [d for d in labels if oversized and product(d) not in oversized]
        if code == "svp" and local in (213, 214, 215) and (row["englishName"], local) in (
                ("Feraligatr", 213), ("Pikachu", 214), ("Toxtricity ex", 215)):
            labels = ["Illustration Contest 2024", "Illustration Contest 2024 Winner"]
    names = set(map(product, labels))
    names.update(DISTRIBUTIONS[k] for k in list(names) if k in DISTRIBUTIONS)
    if names:
        return [finish, "", sorted(names)]


def dex_aliases(read):
    """Generate small lookup facts only. No prices, user IDs, images or descriptions."""
    dex = json.loads(read("ids/tcgdex.json"))["cards"]
    aliases = defaultdict(list)
    for lang in ("en", "ja", "zh-cn"):
        for key, item in dex.get(lang, {}).items():
            if item["$kind"] == "card":
                aliases[item["set"], item["id"]].append(key)
    return aliases


def build_issues(load_set, aliases, products):
    releases = {code: k for code, (k, _) in PROMOS.items()}
    releases.update({code: lang + "/pokemon-tcg-classic-" + name.split()[0].lower()
                     for code, (lang, name) in DECKS.items()})
    releases.update(GEM_PACKS)
    issues = {}
    for code, key in releases.items():
        series = load_set(key)
        index = {}
        for row in series["cards"]:
            number = row.get("number", {}).get("printed", "")
            year = (row.get("released") or {}).get("date", "")[:4]
            digits = re.fullmatch(r"([A-Z]{0,4})(\d{1,4})(?:/([A-Z0-9-]+))?", number)
            if not digits or not row.get("englishName") or not re.fullmatch(r"(19|20)\d{2}", year):
                continue
            local = int(digits[2])
            if local in index:
                index[local] = None
                continue
            ids = aliases[key, row["id"]]
            dex_id = ids[0] if len(ids) == 1 else ""
            evidence = issue_entry(code, row, local, dex_id)
            if evidence and len(row["variants"]) > 1 and code not in DECKS:
                regular = products[key, row["id"], "holo"]
                if len(regular) != 1:
                    continue
                evidence.append(regular[0])
            index[local] = [int(year), number, row["englishName"], row["name"] if series["language"] != "en" else "",
                            dex_id, *evidence] if evidence else None
        issues[code] = [{"zh-Hans": "zh-cn"}.get(series["language"], series["language"]), series["englishName"], {str(n):v for n,v in index.items() if v}]
    return issues


def issue_label(series, parallel, company):
    if series in PROMO_LABELS:
        return PROMO_LABELS[series]
    for code, (lang, deck) in DECKS.items():
        stem = "pokemon japanese " if lang == "japanese" else "pokemon "
        group = "clf, cll, clk - japanese" if lang == "japanese" else "clv, clc, clb - english"
        if (company == "PSA" and series == f"{stem}{code}-trading card game classic {text(deck)} deck"
                and parallel == "base") or (company == "CGC" and series == "trading card game classic - " + group
                and parallel == f"{text(deck)} deck - {code} holo"):
            return code
    for volume, code in enumerate(GEM_PACKS, 1):
        if company == "CGC" and series == f"gem pack volume {volume} - cbb{volume}c - simplified chinese":
            return code
    return None


# A few graders abbreviate the distribution. Resolve only evidenced label
# text on a single printing. The catalog must still list that product.
PROMO_DISTRIBUTIONS = {
    ("svp-085", "CGC", "pokemon x van gogh"): "Pokémon × Van Gogh Museum",
    ("svp-085", "PSA", "pokemon x van gogh"): "Pokémon × Van Gogh Museum",
    ("svp-074", "PSA", "paldean fates tin"): "Paldean Fates Tins",
    ("svp-131", "CGC", "kingdra ex special illustration collection (holo)"):
        "Shrouded Fable Kingdra ex Special Illustration Collection (Holo)",
    ("svp-132", "CGC", "greninja ex special illustration collection (holo)"):
        "Shrouded Fable Greninja ex Special Illustration Collection (Holo)",
    ("swshp-SWSH302", "CGC", "klara premium tournament coll."): "Klara Premium Tournament Collection",
    **{("swshp-SWSH" + n, "CGC", "ultra-premium collection (holo)"):
        "Sword & Shield Ultra-Premium Collection Charizard (Holo)" for n in ("260", "261", "262")},
}


def issue_identity(issues, facts, company):
    serial = facts["Serial Number"].upper()
    parallel = text(facts["Parallel"])
    code = issue_label(text(facts["Set"]), parallel, company)
    if not code or text(facts["Subset"]) not in (("", "promo") if code in PROMOS else ("",)):
        return None
    if code in GEM_PACKS and re.fullmatch(r"\d{2} \d{2}", serial):
        serial = serial.replace(" ", "")
    parts = re.fullmatch(r"([A-Z]{0,4})([0-9]{1,4})(?:/([A-Z0-9-]+))?", serial)
    if not parts:
        return None
    local = str(int(parts[2]))
    language, series, cards = issues[code]
    if local not in cards:
        return None
    year, printed, name, native, dex, finish, pattern, labels, *regular = cards[local]
    prefix = re.match(r"[A-Z]*", printed)[0]
    if parts[1] != prefix and not (code == "swsh" and company == "PSA" and not parts[1]):
        return None
    if parts[3] and parts[3] != printed.partition("/")[2]:
        return None
    if code in GEM_PACKS and parts[2] != printed.split("/")[0]:
        return None
    if facts["Year"] != str(year) or (finish == "non_holo" and re.match(r"(?:fa|full art)/", text(facts["Card Name"]))):
        return None
    observed = title(facts["Card Name"])
    if observed.endswith("-holo") and finish in ("holofoil", "cosmos_holofoil"):
        observed = observed[:-5]
    # The 25th anniversary Greninja star is the sole SWSH144 printing.
    # CGC labels the surface Cosmos. Do not generalize that equivalence.
    if (company == "CGC" and dex == "swshp-SWSH144" and printed == "SWSH144" and name == "Greninja ☆" and
            observed == "greninja" and parallel == "celebrations elite trainer box (cosmos holo)"):
        observed, parallel = title(name), "celebrations elite trainer box"
    if language == "en" and observed == "pok^ ball" and name == "Poké Ball":
        observed = title(name)
    if observed != title(name):
        return None
    parallel = text(PROMO_DISTRIBUTIONS.get((dex, company, parallel), parallel))
    treatment = re.search(r" \((cosmos holo|reverse holo|holo)\)$", parallel)
    if treatment:
        if {"cosmos holo": "cosmos_holofoil", "reverse holo": "reverse_holofoil", "holo": "holofoil"}[treatment[1]] != finish:
            return None
        parallel = parallel[:treatment.start()]
    if dex == "swshp-SWSH203" and parallel == "holo" and finish == "holofoil" and company == "CGC":
        # This single-size Umbreon V has one finish across both products.
        parallel = "v heroes tins"
    if code not in DECKS and product(parallel) not in labels:
        return None
    return code + local, dict(name=name, set=series, number=printed, year=year, language=language, finish=finish,
                              edition="unlimited", special=pattern, issue=code,
                              **({"regularProduct": regular[0]} if regular else {}),
                              **({"dexId": dex} if dex else {}), **({"nativeName": native} if native else {}))

# Recognized slab labels, keyed by exact catalog release. Only the grading
# service's English labels may omit the language. Localized sets need an
# explicit marker in the label or subset. Similar titles are never sufficient.
RELEASE_LABELS = {
    "japanese/expedition-expansion": ["Pokemon Japanese Expedition"],
    "japanese/the-town-on-no-map": ["The Town on No Map - Japanese"],
    "japanese/mysterious-mountains": ["Pokemon Japanese Mysterious Mountains"],
    "japanese/holon-phantom": ["Holon Phantom - Japanese"],
    "japanese/galactic-s-conquest": ["Pokemon Japanese Galactic's Conquest"],
    "japanese/advent-of-arceus": ["Pokemon Japanese Advent of Arceus"],
    "japanese/soulsilver-collection": ["Pokemon Japanese Soulsilver Collection"],
    "japanese/rising-fist": ["Pokemon Japanese XY Rising Fist"],
    "japanese/tidal-storm": ["Pokemon Japanese XY Tidal Storm"],
    "japanese/bandit-ring": ["Pokemon Japanese XY Bandit Ring"],
    "japanese/blue-shock": ["Pokemon Japanese XY Blue Shock"],
    "japanese/rage-of-the-broken-heavens": ["Pokemon Japanese XY Rage of the Broken Heavens"],
    "english/arceus": ["Pokemon Platinum Arceus"],
    "english/ascended-heroes": ["Pokemon Asc EN-Ascended Heroes", "Ascended Heroes - ASC EN - English"],
    "english/black-bolt": ["Pokemon Blk EN-Black Bolt"],
    "english/boundaries-crossed": ["Pokemon Black & White Boundaries Crossed"],
    "english/call-of-legends": ["Pokemon Call of Legends"],
    "english/celebrations": ["Pokemon Celebrations Classic Collection", "Celebrations - Classic Collection - English", "Pokemon Celebrations"],
    "english/chaos-rising": ["Pokemon Cri EN-Chaos Rising"],
    "english/destined-rivals": ["Pokemon Dri EN-Destined Rivals"],
    "english/dragons-exalted": ["Pokemon Black & White Dragons Exalted"],
    "english/flashfire": ["Pokemon XY Flashfire"],
    "english/furious-fists": ["Pokemon XY Furious Fists"],
    "english/generations": ["Generations - English"],
    "english/hidden-fates": ["Hidden Fates - English"],
    "english/journey-together": ["Pokemon Jtg EN-Journey Together"],
    "english/legendary-treasures": ["Pokemon Black & White Legendary Treasures Radiant Collection", "Legendary Treasures - English", "Pokemon Black & White Legendary Treasures"],
    "english/legends-awakened": ["Pokemon Diamond & Pearl Legends Awakened"],
    "english/mega-evolution-base-set": ["Pokemon Meg EN-Mega Evolution"],
    "english/obsidian-flames": ["Pokemon Obf EN-Obsidian Flames"],
    "english/paldean-fates": ["Pokemon Paf EN-Paldean Fates", "Paldean Fates - PAF EN - English"],
    "english/paradox-rift": ["Pokemon Par EN-Paradox Rift"],
    "english/perfect-order": ["Pokemon Por EN-Perfect Order"],
    "english/phantasmal-flames": ["Pokemon Pfl EN-Phantasmal Flames"],
    "english/plasma-storm": ["Pokemon Black & White Plasma Storm"],
    "english/platinum": ["Pokemon Platinum"],
    "english/pokemon-go": ["Pokemon Go"],
    "english/prismatic-evolutions": ["Pokemon Pre EN-Prismatic Evolutions"],
    "english/scarlet-violet": ["Pokemon Svi EN-Scarlet & Violet"],
    "english/scarlet-violet-151": ["Pokemon Mew EN-151"],
    "english/shining-fates": ["Shining Fates - English"],
    "english/shining-legends": ["Pokemon Sun & Moon Shining Legends"],
    "english/stellar-crown": ["Pokemon Scr EN-Stellar Crown"],
    "english/stormfront": ["Pokemon Diamond & Pearl Stormfront"],
    "english/supreme-victors": ["Pokemon Platinum Supreme Victors"],
    "english/surging-sparks": ["Pokemon Ssp EN-Surging Sparks"],
    "english/unbroken-bonds": ["Pokemon Sun & Moon Unbroken Bonds"],
    "english/vivid-voltage": ["Vivid Voltage - English"],
    "japanese/25th-anniversary-collection": ["Pokemon Japanese 25th Anniversary Collection"],
    "japanese/ancient-koraidon-ex-starter-deck-build-set": ["Ancient Koraidon ex Set (svHK) - Japanese"],
    "japanese/ash-vs-team-rocket-battle-set": ["Pokemon Japanese Sun & Moon Ash vs. Team Rocket Deck Kit"],
    "japanese/awakening-psychic-king": ["Awakening Psychic King - XY10 - Japanese"],
    "japanese/charizard-vstar-vs-rayquaza-vmax-special-deck-set": ["Pokemon Japanese Charizard Vstar VS Rayquaza Vmax Special Deck Set"],
    "japanese/cruel-traitor": ["Cruel Traitor - XY11 (Teal) - Japanese"],
    "japanese/dark-rush": ["Dark Rush - BW4 - Japanese"],
    "japanese/darkrai-starter-set-vstar": ["VSTAR Starter Sets - Japanese"],
    "japanese/double-blaze": ["Pokemon Japanese Sun & Moon Double Blaze"],
    "japanese/dragon-storm": ["Pokemon Japanese Sun & Moon Dragon Storm"],
    "japanese/dream-league": ["Pokemon Japanese Sun & Moon Dream League"],
    "japanese/eevee-heroes": ["Pokemon Japanese Sword & Shield Eevee Heroes"],
    "japanese/ex-starter-set-steven-s-beldum-metagross-ex": ["Pokemon Japanese Sv0d-EX Starter Set Steven's Beldum & Metagross EX"],
    "japanese/expansion-pack-20th-anniversary": ["Expansion Pack 20th Anniversary - CP6 - Japanese", "Pokemon Japanese Expansion 20th Anniversary"],
    "japanese/fusion-arts": ["Pokemon Japanese Sword & Shield Fusion Arts"],
    "japanese/gengar-vmax-high-class-deck": ["Gengar VMAX High-Class Deck - SGG - Japanese"],
    "japanese/gg-end": ["Pokemon Japanese Sun & Moon GG End"],
    "japanese/gx-ultra-shiny": ["Pokemon Japanese Sun & Moon Ultra Shiny GX", "GX Ultra Shiny - SM8b - Japanese"],
    "japanese/hot-wind-arena": ["Heat Wave Arena - sv9a - Japanese"],
    "japanese/incandescent-arcana": ["Pokemon Japanese Sword & Shield Incandescent Arcana"],
    "japanese/inferno-x": ["Pokémon Inferno X", "Inferno X - M2 - Japanese"],
    "japanese/legendary-shine-collection": ["Pokemon Japanese Legendary Shine Collection"],
    "japanese/mega-brave": ["Pokémon Mega Brave"],
    "japanese/mega-dream-ex": ["Pokemon Japanese M2a-Mega Dream EX"],
    "japanese/mega-starter-set-mega-gengar-ex": ["Pokemon Japanese Mbg-Mega Starter Set Mega Gengar EX", "Pokémon ex Starter Set", "Mega Gengar ex Starter Set - mBG - Japanese"],
    "japanese/mega-symphonia": ["Pokémon Mega Symphonia"],
    "japanese/mythical-legendary-dream-shine-collection": ["Pokemon Japanese Mythical & Legendary Dream Shine Collection"],
    "japanese/night-unison": ["Pokemon Japanese Sun & Moon Strength Expansion Pack Night Unison"],
    "japanese/paradigm-trigger": ["Pokemon Japanese Sword & Shield Paradigm Trigger"],
    "japanese/plasma-gale": ["Plasma Gale - BW7 - Japanese"],
    "japanese/pokekyun-collection": ["Pokemon Japanese XY Pokekyun Collection", "Pok^Kyun Collection - CP3 - Japanese"],
    "japanese/pokemon-go": ["Pokemon Go Japanese"],
    "japanese/raging-surf": ["Pokemon Japanese Sv3a-Raging Surf"],
    "japanese/ruler-of-the-black-flame-deck-build-box": ["Pokemon Japanese Svf-Ruler of the Black Flame Deck Build Box", "Ruler of the Black Flame Deck Build Box - svF - Japanese"],
    "japanese/shield": ["Pokemon Japanese Sword & Shield Shield"],
    "japanese/shiny-collection": ["Shiny Collection - SC - Japanese"],
    "japanese/shiny-star-v": ["Pokemon Japanese Sword & Shield Shiny Star V", "Shiny Star V - S4a - Japanese"],
    "japanese/shiny-treasure-ex": ["Pokemon Japanese Sv4a-Shiny Treasure EX", "Shiny Treasure ex - sv4a - Japanese"],
    "japanese/start-deck-100": ["Start Deck 100 - sI - Japanese"],
    "japanese/start-deck-100-battle-collection": ["Pokemon Japanese MC-Start Deck 100 Battle Collection"],
    "japanese/start-deck-100-battle-collection-corociao-version": ["Pokemon Japanese MP1-Start Deck 100 Battle Collection Corociao Version"],
    "japanese/stellar-miracle-deck-build-box": ["Stellar Miracle Deck Build Box - SVK - Japanese"],
    "japanese/super-burst-impact": ["Pokemon Japanese Sun & Moon Super-Burst Impact"],
    "japanese/svg-special-deck-set": ["Pokemon Japanese Svg-Venusaur & Charizard & Blastoise Special Deck Set EX", "Venusaur/Charizard/Blastoise Spec. Set ex - SVG - Japanese"],
    "japanese/venusaur-starter-set-vmax": ["Pokemon Japanese Sword & Shield Venusaur Vmax Starter Set"],
    "japanese/vmax-climax": ["VMAX Climax - S8b - Japanese", "Pokemon Japanese Sword & Shield Vmax Climax"],
    "japanese/vstar-universe": ["Pokemon Japanese Sword & Shield Vstar Universe", "VSTAR Universe - s12a - Japanese"],
    "japanese/white-flare": ["Pokemon Japanese Sv11w-White Flare"],
    "japanese/wild-blaze": ["Wild Blaze - XY2 - Japanese"],
}

# Beckett embeds rarity in the name and, on early English sets, edition in
# the release label. Never strip a suffix from an unrecognized series.
BGS_LABELS = {
    "pokemon team rocket 1st edition": "english/team-rocket",
    "pokemon gym challenge 1st edition": "english/gym-challenge",
    "pokemon neo genesis unlimited": "english/neo-genesis",
    "pokemon neo discovery unlimited": "english/neo-discovery",
    "pokemon ex firered and leafgreen": "english/ex-firered-leafgreen",
    "pokemon sun and moon burning shadows": "english/burning-shadows",
    "pokemon sun and moon cosmic eclipse": "english/cosmic-eclipse",
    "pokemon tcg scarlet & violet 151": "english/scarlet-violet-151",
    "pokemon tcg scarlet & violet paldean fates": "english/paldean-fates",
    "pokemon tcg scarlet & violet temporal forces": "english/temporal-forces",
    "pokemon tcg scarlet & violet stellar crown": "english/stellar-crown",
    "pokemon tcg mega evolution phantasmal flames": "english/phantasmal-flames",
    "pokemon card game sword & shield vstar universe high class expansion japanese": "japanese/vstar-universe",
    "pokemon card game scarlet & violet clay burst japanese": "japanese/clay-burst",
    "pokemon card game scarlet & violet cyber judge japanese": "japanese/cyber-judge",
    "pokemon sun and moon high class pack tag team gx tag all-stars japanese": "japanese/tag-all-stars",
    "pokemon card game sword & shield infinity zone japanese": "japanese/infinity-zone",
}
BGS_RARITIES = {
    "holo r": "Holo Rare", "ur": "Ultra Rare", "full art ur": "Ultra Rare",
    "sir": "Special Illustration Rare", "ir": "Illustration Rare", "mhr": "Mega Hyper Rare",
    "sr": "Super Rare (SR)", "ar": "Art Rare (AR)", "rrr": "Triple Rare (RRR)", "rr": "Double Rare (RR)",
}

RELEASE_BY_LABEL = {text(label): key for key, labels in RELEASE_LABELS.items() for label in labels}
REPRINTS = {"2/102": "Base Set", "15/102": "Base Set", "15/132": "Gym Challenge", "17/17": "POP Series 5",
            "109/111": "Rising Rivals", "54/99": "Next Destinies", "113/114": "Black & White", "20/111": "Neo Genesis"}
# The text of each listed parallel is specific to that product.
DECK_LABELS = {
    "MBG": "mega gengar ex set holo", "SLD": "darkrai vstar set holo", "SGG": "gengar vmax deck holo",
    "SVG": "charizard ex deck holo", "SVHK": "build set",
}


def serial(value):
    return re.sub(r"^([a-z]*)0+(?=[0-9])", r"\1", value.lower())


def build_releases(load_set, aliases):
    """Only unambiguous surfaces within an evidenced edition qualify."""
    releases = {}
    for key in sorted(set(RELEASE_LABELS).union(BGS_LABELS.values())):
        data = load_set(key)
        year = int(data["released"]["date"][:4])
        language = data["language"]
        code = data.get("code", "")
        first = (language == "ja" and year <= 2016) or key in ("english/team-rocket", "english/gym-challenge")
        expected = "first_edition" if first else "unlimited"
        series = {"MEG": "Mega Evolution", "MEW": "151", "SV11W": "White Flare",
                  "SV9a": "Heat Wave Arena"}.get(code, data["englishName"])
        if not series or (language == "en" and year < 2003 and key not in BGS_LABELS.values()):
            continue
        distinct = {}
        for row in data["cards"]:
            printed = row.get("number", {}).get("printed", "")
            name = row.get("englishName")
            if (not name or (row.get("released") or {}).get("date","")[:4] != str(year)
                    or not re.fullmatch("[A-Za-z]{0,4}[0-9]{1,4}/[A-Za-z]{0,4}[0-9]{1,4}", printed)):
                continue
            rarity = row.get("rarity") or ""
            classic = rarity == "Classic Collection"
            # The same numerator can occur twice in the Classic Collection.
            # Keep those identities separate by full title and denominator.
            index = ("classic." if classic else "") + serial(printed.split("/")[0])
            variants = [v for v in row["variants"] if v.get("edition","unlimited") == expected]
            if len(variants) != 1:
                continue
            v = variants[0]
            if (v["id"] not in {"holo", "non-holo", "holo-25th-anniversary-stamp",
                                "first-edition-holo", "first-edition-non-holo", "unlimited-holo", "unlimited-non-holo"} or
                    v.get("finish") not in ("holo","non_holo") or v.get("role") not in ("standard", "print_run")
                    or (v.get("stamp") and v["id"] != "holo-25th-anniversary-stamp")):
                continue
            # Never map an over-size, metal or original card onto a reprint.
            if classic and printed not in REPRINTS:
                continue
            ids = aliases[key, row["id"]]
            record = [name, printed, SURFACES[v["finish"]], rarity, ids[0] if len(ids) == 1 else ""]
            if language == "ja":
                record.append(row["name"])
            distinct.setdefault(index, []).append(record)
        if distinct:
            releases[key] = [code, language, series, year, expected, data["name"], distinct]
    return releases


def release_identity(releases, facts, company):
    label = text(facts["Set"])
    beckett = company == "BGS"
    key = (BGS_LABELS if beckett else RELEASE_BY_LABEL).get(label)
    if key not in releases:
        return None
    code, language, series, year, edition, local_set, cards = releases[key]
    subset = text(facts["Subset"])
    if language == "ja" and "japanese" not in label and not subset.endswith(" japanese"):
        return None
    if language == "en" and company == "CGC" and "english" not in label:
        return None
    if facts["Year"] != str(year):
        return None
    classic = "classic collection" in label
    local, slash, total = facts["Serial Number"].partition("/")
    if not re.fullmatch(r"[A-Za-z]{0,4}[0-9]{1,4}", local) or (slash and not total):
        return None
    bucket = ("classic." if classic else "") + serial(local)
    observed = title(facts["Card Name"])
    if beckett:
        if subset or facts["Parallel"] or (year <= 2002 and not label.endswith(
                " 1st edition" if edition == "first_edition" else " unlimited")):
            return None
        suffix = next((s for s in sorted(BGS_RARITIES, key=len, reverse=True) if observed.endswith(" " + s)), None)
        if not suffix:
            return None
        observed = title(observed[:-len(suffix) - 1])
    matches = [r for r in cards.get(bucket, []) if
               (title(r[0]) == observed or (r[2] == "holofoil" and observed == title(r[0]) + "-holo"))
               and (not total or serial(total) == serial(r[1].split("/")[1]))]
    if len(matches) != 1:
        return None
    name, number, finish, rarity, dex, *native = matches[0]
    if finish == "non_holo" and re.match(r"(?:fa|full art)/", text(facts["Card Name"])):
        return None
    parallel = text(facts["Parallel"])
    if label == "pokemon ex starter set" and (code != "MBG" or subset != "mega gengar ex set holo japanese"):
        return None
    if label == "vstar starter sets - japanese" and parallel != DECK_LABELS["SLD"]:
        return None
    if "radiant collection" in label and not number.startswith("RC"):
        return None
    if subset.endswith(" japanese"):
        subset = subset[:-9]
        if subset == "holo" or subset.endswith(" holo"):
            if parallel and parallel != subset:
                return None
            parallel, subset = subset, ""
    root = text(rarity).partition(" (")[0]
    if subset and not ((classic and subset in ("rare", "ultra rare")) or (root and subset == root)):
        return None
    if beckett:
        if finish != "holofoil" or rarity != BGS_RARITIES[suffix]:
            return None
    elif edition == "first_edition":
        if parallel != "1st edition" and not (parallel == "1st edition holo" and finish == "holofoil"):
            return None
    elif classic:
        series = "Celebrations Classic Collection"
        if not (parallel == "base" and company == "PSA") and parallel != text(REPRINTS[number]) + " holo":
            return None
    elif parallel not in ("base", ""):
        permitted = {"holo"}
        if root:
            permitted.update((root, root + " holo"))
        if code in DECK_LABELS:
            permitted.add(DECK_LABELS[code])
        if code in ("HIF", "SHF") and number.startswith("SV") and root == "shiny rare":
            permitted.add("shiny vault holo")
        if root == "secret rare":
            permitted.add("secret")
        if rarity == "Shiny Rare (S)":
            permitted.add("s")
        if rarity == "Shiny Super Rare (SSR)":
            permitted.add("ssr")
        if rarity == "Black White Rare (BWR)":
            permitted.add("bw rare")
        if finish != "holofoil" or parallel not in permitted:
            return None
    # Normalize padding for lookup, then emit the catalog spelling of a
    # prefixed number so the client can request its exact bucket (SV098).
    local = number.partition("/")[0].lower()
    return (str(int(local)) if local.isdecimal() else local), dict(
        name=name, set=series, number=number, year=year, language=language, finish=finish, edition=edition,
        special="", **({"dexId": dex} if dex else {}),
        **({"nativeName": native[0], "nativeSet": local_set} if native else {}))


# Same collector number and finish, different product. A sale must carry the
# named distribution and map to exactly one variant-level TCGplayer product.
# The app requires that product ID as well. Never use a base card ID for it.
SPECIALS = {
    "english/brilliant-stars": {"cosmos-holo": ("Mew V Box", ("Mew V Box",))},
    "english/scarlet-violet-151": {"cosmos-holo": ("151 Collection—Alakazam ex", ("Alakazam EX Box",))},
    # These deck stamps contain their own numbers, distinct from the card number.
    "english/battle-academy-2020": {
        "non-holo-charizard-36-silhouette-stamp": (None, ("Charizard Deck #36",)),
        "non-holo-pikachu-15-silhouette-stamp": (None, ("Pikachu Deck #15",)),
    },
    "english/gym-heroes": {"unlimited-holo-prerelease": ("Gym Heroes Prerelease", (
        "League Prerelease Promo (Holo)",))},
    "english/stellar-crown": {"non-holo-seven-eleven-stamp": ("7-Eleven", ("7-Eleven Exclusive",))},
    "english/obsidian-flames": {
        "reverse-holo-obsidian-flames-stamp": ("Gift with purchase (Europe)", ("Europe Exclusive",)),
        "cosmos-holo": ("Tyranitar ex Premium Collection", ("Tyranitar ex Premium Collection",)),
    },
    "english/wizards-black-star-promos": {"cosmos-holo": ("Pokémon League", ("Pokemon TCG League",))},
    "english/prismatic-evolutions": {
        "cosmos-holo": ("Prismatic Evolutions Mini Tin 8-Pack", ("(Cosmos Holo) Costco Exclusive 8-Tin Bundle",)),
        "holo-pokemon-day-2025-stamp": ("Pokémon Day 2025", ("Pokemon Day 2025",)),
        "holo-prismatic-evolutions-stamp": ("Prismatic Evolutions Surprise Box", (
            "Surprise Box Exclusive", "Surprise Box (Prismatic Evolutions Stamp) (Holo)")),
    },
    "english/temporal-forces": {
        "cosmos-holo-pokemon-day-2026-stamp": ("Pokémon Day 2026", (
            "Pokemon Day 2026 Collection", "Pokémon Day Collection (Cosmos Holo)")),
    },
    "english/mega-evolution-base-set": {
        "holo-mega-evolution-stamp": ("Mega Evolution Enhanced Booster Display Box", (
            "Enhanced Booster Box Topper", "Enhanced Booster Display Box (Mega Evolution Stamp)")),
        "reverse-holo-pokemon-day-2026-stamp": ("Pokémon Day 2026", ("Pokémon Day Promo (Reverse Holo)",)),
    },
    "english/journey-together": {
        "holo-journey-together-stamp": ("Journey Together Enhanced Booster Display Box", ("Enhanced Booster Box Topper",)),
    },
    "english/ancient-origins": {
        "cosmos-holo": ("Legacy Evolution Pin Collection", ("Legacy Evolution Pin Collection (Cosmos Holo)",)),
    },
    "english/sv-black-star-promos": {"holo-pokemon-center-stamp": None, "holo-staff-prerelease": None},
}
SPECIAL_LABELS = {
    "pokemon sword & shield brilliant stars": "english/brilliant-stars",
    **{label: key for label, key in RELEASE_BY_LABEL.items() if key in SPECIALS},
    **{label: PROMOS["svp"][0] for label, code in PROMO_LABELS.items() if code == "svp"},
    "gym heroes - unlimited - english": "english/gym-heroes",
    "battle academy - english": "english/battle-academy-2020",
    "mega evolution - meg en - english": "english/mega-evolution-base-set",
    "pokemon wizards of the coast black star promos": "english/wizards-black-star-promos",
    "pokemon tef en-temporal forces": "english/temporal-forces",
    "temporal forces - tef en - english": "english/temporal-forces",
    "prismatic evolutions - pre en - english": "english/prismatic-evolutions",
    "ancient origins - english": "english/ancient-origins",
}


def labeled_products(read):
    products = defaultdict(list)
    for sku, item in json.loads(read("ids/tcgplayer.json"))["cards"].items():
        if item["$kind"] == "variant" and re.fullmatch("[1-9][0-9]{4,5}", sku):
            products[item["set"], item["card"], item["id"]].append(sku)
    return products


def build_specials(load_set, products):
    entries = {}
    for key, rules in SPECIALS.items():
        data = load_set(key)
        series = {"MEG": "Mega Evolution", "MEW": "151"}.get(data.get("code"), data["englishName"])
        result = {}
        for card in data["cards"]:
            for v in card["variants"]:
                kind = v["id"]
                ids = products[key, card["id"], kind]
                roles = ("standard", "special") if key == "english/battle-academy-2020" else ("special",)
                if (kind not in rules or len(ids) != 1 or v.get("role") not in roles
                        or v.get("finish") not in ("holo", "cosmos_holo", "reverse_holo", "non_holo")):
                    continue
                if any(x.get("role") == "oversized" for x in card["variants"]):
                    continue
                linked = [d["name"] for d in v.get("distributions", [])]
                if kind == "holo-pokemon-center-stamp":
                    labels = [d["name"] for x in card["variants"] if x["id"] == "holo" for d in x.get("distributions", [])
                              if "pokemon center elite trainer box" in text(d["name"])]
                elif kind == "holo-staff-prerelease":
                    labels = [d + "-Staff" for d in linked if d.endswith(" Prerelease")]
                else:
                    distribution, labels = rules[kind]
                    if ((distribution is not None and distribution not in linked) or
                            (key == "english/wizards-black-star-promos" and card["id"] != "11")):
                        continue
                printed = card.get("number", {}).get("printed", "")
                if not re.fullmatch("[0-9]{1,3}(/[0-9]{1,3})?", printed):
                    continue
                year = int(card["released"]["date"][:4])
                if kind.endswith("-pokemon-day-2026-stamp"):
                    year = 2026
                elif ids[0] == "602867":  # 2024 Tyranitar ex Premium Collection reprint
                    year = 2024
                for label in labels:
                    token = str(int(printed.split("/")[0])) + "." + product(label)
                    if token in result:
                        raise ValueError("Ambiguous product label")
                    result[token] = [ids[0], card["name"], printed, year,
                                     "reverse_holofoil" if v["finish"] == "reverse_holo" else SURFACES[v["finish"]], kind]
        entries[key] = [series, int(data["released"]["date"][:4]), result]
    return entries


def special_identity(specials, facts):
    key = SPECIAL_LABELS.get(text(facts["Set"]))
    if not key or not re.fullmatch(r"[0-9]{1,3}(?:/[0-9]{1,3})?", facts["Serial Number"]):
        return None
    series, launch, copies = specials[key]
    local, _, total = facts["Serial Number"].partition("/")
    label = re.sub(r" pokemon center etb \(holo\)$", " pokemon center elite trainer box", text(facts["Parallel"]))
    token = str(int(local)) + "." + product(label)
    if token not in copies:
        return None
    sku, name, number, year, finish, kind = copies[token]
    if facts["Subset"] and not (kind == "unlimited-holo-prerelease" and text(facts["Subset"]) == "rare"):
        return None
    observed = text(facts["Card Name"])
    if finish in ("cosmos_holofoil", "holofoil"):
        observed = observed.removesuffix("-holo")
    if (str(year) != facts["Year"] or re.match(r"(?:fa|full art)/", observed) or title(name) != title(observed) or
            (total and (not number.partition("/")[2] or int(total) != int(number.partition("/")[2])))):
        return None
    return "sku" + sku, dict(name=name, set=series, number=number, year=year, language="en", finish=finish,
                             edition="unlimited", special=kind, sku=sku, setYear=launch)
