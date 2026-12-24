#!/usr/bin/env python3
"""Read-only check of every photo's title, description and category, with the current models.

1. audit   - Haiku 5.5 looks at each published photo's thumbnail and says whether the title and
             the category fit what is in the frame (cheap enough to run on the whole gallery).
2. propose - Opus 5.5 writes new Hebrew + English titles and descriptions for the weak photos:
             a title that is only a category name, a title shared by many photos, no description,
             or a title the audit says belongs to a different picture.

Output: report.json (everything) and report.md (for the job summary, with thumbnails).
Nothing is written to the site, to D1 or to data/photos.json: applying a proposal is a separate,
reviewed step.

  python scripts/audit_photo_text.py --out /tmp/photo-text            # full run
  python scripts/audit_photo_text.py --out /tmp/photo-text --limit 20 # quick sample
"""
import argparse
import base64
import html
import json
import os
import random
import re
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

import claude_api  # noqa: E402

SITE = "https://amitphotos.com"
SUBJECT_CATEGORIES = {"פרחים וצמחים", "בעלי חיים", "צילום מופשט", "מאקרו-צילומי תקריב", "טבע דומם",
                      "שחור-לבן", "אומנות רחוב", "צילומי לילה", "פורטרטים"}
SHARED_TITLE_MIN = 4  # a title on this many photos or more no longer tells them apart
THIRD_PARTY_ART = ROOT / "data" / "third_party_art.json"

AUDIT_SCHEMA = {
    "type": "object",
    "properties": {
        "title_fits": {"type": "boolean"},
        "category_fits": {"type": "boolean"},
        "suggested_category": {"type": "string"},
        "note": {"type": "string"},
    },
    "required": ["title_fits", "category_fits", "suggested_category", "note"],
    "additionalProperties": False,
}

PROPOSAL_SCHEMA = {
    "type": "object",
    "properties": {
        "title_he": {"type": "string"},
        "title_en": {"type": "string"},
        "description_he": {"type": "string"},
        "description_en": {"type": "string"},
    },
    "required": ["title_he", "title_en", "description_he", "description_en"],
    "additionalProperties": False,
}


# ---------- selection (pure, tested) ----------

def third_party_ids(path=THIRD_PARTY_ART):
    """Photos of other artists' work are handled by the rights review, not renamed here."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    if isinstance(data, dict):
        data = data.get("ids") or data.get("photos") or []
    return {item["id"] if isinstance(item, dict) else item for item in data}


def title_reasons(photo, categories, title_counts):
    title = (photo.get("title") or "").strip()
    reasons = []
    if not title or title in categories:
        reasons.append("title is only a category name")
    elif title_counts[title] >= SHARED_TITLE_MIN:
        reasons.append(f"title shared by {title_counts[title]} photos")
    return reasons


def weak_photos(photos, audit=None):
    """{id: [reasons]} for photos that need a new title and/or description."""
    audit = audit or {}
    categories = {(p.get("category") or "").strip() for p in photos} - {""}
    counts = Counter((p.get("title") or "").strip() for p in photos)
    out = {}
    for p in photos:
        reasons = title_reasons(p, categories, counts)
        if not (p.get("description") or "").strip():
            reasons.append("no description")
        verdict = audit.get(p["id"])
        if verdict and verdict.get("title_fits") is False:
            reasons.append("title does not match the picture")
        if reasons:
            out[p["id"]] = reasons
    return out


def place_move(verdict, photo, categories):
    """A category flag worth a look: from one place to another existing place (not country -> subject)."""
    if not verdict or verdict.get("category_fits") is not False:
        return False
    current = (photo.get("category") or "").strip()
    suggested = (verdict.get("suggested_category") or "").strip()
    return (suggested in categories and suggested != current
            and current not in SUBJECT_CATEGORIES and suggested not in SUBJECT_CATEGORIES)


def parse_json(text):
    try:
        return json.loads(text)
    except ValueError:
        match = re.search(r"\{.*\}", text, re.S)
        if not match:
            raise
        return json.loads(match.group(0))


# ---------- model calls ----------

def thumb_url(photo):
    url = photo.get("thumbnail") or photo.get("url") or ""
    return url if url.startswith("http") else SITE + url


MAX_SIDE = 1024  # some "thumbnails" are full-size originals, over the API's size limits


def image_bytes(raw):
    """JPEG at most MAX_SIDE px on the long side, whatever the stored format and size."""
    import io
    from PIL import Image
    img = Image.open(io.BytesIO(raw))
    img.thumbnail((MAX_SIDE, MAX_SIDE))
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=85)
    return buf.getvalue()


class ThumbMissing(RuntimeError):
    """The site serves no image at the photo's thumbnail address."""


def image_block(photo, session):
    res = session.get(thumb_url(photo), timeout=30)
    if res.status_code == 404:
        raise ThumbMissing(thumb_url(photo))
    res.raise_for_status()
    return {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                        "data": base64.standard_b64encode(image_bytes(res.content)).decode()}}


