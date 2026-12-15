"""Build local portrait fingerprints. Requires Pillow and a directory of HearthstoneJSON 256x JPGs."""
import argparse
import base64
import json
import math
import runpy
from pathlib import Path

from PIL import Image


def descriptor(path):
    # Compare relative color changes across a 7 by 9 grid inside the portrait.
    # Local centering removes most of the yellow tint from shields. Clip sparks.
    with Image.open(path) as image:
        if image.size != (256, 256):
            raise ValueError(path)
        pixels = image.convert("RGB").load()
        cells = []
        for j in range(-4, 5):
            for i in range(-3, 4):
                x, y = int(128 + i * .07 * 256), int(128 + j * .07 * 256)
                values = [pixels[u, v] for u in range(x - 8, x + 9) for v in range(y - 8, y + 9)]
                cells.append([sum(c) / len(c) for c in zip(*values)])
    means = [sum(c) / len(c) for c in zip(*cells)]
    diff = [v - m for cell in cells for v, m in zip(cell, means)]
    scale = max(14, math.sqrt(sum(v*v for v in diff) / len(diff)))
    codes = [7 + max(-7, min(7, round(v * 3.5 / scale))) for v in diff] + [0]
    return base64.b64encode(bytes(a * 16 + b for a, b in zip(codes[::2], codes[1::2]))).decode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cards", type=Path, help="Source directory used by battlegrounds-cards.py")
    parser.add_argument("art", type=Path, help="Local cache, one CARD_ID.jpg per card")
    parser.add_argument("--fetch", action="store_true", help="Fetch missing public reference files")
    parser.add_argument("--spells", action="store_true", help="Build the separate Tavern spell index")
    args = parser.parse_args()
    source = runpy.run_path(str(Path(__file__).with_name("battlegrounds-cards.py")))
    current = source["select"](json.loads(source["source"](args.cards, "cards.json")))
    if args.spells:
        names = {c["id"]: c["name"] for c in current if c["type"] == "BATTLEGROUND_SPELL"}
    else:
        original = [card for card in source["launch_cards"](args.cards) if source["pool"](card)]
        names = {c["id"]: c["name"] for c in current + original if c["type"] == "MINION"}
        for file, prints in [("dragons.json", "DRAGON_PRINTS"), ("quests.json", "QUEST_PRINTS")]:
            for card in json.loads(source["source"](args.cards, file)):
                if card["id"] in source[prints] and card["name"] not in names.values():
                    names[card["id"]] = card["name"]
    if args.fetch:
        from urllib.request import urlopen
        from urllib.error import HTTPError
        args.art.mkdir(parents=True, exist_ok=True)
        for key in sorted(names):
            path = args.art / (key + ".jpg")
            if not path.exists() and key.replace("_", "").isalnum():
                try:
                    with urlopen("https://art.hearthstonejson.com/v1/256x/" + key + ".jpg", timeout=20) as f:
                        path.write_bytes(f.read(200000))
                except HTTPError as err:
                    if err.code != 404:
                        raise
    records = set()
    for key, name in sorted(names.items()):
        path = args.art / (key + ".jpg")
        if path.is_file():
            records.add((name, descriptor(path)))
        else:
            print("Unavailable", key)
    out = Path(__file__).resolve().parents[1] / "src/battlegrounds" / ("spells.json" if args.spells else "portraits.json")
    out.write_text("[\n" + ",\n".join(json.dumps(row, ensure_ascii=False) for row in sorted(records)) + "\n]\n")


if __name__ == "__main__":
    main()
