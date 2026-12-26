#!/usr/bin/env python3
"""Turn approved proposals from audit_photo_text.py into a D1 update and a photos.json patch.

  python scripts/apply_photo_text.py report.json --sql out.sql [--skip id1,id2] [--write-json]

- out.sql: one UPDATE per photo (title, title_en, description, description_en), values quoted for
  SQLite. Run it against D1 only after the proposals were reviewed.
- --write-json: also update title/description in data/photos.json for photos that appear there
  (D1 wins in the gallery, this only keeps the two sources in step).
Category suggestions are never applied here: they are reviewed one by one.
"""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PHOTOS_JSON = ROOT / "data" / "photos.json"
FIELDS = ("title", "title_en", "description", "description_en")
MAX_LEN = {"title": 60, "title_en": 80, "description": 300, "description_en": 500}


def sql_quote(value):
    return "'" + str(value).replace("'", "''") + "'"


def clean(value, field):
    text = " ".join(str(value or "").split())
    if not text or len(text) > MAX_LEN[field]:
        return None
    return text


def updates_from(report, skip=()):
    """[(id, {field: value})] for proposals not skipped.

    The title changes only when the title was the problem, the description only when it was
    missing or the title described another picture; empty or overlong text is left out."""
    out = []
    for pr in report.get("proposals", []):
        if pr["id"] in skip:
            continue
        reasons = pr.get("reasons") or []
        mismatch = "title does not match the picture" in reasons
        new_title = mismatch or any(r.startswith(("title is only", "title shared")) for r in reasons)
        new_description = mismatch or "no description" in reasons
        values = {}
        if new_title:
            values["title"] = clean(pr.get("title_he"), "title")
            values["title_en"] = clean(pr.get("title_en"), "title_en")
        if new_description:  # a good description stays, unless it was written for the wrong subject
            values["description"] = clean(pr.get("description_he"), "description")
            values["description_en"] = clean(pr.get("description_en"), "description_en")
        values = {k: v for k, v in values.items() if v}
        if values:
            out.append((pr["id"], values))
    return out


def to_sql(updates):
    lines = []
    for pid, values in updates:
        sets = ", ".join(f"{field} = {sql_quote(values[field])}" for field in FIELDS if field in values)
        lines.append(f"UPDATE photos SET {sets} WHERE id = {sql_quote(pid)};")
    return "\n".join(lines) + "\n"


def patch_photos_json(updates, path=PHOTOS_JSON):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    photos = data.get("photos", data) if isinstance(data, dict) else data
    by_id = {p.get("id"): p for p in photos}
    changed = 0
    for pid, values in updates:
        photo = by_id.get(pid)
        if not photo:
            continue
        for field in ("title", "description"):
            if field in values and photo.get(field) != values[field]:
                photo[field] = values[field]
                changed += 1
    Path(path).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return changed


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("report")
    ap.add_argument("--sql", required=True)
    ap.add_argument("--skip", default="", help="comma-separated photo ids to leave as they are")
    ap.add_argument("--write-json", action="store_true")
    args = ap.parse_args(argv)
    report = json.loads(Path(args.report).read_text(encoding="utf-8"))
    skip = {s.strip() for s in args.skip.split(",") if s.strip()}
    updates = updates_from(report, skip)
    Path(args.sql).write_text(to_sql(updates), encoding="utf-8")
    print(f"{len(updates)} photos -> {args.sql}")
    if args.write_json:
        print(f"photos.json fields changed: {patch_photos_json(updates)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
