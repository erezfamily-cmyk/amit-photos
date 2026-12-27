#!/usr/bin/env python3
"""Write instagram.txt and facebook.txt from reel.json. Both end by sending people to this photo's analysis.

    python3 captions.py <work_dir>
"""
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlencode

FIXED = ["#amitphotos", "#צילום", "#קומפוזיציה", "#טיפיםלצילום", "#photography"]


def build(spec):
    c = spec["caption"]
    topics = ["#" + re.sub(r"[\s#־-]+", "", t) for t in c["topics"]][:3]
    blocks = [f"📸 {c['hook']}", c["body"]]
    if c.get("settings"):
        blocks.append(f"📏 {c['settings']}")
    blocks.append(f"❓ {c['question']}")
    for block in blocks:
        if re.search(r"https?://|amitphotos\.com", block):
            raise ValueError("Keep links out of the caption text; this script adds the right one per network.")
    body = "\n\n".join(blocks)
    title = f"„{spec['title']}”"
    url = f"https://amitphotos.com/learn/{spec['photo_id']}?" + urlencode({
        "utm_source": "facebook", "utm_medium": "organic_social",
        "utm_campaign": "learn_reel", "utm_content": spec["slug"]})
    # Instagram does not make caption links clickable, so it points to the bio link instead.
    instagram = f"{body}\n\n👉 הניתוח המלא של {title}: „ניתוחי צילום” בקישור בביו\n\n{' '.join(FIXED + topics)}"
    facebook = f"{body}\n\n#צילום {' '.join(topics[:2])} #amitphotos\n\n👉 הניתוח המלא של {title}:\n{url}"
    return instagram, facebook


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    work = Path(sys.argv[1])
    instagram, facebook = build(json.loads((work / "reel.json").read_text(encoding="utf-8")))
    for name, value in (("instagram", instagram), ("facebook", facebook)):
        (work / f"{name}.txt").write_text(value + "\n", encoding="utf-8")
        print(f"=== {name} ===\n{value}\n")


if __name__ == "__main__":
    main()
