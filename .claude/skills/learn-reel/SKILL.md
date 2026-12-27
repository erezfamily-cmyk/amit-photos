---
name: learn-reel
description: Make a vertical video lesson (Reel) from a photo analysis on amitphotos.com/learn, in the site's fixed visual style, with HyperFrames; write the Instagram and Facebook posts that end by sending people to that same photo's analysis page; and after Amit approves, publish and hand off to Muse (Ray) automatically. Use whenever Amit asks for a סרטון, רילס, ריל, קרוסלה בצורת סרטון, "עוד סרטון מהמדריך", "כמו הסרטון הקודם", a video of an analysis or lesson, or to market an analysis with Muse / ריי, even when HyperFrames or /learn is not mentioned.
---

# סרטון שיעור מניתוח תמונה

תוצאה: `reel.mp4` (1080x1920, עד 32 שניות), כיתוב לאינסטגרם, כיתוב לפייסבוק, ואחרי אישור גם פרסום ומסירה ל-Muse.

## 1. בחירת תמונה וקריאת הניתוח

אם עמית לא בחר תמונה, בחר ניתוח מ-`https://amitphotos.com/learn/` שעוד לא נעשה עליו סרטון (`video/learn-*.mp4` ב-main).

```bash
W=<scratchpad>/<slug>
python3 .claude/skills/learn-reel/scripts/fetch_analysis.py <photo_id או קישור> $W
```

נשמרים `analysis.json` ו-`photo.webp`. אזהרה שהתמונה לא בגלריה או ברשימת אמנות של אחרים עוצרת את העבודה עד שעמית מחליט.

קרא גם את המסמך המשותף עם Muse ב-Drive (`1q4KLuLpTsHZtlg3wHGK8_M4eQXwKjBpEZRJ4h0DeYb8`). החל רק המלצות שנרשמו בטבלת ההחלטות או שעמית אישר; המלצה אחרת היא הצעה בלבד.

**הסתכל בתמונה עצמה.** הנקודות ב-`analysis.json` הן אחוזים מהפריים המלא ונוצרו אוטומטית, אז הן נקודת פתיחה ולא מדידה. כל טענה בסרטון צריכה להופיע בניתוח או להיראות בתמונה. אל תמציא הגדרות, מקום או סיפור.

## 2. כתיבת `$W/reel.json`

התחל מ-`examples/light-dance.json` (חשיפה ארוכה) או `examples/windmills.json` (תמונת יום רחבה).

המבנה שעמית ביקש, ובו כל המידע של השיעור:

1. פתיחה: עובדה או שאלה אחת מסקרנת, בלי שם התמונה
2. לאן העין הולכת: 2 עד 3 סצנות, נקודה אחת בכל סצנה, מסומנת על התמונה
3. איך זה צולם או למה זה עובד (לא חובה)
4. „ההגדרות, ולמה”: כל הגדרה עם הסבר של שורה או שתיים
5. „רוצים לנסות?”: 3 עד 4 צעדים קצרים
6. מסך סיום: נוסף לבד, עם שם התמונה ו-amitphotos.com/learn

שדות: `photo_id`, `slug` (אנגלית-עם-מקפים), `title`, `title_en`, `focus` (אחוזי x,y שנשארים במרכז כשחותכים ל-9:16), `scenes`, `caption`.

סצנה: `seconds`, `kicker`, `title`, `text`, `card` (`top` או `bottom`, לפי המקום שלא מסתיר את הנושא), `camera`, `marks`, או `rows` לרשימה. שורה חדשה היא `\n`.

- `camera`: `{"fit":true}` מראה את כל התמונה, `{"to":[x,y],"zoom":1.3}` מתקרב. עם `fit` בתמונה לרוחב השאר `card` על `top`: התמונה יושבת מתחתיו ולא מוסתרת.
- `marks`, באחוזים: `ring` (`at`,`r`), `line` (`points`), `badge` (`at`,`text`), `spotlight` (`at`,`r`,`ry`), `thirds`, `sweep` (`at`,`r`,`seconds`; רק לציור באור אמיתי). ל-`ring` ול-`line` אפשר `dotted`. לכולם אפשר `delay`.
- קצב: 2.6 שניות לסצנה קצרה, 5.6 לרשימה של ארבע שורות.

