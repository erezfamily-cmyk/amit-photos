"""
agent_photos.py
---------------
Agent אוטומטי שסורק את Google Drive, מנתח תמונות עם Claude Vision,
מייצר כותרות בעברית וקטגוריות, ומעדכן את data/photos.json.

מבנה תיקיות ב-Drive:
  My Drive/
  └── Portfolio/
      ├── טבע/
      ├── ישראל/
      └── כל ספרייה חדשה = קטגוריה חדשה

הרצה:
  python src/agent_photos.py           # סריקה מלאה
  python src/agent_photos.py --dry-run # רק מציג, לא שומר
"""

import base64
import json
import os
import re
import sys
import time
from pathlib import Path
import claude_api

# ===== PATHS =====
ROOT = Path(__file__).parent.parent
DATA_FILE = ROOT / "data" / "photos.json"
LAST_SCAN_FILE = ROOT / "data" / "last_scan.json"
CREDENTIALS_FILE = ROOT / "credentials.json"
TOKEN_FILE = ROOT / "token.json"

# ===== CONFIG =====
# PORTFOLIO_FOLDER_ID (מזהה Drive מפורש) עוקף לגמרי חיפוש לפי שם — ראה find_folder/resolve_portfolio_folder.
PORTFOLIO_FOLDER_ID = os.environ.get("PORTFOLIO_FOLDER_ID", "")
PORTFOLIO_FOLDER = "Portfolio"
SCOPES = ["https://www.googleapis.com/auth/drive"]
DRIVE_API = "https://www.googleapis.com/drive/v3"
ANTHROPIC_API = "https://api.anthropic.com/v1/messages"
ANTHROPIC_MODEL = claude_api.MODEL_FAST  # מהיר וזול לניתוח תמונות

DRY_RUN = "--dry-run" in sys.argv


def refresh_access_token(info):
    import requests

    refresh_token = str(info.get("refresh_token") or "").strip()
    token_uri = str(info.get("token_uri") or "https://oauth2.googleapis.com/token").strip()
    client_id = str(info.get("client_id") or "").strip()
    client_secret = str(info.get("client_secret") or "").strip()
    if not all((refresh_token, token_uri, client_id, client_secret)):
        raise RuntimeError("Google OAuth refresh metadata is incomplete")
    res = requests.post(
        token_uri,
        data={
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        },
        timeout=30,
    )
    res.raise_for_status()
    token = str(res.json().get("access_token") or "").strip()
    if not token:
        raise RuntimeError("Google OAuth refresh returned no access_token")
    return token


def get_drive_session():
    """מחזיר requests.Session מאומת מול Google Drive בלי לצמצם scope קיים."""
    try:
        from google.oauth2.credentials import Credentials
        from google_auth_oauthlib.flow import InstalledAppFlow
    except ImportError:
        print("❌ חסרות חבילות. הרץ: pip install -r requirements.txt")
        sys.exit(1)

    import requests

    creds_json = os.environ.get("GOOGLE_CREDENTIALS_JSON")
    token_json = os.environ.get("GOOGLE_TOKEN_JSON")

    if token_json:
        info = json.loads(token_json)
        creds = Credentials.from_authorized_user_info(info)
        token = creds.token
        if creds.expired or not token:
            token = refresh_access_token(info)
    elif TOKEN_FILE.exists():
        info = json.loads(TOKEN_FILE.read_text(encoding="utf-8"))
        creds = Credentials.from_authorized_user_info(info)
        token = creds.token
        if creds.expired or not token:
            token = refresh_access_token(info)
    else:
        if not CREDENTIALS_FILE.exists():
            print("❌ לא נמצא credentials.json")
            sys.exit(1)
        flow = InstalledAppFlow.from_client_secrets_file(str(CREDENTIALS_FILE), SCOPES)
        creds = flow.run_local_server(port=0)
        TOKEN_FILE.write_text(creds.to_json(), encoding="utf-8")
        token = creds.token

    session = requests.Session()
    session.headers.update({"Authorization": f"Bearer {token}"})
    return session

def drive_get(session, endpoint, params=None):
    import requests
    res = session.get(f"{DRIVE_API}/{endpoint}", params=params)
    res.raise_for_status()
    return res.json()


