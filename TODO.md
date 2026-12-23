## CURRENT STATUS — 2026-12-23 (supersedes the older lists below)

Checked against GitHub `main` (`4849eaa`), open PRs and Actions runs. Unticked boxes further down are historical unless repeated here.

### Payments — still blocked
- [x] `PAYMENTS_ENABLED = "false"` in `wrangler.toml` for production and previews.
- [x] Daily health check 2026-12-22 (run 51087455034): live `/api/payments-status` is not enabled, 4/4 checks passed.
- [x] Node unit tests 550/550 (run on PR #262, 2026-12-21), including: create-order fail-closed, legacy PayPal endpoints retired, print orders blocked before Gelato/D1.

### Open
- [ ] PR #262 — HTML escaping on `/photo/{id}` and `/category/{name}`. Only the `amit-photos-paypal-sandbox` Workers build failed; check its Cloudflare log, then owner approval to merge.
- [ ] Filter likely bot traffic in GA4: Singapore was 141/181 sessions (report 15.12) and 140/196 (report 21.12).
- [ ] Decide on the homepage experience paths: 21 path clicks in the 2.11 report, 4 in total in the seven reports since.
- [ ] Owner review in Admin: 592 photos scored 85 or below (before filtering decisions already made).
- [ ] Decide whether to freeze or resume the payment drafts #155 (conflicts with `main`), #157, #173, #174. Legal and accounting review is needed before any launch.
- [ ] Make `node-unit-tests` a required check on `main` (branch protection is off).
- [ ] Refresh issue #177 and prune old branches (owner approval before deleting).
- [ ] Owner iPhone check of the guides and the English version, if not done yet.

### Closed since the last update
- [x] #208 merged; #209 and #210 closed.
- [x] Unbalanced `<div>` tags in `/camera/editing/` and `/camera/types/`.

---

## UPDATE 2026-10-27 evening - design unification (see handoff.md top section)
- [x] Cream-shell redesign merged and live for all 24 /camera/ guides + index (PRs #211-#220, CSS `guide-cream.css?v=9da5a29e`); emoji replaced by SVG; mobile nav auto-hide; pinned photo + controls on one screen for depth-of-field/histogram/white-balance.
- [ ] Owner: iPhone check of a few guides (private tab) + English toggle; report with screenshot + URL.
- [ ] Claude: fix findings on a new PR; EN pass on 3-4 pages; optional pinned photo for /camera/focus/.
- [ ] Decide: wire real YouTube tutorials (data/videos.json) into guides, or leave removed.
- [ ] Close draft PR #210 and superseded docs PR #208; consider making `node-unit-tests` a required check (owner approval).
- [ ] Remember: GA4 window to end of November is confounded by these visual changes.

## UPDATE 2026-10-27 (see handoff.md top section)
- [x] #190, #191/#192 merged (#189 closed); deploy + CI green on `b79eab7`; payments still `enabled:false`.
- [x] Automated live QA (Chromium, mobile+desktop) done; WebKit/real iPhone still unverified.
- [x] EN lightbox arrows + Hebrew `<title>`/footer logo — fixed in #194 (merged `7df4272`, verified live).
- [x] a11y button overlap — #195 merged `265d63b`, verified live. (Wall-modal empty circle = colour picker, not a bug.)
- [x] Counter `/2310` is correct (2,310 published photos). `?lang=` override — fix PR open.
- [x] Mobile lightbox stage layout — fixed in #197 (`5ad3110`), verified live in Chromium; owner to re-check on iPhone (private tab).
- [x] Opaque lightbox backdrop — #199 merged (`16fccee`), verified live in Chromium; owner iPhone check still pending.
- [x] Gallery card title contrast + English watermark — #200 merged (`c1a55e9`), verified live via computed styles; owner iPhone check DONE 2026-10-27 (looks fine)
- [x] Card title/category spacing + English watermark side — #202 merged (`f15bfeb`), verified live in Chromium; owner iPhone check DONE 2026-10-27 (looks fine)
- [x] Site-wide design audit (27 Oct) — small fixes #207 (`95c05f1`): no Hebrew letter-spacing, labels >=12px, bronze text 5.4:1 on cream, h1 roles on /sale /quiz /puzzle, puzzle tile alt. Verified live; owner iPhone check: looks fine. **Open (needs owner decision):** unify design language (home cream/green vs subpages dark/gold + Syne) — option A all light, option B shared nav/footer/heading font with dark simulators (recommended); replace emoji icons with SVG on /camera/. Wait for the GA4 window (to end Nov) before big visual changes.
- [x] `?lang=` override — #196 merged `888f7b0`, verified live.
- [ ] Owner to confirm on real phone.

## ACTIVE NEXT-DAY CHECKLIST — 2026-10-27 (supersedes historical #181/#187 drafts)

**Current source of truth:** [handoff.md](https://github.com/erezfamily-cmyk/amit-photos/blob/main/handoff.md) (top entry dated 2026-10-26). Older TODO bullets below are historical and include obsolete "draft/not merged" instructions; do not use them as the current status.

### Completed on 2026-10-26
- [x] PR #181/#184/#185/#187 rollout completed before #188 (see their merged PRs; do not redo old TODO merge requests).
- [x] PR [#188](https://github.com/erezfamily-cmyk/amit-photos/pull/188) — English title/alt/description fallbacks and gallery category labels, English heading typography, dark lightbox contrast, localized wall preview/share/contact, HE/EN language-switch accessibility regression — **merged to main** as `4fbd17add9078d72e00fa2ed90ef0052d40fc731`.
- [x] All five checks on PR final head passed, including Chromium & WebKit browser QA [run #40402169044](https://github.com/erezfamily-cmyk/amit-photos/actions/runs/40402169044).
- [x] Deploy Worker [run #506](https://github.com/erezfamily-cmyk/amit-photos/actions/runs/40403251114) successfully deployed PR #188. Public assets reflect new translations/DM Sans CSS.
- [x] Live `/api/payments-status` reported `{"enabled":false}` after deploy; `PAYMENTS_ENABLED=false` remains in `wrangler.toml`.

### 2026-10-27 — verification and follow-up
- [ ] **User mobile acceptance:** live HE/EN normal gallery, experience paths, photo modal title/description/category/button labels, wall mockup and switching language with open modal. Verify actual photography and readability on iPhone; try desktop Chrome/Edge if possible.
- [ ] If issue: record screenshot, URL, photo ID/title, language, browser/device; reproduce with cache refresh and fix on a NEW branch/PR, no direct deployment without approval.
- [ ] If acceptable: record owner acceptance and reconcile stale [issue #177](https://github.com/erezfamily-cmyk/amit-photos/issues/177) checklists against merged PRs.
- [ ] Verify experience-path GA4 events appear in analytics/reports after deployment (path, photo, wall, WhatsApp click-intent only; not a purchase or confirmed lead). Plan 14–28-day measurement before changing marketing.
- [ ] Check that personal-use inquiry is clear and no unsupported commercial license or hardcoded pricing has returned; no real purchase testing.

### Local VS Code continuation
`C:\Users\erezf\amit-photos` (if using the same clone): check `git status --short` first and protect uncommitted work; for a clean tree use `git fetch origin`, `git switch main`, `git pull --ff-only origin main`. Read `handoff.md` before any new change. Run `node --test tests/gallery-language-fallback.test.mjs tests/purchase-disabled-ux.test.mjs` if needed; browser regression requires Playwright. Start new code work from fresh main on a new branch, not PR #188.

**Do not enable** PayPal Production or `PAYMENTS_ENABLED`, Gelato, real purchases or commercial licensing. Do not change D1/Drive or social jobs as part of this UX acceptance.

---

## Preview image visibility — 25.10.2026

- [x] Investigated missing experience cards: preview has isolated Sandbox D1 and experience requires verified public photos; initial anchor may target hidden section.
- [x] Add staging-host-only public published image proxy, production D1 route unchanged and fail-closed on upstream errors.
- [x] Scroll direct #experience hash once API confirms public photo cards; regression tests verify host isolation and excluded unpublished samples.
- [ ] Confirm latest Preview build head SHA and manually inspect public images, lightbox and wall CTA on HE/EN mobile.
- [ ] Obtain separate user approval for PR #181 merge. Do not enable purchases.

## Experience-led brand/UX — 25.10.2026

- [x] PR #180 merged: exact four-photo "הקסם שבפרטים" set and HE/EN subtitle.
- [x] Draft P2 tracking added for experience path → photo → wall → WhatsApp contact intent; existing checkout remains disabled.
- [x] Draft weekly GA4 scorecard by route, text/email/JSON, without storing PII; eight bilingual editorial captions **now integrated into PR #181 lightbox Preview**, not yet merged or published in production.
- [x] Implement subtle experience-first lightbox text for 8 selected public photos, with a safe link to existing wall preview; technical descriptions remain for all other photos.
- [x] Add dedicated regression tests and bilingual lightbox copy, including cache-bust for CSS/JS.
- [x] Refine four emotional home cards to foreground original photos with bottom gradient text, minimal motion, mobile two-column layout; route hero CTA to experiences only when public photos confirmed.
- [ ] Visually verify cards on HE/EN phones and desktop (image crop, contrast, overlay, scroll), and verify hero fallback when `/api/photos` fails.
- [ ] Run GitHub CI and manual mobile/RTL/English QA on P2 preview, including wall CTA and no caption on other images.
- [ ] Validate GA4 event receipt and weekly report after deployment; do not claim unique visitor conversions from event counts.
- [ ] Confirm real photographer memories or explicit approval of observational captions before publishing stories.
- [ ] Request separate approval to merge/deploy P2; no new experience categories yet.

- [x] P0 homepage experience messaging merged as PR #178.
- [x] P1 four emotion-led discovery cards with existing photo IDs prepared in a review branch.
- [x] Fail-closed gallery protection for P1: disable discovery if the D1-published endpoint cannot be verified; related Node tests added.
- [x] Visual review sheet with all 16 original thumbnails prepared (`docs/experience-photo-selection-review-2026-10-25.md`).
- [ ] CI / Preview QA, visual approval of 16 photo candidates (catalog metadata alone is insufficient), accessibility/mobile HE/EN.
- [ ] Collect 8–12 authentic photographer memories; do not invent details.
- [x] P1 merged via PR #179 (2026-10-25).
- [x] P1.1 details-path photo refresh prepared: "אבקת הפרח הזהובה", "פרחים ורודים בתקריב", "ורד ורוד עדין", "עדינות של טבע"; HE/EN label updated.
- [x] PR #180 targeted CI passed and owner approved merge; browser visual QA remains distinct.
- [ ] Evaluate four optional additional *experience paths* after 14–28 days of traffic and qualified leads; do not add four more taxonomy categories now.

Full roadmap and criteria: https://github.com/erezfamily-cmyk/amit-photos/issues/177  
Current draft branch: `feature/experience-analytics-story-pilot-2026-10-25` (P2 analytics/story, not merged). P0 (#178), P1 (#179) and detail refresh (#180) are merged to main.

- [x] Define experience-led strategy and the new HE/EN home-page voice.
- [x] Prepare a reversible P0 Hero/About change, responsive subtitle and targeted regression test.
- [ ] Run full targeted Node tests, check cache-bust fingerprints, and validate HE/EN keyboard and mobile rendering.
- [ ] Audit off-state PayPal/download and commercial-license claims separately before any further rollout.
- [ ] Curate four experiential discovery paths without modifying existing taxonomy or Drive source files.
- [ ] Pilot eight to twelve genuine behind-the-photo stories without invented setting or memories.
- [ ] Connect free guide and Agent 38 stories while avoiding a higher automatic social posting frequency.
- [ ] Compare anonymous engagement, wall-preview, favorites, newsletter and qualified leads over 14–28 days.
- [ ] Obtain separate approval before merging or deploying; keep checkout (#155/#173/#174) separate, and keep real payments disabled.

---

## Health-check runner — 4.10.2026

- [x] Use the existing daily GitHub Actions health-check and harden failure reporting; no duplicate AI schedule.
- [x] Live verification: health run #7 (37182347635), 4/4 core checks plus business/admin/payment guardrail passed; PR Business Live Verification passed.
- [ ] Disable the old Claude Code health-check task in its original environment; not accessible through connected ChatGPT automations.



## Current execution queue — 3.10.2026

Closed today:
- [x] Google Drive OAuth write scope regenerated and accepted by Actions.
- [x] Portfolio ID empty-secret fallback fixed in PR #125.
- [x] Duplicate update-photo runs serialized with workflow concurrency in PR #126.
- [x] Admin curation decisions hardened across logout/login in PR #127; stale PR #118 closed as superseded.

Still active:
- [x] Run `update-photos.yml` after OAuth fixes and verify existing HIDE decisions move to `Amit Photos Hidden` — run #284: moved=18, skipped=0, tracked_hidden=18.
- [x] Verify live RESTORE movement: runs #289 and #292 each restored one image to its recorded original parent.
- [x] PR #132 merged; run #293 reconciled the stale RESTORE entry and persisted 24 Hidden records. All steps, deploy and cache purge passed.
- [x] Complete actual visual scoring for the current portfolio — PR #134 + run #23 scored 832; PR #135 + run #25 scored the final 9 via Drive fallback. Final: 1,322/1,322 complete, 0 pending, 27/27 galleries.
- [ ] Continue owner review in Admin for unresolved score-based candidates (569 at completion before existing owner-decision filtering); scores above 85 remain out of the review queue.
- [ ] Finish the redesigned Free Guide 7-day measurement window through 9.10 before changing offer/PDF/UTM/KPI.
- [ ] Keep `PAYMENTS_ENABLED=false`; PayPal Orders v2 remains Sandbox-only work and Gelato remains out of scope.
# TODO — Amit Photos business model

> נוצר: 1.10.2026  
> מטרה: לבנות מודל עסקי מבוסס נתונים לאתר לפני שמעמיקים בהשקעה ב-Gelato או בכל ערוץ מכירה יחיד.

---


## סטטוס ביצוע עדכני — 2.10.2026

זהו מקור האמת להמשך העבודה. הסעיפים ההיסטוריים בהמשך המסמך נשמרים כהקשר, אבל במקרה של סתירה הסטטוס כאן גובר.

- [x] PR #79 — Lead funnel measurement — מוזג ל-`main`.
- [x] PR #83 — Admin UTM Campaign Link Builder — מוזג ל-`main`.
- [x] PR #84 — Digital Licensing MVP — מוזג ל-`main`.
- [x] PR #85 — B2B Art & Licensing MVP — מוזג ל-`main`.
- [x] PR #80/#81/#82 הישנים נסגרו והוחלפו ב-#84/#85/#83.
- [x] Live smoke verification של `/free-guide/`, `/licensing/`, `/business/`, Admin UTM builder ו-payment guardrail מעוגן ב-Business Live Verification.
- [x] Acquisition Experiment 01 מוכן טכנית להפעלה; חלון 7 הימים מתחיל רק בפרסום/שליחה הראשונה בפועל.
- [x] Free Guide / Instagram Story פורסם ב-2.10.2026 15:03:19 (Asia/Jerusalem) — Day 1 של Acquisition Experiment 01.
- [x] Personal Licensing / Threads פורסם ב-2.10.2026 15:17:23 (Asia/Jerusalem).
- [ ] B2B outreach — עדיין לא בוצע; LinkedIn אינו מחובר כרגע ולא מוסיפים ערוץ חדש בזמן החלון הפעיל.
- [ ] חלון המדידה בן 7 הימים פעיל: לשמור offer/copy/campaign/UTM/primary KPI קפואים עד סיום החלון.
- [ ] בסוף 7 ימים: לבחור follow-up עסקי אחד בלבד לפי הנתונים.
- [ ] checkpoint רחב יותר סביב 10.10, ואז 24.10 אם עדיין אין sample מספיק.
- [x] PR #110 — clean PayPal Orders v2 Sandbox foundation — מוזג ל-`main`; Production נשאר כבוי עם `PAYMENTS_ENABLED=false`.
- [x] PR #76 הישן (superseded) נסגר ב-2.10.2026 ללא מיזוג.
- [x] `PAYMENTS_ENABLED=false` נשאר guardrail מחייב.
- [x] Gelato מוקפא במפורש בשלב הנוכחי; לא חלק מהניסוי ולא חלק מחזרת PayPal.

---

## מצב נוכחי

- Production payments נשארים כבויים: `PAYMENTS_ENABLED=false`.
- PayPal Orders API v2 מיושר ברמת תשתית/אבטחה הרבה יותר מבעבר, אבל עדיין לא "סגור לפרודקשן":
  - PR #110 מוזג ל-`main` כבסיס Orders v2 המאובטח; PR #76 הישן superseded.
  - Digital Sandbox E2E עבר.
  - Buyer cancel path עבר.
  - Real Sandbox webhook E2E עבר.
  - Production checkout עדיין לא פעיל.
  - Print/Gelato Orders v2 עדיין לא הושלם.
- אין להשתמש ב-0 רכישות כראיה לכך שאין ביקוש, כי התשלומים כבויים בכוונה.
- Gelato הוא ספק fulfillment אפשרי, לא המודל העסקי עצמו.

---

## מה האנליטיקה כבר אומרת

הדוח האחרון השימושי לאחר שינויי UX מכסה 21–28.9.2026:

- 51 sessions
- 27 active users
- 134 page views
- engagement rate: 60.8%
- 53 `photo_view`
- 4 `purchase_intent`
- 1 `add_size`
- 1 `print_intent`
- 2 `photo_contact_click`
- 46/51 sessions הגיעו מ-Direct
- Organic Social תרם 3 sessions בלבד
- `/free-guide/` כבר הופיע בין העמודים הנצפים ביותר
- 0 verified purchases — צפוי, כי התשלומים כבויים

### מסקנות עבודה ראשוניות

1. יש עניין בתמונות עצמן.
2. יש סימני כוונת רכישה, אבל המדגם קטן מדי כדי להכתיר הדפסות כמודל העיקרי.
3. צוואר בקבוק גדול כרגע הוא acquisition: האתר נשען מאוד על Direct.
4. lead capture, newsletter וקישורים ישירים לתמונות חשובים גם לפני פתיחת commerce.
5. צריך לבדוק ביקוש להדפסות, לא להניח שהוא קיים.
6. החלטת מודל עסקי צריכה להיבדק שוב סביב checkpoint של 14 יום (~10.10) ועדיף 28 יום (~24.10).

---

# מודלים עסקיים לבדיקה

## A. Fine-art prints

### היפותזה
מבקר שמתאהב בתמונה מסוימת עשוי לשלם על מוצר פיזי אם ההצעה מרגישה פרימיום ומאוצרת, לא כמו קטלוג הדפסה גנרי.

### וריאציות
- open edition
- limited numbered editions
- signed / certificate of authenticity
- monthly collection של 3–5 תמונות
- pre-order drop במקום חנות תמיד-פתוחה
- tier פרימיום ממוסגר בהמשך

### KPI
- `print_intent / photo_view`
- בחירת סוג מוצר
- בחירת גודל
- checkout start
- completed purchase
- gross margin per SKU
- refunds/cancellations
- delivery/support incidents

### Gelato
לא להעמיק אינטגרציה לפני שבודקים:
- quality
- margin
- packaging
- delivery reliability
- geographic coverage
- support/cancellation
- API reliability

---

## B. Digital downloads / licensing

### היפותזה
מוצר דיגיטלי עשוי להמיר טוב יותר בגלל שאין משלוח, עלויות fulfillment נמוכות יותר ו-margin גבוה.

### מוצרים
- personal-use download
- high-resolution print-at-home
- social/web commercial license
- editorial license
- small-business / office license

### KPI
- digital purchase intent
- size/license selection
- completed purchase
- refund/support rate
- revenue per visitor
- repeat buyer rate

### TODO
- [ ] להפריד "גודל קובץ" מ-"סוג רישיון".
- [ ] לנסח Personal / Commercial policy.
- [ ] להגדיר deliverables ברורים לכל tier.
- [ ] לבדוק האם המחירים הנוכחיים תואמים לערך הנתפס.

---

## C. Curated drops / pre-orders

### היפותזה
קולקציה קטנה ומוגבלת בזמן עשויה לעבוד טוב יותר מחנות של אלפי תמונות.

### ניסוי
- 3–5 תמונות בלבד
- סיפור קצר לכל תמונה
- deadline ברור
- pre-order / reservation
- CTA אחד
- בלי לייצר מלאי מראש

### KPI
- collection landing views
- email signups
- reservation intent
- conversion per image
- average order value

### יתרון
אפשר לבדוק ביקוש לפני התחייבות עמוקה ל-Gelato.

---

## D. B2B licensing / offices / hospitality

### היפותזה
עסקה בודדת מול משרד, קליניקה, מלון, מסעדה או מעצב פנים יכולה להיות שווה יותר מהרבה מכירות B2C קטנות.

### מוצרים
- סט תמונות לחלל
- license + print package
- digital display license
- customized Israel / nature / travel collections

### TODO
- [x] ליצור page/CTA ייעודי ל-"אמנות לחללים ועסקים" — `/business/`.
- [x] לחבר למסלול inquiry הקיים עם context קצר-חיים.
- [x] להכין 3 חבילות לדוגמה.
- [x] להוסיף `b2b_intent`, `b2b_package_select`, `b2b_contact_start` ו-attribution ל-`contact_form_success`.
- [ ] לבצע live verification לפני outreach.

---

## E. Education products

האתר כבר כולל /camera/, /learn/, locations ו-free guide.

### מוצרים אפשריים
- mini course
- paid PDF
- presets
- composition checklist
- field guide
- location pack / map
- critique / review session

### KPI
- camera content sessions
- free-guide conversion
- email subscriber growth
- content_link_click
- paid education interest

### TODO
- [ ] לבדוק איזה מדריכים מושכים הכי הרבה traffic.
- [ ] לזהות 3 נושאים עם engagement חזק.
- [ ] לבנות MVP דיגיטלי קטן לפני קורס גדול.

---

## F. Services / commissions

### אפשרויות
- photo critique
- private lesson
- photo walk
- lecture/workshop
- commissioned wall-art selection

### KPI
- contact intent
- qualified lead
- closed deal
- lead value

### TODO
- [ ] לבדוק האם יש מספיק ביקוש מפניות קיימות.
- [ ] לא להעמיס שירותים בדף הבית לפני שיש ראיה.

---

## G. Newsletter / collector club

### היפותזה
רשימת תפוצה איכותית יכולה להפוך לערוץ owned acquisition ולהקטין תלות ב-Direct/social algorithms.

### MVP
- monthly image story
- early access to drops
- collector-only offer
- behind-the-scenes
- optional paid tier רק לאחר שיש audience

### KPI
- `generate_lead / sessions`
- free-guide signup rate
- open/click rate
- return visits
- revenue attributed to email

---

# סדר ניסויים מומלץ

## Phase 1 — עכשיו, בלי לפתוח תשלומים

- [ ] לשמור `PAYMENTS_ENABLED=false`.
- [ ] להמשיך למדוד post-redesign baseline.
- [x] photo-strength pipeline הושלם דרך replacement PR #88; נשאר advisory בלבד וללא auto-ranking.
- [ ] לשפר mapping בין social post ל-photo_id.
- [ ] לבדוק free-guide → subscriber funnel.
- [ ] למדוד direct-to-photo traffic.
- [ ] להוסיף business-model events רק אם חסרים, בלי PII.
- [ ] לבחור 10–20 תמונות candidate למסלול print test על בסיס data + editorial review.

## Phase 2 — checkpoint 14 יום (~10.10.2026)

לבדוק:
- hero_gallery_click / sessions
- photo_view / sessions
- purchase_intent / photo_view
- print_intent / photo_view
- photo_contact_click
- contact_form_success
- generate_lead
- mobile vs desktop
- landing pages
- source/medium
- strongest photos/collections

החלטה:
- אם print intent מתחזק → להכין curated print/pre-order test.
- אם digital intent חזק יותר → להעדיף digital/licensing.
- אם contact/B2B חזק → לבנות B2B page/package.
- אם free-guide/education חזק → לפתח education funnel.
- אם acquisition נשאר חלש → לא להשקיע עדיין בעוד checkout; לעבוד על distribution/SEO/social/direct links.

## Phase 3 — checkpoint 28 יום (~24.10.2026)

- [ ] לבחור 1 primary monetization model.
- [ ] לבחור 1 secondary model.
- [ ] להקפיא 2–3 מודלים חלשים במקום לפתח הכול.
- [ ] להגדיר יעד revenue/lead ל-90 יום.
- [ ] לקבוע האם Gelato נשאר, מוחלף, או משמש רק ב-pre-order/limited collection.

---

# Gelato decision framework

Gelato נשאר מועמד אם:
- print intent קיים בפועל.
- margin נטו סביר אחרי production/shipping/PayPal/support.
- quality עומדת ברמת Fine Art.
- delivery אמין בשווקים החשובים.
- support/cancellation recoverable.
- API/webhook flow יציב.

Gelato לא צריך להיות priority אם:
- כמעט אין print intent.
- digital/license/lead funnels חזקים יותר.
- acquisition עדיין קטן מדי.
- margin נמוך מדי.
- המותג דורש מוצר פרימיום ש-Gelato לא מספק מספיק טוב.

---

# VS Code / Claude Code Skills — מדיניות בטוחה

## מה כבר קיים
- repo-local skill: `.claude/skills/add-camera-guide/SKILL.md`.

## המלצה
לא להתקין כרגע חבילת third-party skills/marketplace אקראית. עבור הפרויקט הזה עדיף skills מקומיים בתוך הריפו, כי הם:
- version-controlled
- ניתנים ל-review
- עוברים עם הפרויקט לכל מחשב
- לא דורשים הרשאות חיצוניות בפני עצמם
- קלים לביטול/שינוי

## Skills שכדאי ליצור בהמשך

### 1. paypal-sandbox-safety
מטרות:
- לוודא staging בלבד
- לוודא production kill switch
- לוודא no live credentials
- checklist לפני migration/E2E
- לעצור לפני destructive action / merge / enablement

### 2. d1-migration-guard
מטרות:
- verify target DB
- backup/bookmark first
- additive migration preference
- schema verification
- never run destructive SQL without explicit approval

### 3. business-model-review
מטרות:
- לקרוא GA reports + D1 funnel + photo-strength report
- להשוות מול business hypotheses
- להוציא weekly/monthly decision memo
- לא להמציא conclusions כש-sample קטן

### 4. safe-release-check
מטרות:
- git status
- changed-files scope
- tests
- security review
- production flags
- deploy/rollback checklist

## מה לא צריך להתקין
- security skill צד-שלישי רק כדי לבצע code security review — Claude Code כבר כולל `/security-review`.
- skill שמריץ shell/hooks אוטומטית בלי review.
- MCP/plugin שמקבל secrets, filesystem רחב או write access בלי צורך ברור.
- marketplace package שלא בדקנו את המקור ואת הקבצים שלו.

## כלל אבטחה
Skill שמכיל רק Markdown instructions הוא בסיכון נמוך יחסית. אם skill כולל scripts, hooks, MCP או commands:
1. לקרוא את כל הקוד לפני התקנה.
2. לבדוק permissions.
3. לא לאפשר secret exfiltration/network calls לא מוכרים.
4. לא לתת auto-approve ל-Bash/write/deploy.
5. להעדיף project-local על global.

---

# קבצים קשורים

- `handoff.md`
- `docs/analytics-driven-ux-plan-2026-09-26.md`
- `docs/pre-commerce-readiness-2026-10-01.md`
- `docs/paypal-sandbox-staging-2026-10-01.md`
- `docs/paypal-orders-v2-migration-2026-09-30.md`
- `data/ga_reports.json`
- `data/photo_strength_report.json` (PR #77 / advisory pipeline)
- `.claude/skills/add-camera-guide/SKILL.md`

---

## כלל עבודה

לא בונים feature מסחרי גדול רק כי הוא אפשרי טכנית. קודם:
**measure → hypothesis → smallest test → compare → decide → build.**


---

# Business Model Review #1 — 1.10.2026

## נתונים ששימשו

מקורות:
- `data/ga_reports.json` — דוח 21–28.9.2026.
- `docs/analytics-driven-ux-plan-2026-09-26.md`.
- `docs/pre-commerce-readiness-2026-10-01.md`.
- `data/photo_strength_report.json` מענף PR #77 — כרגע `waiting_for_mapped_data`, ולכן אין עדיין דירוג תמונות אמין.

### תמונת מצב מספרית
- 51 sessions
- 27 active users
- 134 page views
- 60.8% engagement rate
- 53 photo views
- 4 digital purchase intents
- 1 size selection
- 1 print intent
- 2 photo contact clicks
- 10 page views ל-`/free-guide/`
- 6 page views ל-`/learn/`
- 46/51 sessions מסווגים Direct
- 45 sessions מישראל
- 30 desktop / 22 mobile
- verified revenue = 0, כאשר payments disabled

## מה כן אפשר להסיק

### 1. יש product interest, אבל עדיין אין הוכחת willingness-to-pay
`purchase_intent=4` ו-`print_intent=1` מוכיחים שיש לפחות מעט משתמשים שחיפשו מסלול רכישה. זה מספיק כדי להצדיק ניסויים, לא מספיק כדי לבנות חנות פיזית מלאה.

### 2. הבעיה העסקית הראשונה היא לא fulfillment אלא acquisition + conversion
רוב התנועה היא Direct, ורק 3 sessions סווגו Organic Social. לפני השקעה עמוקה ב-Gelato צריך לדעת להביא יותר משתמשים מזוהים ולשמר אותם.

### 3. ל-free guide יש signal חיובי
10 page views בשבוע שבו היו 134 page views בסך הכול הופכים אותו לנכס שראוי לחבר למסלול lead capture מסודר.

### 4. content/education קיים, אבל אין עדיין מספיק signal למוצר לימודי בתשלום
`/learn/` קיבל 6 צפיות. זה מעניין, אבל לא מצדיק כרגע בניית קורס או membership.

### 5. photo-strength עדיין לא מוכן להחלטות merchandising
PR #77 מחזיר כרגע `waiting_for_mapped_data`; לכן אסור לבחור “best sellers” אוטומטית או לשנות סדר גלריה לפי score שעדיין לא קיים.

---

## סדר עדיפות עסקי ראשון

### Priority 1 — Owned audience / lead capture
זה אינו revenue model בפני עצמו, אבל הוא התשתית לכל המודלים האחרים.

למה ראשון:
- acquisition עדיין חלש ולא מזוהה.
- free guide כבר מקבל תנועה.
- payments עדיין כבויים.
- מאפשר לא לאבד מבקרים בתקופת ההמתנה.

### Priority 2 — Digital downloads + licensing
זה המוצר העסקי הראשון שכדאי להכין לניסוי אמיתי.

למה:
- כבר יש 4 `purchase_intent` לעומת 1 `print_intent`.
- אין fulfillment פיזי.
- margin גבוה יותר.
- PayPal Orders v2 digital Sandbox כבר עבר E2E.
- קל יותר לבדוק pricing ו-license tiers לפני שמוסיפים מורכבות תפעולית.

החלטה:
- לא לפתוח production עדיין.
- כן להכין product definition, licensing, pricing experiment ו-copy.

### Priority 3 — Curated print drop / pre-order
לא לבנות עדיין “חנות Gelato מלאה”.

ניסוי מומלץ:
- 3–5 תמונות.
- edition / collection מוגדרת.
- intent או reservation לפני production.
- בדיקת price sensitivity.
- רק אם יש signal: להשלים Gelato Print Orders v2.

### Priority 4 — B2B outbound test
לא צריך לבנות מערכת חדשה כדי לבדוק את ההיפותזה.

MVP:
- דף/one-pager פשוט או PDF/landing בעתיד.
- 10–20 פניות ממוקדות למעצבי פנים / קליניקות / משרדים / hospitality.
- למדוד replies ו-qualified leads.

### Hold — education paid product
להמשיך למדוד את התוכן הקיים; לא לבנות קורס עדיין.

---

# Sprint 1 — לפני checkpoint של 14 יום

## A. Lead funnel audit
- [x] להגדיר `generate_lead` רק ל-marketing lead אמיתי; guide delivery נמדד בנפרד.
- [ ] למדוד `free_guide_view -> generate_lead`.
- [ ] לבדוק כמה subscribers חדשים נוספו מאז 26.9 ללא חשיפת PII.
- [x] להגדיר UTM standard + Admin UTM builder; live discipline מתחיל עם הניסוי.
- [x] attribution לפי source הוגדר לכל מקורות ההרשמה הפעילים.

## B. Digital product definition
- [x] MVP דיגיטלי הוגדר כ-Personal use עם small/medium/large; Commercial נשאר inquiry/quote.
- [ ] להגדיר מה מקבלים בכל tier.
- [ ] להגדיר מחיר test, לא מחיר “סופי”.
- [x] נוסף עמוד `/licensing/` דו-לשוני.
- [ ] לבדוק legal copy מול התנאים הקיימים.
- [ ] לא לשנות `PAYMENTS_ENABLED`.

## C. Print demand validation
- [ ] לא להשלים עדיין full Gelato checkout.
- [ ] להגדיר 3–5 candidate prints.
- [ ] לחכות ל-photo-strength data או לבצע editorial shortlist ידני + לתעד שהוא ידני.
- [ ] לתכנן event ל-`print_reservation_intent` או waitlist, בלי חיוב.
- [ ] לא לבחור supplier סופי לפני margin/quality test.

## D. Acquisition
- [ ] כל פוסט social חדש יוביל ל-photo/collection/free-guide URL ספציפי עם UTM.
- [ ] לא להפנות כברירת מחדל לדף הבית.
- [ ] למדוד sessions לפי campaign.
- [ ] לבדוק אם Direct יורד כש-attribution משתפר.

---

## Decision rules ל-10.10.2026

לא להחליט לפי מספר מוחלט בודד. לבדוק מגמה + denominator.

### Digital
אם `purchase_intent / photo_view` נשאר משמעותית גבוה מ-`print_intent / photo_view` ויש יותר מקרים אמיתיים לאורך התקופה:
→ להמשיך להכנת digital/licensing launch.

### Print
אם `print_intent` גדל ויש repeat interest בכמה תמונות:
→ לבצע curated print reservation test, ורק אחריו להעמיק Gelato.

### Lead
אם free-guide signup rate טוב:
→ newsletter הופך לערוץ owned מרכזי ומקבל השקעה לפני paid commerce.

### Acquisition
אם Direct עדיין >70% גם אחרי UTM discipline:
→ priority עובר ל-distribution/SEO/social deep links לפני פיתוח commerce נוסף.

---

## מה לא עושים בספרינט הזה

- לא מפעילים production payments.
- לא ממזגים אוטומטית PR #76.
- לא בונים full Gelato store.
- לא בונים cart מורכב.
- לא בונים paid course.
- לא משנים את סדר הגלריה לפי photo-strength לפני שיש mapped data.
- לא מוסיפים הרבה CTAs מתחרים לדף הבית.


---

# Business KPI Scorecard v1

מטרת ה-scorecard היא להכריע בין מודלים עסקיים בלי לתת לנתון יחיד או למדגם קטן להוביל את ההחלטה.

## Acquisition

| KPI | נוסחה / מקור | למה חשוב |
|---|---|---|
| Identified traffic share | sessions עם source/medium מזוהה / sessions | בודק אם אנחנו עדיין "עיוורים" בגלל Direct |
| Organic Social share | organic social sessions / sessions | מודד אם תוכן חברתי מביא קהל אמיתי |
| Organic Search share | organic search sessions / sessions | מודד בסיס SEO ולא רק שיתופים |
| Deep-link share | sessions שנוחתים על photo/content/free-guide ולא רק home / sessions | בודק איכות distribution |
| UTM coverage | קמפיינים עם UTM / קמפיינים ששיתפנו | תנאי למדידה אמינה |

## Audience / Lead

| KPI | נוסחה | פירוש |
|---|---|---|
| Guide request rate | guide_request_success / free-guide sessions | כמה מבקרים באמת מבקשים את המדריך |
| Lead rate | generate_lead / sessions | כמה מהתנועה הופכת לקהל שאפשר לחזור אליו |
| Marketing opt-in rate | marketing opt-in / new subscribers | איכות lead מבחינת owned audience |
| Source contribution | new subscribers לפי source | איזה placement מייצר volume |
| Source quality | marketing opt-in לפי source / new subscribers לפי source | איזה placement מייצר audience איכותי |
| Repeat/upgrade rate | marketing_upgraded / existing successful submissions | האם נכסים חינמיים משדרגים קשר קיים |

### כלל פרשנות
- `guide_request_success` אינו שווה ל-`generate_lead`.
- בקשת PDF בלי marketing consent היא הצלחת lead magnet, אבל לא הרשמה שיווקית.
- `generate_lead` צריך לשקף רק subscriber חדש או upgrade אמיתי להסכמה.

## Digital commerce

| KPI | נוסחה |
|---|---|
| Digital intent rate | purchase_intent / photo_view |
| Product-selection rate | add_size / purchase_intent |
| Checkout completion | verified digital purchases / checkout starts — רק כשהתשלומים יופעלו |
| Revenue per qualified visit | verified digital revenue / photo-detail or product sessions |
| License mix | purchases לפי Personal / Commercial tier |

## Print commerce

| KPI | נוסחה |
|---|---|
| Print intent rate | print_intent / photo_view |
| Print selection rate | print_type_selected / print_intent |
| Print checkout rate | print_checkout / print_type_selected |
| Reservation rate | print_reservation_intent / curated collection sessions |
| Gross margin | sell price - production - shipping - fees - support/refund allowance |
| Supplier failure rate | failed/cancelled/delayed orders / orders |

## B2B

| KPI | מדידה |
|---|---|
| B2B landing interest | b2b_intent / B2B page sessions |
| Qualified lead rate | qualified B2B inquiries / inquiries |
| Reply rate | replies / targeted outreach |
| Proposal rate | proposals / qualified leads |
| Close rate | won deals / proposals |
| Average deal value | revenue / won B2B deals |

## Education

| KPI | מדידה |
|---|---|
| Content engagement | engaged sessions בעמודי camera/learn |
| Free-guide assist | sessions שקראו תוכן ואז הגיעו ל-free-guide |
| Education intent | click/interest event למוצר לימודי עתידי |
| Email-assisted return | חוזרים דרך newsletter לתוכן לימודי |

---

# Guardrails נגד החלטות מוקדמות

לא להכריז על "ערוץ מנצח" רק כי יש לו 1–5 המרות.

לפני השוואת conversion בין מקורות:
- להמתין לפחות 14 יום מהמדידה התקינה.
- לדרוש denominator ברור.
- עדיף לפחות 20 successful submissions לכל source לפני השוואה כמותית; מתחת לזה לסמן directional בלבד.
- אם אין מספיק volume גם אחרי 28 יום — ההחלטה היא קודם להגדיל acquisition, לא לבצע אופטימיזציה זעירה של conversion.
- לא להשתמש ב-0 purchases כל עוד `PAYMENTS_ENABLED=false`.
- לא להסיק מסקנות על Gelato מ-`print_intent` בלבד; יש להוסיף margin + quality + delivery test.

---

# Decision table — checkpoint 14 יום

## אם free-guide מייצר הרבה guide requests אבל מעט marketing opt-in
פעולה:
- לא להסיר את המדריך.
- לשפר את הערך/נוסח של opt-in השיווקי.
- לבדוק follow-up לא שיווקי סביב delivery בלבד.
- לא לסמן את ה-lead magnet ככישלון.

## אם homepage newsletter מייצר opt-in גבוה יותר מה-free-guide
פעולה:
- להשאיר newsletter CTA ברור.
- לבחון האם ה-free guide צריך לשמש acquisition ולא subscription.
- להשוות quality לאורך זמן, לא רק signup count.

## אם popup מייצר מעט leads או opt-in נמוך
פעולה:
- לשקול להקטין/להסיר popup כדי לא לפגוע UX.
- לא לבצע זאת לפני denominator מספיק.

## אם subpage strip עובד טוב
פעולה:
- להרחיב placement בסוף תוכן איכותי.
- לחבר topic/context ל-CTA במקום נוסח כללי.

## אם newsletter_issue מייצר leads
פעולה:
- להפוך כל גיליון גם לנכס acquisition ציבורי.
- למדוד שיתוף → issue view → generate_lead.

---

# Decision table — מודל הכנסה

### Signal חזק יותר לדיגיטל
אם לאורך תקופה מספקת:
- `purchase_intent / photo_view` גבוה מ-`print_intent / photo_view`
- ויש המשך ל-`add_size`
→ להכין Digital/License MVP ראשון.

### Signal חזק יותר להדפס
אם:
- `print_intent` גדל
- יש interest חוזר במספר מצומצם של תמונות
- curated reservation test מקבל תגובה
→ להשלים Print Orders v2 + supplier validation.

### Signal חזק יותר ל-B2B
אם:
- contact intent / direct inquiries גדלים
- outreach test מקבל replies/qualified leads
→ להשקיע בדף B2B וחבילות, לפני storefront מורכב.

### Signal חזק יותר ל-Education
אם:
- camera/learn traffic גדל
- free-guide assist חזק
- newsletter clicks חוזרים לתוכן לימודי
→ לבנות paid micro-product לפני קורס גדול.

---

# מה צריך להיות בדוח העסקי השבועי

1. Acquisition לפי source/medium.
2. Landing pages.
3. `guide_request_success` ו-`generate_lead`.
4. D1 aggregate: new subscribers + marketing opt-in לפי source.
5. Digital intent funnel.
6. Print intent funnel.
7. Contact/B2B signals.
8. verified revenue בלבד, בנפרד מאירועי GA.
9. הערת sample size מפורשת.
10. החלטה אחת בלבד לשבוע הבא — לא רשימת שינויים גדולה.



---

# Acquisition Sprint — 1.10.2026

מסמך עבודה: `docs/acquisition-playbook-2026-10-01.md`

## הושלם
- [x] הוגדר UTM standard קבוע ל-source / medium / campaign / content.
- [x] הוגדר כלל deep-link: לא שולחים homepage כשיש יעד מדויק יותר.
- [x] הוגדר ניסוי attribution ראשון ל-7 ימים.
- [x] הוגדרו ניסויי follow-up ל-free guide, licensing ו-B2B.
- [x] הדוח השבועי ב-PR #79 הורחב ל-source / medium / campaign.
- [x] הדוח השבועי מכיר גם אירועי licensing ו-B2B החדשים.

## מצב נוכחי
- [x] PR #79 מוזג לאחר QA/CI.
- [x] UTM builder מוזג דרך PR #83.
- [x] Digital Licensing מוזג דרך PR #84.
- [x] B2B מוזג דרך PR #85.
- [ ] לבצע live verification של העמודים/אירועים לאחר deploy.
- [ ] להתחיל 7 ימים של UTM discipline רק לאחר live verification.
- [ ] בסוף 7 ימים לבדוק האם Direct share יורד והאם campaign מזוהה מביא פעולה עסקית.

## כלל
לא מתחילים paid ads בשלב הזה. קודם מוכיחים attribution ו-organic distribution.


---

# Acquisition Experiment 01 — prepared

מסמך: `docs/acquisition-experiment-01-2026-10-01.md`

## שלושת המסלולים הראשונים
- [x] Free Guide — Instagram/social.
- [x] Personal Digital Licensing — Threads/social.
- [x] B2B Wall Art — targeted LinkedIn/WhatsApp outreach.
- [x] לכל מסלול הוגדרו URL עם UTM, copy, KPI ראשי ומשני.
- [x] הוגדר חלון ניסוי של 7 ימים.
- [x] הוגדרו כללי פירוש כדי לא להסיק מסקנות שגויות בזמן שהתשלומים כבויים.

## Launch gates
- [x] מדידת PR #79 מוזגה ל-`main`.
- [x] Digital Licensing מוזג דרך PR #84.
- [x] B2B מוזג דרך PR #85.
- [x] UTM builder מוזג דרך PR #83.
- [x] live page/route smoke verification עבר. [ ] יש לאמת שהאירועים עצמם נקלטים ב-GA/weekly report לפני פתיחת חלון ה-7 ימים.

## כלל
במהלך 7 ימי הניסוי לא משנים pricing, hero, checkout או offer. בסוף בוחרים follow-up אחד בלבד.


## PayPal reactivation gate — 1.10.2026

### החלטה
- [x] לא להפעיל PayPal Production בזמן Acquisition Experiment 01.
- [x] Gelato מחוץ לתוכנית הנוכחית.
- [x] live smoke verification עבר עבור /licensing/, /business/, Admin UTM, thumbnail ו-/api/payments-status.
- [ ] להריץ 7 ימים מלאים של Acquisition Experiment 01 עם UTM נקי.
- [ ] checkpoint ראשון סביב 10.10.2026.

### מתי כן שוקלים חיבור PayPal מחדש
PayPal חוזר רק כמסלול **Digital-only canary**, ורק אם:
- /licensing/ קיבל לפחות 20 sessions איכותיים בחלון הניסוי; וגם
- יש לפחות 3 פעולות digital purchase intent אמיתיות, או intent rate של לפחות 10%; וגם
- attribution עובד ואירועי licensing נראים בדוח; וגם
- PR #76 נבנה מחדש מ-main הנוכחי ועובר Sandbox E2E/security מחדש.

### למה לא עכשיו
- אנחנו עדיין מודדים demand ולא רוצים לשנות funnel באמצע הניסוי.
- המדגם עדיין קטן.
- ה-flag הגלובלי PAYMENTS_ENABLED פותח גם legacy print flows ולכן אסור פשוט להפוך אותו ל-true.
- צריך digital-only flag נפרד לפני Production.

### לפני activation
- [ ] להוסיף DIGITAL_PAYPAL_ENABLED=false.
- [ ] להשאיר PAYMENTS_ENABLED=false ל-legacy/print.
- [ ] create → approve → capture → download ב-Sandbox.
- [ ] cancel path.
- [ ] webhook verify/dedup.
- [ ] price authority server-side.
- [ ] idempotency / duplicate capture protection.
- [ ] rollback/kill-switch test.
- [ ] deploy עם digital flag כבוי, verify fail-closed, ורק אז canary.

פירוט מלא: `docs/paypal-reactivation-gate-2026-10-01.md`.


## Flower curation pilot — Admin

- [x] לבחור `פרחים וצמחים` כפיילוט ראשון.
- [x] להפיק דוח metadata/review פרטני לכל 162 התמונות.
- [x] לסמן המלצות בתוך Admin ללא שינוי published.
- [x] להוסיף פילטרים ל-flagged / high priority / duplicate / technical.
- [x] להוסיף דוח פרטני לכל תמונה.
- [x] להוסיף שמירת final owner decision נפרדת מה-recommendation.
- [x] להוסיף פעולות ידניות KEEP / KEEP_SECONDARY / HIDE / DELETE / CHANGE_CATEGORY.
- [x] להוסיף export של דוח מלא עם published status ו-final owner decision.
- [x] להגן על HIDE/DELETE מפני דריסה או re-import בסריקת Google Drive היומית.
- [ ] לבצע visual review בפועל על המועמדות בעדיפות גבוהה.
- [ ] לאחר visual review: להחליט ידנית KEEP / HIDE / DELETE / RE-CATEGORY.
- [x] הפיילוט הוגדר כמוצלח והורחב לכל הפורטפוליו דרך PR #105.
- [x] להוסיף Review Mode ל-29 התמונות בציון 0–89: progress, lowest-score-first, auto-next ו-✅ נבדק.
- [x] לתת ל-KEEP_SECONDARY משמעות ציבורית: להעביר לסוף הגלריה תוך שמירת הסדר הפנימי.

כלל: לא מסתירים ולא מוחקים אוטומטית על בסיס metadata בלבד.


## Gallery taxonomy rollout — 2.10.2026
- [x] לאחד את ניווט הגלריות ל-8 יעדים ראשיים.
- [x] לקבץ 18 קטגוריות מיקום תחת `מקומות בעולם`.
- [x] להעביר `שחור-לבן` ו-`צילומי לילה` לשורת Style נפרדת.
- [x] להשאיר את Google Drive כ-master archive ללא מחיקות/העברות אוטומטיות.
- [x] מנגנון הקיורציה הורחב לכל הפורטפוליו דרך PR #105, תוך שמירת owner decisions.
- [ ] למדוד לאחר rollout האם click-through מגלריה לתמונה משתפר.


## Visual scoring rollout — all galleries
- [x] owner decisions נשמרות ומוגנות גם אחרי relogin; PR #127 הקשיח טעינה מחדש.
- [ ] לבצע visual review אמיתי לכל שאר התמונות: חדות, קומפוזיציה, אור/צבע.
- [x] שדות visual שלא נבדקו מוצגים כ-`טרם נבדק` (PR #104; מאומת גם ב-main הנוכחי).
- [ ] לחשב score משוקלל מלא רק אחרי השלמת visual components.
- [x] תור Review משתמש ב-`owner_review_required` ומציג `≤85 / בעיה` באדמין.
- [x] תמונות מעל 85 מוגדרות `auto_clear_above_85` ואינן נכנסות לתור Review.
- [ ] low-resolution מתחת לסף המאושר יעבור ל-HIDE אוטומטי בלבד, ללא DELETE וללא שינוי ב-Drive.
- [x] Review Mode עובד מול `portfolio-curation-scores.json` לכל הפורטפוליו, לא רק פרחים.
