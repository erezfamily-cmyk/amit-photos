#!/usr/bin/env python3
"""מציג את הלוחות ומייצא את כל הפינים בחשבון Pinterest לקובץ JSON. קריאה בלבד — לא משנה כלום."""

import json, os, sys, requests

TOKEN = os.environ.get("PINTEREST_ACCESS_TOKEN", "").strip()
if not TOKEN:
    print("❌ חסר PINTEREST_ACCESS_TOKEN")
    sys.exit(1)

API = "https://api.pinterest.com/v5"
HEADERS = {"Authorization": f"Bearer {TOKEN}"}
OUT = os.environ.get("PINS_EXPORT", "pins_export.json")
FIELDS = ("id", "title", "description", "link", "alt_text", "board_id", "created_at")


def get_all(endpoint):
    items, bookmark = [], None
    while True:
        params = {"page_size": 100}
        if bookmark:
            params["bookmark"] = bookmark
        response = requests.get(f"{API}/{endpoint}", headers=HEADERS, params=params, timeout=30)
        if not response.ok:
            print(f"❌ {endpoint}: HTTP {response.status_code} {response.text[:200]}")
            sys.exit(1)
        data = response.json()
        items.extend(data.get("items", []))
        bookmark = data.get("bookmark")
        if not bookmark or not data.get("items"):
            return items


boards = get_all("boards")
print(f"\n📋 לוחות ({len(boards)}):")
for b in boards:
    print(f"  • {b['name']} (ID: {b['id']}, פינים: {b.get('pin_count', '?')})")

pins = get_all("pins")
board_names = {b["id"]: b["name"] for b in boards}
def small_image(pin):
    images = (pin.get("media") or {}).get("images") or {}
    for size in ("150x150", "400x300", "600x"):
        if images.get(size, {}).get("url"):
            return images[size]["url"]
    return ""


export = [{**{k: p.get(k) for k in FIELDS}, "board": board_names.get(p.get("board_id"), ""), "image": small_image(p)} for p in pins]
with open(OUT, "w", encoding="utf-8") as f:
    json.dump(export, f, ensure_ascii=False, indent=1)
print(f"\n📌 {len(export)} פינים נשמרו ב-{OUT}")
for p in export[:10]:
    print(f"  • {p.get('title') or '(ללא כותרת)'} — https://pinterest.com/pin/{p['id']}")