כתיבה: עברית פשוטה, משפטים קצרים, פנייה ברבים. „1 מתוך 3” ולא „1/3”, שמתהפך מימין לשמאל.

`caption`: `hook`, `body`, `settings`, `question`, `topics` (עד 3). בלי קישורים; הסקריפט מוסיף אותם בסוף.

## 3. שפה ויזואלית

הצבעים והפונטים קבועים ב-`build_reel.py` ולקוחים מהאתר: זהב `#c8a96e` ו-`#e0c080`, טקסט `#f0ede8`, רקע `#0a0a0a`, כותרות Frank Ruhl Libre, טקסט Heebo. אל תשנה אותם לפי תמונה, גם אם צבע אחר יתאים לה: האחידות היא מה שגורם לזהות את הסדרה. אם המיתוג באתר משתנה, מעדכנים שם פעם אחת.

המוזיקה נלקחת מהסרטון הראשון שפורסם. לשיר אחר (`music`) צריך זכות שימוש.

## 4. בנייה ובדיקה

```bash
pip install Pillow
python3 .claude/skills/learn-reel/scripts/build_reel.py $W     # מתוך שורש הריפו
bash .claude/skills/learn-reel/scripts/render.sh $W            # כמה דקות; להריץ ברקע
python3 .claude/skills/learn-reel/scripts/captions.py $W
```

`render.sh` מכבה את שליחת נתוני השימוש של HyperFrames, כי עמית ביקש. אם מריצים פקודת HyperFrames ידנית, מגדירים `HYPERFRAMES_NO_TELEMETRY=1`.

פתח את `$W/sheet.png` ובדוק: הסימונים יושבים על הדבר הנכון, הכרטיס לא מסתיר את הנושא, הטקסט קריא ולא נחתך, אין תפר ברקע. תקן ובנה שוב לפני ששולחים.

## 5. אישור אחד

שלח לעמית את `reel.mp4` ואת שני הכיתובים, ושאל שאלה אחת שמכסה את הכול: מיזוג הסרטון לאתר, פרסום באינסטגרם ובפייסבוק, ומסירה ל-Muse. שמור את הפלט של `publish.py $W --code`; הוא מזהה את הגרסה שעמית ראה.

בלי אישור על הגרסה הזאת לא מפרסמים. פוסט ציבורי אי אפשר באמת להחזיר, ולכן „אוטומטי” מתחיל אחרי האישור. השעות הטובות הן 19:00 עד 20:30, בעיקר שישי עד ראשון. אם עמית אישר מוקדם יותר, הצע לתזמן.

## 6. אחרי האישור, בלי שאלות נוספות

1. העתק ל-`video/learn-<slug>.mp4`, פתח Pull Request, חכה לבדיקות ומזג (squash).
2. הרץ ברקע `python3 .claude/skills/learn-reel/scripts/publish.py $W --approved <קוד>`. הוא מפרסם פעם אחת, מחכה לתוצאה וכותב `$W/muse.txt`. אם נכשל, קרא את יומן הריצה. אל תריץ שוב לפני שברור מה כבר עלה.
3. צור ב-Drive מסמך חדש מתוך `muse.txt`, בשם `Muse | <שם התמונה> | <תאריך>`. מחבר ה-Drive לא יכול לערוך את המסמך המשותף הקיים, ולכן כל פרסום מקבל מסמך משלו.
4. בדוק שעמוד הניתוח נפתח, ודווח לעמית: מה עלה, קישור לפייסבוק, קישור למסמך של Muse, ומה נכשל.

Muse לא מקבל הודעה ישירה מכאן. הוא מוצא את המסמכים אם עמית נתן לו פעם אחת את ההוראה הקבועה שב-`references/muse-setup.md`. אל תכתוב שהוא קיבל את העבודה לפני שיש תשובה שלו במסמך.
