#!/usr/bin/env python3
"""
Newsletter Social Post
מפרסם פוסט על הניוזלטר החדש לאינסטגרם, פייסבוק ו-Threads
"""

import os, sys, time, json, base64, requests, anthropic
import claude_api

SITE_URL      = "https://amitphotos.com"
GRAPH_API     = "https://graph.facebook.com/v21.0"
THREADS_API   = "https://graph.threads.net/v1.0"

NEWSLETTER_SLUG = os.environ.get("NEWSLETTER_SLUG", "2026-06-full")
NEWSLETTER_URL  = f"{SITE_URL}/newsletter/{NEWSLETTER_SLUG}/"

IG_USER_ID        = os.environ.get("INSTAGRAM_USER_ID", "")
IG_TOKEN          = os.environ.get("INSTAGRAM_PAGE_TOKEN", "")
FB_PAGE_ID        = os.environ.get("FACEBOOK_PAGE_ID", "")
FB_TOKEN          = os.environ.get("FACEBOOK_PAGE_TOKEN", "")
THREADS_USER_ID   = os.environ.get("THREADS_USER_ID", "")
THREADS_TOKEN     = os.environ.get("THREADS_ACCESS_TOKEN", "")
ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY", "").strip()
ADMIN_PASSWORD    = os.environ.get("ADMIN_PASSWORD", "").strip()

# ברירת מחדל בלבד — משמשת רק אם אין תמונה בגיליון עצמו
FALLBACK_HERO_IMAGE_URL = f"{SITE_URL}/photos/0978111c-bea2-4fd9-b1b0-398ac75d0c36.jpg"


def fetch_issue(slug):
    """שולף את תוכן הגיליון האמיתי מה-API — במקום טקסט מקובע"""
    r = requests.get(
        f"{SITE_URL}/api/admin/newsletter/{slug}",
        headers={"X-Admin-Password": ADMIN_PASSWORD},
        timeout=30,
    )
    r.raise_for_status()
    issue = r.json()
    content = json.loads(issue.get("content_json") or "{}")
    return issue, content


def build_summary(issue, content):
    hero = content.get("hero") or {}
    guide = content.get("guide") or {}
    location = content.get("location") or {}
    tip = content.get("tip") or {}

    parts = [issue.get("title_he") or ""]

    if hero.get("title_he"):
        parts.append(f'\nתמונה מומלצת: "{hero["title_he"]}"')
    if hero.get("text_he"):
        parts.append(hero["text_he"])

    if guide.get("title_he"):
        parts.append(f'\nמדריך החודש: {guide["title_he"]}')
    if guide.get("text_he"):
        parts.append(guide["text_he"])

    if location.get("title_he"):
        parts.append(f'\nמקום לצילום: {location["title_he"]}')
    if location.get("text_he"):
        parts.append(location["text_he"])

    if not guide.get("title_he") and not location.get("title_he") and tip.get("text_he"):
        parts.append(f'\nטיפ החודש: {tip.get("title_he", "")}')
        parts.append(tip["text_he"])

    return "\n".join(p for p in parts if p)


def fetch_image_b64(url, max_bytes=3_750_000):
    resp = requests.get(url, timeout=30)
    resp.raise_for_status()
    img_bytes = resp.content
    try:
        from PIL import Image
        import io
        img = Image.open(io.BytesIO(img_bytes)).convert("RGB")
        if max(img.size) > 2000:
            img.thumbnail((2000, 2000), Image.LANCZOS)
        quality = 85
        while quality >= 40:
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=quality)
            img_bytes = buf.getvalue()
            if len(img_bytes) <= max_bytes:
                break
            quality -= 15
    except ImportError:
        pass
    b64 = base64.standard_b64encode(img_bytes).decode("utf-8")
    print(f"🖼️  תמונה: {len(img_bytes)//1024}KB")
    return b64


