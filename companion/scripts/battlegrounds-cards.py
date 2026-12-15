"""Build an offline facts index from pinned English HearthstoneJSON releases.

Run from companion/ with Python 3.10+ and a directory holding the source files.
Download each URL listed in SOURCES under its corresponding filename, then run
python3 scripts/battlegrounds-cards.py /path/to/directory
No game text, images, models, live pool queries or network access at runtime.
Card data © Blizzard Entertainment. HearthstoneJSON is maintained by HearthSim.
"""
from hashlib import sha256
import json
from pathlib import Path
import re
import sys
from xml.etree import ElementTree

SOURCES = {
    "cards.json": (
        "https://api.hearthstonejson.com/v1/260263/enUS/cards.json",
        "14906d398c0faf4765a477a7059c743505997d2c99b4dd3b02f5007a9adab334",
    ),
    "choice.json": (
        "https://api.hearthstonejson.com/v1/187190/enUS/cards.json",
        "69e882b5dff556ce1ecb067b892b9dadc995f5c37a9d22f664becb581c49454d",
    ),
    "quests.json": (
        "https://api.hearthstonejson.com/v1/148211/enUS/cards.json",
        "8e849ff5d91b8a4218cb93363e178040e1676bdb3b9f362b2a2f08a6e42cef90",
    ),
    "dragons.json": (
        "https://api.hearthstonejson.com/v1/42174/enUS/cards.json",
        "7321ea38837f989650427cfc9d2d6f66de82942bdfc4df9cb76b7f60069134fa",
    ),
    "old.json": (
        "https://api.hearthstonejson.com/v1/35747/enUS/cards.json",
        "cd50550ce04b96c1ee9ab66c5825164830ba3ee18aa2dd1b69ced6b60eceb6ad",
    ),
    "old.xml": (
        "https://raw.githubusercontent.com/HearthSim/hs-data/dc7133a2a1bcec082f69d4dc465625f45bba5e18/CardDefs.xml",
        "2ac3bec61c4c9efdcab2923a47b3fa2127a23c08d758debb384f68753fb0079a",
    ),
}
OUTPUT = Path(__file__).resolve().parents[1] / "src/battlegrounds/catalog.ts"

# The first Dragons patch includes Holy Mackerel, distinct from the later
# Holy Mecherel. Keep the historical variants with reviewed effects only.
DRAGON_PRINTS = {
    "BGS_004", "BGS_041", "BGS_068", "BOT_312", "BRM_006",
    "CFM_316", "FP1_024", "ICC_029", "OG_216",
}

# Season 2 Quests. These prints were reviewed together, including the
# Attack-only Nether Drake and the older Bristleback Knight Frenzy.
QUEST_PRINTS = {
    "BG20_102", "BG20_105", "BG20_203", "BG20_204", "BG21_013", "BG21_015",
    "BG21_022", "BG21_027", "BG23_352", "BG23_362", "BG24_003", "BG_CFM_315",
    "BG_CFM_316", "BG_GVG_113", "BG_LOOT_078", "BG_OG_256", "BGS_040",
}


def source(folder, file):
    data = (folder / file).read_bytes()
    if sha256(data).hexdigest() != SOURCES[file][1]:
        raise ValueError(f"Expected {file} from {SOURCES[file][0]}")
    return data


def launch_cards(folder):
    # The first JSON release predated the fields for tier, pool and gold links.
    cards = json.loads(source(folder, "old.json"))
    by_id = {c["id"]: c for c in cards}
    for entity in ElementTree.fromstring(source(folder, "old.xml")):
        tags = {tag.get("enumID"): int(tag.get("value")) for tag in entity
                if tag.get("enumID") in {"1429", "1440", "1456"}}
        if tags.get("1456") == 1 and tags.get("1440"):
            by_id[entity.get("CardID")].update(
                techLevel=tags["1440"], isBattlegroundsPoolMinion=True,
                battlegroundsPremiumDbfId=tags.get("1429"),
            )
    return cards


def tribe(race):
    return "Mech" if race == "MECHANICAL" else race.title()


# These are features of the ability, not necessarily keywords on the body.
# e.g. a unit that *grants* Divine Shield does not start with Divine Shield.
KEYWORDS = {
    "TRIGGER_VISUAL": "", "InvisibleDeathrattle": "", "BACON_RALLY": "rally",
    "BACON_SPELLCRAFT_ID": "spellcraft", "END_OF_TURN_TRIGGER": "end of turn",
    "MODULAR": "magnetic", "KEYWORD_RESILIENT": "resilient", "BACON_MISSION": "mission",
}
FEATURES = {
    "summon": r"(?:^|: |, |\. )summon (?!a .*for your opponent)",
    "buff": r"\bgive (?:another |all |your |a |adjacent |other |friendly )[^.]+\+\d",
    "gold": r"\bgold\b",
    "cleave": r"also damages .+next to",
    "end of turn": r"at the end of your turn,",
    "start of combat": r"^start of combat:",
    "activation": r"activate \(",
}
TRIBES = re.compile(r"\b(Beast|Demon|Dragon|Elemental|Mech|Murloc|Naga|Pirate|Quilboar|Undead|Aberration)s?\b")