def find_folder(session, name, parent_id="root"):
    q = f"name='{name}' and mimeType='application/vnd.google-apps.folder' and '{parent_id}' in parents and trashed=false"
    data = drive_get(session, "files", {"q": q, "fields": "files(id,name)"})
    files = data.get("files", [])
    if len(files) > 1:
        ids = ", ".join(f["id"] for f in files)
        raise RuntimeError(
            f"נמצאו {len(files)} תיקיות בשם '{name}' — לא בוחר אחת מהן שרירותית. "
            f"הגדר PORTFOLIO_FOLDER_ID מפורש (אחד מ: {ids})."
        )
    return files[0] if files else None


def get_folder_by_id(session, folder_id):
    return drive_get(session, f"files/{folder_id}", {"fields": "id,name"})


def resolve_portfolio_folder(session):
    """PORTFOLIO_FOLDER_ID (אם מוגדר) עוקף לגמרי חיפוש לפי שם."""
    if PORTFOLIO_FOLDER_ID:
        return get_folder_by_id(session, PORTFOLIO_FOLDER_ID)
    return find_folder(session, PORTFOLIO_FOLDER)


def list_subfolders(session, parent_id):
    q = f"mimeType='application/vnd.google-apps.folder' and '{parent_id}' in parents and trashed=false"
    data = drive_get(session, "files", {"q": q, "fields": "files(id,name)", "orderBy": "name"})
    return data.get("files", [])


def list_images(session, folder_id):
    files = []
    page_token = None
    while True:
        params = {
            "q": f"'{folder_id}' in parents and mimeType contains 'image/' and trashed=false",
            "fields": "nextPageToken,files(id,name,description,imageMediaMetadata)",
            "pageSize": 100,
            "orderBy": "name",
        }
        if page_token:
            params["pageToken"] = page_token
        data = drive_get(session, "files", params)
        files.extend(data.get("files", []))
        page_token = data.get("nextPageToken")
        if not page_token:
            break
    return files


def download_thumbnail(session, file_id, max_size=800):
    """מוריד thumbnail של תמונה מ-Drive לצורך ניתוח עם Claude."""
    from PIL import Image
    import io

    # נסה thumbnail URL קודם — קטן ומהיר, לא יגרום ל-413
    url = f"https://drive.google.com/thumbnail?id={file_id}&sz=w{max_size}"
    res = session.get(url, timeout=20)
    # ודא שהתגובה היא תמונה (לא דף HTML של login)
    content_type = res.headers.get("Content-Type", "")
    if res.ok and len(res.content) > 1000 and "image" in content_type:
        raw = res.content
    else:
        # fallback — הורד קובץ מלא ושנה גודל עם Pillow
        res = session.get(
            f"{DRIVE_API}/files/{file_id}",
            params={"alt": "media"},
            timeout=30,
        )
        res.raise_for_status()
        raw = res.content

    # וודא שהתמונה לא עוברת 4MB (מגבלת Claude base64)
    if len(raw) > 4 * 1024 * 1024:
        img = Image.open(io.BytesIO(raw))
        img.thumbnail((max_size, max_size), Image.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=80)
        raw = buf.getvalue()

    return raw


# כותרת/תיאור תקינים מכילים רק עברית, רווחים וסימני פיסוק נפוצים — לא אותיות לטיניות,
# סיניות, קוריאניות, ערביות או קיריליות. תואם את הבדיקה הקיימת ב-generateHebrewTitle
# (worker.js), שם נמצא שדגם ה-Vision לפעמים "מדביק" שארית תעתיק לועזי לתוך מילה עברית
# (למשל "שומGuards" במקום "שומרים", או "קactus" במקום "קקטוס") — ראה
# docs/corrupted-photo-titles-2026-09-26.md.
INVALID_HEBREW_CHARS_RE = re.compile(r"[^א-תװ-״ ,.\-–—'\"״׳]")


def is_clean_hebrew_text(s):
    """True אם s (אם לא ריק) מכיל רק עברית/רווחים/פיסוק נפוץ — ללא תערובת סקריפטים."""
    return bool(s) and not INVALID_HEBREW_CHARS_RE.search(s)


