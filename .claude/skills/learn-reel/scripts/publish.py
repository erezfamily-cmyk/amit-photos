#!/usr/bin/env python3
"""Publish an approved reel to Instagram and Facebook, then write the hand-off for Muse (Ray).

    python3 publish.py <work_dir> --code                 # print the approval code of the exact video + captions
    python3 publish.py <work_dir> --approved <code>      # publish exactly that, once
"""
import argparse
import base64
import hashlib
import json
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

REPO = "erezfamily-cmyk/amit-photos"
WORKFLOW = f"repos/{REPO}/actions/workflows/distribute-video.yml"


def gh(*args, data=None):
    result = subprocess.run(["gh", "api", *args], input=data, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())
    return json.loads(result.stdout) if result.stdout.strip() else None


def approval_code(work):
    digest = hashlib.sha256()
    for name in ("reel.mp4", "instagram.txt", "facebook.txt"):
        digest.update(hashlib.sha256((work / name).read_bytes()).digest())
    return digest.hexdigest()[:12]


def records():
    content = gh(f"repos/{REPO}/contents/data/distributed_videos.json?ref=main")["content"]
    return json.loads(base64.b64decode(content))


def handoff(spec, when, ids):
    url = f"https://amitphotos.com/learn/{spec['photo_id']}"
    facebook = f"https://www.facebook.com/watch/?v={ids['facebook']}" if ids.get("facebook") else "לא פורסם"
    instagram = f"פורסם (מזהה {ids['instagram']}). נמצא בראש https://www.instagram.com/amite/reels/" if ids.get("instagram") else "לא פורסם"
    return f"""{when:%d.%m.%Y} — {spec['title']} (Reel)

Claude: פורסם ב-{when:%H:%M}
עמוד הניתוח: {url}
פייסבוק: {facebook}
אינסטגרם: {instagram}

משימות ל-Ray (Muse), בבוקר שאחרי הפרסום:
1. לבדוק שהסרטון מוצג תקין, עם קול, באינסטגרם ובפייסבוק.
2. לבדוק שהקישור בפייסבוק מגיע לעמוד הניתוח של התמונה הזאת, ושהקישור „ניתוחי צילום” בביו עובד.
3. לשתף את הסרטון ל-Story באינסטגרם עם מדבקת קישור לעמוד הניתוח.
4. לרשום תגובות שמחכות למענה, עם הצעת תשובה קצרה לכל אחת. עונים רק אחרי שעמית מאשר.
5. אחרי 12 עד 24 שעות למלא: Views, Likes, תגובות, שמירות, שיתופים, Profile visits, Bio taps, קליקים בפייסבוק.
6. לכתוב עד 3 המלצות לסרטון הבא. שינוי נכנס רק אחרי שעמית מאשר.

בלי קידום ממומן ובלי הוצאת כסף.
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("work", type=Path)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--code", action="store_true")
    group.add_argument("--approved")
    args = parser.parse_args()
    work, code = args.work, approval_code(args.work)
    if args.code:
        print(code)
        return
    if args.approved != code:
        sys.exit("The video or a caption changed since it was approved. Show the new version and ask again.")
    state = work / "published.json"
    if state.exists():
        sys.exit(f"Already sent for publishing: {state.read_text()}")

    spec = json.loads((work / "reel.json").read_text(encoding="utf-8"))
    video = (work / "reel.mp4").read_bytes()
    name = f"learn-{spec['slug']}.mp4"
    blob = hashlib.sha1(b"blob %d\0" % len(video) + video).hexdigest()
    listing = {f["name"]: f["sha"] for f in gh(f"repos/{REPO}/contents/video?ref=main")}
    if listing.get(name) != blob:
        sys.exit(f"video/{name} on main is missing or is not the approved file. Merge it first.")

    count = len(records())
    before = {r["id"] for r in gh(f"{WORKFLOW}/runs?per_page=10")["workflow_runs"]}
    # Written before the request: if anything fails later, a second run must not post twice.
    state.write_text(json.dumps({"code": code, "sent": datetime.now(ZoneInfo("Asia/Jerusalem")).isoformat()}))
    gh("-X", "POST", f"{WORKFLOW}/dispatches", "--input", "-", data=json.dumps({"ref": "main", "inputs": {
        "video_filename": name,
        "approved_sha256": hashlib.sha256(video).hexdigest(),
        "caption": (work / "facebook.txt").read_text(encoding="utf-8").strip(),
        "ig_caption": (work / "instagram.txt").read_text(encoding="utf-8").strip(),
        "title_he": spec["title"], "title_en": spec.get("title_en", ""),
        "platforms": "instagram,facebook"}}))

    run = None
    for _ in range(90):
        time.sleep(10)
        new = [r for r in gh(f"{WORKFLOW}/runs?per_page=10")["workflow_runs"] if r["id"] not in before]
        run = new[0] if new else None
        if run and run["status"] == "completed":
            break
    else:
        sys.exit(f"Not finished after 15 minutes. Look at the run before doing anything else: {run and run['html_url']}")
    print(run["conclusion"], run["html_url"])
    latest = records()
    if len(latest) <= count:
        sys.exit("No publish record was saved. Read the run log to see which network got the post. Do not run again.")
    ids = latest[-1]["platforms"]
    when = datetime.now(ZoneInfo("Asia/Jerusalem"))
    (work / "muse.txt").write_text(handoff(spec, when, ids), encoding="utf-8")
    print(json.dumps(ids), f"\nHand-off for Muse: {work/'muse.txt'}")
    missing = [p for p in ("instagram", "facebook") if not ids.get(p)]
    if missing:
        sys.exit("Failed on: " + ", ".join(missing))


if __name__ == "__main__":
    main()
