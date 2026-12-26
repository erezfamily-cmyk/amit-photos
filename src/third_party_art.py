"""Photos of other people's artwork (murals, graffiti, sculptures) or of trademarks.

They stay in the portfolio, but the automated social and video pipelines must never
post them, and they are never offered for sale. The list lives in
data/third_party_art.json, shared with worker.js and gallery.js.
"""
import json
from pathlib import Path

LIST_FILE = Path(__file__).resolve().parent.parent / "data" / "third_party_art.json"


def _load_ids():
    data = json.loads(LIST_FILE.read_text(encoding="utf-8"))
    return frozenset(str(p["id"]) for p in data["photos"])


THIRD_PARTY_ART_IDS = _load_ids()


def is_third_party_art(photo):
    """True for a photo dict (or a bare id) on the third-party art list."""
    photo_id = photo.get("id") if isinstance(photo, dict) else photo
    return str(photo_id) in THIRD_PARTY_ART_IDS


def without_third_party_art(photos):
    """The photos that may be promoted: drops every photo on the list."""
    return [p for p in photos if not is_third_party_art(p)]
