#!/usr/bin/env python3
"""מתקן כותרות ותיאורים של פינים קיימים לפי קובץ תיקונים.

ברירת המחדל היא ריצת ניסיון שרק מדפיסה. עדכון אמיתי רק עם APPLY=true.
לפני כל עדכון בודקים שהפין עדיין נושא את הכותרת הישנה — פין ששונה בינתיים (ידנית) לא נוגעים בו.
"""

import json, os, sys, time
from pathlib import Path

import requests

API = "https://api.pinterest.com/v5"
FIXES = Path(os.environ.get("PIN_FIXES", "data/pinterest_fixes_20261226.json"))
REPORT = Path(os.environ.get("PIN_FIX_REPORT", "pin_fix_report.json"))
APPLY = os.environ.get("APPLY", "").strip().lower() == "true"
LIMIT = int(os.environ.get("LIMIT", "0") or 0)


def patch_body(fix):
    body = {}
    if fix.get("title"):
        body["title"] = fix["title"][:100]
    if "description" in fix:
        body["description"] = fix["description"][:800]
    return body


def main():
    token = os.environ.get("PINTEREST_ACCESS_TOKEN", "").strip()
    if not token:
        print("❌ חסר PINTEREST_ACCESS_TOKEN")
        return 1
    headers = {"Authorization": f"Bearer {token}"}
    fixes = json.loads(FIXES.read_text(encoding="utf-8"))
    if LIMIT:
        fixes = fixes[:LIMIT]
    print(f"{'עדכון אמיתי' if APPLY else 'ריצת ניסיון'}: {len(fixes)} פינים")
    report, counts = [], {"updated": 0, "would_update": 0, "skipped_changed": 0, "missing": 0, "failed": 0}
    for fix in fixes:
        pin_id, body = fix["pin"], patch_body(fix)
        current = requests.get(f"{API}/pins/{pin_id}", headers=headers, timeout=30)
        if current.status_code == 404:
            counts["missing"] += 1; report.append({"pin": pin_id, "result": "missing"}); continue
        if not current.ok:
            counts["failed"] += 1; report.append({"pin": pin_id, "result": f"read HTTP {current.status_code}"}); continue
        if (current.json().get("title") or "").strip() != (fix.get("old_title") or "").strip():
            counts["skipped_changed"] += 1; report.append({"pin": pin_id, "result": "title changed since export"}); continue
        if not APPLY:
            counts["would_update"] += 1
            print(f"  {pin_id}: {fix.get('old_title','')[:40]!r} -> {body.get('title', '(כותרת לא משתנה)')!r}"
                  f"{' + תיאור' if 'description' in body else ''}")
            continue
        response = requests.patch(f"{API}/pins/{pin_id}", headers=headers, json=body, timeout=30)
        if response.status_code == 429:
            time.sleep(60)
            response = requests.patch(f"{API}/pins/{pin_id}", headers=headers, json=body, timeout=30)
        if response.ok:
            counts["updated"] += 1; report.append({"pin": pin_id, "result": "updated", **body})
        else:
            counts["failed"] += 1; report.append({"pin": pin_id, "result": f"HTTP {response.status_code} {response.text[:200]}"})
        time.sleep(1)
    REPORT.write_text(json.dumps({"counts": counts, "pins": report}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(counts, ensure_ascii=False))
    return 1 if counts["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
