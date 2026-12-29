#!/usr/bin/env python3
"""Shared helper — append a video record to data/videos.json."""

import json
import datetime
from pathlib import Path

VIDEOS_FILE = Path(__file__).parent.parent / "data" / "videos.json"


def append_video(record: dict, replace_instagram: bool = False) -> None:
    """Append record to data/videos.json. Adds today's date if missing.

    replace_instagram: the same video (same Hebrew title) was already listed from
    Instagram; put the new record in its place so the site doesn't show it twice.
    """
    record.setdefault("date", datetime.date.today().isoformat())
    videos = json.loads(VIDEOS_FILE.read_text(encoding="utf-8")) if VIDEOS_FILE.exists() else []
    same = [i for i, v in enumerate(videos)
            if v.get("platform") == "instagram" and v.get("title_he") == record.get("title_he")]
    if replace_instagram and same:
        videos[same[-1]] = {**record, "date": videos[same[-1]].get("date", record["date"])}
    else:
        videos.append(record)
    VIDEOS_FILE.write_text(json.dumps(videos, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[OK] videos.json <- {record.get('type')} [{record.get('id')}]")