def analyze_with_claude(image_bytes, filename, category, anthropic_key):
    """מנתח תמונה עם Claude Vision ומחזיר כותרת ותיאור בעברית."""
    import requests

    b64 = base64.standard_b64encode(image_bytes).decode("utf-8")

    prompt = f"""אתה עוזר לצלם מקצועי ישראלי לתייג תמונות ולבדוק סיכוני זכויות יוצרים לפני מכירה כהדפס מסחרי.

הקטגוריה של התמונה: {category}
שם הקובץ המקורי: {filename}

תן לתמונה:
1. כותרת קצרה ויפה בעברית (2-5 מילים, ללא סימני פיסוק)
2. תיאור קצר בעברית (משפט אחד, עד 15 מילים)
3. בדיקת זכויות יוצרים — copyright_risk=true רק אם:
   - מוצגת יצירת אמנות רחוב/גרפיטי **שלמה וניתנת לזיהוי** כיצירה מכוונת של אמן ספציפי (דיוקן, דמות, מוטיב חתום) הממלאת חלק משמעותי מהפריים — לא תגיות לא קריאות, לא דפוסים מופשטים, לא רקע משני
   - או שמופיע לוגו/סימן מסחרי בולט של מותג (כמו Coca-Cola, Nike, Ferrari וכו')
   אם copyright_risk=true, נמק ב-copyright_reason במשפט קצר מה בדיוק מהווה סיכון.

ענה בפורמט JSON בלבד:
{{"title": "כותרת כאן", "description": "תיאור כאן", "copyright_risk": false, "copyright_reason": ""}}"""

    headers = {
        "x-api-key": anthropic_key,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
    }

    body = claude_api.request_body(**{
        "model": ANTHROPIC_MODEL,
        "max_tokens": 200,
        "messages": [{
            "role": "user",
            "content": [
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/jpeg",
                        "data": b64,
                    }
                },
                {"type": "text", "text": prompt}
            ]
        }]
    })

    for attempt in range(3):
        try:
            res = requests.post(ANTHROPIC_API, headers=headers, json=body, timeout=30)
            if res.status_code in (429, 500, 502, 503) and attempt < 2:
                wait = 5 * (attempt + 1)
                print(f"⏳ retry בעוד {wait}s (סטטוס {res.status_code})...", end=" ", flush=True)
                time.sleep(wait)
                continue
            res.raise_for_status()
            content = claude_api.text(res.json()).strip()
            # נקה JSON אם יש ```
            if "```" in content:
                content = content.split("```")[1].replace("json", "").strip()
            data = json.loads(content)
            title = data.get("title", "")
            description = data.get("description", "")
            # דחה תערובת סקריפטים (ראה INVALID_HEBREW_CHARS_RE למעלה) ונסה שוב במקום
            # לשמור טקסט פגום ל-photos.json
            if not is_clean_hebrew_text(title) or (description and not is_clean_hebrew_text(description)):
                if attempt < 2:
                    print(f"⚠️  פלט לא-עברי תקין ({title!r} / {description!r}), מנסה שוב...", end=" ", flush=True)
                    time.sleep(2)
                    continue
                print(f"⚠️  עדיין לא תקין אחרי 3 ניסיונות — נופל לשם הקובץ")
                return Path(filename).stem, "", False, ""
            return (title, description,
                    bool(data.get("copyright_risk", False)), data.get("copyright_reason", ""))
        except Exception as e:
            if attempt < 2:
                time.sleep(3)
                continue
            print(f"⚠️  שגיאה בניתוח Claude: {e}")
            return Path(filename).stem, "", False, ""
    return Path(filename).stem, "", False, ""


def load_existing_photos():
    """טוען photos.json קיים כדי לא לנתח מחדש תמונות שכבר יש."""
    if DATA_FILE.exists():
        try:
            return {p["id"]: p for p in json.loads(DATA_FILE.read_text(encoding="utf-8"))}
        except Exception:
            pass
    return {}


def load_last_scan_time():
    """קורא את זמן הסריקה האחרונה מ-data/last_scan.json. מחזיר ISO string או None."""
    if LAST_SCAN_FILE.exists():
        try:
            return json.loads(LAST_SCAN_FILE.read_text(encoding="utf-8")).get("last_scan_time")
        except Exception:
            pass
    return None


def save_last_scan_time(iso_time):
    """שומר את זמן הסריקה הנוכחית ב-data/last_scan.json."""
    LAST_SCAN_FILE.write_text(
        json.dumps({"last_scan_time": iso_time}, ensure_ascii=False, indent=2),
        encoding="utf-8"
    )


