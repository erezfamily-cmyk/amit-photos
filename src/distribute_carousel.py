#!/usr/bin/env python3
"""Publish one reviewed carousel (social/carousels/<name>/) to Instagram and Facebook.

The folder holds 1.jpg, 2.jpg, ... (optionally N-facebook.jpg to replace a slide on Facebook), instagram.txt and
facebook.txt. All slides go up or nothing does: there is no fallback to a single photo. A network that already
received the carousel is skipped, so a re-run after a partial failure cannot post twice.
"""

import argparse
import datetime
import json
import os
import re
import sys
from pathlib import Path

import learn_post_gate as gate

ROOT = Path(__file__).resolve().parent.parent
CAROUSELS = ROOT / "social" / "carousels"
RECORD = ROOT / "data" / "distributed_carousels.json"
PLATFORMS = ("instagram", "facebook")
MAX_SLIDES = 7  # the upload endpoint has slots 2-9; one is kept for a Facebook variant


def load_carousel(name, base=None):
    """{'instagram': (slides, caption), 'facebook': (slides, caption)} or ValueError."""
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,60}", name or ""):
        raise ValueError("bad carousel name")
    folder = (base or CAROUSELS) / name
    slides = []
    while (folder / f"{len(slides) + 1}.jpg").is_file():
        slides.append(folder / f"{len(slides) + 1}.jpg")
    if not 2 <= len(slides) <= MAX_SLIDES:
        raise ValueError(f"expected 2-{MAX_SLIDES} slides, found {len(slides)}")
    out = {}
    for platform in PLATFORMS:
        caption = (folder / f"{platform}.txt").read_text(encoding="utf-8").strip()
        if not caption:
            raise ValueError(f"empty {platform} caption")
        variants = [folder / f"{s.stem}-{platform}.jpg" for s in slides]
        out[platform] = ([v if v.is_file() else s for v, s in zip(variants, slides)], caption)
    if len(set(out["instagram"][0] + out["facebook"][0])) > MAX_SLIDES + 1:
        raise ValueError("too many Facebook variants")
    return out


def upload(name, files):
    """Public URLs on the site for the given files, in order; RuntimeError when one fails."""
    from PIL import Image

    urls = {}
    for number, path in enumerate(dict.fromkeys(files), 2):
        with Image.open(path) as image:
            url = gate.upload_slide(f"carousel-{name}", number, image.convert("RGB"))
        if not url:
            raise RuntimeError(f"slide upload failed: {path.name}")
        urls[path] = url
    return urls


def publish_instagram(urls, caption):
    import requests

    user, token = os.environ.get("INSTAGRAM_USER_ID", ""), os.environ.get("INSTAGRAM_PAGE_TOKEN", "")
    creation_id = gate.carousel_container(user, token, urls, caption) if user and token else ""
    if not creation_id:
        return ""
    response = requests.post(f"{gate.GRAPH_API}/{user}/media_publish", data={"creation_id": creation_id, "access_token": token}, timeout=60)
    media_id = gate.safe_json(response).get("id") if response.ok else ""
    return gate.permalink(media_id, "permalink", token, "https://www.instagram.com/") if media_id else ""


def publish_facebook(urls, caption):
    page, token = os.environ.get("FACEBOOK_PAGE_ID", ""), os.environ.get("FACEBOOK_PAGE_TOKEN", "")
    response = gate.facebook_multi_photo(page, token, urls, caption) if page and token else None
    post_id = gate.safe_json(response).get("id") if response is not None else ""
    return gate.permalink(post_id, "permalink_url", token, "https://www.facebook.com/{}") if post_id else ""


PUBLISHERS = {"instagram": publish_instagram, "facebook": publish_facebook}


def distribute(name, platforms, base=None, record_path=None):
    """Publish to each network not yet done. Returns the networks that failed."""
    record_path = record_path or RECORD
    record = json.loads(record_path.read_text(encoding="utf-8")) if record_path.is_file() else {}
    done = record.get(name, {})
    todo = [p for p in platforms if p not in done]
    for platform in platforms:
        if platform in done:
            print(f"{platform}: already published {done[platform]['url']}")
    if not todo:
        return []
    carousel = load_carousel(name, base)
    urls = upload(name, [f for p in todo for f in carousel[p][0]])
    failed = []
    for platform in todo:
        files, caption = carousel[platform]
        try:
            link = PUBLISHERS[platform]([urls[f] for f in files], caption)
        except Exception as error:  # one network failing must not hide or stop the other
            print(f"{platform}: {type(error).__name__}")
            link = ""
        if not link:
            failed.append(platform)
            print(f"{platform}: FAILED, nothing recorded")
            continue
        print(f"{platform}: published {link}")
        record.setdefault(name, {})[platform] = {"url": link, "at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")}
        record_path.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return failed


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("name")
    parser.add_argument("--platforms", default=",".join(PLATFORMS))
    args = parser.parse_args(argv)
    platforms = [p.strip() for p in args.platforms.split(",") if p.strip()]
    if not platforms or set(platforms) - set(PLATFORMS):
        sys.exit("platforms must be instagram and/or facebook")
    failed = distribute(args.name, list(dict.fromkeys(platforms)))
    if failed:
        sys.exit(f"failed: {', '.join(failed)}")


if __name__ == "__main__":
    main()
