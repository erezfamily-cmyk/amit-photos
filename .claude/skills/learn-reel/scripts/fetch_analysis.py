#!/usr/bin/env python3
"""Read one public analysis page and save its lesson data and photo.

    python3 fetch_analysis.py <photo_id | /learn/ URL> <work_dir>
"""
import html
import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

SITE = "https://amitphotos.com"


def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; learn-reel)"})
    with urllib.request.urlopen(request, timeout=90) as response:
        return response.read()


def photo_id_from(value):
    match = re.fullmatch(r"(?:https://amitphotos\.com)?(?:/?learn/)?([A-Za-z0-9_-]{8,})/?(?:[?#].*)?", value.strip())
    if not match:
        raise ValueError(f"Not a photo id or an amitphotos.com/learn/ link: {value}")
    return match.group(1)


def text(fragment):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", fragment))).strip()


def parse(page, photo_id):
    def first(pattern):
        match = re.search(pattern, page, re.S)
        return html.unescape(match.group(1)).strip() if match else ""

    points = [
        {"x": float(x), "y": float(y), "label": text(label)}
        for x, y, label in re.findall(
            r'class="ann"[^>]*?left:([\d.]+)%;top:([\d.]+)%.*?<span class="lang-he">(.*?)</span>', page, re.S)
    ]
    settings = [
        {"name": html.unescape(name), "value": text(value), "why": text(why)}
        for name, value, why in re.findall(
            r'class="cam-label" data-he="([^"]*)".*?class="cam-value">(.*?)</div>'
            r'(?:\s*<div class="cam-desc lang-he">(.*?)</div>)?', page, re.S)
    ]
    box = first(r'<div class="comp-box">\s*<div class="lang-he">(.*?)</div>')
    return {
        "photo_id": photo_id,
        "url": f"{SITE}/learn/{photo_id}",
        "title_he": first(r'class="page-title" data-he="([^"]*)"'),
        "title_en": first(r'class="page-title"[^>]*data-en="([^"]*)"'),
        "rule": first(r'class="rule-badge" data-he="([^"]*)"'),
        "points": points,
        "settings": settings,
        "composition": [text(p) for p in re.findall(r"<p>(.*?)</p>", box, re.S)],
        "tags": [text(t) for t in re.findall(r'<span class="tag">(.*?)</span>', page)],
    }


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    photo_id = photo_id_from(sys.argv[1])
    work = Path(sys.argv[2])
    work.mkdir(parents=True, exist_ok=True)
    try:
        page = get(f"{SITE}/learn/{photo_id}").decode("utf-8")
    except urllib.error.HTTPError as error:
        sys.exit(f"No analysis page for {photo_id} (HTTP {error.code}). The post must link to one, so stop here.")
    data = parse(page, photo_id)
    if not data["title_he"] or not data["composition"]:
        sys.exit("The page has no analysis text (or its markup changed). Look at it before going on.")

    live = json.loads(get(f"{SITE}/api/photos"))
    live = live if isinstance(live, list) else live.get("photos", [])
    if photo_id not in {p.get("id") for p in live}:
        print("WARNING: this photo is not in the live gallery. Ask Amit before making a reel of it.")
    protected = Path("data/third_party_art.json")
    if protected.exists() and photo_id in protected.read_text(encoding="utf-8"):
        print("WARNING: this photo is on the third-party-art list and must not be promoted.")

    (work / "photo.webp").write_bytes(get(f"{SITE}/photos/{photo_id}.webp"))
    (work / "analysis.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(data, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
