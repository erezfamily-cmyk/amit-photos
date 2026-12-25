#!/usr/bin/env python3
"""Approval gate for the /learn social posts (Facebook + Instagram).

Two stages, run by .github/workflows/learn-generate.yml:

  prepare  generate the analysis as a DRY RUN (nothing is saved on the site), check it against facts we can
           measure (real EXIF from data/photos.json, subject position measured from the pixels), build the
           captions, write draft.json and e-mail the owner for approval.
  publish  runs only after the owner approved the run in GitHub (environment "social-approval") and only for a
           draft that passed the checks. It saves the approved analysis (the /learn page goes live now) and then
           posts to Facebook and Instagram.

Nothing here prints a token, and draft.json contains only public post text and URLs.
"""

import json
import os
from html import escape as html_escape
import re
import sys
import time

SITE_URL = "https://amitphotos.com"
GRAPH_API = "https://graph.facebook.com/v21.0"
FROM_EMAIL = "Amit Photos <contact@amitphotos.com>"

RULE_LABELS = {
    "rule_of_thirds": "חוק השליש",
    "symmetry": "סימטריה",
    "leading_lines": "קווי הובלה",
    "golden_ratio": "יחס הזהב",
    "framing": "ממסגר",
    "negative_space": "מרחב שלילי",
}

# A photo may combine rules (negative space AND the rule of thirds): one main rule plus up to two secondary ones.
MAX_SECONDARY_RULES = 2


def clean_secondary(value, primary):
    """Valid secondary rules, without the main rule, without repeats, at most MAX_SECONDARY_RULES."""
    items = value.split(",") if isinstance(value, str) else (value or [])
    out = []
    for item in items:
        rule = str(item or "").strip()
        if rule in RULE_LABELS and rule != primary and rule not in out:
            out.append(rule)
    return out[:MAX_SECONDARY_RULES]


def rules_label(rule, secondary=()):
    """'מרחב שלילי + חוק השליש': the main rule first."""
    return " + ".join(RULE_LABELS.get(r, r) for r in [rule, *clean_secondary(secondary, rule)] if r)


def split_rules(value):
    """'negative_space,rule_of_thirds' -> ('negative_space', ['rule_of_thirds']); an invalid main rule -> (None, [])."""
    parts = [p.strip() for p in (value or "").split(",") if p.strip()]
    if not parts or parts[0] not in RULE_LABELS:
        return None, []
    return parts[0], clean_secondary(parts[1:], parts[0])

# ---------------------------------------------------------------- text ---------------------------------------------------------


def strip_html(html):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html or "")).strip()


def clean_lead(composition_html, limit=220):
    """First paragraph without its bold heading ("סימטריה מרכזית:"), cut at a sentence end, never mid-sentence."""
    first = re.split(r"</p>", composition_html or "", maxsplit=1)[0]
    first = re.sub(r"<strong>.*?</strong>", "", first, count=1, flags=re.S)
    text = strip_html(first).lstrip(":-— ").strip()
    if len(text) <= limit:
        return text
    cut = text[:limit]
    ends = [m.end() for m in re.finditer(r"[.!?](?=\s|$)", cut)]
    if ends:
        return cut[: ends[-1]].strip()
    return cut.rsplit(" ", 1)[0].rstrip(",;:-— ") + "…"


def hashtag(tag):
    return "#" + re.sub(r"[^\w]", "", tag, flags=re.U)


# ---------------------------------------------------------------- EXIF ---------------------------------------------------------