def metadata(card, by_dbf):
    spell = card["type"] == "BATTLEGROUND_SPELL"
    gold = by_dbf.get(card.get("battlegroundsPremiumDbfId"))
    races = card.get("races", [card["race"]] if card.get("race") else [])
    text = " ".join(re.sub(r"<[^>]*>|\[x\]", "", card.get("text", "")).split())
    tags = {KEYWORDS.get(m, m.lower().replace("_", " ")) for m in card.get("mechanics", [])}
    tags.update(key for key, pattern in FEATURES.items() if re.search(pattern, text, re.I))
    if not text:
        tags.add("plain")
    tags.discard("")
    # Lobby availability under battlegroundsAssociatedRaces says nothing
    # about who a spell can buff (e.g. Sanctify needs Divine Shield).
    targets = set(TRIBES.findall(text))
    row = [
        card["id"], card["name"], "/".join(map(tribe, races)), card["techLevel"],
        card.get("attack", 0), card.get("health", 0), card["cost"] if spell else -1,
        ",".join(sorted(tags)), ",".join(sorted(targets)), gold["id"] if gold else "",
    ]
    if gold and (gold.get("attack"), gold.get("health")) != (2 * row[4], 2 * row[5]):
        row += [gold.get("attack", 0), gold.get("health", 0)]
    return row


def pool(c):
    return bool(c.get("isBattlegroundsPoolMinion") or c.get("isBattlegroundsPoolSpell"))


def select(cards):
    # Prefer the Battlegrounds version over matching names in other modes.
    # Skip ambiguous variants that have incompatible abilities.
    selected = {}
    for c in cards:
        if not c.get("techLevel") or c.get("battlegroundsNormalDbfId"):
            continue
        if c["type"] not in ("MINION", "BATTLEGROUND_SPELL") or c["name"].startswith("[") or c["name"] == "Deprecated":
            continue
        if c["set"] != "BATTLEGROUNDS" and not (c.get("collectible") or c.get("battlegroundsPremiumDbfId")):
            continue
        rank = (pool(c), c["set"] == "BATTLEGROUNDS", bool(c.get("battlegroundsPremiumDbfId")))
        previous = selected.get(c["name"])
        if previous is None or rank > previous[0]:
            selected[c["name"]] = rank, c
        elif rank == previous[0] and (not previous[1] or previous[1].get("text") != c.get("text")):
            selected[c["name"]] = rank, None
    return [c for _, c in selected.values() if c]


def table(key, cards, by_dbf):
    lines = [f"export const {key}: readonly CardRow[] = ["]
    for card in sorted(cards, key=lambda c: c["id"]):
        lines.append("  " + json.dumps(metadata(card, by_dbf), ensure_ascii=False, separators=(",", ":")) + ",")
    return "\n".join(lines + ["]\n"])


def build(folder):
    current = json.loads(source(folder, "cards.json"))
    classic = launch_cards(folder)
    dragons = json.loads(source(folder, "dragons.json"))
    dragon_dbf = {c["dbfId"]: c for c in dragons}
    quests = json.loads(source(folder, "quests.json"))
    quest_dbf = {c["dbfId"]: c for c in quests}
    by_dbf = {c["dbfId"]: c for c in current}
    old_by_dbf = {c["dbfId"]: c for c in classic if "dbfId" in c}
    ordinary = select(current)
    # Only Discover offers expose stable printed stats. In combat or a shop,
    # buffs and damage make the same numbers poor evidence of a version.
    choices = json.loads(source(folder, "choice.json"))
    choice_dbf = {c["dbfId"]: c for c in choices}
    printed = {c["id"]: (c.get("attack"), c.get("health")) for c in ordinary}
    variants = [c for c in choices if c.get("isBattlegroundsPoolMinion") and c["id"] in printed
                and (c["attack"], c["health"]) != printed[c["id"]]]
    return """// Generated by scripts/battlegrounds-cards.py from HearthstoneJSON 260263, 187190, 148211, 42174 and 35747.
// Card data © Blizzard Entertainment. Pool flags describe the build, not the live lobby.
export type CardRow = readonly [
  id: string, name: string, tribe: string, tier: number, attack: number, health: number,
  spellPrice: number, tags: string, targets: string, goldenId: string, goldAttack?: number, goldHealth?: number,
]

""" + "\n".join([
        table("poolCards", [c for c in ordinary if pool(c)], by_dbf),
        table("extraCards", [c for c in ordinary if not pool(c)], by_dbf),
        table("earlierChoices", variants, choice_dbf),
        table("questCards", [c for c in quests if c["id"] in QUEST_PRINTS], quest_dbf),
        table("dragonCards", [c for c in dragons if c["id"] in DRAGON_PRINTS], dragon_dbf),
        table("launchCards", [c for c in classic if pool(c)], old_by_dbf),
    ])


if __name__ == "__main__":
    OUTPUT.write_text(build(Path(sys.argv[1])), encoding="utf-8")