def ask_json(client, model, schema, content, max_tokens, effort):
    msg = claude_api.create(
        client, model=model, max_tokens=max_tokens, effort=effort,
        output_config={"format": {"type": "json_schema", "schema": schema}},
        messages=[{"role": "user", "content": content}],
    )
    return parse_json(claude_api.text(msg))


def audit_one(client, session, photo, categories):
    prompt = (
        "This is a photo from Amit Erez's photography gallery (amitphotos.com).\n"
        f"Hebrew title: {photo.get('title')}\n"
        f"Gallery category: {photo.get('category')}\n"
        f"All categories: {', '.join(sorted(categories))}\n\n"
        "title_fits: false only if the title clearly describes a different subject or place than "
        "the picture (a bridge title on a portrait, a river on a desert). A short or generic but "
        "true title fits. A place name you cannot see confirmed is NOT a mismatch: the photographer "
        "knows where he was. Only a place the picture contradicts is (a Thai dragon on a column of angels).\n"
        "category_fits: false only if the picture clearly belongs elsewhere (for example a "
        "landmark of another country). Country categories can hold any subject shot there. "
        "Architectural style, plants or light are not enough: only a recognisable landmark, a "
        "sign or an unmistakable feature counts.\n"
        "suggested_category: one name from the list when category_fits is false, else empty.\n"
        "note: under 15 words, in English, what you see that made you decide."
    )
    return ask_json(client, claude_api.MODEL_FAST, AUDIT_SCHEMA,
                    [image_block(photo, session), {"type": "text", "text": prompt}], 300, "low")


def propose_one(client, session, photo, reasons, siblings):
    others = "\n".join(f"- {t}" for t in siblings[:12]) or "-"
    prompt = f"""זו תמונה מהגלריה של הצלם עמית ארז (amitphotos.com).
כותרת נוכחית: {photo.get('title')}
קטגוריה: {photo.get('category')}
תיאור נוכחי: {photo.get('description') or '(אין)'}
למה צריך לשפר: {', '.join(reasons)}
כותרות אחרות באותה קטגוריה (אל תחזור עליהן):
{others}

כתוב:
- title_he: כותרת בעברית, 2 עד 5 מילים, שמתארת מה מיוחד בתמונה הזאת.
- title_en: אותה כותרת באנגלית טבעית, 2 עד 6 מילים. בלי "Timeless" ובלי מילים כלליות.
- description_he: משפט או שניים בעברית (עד 140 תווים) על מה שרואים בפועל.
- description_en: 1–2 משפטים באנגלית, אותו תוכן, טון אישי של צלם.

כללים: מקום שכתוב בכותרת הנוכחית (עיר, אזור, הרים) נשאר בכותרת החדשה, אלא אם התמונה סותרת אותו בבירור: הצלם יודע איפה צילם.
מקום חדש מותר לציין רק אם הוא כתוב בקטגוריה או נראה בתמונה עצמה (שלט, אתר מוכר).
אם אין ודאות לגבי עיר או אתר מסוים — תאר את הנושא, האור והאווירה בלי לנחש שם.
שם מין של בעל חיים או צמח רק כשהוא ודאי מהתמונה (שרקרק, שקנאי, פרג); אחרת מילה כללית (פרפר, חיפושית, פרח)."""
    return ask_json(client, claude_api.MODEL, PROPOSAL_SCHEMA,
                    [image_block(photo, session), {"type": "text", "text": prompt}], 600, "low")


def run_all(fn, items, workers):
    def safe(item):
        try:
            return item, fn(item), None
        except Exception as e:  # one bad photo must not stop the report
            return item, None, f"{type(e).__name__}: {e}"[:200]
    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(safe, items))


# ---------- report ----------

def esc(value):
    return html.escape(str(value or ""), quote=True).replace("|", "&#124;").replace("\n", " ")


def thumb_cell(photo):
    return f'<a href="{SITE}/photo/{photo["id"]}"><img src="{esc(thumb_url(photo))}" width="110"></a>'