def load_exif(photo_id, photos_path="data/photos.json"):
    try:
        with open(photos_path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return None
    photos = data if isinstance(data, list) else data.get("photos", [])
    for photo in photos:
        if photo.get("id") == photo_id:
            exif = photo.get("exif") or {}
            return exif if exif.get("aperture") or exif.get("iso") or exif.get("shutter") or exif.get("focal") else None
    return None


def format_shutter(seconds):
    if not seconds:
        return None
    return f"1/{round(1 / seconds)}s" if seconds < 1 else f"{seconds:g}s"


def format_exif_line(exif):
    """Only the fields that exist; None when there is nothing real to show."""
    if not exif:
        return None
    parts = []
    if exif.get("aperture"):
        parts.append(f"f/{exif['aperture']:g}")
    shutter = format_shutter(exif.get("shutter"))
    if shutter:
        parts.append(shutter)
    if exif.get("iso"):
        parts.append(f"ISO {int(exif['iso'])}")
    if exif.get("focal"):
        parts.append(f"{exif['focal']:g}mm")
    return " · ".join(parts) or None


def _number(text):
    match = re.search(r"[\d.]+", str(text or ""))
    return float(match.group()) if match else None


def _shutter_seconds(text):
    match = re.search(r"1\s*/\s*(\d+(?:\.\d+)?)", str(text or ""))
    if match:
        return 1 / float(match.group(1))
    value = _number(text)
    return value


def parse_page_camera(page_html):
    """Camera values as the live /learn page shows them (what visitors read), from its public HTML."""
    text = strip_html(re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", page_html or ""))
    camera = {}
    patterns = {
        "aperture": r"צמצם\s*(f/[\d.]+)",
        "shutter": r"מהירות תריס\s*(1/\d+|[\d.]+)\s*s",
        "iso": r"ISO\s*(\d+)\s",
        "focal": r"מרחק מוקד\s*(\d+\s*mm)",
    }
    for key, pattern in patterns.items():
        match = re.search(pattern, text)
        if match:
            camera[key] = {"value": match.group(1)}
    return camera


def verify_camera(camera, exif):
    """Compare the camera values the analysis states with the real EXIF. Returns a list of problems."""
    if not exif:
        return ["no EXIF in data/photos.json: the camera settings could not be verified"]
    problems = []
    if exif.get("aperture") and camera.get("aperture"):
        stated = _number(camera["aperture"].get("value"))
        if stated is not None and abs(stated - exif["aperture"]) > 0.15:
            problems.append(f"aperture f/{stated:g} vs EXIF f/{exif['aperture']:g}")
    if exif.get("iso") and camera.get("iso"):
        stated = _number(camera["iso"].get("value"))
        if stated is not None and int(stated) != int(exif["iso"]):
            problems.append(f"ISO {int(stated)} vs EXIF {int(exif['iso'])}")
    if exif.get("focal") and camera.get("focal"):
        stated = _number(camera["focal"].get("value"))
        if stated is not None and abs(stated - exif["focal"]) > 2:
            problems.append(f"focal length {stated:g}mm vs EXIF {exif['focal']:g}mm")
    if exif.get("shutter") and camera.get("shutter"):
        stated = _shutter_seconds(camera["shutter"].get("value"))
        if stated and abs(stated - exif["shutter"]) / exif["shutter"] > 0.35:
            problems.append(f"shutter {camera['shutter'].get('value')} vs EXIF {format_shutter(exif['shutter'])}")
    return problems


# ----------------------------------------------------------- measurement -------------------------------------------------------


def measure_subject(image, grid=64):
    """Locate the most distinct region of the picture (colour distance from the median colour).

    Returns {"bbox": [x0, y0, x1, y1], "center": [cx, cy], "confidence": 0..1} in fractions of the frame, or None.
    It is a heuristic used to catch clear contradictions, never to praise or to decide the composition rule.
    """
    rgb = image.convert("RGB")
    width, height = rgb.size
    if width < 8 or height < 8:
        return None
    cols = grid
    rows = max(8, round(grid * height / width))
    small = rgb.resize((cols, rows))
    pixels = list(small.getdata())

    def median(values):
        ordered = sorted(values)
        return ordered[len(ordered) // 2]

    mr, mg, mb = (median([p[i] for p in pixels]) for i in range(3))
    dist = [((p[0] - mr) ** 2 + (p[1] - mg) ** 2 + (p[2] - mb) ** 2) ** 0.5 for p in pixels]
    mean = sum(dist) / len(dist)
    std = (sum((d - mean) ** 2 for d in dist) / len(dist)) ** 0.5
    if std < 1e-6:
        return None
    threshold = mean + 0.75 * std
    mask = [d > threshold for d in dist]

    seen = [False] * len(mask)
    best = None
    total_weight = sum(d for d, m in zip(dist, mask) if m) or 1.0
    for start in range(len(mask)):
        if not mask[start] or seen[start]:
            continue
        stack = [start]
        seen[start] = True
        weight = 0.0
        x0 = y0 = 10 ** 9
        x1 = y1 = -1
        while stack:
            index = stack.pop()
            y, x = divmod(index, cols)
            weight += dist[index]
            x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < rows and 0 <= nx < cols:
                    neighbour = ny * cols + nx
                    if mask[neighbour] and not seen[neighbour]:
                        seen[neighbour] = True
                        stack.append(neighbour)
        if best is None or weight > best["weight"]:
            best = {"weight": weight, "box": (x0, y0, x1, y1)}
    if best is None:
        return None
    x0, y0, x1, y1 = best["box"]
    bbox = [x0 / cols, y0 / rows, (x1 + 1) / cols, (y1 + 1) / rows]
    return {
        "bbox": [round(v, 3) for v in bbox],
        "center": [round((bbox[0] + bbox[2]) / 2, 3), round((bbox[1] + bbox[3]) / 2, 3)],
        "confidence": round(best["weight"] / total_weight, 3),
    }


def describe_position(center_x):
    if center_x < 0.40:
        return "left of centre"
    if center_x > 0.60:
        return "right of centre"
    return "near the centre"


_CENTER_CLAIM = re.compile(r"(במרכז|ממורכז|מרכז הפריים|באמצע הפריים|סימטריה (?:כמעט )?מושלמת)")
_THIRDS_CLAIM = re.compile(r"(חוק השליש|כלל השלישים|קו השליש|צומת השלישים|שליש ימני|שליש שמאלי)")


def verify_composition(rule, text, measurement, secondary=()):
    """Flag only clear contradictions between the analysis and the measured position of the main subject.

    rule is the main rule; secondary the further rules the analysis combines with it (each is checked the same way).
    """
    if not measurement:
        return ["subject position could not be measured: composition claims need a human check"]
    if measurement["confidence"] < 0.35:
        return ["subject position measurement is not confident: composition claims need a human check"]
    problems = []
    rules = {rule, *clean_secondary(secondary, rule)}
    cx = measurement["center"][0]
    offset = abs(cx - 0.5)
    where = describe_position(cx)
    if "symmetry" in rules and offset > 0.10:
        problems.append(f"rule 'symmetry' but the main subject's centre is at {cx:.0%} of the width ({where})")
    if _CENTER_CLAIM.search(text or "") and offset > 0.10:
        problems.append(f"text says the subject is centred but it is at {cx:.0%} of the width ({where})")
    if "rule_of_thirds" in rules and offset < 0.05 and not re.search(r"(שליש)", text or ""):
        problems.append(f"rule 'rule of thirds' but the main subject sits at the centre ({cx:.0%})")
    if _THIRDS_CLAIM.search(text or "") and offset < 0.04 and measurement["bbox"][2] - measurement["bbox"][0] < 0.5:
        problems.append(f"text cites the rule of thirds but the main subject sits at the centre ({cx:.0%})")
    return problems


# --------------------------------------------------------------- captions ------------------------------------------------------


# Instagram: 5 fixed tags around #amitphotos + up to 3 from the analysis (Muse's review of 90 days, Dec 2026).
FIXED_TAGS = ["#amitphotos", "#צילום", "#קומפוזיציה", "#טיפיםלצילום", "#photography"]


def topic_tags(tags, limit):
    out = []
    for tag in tags:
        tag = hashtag(tag)
        if tag != "#" and tag not in FIXED_TAGS and tag not in out:
            out.append(tag)
    return out[:limit]


def build_captions(title, lead, exif_line, learn_url, tags, rule_label):
    # A light question at the end: comments and saves were near zero on the analysis posts.
    question = f"❓ {rule_label} — אתם חושבים על זה לפני שאתם לוחצים, או מגלים אחר כך? ספרו בתגובות 👇"
    body = [f"📸 {title}", "", lead]
    if exif_line:
        body += ["", f"📏 {exif_line}"]
    body += ["", question]
    facebook = "\n".join(body + ["", f"👉 הניתוח המלא: {learn_url}", "", " ".join(["#צילום", *topic_tags(tags, 2), "#amitphotos"])])
    # A link in an Instagram caption is not clickable: point to the link in the bio.
    instagram = "\n".join(body + ["", "👉 הניתוח המלא — בקישור בביו", "", " ".join(FIXED_TAGS + topic_tags(tags, 3))])
    return facebook, instagram


# ------------------------------------------------------------------ e-mail -----------------------------------------------------


def esc(text):
    return (text or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


CAMERA_LABELS = (("aperture", "צמצם"), ("shutter", "מהירות תריס"), ("iso", "ISO"), ("focal", "מרחק מוקד"))


def page_preview_html(analysis):
    """What the /learn page will show, as plain escaped text (the page itself does not exist before approval)."""
    if not analysis:
        return "<p>אין תצוגה מקדימה.</p>"
    rule = rules_label(analysis.get("composition_rule", ""), analysis.get("secondary_rules") or [])
    paragraphs = [strip_html(p) for p in re.split(r"</p>", analysis.get("composition_html", "")) if strip_html(p)]
    camera = analysis.get("camera_analysis") or {}
    camera_rows = "".join(
        f"<li><b>{label}:</b> {esc(str((camera.get(key) or {}).get('value', '')))}</li>" for key, label in CAMERA_LABELS if camera.get(key)
    )
    tags = " · ".join(esc(t) for t in analysis.get("tags") or [])
    body = "".join(f"<p>{esc(p)}</p>" for p in paragraphs)
    return (
        f'<div style="border:1px solid #ddd;border-radius:8px;padding:12px">'
        f"<p><b>{'חוקי' if ' + ' in rule else 'חוק'} הקומפוזיציה:</b> {esc(rule)}</p>{body}"
        + (f"<p><b>הגדרות מצלמה:</b></p><ul>{camera_rows}</ul>" if camera_rows else "")
        + (f"<p><b>תגיות:</b> {tags}</p>" if tags else "")
        + "</div>"
    )


def build_approval_email(draft, run_url):
    ready = draft["publishable"]
    approvable = draft.get("approvable", ready)
    subject = ("אישור פרסום: " if ready else ("⚠ בעיות שנמצאו, לאישורך: " if approvable else "נדרש תיקון, לא מפרסם: ")) + draft["title"]
    problems = "".join(f'<li style="color:#b00020"><b>{esc(p)}</b></li>' for p in draft["problems"]) or "<li>לא נמצאו סתירות</li>"
    notes = "".join(f"<li>{esc(n)}</li>" for n in draft["notes"])
    preview = page_preview_html(draft.get("analysis") or {})
    marks = {"supported": "✔", "contradicted": "✖", "uncertain": "?"}
    claims = "".join(
        f"<li>{marks.get(c.get('verdict'), '?')} {esc(c.get('claim', ''))} — {esc(c.get('reason', ''))}</li>" for c in draft.get("second_check", [])
    ) or "<li>לא רצה</li>"
    action = (
        f'<p><b>לאישור:</b> פתח את <a href="{esc(run_url)}">ההרצה ב-GitHub</a> ולחץ Review deployments ← social-approval ← Approve and deploy. '
        "בלי אישור שלך שום דבר לא מתפרסם.</p>"
        "<p>⏰ הפרסום יוצא ברגע האישור. הזמן הכי טוב לאשר: 19:00–20:30, במיוחד בשישי–ראשון.</p>"
        if ready
        else (
            f'<p style="color:#b00020"><b>הבדיקות מצאו בעיות (מסומנות באדום למטה).</b> אם אתה מסכים לפרסם בכל זאת, פתח את '
            f'<a href="{esc(run_url)}">ההרצה ב-GitHub</a> ואשר (Review deployments ← social-approval ← Approve and deploy). '
            "אם לא — פשוט אל תאשר, ושום דבר לא יעלה. אפשר גם לאשר ואז לתקן את העמוד באדמין.</p>"
            if approvable
            else f'<p><b>הפוסט נעצר.</b> אין מה לאשר (חסר ניתוח או תמונה). הפרטים ב<a href="{esc(run_url)}">הרצה</a>.</p>'
        )
    )
    marks_image = (
        f'<h3>הסימונים על התמונה</h3><p style="color:#555">כך ייראה שקף הסימונים. בדוק שכל מספר יושב על מה שכתוב לידו.</p>'
        f'<img src="{esc(draft["marks_url"])}" alt="" style="max-width:100%;border-radius:8px">'
        if draft.get("marks_url")
        else ('<p style="color:#555">אין תמונת סימונים (לא נבנתה).</p>' if (draft.get("analysis") or {}).get("annotations") else "")
    )
    html = f"""<div dir="rtl" style="font-family:Arial,sans-serif;max-width:640px">
<h2>{esc(draft['title'])}</h2>
<img src="{esc(draft['image_url'])}" alt="" style="max-width:100%;border-radius:8px">
{action}
{marks_image}
<h3>בדיקות</h3><ul>{problems}</ul>
<h4>הערות</h4><ul>{notes}</ul>
<h4>בדיקה שנייה (כל טענה מול התמונה)</h4><ul>{claims}</ul>
<p style="color:#555">הדף באתר ייווצר רק אחרי האישור, יחד עם הפוסטים.</p>
<h3>פייסבוק</h3><pre style="white-space:pre-wrap;font-family:inherit">{esc(draft['facebook'])}</pre>
<h3>אינסטגרם</h3><pre style="white-space:pre-wrap;font-family:inherit">{esc(draft['instagram'])}</pre>
<p style="color:#555">בפייסבוק ובאינסטגרם הפוסט הוא 3 תמונות (התמונה, הסימונים, כרטיס המצלמה), ושקף הסימונים עולה גם כפין ללוח "{esc(PINTEREST_BOARD)}" בפינטרסט, עם קישור לעמוד הניתוח. אם בניית השקפים נכשלת, עולה תמונה אחת ואין פין.</p>
<h3>תצוגה מקדימה של עמוד הניתוח</h3>
<p style="color:#555">העמוד עדיין לא קיים באתר — הוא נוצר רק אחרי האישור. עד אז הכתובת {esc(draft['learn_url'])} מחזירה 404, וזה צפוי.</p>
{preview}
</div>"""
    return subject, html


def send_email(subject, html, requests_module=None, label="approval e-mail"):
    import requests as _requests

    http = requests_module or _requests
    key, to = os.environ.get("RESEND_API_KEY", ""), os.environ.get("APPROVAL_EMAIL", "")
    if not key or not to:
        print(f"⚠️  RESEND_API_KEY / APPROVAL_EMAIL missing: no {label} was sent")
        return False
    response = http.post(
        "https://api.resend.com/emails",
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        json={"from": FROM_EMAIL, "to": [to], "subject": subject, "html": html},
        timeout=30,
    )
    print(f"{label}:", "sent" if response.ok else f"failed (HTTP {response.status_code})")
    return bool(response.ok)


# ------------------------------------------------------------------ stages -----------------------------------------------------


def absolute(url):
    return f"https://www.amitphotos.com{url}" if url and url.startswith("/") else url


def second_check_findings(verification, rule, rule_locked=False):
    """Problems and notes from the separate sceptical pass (/api/analyses/verify). None = not run (unit tests).

    rule_locked: the owner chose the rule(s); a disagreement about any of them is then a note, never a problem.
    A secondary rule the check found absent is a problem otherwise (the repair round drops it); one it did not judge is a note.
    """
    if verification is None:
        return [], []
    if not isinstance(verification, dict) or verification.get("error") or not verification.get("claims"):
        reason = verification.get("error") if isinstance(verification, dict) else "no answer"
        return [f"second check could not run ({reason}): a human must review every claim"], []
    problems, notes = [], []
    for claim in verification["claims"]:
        if claim.get("verdict") == "contradicted":
            problems.append(f"claim contradicted by the picture: {claim.get('claim', '')} — {claim.get('reason', '')}")
        elif claim.get("verdict") == "uncertain":
            notes.append(f"uncertain claim: {claim.get('claim', '')} — {claim.get('reason', '')}")
    if verification.get("rule_fits") is False:
        suggested = verification.get("suggested_rule")
        message = f"rule '{rule}' does not fit the picture: {verification.get('rule_reason', '')}" + (f" (suggested: {suggested})" if suggested else "")
        if rule_locked:
            notes.append("the second check disagrees with the rule you chose (kept): " + message)
        else:
            problems.append(message)
    for item in verification.get("secondary_check") or []:
        if not isinstance(item, dict):
            continue
        name = RULE_LABELS.get(item.get("rule", ""), item.get("rule", ""))
        if item.get("fits") is False:
            message = f"secondary rule '{name}' is not really in the picture: {item.get('reason', '')}"
            if rule_locked:
                notes.append("the second check disagrees with a rule you chose (kept): " + message)
            else:
                problems.append(message)
        elif item.get("fits") is None:
            notes.append(f"the second check did not judge the secondary rule '{name}': check it by eye")
    return problems, notes


def make_draft(data, camera_json, exif, measurement, verification=None, rule_locked=False):
    photo_id = data.get("photo_id", "")
    rule = data.get("composition_rule", "")
    secondary = clean_secondary(data.get("secondary_rules") or [], rule)
    text = strip_html(data.get("composition_html", ""))
    # The pixel measurement is a heuristic (it measured the reeds instead of the windmill, and flagged an honest
    # "the door is closer to the centre than recommended" as a centring claim). Since the second check judges every
    # claim against the picture, measurement findings are notes for the human, never blocks.
    problems = []
    notes = [f"measurement note: {item}" for item in verify_composition(rule, text, measurement, secondary)]
    if camera_json:
        camera_problems = verify_camera(camera_json, exif)
        # a missing EXIF is a note (the captions then carry no numbers); a contradiction is a problem
        for item in camera_problems:
            (notes if item.startswith("no EXIF") else problems).append(item)
    elif not exif:
        notes.append("no EXIF: the caption carries no camera numbers")
    check_problems, check_notes = second_check_findings(verification, rule, rule_locked)
    problems += check_problems
    notes += check_notes
    soft = [p for p in problems if "could not be measured" in p or "not confident" in p]
    hard = [p for p in problems if p not in soft]
    notes += soft
    tags = data.get("tags") or []
    if isinstance(tags, str):
        try:
            tags = json.loads(tags)
        except ValueError:
            tags = []
    learn_url = f"{SITE_URL}/learn/{photo_id}"
    facebook, instagram = build_captions(
        data.get("title", ""), clean_lead(data.get("composition_html", "")), format_exif_line(exif), learn_url, tags,
        rules_label(rule, secondary),
    )
    analysis = {
        "photo_id": photo_id,
        "composition_rule": rule,
        "secondary_rules": secondary,
        "composition_html": data.get("composition_html", ""),
        "tags": tags,
        "annotations": data.get("annotations") or [],
        "camera_analysis": data.get("camera_analysis") or camera_json or {},
    }
    return {
        "analysis": analysis,
        "photo_id": photo_id,
        "title": data.get("title", ""),
        "rule": rule,
        "secondary_rules": secondary,
        "image_url": absolute(data.get("thumbnail") or data.get("url", "")),
        "learn_url": learn_url,
        "exif_line": format_exif_line(exif) or "",
        "rule_label": rules_label(rule, secondary),
        "facebook": facebook,
        "instagram": instagram,
        "problems": hard,
        "notes": notes,
        "measurement": measurement,
        "second_check": (verification or {}).get("claims", []) if isinstance(verification, dict) else [],
        "publishable": not hard and bool(data.get("thumbnail") or data.get("url")),
        # The owner may approve a draft with problems (his decision); only a draft without content cannot be approved.
        "approvable": bool((data.get("thumbnail") or data.get("url")) and data.get("composition_html") and photo_id),
    }


def review_with_revision(data, check, revise, rule_locked=False):
    """Second check; if it found contradicted claims or an unfitting rule, ONE repair round and a fresh check.

    check(data) -> verification dict; revise(data, verification) -> revised fields or {"error": ...}.
    Returns (final_data, final_verification, revision_info_or_None). Never loops more than once.
    """
    verification = check(data)
    problems, _ = second_check_findings(verification, data.get("composition_rule", ""), rule_locked)
    usable = isinstance(verification, dict) and not verification.get("error") and verification.get("claims")
    if not usable or not problems:
        return data, verification, None
    revised = revise(data, verification)
    if not isinstance(revised, dict) or revised.get("error") or not revised.get("composition_html"):
        reason = revised.get("error") if isinstance(revised, dict) else "no answer"
        return data, verification, {"revised": False, "reason": reason, "first_problems": problems}
    fields = ("composition_html", "annotations", "tags") if rule_locked else ("composition_rule", "secondary_rules", "composition_html", "annotations", "tags")
    data = {**data, **{key: revised[key] for key in fields if key in revised}}
    return data, check(data), {"revised": True, "first_problems": problems}


def run_revision(analysis, verification, lock_rule=False):
    """Asks the site for one repair round. Returns the revised fields or {"error": ...}; never raises."""
    import requests

    token = os.environ.get("ADMIN_TOKEN", "")
    payload = {k: analysis.get(k) for k in ("photo_id", "composition_rule", "composition_html")}
    if analysis.get("secondary_rules"):
        payload["secondary_rules"] = analysis["secondary_rules"]
        payload["secondary_check"] = verification.get("secondary_check") or []
    payload["problems"] = [c for c in verification.get("claims", []) if c.get("verdict") == "contradicted"]
    payload["rule_fits"] = verification.get("rule_fits")
    payload["rule_reason"] = verification.get("rule_reason", "")
    payload["suggested_rule"] = verification.get("suggested_rule")
    if lock_rule:
        payload["lock_rule"] = True
        payload["rule_fits"] = True
    try:
        response = requests.post(f"{SITE_URL}/api/analyses/revise", headers={"X-Admin-Password": token}, json=payload, timeout=300)
    except Exception:
        return {"error": "request failed"}
    if not response.ok:
        return {"error": f"HTTP {response.status_code} {server_error_text(response)}".strip()}
    try:
        return response.json()
    except ValueError:
        return {"error": "invalid JSON"}


def run_second_check(analysis):
    """Asks the site for the separate sceptical pass. Returns its JSON or {"error": ...}; never raises."""
    import requests

    token = os.environ.get("ADMIN_TOKEN", "")
    payload = {k: analysis.get(k) for k in ("photo_id", "composition_rule", "composition_html")}
    if analysis.get("secondary_rules"):
        payload["secondary_rules"] = analysis["secondary_rules"]
    try:
        response = requests.post(f"{SITE_URL}/api/analyses/verify", headers={"X-Admin-Password": token}, json=payload, timeout=300)
    except Exception:
        return {"error": "request failed"}
    if not response.ok:
        return {"error": f"HTTP {response.status_code} {server_error_text(response)}".strip()}
    try:
        return response.json()
    except ValueError:
        return {"error": "invalid JSON"}


MARKS_GRID_WIDTH = 1000  # wide enough to read a mark against the grid, small enough for one request
MARK_MIN_MOVE = 3  # percentage points: a correction smaller than this is noise, the mark stays


def marks_grid_image(photo, annotations):
    """The photo with a 10% grid (labelled in percent) and the numbered marks, for the marks check. No Hebrew on it."""
    from PIL import Image, ImageDraw, ImageFont

    image = photo.convert("RGB")
    if image.width > MARKS_GRID_WIDTH:
        image = image.resize((MARKS_GRID_WIDTH, round(image.height * MARKS_GRID_WIDTH / image.width)), Image.LANCZOS)
    else:
        image = image.copy()
    w, h = image.size
    draw = ImageDraw.Draw(image, "RGBA")
    small, big = ImageFont.load_default(size=max(12, w // 60)), ImageFont.load_default(size=max(16, w // 40))
    for k in range(1, 10):
        x, y = w * k / 10, h * k / 10
        draw.line([(x, 0), (x, h)], fill=(0, 255, 255, 110), width=1)
        draw.line([(0, y), (w, y)], fill=(0, 255, 255, 110), width=1)
        draw.text((x + 3, 2), str(k * 10), font=small, fill=(0, 255, 255, 255), stroke_width=1, stroke_fill=(0, 0, 0, 255))
        draw.text((3, y + 2), str(k * 10), font=small, fill=(0, 255, 255, 255), stroke_width=1, stroke_fill=(0, 0, 0, 255))
    radius = max(12, w // 60)
    for index, mark in enumerate(annotations, 1):
        x, y = float(mark["x_pct"]) / 100 * w, float(mark["y_pct"]) / 100 * h
        draw.ellipse([x - radius, y - radius, x + radius, y + radius], fill=(255, 196, 0, 230), outline=(0, 0, 0, 255), width=2)
        label = str(index)
        draw.text((x - draw.textlength(label, font=big) / 2, y - big.size * 0.6), label, font=big, fill=(0, 0, 0, 255))
    return image


def run_marks_check(photo, analysis):
    """Asks the site to check every mark against the gridded picture. Returns its JSON or {"error": ...}; never raises."""
    import base64
    from io import BytesIO

    import requests

    marks = analysis.get("annotations") or []
    try:
        buffer = BytesIO()
        marks_grid_image(photo, marks).save(buffer, "JPEG", quality=85)
        payload = {"photo_id": analysis.get("photo_id"), "annotations": marks, "grid_image": base64.b64encode(buffer.getvalue()).decode()}
        response = requests.post(
            f"{SITE_URL}/api/analyses/check-marks", headers={"X-Admin-Password": os.environ.get("ADMIN_TOKEN", "")}, json=payload, timeout=300
        )
    except Exception as error:
        return {"error": f"request failed ({type(error).__name__})"}
    if not response.ok:
        return {"error": f"HTTP {response.status_code} {server_error_text(response)}".strip()}
    try:
        return response.json()
    except ValueError:
        return {"error": "invalid JSON"}


def apply_mark_fixes(annotations, result):
    """Moves every mark the check found off target to where it says the named thing is.

    Returns (new_annotations, moved): moved = [(number, label, (old_x, old_y), (new_x, new_y), reason)]. A correction under
    MARK_MIN_MOVE points, or a position outside 0-100, leaves the mark where it is. Labels and anchors never change.
    """
    fixed = [dict(a) for a in annotations]
    moved = []
    for item in (result or {}).get("marks") or []:
        if not isinstance(item, dict) or item.get("on_target") is not False:
            continue
        try:
            number, x, y = int(item.get("index")), float(item.get("x_pct")), float(item.get("y_pct"))
        except (TypeError, ValueError):
            continue
        if not 1 <= number <= len(fixed) or not (0 <= x <= 100 and 0 <= y <= 100):
            continue
        mark = fixed[number - 1]
        old = (float(mark["x_pct"]), float(mark["y_pct"]))
        if max(abs(x - old[0]), abs(y - old[1])) < MARK_MIN_MOVE:
            continue
        mark["x_pct"], mark["y_pct"] = round(x, 1), round(y, 1)
        label = " ".join(str(mark.get("label", "")).split())
        moved.append((number, label, old, (mark["x_pct"], mark["y_pct"]), str(item.get("reason", ""))))
    return fixed, moved


def check_marks(photo, analysis, check=run_marks_check):
    """Mark check: one check, the moves it asks for, and one more check of the moved marks. Never loops further.

    Returns (annotations, notes). A failed check keeps the marks and says so; a mark still off after the move is a note
    for the human (the marks slide is in the approval e-mail), never a block.
    """
    marks = [a for a in (analysis.get("annotations") or []) if isinstance(a, dict) and "x_pct" in a and "y_pct" in a]
    if not marks or photo is None:
        return analysis.get("annotations") or [], ([] if not marks else ["marks check: no picture to check the marks on"])
    first = check(photo, {**analysis, "annotations": marks})
    if not isinstance(first, dict) or first.get("error") or not first.get("marks"):
        reason = first.get("error") if isinstance(first, dict) else "no answer"
        return marks, [f"marks check could not run ({reason}): look at the marks image before approving"]
    fixed, moved = apply_mark_fixes(marks, first)
    if not moved:
        return marks, ["marks check: every mark sits on what its label names"]
    notes = [f"mark {n} ({label}) moved from {old[0]:g},{old[1]:g} to {new[0]:g},{new[1]:g}: {reason}" for n, label, old, new, reason in moved]
    second = check(photo, {**analysis, "annotations": fixed})
    if not isinstance(second, dict) or second.get("error") or not second.get("marks"):
        notes.append("the moved marks could not be checked again: look at the marks image before approving")
        return fixed, notes
    for item in second["marks"]:
        if isinstance(item, dict) and item.get("on_target") is False:
            notes.append(f"mark {item.get('index')} still looks off after the move ({item.get('reason', '')}): check it on the marks image")
    return fixed, notes


def server_error_text(response):
    """The server's own error code/message, shortened. The site never puts secrets in these messages."""
    try:
        body = response.json()
    except Exception:
        return ""
    if not isinstance(body, dict):
        return ""
    text = str(body.get("error", ""))
    if body.get("status"):
        text += f" (Claude HTTP {body['status']})"
    if body.get("detail"):
        text += f": {body['detail']}"
    return re.sub(r"\s+", " ", text)[:200]


def generate_request_body(environ):
    """Always a dry run; a photo picked by the owner (and the rule or rules chosen for it) is passed through.

    RULE is one rule ("leading_lines") or the main rule followed by secondary ones ("negative_space,rule_of_thirds").
    """
    body = {"dry_run": True}
    photo_id = (environ.get("PHOTO_ID") or "").strip()
    if photo_id and re.fullmatch(r"[A-Za-z0-9_-]{6,80}", photo_id):
        body["photo_id"] = photo_id
        rule, secondary = split_rules(environ.get("RULE"))
        if rule:
            body["rule"] = rule
            if secondary:
                body["secondary_rules"] = secondary
    return body


def prepare(out_path="draft.json"):
    import requests
    from io import BytesIO

    from PIL import Image

    token = os.environ.get("ADMIN_TOKEN", "")
    if not token:
        print("❌ ADMIN_TOKEN missing")
        sys.exit(1)
    response = requests.post(f"{SITE_URL}/api/analyses/generate", headers={"X-Admin-Password": token}, json=generate_request_body(os.environ), timeout=300)
    if not response.ok:
        print(f"❌ generate failed: HTTP {response.status_code} {server_error_text(response)}")
        sys.exit(1)
    data = response.json()
    if data.get("error"):
        print("❌ server error while generating")
        sys.exit(1)
    exif = load_exif(data.get("photo_id", ""))
    measurement = None
    image_url = absolute(data.get("thumbnail") or data.get("url", ""))
    image = None
    try:
        image = Image.open(BytesIO(requests.get(image_url, timeout=30).content))
        image.load()
        measurement = measure_subject(image)
    except Exception:  # a failed measurement is reported, never silently ignored
        measurement = None
    if not data.get("dry_run"):
        print("❌ the server did not honour dry_run: refusing to continue (the page may already be public)")
        sys.exit(1)
    camera = data.get("camera_analysis") or {}
    rule_locked = split_rules(os.environ.get("RULE"))[0] is not None and bool(os.environ.get("PHOTO_ID"))
    revise = (lambda d, v: run_revision(d, v, lock_rule=True)) if rule_locked else run_revision
    data, verification, revision = review_with_revision(data, run_second_check, revise, rule_locked)
    # after the repair round, which may have written new marks
    annotations, marks_notes = check_marks(image, data)
    data = {**data, "annotations": annotations}
    draft = make_draft(data, camera, exif, measurement, verification, rule_locked)
    draft["notes"] += marks_notes
    draft["marks_url"] = marks_preview_url(draft)
    if revision:
        if revision.get("revised"):
            draft["notes"].append("the first draft was revised once after the second check; first-round problems: " + " | ".join(revision["first_problems"]))
        else:
            draft["notes"].append(f"the repair round could not run ({revision.get('reason')}); the first-round problems stand")
        draft["revision"] = revision
    draft["notes"].append("nothing is saved on the site yet: the /learn page and the posts go live only after your approval")
    with open(out_path, "w", encoding="utf-8") as handle:
        json.dump(draft, handle, ensure_ascii=False, indent=1)
    run_url = os.environ.get("RUN_URL", "")
    subject, html = build_approval_email(draft, run_url)
    send_email(subject, html)
    print(f"draft for '{draft['title']}': {'READY for approval' if draft['publishable'] else 'BLOCKED: ' + '; '.join(draft['problems'])}")
    github_output = os.environ.get("GITHUB_OUTPUT")
    if github_output:
        with open(github_output, "a", encoding="utf-8") as handle:
            handle.write(f"publishable={'true' if draft['publishable'] else 'false'}\n")
            handle.write(f"approvable={'true' if draft.get('approvable') else 'false'}\n")


def facebook_multi_photo(page, token, urls, message):
    """A Page post holding several photos (uploaded unpublished, then attached), or None when any part fails:
    the caller then posts the single photo. An unpublished photo left behind is visible to nobody."""
    import requests

    media = []
    for url in urls:
        photo = requests.post(f"{GRAPH_API}/{page}/photos", data={"url": url, "published": "false", "access_token": token}, timeout=60)
        media_id = safe_json(photo).get("id") if photo.ok else ""
        if not media_id:
            print(f"Facebook photo upload failed (HTTP {photo.status_code}): posting a single photo")
            return None
        media.append(media_id)
    data = {"message": message, "access_token": token}
    data.update({f"attached_media[{i}]": json.dumps({"media_fbid": media_id}) for i, media_id in enumerate(media)})
    post = requests.post(f"{GRAPH_API}/{page}/feed", data=data, timeout=60)
    if not post.ok:
        print(f"Facebook multi-photo post failed (HTTP {post.status_code}): posting a single photo")
        return None
    return post


def post_to_facebook(image_url, message, extra_slides=()):
    import requests

    page, token = os.environ.get("FACEBOOK_PAGE_ID", ""), os.environ.get("FACEBOOK_PAGE_TOKEN", "")
    if not page or not token:
        print("⚠️  Facebook credentials missing: skipped")
        return False
    response = facebook_multi_photo(page, token, [image_url, *extra_slides], message) if extra_slides else None
    if response is None:
        response = requests.post(f"{GRAPH_API}/{page}/photos", data={"url": image_url, "message": message, "access_token": token}, timeout=30)
    if not response.ok:
        print(f"Facebook: failed (HTTP {response.status_code})")
        return ""
    body = safe_json(response)
    link = permalink(body.get("post_id") or body.get("id"), "permalink_url", token, "https://www.facebook.com/{}")
    print("Facebook: published", link)
    return link


PINTEREST_API = "https://api.pinterest.com/v5"
PINTEREST_BOARD = "ניתוחי צילום"
PINTEREST_BOARD_DESCRIPTION = f"איך בנויה תמונה: ניתוחי קומפוזיציה של צילומים מאת עמית ארז | {SITE_URL}/learn"


def pinterest_board(token):
    """The id of the analyses board, made once if it is missing."""
    import requests

    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    listed = requests.get(f"{PINTEREST_API}/boards", params={"page_size": 250}, headers=headers, timeout=30)
    listed.raise_for_status()
    for board in safe_json(listed).get("items", []):
        if board.get("name") == PINTEREST_BOARD:
            return board["id"]
    made = requests.post(f"{PINTEREST_API}/boards", headers=headers, timeout=30,
                         json={"name": PINTEREST_BOARD, "description": PINTEREST_BOARD_DESCRIPTION, "privacy": "PUBLIC"})
    made.raise_for_status()
    return safe_json(made)["id"]


def pin_text(draft):
    """Title (Pinterest takes 100 characters) and description (500) of the analysis pin."""
    title = " | ".join(part for part in (draft.get("title", ""), draft.get("rule_label", "")) if part)
    lead = clean_lead((draft.get("analysis") or {}).get("composition_html", ""))
    description = f"{lead} הניתוח המלא, עם הסימונים ונתוני המצלמה, באתר.".strip()
    if len(title) > 100:
        title = title[:99].rstrip() + "…"
    if len(description) > 500:
        description = description[:499].rstrip() + "…"
    return title, description


def post_to_pinterest(draft, marks_url):
    """Pins the slide with the composition marks to the analyses board, linking to the analysis page.
    Returns the pin's link, or "" (a Pinterest problem never stops the other posts)."""
    import requests
    from urllib.parse import urlencode

    token = os.environ.get("PINTEREST_ACCESS_TOKEN", "")
    if not token:
        print("⚠️  Pinterest token missing: skipped")
        return ""
    photo_id = (draft.get("analysis") or {}).get("photo_id") or draft.get("photo_id", "")
    page = draft.get("learn_url") or f"{SITE_URL}/learn/{photo_id}"
    link = page + "?" + urlencode({"utm_source": "pinterest", "utm_medium": "organic_social",
                                   "utm_campaign": "learn_pins", "utm_content": photo_id})
    title, description = pin_text(draft)
    try:
        board = pinterest_board(token)
        pin = requests.post(f"{PINTEREST_API}/pins", timeout=60,
                            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                            json={"board_id": board, "title": title, "description": description, "link": link,
                                  "alt_text": title, "media_source": {"source_type": "image_url", "url": marks_url}})
    except Exception as error:
        print(f"Pinterest: failed ({type(error).__name__})")
        return ""
    if not pin.ok:
        print(f"Pinterest: failed (HTTP {pin.status_code})")
        return ""
    pin_id = safe_json(pin).get("id", "")
    url = f"https://www.pinterest.com/pin/{pin_id}/" if pin_id else ""
    print("Pinterest: published", url)
    return url or True


def wait_for_container(creation_id, token):
    import requests

    for _ in range(10):
        time.sleep(5)
        status = requests.get(f"{GRAPH_API}/{creation_id}", params={"fields": "status_code", "access_token": token}, timeout=30).json().get("status_code", "")
        if status == "FINISHED":
            return True
        if status == "ERROR":
            return False
    return True


def carousel_container(user, token, urls, caption):
    """A CAROUSEL container id, or "" when any part fails (the caller then posts the single photo)."""
    import requests

    children = []
    for url in urls:
        item = requests.post(f"{GRAPH_API}/{user}/media", data={"image_url": url, "is_carousel_item": "true", "access_token": token}, timeout=30)
        child = safe_json(item).get("id") if item.ok else None
        if not child or not wait_for_container(child, token):
            print(f"Instagram carousel item failed (HTTP {item.status_code}): posting a single photo")
            return ""
        children.append(child)
    container = requests.post(
        f"{GRAPH_API}/{user}/media",
        data={"media_type": "CAROUSEL", "children": ",".join(children), "caption": caption, "access_token": token}, timeout=30,
    )
    creation_id = safe_json(container).get("id") if container.ok else None
    if not creation_id or not wait_for_container(creation_id, token):
        print(f"Instagram carousel container failed (HTTP {container.status_code}): posting a single photo")
        return ""
    return creation_id


def post_to_instagram(image_url, caption, extra_slides=()):
    import requests

    user, token = os.environ.get("INSTAGRAM_USER_ID", ""), os.environ.get("INSTAGRAM_PAGE_TOKEN", "")
    if not user or not token:
        print("⚠️  Instagram credentials missing: skipped")
        return False
    creation_id = carousel_container(user, token, [image_url, *extra_slides], caption) if extra_slides else ""
    if not creation_id:
        container = requests.post(f"{GRAPH_API}/{user}/media", data={"image_url": image_url, "caption": caption, "access_token": token}, timeout=30)
        if not container.ok:
            print(f"Instagram container failed (HTTP {container.status_code})")
            return False
        creation_id = container.json().get("id")
        if not wait_for_container(creation_id, token):
            print("Instagram container error")
            return False
    publish = requests.post(f"{GRAPH_API}/{user}/media_publish", data={"creation_id": creation_id, "access_token": token}, timeout=30)
    if not publish.ok:
        print(f"Instagram: failed (HTTP {publish.status_code})")
        return ""
    link = permalink(safe_json(publish).get("id"), "permalink", token, "https://www.instagram.com/")
    print("Instagram: published", link)
    return link


# ---------------------------------------------------------------- carousel ------------------------------------------------------
# Instagram experiment (approved 25.12.2026): photo, then the composition marks, then a camera card. Any failure
# falls back to the single-photo post, so the experiment can never stop a post.

SLIDE_WIDTH = 1080
FONT_PATHS = ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/freefont/FreeSans.ttf")
FONT_BOLD_PATHS = ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf")


def load_font(size, bold=False):
    from PIL import ImageFont

    for path in FONT_BOLD_PATHS if bold else FONT_PATHS:
        if os.path.exists(path):
            return ImageFont.truetype(path, size, layout_engine=ImageFont.Layout.BASIC)
    raise RuntimeError("no font with Hebrew glyphs")


def visual(text):
    """Hebrew in visual order for Pillow's basic layout (no RTL shaping there)."""
    from bidi.algorithm import get_display

    return get_display(text or "")


def draw_rtl(draw, right, y, text, font, fill, max_width):
    """Right-aligned, word-wrapped Hebrew; returns the y below the last line."""
    words, lines, line = (text or "").split(), [], ""
    for word in words:
        trial = f"{line} {word}".strip()
        if line and draw.textlength(visual(trial), font=font) > max_width:
            lines.append(line)
            line = word
        else:
            line = trial
    if line:
        lines.append(line)
    height = font.size + max(6, font.size // 3)
    for item in lines:
        shown = visual(item)
        draw.text((right - draw.textlength(shown, font=font), y), shown, font=font, fill=fill)
        y += height
    return y


def marks_slide(photo, analysis):
    from PIL import ImageDraw

    image = photo.convert("RGB").copy()
    w, h = image.size
    draw = ImageDraw.Draw(image, "RGBA")
    rules = {analysis.get("composition_rule"), *(analysis.get("secondary_rules") or [])}
    line = max(2, w // 400)
    if "rule_of_thirds" in rules:
        for k in (1, 2):
            draw.line([(w * k / 3, 0), (w * k / 3, h)], fill=(255, 255, 255, 150), width=line)
            draw.line([(0, h * k / 3), (w, h * k / 3)], fill=(255, 255, 255, 150), width=line)
    marks = [a for a in (analysis.get("annotations") or []) if isinstance(a, dict) and "x_pct" in a and "y_pct" in a][:6]
    radius, font = max(18, w // 40), load_font(max(18, w // 45), bold=True)
    legend_font = load_font(max(16, w // 50))
    for index, mark in enumerate(marks, 1):
        x, y = float(mark["x_pct"]) / 100 * w, float(mark["y_pct"]) / 100 * h
        draw.ellipse([x - radius, y - radius, x + radius, y + radius], fill=(255, 196, 0, 235), outline=(0, 0, 0, 255), width=line)
        label = str(index)
        draw.text((x - draw.textlength(label, font=font) / 2, y - font.size * 0.6), label, font=font, fill=(0, 0, 0, 255))
    if marks:
        row = legend_font.size + 12
        top = h - row * len(marks) - 24
        draw.rectangle([0, top, w, h], fill=(0, 0, 0, 170))
        y = top + 12
        for index, mark in enumerate(marks, 1):
            text = f"{index}. " + " · ".join(part.strip() for part in str(mark.get("label", "")).splitlines() if part.strip())
            draw_rtl(draw, w - 24, y, text, legend_font, (255, 255, 255, 255), w - 48)
            y += row
    return image


def camera_slide(size, draft):
    from PIL import Image, ImageDraw

    w, h = size
    image = Image.new("RGB", size, (18, 18, 18))
    draw = ImageDraw.Draw(image)
    margin, right = w // 12, w - w // 12
    y = h // 6
    y = draw_rtl(draw, right, y, draft.get("title", ""), load_font(max(28, w // 16), bold=True), (255, 255, 255), w - 2 * margin)
    y = draw_rtl(draw, right, y + h // 30, draft.get("rule_label", ""), load_font(max(22, w // 24)), (255, 196, 0), w - 2 * margin)
    parts = [p.strip() for p in (draft.get("exif_line") or "").split("·") if p.strip()]
    body = load_font(max(22, w // 20))
    y += h // 20
    for pair in (parts[:2], parts[2:4]):
        if pair:
            text = "   ·   ".join(pair)
            draw.text((right - draw.textlength(text, font=body), y), text, font=body, fill=(230, 230, 230))
            y += body.size + body.size // 2
    footer = load_font(max(20, w // 28))
    draw_rtl(draw, right, max(y + h // 20, h - h // 8), "הניתוח המלא — בקישור בביו", footer, (200, 200, 200), w - 2 * margin)
    return image


def upload_slide(photo_id, number, image):
    import requests
    from io import BytesIO

    buffer = BytesIO()
    image.save(buffer, "JPEG", quality=88)
    response = requests.post(
        f"{SITE_URL}/api/admin/learn-slide", params={"photo": photo_id, "n": number}, data=buffer.getvalue(),
        headers={"X-Admin-Password": os.environ.get("ADMIN_TOKEN", ""), "Content-Type": "image/jpeg"}, timeout=60,
    )
    return safe_json(response).get("url", "") if response.ok else ""


def slide_photo(draft):
    import requests
    from io import BytesIO
    from PIL import Image

    photo = Image.open(BytesIO(requests.get(draft["image_url"], timeout=30).content)).convert("RGB")
    if photo.width < SLIDE_WIDTH:  # Instagram shows 1080 px wide; the slides follow the photo's shape
        photo = photo.resize((SLIDE_WIDTH, round(photo.height * SLIDE_WIDTH / photo.width)), Image.LANCZOS)
    return photo


def marks_preview_url(draft):
    """The marks slide as it will be posted, for the approval e-mail (the same file publish overwrites), or ""."""
    try:
        photo_id = (draft.get("analysis") or {}).get("photo_id") or draft.get("photo_id", "")
        if not (draft.get("analysis") or {}).get("annotations"):
            return ""
        return upload_slide(photo_id, 2, marks_slide(slide_photo(draft), draft.get("analysis") or {}))
    except Exception as error:  # the e-mail then says there is no marks image
        print(f"marks preview: skipped ({type(error).__name__})")
        return ""


def build_carousel(draft):
    """URLs of the extra slides, or [] (then the post is a single photo)."""
    try:
        photo = slide_photo(draft)
        photo_id = (draft.get("analysis") or {}).get("photo_id") or draft.get("photo_id", "")
        slides = [marks_slide(photo, draft.get("analysis") or {}), camera_slide(photo.size, draft)]
        urls = [upload_slide(photo_id, n, slide) for n, slide in enumerate(slides, 2)]
    except Exception as error:  # the experiment must never stop the post
        print(f"carousel: skipped ({type(error).__name__})")
        return []
    if not all(urls):
        print("carousel: skipped (a slide could not be uploaded)")
        return []
    print("carousel: 3 slides")
    return urls


def safe_json(response):
    try:
        body = response.json()
    except Exception:
        return {}
    return body if isinstance(body, dict) else {}


def permalink(object_id, field, token, fallback):
    """The public link of a post just published. A post that went up is never reported as failed because its link
    could not be read: the fallback (built from the id when the pattern has {}) is returned instead."""
    import requests

    default = fallback.format(object_id) if object_id and "{}" in fallback else fallback.replace("{}", "")
    if not object_id:
        return default
    try:
        response = requests.get(f"{GRAPH_API}/{object_id}", params={"fields": field, "access_token": token}, timeout=30)
        url = safe_json(response).get(field, "") if response.ok else ""
    except Exception:
        url = ""
    return url if isinstance(url, str) and url.startswith("https://") else default


def build_published_email(draft, links):
    title = html_escape(draft.get("title", ""))
    def row(name, url):
        if isinstance(url, str) and url.startswith("https://"):
            return f'<li>{name}: <a href="{html_escape(url)}">{html_escape(url)}</a></li>'
        return f"<li>{name}: {'פורסם' if url else 'לא פורסם'}</li>"

    rows = "".join(row(name, url) for name, url in links)
    subject = f"פורסם: {draft.get('title', '')}"
    return subject, f'<div dir="rtl" style="font-family:Arial,sans-serif"><h2>{title}</h2><p>הניתוח פורסם. הקישורים:</p><ul>{rows}</ul></div>'


def save_analysis(analysis):
    """Saves the approved analysis on the site (this is what makes the /learn page public)."""
    import requests

    token = os.environ.get("ADMIN_TOKEN", "")
    if not token or not analysis:
        return False
    response = requests.post(f"{SITE_URL}/api/analyses/save", headers={"X-Admin-Password": token}, json=analysis, timeout=60)
    print("save analysis:", "saved" if response.ok else f"failed (HTTP {response.status_code})")
    return bool(response.ok)


def publish(draft_path="draft.json"):
    with open(draft_path, encoding="utf-8") as handle:
        draft = json.load(handle)
    if not draft.get("approvable", draft.get("publishable")):
        print("❌ the draft has no content to publish: nothing is posted")
        sys.exit(1)
    if draft.get("problems"):
        print(f"⚠️  publishing despite {len(draft['problems'])} problem(s) found by the checks: the owner approved it")
    if not draft.get("image_url"):
        print("❌ no image URL: nothing is posted")
        sys.exit(1)
    print(f"publishing '{draft['title']}' after the owner's approval")
    if not save_analysis(draft.get("analysis")):
        print("❌ the approved analysis could not be saved: nothing is posted")
        sys.exit(1)
    slides = build_carousel(draft) if os.environ.get("LEARN_CAROUSEL", "1") == "1" else []
    facebook = post_to_facebook(draft["image_url"], draft["facebook"], slides) if slides else post_to_facebook(draft["image_url"], draft["facebook"])
    instagram = post_to_instagram(draft["image_url"], draft["instagram"], slides) if slides else post_to_instagram(draft["image_url"], draft["instagram"])
    page = draft.get("page_url") or f"{SITE_URL}/learn/{(draft.get('analysis') or {}).get('photo_id', '')}"
    links = [("עמוד הניתוח", page), ("פייסבוק", facebook), ("אינסטגרם", instagram)]
    if slides and os.environ.get("LEARN_PINTEREST", "1") == "1":
        links.append(("פינטרסט", post_to_pinterest(draft, slides[0])))
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write(f"### {draft['title']}\n" + "".join(f"- {name}: {url if isinstance(url, str) and url else ('פורסם' if url else 'לא פורסם')}\n" for name, url in links))
    send_email(*build_published_email(draft, links), label="published e-mail")
    if not (facebook or instagram):
        sys.exit(1)



# ------------------------------------------------------------------ weekly pick ------------------------------------------------
# propose: screen photos (site endpoint), open a GitHub issue with up to 3 candidates and e-mail the owner.
# pick:    the owner comments 1, 2 or 3 on that issue; the chosen photo and its rule go to prepare.

PICK_LABEL = "learn-pick"
CANDIDATES_MARK = "learn-candidates"


def build_pick_issue(candidates):
    lines = [
        "בחירת תמונה לניתוח השבוע. **הגב על ה-Issue הזה במספר בלבד: 1, 2 או 3.**",
        "אחרי הבחירה ייכתב ניתוח לתמונה שבחרת, הוא ייבדק, ותקבל מייל אישור לפני שמשהו עולה לאתר או לרשתות.",
        "אם החוק שזוהה לא נכון, כתוב אחרי המספר את החוק הנכון, למשל: `2 שליש` (שליש, סימטריה, קווים, זהב, מסגור, מרחב).",
        "אם התמונה משלבת כמה חוקים, כתוב את כולם — הראשון הוא המרכזי, ועד שניים נוספים — למשל: `2 מרחב שליש` או `2 מרחב שלילי + חוק השליש`. הניתוח יפרק גם איך הם עובדים יחד.",
        "**אל תשיב למייל** — הבחירה נקלטת רק כתגובה כאן ב-GitHub.",
        "",
    ]
    for index, candidate in enumerate(candidates, 1):
        rule = rules_label(candidate.get("rule", ""), candidate.get("secondary_rules") or [])
        lines += [
            f"### {index}. {candidate.get('title', '')}",
            f"![{candidate.get('title', '')}]({absolute(candidate.get('thumbnail', ''))})",
            f"**{'חוקים' if ' + ' in rule else 'חוק'}:** {rule} · **ודאות:** {round(float(candidate.get('clarity', 0)) * 100)}%",
            candidate.get("reason", ""),
            "",
        ]
    payload = [{k: c.get(k) for k in ("photo_id", "title", "thumbnail", "rule", "clarity")} for c in candidates]
    for item, candidate in zip(payload, candidates):
        secondary = clean_secondary(candidate.get("secondary_rules") or [], candidate.get("rule"))
        if secondary:
            item["secondary_rules"] = secondary
    lines.append(f"<!-- {CANDIDATES_MARK}: {json.dumps(payload, ensure_ascii=False)} -->")
    return "בחירת תמונה לניתוח השבוע", "\n".join(lines)


def parse_candidates(issue_body):
    match = re.search(r"<!-- " + CANDIDATES_MARK + r": (\[.*?\]) -->", issue_body or "", re.S)
    if not match:
        return []
    try:
        data = json.loads(match.group(1))
    except ValueError:
        return []
    candidates = [c for c in data if isinstance(c, dict) and c.get("photo_id") and c.get("rule") in RULE_LABELS]
    for candidate in candidates:
        candidate["secondary_rules"] = clean_secondary(candidate.get("secondary_rules") or [], candidate["rule"])
    return candidates


RULE_KEYWORDS = {
    "שליש": "rule_of_thirds", "חוק השליש": "rule_of_thirds", "כלל השליש": "rule_of_thirds", "thirds": "rule_of_thirds", "rule_of_thirds": "rule_of_thirds",
    "סימטריה": "symmetry", "symmetry": "symmetry",
    "קווים": "leading_lines", "קווי הובלה": "leading_lines", "קווים מובילים": "leading_lines", "leading_lines": "leading_lines",
    "זהב": "golden_ratio", "יחס הזהב": "golden_ratio", "golden_ratio": "golden_ratio",
    "מסגור": "framing", "ממסגר": "framing", "מסגרת": "framing", "framing": "framing",
    "מרחב": "negative_space", "מרחב שלילי": "negative_space", "negative_space": "negative_space",
}


_RULE_JOINERS = {"+", ",", "/", "&", "גם", "וגם", "עם", "and"}
_KEYWORDS_LONGEST_FIRST = sorted(RULE_KEYWORDS, key=lambda key: -len(key.split()))


def parse_rules_text(text):
    """'מרחב שלילי + חוק השליש' / 'מרחב ושליש' -> ['negative_space', 'rule_of_thirds'] (main rule first).

    None when any word is not a rule or a joining word, so "שליש בבקשה" is not read as a choice.
    At most the main rule and MAX_SECONDARY_RULES more are kept.
    """
    words = re.sub(r"\s*([+,/&])\s*", r" \1 ", (text or "").lower()).split()
    rules, i = [], 0
    while i < len(words):
        if words[i] in _RULE_JOINERS:
            i += 1
            continue
        for key in _KEYWORDS_LONGEST_FIRST:
            parts = key.split()
            chunk = words[i:i + len(parts)]
            # Hebrew "and" is a prefix: "ושליש" is "and thirds"
            if chunk == parts or (chunk and chunk[0].startswith("ו") and [chunk[0][1:]] + chunk[1:] == parts):
                if RULE_KEYWORDS[key] not in rules:
                    rules.append(RULE_KEYWORDS[key])
                i += len(parts)
                break
        else:
            return None
    return rules[:1 + MAX_SECONDARY_RULES] or None


def parse_pick(comment, available):
    """A bare number, optionally followed by one or more rules that override the screened ones ("2 שליש", "2 מרחב שליש").

    Returns (number, rules_or_None) or None, where rules is "rule" or "main,secondary[,secondary]". Anything else
    (e.g. "2 please") is not a pick, so ordinary comments never start an analysis.
    """
    match = re.fullmatch(r"\s*#?\s*([1-9])\s*\.?\s*(?:[-–—:,]\s*)?(.*?)\s*", comment or "", re.S)
    if not match:
        return None
    number = int(match.group(1))
    if not 1 <= number <= available:
        return None
    word = re.sub(r"\s+", " ", match.group(2)).strip().lower()
    if not word:
        return number, None
    rules = parse_rules_text(word)
    return (number, ",".join(rules)) if rules else None


def parse_choice(comment, available):
    """Only a bare number (optionally with #) counts, so an ordinary comment never triggers an analysis."""
    picked = parse_pick(comment, available)
    return picked[0] if picked and picked[1] is None else None


def build_pick_email(candidates, issue_url):
    if not candidates:
        return "השבוע לא נמצאה תמונה מתאימה לניתוח", (
            '<div dir="rtl" style="font-family:Arial,sans-serif"><p>הסינון לא מצא השבוע תמונה שמדגימה חוק קומפוזיציה בבירור, '
            "ולכן לא נכתב ניתוח ולא יפורסם פוסט. אין צורך בפעולה.</p></div>"
        )
    items = "".join(
        f'<div style="margin:12px 0"><b>{i}. {esc(c.get("title", ""))}</b><br>'
        f'<img src="{esc(absolute(c.get("thumbnail", "")))}" alt="" style="max-width:100%;border-radius:8px"><br>'
        f'{esc(rules_label(c.get("rule", ""), c.get("secondary_rules") or []))} · ודאות {round(float(c.get("clarity", 0)) * 100)}%<br>{esc(c.get("reason", ""))}</div>'
        for i, c in enumerate(candidates, 1)
    )
    html = (
        f'<div dir="rtl" style="font-family:Arial,sans-serif;max-width:640px"><h2>בחר תמונה לניתוח השבוע</h2>'
        f'<p><b>איך בוחרים:</b> פתח את <a href="{esc(issue_url)}">ה-Issue ב-GitHub</a> והגב במספר בלבד (1, 2 או 3). '
        "אם החוק לא נכון, הוסף אותו אחרי המספר, למשל <b>2 שליש</b>. "
        "אם התמונה משלבת כמה חוקים, כתוב את כולם, המרכזי קודם, למשל <b>2 מרחב שליש</b>. "
        "<b>אל תשיב למייל הזה</b> — הבחירה נקלטת רק בתגובה ב-GitHub. "
        "אחרי זה תקבל מייל אישור עם הניתוח והפוסטים, ושום דבר לא יעלה בלי אישורך.</p>"
        f"{items}</div>"
    )
    return "בחר תמונה לניתוח השבוע", html


def github_api(method, path, payload=None):
    import requests

    repo = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("GITHUB_TOKEN", "")
    response = requests.request(
        method, f"https://api.github.com/repos/{repo}{path}",
        headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"},
        json=payload, timeout=30,
    )
    return response


def recently_proposed(weeks=6):
    """Photo ids offered in the last weeks' pick issues, so the same photos are not offered week after week.

    A failure to read the issues only means nothing is excluded this week: the weekly proposal still goes out.
    """
    try:
        response = github_api("GET", f"/issues?labels={PICK_LABEL}&state=all&per_page={weeks}")
        issues = response.json() if response.ok else []
    except Exception:
        return []
    ids = []
    for issue in issues if isinstance(issues, list) else []:
        for candidate in parse_candidates((issue or {}).get("body") or ""):
            if candidate["photo_id"] not in ids:
                ids.append(candidate["photo_id"])
    return ids


def propose():
    import requests

    token = os.environ.get("ADMIN_TOKEN", "")
    body = {"count": 3, "pool": 8, "exclude": recently_proposed()}
    response = requests.post(f"{SITE_URL}/api/analyses/candidates", headers={"X-Admin-Password": token}, json=body, timeout=300)
    if not response.ok:
        print(f"❌ screening failed: HTTP {response.status_code} {server_error_text(response)}")
        sys.exit(1)
    candidates = response.json().get("candidates") or []
    if not candidates:
        subject, html = build_pick_email([], "")
        send_email(subject, html)
        print("no clear candidate this week: nothing proposed")
        return
    github_api("POST", "/labels", {"name": PICK_LABEL, "color": "0e8a16", "description": "weekly learn photo pick"})
    title, body = build_pick_issue(candidates)
    created = github_api("POST", "/issues", {"title": title, "body": body, "labels": [PICK_LABEL]})
    if not created.ok:
        print(f"❌ could not open the pick issue: HTTP {created.status_code}")
        sys.exit(1)
    issue_url = created.json().get("html_url", "")
    subject, html = build_pick_email(candidates, issue_url)
    send_email(subject, html)
    print(f"proposed {len(candidates)} candidates: {issue_url}")


def pick(event_path=None):
    """Reads the issue_comment event, writes photo_id/rule to GITHUB_OUTPUT, comments back and closes the issue."""
    with open(event_path or os.environ.get("GITHUB_EVENT_PATH", ""), encoding="utf-8") as handle:
        event = json.load(handle)
    issue = event.get("issue") or {}
    number = issue.get("number")
    candidates = parse_candidates(issue.get("body", ""))
    picked = parse_pick((event.get("comment") or {}).get("body", ""), len(candidates))
    if not candidates or not picked:
        print("the comment is not a valid choice: nothing to do")
        return None
    choice, override = picked
    chosen = dict(candidates[choice - 1])
    if override:
        chosen["rule"], chosen["secondary_rules"] = split_rules(override)
    secondary = clean_secondary(chosen.get("secondary_rules") or [], chosen["rule"])
    # RULE for prepare: the main rule, then the secondary ones ("negative_space,rule_of_thirds")
    rules = ",".join([chosen["rule"], *secondary])
    label = rules_label(chosen["rule"], secondary)
    github_output = os.environ.get("GITHUB_OUTPUT")
    if github_output:
        with open(github_output, "a", encoding="utf-8") as handle:
            handle.write(f"photo_id={chosen['photo_id']}\nrule={rules}\n")
    github_api("POST", f"/issues/{number}/comments", {"body": f"נבחרה תמונה {choice}: {chosen.get('title', '')} ({'חוקים' if secondary else 'חוק'}: {label}). הניתוח נכתב ונבדק עכשיו, ומייל אישור יישלח בסיום."})
    github_api("PATCH", f"/issues/{number}", {"state": "closed"})
    print(f"picked {choice}: {chosen['photo_id']} ({rules})")
    return chosen


def main(argv):
    stages = {"prepare": prepare, "publish": publish, "propose": propose, "pick": pick}
    if len(argv) < 2 or argv[1] not in stages:
        print("usage: learn_post_gate.py propose|pick|prepare|publish")
        return 2
    stages[argv[1]]()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
