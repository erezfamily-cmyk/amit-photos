"""apply_photo_text: SQL quoting, skipping, length limits, photos.json patch keeps the file format."""
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import apply_photo_text as apt  # noqa: E402

REPORT = {"proposals": [
    {"id": "a", "reasons": ["title does not match the picture"], "title_he": "שרקרק בטיסה", "title_en": "Bee-eater's Catch",
     "description_he": "שרקרק עם חרק במקור", "description_en": "A bee-eater with an insect; it's mid-air."},
    {"id": "b", "reasons": ["title is only a category name", "no description"], "title_he": "x" * 200, "title_en": "Ok", "description_he": "", "description_en": "d"},
    {"id": "c", "reasons": ["no description"], "title_he": "דלג", "title_en": "Skip", "description_he": "ד", "description_en": "d"},
]}


def test_sql_runs_in_sqlite_and_quotes_apostrophes():
    updates = apt.updates_from(REPORT, skip={"c"})
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE photos (id TEXT, title TEXT, title_en TEXT, description TEXT, description_en TEXT)")
    for pid in "abc":
        db.execute("INSERT INTO photos VALUES (?, 'old', 'old', 'old', 'old')", (pid,))
    db.executescript(apt.to_sql(updates))
    rows = {r[0]: r[1:] for r in db.execute("SELECT * FROM photos")}
    assert rows["a"] == ("שרקרק בטיסה", "Bee-eater's Catch", "שרקרק עם חרק במקור", "A bee-eater with an insect; it's mid-air.")
    assert rows["b"] == ("old", "Ok", "old", "d")  # overlong Hebrew title and empty description left alone
    assert rows["c"] == ("old", "old", "old", "old")  # skipped


def test_photos_json_patch_changes_only_known_ids_and_keeps_format(tmp_path):
    f = tmp_path / "photos.json"
    original = [{"id": "a", "title": "טווס", "description": ""}, {"id": "z", "title": "אחר", "description": "ש"}]
    f.write_text(json.dumps(original, ensure_ascii=False, indent=2), encoding="utf-8")
    changed = apt.patch_photos_json(apt.updates_from(REPORT), f)
    assert changed == 2
    raw = f.read_text(encoding="utf-8")
    data = json.loads(raw)
    assert data[0]["title"] == "שרקרק בטיסה" and data[1]["title"] == "אחר"
    assert raw == json.dumps(data, ensure_ascii=False, indent=2)  # same format as agent_photos.py writes


def test_only_the_weak_fields_change():
    report = {"proposals": [
        {"id": "shared", "reasons": ["title shared by 9 photos"], "title_he": "טחנה בסערה", "title_en": "Mill",
         "description_he": "חדש", "description_en": "new"},
        {"id": "nodesc", "reasons": ["no description"], "title_he": "כותרת אחרת", "title_en": "Other",
         "description_he": "תיאור", "description_en": "desc"},
    ]}
    got = dict(apt.updates_from(report))
    assert got["shared"] == {"title": "טחנה בסערה", "title_en": "Mill"}
    assert got["nodesc"] == {"description": "תיאור", "description_en": "desc"}