def render_markdown(report, photos_by_id):
    s = report["summary"]
    lines = [
        "## בדיקת כותרות, תיאורים וקטגוריות",
        "",
        f"- נבדקו: {s['audited']} תמונות (Haiku 5.5) · דולגו כאמנות של אחרים: {s['skipped_third_party']}",
        f"- כותרת שלא מתאימה לתמונה: {s['title_mismatch']} · קטגוריה שגויה: {s['category_mismatch']}",
        f"- הצעות חדשות (Opus 5.5): {s['proposals']} · תמונה ממוזערת חסרה: {s.get('missing_thumbnails', 0)}"
        f" · שגיאות: {s['errors']}",
        "",
        "**דבר לא נכתב לאתר.** החלה של הצעות היא צעד נפרד אחרי אישור.",
        "",
    ]
    cats = [a for a in report["audit"] if a.get("place_move")]
    if cats:
        lines += ["### קטגוריה שנראית שגויה", "", "| תמונה | כותרת | קטגוריה | מוצע | למה |", "|---|---|---|---|---|"]
        for a in cats:
            p = photos_by_id[a["id"]]
            lines.append(f"| {thumb_cell(p)} | {esc(p.get('title'))} | {esc(p.get('category'))} | "
                         f"{esc(a.get('suggested_category'))} | {esc(a.get('note'))} |")
        lines.append("")
    if report["proposals"]:
        lines += ["### הצעות לכותרת ותיאור", "", "| תמונה | היום | מוצע (עברית) | Proposed (English) | סיבה |",
                  "|---|---|---|---|---|"]
        for pr in report["proposals"]:
            p = photos_by_id[pr["id"]]
            lines.append(
                f"| {thumb_cell(p)} | {esc(p.get('title'))}<br><sub>{esc(p.get('description'))[:90]}</sub> | "
                f"**{esc(pr['title_he'])}**<br>{esc(pr['description_he'])} | "
                f"**{esc(pr['title_en'])}**<br>{esc(pr['description_en'])} | {esc(', '.join(pr['reasons']))} |")
        lines.append("")
    missing = report.get("missing_thumbnails") or []
    if missing:
        lines += ["### תמונות שהתמונה הממוזערת שלהן חסרה באתר (404)", ""]
        lines += [f"- [{esc(photos_by_id[m].get('title'))}]({SITE}/photo/{m}) `{esc(m)}`" for m in missing]
        lines.append("")
    if report["errors"]:
        lines += ["<details><summary>שגיאות</summary>", ""]
        lines += [f"- `{esc(e['id'])}` ({e['step']}): {esc(e['error'])}" for e in report["errors"][:50]]
        lines += ["", "</details>"]
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=0, help="audit only N random photos (0 = all)")
    ap.add_argument("--workers", type=int, default=int(os.environ.get("AUDIT_WORKERS", "6")))
    args = ap.parse_args(argv)

    import anthropic
    import requests

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    photos = requests.get(f"{SITE}/api/photos", timeout=60).json()
    skip = third_party_ids()
    pool = [p for p in photos if p.get("id") and p["id"] not in skip]
    if args.limit:
        random.seed(os.environ.get("GITHUB_RUN_ID", "audit"))
        pool = random.sample(pool, min(args.limit, len(pool)))
    by_id = {p["id"]: p for p in photos}
    categories = {(p.get("category") or "").strip() for p in photos} - {""}

    client = anthropic.Anthropic(max_retries=6)
    session = requests.Session()
    errors = []

    audit = {}
    for photo, verdict, err in run_all(lambda p: audit_one(client, session, p, categories), pool, args.workers):
        if err:
            errors.append({"id": photo["id"], "step": "audit", "error": err})
        else:
            audit[photo["id"]] = {"id": photo["id"], **verdict,
                                  "place_move": place_move(verdict, photo, categories)}
    missing = sorted(e["id"] for e in errors if e["error"].startswith("ThumbMissing"))
    print(f"audit: {len(audit)} ok, {len(errors)} errors", flush=True)

    # Weakness is judged against the whole gallery (shared titles), then limited to the audited pool.
    pool_ids = {p["id"] for p in pool}
    weak = {pid: r for pid, r in weak_photos([p for p in photos if p["id"] not in skip], audit).items()
            if pid in pool_ids and pid not in missing}
    titles_by_cat = {}
    for p in photos:
        titles_by_cat.setdefault(p.get("category"), []).append(p.get("title") or "")

    def propose(pid):
        photo = by_id[pid]
        siblings = sorted({t for t in titles_by_cat.get(photo.get("category"), []) if t != photo.get("title")})
        random.Random(pid).shuffle(siblings)
        return propose_one(client, session, photo, weak[pid], siblings)

    proposals = []
    for pid, result, err in run_all(propose, sorted(weak), args.workers):
        if err:
            errors.append({"id": pid, "step": "propose", "error": err})
        else:
            proposals.append({"id": pid, "reasons": weak[pid], **result})
    print(f"propose: {len(proposals)} ok", flush=True)

    report = {
        "summary": {
            "audited": len(audit),
            "skipped_third_party": len([p for p in photos if p.get("id") in skip]),
            "title_mismatch": sum(1 for a in audit.values() if a.get("title_fits") is False),
            "category_mismatch": sum(1 for a in audit.values() if a.get("place_move")),
            "missing_thumbnails": len(missing),
            "proposals": len(proposals),
            "errors": len(errors),
        },
        "audit": sorted(audit.values(), key=lambda a: a["id"]),
        "proposals": proposals,
        "missing_thumbnails": missing,
        "errors": errors,
    }
    (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    (out / "report.md").write_text(render_markdown(report, by_id), encoding="utf-8")
    print(json.dumps(report["summary"], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