def generate_captions(client, image_b64, issue, content):
    image_block = [{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": image_b64}}]
    summary = build_summary(issue, content)

    hero = content.get("hero") or {}
    guide = content.get("guide") or {}
    location = content.get("location") or {}
    tip = content.get("tip") or {}

    hero_desc_he = hero.get("title_he") or "התמונה המצורפת"
    hero_desc_en = hero.get("title_he") or "the attached photo"
    extras_he = " ו".join(t for t in [guide.get("title_he"), location.get("title_he")] if t) \
        or tip.get("title_he") or ""
    extras_en = " and ".join(t for t in [guide.get("title_en") or guide.get("title_he"),
                                          location.get("title_he")] if t) \
        or tip.get("title_en") or tip.get("title_he") or ""
    threads_topic_he = " + ".join(t for t in [hero.get("title_he"), guide.get("title_he"), location.get("title_he")] if t)

    # ===== עברית — אינסטגרם + פייסבוק =====
    he_msg = claude_api.create(client,
        model=claude_api.MODEL,
        max_tokens=600,
        system="""אתה עמית ארז, צלם ישראלי שמצלם מאהבה. כותב בגוף ראשון, בעברית טבעית ואנושית.
לא שיווקי. כאילו אתה מספר לחבר על מה שצילמת ומה יש לך לתת.""",
        messages=[{"role": "user", "content": image_block + [{"type": "text", "text": f"""כתוב פוסט אינסטגרם בגוף ראשון שמקדם את הגיליון החדש של הניוזלטר.

תוכן הגיליון:
{summary}

קישור: {NEWSLETTER_URL}

הנחיות:
- התחל מהתמונה הזו ספציפית ({hero_desc_he})
- הזכר בטבעיות שיש גיליון חדש{' — ' + extras_he if extras_he else ''}
- אל תפתח עם שאלה
- 3-5 משפטים
- סיים עם: הניוזלטר מגיע פעם בחודש ← {NEWSLETTER_URL}
- רק עברית, רק הפוסט, בלי כותרת

#צילום #photography #ניוזלטר #newsletter #ישראל #naturephotography #amitphotos #photographytips"""}]}],
    )
    caption_he = claude_api.text(he_msg).strip()
    print("✅ כיתוב עברית נוצר")

    # ===== אנגלית =====
    en_msg = claude_api.create(client,
        model=claude_api.MODEL,
        max_tokens=600,
        system="You are Amit Erez, an Israeli photographer. Write in first person, natural English, not salesy.",
        messages=[{"role": "user", "content": image_block + [{"type": "text", "text": f"""Write an Instagram post in first person promoting the new newsletter issue.

Newsletter content:
{summary}

Link: {NEWSLETTER_URL}

Guidelines:
- Start from this specific photo ({hero_desc_en})
- Naturally mention the new issue{' — ' + extras_en if extras_en else ''}
- Don't start with a question
- 3-5 sentences
- End with: Monthly newsletter ← {NEWSLETTER_URL}
- English only, just the post, no title

#photography #newsletter #naturephotography #israel #amitphotos #photographytutorial"""}]}],
    )
    caption_en = claude_api.text(en_msg).strip()
    print("✅ כיתוב אנגלית נוצר")

    # ===== Threads — עברית קצר =====
    th_msg = claude_api.create(client,
        model=claude_api.MODEL,
        max_tokens=250,
        system="אתה עמית ארז. Threads — שיחה קצרה וישירה, לא פרסומת. משפט-שניים.",
        messages=[{"role": "user", "content": image_block + [{"type": "text", "text": f"""פוסט Threads קצר על גיליון של הניוזלטר: {threads_topic_he}.
סיים עם: ← {NEWSLETTER_URL}
רק הפוסט."""}]}],
    )
    caption_threads = claude_api.text(th_msg).strip()
    print("✅ כיתוב Threads נוצר")

    return caption_he, caption_en, caption_threads


def post_instagram(image_url, caption):
    print("\n📸 מפרסם לאינסטגרם...")
    container = requests.post(f"{GRAPH_API}/{IG_USER_ID}/media", data={
        "image_url": image_url, "caption": caption, "access_token": IG_TOKEN,
    }, timeout=30)
    if not container.ok:
        print(f"❌ IG container: {container.status_code} — {container.text}")
        return False
    creation_id = container.json().get("id")
    for _ in range(10):
        time.sleep(5)
        st = requests.get(f"{GRAPH_API}/{creation_id}",
            params={"fields": "status_code", "access_token": IG_TOKEN}, timeout=30).json()
        status = st.get("status_code", "")
        print(f"  ⏳ {status}")
        if status == "FINISHED":
            break
        if status == "ERROR":
            print(f"❌ IG error: {st}")
            return False
    pub = requests.post(f"{GRAPH_API}/{IG_USER_ID}/media_publish", data={
        "creation_id": creation_id, "access_token": IG_TOKEN,
    }, timeout=30)
    pub.raise_for_status()
    print(f"✅ אינסטגרם פורסם: {pub.json().get('id')}")
    return True


def post_facebook(image_url, caption):
    print("\n📘 מפרסם לפייסבוק...")
    img_bytes = requests.get(image_url, timeout=30).content
    resp = requests.post(
        f"{GRAPH_API}/{FB_PAGE_ID}/photos",
        data={"message": caption, "access_token": FB_TOKEN},
        files={"source": ("photo.jpg", img_bytes, "image/jpeg")},
        timeout=60,
    )
    if not resp.ok:
        print(f"❌ FB: {resp.status_code} — {resp.text}")
        return False
    print(f"✅ פייסבוק פורסם: {resp.json().get('id')}")
    return True


def post_threads(image_url, caption):
    print("\n🧵 מפרסם ל-Threads...")
    container = requests.post(f"{THREADS_API}/{THREADS_USER_ID}/threads",
        params={"access_token": THREADS_TOKEN},
        json={"media_type": "IMAGE", "image_url": image_url, "text": caption},
        timeout=30)
    if not container.ok:
        print(f"❌ Threads container: {container.status_code} — {container.text}")
        return False
    container_id = container.json().get("id")
    for _ in range(10):
        time.sleep(5)
        st = requests.get(f"{THREADS_API}/{container_id}",
            params={"fields": "status,error_message", "access_token": THREADS_TOKEN},
            timeout=30).json()
        status = st.get("status", "")
        print(f"  ⏳ {status}")
        if status == "FINISHED":
            break
        if status == "ERROR":
            print(f"❌ Threads error: {st.get('error_message')}")
            return False
    pub = requests.post(f"{THREADS_API}/{THREADS_USER_ID}/threads_publish",
        params={"access_token": THREADS_TOKEN},
        json={"creation_id": container_id},
        timeout=30)
    pub.raise_for_status()
    print(f"✅ Threads פורסם: {pub.json().get('id')}")
    return True


def write_step_summary(issue, hero_image_url, caption_he, caption_en, caption_threads, results):
    """כותב סיכום מעוצב לעמוד ה-run ב-GitHub Actions — כדי שהכיתוב האנגלי (או כל כיתוב)
    יהיה נגיש להעתקה ידנית (למשל לקבוצות פייסבוק אנגליות) בלי לחפש בלוג הגולמי."""
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary_path:
        return
    status_lines = "\n".join(f"- {'✅' if ok else '❌'} {platform}" for platform, ok in results.items()) or "- (לא הופעל אף פרסום אוטומטי — secrets חסרים)"
    summary = f"""## 📰 {issue.get('title_he', '')}

🔗 {NEWSLETTER_URL}
🖼️ {hero_image_url}

### עברית (אינסטגרם + פייסבוק)
```
{caption_he}
```

### English (copy for English FB groups)
```
{caption_en}
```

### Threads
```
{caption_threads}
```

### פרסום אוטומטי
{status_lines}
"""
    with open(summary_path, "a", encoding="utf-8") as f:
        f.write(summary)


def main():
    if not ANTHROPIC_API_KEY:
        print("❌ חסר ANTHROPIC_API_KEY")
        sys.exit(1)
    if not ADMIN_PASSWORD:
        print("❌ חסר ADMIN_PASSWORD")
        sys.exit(1)

    print(f"📰 ניוזלטר: {NEWSLETTER_URL}")
    print("\n⬇️  שולף תוכן גיליון מה-API...")
    issue, content = fetch_issue(NEWSLETTER_SLUG)

    hero_image_url = os.environ.get("HERO_IMAGE_URL", "").strip() \
        or (content.get("hero") or {}).get("photo_url") \
        or FALLBACK_HERO_IMAGE_URL
    print(f"🖼️  תמונה: {hero_image_url}")

    client = anthropic.Anthropic(api_key=ANTHROPIC_API_KEY)

    print("\n⬇️  מוריד תמונה לניתוח...")
    image_b64 = fetch_image_b64(hero_image_url)

    print("\n✍️  כותב כיתובים עם Claude Opus...")
    caption_he, caption_en, caption_threads = generate_captions(client, image_b64, issue, content)

    print("\n" + "="*50)
    print("HEBREW CAPTION:\n", caption_he)
    print("="*50)
    print("ENGLISH CAPTION:\n", caption_en)
    print("="*50)
    print("THREADS CAPTION:\n", caption_threads)
    print("="*50 + "\n")

    results = {}

    if IG_USER_ID and IG_TOKEN:
        results["instagram"] = post_instagram(hero_image_url, caption_he)
    else:
        print("⏭️  אינסטגרם — secrets חסרים, מדלג")

    if FB_PAGE_ID and FB_TOKEN:
        results["facebook"] = post_facebook(hero_image_url, caption_he)
    else:
        print("⏭️  פייסבוק — secrets חסרים, מדלג")

    if THREADS_USER_ID and THREADS_TOKEN:
        results["threads"] = post_threads(hero_image_url, caption_threads)
    else:
        print("⏭️  Threads — secrets חסרים, מדלג")

    print("\n📊 סיכום:")
    for platform, ok in results.items():
        print(f"  {'✅' if ok else '❌'} {platform}")

    write_step_summary(issue, hero_image_url, caption_he, caption_en, caption_threads, results)

    if any(not ok for ok in results.values()):
        sys.exit(1)


if __name__ == "__main__":
    main()