def has_new_files(session, since_iso):
    """בודק אם יש קבצי תמונה שהשתנו מאז since_iso. מחזיר True/False."""
    params = {
        "q": f"mimeType contains 'image/' and modifiedTime > '{since_iso}' and trashed=false",
        "fields": "files(id)",
        "pageSize": 1,
    }
    data = drive_get(session, "files", params)
    return len(data.get("files", [])) > 0


def main():
    sys.stdout.reconfigure(encoding="utf-8")

    anthropic_key = re.sub(r'\s+', '', os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("AMIT_PHOTO_AGENT") or "")
    if not anthropic_key:
        print("❌ חסר ANTHROPIC_API_KEY במשתני הסביבה")
        sys.exit(1)

    print("🔐 מתחבר ל-Google Drive...")
    session = get_drive_session()

    from datetime import datetime, timezone
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    last_scan = load_last_scan_time()
    if last_scan and not DRY_RUN:
        print(f"⏱️  סריקה אחרונה: {last_scan}")
        print("🔍 בודק אם יש תמונות חדשות...")
        if not has_new_files(session, last_scan):
            print("✅ אין תמונות חדשות מאז הסריקה האחרונה — מסיים.")
            save_last_scan_time(now_iso)
            return

    if PORTFOLIO_FOLDER_ID:
        print(f"📂 מאתר תיקיית Portfolio לפי PORTFOLIO_FOLDER_ID={PORTFOLIO_FOLDER_ID}...")
    else:
        print(f"📂 PORTFOLIO_FOLDER_ID לא מוגדר — מחפש תיקייה בשם '{PORTFOLIO_FOLDER}'...")
    portfolio = resolve_portfolio_folder(session)
    if not portfolio:
        print(f"❌ לא נמצאה תיקייה '{PORTFOLIO_FOLDER}' ב-Drive")
        sys.exit(1)
    print(f"   ✓ נבחרה: '{portfolio.get('name', '?')}' (id={portfolio['id']})")

    # סריקה רקורסיבית — קטגוריה = תיקייה שיש בה תמונות (לא משנה כמה רמות עמוק)
    def collect_folders(parent_id, parent_name=None):
        """מחזיר רשימת (folder_id, category_name) רקורסיבית."""
        result = []
        subfolders = list_subfolders(session, parent_id)
        for folder in subfolders:
            name = f"{parent_name} / {folder['name']}" if parent_name else folder['name']
            # בדוק אם יש תמונות ישירות בתיקייה
            imgs = list_images(session, folder["id"])
            if imgs:
                result.append({"id": folder["id"], "name": name, "files": imgs})
            # המשך לתת-תיקיות
            result.extend(collect_folders(folder["id"], name))
        return result

    print("🔍 סורק תיקיות רקורסיבית...")
    categories = collect_folders(portfolio["id"])

    if not categories:
        print("⚠️  לא נמצאו תת-תיקיות עם תמונות")
        sys.exit(1)

    print(f"✓ נמצאו {len(categories)} קטגוריות:")
    for c in categories:
        print(f"   📁 {c['name']} ({len(c['files'])} תמונות)")

    existing = load_existing_photos()
    print(f"📋 תמונות קיימות ב-JSON: {len(existing)}")

    flagged_file = ROOT / "data" / "copyright_flagged.json"
    already_flagged_ids = set()
    if flagged_file.exists():
        try:
            already_flagged_ids = {p["id"] for p in json.loads(flagged_file.read_text(encoding="utf-8"))}
        except Exception:
            already_flagged_ids = set()

    all_photos = []
    new_count = 0
    flagged_photos = []

    for cat in categories:
        files = cat["files"]
        print(f"\n📁 {cat['name']}: {len(files)} תמונות")


        for f in files:
            file_id = f["id"]
            meta = f.get("imageMediaMetadata", {})

            # כבר נחסם בעבר בגלל חשש זכויות יוצרים — לא מנתחים שוב, לא נכנס ל-photos.json
            if file_id in already_flagged_ids:
                print(f"   🚫 {f['name']} (חסום מראש — זכויות יוצרים)")
                continue

            # אם התמונה כבר קיימת עם שם אמיתי — שמור כמות שהיא
            if file_id in existing:
                ex = existing[file_id]
                filename_stem = Path(f["name"]).stem
                # אם השם זהה לשם הקובץ — נתח מחדש
                if ex["title"] != filename_stem:
                    all_photos.append(ex)
                    print(f"   ✓ {f['name']} (קיים: {ex['title']})")
                    continue
                print(f"   🔄 {f['name']} (שם קובץ, מנתח מחדש...)", end=" ", flush=True)

            # תמונה חדשה — נתח עם Claude
            print(f"   🤖 מנתח: {f['name']}...", end=" ", flush=True)

            try:
                img_bytes = download_thumbnail(session, file_id)
                title, description, copyright_risk, copyright_reason = analyze_with_claude(
                    img_bytes, f["name"], cat["name"], anthropic_key
                )
            except Exception as e:
                print(f"שגיאה: {e}")
                title = Path(f["name"]).stem
                description = ""
                copyright_risk, copyright_reason = False, ""

            if copyright_risk:
                print(f"🚫 נחסם — חשש לזכויות יוצרים: {copyright_reason}")
                flagged_photos.append({
                    "id": file_id, "filename": f["name"], "category": cat["name"],
                    "reason": copyright_reason,
                    "flagged_at": __import__('datetime').date.today().isoformat(),
                })
                time.sleep(0.5)
                continue

            # חלק את הקטגוריה ל-parent ו-sub אם יש "/"
            cat_parts = cat["name"].split(" / ", 1)
            cat_main = cat_parts[0].strip()
            cat_sub = cat_parts[1].strip() if len(cat_parts) > 1 else None

            # EXIF
            exif = {}
            cam = f"{meta.get('cameraMake', '')} {meta.get('cameraModel', '')}".strip()
            if cam: exif["camera"] = cam
            if meta.get("lens"): exif["lens"] = meta["lens"]
            if meta.get("focalLength") is not None: exif["focal"] = meta["focalLength"]
            if meta.get("aperture") is not None: exif["aperture"] = meta["aperture"]
            if meta.get("isoSpeed") is not None: exif["iso"] = meta["isoSpeed"]
            if meta.get("exposureTime") is not None: exif["shutter"] = meta["exposureTime"]

            photo = {
                "id": file_id,
                "title": title or Path(f["name"]).stem,
                "category": cat_sub or cat_main,
                "parent_category": cat_main if cat_sub else None,
                "url": f"https://drive.google.com/uc?export=view&id={file_id}",
                "thumbnail": f"https://drive.google.com/thumbnail?id={file_id}&sz=w600",
                "description": description,
                "filename": f["name"],
                "width": meta.get("width", 1920),
                "height": meta.get("height", 1080),
                "exif": exif if exif else None,
                "added_at": __import__('datetime').date.today().isoformat(),
            }
            all_photos.append(photo)
            new_count += 1
            print(f'"{title}"')

            # המתן קצת כדי לא לחרוג ממגבלות API
            time.sleep(0.5)

    print(f"\n{'=' * 40}")
    print(f"✅ סה\"כ: {len(all_photos)} תמונות ({new_count} חדשות)")
    if flagged_photos:
        print(f"🚫 נחסמו {len(flagged_photos)} תמונות בחשש לזכויות יוצרים — לא נכנסו ל-{DATA_FILE.name}:")
        for fp in flagged_photos:
            print(f"   • {fp['filename']} ({fp['category']}) — {fp['reason']}")

    if DRY_RUN:
        print("🔍 Dry run — לא שומר")
        return

    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    DATA_FILE.write_text(
        json.dumps(all_photos, ensure_ascii=False, indent=2),
        encoding="utf-8"
    )
    print(f"💾 נשמר ל-{DATA_FILE}")

    if flagged_photos:
        flagged_file = ROOT / "data" / "copyright_flagged.json"
        existing_flagged = []
        if flagged_file.exists():
            try:
                existing_flagged = json.loads(flagged_file.read_text(encoding="utf-8"))
            except Exception:
                existing_flagged = []
        existing_ids = {p["id"] for p in existing_flagged}
        for fp in flagged_photos:
            if fp["id"] not in existing_ids:
                existing_flagged.append(fp)
        flagged_file.write_text(
            json.dumps(existing_flagged, ensure_ascii=False, indent=2),
            encoding="utf-8"
        )
        print(f"📋 יומן חסימות עודכן: {flagged_file}")

    save_last_scan_time(now_iso)
    print(f"🕐 זמן סריקה נשמר: {now_iso}")


if __name__ == "__main__":
    main()
