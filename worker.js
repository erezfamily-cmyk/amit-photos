import { handlePayPalCreateOrder, handlePayPalCaptureOrder, handlePayPalSandboxStatus, handlePayPalWebhook, handlePayPalCheckoutReturn, handlePayPalSandboxCleanup } from './paypal-orders.js';
// Cloudflare Worker — amit-photos
// מטפל בנתיבי API ומגיש static assets

const GA_SNIPPET = `<script async src="https://www.googletagmanager.com/gtag/js?id=G-XM6T3E8QWN&l=dataLayer"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-XM6T3E8QWN',{send_page_view:true});</script>`;

const ALLOWED_ORIGINS = ['https://amitphotos.com', 'https://www.amitphotos.com'];
const ADMIN_VERSION = '20260613';
const SESSION_TTL_HOURS = 8;
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,PATCH,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-Session-Token,Idempotency-Key',
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
  };
}

function jsonRes(data, status = 200, request = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: request ? corsHeaders(request) : { 'Content-Type': 'application/json' }
  });
}
function unauth(request) { return jsonRes({ error: 'לא מורשה' }, 401, request); }

// ===== PAYMENTS KILL SWITCH =====
// Temporary lockdown while migrating PayPal to Orders API v2. Fail-closed: missing/unrecognized
// values are treated as disabled, so a misconfigured or unset var never accidentally re-enables
// payments. Toggle via the PAYMENTS_ENABLED var in wrangler.toml (or the dashboard).
function paymentsEnabled(env) {
  return env.PAYMENTS_ENABLED === 'true';
}
function paymentsDisabledResponse(request) {
  return jsonRes({
    error: 'PAYMENTS_TEMPORARILY_DISABLED',
    message: {
      he: 'אפשרות הרכישה נמצאת בשדרוג אבטחה ותחזור בקרוב',
      en: 'Purchasing is temporarily unavailable while we upgrade payment security.',
    },
  }, 503, request);
}
async function handlePaymentsStatus(request, env) {
  return jsonRes({ enabled: paymentsEnabled(env) }, 200, request);
}
export {
  paymentsEnabled,
  paymentsDisabledResponse,
  handlePaymentsStatus,
  handlePayPalCreateOrder,
  handlePayPalCaptureOrder,
  handlePayPalSandboxStatus,
  handlePayPalWebhook,
  handlePayPalSandboxCleanup,
  handleVerifyPayment,
  handlePrintOrderComplete,
  handlePrintWebhook,
  handleDownload,
  handlePrintUploadCrop,
  servePhoto,
  handleLocationsSuggest,
  handleTrackEvent,
  handlePinterestAuth,
  handlePinterestCallback,
};

const SEC_HEADERS = {
  'X-Frame-Options': 'SAMEORIGIN',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': [
    "default-src 'self' https://amitphotos.com",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.googletagmanager.com https://www.google-analytics.com https://static.cloudflareinsights.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https: blob: https://www.google-analytics.com https://region1.google-analytics.com",
    "connect-src 'self' https://amitphotos.com https://analytics.google.com https://www.google-analytics.com https://region1.google-analytics.com https://www.googletagmanager.com https://cloudflareinsights.com https://api.open-meteo.com https://api.sunrise-sunset.org",
    "frame-src https://www.google.com https://www.paypal.com https://www.openstreetmap.org",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
  ].join('; '),
};

function htmlRes(html, status = 200, cacheControl = 'no-store') {
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html;charset=UTF-8', 'Cache-Control': cacheControl, ...SEC_HEADERS },
  });
}

function slugify(text) {
  const map = {
    'א':'a','ב':'b','ג':'g','ד':'d','ה':'h','ו':'v','ז':'z','ח':'ch','ט':'t',
    'י':'y','כ':'k','ך':'k','ל':'l','מ':'m','ם':'m','נ':'n','ן':'n','ס':'s',
    'ע':'a','פ':'p','ף':'p','צ':'tz','ץ':'tz','ק':'k','ר':'r','ש':'sh','ת':'t'
  };
  return text
    .split('').map(c => map[c] || c).join('')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function checkAuth(request, env) {
  // Session token — header (fetch requests) or cookie (page navigations)
  const token = request.headers.get('X-Session-Token')
    || (request.headers.get('Cookie') || '').match(/(?:^|;\s*)admin_session=([^;]+)/)?.[1];
  if (token) {
    const session = await env.DB.prepare(
      'SELECT token FROM sessions WHERE token=? AND expires_at > ?'
    ).bind(token, new Date().toISOString()).first();
    return !!session;
  }
  // Admin password (לסקריפטים אוטומטיים כמו מיגרציה)
  const pwd = request.headers.get('X-Admin-Password');
  if (pwd) {
    if (env.ADMIN_PASSWORD && pwd === env.ADMIN_PASSWORD) return true;
    // fallback: בדוק מול D1 (כשהסוד לא מסונכרן)
    try {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='admin_password'").first();
      if (row?.value && pwd === row.value) return true;
    } catch (_) {}
  }
  return false;
}

// ===== LOGIN =====
async function handleLogin(request, env) {
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = new Date();

  // בדוק brute force
  const attempt = await env.DB.prepare(
    'SELECT count, last_attempt FROM login_attempts WHERE ip=?'
  ).bind(ip).first();

  if (attempt) {
    const lastTime = new Date(attempt.last_attempt);
    const minutesPassed = (now - lastTime) / 1000 / 60;
    if (minutesPassed < LOCKOUT_MINUTES && attempt.count >= MAX_LOGIN_ATTEMPTS) {
      const remaining = Math.ceil(LOCKOUT_MINUTES - minutesPassed);
      return jsonRes({ error: `נחסמת. נסה שוב בעוד ${remaining} דקות.` }, 429, request);
    }
    if (minutesPassed >= LOCKOUT_MINUTES) {
      await env.DB.prepare('DELETE FROM login_attempts WHERE ip=?').bind(ip).run();
    }
  }

  const { password } = await request.json().catch(() => ({}));
  // בדוק סיסמה — קודם D1 (איפוס), אחר כך env
  const storedPwd = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind('admin_password').first().catch(() => null);
  const correctPassword = storedPwd?.value || env.ADMIN_PASSWORD;
  if (!password || password !== correctPassword) {
    // רשום כישלון
    await env.DB.prepare(
      `INSERT INTO login_attempts (ip, count, last_attempt) VALUES (?,1,?)
       ON CONFLICT(ip) DO UPDATE SET count=count+1, last_attempt=excluded.last_attempt`
    ).bind(ip, now.toISOString()).run();
    return jsonRes({ error: 'סיסמה שגויה' }, 401, request);
  }

  // הצלחה — נקה כישלונות, צור session
  await env.DB.prepare('DELETE FROM login_attempts WHERE ip=?').bind(ip).run();
  const token = crypto.randomUUID();
  const expires = new Date(now.getTime() + SESSION_TTL_HOURS * 3600 * 1000).toISOString();
  await env.DB.prepare(
    'INSERT INTO sessions (token, created_at, expires_at) VALUES (?,?,?)'
  ).bind(token, now.toISOString(), expires).run();

  // נקה sessions ישנים
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now.toISOString()).run();

  return jsonRes({ ok: true, token }, 200, request);
}

// ===== FORGOT PASSWORD — שלח מייל עם קישור =====
async function handleForgotPassword(request, env) {
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!env.RESEND_API_KEY) return jsonRes({ error: 'RESEND_API_KEY לא מוגדר' }, 500, request);

  // הגנת rate-limit — נקודת קצה פתוחה לציבור לחלוטין, בלי זה אפשר לספאם מיילים/API ללא הגבלה
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS reset_attempts (ip TEXT PRIMARY KEY, count INTEGER, last_attempt TEXT)'
  ).run().catch(() => {});
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = new Date();
  const attempt = await env.DB.prepare('SELECT count, last_attempt FROM reset_attempts WHERE ip=?').bind(ip).first();
  if (attempt) {
    const minutesPassed = (now - new Date(attempt.last_attempt)) / 1000 / 60;
    if (minutesPassed < LOCKOUT_MINUTES && attempt.count >= 3) {
      return jsonRes({ error: 'יותר מדי בקשות. נסה שוב מאוחר יותר.' }, 429, request);
    }
    if (minutesPassed >= LOCKOUT_MINUTES) {
      await env.DB.prepare('DELETE FROM reset_attempts WHERE ip=?').bind(ip).run();
    }
  }
  await env.DB.prepare(
    `INSERT INTO reset_attempts (ip, count, last_attempt) VALUES (?,1,?)
     ON CONFLICT(ip) DO UPDATE SET count=count+1, last_attempt=excluded.last_attempt`
  ).bind(ip, now.toISOString()).run();

  const token = crypto.randomUUID();
  const expires = new Date(Date.now() + 30 * 60 * 1000).toISOString(); // 30 דקות
  await env.DB.prepare(
    `INSERT INTO reset_tokens (token, expires_at) VALUES (?,?)
     ON CONFLICT(token) DO UPDATE SET expires_at=excluded.expires_at`
  ).bind(token, expires).run();
  // נקה טוקנים ישנים
  await env.DB.prepare('DELETE FROM reset_tokens WHERE expires_at < ?').bind(new Date().toISOString()).run();

  const origin = new URL(request.url).origin;
  const resetUrl = `${origin}/admin.html?reset=${token}`;

  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: 'Amit Photos <onboarding@resend.dev>',
      to: ['erez.family@gmail.com'],
      subject: 'איפוס סיסמה — Amit Photos',
      html: `<div dir="rtl" style="font-family:Arial,sans-serif;max-width:480px;margin:auto">
        <h2 style="color:#c8a96e">Amit Photos — איפוס סיסמה</h2>
        <p>קיבלנו בקשה לאיפוס הסיסמה שלך.</p>
        <p>לחץ על הכפתור להגדרת סיסמה חדשה. הקישור תקף ל-30 דקות.</p>
        <a href="${resetUrl}" style="display:inline-block;margin:1.5rem 0;padding:.75rem 2rem;background:#c8a96e;color:#0a0a0a;text-decoration:none;border-radius:4px;font-weight:bold">אפס סיסמה</a>
        <p style="color:#888;font-size:.85rem">אם לא ביקשת איפוס, התעלם ממייל זה.</p>
      </div>`
    })
  });

  return jsonRes({ ok: true }, 200, request);
}

// ===== RESET PASSWORD — אימות טוקן + עדכון סיסמה =====
async function handleResetPassword(request, env) {
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  const { token, new_password } = await request.json().catch(() => ({}));
  if (!token || !new_password) return jsonRes({ error: 'פרטים חסרים' }, 400, request);
  if (new_password.length < 6) return jsonRes({ error: 'הסיסמה חייבת להכיל לפחות 6 תווים' }, 400, request);

  const row = await env.DB.prepare(
    'SELECT token FROM reset_tokens WHERE token=? AND expires_at > ?'
  ).bind(token, new Date().toISOString()).first().catch(() => null);
  if (!row) return jsonRes({ error: 'הקישור פג תוקף או אינו תקין' }, 401, request);

  await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('admin_password', ?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value`
  ).bind(new_password).run();
  await env.DB.prepare('DELETE FROM reset_tokens WHERE token=?').bind(token).run();
  await env.DB.prepare('DELETE FROM sessions').run();
  return jsonRes({ ok: true }, 200, request);
}

async function handleLogout(request, env) {
  const token = request.headers.get('X-Session-Token');
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(token).run();
  return jsonRes({ ok: true }, 200, request);
}

// ===== FREE GUIDE LANDING PAGE =====
async function handleFreeGuide(request, env) {
  const photo = await env.DB.prepare(
    `SELECT id, r2_key, title FROM photos WHERE published=1 AND r2_key IS NOT NULL AND r2_key != '' ORDER BY RANDOM() LIMIT 1`
  ).first();
  const photoUrl = photo?.r2_key ? `https://amitphotos.com/photos/${photo.r2_key}` : '';
  const photoTitle = (photo?.title || '').replace(/"/g, '&quot;');

  // רק ?lang=en נקבע בצד השרת (כדי שהרינדור הראשוני יהיה נכון בלי הבהוב) — localStorage לא
  // נגיש בשרת, אז מבקר חוזר עם 'en' שמור אבל בלי ?lang= עדיין יקבל רינדור עברי ראשוני ו-JS
  // יתקן מיד אחרי טעינה (applyLang, אותו דפוס בדיוק כמו בדפי הגיליון/מדריכי המצלמה).
  const initialLang = new URL(request.url).searchParams.get('lang') === 'en' ? 'en' : 'he';
  const isEn = initialLang === 'en';

  const T = {
    he: {
      title: `50 טיפים לצילום טוב יותר — PDF חינם | Amit Photos`,
      desc: `50 טיפים לצילום שישפרו את התמונות שלך — PDF חינמי ב-15 עמ', ישיר למייל.`,
      ogTitle: `50 טיפים לצילום טוב יותר — PDF חינם`,
      ogDesc: `המדריך שהכנתי מהניסיון שלי והאהבה לצלם — 15 עמודים, ישיר למייל.`,
      ogLocale: 'he_IL', ogLocaleAlt: 'en_US',
      badge: 'מתנה חינמית',
      h1: '50 טיפים לצילום טוב יותר',
      sub: 'המדריך שהכנתי מהניסיון שלי והאהבה לצלם',
      pdfMeta: `PDF · 15 עמ' · ישיר למייל`,
      emailPlaceholder: 'כתובת המייל שלך',
      consentPrivacyHtml: 'קראתי ואני מאשר/ת את <a href="https://amitphotos.com/privacy/" target="_blank" rel="noopener">מדיניות הפרטיות</a>',
      consentMarketing: 'מעוניין/ת לקבל עדכונים ותוכן שיווקי במייל',
      submit: 'שלח לי את ה-PDF ←',
      sending: '...',
      legal: 'ה-PDF יישלח גם ללא הרשמה לדיוור. סימון תיבת העדכונים מצרף לניוזלטר; ניתן לבטל בכל עת.',
      back: '← חזור לאתר',
      langBtn: 'EN',
      successHtml: '✓ נשלח! בדוק את תיבת הדואר שלך (גם spam).',
      sentBtn: 'נשלח ✓',
      deliveryFallback: 'ההרשמה נשמרה, אבל שליחת המייל נכשלה. אפשר להוריד את ה-PDF ישירות כאן.',
      downloadNow: 'הורד את ה-PDF עכשיו',
      shareText: 'קיבלתי PDF חינמי עם 50 טיפים לצילום 📸 amitphotos.com/free-guide',
      shareBtn: 'שתף עם חבר צלם ב-WhatsApp',
      err: 'שגיאה. נסה שוב.',
      errNet: 'שגיאת רשת. נסה שוב.',
    },
    en: {
      title: `50 Tips for Better Photography — Free PDF | Amit Photos`,
      desc: `50 photography tips that will improve your photos — free 15-page PDF, straight to your inbox.`,
      ogTitle: `50 Tips for Better Photography — Free PDF`,
      ogDesc: `The guide I put together from my own experience and love of photography — 15 pages, straight to your inbox.`,
      ogLocale: 'en_US', ogLocaleAlt: 'he_IL',
      badge: 'Free Gift',
      h1: '50 Tips for Better Photography',
      sub: 'The guide I put together from my own experience and love of photography',
      pdfMeta: 'PDF · 15 pages · straight to your inbox',
      emailPlaceholder: 'Your email address',
      consentPrivacyHtml: 'I have read and agree to the <a href="https://amitphotos.com/privacy/" target="_blank" rel="noopener">privacy policy</a>',
      consentMarketing: 'I want to receive updates and marketing content by email',
      submit: 'Send me the PDF →',
      sending: '...',
      legal: 'The PDF is sent even without marketing signup. Selecting the updates box subscribes you to the newsletter; unsubscribe anytime.',
      back: '→ Back to site',
      langBtn: 'HE',
      successHtml: '✓ Sent! Check your inbox (including spam).',
      sentBtn: 'Sent ✓',
      deliveryFallback: 'Your signup was saved, but the email could not be delivered. You can download the PDF directly here.',
      downloadNow: 'Download the PDF now',
      shareText: 'I just got a free PDF with 50 photography tips 📸 amitphotos.com/free-guide',
      shareBtn: 'Share with a photographer friend on WhatsApp',
      err: 'Error. Please try again.',
      errNet: 'Network error. Please try again.',
    },
  };
  const t = T[initialLang];
  const dir = isEn ? 'ltr' : 'rtl';

  const html = `<!DOCTYPE html>
<html lang="${initialLang}" dir="${dir}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t.title}</title>
<meta name="description" content="${t.desc}">
<meta property="og:title" content="${t.ogTitle}">
<meta property="og:description" content="${t.ogDesc}">
<meta property="og:type" content="website">
<meta property="og:url" content="https://amitphotos.com/free-guide/">
<meta property="og:locale" content="${t.ogLocale}">
<meta property="og:locale:alternate" content="${t.ogLocaleAlt}">${photoUrl ? `\n<meta property="og:image" content="${photoUrl}">\n<meta property="og:image:alt" content="${isEn ? '50 photography tips — Amit Erez' : '50 טיפים לצילום — עמית ארז'}">` : ''}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${t.ogTitle}">
<meta name="twitter:description" content="${t.ogDesc}">${photoUrl ? `\n<meta name="twitter:image" content="${photoUrl}">` : ''}
${GA_SNIPPET}
<script src="/assets/js/analytics.js?v=f571a0c4"></script>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Heebo',sans-serif;background:#111;color:#f0ede8;min-height:100vh;display:flex;align-items:center;justify-content:center}
.wrap{display:flex;max-width:860px;width:100%;min-height:100vh}
.left{flex:1;background:${photoUrl ? `url('${photoUrl}') center/cover no-repeat` : 'linear-gradient(135deg,#1a1a2e,#0f3460)'};min-height:300px;position:relative}
.lang-toggle{position:absolute;top:1rem;inset-inline-end:1rem;width:auto;background:rgba(0,0,0,.5);color:#f0ede8;border:1px solid rgba(255,255,255,.3);border-radius:4px;padding:.3rem .7rem;font-size:.75rem;font-weight:700;cursor:pointer;font-family:'Heebo',sans-serif}
.lang-toggle:hover{background:rgba(0,0,0,.7)}
.right{flex:1;padding:3rem 2.5rem;display:flex;flex-direction:column;justify-content:center}
.badge{font-size:.7rem;letter-spacing:.15em;color:#c8a96e;text-transform:uppercase;margin-bottom:.6rem}
h1{font-size:1.9rem;line-height:1.25;margin-bottom:.5rem;color:#f0ede8}
.sub{font-size:.95rem;color:#aaa;margin-bottom:.4rem}
.pdf-meta{font-size:.75rem;color:#888;margin-bottom:1.8rem}
input[type=email]{width:100%;padding:.75rem 1rem;background:#1e1e1e;border:1px solid #444;border-radius:4px;color:#f0ede8;font-size:1rem;margin-bottom:.75rem}
input[type=email]::placeholder{color:#666}
button{width:100%;padding:.8rem 1rem;background:#c8a96e;color:#111;border:none;border-radius:4px;font-size:1rem;font-weight:700;cursor:pointer}
button:hover{background:#d4b87a}
.fg-consent{display:flex;align-items:flex-start;gap:.4rem;font-size:.72rem;color:#999;margin-bottom:.5rem;cursor:pointer}
.fg-consent input{margin-top:.15rem;flex-shrink:0;cursor:pointer;width:auto}
.fg-consent a{color:#c8a96e}
.legal{font-size:.7rem;color:#f0ede8;font-weight:700;margin-top:.6rem;line-height:1.5}
.msg{margin-top:.75rem;min-height:1.2em;font-size:.9rem}
.msg.ok{color:#4caf7d}
.msg.err{color:#e05555}
.back{font-size:.75rem;color:#888;margin-top:1.5rem}
.back a{color:#888;text-decoration:none}
.back a:hover{color:#c8a96e}
@media(max-width:600px){.wrap{flex-direction:column}.left{min-height:220px}.right{padding:2rem 1.5rem}}
</style>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;700&display=swap" rel="stylesheet">
</head>
<body>
<main class="wrap">
  <div class="left" title="${photoTitle}">
    <button type="button" class="lang-toggle" id="fg-lang-btn" aria-label="Switch language / החלף שפה" onclick="toggleLang()">${t.langBtn}</button>
  </div>
  <div class="right">
    <div class="badge" data-he="${T.he.badge}" data-en="${T.en.badge}">${t.badge}</div>
    <h1 data-he="${T.he.h1}" data-en="${T.en.h1}">${t.h1}</h1>
    <p class="sub" data-he="${T.he.sub}" data-en="${T.en.sub}">${t.sub}</p>
    <p class="pdf-meta" data-he="${T.he.pdfMeta}" data-en="${T.en.pdfMeta}">${t.pdfMeta}</p>
    <form id="fg-form">
      <input type="email" id="fg-email" placeholder="${t.emailPlaceholder}" aria-label="${t.emailPlaceholder}" data-he-placeholder="${T.he.emailPlaceholder}" data-en-placeholder="${T.en.emailPlaceholder}" required autocomplete="email">
      <label class="fg-consent"><input type="checkbox" id="fg-consent-privacy" required> <span data-he-html="${escXml(T.he.consentPrivacyHtml)}" data-en-html="${escXml(T.en.consentPrivacyHtml)}">${t.consentPrivacyHtml}</span></label>
      <label class="fg-consent"><input type="checkbox" id="fg-consent-marketing"> <span data-he="${T.he.consentMarketing}" data-en="${T.en.consentMarketing}">${t.consentMarketing}</span></label>
      <button type="submit" id="fg-btn" data-he="${T.he.submit}" data-en="${T.en.submit}">${t.submit}</button>
      <p class="legal" data-he="${T.he.legal}" data-en="${T.en.legal}">${t.legal}</p>
      <p class="msg" id="fg-msg"></p>
    </form>
    <div class="back"><a href="https://amitphotos.com" data-he="${T.he.back}" data-en="${T.en.back}">${t.back}</a></div>
  </div>
</main>
<script>
var FG_T = ${JSON.stringify(T)};
function resolveInitialLang(){
  var qp = new URLSearchParams(location.search).get('lang');
  if (qp === 'en' || qp === 'he') { try { localStorage.setItem('lang', qp); } catch(e){} return qp; }
  try {
    var stored = localStorage.getItem('lang');
    return stored === 'en' || stored === 'he' ? stored : '${initialLang}';
  } catch(e) { return '${initialLang}'; }
}
var currentLang = resolveInitialLang();
function getLang(){ return currentLang; }
function applyLang(forceLang){
  var lang = forceLang || currentLang;
  currentLang = lang;
  if (forceLang) { try { localStorage.setItem('lang', forceLang); } catch(e){} }
  var isEn = lang === 'en';
  document.documentElement.lang = lang;
  document.documentElement.dir = isEn ? 'ltr' : 'rtl';
  document.title = FG_T[lang].title;
  document.querySelectorAll('[data-he]').forEach(function(el){ el.textContent = isEn ? el.dataset.en : el.dataset.he; });
  document.querySelectorAll('[data-he-html]').forEach(function(el){ el.innerHTML = isEn ? el.dataset.enHtml : el.dataset.heHtml; });
  document.querySelectorAll('[data-he-placeholder]').forEach(function(el){
    var ph = isEn ? el.dataset.enPlaceholder : el.dataset.hePlaceholder;
    el.placeholder = ph; el.setAttribute('aria-label', ph);
  });
  var langBtn = document.getElementById('fg-lang-btn');
  if (langBtn) langBtn.textContent = isEn ? 'HE' : 'EN';
}
function toggleLang(){ applyLang(currentLang === 'he' ? 'en' : 'he'); }
applyLang(currentLang);
window.addEventListener('storage', function(e){
  if (e.key === 'lang' && (e.newValue === 'he' || e.newValue === 'en')) applyLang(e.newValue);
});

document.getElementById('fg-form').addEventListener('submit', async function(e) {
  e.preventDefault();
  var lang = getLang();
  var t = FG_T[lang];
  const email = document.getElementById('fg-email').value.trim();
  const btn = document.getElementById('fg-btn');
  const msg = document.getElementById('fg-msg');
  btn.disabled = true;
  btn.textContent = t.sending;
  try {
    const r = await fetch('/api/subscribers?source=lead_magnet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email, lang: lang,
        consent_privacy: document.getElementById('fg-consent-privacy').checked,
        consent_marketing: document.getElementById('fg-consent-marketing').checked
      })
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok) {
      if (typeof window.trackUxEvent === 'function') {
        window.trackUxEvent('guide_request_success', { source: 'lead_magnet' });
        if (data.lead_created) {
          window.trackUxEvent('generate_lead', { source: 'lead_magnet' });
        }
      } else if (typeof gtag === 'function') {
        gtag('event', 'guide_request_success', { event_source: 'lead_magnet' });
        if (data.lead_created) {
          gtag('event', 'generate_lead', { event_source: 'lead_magnet' });
        }
      }
      if (data.email_sent === true) {
        msg.className = 'msg ok';
        msg.innerHTML = t.successHtml + '<br><a href="https://api.whatsapp.com/send?text=' + encodeURIComponent(t.shareText) + '" target="_blank" rel="noopener" style="display:inline-block;margin-top:.6rem;background:#25D366;color:#fff;padding:.4rem 1rem;border-radius:4px;text-decoration:none;font-size:.85rem">' + t.shareBtn + '</a>';
        document.getElementById('fg-email').value = '';
        btn.textContent = t.sentBtn;
      } else {
        var downloadUrl = data.download_url || (lang === 'en'
          ? 'https://amitphotos.com/50tips-eng.pdf'
          : 'https://amitphotos.com/50tips-heb.pdf');
        msg.className = 'msg err';
        msg.innerHTML = t.deliveryFallback + '<br><a href="' + downloadUrl + '" style="display:inline-block;margin-top:.6rem;color:#c8a96e;font-weight:700">' + t.downloadNow + '</a>';
        btn.disabled = false;
        btn.textContent = t.submit;
      }
    } else {
      msg.className = 'msg err';
      msg.textContent = t.err;
      btn.disabled = false;
      btn.textContent = t.submit;
    }
  } catch {
    msg.className = 'msg err';
    msg.textContent = t.errNet;
    btn.disabled = false;
    btn.textContent = t.submit;
  }
});
</script>
</body>
</html>`;

  return htmlRes(html);
}
export { handleFreeGuide };

// ===== SUBSCRIBERS =====
// מקורות הרשמה מוכרים בלבד — כל source אחר נדחה. "מדריך" (GUIDE) = הסכמה שיווקית אופציונלית,
// המדריך/PDF נמסר בכל מקרה. "ניוזלטר" (NEWSLETTER) = ההרשמה עצמה היא בקשת דיוור, שתיהן חובה.
const GUIDE_SOURCES = ['popup', 'lead_magnet', 'subpage_strip'];
const NEWSLETTER_SOURCES = ['homepage_section', 'newsletter_issue'];
const KNOWN_SUBSCRIBER_SOURCES = [...GUIDE_SOURCES, ...NEWSLETTER_SOURCES];
// גרסת נוסח ההסכמה/מדיניות הפרטיות בתוקף — לעדכן ידנית בכל שינוי מהותי בניסוח הצ'קבוקס או במדיניות.
const CONSENT_POLICY_VERSION = '2026-09-25';

function buildSubscriberConfirmationEmail({ source, isEn, safeName, pdfUrl, subscriberId, marketingConsentGiven }) {
  const unsubscribeUrl = `https://amitphotos.com/api/unsubscribe?token=${subscriberId}`;
  const unsubscribe = isEn
    ? `<p style="color:#888;font-size:.8rem">Unsubscribe: <a href="${unsubscribeUrl}" style="color:#888">click here</a></p>`
    : `<p style="color:#888;font-size:.8rem">לביטול הרשמה: <a href="${unsubscribeUrl}" style="color:#888">לחץ כאן</a></p>`;

  if (GUIDE_SOURCES.includes(source)) {
    const marketingNote = marketingConsentGiven
      ? (isEn
        ? `<p style="color:#aaa;font-size:.9rem">You'll also receive my monthly newsletter — new photos, shooting locations and guides.</p>`
        : `<p style="color:#aaa;font-size:.9rem">בנוסף, תקבל את הניוזלטר החודשי שלי — תמונות חדשות, מקומות צילום ומדריכים.</p>`)
      : (isEn
        ? `<p style="color:#aaa;font-size:.9rem">The guide was sent without changing your marketing email preferences.</p>`
        : `<p style="color:#aaa;font-size:.9rem">המדריך נשלח בלי לשנות את העדפות הדיוור השיווקי שלך.</p>`);
    return {
      subject: isEn ? 'Your PDF — 50 Photography Tips' : 'הנה ה-PDF שלך — 50 טיפים לצילום',
      html: isEn
        ? `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:2rem;background:#111;color:#f0ede8">
            <h2 style="color:#c8a96e;font-family:sans-serif;margin-bottom:.5rem">AMIT PHOTOS</h2>
            <h3 style="margin-top:0">50 Photography Tips — Your PDF is ready!</h3>
            <p style="color:#ccc">Hello${safeName ? ' ' + safeName : ''},</p>
            <p style="color:#ccc">Thank you! Here is your download link:</p>
            <div style="text-align:center;margin:1.5rem 0">
              <a href="${pdfUrl}" style="background:#c8a96e;color:#111;padding:.8rem 2rem;border-radius:4px;text-decoration:none;font-weight:700;font-size:1rem">Download PDF →</a>
            </div>
            ${marketingNote}
            <hr style="margin-top:2rem;border-color:#333">
            ${marketingConsentGiven ? unsubscribe : ''}
          </div>`
        : `<div dir="rtl" style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:2rem;background:#111;color:#f0ede8">
            <h2 style="color:#c8a96e;font-family:sans-serif;margin-bottom:.5rem">AMIT PHOTOS</h2>
            <h3 style="margin-top:0">50 טיפים לצילום טוב יותר — הPDF שלך מוכן!</h3>
            <p style="color:#ccc">שלום${safeName ? ' ' + safeName : ''},</p>
            <p style="color:#ccc">תודה! הנה הקישור להורדה:</p>
            <div style="text-align:center;margin:1.5rem 0">
              <a href="${pdfUrl}" style="background:#c8a96e;color:#111;padding:.8rem 2rem;border-radius:4px;text-decoration:none;font-weight:700;font-size:1rem">הורד את ה-PDF ←</a>
            </div>
            ${marketingNote}
            <hr style="margin-top:2rem;border-color:#333">
            ${marketingConsentGiven ? unsubscribe : ''}
          </div>`,
    };
  }

  return {
    subject: isEn ? 'Welcome to Amit Photos newsletter!' : 'ברוך הבא לניוזלטר של עמית פוטוס!',
    html: isEn
      ? `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:2rem;color:#111">
          <h2 style="color:#c8a96e;font-family:sans-serif">AMIT PHOTOS</h2>
          <p>Hello${safeName ? ' ' + safeName : ''},</p>
          <p>Thank you for subscribing to the Amit Photos newsletter! 🎉</p>
          <p>You'll receive updates about new photos, exclusive deals and behind-the-scenes content — straight to your inbox.</p>
          <hr style="margin-top:2rem;border-color:#ddd">
          <p style="color:#999;font-size:.8rem">You received this email because you subscribed at <a href="https://amitphotos.com">amitphotos.com</a>.</p>
          ${unsubscribe}
        </div>`
      : `<div dir="rtl" style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:2rem;color:#111">
          <h2 style="color:#c8a96e;font-family:sans-serif">AMIT PHOTOS</h2>
          <p>שלום${safeName ? ' ' + safeName : ''},</p>
          <p>תודה שנרשמת לניוזלטר של עמית פוטוס! 🎉</p>
          <p>תקבל עדכונים על תמונות חדשות, מבצעים בלעדיים ותוכן מאחורי הקלעים — ישירות למייל.</p>
          <hr style="margin-top:2rem;border-color:#ddd">
          <p style="color:#999;font-size:.8rem">קיבלת מייל זה כי נרשמת לניוזלטר של <a href="https://amitphotos.com">amitphotos.com</a>.</p>
          ${unsubscribe}
        </div>`,
  };
}

async function sendSubscriberConfirmationEmail({ env, email, source, isEn, safeName, pdfUrl, subscriberId, marketingConsentGiven, context }) {
  if (!env.RESEND_API_KEY) {
    console.error(`Resend unavailable (${context}): RESEND_API_KEY is missing`);
    return { sent: false, attempted: false, error: 'missing_resend_api_key' };
  }

  const fromEmail = env.FROM_EMAIL || 'Amit Photos <contact@amitphotos.com>';
  const confirmation = buildSubscriberConfirmationEmail({
    source, isEn, safeName, pdfUrl, subscriberId, marketingConsentGiven,
  });

  try {
    const resendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: fromEmail, to: email, subject: confirmation.subject, html: confirmation.html }),
    });
    if (!resendRes.ok) {
      const detail = await resendRes.text().catch(() => '');
      console.error(`Resend rejected (${context}):`, resendRes.status, detail);
      return { sent: false, attempted: true, status: resendRes.status, error: 'resend_rejected' };
    }
    return { sent: true, attempted: true, status: resendRes.status };
  } catch (error) {
    console.error(`Resend network error (${context}):`, error);
    return { sent: false, attempted: true, error: 'resend_network_error' };
  }
}

async function handleSubscribers(request, env) {
  const method = request.method;

  // POST פתוח לציבור — הרשמה לניוזלטר מהאתר
  if (method === 'POST') {
    // migration idempotent
    await env.DB.prepare('ALTER TABLE subscribers ADD COLUMN source TEXT DEFAULT \'website\'').run().catch(() => {});
    await env.DB.prepare('ALTER TABLE subscribers ADD COLUMN lang TEXT DEFAULT \'he\'').run().catch(() => {});
    await env.DB.prepare('ALTER TABLE subscribers ADD COLUMN consent_given_at TEXT').run().catch(() => {});
    await env.DB.prepare('ALTER TABLE subscribers ADD COLUMN consent_marketing INTEGER DEFAULT NULL').run().catch(() => {});
    await env.DB.prepare('ALTER TABLE subscribers ADD COLUMN consent_marketing_at TEXT DEFAULT NULL').run().catch(() => {});
    await env.DB.prepare('ALTER TABLE subscribers ADD COLUMN consent_marketing_source TEXT DEFAULT NULL').run().catch(() => {});
    await env.DB.prepare('ALTER TABLE subscribers ADD COLUMN consent_policy_version TEXT DEFAULT NULL').run().catch(() => {});

    // לא קוראים שדות כמו consent_marketing_at/consent_policy_version/mode מהגוף בכלל — הזמן,
    // הגרסה והמקור נקבעים אך ורק בשרת, אף פעם לא סומכים על מה שהלקוח שולח.
    const { name, email, notes, lang, consent_privacy, consent_marketing } = await request.json().catch(() => ({}));
    if (!email) return jsonRes({ error: 'מייל חסר' }, 400, request);
    if (typeof email !== 'string' || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
      return jsonRes({ error: 'מייל לא תקין' }, 400, request);
    if (name && (typeof name !== 'string' || name.length > 120))
      return jsonRes({ error: 'שם ארוך מדי' }, 400, request);

    const source = new URL(request.url).searchParams.get('source') || '';
    if (!KNOWN_SUBSCRIBER_SOURCES.includes(source))
      return jsonRes({ error: 'source לא מוכר' }, 400, request);

    if (!consent_privacy) return jsonRes({ error: 'יש לאשר את מדיניות הפרטיות' }, 400, request);
    if (NEWSLETTER_SOURCES.includes(source) && !consent_marketing)
      return jsonRes({ error: 'יש לאשר את קבלת הדיוור כדי להירשם לניוזלטר' }, 400, request);

    const marketingConsentGiven = !!consent_marketing;
    const now = new Date().toISOString();
    const isEn = lang === 'en';
    const pdfUrl = isEn
      ? 'https://amitphotos.com/50tips-eng.pdf'
      : 'https://amitphotos.com/50tips-heb.pdf';
    const existing = await env.DB.prepare('SELECT id, consent_marketing FROM subscribers WHERE email = ?').bind(email).first();
    if (existing) {
      // הסכמה שיווקית יכולה רק להצטרף (NULL/0 → 1), לעולם לא לרדת (1 → 0) על סמך הרשמה חוזרת
      // בלי הסכמה — "לא" בטופס לא מוחק "כן" שכבר ניתן. שדרוג מרענן timestamp/source/version לערכי
      // הבקשה הנוכחית; אם כבר 1, אין צורך ב-UPDATE כפול.
      const upgradedMarketingConsent = marketingConsentGiven && existing.consent_marketing !== 1;
      if (upgradedMarketingConsent) {
        await env.DB.prepare(
          'UPDATE subscribers SET consent_marketing=1, consent_marketing_at=?, consent_marketing_source=?, consent_policy_version=? WHERE id=?'
        ).bind(now, source, CONSENT_POLICY_VERSION, existing.id).run();
      }
      // בקשת מדריך קיימת מקבלת שוב את ה-PDF. הרשמת ניוזלטר קיימת מקבלת מייל ברוכים הבאים
      // רק כשהבקשה שדרגה עכשיו את ההסכמה, כדי לא לשלוח אישור כפול בכל submit חוזר.
      const shouldSendConfirmation = GUIDE_SOURCES.includes(source)
        || (NEWSLETTER_SOURCES.includes(source) && upgradedMarketingConsent);
      let emailDelivery = { sent: false, attempted: false };
      if (shouldSendConfirmation) {
        emailDelivery = await sendSubscriberConfirmationEmail({
          env, email, source, isEn, safeName: '', pdfUrl,
          subscriberId: existing.id, marketingConsentGiven, context: 'existing subscriber',
        });
      }
      return jsonRes({
        ok: true,
        already: true,
        created: false,
        marketing_upgraded: upgradedMarketingConsent,
        lead_created: upgradedMarketingConsent,
        email_sent: emailDelivery.sent,
        email_delivery_attempted: emailDelivery.attempted,
        download_url: GUIDE_SOURCES.includes(source) ? pdfUrl : null,
      }, 200, request);
    }
    const id = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO subscribers
       (id, name, email, notes, source, lang, created_at, consent_given_at,
        consent_marketing, consent_marketing_at, consent_marketing_source, consent_policy_version)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(
      id, name || '', email, notes || '', source, isEn ? 'en' : 'he', now, now,
      marketingConsentGiven ? 1 : 0,
      marketingConsentGiven ? now : null,
      marketingConsentGiven ? source : null,
      marketingConsentGiven ? CONSENT_POLICY_VERSION : null
    ).run();

    // שלח מייל אישור לנרשם, אך אל תציג הצלחת משלוח אם Resend דחה/נכשל.
    const safeName = name ? escXml(name) : '';
    const emailDelivery = await sendSubscriberConfirmationEmail({
      env, email, source, isEn, safeName, pdfUrl,
      subscriberId: id, marketingConsentGiven, context: 'new subscriber',
    });

    return jsonRes({
      ok: true,
      id,
      already: false,
      created: true,
      marketing_upgraded: false,
      lead_created: marketingConsentGiven,
      email_sent: emailDelivery.sent,
      email_delivery_attempted: emailDelivery.attempted,
      download_url: GUIDE_SOURCES.includes(source) ? pdfUrl : null,
    }, 200, request);
  }

  // GET ו-DELETE דורשים auth
  if (!await checkAuth(request, env)) return unauth(request);

  if (method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT * FROM subscribers ORDER BY created_at DESC'
    ).all();
    return jsonRes(results);
  }

  if (method === 'DELETE') {
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return jsonRes({ error: 'id חסר' }, 400);
    await env.DB.prepare('DELETE FROM subscribers WHERE id=?').bind(id).run();
    return jsonRes({ ok: true });
  }

  return jsonRes({ error: 'method not allowed' }, 405);
}
export { handleSubscribers, GUIDE_SOURCES, NEWSLETTER_SOURCES, CONSENT_POLICY_VERSION };

// ===== CONSENT BACKFILL DIAGNOSTICS (internal helper — NOT an HTTP route) =====
// בכוונה לא route/endpoint: אין path בניתוב הראשי שמפעיל את זה, ואין checkAuth כי אין דרך
// חיצונית להגיע לכאן בכלל. הדרך היחידה להריץ את זה בפועל היא ידנית — CLI/script שמייבא את
// הפונקציה או שאילתת SQL read-only דרך `wrangler d1 execute --remote`, לא HTTP.
//
// דוח אבחוני בלבד — לא קובע "מועמדים" ולא מציע תאריך חיתוך אוטומטי. בדקנו את היסטוריית ה-CI
// (gh run list על deploy.yml ו-update-photos.yml) בניסיון לאתר מתי הקוד שאוכף consent_marketing
// (commit 6bd17a27, נכתב 14.7.2026) הגיע בפועל ל-production — לא נמצאה הרצת deploy תואמת לא
// ל-commit הזה ולא לשלושת ה-commits שאחריו בטווח ההרצות הזמין. כלומר: אין הוכחה אמינה למועד
// הפריסה בפועל, ולכן שום שורה לא מסומנת כאן כ"בטוחה" ל-backfill — זו החלטה של בן אדם עם מידע
// שאין לנו (למשל: לוג/זיכרון ישיר של הפריסה, או Cloudflare deployment history).
// מחזיר רק פילוח גולמי לכל source: כמה שורות עם consent_marketing IS NULL, וטווח created_at —
// בלי אימיילים, בלי שום PII. ⚠️ אין UPDATE כאן, ולא אמור להיות אחד.
async function getConsentBackfillDiagnostics(env) {
  const { results } = await env.DB.prepare(
    `SELECT source,
            COUNT(*) as count,
            MIN(created_at) as earliest_created_at,
            MAX(created_at) as latest_created_at
     FROM subscribers
     WHERE consent_marketing IS NULL
     GROUP BY source
     ORDER BY count DESC`
  ).all();

  const knownSources = [...GUIDE_SOURCES, ...NEWSLETTER_SOURCES];
  const rows = (results || []).map(r => ({
    ...r,
    is_known_source: knownSources.includes(r.source),
  }));

  return {
    generated_at: new Date().toISOString(),
    note: 'דוח אבחוני בלבד. אין כאן קביעת "מועמדים" ל-backfill — לא נמצאה הוכחה אמינה למועד הפריסה ' +
          'בפועל של אכיפת consent_marketing (ראה הערת קוד). כל שורה עם consent_marketing IS NULL ' +
          'נשארת NULL (לא נכללת בדיוור) עד להחלטה ידנית מפורשת, נתמכת במידע שאין לכלי הזה.',
    candidates_for_backfill: [],
    null_consent_by_source: rows,
  };
}
export { getConsentBackfillDiagnostics };

// ===== CUSTOMERS =====
async function handleCustomers(request, env) {
  const method = request.method;

  // POST פתוח לציבור — פניות מטופס צור קשר באתר
  if (method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const { id, name, email, phone, date, type, status, subject, notes } = body;
    if (!name) return jsonRes({ error: 'שם חסר' }, 400, request);
    if (typeof name !== 'string' || name.length > 120) return jsonRes({ error: 'שם לא תקין' }, 400, request);
    if (email && (typeof email !== 'string' || email.length > 254)) return jsonRes({ error: 'מייל לא תקין' }, 400, request);
    if (subject && (typeof subject !== 'string' || subject.length > 500)) return jsonRes({ error: 'נושא ארוך מדי' }, 400, request);
    if (notes && (typeof notes !== 'string' || notes.length > 2000)) return jsonRes({ error: 'הודעה ארוכה מדי' }, 400, request);
    if (id) {
      if (!await checkAuth(request, env)) return unauth(request);
      await env.DB.prepare(
        `UPDATE customers SET name=?,email=?,phone=?,date=?,type=?,status=?,subject=?,notes=? WHERE id=?`
      ).bind(name, email||'', phone||'', date||'', type||'', status||'', subject||'', notes||'', id).run();
      return jsonRes({ ok: true, id }, 200, request);
    } else {
      const newId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO customers (id,name,email,phone,date,type,status,subject,notes,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`
      ).bind(newId, name, email||'', phone||'', date||'', type||'פנייה', status||'ממתין', subject||'', notes||'', new Date().toISOString()).run();
      return jsonRes({ ok: true, id: newId }, 200, request);
    }
  }

  // GET ו-DELETE דורשים auth
  if (!await checkAuth(request, env)) return unauth(request);

  if (method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT * FROM customers ORDER BY created_at DESC'
    ).all();
    return jsonRes(results);
  }

  if (method === 'DELETE') {
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return jsonRes({ error: 'id חסר' }, 400);
    await env.DB.prepare('DELETE FROM customers WHERE id=?').bind(id).run();
    return jsonRes({ ok: true });
  }

  return jsonRes({ error: 'method not allowed' }, 405);
}

// Preview-only read proxy: a separate Sandbox D1 may contain no published photos.
// Read ONLY the already-public production gallery, never admin=1, D1 secrets, or writes.
// Production hosts do not expose this endpoint; failed upstream responses fail closed.
const EXPERIENCE_PREVIEW_HOST_SUFFIX = '-amit-photos-paypal-sandbox.erez-family.workers.dev';
function previewGalleryUnavailable(request, source) {
  const response = jsonRes({ error: 'public gallery unavailable' }, 503, request);
  response.headers.set('X-Preview-Gallery-Source', source);
  return response;
}
async function handleExperiencePreviewPublicPhotos(request, env) {
  const host = new URL(request.url).hostname.toLowerCase();
  if (!host.endsWith(EXPERIENCE_PREVIEW_HOST_SUFFIX)) {
    return new Response('Not found', { status: 404 });
  }
  if (request.method !== 'GET') return jsonRes({ error: 'method not allowed' }, 405, request);
  let source = 'external-unavailable';
  try {
    // The Worker is explicitly routed on www.amitphotos.com; the apex can
    // redirect there. Since redirects are disallowed, try both exact trusted
    // public endpoints, never a redirect target or an admin endpoint.
    const publicGalleryUrls = [
      'https://www.amitphotos.com/api/photos',
      'https://amitphotos.com/api/photos',
    ];
    let published = null;
    // Cloudflare Worker-to-Worker fetches on routed domains can be blocked.
    // Prefer the optional Sandbox-only service binding. Never bind production
    // to itself or use a privileged/admin endpoint; this is public GET only.
    if (env?.PUBLIC_GALLERY_SERVICE?.fetch) {
      const response = await env.PUBLIC_GALLERY_SERVICE.fetch(
        new Request('https://amitphotos.com/api/photos', {
          method: 'GET',
          headers: { Accept: 'application/json' },
        }),
      );
      if (!response.ok) {
        return previewGalleryUnavailable(request, 'service-status-' + response.status);
      }
      const rows = await response.json();
      if (!Array.isArray(rows) || !rows.length || rows.length > 5000) {
        return previewGalleryUnavailable(request, 'service-invalid-json');
      }
      published = rows;
      source = 'service-binding';
    } else {
      source = 'service-binding-missing';
      for (const url of publicGalleryUrls) {
      try {
        const response = await fetch(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          redirect: 'error',
        });
        if (!response.ok) continue;
        const rows = await response.json();
        if (Array.isArray(rows) && rows.length > 0 && rows.length <= 5000) {
          published = rows;
          break;
        }
      } catch (_) { /* Try the other canonical public hostname. */ }
      }
    }
    if (!published) return previewGalleryUnavailable(request, source);
    // Preserve the canonical public API's published-only filtering. Explicitly
    // exclude a row if the source unexpectedly labels it unpublished.
    const absolutePhotoAsset = path => typeof path === 'string' && path.startsWith('/')
      ? 'https://amitphotos.com' + path : path;
    const rows = published.filter(photo => photo && typeof photo.id === 'string'
      && photo.published !== 0 && photo.published !== false).map(photo => ({
        ...photo,
        thumbnail: absolutePhotoAsset(photo.thumbnail),
        url: absolutePhotoAsset(photo.url),
    }));
    if (!rows.length) return previewGalleryUnavailable(request, source + '-empty');
    return new Response(JSON.stringify(rows), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' },
    });
  } catch (_) {
    return previewGalleryUnavailable(request, source + '-exception');
  }
}

// ===== PHOTOS =====
// The public gallery is read far more often than it changes. Cache the canonical
// response at Cloudflare's edge so normal page views do not scan the full D1 table.
function publicPhotosCacheKey(request) {
  const url = new URL(request.url);
  return new Request(`${url.origin}/api/photos`, { method: 'GET' });
}

async function invalidatePublicPhotosCache(request) {
  await caches.default.delete(publicPhotosCacheKey(request));
}

function orderPublicPhotosByCuration(photos, decisions = {}) {
  const primary = [];
  const secondary = [];
  for (const photo of photos || []) {
    const decision = decisions?.[photo.id]?.decision;
    if (decision === 'KEEP_SECONDARY') secondary.push(photo);
    else primary.push(photo);
  }
  return [...primary, ...secondary];
}

async function handlePhotos(request, env) {
  const method = request.method;

  if (method === 'GET') {
    const url = new URL(request.url);
    const adminAll = url.searchParams.get('admin') === '1';
    const slim = url.searchParams.get('slim') === '1';
    const q = url.searchParams.get('q') || '';
    const limitParam = parseInt(url.searchParams.get('limit')) || 0;
    // ?admin=1 מחייב auth; גישה ציבורית — רק published
    if (adminAll && !await checkAuth(request, env)) return unauth(request);

    // Cache only the canonical public gallery. Admin, search and filtered
    // requests must always read fresh data and can never populate this cache.
    const usePublicCache = !adminAll && !slim && !q && !url.searchParams.has('limit');
    const cache = usePublicCache ? caches.default : null;
    const cacheKey = cache ? publicPhotosCacheKey(request) : null;
    if (cache) {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    }

    // slim mode — רק שדות לגריד, ללא week photo overhead
    if (slim && adminAll) {
      const catFilter = url.searchParams.get('category') || '';
      const categoriesOnly = url.searchParams.get('categories_only') === '1';
      if (categoriesOnly) {
        const { results: catRows } = await env.DB.prepare(
          'SELECT DISTINCT category FROM photos WHERE category IS NOT NULL AND category != "" ORDER BY category'
        ).all();
        return jsonRes(catRows.map(r => r.category), 200, request);
      }
      const sql = catFilter
        ? 'SELECT id, title, category, thumbnail, redbubble_url, redbubble_products, zazzle_products FROM photos WHERE category=? AND published=1 ORDER BY CASE WHEN sort_order IS NULL THEN 1 ELSE 0 END, sort_order ASC, created_at DESC'
        : 'SELECT id, title, category, thumbnail, redbubble_url, redbubble_products, zazzle_products FROM photos WHERE published=1 ORDER BY CASE WHEN sort_order IS NULL THEN 1 ELSE 0 END, sort_order ASC, created_at DESC';
      const { results: slimResults } = catFilter
        ? await env.DB.prepare(sql).bind(catFilter).all()
        : await env.DB.prepare(sql).all();
      return jsonRes(slimResults, 200, request);
    }

    let sql, params;
    if (q && !adminAll) {
      // title search (public, published only)
      sql = `SELECT id, title, category, url, thumbnail FROM photos WHERE title LIKE ? AND published = 1 ORDER BY created_at DESC${limitParam ? ' LIMIT ?' : ''}`;
      params = limitParam ? [`%${q}%`, limitParam] : [`%${q}%`];
      const { results: qResults } = await env.DB.prepare(sql).bind(...params).all();
      return jsonRes(qResults, 200, request);
    }

    sql = adminAll
      ? 'SELECT * FROM photos ORDER BY CASE WHEN sort_order IS NULL THEN 1 ELSE 0 END, sort_order ASC, created_at DESC'
      : 'SELECT * FROM photos WHERE published=1 ORDER BY CASE WHEN sort_order IS NULL THEN 1 ELSE 0 END, sort_order ASC, created_at DESC';
    const { results } = await env.DB.prepare(sql).all();
    const { results: settingsRows } = await env.DB.prepare(
      "SELECT key, value FROM settings WHERE key IN ('photo_of_week_id','photo_of_week_discount','photo_of_week_caption','photo_of_week_caption_en','flower_curation_decisions_v1')"
    ).all();
    const settings = Object.fromEntries(settingsRows.map(r => [r.key, r.value]));
    const weekPhotoId   = settings['photo_of_week_id'] || '';
    const weekDiscount  = parseFloat(settings['photo_of_week_discount'] || '0.25');
    const weekCaption   = settings['photo_of_week_caption'] || '';
    const weekCaptionEn = settings['photo_of_week_caption_en'] || '';
    let photos = results.map(p => ({
      ...p,
      is_week_photo: !!(weekPhotoId && p.id === weekPhotoId),
      week_photo_discount: (weekPhotoId && p.id === weekPhotoId) ? weekDiscount : 0,
      week_photo_caption: (weekPhotoId && p.id === weekPhotoId) ? weekCaption : '',
      week_photo_caption_en: (weekPhotoId && p.id === weekPhotoId) ? weekCaptionEn : '',
    }));

    if (!adminAll) {
      let curationDecisions = {};
      const rawDecisions = settings['flower_curation_decisions_v1'];
      if (rawDecisions) {
        try {
          const parsed = JSON.parse(rawDecisions);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) curationDecisions = parsed;
        } catch {}
      }
      // Stable partition: preserve the existing manual/newest order inside each tier,
      // but move KEEP_SECONDARY photos behind the regular/KEEP portfolio.
      photos = orderPublicPhotosByCuration(photos, curationDecisions);
    }
    if (cache) {
      const response = jsonRes(photos, 200, request);
      response.headers.set('Cache-Control', 'public, max-age=60, s-maxage=3600, stale-while-revalidate=86400');
      await cache.put(cacheKey, response.clone());
      return response;
    }
    return jsonRes(photos, 200, request);
  }

  if (!await checkAuth(request, env)) return unauth(request);

  if (method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const { id, title, category, description, filename, r2_key, url, thumbnail } = body;
    if (!url) return jsonRes({ error: 'url חסר' }, 400, request);
    const photoId = id || crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO photos (id,title,category,description,filename,r2_key,url,thumbnail,created_at) VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET title=excluded.title, category=excluded.category, description=excluded.description, url=excluded.url, thumbnail=excluded.thumbnail`
    ).bind(photoId, title||'', category||'', description||'', filename||'', r2_key||'', url, thumbnail||url, new Date().toISOString()).run();
    await invalidatePublicPhotosCache(request);
    return jsonRes({ ok: true, id: photoId }, 200, request);
  }

  if (method === 'PATCH') {
    if (!await checkAuth(request, env)) return unauth(request);
    const body = await request.json().catch(() => ({}));
    const { id } = body;
    if (!id) return jsonRes({ error: 'id חסר' }, 400, request);

    const sellOrPublishFields = ['published', 'redbubble_url', 'redbubble_products', 'zazzle_products'];
    if (BLOCKED_PHOTO_IDS.has(id) && sellOrPublishFields.some(f => body[f] !== undefined)) {
      return jsonRes({ error: 'אסור לי להעלות את התמונה הזאת בגלל הפרה של זכויות יוצרים.' }, 403, request);
    }

    if (body.published !== undefined) {
      await env.DB.prepare('UPDATE photos SET published=? WHERE id=?').bind(body.published ? 1 : 0, id).run();
      await invalidatePublicPhotosCache(request);
      return jsonRes({ ok: true, published: body.published ? 1 : 0 }, 200, request);
    }

    if (body.url !== undefined || body.thumbnail !== undefined) {
      const fields = [], vals = [];
      if (body.url       !== undefined) { fields.push('url=?');       vals.push(body.url); }
      if (body.thumbnail !== undefined) { fields.push('thumbnail=?'); vals.push(body.thumbnail); }
      if (body.r2_key    !== undefined) { fields.push('r2_key=?');    vals.push(body.r2_key); }
      vals.push(id);
      await env.DB.prepare(`UPDATE photos SET ${fields.join(',')} WHERE id=?`).bind(...vals).run();
      await invalidatePublicPhotosCache(request);
      return jsonRes({ ok: true }, 200, request);
    }

    if (body.redbubble_url !== undefined) {
      await env.DB.prepare('UPDATE photos SET redbubble_url=? WHERE id=?').bind(body.redbubble_url || null, id).run();
      await invalidatePublicPhotosCache(request);
      return jsonRes({ ok: true, redbubble_url: body.redbubble_url || null }, 200, request);
    }

    if (body.redbubble_products !== undefined) {
      const val = Array.isArray(body.redbubble_products) ? JSON.stringify(body.redbubble_products) : null;
      await env.DB.prepare('UPDATE photos SET redbubble_products=? WHERE id=?').bind(val, id).run();
      await invalidatePublicPhotosCache(request);
      return jsonRes({ ok: true, redbubble_products: body.redbubble_products }, 200, request);
    }

    if (body.zazzle_products !== undefined) {
      const val = Array.isArray(body.zazzle_products) ? JSON.stringify(body.zazzle_products) : null;
      await env.DB.prepare('UPDATE photos SET zazzle_products=? WHERE id=?').bind(val, id).run();
      await invalidatePublicPhotosCache(request);
      return jsonRes({ ok: true, zazzle_products: body.zazzle_products }, 200, request);
    }

    if (body.quiz_eligible !== undefined || body.quiz_description !== undefined) {
      const current = await env.DB.prepare('SELECT quiz_eligible, quiz_description FROM photos WHERE id=?').bind(id).first();
      if (!current) return jsonRes({ error: 'תמונה לא נמצאה' }, 404, request);
      const newEligible = body.quiz_eligible !== undefined ? (body.quiz_eligible ? 1 : 0) : current.quiz_eligible;
      const newDesc     = body.quiz_description !== undefined ? body.quiz_description : current.quiz_description;
      await env.DB.prepare('UPDATE photos SET quiz_eligible=?, quiz_description=? WHERE id=?').bind(newEligible, newDesc, id).run();
      await invalidatePublicPhotosCache(request);
      return jsonRes({ ok: true, quiz_eligible: newEligible, quiz_description: newDesc }, 200, request);
    }

    if (body.on_sale !== undefined) {
      const newOnSale = body.on_sale ? 1 : 0;
      const startedAt = body.on_sale ? new Date().toISOString() : null;
      await env.DB.prepare(
        'UPDATE photos SET on_sale=?, sale_started_at=? WHERE id=?'
      ).bind(newOnSale, startedAt, id).run();
      await invalidatePublicPhotosCache(request);
      return jsonRes({ ok: true, on_sale: newOnSale }, 200, request);
    }

    let finalTitle = body.title || '';
    // אם הכותרת גנרית — נסה לייצר עברית אוטומטית
    if (isGenericTitle(finalTitle)) {
      const row = await env.DB.prepare('SELECT r2_key FROM photos WHERE id=?').bind(id).first();
      if (row?.r2_key) {
        const origin = new URL(request.url).origin;
        const aiTitle = await generateHebrewTitle(`${origin}/photos/${row.r2_key}`, body.category || '', env);
        if (aiTitle) finalTitle = aiTitle;
      }
    }
    await env.DB.prepare(
      'UPDATE photos SET title=?,category=?,description=? WHERE id=?'
    ).bind(finalTitle, body.category || '', body.description || '', id).run();
    await invalidatePublicPhotosCache(request);
    return jsonRes({ ok: true, title: finalTitle }, 200, request);
  }

  if (method === 'DELETE') {
    if (!await checkAuth(request, env)) return unauth(request);
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return jsonRes({ error: 'id חסר' }, 400);
    const row = await env.DB.prepare('SELECT r2_key FROM photos WHERE id=?').bind(id).first();
    if (row?.r2_key) await env.PHOTOS.delete(row.r2_key);
    await env.DB.prepare('DELETE FROM photos WHERE id=?').bind(id).run();
    await invalidatePublicPhotosCache(request);
    return jsonRes({ ok: true });
  }

  return jsonRes({ error: 'method not allowed' }, 405);
}

async function handleQuizPhotos(request, env) {
  const { results } = await env.DB.prepare(
    'SELECT id, title, category, thumbnail, url, quiz_description FROM photos WHERE published=1 AND quiz_eligible=1'
  ).all();
  const weekRow = await env.DB.prepare(
    "SELECT value FROM settings WHERE key='photo_of_week_id'"
  ).first();
  const weekId = weekRow?.value || '';
  const photos = results.map(p => weekId && p.id === weekId ? { ...p, is_week_photo: true } : p);
  return jsonRes(photos);
}

async function handleSalePhotos(request, env) {
  const { results } = await env.DB.prepare(
    'SELECT id, title, title_en, category, thumbnail, url, sale_started_at FROM photos WHERE published=1 AND on_sale=1 ORDER BY RANDOM()'
  ).all();
  return jsonRes(results, 200, request);
}
export { handleSalePhotos };

async function handleSaleRotate(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);

  const now = new Date().toISOString();
  const nextRotation = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  await env.DB.prepare('UPDATE photos SET on_sale=0, sale_started_at=NULL WHERE on_sale=1').run();

  const { results } = await env.DB.prepare(
    'SELECT id FROM photos WHERE published=1 ORDER BY RANDOM() LIMIT 50'
  ).all();

  if (results.length === 0) return jsonRes({ error: 'No published photos found' }, 400, request);

  const stmts = results.map(photo =>
    env.DB.prepare('UPDATE photos SET on_sale=1, sale_started_at=? WHERE id=?')
      .bind(now, photo.id)
  );
  await env.DB.batch(stmts);

  return jsonRes({ ok: true, rotated: results.length, next_rotation: nextRotation }, 200, request);
}

// ===== REPAIR R2 — overwrite existing R2 key without touching D1 =====
async function handleRepairR2(request, env) {
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!await checkAuth(request, env)) return unauth(request);
  const formData = await request.formData();
  const key = formData.get('key');
  const file = formData.get('file');
  if (!key || !file || typeof file === 'string') return jsonRes({ error: 'key/file חסר' }, 400, request);
  await env.PHOTOS.put(key, file.stream(), {
    httpMetadata: { contentType: file.type || 'image/jpeg' },
  });
  return jsonRes({ ok: true, key }, 200, request);
}

// ===== UPLOAD =====
async function handleUpload(request, env, ctx) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405);

  const formData = await request.formData();
  const file = formData.get('file');
  if (!file || typeof file === 'string') return jsonRes({ error: 'קובץ חסר' }, 400);

  const ext = file.name.split('.').pop().toLowerCase();
  const id = crypto.randomUUID();
  const key = `${id}.${ext}`;

  try {
    await env.PHOTOS.put(key, file.stream(), {
      httpMetadata: { contentType: file.type || 'image/jpeg' },
    });
  } catch (e) {
    return jsonRes({ error: `R2 upload failed: ${e.message}` }, 500, request);
  }

  // שמור thumbnail אם נשלח
  const thumb = formData.get('thumb');
  let thumbUrl = `/photos/${key}`;
  if (thumb && typeof thumb !== 'string') {
    const thumbKey = `thumb_${id}.jpg`;
    try {
      await env.PHOTOS.put(thumbKey, thumb.stream(), {
        httpMetadata: { contentType: 'image/jpeg' },
      });
    } catch { /* thumb failure is non-fatal */ }
    thumbUrl = `/photos/${thumbKey}`;
  }

  const url = `/photos/${key}`;
  const category = formData.get('category') || '';
  let title = formData.get('title') || '';
  const width  = parseInt(formData.get('width')  || '0', 10) || null;
  const height = parseInt(formData.get('height') || '0', 10) || null;

  // אם אין כותרת עברית — נסה לייצר אחת אוטומטית
  if (isGenericTitle(title)) {
    const origin = new URL(request.url).origin;
    const aiTitle = await generateHebrewTitle(`${origin}${url}`, category, env);
    if (aiTitle) title = aiTitle;
  }

  const published = formData.get('published') === '1' ? 1 : 0;
  const now = new Date().toISOString();
  try {
    await env.DB.prepare(
      `INSERT INTO photos (id,title,category,description,filename,r2_key,url,thumbnail,width,height,created_at,added_at,published) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(
      id, title, category,
      formData.get('description') || '',
      file.name, key, url, thumbUrl,
      width, height,
      now, now.slice(0, 10), published
    ).run();
  } catch (e) {
    return jsonRes({ error: `DB insert failed: ${e.message}` }, 500, request);
  }

  // Auto-post to Pinterest in background (non-blocking)
  if (ctx) {
    const photoForPin = { url, thumbnail: thumbUrl, title, category, description: formData.get('description') || '' };
    ctx.waitUntil(autoPostPhotoToPinterest(id, photoForPin, env));
  }

  return jsonRes({ ok: true, id, url, thumbnail: thumbUrl, key, title });
}

// ===== TRIGGER GITHUB ACTIONS =====
function dispatchWorkflow(workflow, env) {
  if (!env.GITHUB_TOKEN) return;
  fetch(
    `https://api.github.com/repos/erezfamily-cmyk/amit-photos/actions/workflows/${workflow}/dispatches`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'amit-photos-worker',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ ref: 'main' }),
    }
  ).catch(() => {});
}

async function handleTriggerWorkflow(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405);

  if (!env.GITHUB_TOKEN) return jsonRes({ error: 'GITHUB_TOKEN לא מוגדר' }, 500);

  const body = await request.json().catch(() => ({}));
  const workflow = body.workflow || 'update-photos.yml';

  const res = await fetch(
    `https://api.github.com/repos/erezfamily-cmyk/amit-photos/actions/workflows/${workflow}/dispatches`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'amit-photos-worker',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ ref: 'main' }),
    }
  );

  if (res.status === 204) return jsonRes({ ok: true, message: 'הסקריפט הופעל בהצלחה' });
  const err = await res.text();
  return jsonRes({ error: `GitHub API: ${err}` }, res.status);
}

// ===== BREAKDOWN VIDEO — יצירת סרטון breakdown דרך GitHub Actions =====
async function handleBreakdown(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!env.GITHUB_TOKEN) return jsonRes({ error: 'GITHUB_TOKEN לא מוגדר' }, 500, request);

  const body = await request.json().catch(() => ({}));
  const { photo_id } = body;
  if (!photo_id) return jsonRes({ error: 'חסר photo_id' }, 400, request);

  const res = await fetch(
    'https://api.github.com/repos/erezfamily-cmyk/amit-photos/actions/workflows/photo-breakdown.yml/dispatches',
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'amit-photos-worker',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ ref: 'main', inputs: { photo_id } }),
    }
  );

  if (res.status === 204) return jsonRes({
    ok: true,
    actions: 'https://github.com/erezfamily-cmyk/amit-photos/actions/workflows/photo-breakdown.yml',
  }, 200, request);
  const err = await res.text();
  return jsonRes({ error: `GitHub API: ${err.slice(0, 200)}` }, res.status, request);
}

// ===== REELS — יצירת רילס דרך GitHub Actions =====
async function handleReels(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (!env.GITHUB_TOKEN) return jsonRes({ error: 'GITHUB_TOKEN לא מוגדר' }, 500, request);

  const GH = 'https://api.github.com/repos/erezfamily-cmyk/amit-photos';
  const ghHeaders = {
    'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
    'Accept': 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'amit-photos-worker',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  // POST — הפעל workflow
  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const { category, lang = 'auto', photos = '', prompts = '', post_to_instagram = false, publish_existing = false } = body;
    if (!publish_existing && !category) return jsonRes({ error: 'category חסר' }, 400, request);

    const inputs = publish_existing
      ? { publish_existing: true }
      : { category, lang, photos, prompts, post_to_instagram: !!post_to_instagram };

    const res = await fetch(`${GH}/actions/workflows/reel-maker.yml/dispatches`, {
      method: 'POST',
      headers: ghHeaders,
      body: JSON.stringify({ ref: 'main', inputs }),
    });

    if (res.status !== 204) {
      const err = await res.text();
      return jsonRes({ error: `GitHub (${res.status}): ${err.slice(0, 200)}` }, 502, request);
    }
    return jsonRes({ ok: true }, 200, request);
  }

  // GET?latest=1 — run_id אחרון
  const url = new URL(request.url);
  if (url.searchParams.get('latest')) {
    const res  = await fetch(`${GH}/actions/workflows/reel-maker.yml/runs?per_page=1`, { headers: ghHeaders });
    const data = await res.json();
    const run  = data.workflow_runs?.[0];

    // קרא latest_reel.json לURL להורדה
    let download_url = null;
    try {
      const assetRes = await env.ASSETS.fetch(new Request('https://amitphotos.com/data/latest_reel.json'));
      if (assetRes.ok) {
        const reel = await assetRes.json();
        download_url = reel.url || null;
      }
    } catch {}

    return jsonRes({ run_id: run?.id, status: run?.status, download_url }, 200, request);
  }

  // GET?run_id=... — סטטוס ריצה
  const runId = url.searchParams.get('run_id');
  if (!runId) return jsonRes({ error: 'run_id או latest חסר' }, 400, request);

  const res = await fetch(`${GH}/actions/runs/${runId}`, { headers: ghHeaders });
  const run = await res.json();

  // קרא latest_reel.json לURL להורדה ישירה
  let download_url = null;
  if (run.status === 'completed' && run.conclusion === 'success') {
    try {
      const assetRes = await env.ASSETS.fetch(new Request('https://amitphotos.com/data/latest_reel.json'));
      if (assetRes.ok) {
        const reel = await assetRes.json();
        download_url = reel.url || null;
      }
    } catch {}
  }

  return jsonRes({
    status:       run.status,
    conclusion:   run.conclusion,
    run_url:      run.html_url,
    download_url,
    artifact_url: (run.status === 'completed' && run.conclusion === 'success')
      ? `${GH.replace('api.github.com/repos', 'github.com')}/actions/runs/${runId}`
      : null,
  }, 200, request);
}

// ===== SOCIAL ACTIVITY — GitHub Actions runs for posting workflows =====
const SOCIAL_POSTING_WORKFLOWS = new Set([
  'instagram-post.yml','instagram-story.yml','threads-post.yml',
  'pinterest-post.yml','pinterest-daily.yml','camera-edu-post.yml','location-social-post.yml',
  'week-photo-social.yml','reels-post.yml','quiz-social-post.yml',
  'puzzle-social-post.yml','youtube-post.yml','youtube-tutorial.yml',
  'newsletter-social-post.yml','share-youtube.yml','zazzle-social-post.yml',
  'redbubble-social-post.yml',
]);
const SOCIAL_WORKFLOW_META = {
  'instagram-post.yml':        { name: 'IG גלריה',          icon: '📸' },
  'instagram-story.yml':       { name: 'IG Story',          icon: '📱' },
  'threads-post.yml':          { name: 'Threads גלריה',     icon: '🧵' },
  'pinterest-post.yml':        { name: 'Pinterest גלריה',   icon: '📌' },
  'pinterest-daily.yml':       { name: 'Pinterest יומי',    icon: '📌' },
  'camera-edu-post.yml':       { name: 'מדריך צילום',       icon: '📚' },
  'location-social-post.yml':  { name: 'מקום לצילום',       icon: '📍' },
  'week-photo-social.yml':     { name: 'תמונת השבוע',       icon: '⭐' },
  'reels-post.yml':            { name: 'Reel',              icon: '🎬' },
  'quiz-social-post.yml':      { name: 'קוויז',             icon: '🧩' },
  'puzzle-social-post.yml':    { name: 'פאזל',              icon: '🧩' },
  'youtube-post.yml':          { name: 'YouTube Slideshow', icon: '▶️' },
  'youtube-tutorial.yml':      { name: 'YouTube מדריך',     icon: '🎓' },
  'newsletter-social-post.yml':{ name: 'ניוזלטר',           icon: '📧' },
  'share-youtube.yml':         { name: 'שיתוף YouTube',     icon: '🔗' },
  'zazzle-social-post.yml':    { name: 'מוצרי Zazzle',      icon: '🛍️' },
  'redbubble-social-post.yml': { name: 'מוצרי Redbubble',   icon: '🎨' },
};

async function handleAdminSocialActivity(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (!env.GITHUB_TOKEN) return jsonRes({ error: 'GITHUB_TOKEN לא מוגדר' }, 500, request);

  const ghHeaders = {
    'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'amit-photos-worker',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const cutoff = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const res = await fetch(
    'https://api.github.com/repos/erezfamily-cmyk/amit-photos/actions/runs?per_page=100',
    { headers: ghHeaders }
  );
  if (!res.ok) {
    const err = await res.text();
    return jsonRes({ error: `GitHub API ${res.status}: ${err.slice(0, 200)}` }, 502, request);
  }

  const data = await res.json();
  const runs = (data.workflow_runs || [])
    .filter(r => {
      const fn = r.path?.split('/').pop();
      return SOCIAL_POSTING_WORKFLOWS.has(fn) && new Date(r.created_at) >= cutoff;
    })
    .map(r => {
      const fn   = r.path?.split('/').pop();
      const meta = SOCIAL_WORKFLOW_META[fn] || { name: fn, icon: '⚙️' };
      const dt = new Date(r.created_at);
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Jerusalem',
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
        }).formatToParts(dt).filter(part => part.type !== 'literal').map(part => [part.type, part.value])
      );
      return {
        workflow: fn,
        name:     meta.name,
        icon:     meta.icon,
        status:   r.conclusion || r.status,
        date:     `${parts.year}-${parts.month}-${parts.day}`,
        time:     `${parts.hour}:${parts.minute}`,
        html_url: r.html_url,
      };
    })
    .sort((a, b) => `${b.date}${b.time}`.localeCompare(`${a.date}${a.time}`));

  return jsonRes({ runs }, 200, request);
}

async function handleAdminPromoAutomation(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (!env.GITHUB_TOKEN) return jsonRes({ error: 'GITHUB_TOKEN לא מוגדר' }, 500, request);

  const ghHeaders = {
    'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'amit-photos-worker',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  // pending-review.json lives in the separate, private amit-photos-promo-videos repo
  // (the monthly HyperFrames automation's own repo — kept apart from this site's repo
  // so its build churn/renders never touch amit-photos' git history).
  const res = await fetch(
    'https://api.github.com/repos/erezfamily-cmyk/amit-photos-promo-videos/contents/pending-review.json',
    { headers: ghHeaders }
  );

  if (res.status === 404) {
    // No pending-review.json yet — the monthly routine hasn't run/committed one yet.
    return jsonRes({ pending: [] }, 200, request);
  }
  if (!res.ok) {
    const err = await res.text();
    return jsonRes({ error: `GitHub API ${res.status}: ${err.slice(0, 200)}` }, 502, request);
  }

  const meta = await res.json();
  let pending = [];
  try {
    const decoded = atob(meta.content.replace(/\n/g, ''));
    pending = JSON.parse(decoded);
  } catch (e) {
    return jsonRes({ error: `pending-review.json parse error: ${e.message}` }, 502, request);
  }
  if (!Array.isArray(pending)) pending = [];

  pending.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  return jsonRes({ pending }, 200, request);
}

async function handleAdminVideos(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (!env.GITHUB_TOKEN) return jsonRes({ error: 'GITHUB_TOKEN לא מוגדר' }, 500, request);

  const GH = 'https://api.github.com/repos/erezfamily-cmyk/amit-photos';
  const ghHeaders = {
    'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
    'Accept': 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'amit-photos-worker',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const ct = request.headers.get('Content-Type') || '';

  // ── Upload video to R2 ────────────────────────────────────────────────────
  if (request.method === 'POST' && ct.includes('multipart/form-data')) {
    let formData;
    try { formData = await request.formData(); } catch {
      return jsonRes({ error: 'שגיאה בקריאת הקובץ' }, 400, request);
    }
    const file = formData.get('file');
    if (!file || typeof file === 'string') return jsonRes({ error: 'קובץ חסר' }, 400, request);

    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const shortId  = crypto.randomUUID().split('-')[0];
    const key      = `${shortId}-${safeName}`;

    await env.PHOTOS.put(`video/${key}`, file.stream(), {
      httpMetadata: { contentType: file.type || 'video/mp4' },
      customMetadata: { originalName: file.name },
    });
    return jsonRes({ ok: true, key, filename: file.name }, 200, request);
  }

  // ── Trigger distribute workflow ───────────────────────────────────────────
  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const { key, filename } = body;

    let inputs;
    if (key) {
      const videoUrl = `https://amitphotos.com/video/${key}`;
      inputs = { video_url: videoUrl };
    } else if (filename) {
      inputs = { video_filename: filename };
    } else {
      return jsonRes({ error: 'key או filename חסר' }, 400, request);
    }

    const res = await fetch(`${GH}/actions/workflows/distribute-video.yml/dispatches`, {
      method: 'POST',
      headers: ghHeaders,
      body: JSON.stringify({ ref: 'main', inputs }),
    });
    if (res.status !== 204) {
      const err = await res.text();
      return jsonRes({ error: `GitHub (${res.status}): ${err.slice(0, 200)}` }, 502, request);
    }
    return jsonRes({ ok: true }, 200, request);
  }

  // ── GET — list videos from R2 + posted status ─────────────────────────────
  const [r2List, postedRes] = await Promise.all([
    env.PHOTOS.list({ prefix: 'video/', include: ['customMetadata'] }),
    env.ASSETS.fetch(new Request('https://amitphotos.com/data/distributed_videos.json')).catch(() => null),
  ]);

  let posted = [];
  try { if (postedRes?.ok) posted = await postedRes.json(); } catch {}

  const postedMap = {};
  for (const p of posted) postedMap[p.filename] = p;

  const videos = r2List.objects
    .map(obj => {
      const key      = obj.key.replace('video/', '');
      const postData = postedMap[key] || null;
      return {
        key,
        name:      obj.customMetadata?.originalName || key,
        size:      obj.size,
        uploaded:  obj.uploaded,
        posted:    !!postData,
        date:      postData?.date || null,
        platforms: postData?.platforms || null,
      };
    })
    .sort((a, b) => new Date(b.uploaded) - new Date(a.uploaded));

  return jsonRes({ videos }, 200, request);
}

async function handleVideoFile(request, env, key) {
  const r2Key = `video/${key}`;
  const rangeHeader = request.headers.get('Range');

  if (rangeHeader) {
    const object = await env.PHOTOS.get(r2Key, { range: rangeHeader });
    if (!object) return new Response('Not found', { status: 404 });
    const { offset = 0, length = object.size } = object.range ?? {};
    return new Response(object.body, {
      status: 206,
      headers: {
        'Content-Type': object.httpMetadata?.contentType || 'video/mp4',
        'Content-Range': `bytes ${offset}-${offset + length - 1}/${object.size}`,
        'Content-Length': String(length),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=86400',
      },
    });
  }

  const object = await env.PHOTOS.get(r2Key);
  if (!object) return new Response('Not found', { status: 404 });
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType || 'video/mp4',
      'Content-Length': String(object.size),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=86400',
    },
  });
}

async function handleReelsFile(request, env, filename) {
  if (!filename) return new Response('not found', { status: 404 });
  const obj = await env.PHOTOS.get(`reels/${filename}`);
  if (!obj) return new Response('קובץ לא נמצא', { status: 404 });
  return new Response(obj.body, {
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-cache',
    },
  });
}

// ===== FILL TITLES WITH AI =====
function isGenericTitle(title) {
  if (!title) return true;
  // כל כותרת שאין בה אף תו עברי — גנרית
  return !/[\u05D0-\u05EA]/.test(title);
}

const HE_TO_EN_CATEGORY = {
  'טבע': 'Nature Photography',
  'פורטרטים': 'Portrait Photography',
  'עירוני': 'Street Photography',
  'אירועים': 'Event Photography',
  'בעלי חיים': 'Wildlife Photography',
  'פרחים וצמחים': 'Flower Photography',
  'טבע דומם': 'Still Life Photography',
  'צילום מופשט': 'Abstract Photography',
  'מאקרו-צילומי תקריב': 'Macro Photography',
  'ישראל': 'Israel Photography',
  'איטליה': 'Italy Photography',
  'אנגליה': 'England Photography',
  'גרמניה': 'Germany Photography',
  'הולנד': 'Netherlands Photography',
  'וינה': 'Vienna Photography',
  'יוון': 'Greece Photography',
  'טנזניה': 'Tanzania Photography',
  'מונטנגרו': 'Montenegro Photography',
  'סלובקיה': 'Slovakia Photography',
  'סלובקיה, סלובניה וקרואטיה': 'Slovakia, Slovenia & Croatia Photography',
  'סן דיאגו - ארה"ב': 'San Diego Photography',
  'ספרד ואנדורה': 'Spain & Andorra Photography',
  'צכיה': 'Czech Republic Photography',
  'אבו דאבי': 'Abu Dhabi Photography',
  'איחוד האמירויות': 'UAE Photography',
  'בולגריה': 'Bulgaria Photography',
  'שחור-לבן': 'Black & White Photography',
  'הונגריה': 'Hungary Photography',
  'רומניה': 'Romania Photography',
    'אומנות רחוב': 'Street Art Photography',
  'צילום ספורט': 'Sports Photography',
};

async function translateTitleEn(title, description, category, env) {
  if (!env.ANTHROPIC_API_KEY) return null;
  try {
    const prompt = `Translate this Hebrew photo title to English for a Pinterest pin. Keep it short (2-6 words), evocative, and suitable for fine art photography.
Hebrew title: "${title}"
Category: "${HE_TO_EN_CATEGORY[category] || category}"
${description ? `Description hint (Hebrew): "${description}"` : ''}
Return ONLY the English title, nothing else.`;
    const res = await claudeFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 20,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.content?.[0]?.text?.trim().replace(/^["']|["']$/g, '') || null;
  } catch { return null; }
}

// ===== REDBUBBLE EXPORT =====
const DRIVE_FILE_ID_RE = /^[A-Za-z0-9_-]{25,}$/;
function isDriveId(id) {
  // Drive file IDs are long alphanumeric strings; our own UUIDs always contain hyphens in the 8-4-4-4-12 pattern
  return DRIVE_FILE_ID_RE.test(id) && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

async function getGoogleAccessToken(env) {
  const creds = JSON.parse(env.GOOGLE_CREDENTIALS);
  const token = JSON.parse(env.GOOGLE_TOKEN);
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.installed?.client_id || creds.client_id,
      client_secret: creds.installed?.client_secret || creds.client_secret,
      refresh_token: token.refresh_token,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) throw new Error(`Google OAuth refresh failed: ${res.status}`);
  const data = await res.json();
  return data.access_token;
}

async function generateRedbubbleMetadata(photo, env) {
  const titleEn = photo.title_en || await translateTitleEn(photo.title, photo.description, photo.category, env) || photo.title;
  const categoryEn = HE_TO_EN_CATEGORY[photo.category] || photo.category;

  if (!env.ANTHROPIC_API_KEY) {
    return {
      title: titleEn,
      tags: [categoryEn.replace(' Photography', '').toLowerCase(), 'fine art', 'photography', 'wall art', 'nature'],
      description: photo.description_en || `Fine art photography print. ${categoryEn}.`,
    };
  }
  try {
    const prompt = `Generate a Redbubble product listing for this fine art photo.
Hebrew title: "${photo.title}"
Category: "${categoryEn}"
${photo.description ? `Description (Hebrew): "${photo.description}"` : ''}

Return ONLY valid JSON, no markdown, in this exact shape:
{"title":"4-8 word English title","mainTag":"one word/phrase","tags":["tag1","tag2","tag3","tag4","tag5"],"description":"1-2 sentence English description for a print listing"}`;
    const res = await claudeFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 300,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error('Claude API error');
    const data = await res.json();
    const text = data.content?.[0]?.text?.trim().replace(/^```json\s*|```$/g, '') || '{}';
    const parsed = JSON.parse(text);
    return {
      title: parsed.title || titleEn,
      tags: [parsed.mainTag, ...(parsed.tags || [])].filter(Boolean),
      description: parsed.description || photo.description_en || '',
    };
  } catch {
    return {
      title: titleEn,
      tags: [categoryEn.replace(' Photography', '').toLowerCase(), 'fine art', 'photography', 'wall art'],
      description: photo.description_en || '',
    };
  }
}

async function handleRedbubbleProductsList(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'Unauthorized' }, 401, request);
  const { results } = await env.DB.prepare(
    "SELECT id, title, category, thumbnail, redbubble_products FROM photos WHERE redbubble_products IS NOT NULL AND redbubble_products != '' AND redbubble_products != '[]' ORDER BY title"
  ).all();
  const photos = results.map(p => {
    let products = [];
    try { products = JSON.parse(p.redbubble_products) || []; } catch (_) {}
    return { id: p.id, title: p.title, category: p.category, thumbnail: p.thumbnail, products };
  }).filter(p => p.products.length);
  return jsonRes({ photos, count: photos.length }, 200, request);
}

async function handleZazzleProductsList(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'Unauthorized' }, 401, request);
  const { results } = await env.DB.prepare(
    "SELECT id, title, category, thumbnail, zazzle_products FROM photos WHERE zazzle_products IS NOT NULL AND zazzle_products != '' AND zazzle_products != '[]' ORDER BY title"
  ).all();
  const photos = results.map(p => {
    let products = [];
    try { products = JSON.parse(p.zazzle_products) || []; } catch (_) {}
    return { id: p.id, title: p.title, category: p.category, thumbnail: p.thumbnail, products };
  }).filter(p => p.products.length);
  return jsonRes({ photos, count: photos.length }, 200, request);
}

async function handleRedbubbleProductScrape(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'Unauthorized' }, 401, request);
  const url = new URL(request.url).searchParams.get('url');
  // בדיקת host באמצעות פירוק URL אמיתי — לא string.startsWith, שניתן לעקוף עם
  // דומיין כמו https://www.redbubble.com.evil.com/ שמתחיל באותם תווים
  let targetUrl;
  try { targetUrl = url ? new URL(url) : null; } catch { targetUrl = null; }
  if (!targetUrl || targetUrl.protocol !== 'https:' || targetUrl.hostname !== 'www.redbubble.com') {
    return jsonRes({ error: 'קישור Redbubble לא תקין' }, 400, request);
  }

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    const html = await res.text();
    const ogImage = html.match(/property="og:image"\s*content="([^"]+)"/)?.[1];
    const ogTitle = html.match(/property="og:title"\s*content="([^"]+)"/)?.[1];
    if (!res.ok || !ogImage || ogImage.includes('og-image.jpeg')) {
      // Redbubble חוסם fetch אוטומטי לרוב (bot detection) — נדרש מילוי ידני
      return jsonRes({ blocked: true, error: 'Redbubble חסם את הבקשה האוטומטית — יש להעתיק את קישור התמונה ידנית' }, 200, request);
    }
    return jsonRes({ blocked: false, image: ogImage, name: ogTitle?.replace(/\s*for Sale by.*$/i, '').replace(/^"|"$/g, '') || '' }, 200, request);
  } catch (err) {
    return jsonRes({ blocked: true, error: err.message }, 200, request);
  }
}

async function handleRedbubbleExportMeta(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'Unauthorized' }, 401, request);
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return jsonRes({ error: 'id חסר' }, 400, request);

  const photo = await env.DB.prepare('SELECT * FROM photos WHERE id = ?').bind(id).first();
  if (!photo) return jsonRes({ error: 'תמונה לא נמצאה' }, 404, request);

  const meta = await generateRedbubbleMetadata(photo, env);
  return jsonRes({
    id: photo.id,
    source: isDriveId(photo.id) ? 'drive' : 'r2',
    width: photo.width,
    height: photo.height,
    ...meta,
    downloadUrl: `/api/admin/redbubble-export/download?id=${encodeURIComponent(photo.id)}`,
  }, 200, request);
}

async function handleRedbubbleExportDownload(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'Unauthorized' }, 401, request);
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return jsonRes({ error: 'id חסר' }, 400, request);

  const photo = await env.DB.prepare('SELECT * FROM photos WHERE id = ?').bind(id).first();
  if (!photo) return jsonRes({ error: 'תמונה לא נמצאה' }, 404, request);

  const filename = (photo.title || 'photo').replace(/[^\w֐-׿ .-]/g, '_') + '.jpg';

  if (isDriveId(photo.id)) {
    // מקור מלא מ-Google Drive (רזולוציה מקורית, לפני כל דחיסה שנעשתה ל-R2/WebP)
    try {
      const accessToken = await getGoogleAccessToken(env);
      const driveRes = await fetch(`https://www.googleapis.com/drive/v3/files/${photo.id}?alt=media`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!driveRes.ok) throw new Error(`Drive fetch failed: ${driveRes.status}`);
      // Drive מגיש JPG מקורי כמעט תמיד; אם זה פורמט אחר (heic/png) הדפדפן עדיין יוריד את הקובץ כמו שהוא
      return new Response(driveRes.body, {
        headers: {
          'Content-Type': driveRes.headers.get('Content-Type') || 'image/jpeg',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
          'Cache-Control': 'no-store',
        },
      });
    } catch (err) {
      return jsonRes({ error: `שגיאת Drive: ${err.message}` }, 502, request);
    }
  }

  // Fallback: R2 WebP → המרה ל-JPEG באיכות מלאה דרך Images Binding (עובד ישירות על bytes, בלי subrequest שבור)
  if (!photo.r2_key) return jsonRes({ error: 'אין r2_key לתמונה זו' }, 404, request);
  try {
    const object = await env.PHOTOS.get(photo.r2_key);
    if (!object) throw new Error('הקובץ לא נמצא ב-R2');
    const result = await env.IMAGES.input(object.body).output({ format: 'image/jpeg', quality: 95 });
    return new Response((await result.response()).body, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return jsonRes({ error: `שגיאת המרה: ${err.message}` }, 502, request);
  }
}

async function findOrCreateBoardEn(categoryName, env, token) {
  const cacheKey = `pinterest_board_en_${categoryName}`;
  const cached = await env.DB.prepare(`SELECT value FROM settings WHERE key=?`).bind(cacheKey).first();
  if (cached) return cached.value;
  const englishName = HE_TO_EN_CATEGORY[categoryName] || `${categoryName} Photography`;
  const listRes = await fetch('https://api.pinterest.com/v5/boards?page_size=100', {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  if (!listRes.ok) return null;
  const listData = await listRes.json();
  const existing = listData.items?.find(b => b.name.toLowerCase() === englishName.toLowerCase());
  if (existing) {
    await env.DB.prepare(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(cacheKey, existing.id).run();
    return existing.id;
  }
  const createRes = await fetch('https://api.pinterest.com/v5/boards', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: englishName, description: `Fine art photography by Amit Erez | amitphotos.com`, privacy: 'PUBLIC' }),
  });
  if (!createRes.ok) return null;
  const created = await createRes.json();
  if (!created.id) return null;
  await env.DB.prepare(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(cacheKey, created.id).run();
  return created.id;
}

async function generateHebrewTitle(imageUrl, category, env) {
  if (!env.ANTHROPIC_API_KEY) return null;
  try {
    const res = await claudeFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 30,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'url', url: imageUrl } },
            { type: 'text', text: `זוהי תמונה מגלריית הצילום של הצלם עמית ארז, קטגוריה: ${category || 'כללי'}.\nתן לתמונה כותרת קצרה ויפה בעברית — 2 עד 4 מילים בלבד.\nחובה: השתמש באותיות עבריות בלבד (Unicode U+05D0–U+05EA ורווחים). אסור בתכלית האיסור להשתמש בערבית, סינית, אנגלית או כל שפה אחרת.\nהחזר רק את הכותרת, ללא פיסוק נוסף.` }
          ]
        }]
      })
    });
    if (!res.ok) return null;
    const data = await res.json();
    const raw = data.content?.[0]?.text?.replace(/[\*_`#\n\r]/g, '').trim().replace(/^['"]|['"]$/g, '') || null;
    // דחה כותרת שמכילה תווים שאינם עברית/רווח
    if (raw && /[^\u05D0-\u05EA\u05F0-\u05F4 ,.\-–—'״׳]/.test(raw)) return null;
    return raw;
  } catch {
    return null;
  }
}

async function handleGenerateAlt(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!env.ANTHROPIC_API_KEY) return jsonRes({ error: 'ANTHROPIC_API_KEY לא מוגדר' }, 500, request);

  const { urls } = await request.json().catch(() => ({}));
  if (!Array.isArray(urls) || !urls.length) return jsonRes({ error: 'urls חסר' }, 400, request);

  const results = [];
  for (const { id, url, category } of urls) {
    try {
      const res = await claudeFetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'claude-sonnet-4-6',
          max_tokens: 60,
          messages: [{
            role: 'user',
            content: [
              { type: 'image', source: { type: 'url', url } },
              { type: 'text', text: `זוהי תמונה מגלריית הצילום של הצלם עמית ארז, קטגוריה: ${category || 'כללי'}.\nכתוב alt text קצר ותיאורי בעברית — משפט אחד, עד 10 מילים.\nהחזר רק את הטקסט, ללא פיסוק נוסף.` }
            ]
          }]
        })
      });
      if (res.ok) {
        const data = await res.json();
        const alt = data.content?.[0]?.text?.replace(/[\*_`#\n\r]/g, '').trim() || null;
        results.push({ id, alt });
      } else {
        results.push({ id, alt: null, error: res.status });
      }
    } catch (e) {
      results.push({ id, alt: null, error: String(e) });
    }
  }
  return jsonRes({ results }, 200, request);
}

async function handleFillTitles(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405);

  if (!env.ANTHROPIC_API_KEY) return jsonRes({ error: 'ANTHROPIC_API_KEY לא מוגדר' }, 500);

  const origin = new URL(request.url).origin;
  const { results: photos } = await env.DB.prepare(
    'SELECT id, title, category, r2_key FROM photos'
  ).all();

  const toFill = photos.filter(p => isGenericTitle(p.title));
  if (!toFill.length) return jsonRes({ updated: 0, message: 'כל הכותרות כבר מלאות' });

  const updated = [];
  for (const photo of toFill) {
    try {
      const imageUrl = `${origin}/photos/${photo.r2_key}`;
      const res = await claudeFetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'claude-sonnet-4-6',
          max_tokens: 30,
          messages: [{
            role: 'user',
            content: [
              { type: 'image', source: { type: 'url', url: imageUrl } },
              { type: 'text', text: `זוהי תמונה מגלריית הצילום של הצלם עמית ארז, קטגוריה: ${photo.category || 'כללי'}.\nתן לתמונה כותרת קצרה ויפה בעברית — 2 עד 4 מילים בלבד.\nהחזר רק את הכותרת, ללא פיסוק נוסף.` }
            ]
          }]
        })
      });
      if (!res.ok) continue;
      const data = await res.json();
      const title = data.content?.[0]?.text?.replace(/[\*_`#\n\r]/g, '').trim().replace(/^['"]|['"]$/g, '');
      if (title) {
        await env.DB.prepare('UPDATE photos SET title=? WHERE id=?').bind(title, photo.id).run();
        updated.push({ id: photo.id, title });
      }
    } catch { /* המשך לתמונה הבאה */ }
  }

  return jsonRes({ updated: updated.length, total: toFill.length, titles: updated });
}

// ===== DOWNLOAD TOKEN =====
async function handleDownload(request, env, token) {
  if (!token) return jsonRes({ error: 'token חסר' }, 400, request);

  const row = await env.DB.prepare(
    'SELECT * FROM download_tokens WHERE token = ?'
  ).bind(token).first();

  if (!row) return jsonRes({ error: 'קישור לא תקין' }, 404, request);
  if (row.used) return jsonRes({ error: 'קישור זה כבר שומש' }, 410, request);
  if (Math.floor(Date.now() / 1000) > row.expires_at) return jsonRes({ error: 'פג תוקף הקישור' }, 410, request);

  // Look up the file first: a missing object or an R2 read failure must not
  // consume a paid, one-time token (the buyer can retry once it is fixed).
  const photoIds = JSON.parse(row.photo_ids);
  const photoId = photoIds[0];
  const photo = await env.DB.prepare('SELECT r2_key, title FROM photos WHERE id = ?').bind(photoId).first();

  // Atomic claim: only the request whose UPDATE changes the row may serve the
  // file, so two parallel downloads can never both succeed.
  const claimToken = async () => {
    const claim = await env.DB.prepare(
      'UPDATE download_tokens SET used = 1 WHERE token = ? AND used = 0'
    ).bind(token).run();
    return Number(claim?.meta?.changes) > 0;
  };

  // R2 photo
  if (photo?.r2_key) {
    let object;
    try {
      object = await env.PHOTOS.get(photo.r2_key);
    } catch {
      return jsonRes({ error: 'שגיאה זמנית בקריאת הקובץ, נסו שוב' }, 503, request);
    }
    if (!object) return jsonRes({ error: 'קובץ לא נמצא ב-R2' }, 404, request);
    if (!await claimToken()) {
      try { await object.body?.cancel?.(); } catch {}
      return jsonRes({ error: 'קישור זה כבר שומש' }, 410, request);
    }
    const filename = (photo.title || 'photo').replace(/[^\w\u0590-\u05ff .-]/g, '_') + '.jpg';
    return new Response(object.body, {
      headers: {
        'Content-Type': object.httpMetadata?.contentType || 'image/jpeg',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'no-store',
      },
    });
  }

  // Google Drive fallback — photo not in R2 yet
  if (!await claimToken()) return jsonRes({ error: 'קישור זה כבר שומש' }, 410, request);
  const SZ_MAP = { small: 'w1500', medium: 'w3000', large: null };
  const sz = SZ_MAP[row.size];
  const driveUrl = sz
    ? `https://lh3.googleusercontent.com/d/${photoId}=${sz}`
    : `https://drive.google.com/uc?export=download&id=${photoId}`;
  return Response.redirect(driveUrl, 302);
}

// ===== PURCHASE NOTIFICATIONS =====
async function sendPurchaseEmail(env, { titles, size, amount, currency, txnId, tokens, origin }) {
  if (!env.RESEND_API_KEY) return;
  const adminEmail = env.ADMIN_EMAIL || 'contact@amitphotos.com';
  const fromEmail = 'Amit Photos <onboarding@resend.dev>';
  const sizeLabel = { small: 'קובץ רשת', medium: 'קובץ הדפסה', large: 'קובץ מלא' }[size] || size;
  const symbol = currency === 'USD' ? '$' : '₪';
  const tokenLinks = tokens.map(t => `<a href="${origin}/api/download/${t}">${origin}/api/download/${t}</a>`).join('<br>');
  const html = `
    <div dir="rtl" style="font-family:Arial,sans-serif;padding:24px">
      <h2>📸 רכישה חדשה ב-Amit Photos!</h2>
      <p><strong>תמונות:</strong> ${titles.join(', ')}</p>
      <p><strong>גודל:</strong> ${sizeLabel}</p>
      <p><strong>סכום:</strong> ${symbol}${amount}</p>
      <p><strong>Transaction:</strong> ${txnId}</p>
      <p><strong>קישורי הורדה:</strong><br>${tokenLinks}</p>
    </div>`;
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: fromEmail, to: adminEmail, subject: `רכישה חדשה 📸 — ${titles[0]} (${sizeLabel})`, html }),
  }).catch(() => {});
}

async function sendPurchaseTelegram(env, { titles, size, amount, currency, txnId }) {
  if (!env.CALLMEBOT_TELEGRAM_USER) return;
  const sizeLabel = { small: 'רשת', medium: 'הדפסה', large: 'מלא' }[size] || size;
  const symbol = currency === 'USD' ? '$' : '₪';
  const msg = `רכישה חדשה! 📸 ${titles.join(', ')} | ${sizeLabel} | ${symbol}${amount} | ${txnId}`;
  const url = `https://api.callmebot.com/text.php?user=@${env.CALLMEBOT_TELEGRAM_USER}&text=${encodeURIComponent(msg)}`;
  await fetch(url).catch(() => {});
}

// ===== VERIFY PAYPAL PAYMENT (PDT — server-to-server) =====
async function handleVerifyPayment(request, env, ctx) {
  if (!paymentsEnabled(env)) return paymentsDisabledResponse(request);
  if (request.method !== 'GET') return jsonRes({ error: 'method not allowed' }, 405, request);
  const url = new URL(request.url);
  const params = url.searchParams;

  // PayPal שולח את כל הפרמטרים ב-return URL כשמוגדר rm=2
  const txnId         = params.get('txn_id') || params.get('tx');
  const itemNumber    = params.get('item_number');
  const paymentStatus = params.get('payment_status');
  const mcCurrency    = params.get('mc_currency');

  if (!txnId)      return jsonRes({ error: 'חסר transaction ID' }, 400, request);
  if (!itemNumber) return jsonRes({ error: 'item_number חסר' }, 400, request);

  const receiverId    = params.get('receiver_id');
  const PAYPAL_RECEIVER_ID = env.PAYPAL_RECEIVER_ID;

  if (paymentStatus !== 'Completed')     return jsonRes({ error: `סטטוס תשלום: ${paymentStatus || 'חסר'}` }, 402, request);
  if (receiverId !== PAYPAL_RECEIVER_ID) return jsonRes({ error: 'חשבון PayPal לא תואם' }, 402, request);
  if (mcCurrency !== 'ILS' && mcCurrency !== 'USD') return jsonRes({ error: 'מטבע לא תואם' }, 402, request);

  // פענוח item_number
  let photoIds, size;
  if (itemNumber.startsWith('CART_')) {
    const rest = itemNumber.slice(5);
    const firstUnderscore = rest.indexOf('_');
    if (firstUnderscore === -1) return jsonRes({ error: 'item_number לא תקין' }, 400, request);
    size = rest.substring(0, firstUnderscore);
    photoIds = rest.substring(firstUnderscore + 1).split(',').filter(Boolean);
  } else {
    const lastUnderscore = itemNumber.lastIndexOf('_');
    if (lastUnderscore === -1) return jsonRes({ error: 'item_number לא תקין' }, 400, request);
    photoIds = [itemNumber.substring(0, lastUnderscore)];
    size = itemNumber.substring(lastUnderscore + 1);
  }

  const VALID_SIZES = ['small', 'medium', 'large'];
  if (!VALID_SIZES.includes(size)) return jsonRes({ error: 'גודל לא תקין' }, 400, request);

  // בדיקת סכום — לוודא שהסכום ששולם תואם למחיר הנכון
  const PRICES = await getGlobalPrices(env);
  const BUNDLE_MIN = 3;
  const BUNDLE_DISCOUNT = 0.1;
  const mcGross = parseFloat(params.get('mc_gross') || 0);
  let unitPrice = PRICES[size];
  // per-photo price override (only for single-photo purchases)
  if (photoIds.length === 1) {
    const photoRow = await env.DB.prepare("SELECT price_overrides FROM photos WHERE id = ?").bind(photoIds[0]).first();
    if (photoRow?.price_overrides) {
      try {
        const ov = JSON.parse(photoRow.price_overrides);
        if (ov[size] != null) unitPrice = ov[size];
      } catch {}
    }
  }
  const subtotal = photoIds.length * unitPrice;
  const discount = photoIds.length >= BUNDLE_MIN ? Math.round(subtotal * BUNDLE_DISCOUNT) : 0;
  const expectedPriceILS = subtotal - discount;
  // EN visitors pay in USD (gallery.js payPalAmount) — convert the ILS-based catalog price the same way
  const ILS_TO_USD = 3.7;
  const expectedPrice = mcCurrency === 'USD' ? Math.round(expectedPriceILS / ILS_TO_USD) : expectedPriceILS;

  if (mcGross < expectedPrice) {
    return jsonRes({ error: `סכום ששולם (${mcGross}${mcCurrency === 'USD' ? '$' : '₪'}) נמוך מהמחיר (${expectedPrice}${mcCurrency === 'USD' ? '$' : '₪'})` }, 402, request);
  }

  if (!txnId) return jsonRes({ error: 'txn_id חסר' }, 402, request);

  const existing = await env.DB.prepare('SELECT token FROM download_tokens WHERE tx = ? LIMIT 1').bind(txnId).first();
  if (existing) return jsonRes({ error: 'עסקה זו כבר עובדה' }, 409, request);

  // יצירת download tokens ב-D1
  const now = Math.floor(Date.now() / 1000);
  const expires = now + 86400; // 24 שעות
  const tokens = [];

  for (const photoId of photoIds) {
    const token = crypto.randomUUID();
    await env.DB.prepare(
      'INSERT INTO download_tokens (token, photo_ids, size, tx, used, expires_at, created_at, amount) VALUES (?, ?, ?, ?, 0, ?, ?, ?)'
    ).bind(token, JSON.stringify([photoId]), size, txnId, expires, now, mcGross / photoIds.length).run();
    tokens.push(token);
  }

  // Collect titles and send notifications (fire-and-forget)
  const notifTitles = await Promise.all(photoIds.map(async id => {
    const r = await env.DB.prepare('SELECT title FROM photos WHERE id = ?').bind(id).first();
    return r?.title || id;
  }));
  const origin = new URL(request.url).origin;
  ctx.waitUntil(sendPurchaseEmail(env, { titles: notifTitles, size, amount: mcGross, currency: mcCurrency, txnId, tokens, origin }));
  ctx.waitUntil(sendPurchaseTelegram(env, { titles: notifTitles, size, amount: mcGross, currency: mcCurrency, txnId }));

  if (tokens.length === 1) {
    return jsonRes({ url: `/api/download/${tokens[0]}`, title: notifTitles[0] }, 200, request);
  }

  const urlItems = photoIds.map((photoId, i) => ({ url: `/api/download/${tokens[i]}`, title: notifTitles[i] }));
  return jsonRes({ urls: urlItems, title: params.get('item_name') || 'חבילת תמונות' }, 200, request);
}

function parsePDTResponse(text) {
  const lines = text.split('\n');
  const result = {};
  for (let i = 1; i < lines.length; i++) {
    const eq = lines[i].indexOf('=');
    if (eq !== -1) {
      result[decodeURIComponent(lines[i].substring(0, eq).trim())] =
        decodeURIComponent(lines[i].substring(eq + 1).trim());
    }
  }
  return result;
}

// ===== PRINT SHOP =====

const GELATO_API = 'https://order.gelatoapis.com/v4';

const PRINT_CATALOG = {
  poster: {
    label: 'פוסטר — נייר אמנות מט',
    desc: 'נייר אמנות 170gsm, פינישינג מט — כולל משלוח לישראל',
    sizes: [
      { label: '20×25 ס"מ (8×10")', sku: 'flat_200x250-mm-8x10-inch_170-gsm-65lb-uncoated_4-0_ver',  minW: 2400, minH: 3000 },
      { label: '30×40 ס"מ (12×16")',sku: 'flat_300x400-mm-12x16-inch_170-gsm-65lb-uncoated_4-0_ver', minW: 3543, minH: 4724 },
      { label: '40×50 ס"מ (16×20")',sku: 'flat_400x500-mm-16x20-inch_170-gsm-65lb-uncoated_4-0_ver', minW: 4724, minH: 5906 },
      { label: 'A3 — 30×42 ס"מ',   sku: 'flat_a3_170-gsm-65lb-uncoated_4-0_ver',                    minW: 3508, minH: 4961 },
      { label: 'A2 — 42×59 ס"מ',   sku: 'flat_a2_170-gsm-65lb-uncoated_4-0_ver',                    minW: 4961, minH: 7016 },
      { label: '45×60 ס"מ (18×24")',sku: 'flat_450x600-mm-18x24-inch_170-gsm-65lb-uncoated_4-0_ver', minW: 5315, minH: 7087 },
      { label: '60×90 ס"מ (24×36")',sku: 'flat_600x900-mm-24x36-inch_170-gsm-65lb-uncoated_4-0_ver', minW: 7087, minH: 10630 },
    ]
  },
  canvas: {
    label: 'הדפסה על קנבס',
    desc: 'קנבס מתוח על מסגרת עץ, מוכן לתלייה — כולל משלוח לישראל',
    sizes: [
      { label: '20×20 ס"מ', sku: 'canvas_200x200-mm-8x8-inch_canvas_wood-fsc-slim_4-0_ver',    minW: 2362, minH: 2362 },
      { label: '20×25 ס"מ', sku: 'canvas_200x250-mm-8x10-inch_canvas_wood-fsc-slim_4-0_ver',   minW: 2362, minH: 2953 },
      { label: '30×40 ס"מ', sku: 'canvas_12x16-inch-300x400-mm_canvas_wood-fsc-slim_4-0_ver',  minW: 3543, minH: 4724 },
      { label: '40×50 ס"מ', sku: 'canvas_16x20-inch-400x500-mm_canvas_wood-fsc-slim_4-0_ver',  minW: 4724, minH: 5906 },
      { label: '45×60 ס"מ', sku: 'canvas_18x24-inch-450x600-mm_canvas_wood-fsc-slim_4-0_ver',  minW: 5315, minH: 7087 },
    ]
  },
  metallic: {
    label: 'הדפסה על מתכת',
    desc: 'הדפסה על אלומיניום 3mm — גימור מבריק יוקרתי, מוכן לתלייה — כולל משלוח לישראל',
    sizes: [
      { label: '30×30 ס"מ (12×12")', sku: 'metallic_12x12-inch-300x300-mm_3-mm_4-0_ver', minW: 3543, minH: 3543 },
      { label: '30×40 ס"מ (12×16")', sku: 'metallic_12x16-inch-300x400-mm_3-mm_4-0_ver', minW: 3543, minH: 4724 },
      { label: '30×45 ס"מ (12×18")', sku: 'metallic_12x18-inch-300x450-mm_3-mm_4-0_ver', minW: 3543, minH: 5315 },
    ]
  }
};

async function handlePrintCatalog(request, env) {
  return jsonRes(PRINT_CATALOG, 200, request);
}

async function handlePrintQuote(request, env) {
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  const { sku } = await request.json().catch(() => ({}));
  if (!sku) return jsonRes({ error: 'sku חסר' }, 400, request);
  if (!env.GELATO_API_KEY) return jsonRes({ error: 'GELATO_API_KEY לא מוגדר' }, 500, request);

  const res = await fetch(`${GELATO_API}/orders:quote`, {
    method: 'POST',
    headers: { 'X-API-KEY': env.GELATO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      orderType: 'order',
      orderReferenceId: `quote-${Date.now()}`,
      customerReferenceId: 'quote',
      currency: 'USD',
      recipient: { country: 'IL' },
      products: [{ itemReferenceId: 'item-1', productUid: sku, quantity: 1 }]
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    return jsonRes({ error: err.message || `שגיאת Gelato: ${res.status}` }, 500, request);
  }

  const data = await res.json();
  const quote = data.quotes?.[0];
  if (!quote) return jsonRes({ error: 'לא התקבלה הצעת מחיר' }, 500, request);

  const productCost = parseFloat(quote.products?.[0]?.price || 0);
  const methods = quote.shipmentMethods || [];
  const cheapestMethod = methods.length ? methods.reduce((a, b) => a.price < b.price ? a : b) : null;
  const shippingCost = parseFloat(cheapestMethod?.price || 0);
  const totalCost = productCost + shippingCost;
  // Markup: 1.6x total cost (product + shipping), rounded up to nearest $5
  const sellPrice = Math.ceil((totalCost * 1.6) / 5) * 5;
  return jsonRes({ sellPrice, sku }, 200, request);
}

async function handlePrintOrderComplete(request, env) {
  if (!paymentsEnabled(env)) return paymentsDisabledResponse(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  const { tx, itemNumber, allParams } = await request.json().catch(() => ({}));
  if (!tx || !itemNumber) return jsonRes({ error: 'חסרים פרמטרים' }, 400, request);

  // Parse: PRINT_{photoId}_{sku}
  if (!itemNumber.startsWith('PRINT_')) return jsonRes({ error: 'item_number לא תקין' }, 400, request);
  const rest = itemNumber.slice(6);
  const firstUnderscore = rest.indexOf('_');
  if (firstUnderscore === -1) return jsonRes({ error: 'item_number לא תקין' }, 400, request);
  const photoId = rest.substring(0, firstUnderscore);
  const sku = rest.substring(firstUnderscore + 1);

  // Verify PayPal via return-URL params (rm=2 sends all fields)
  const urlParams = new URLSearchParams(allParams || '');
  const paymentStatus = urlParams.get('payment_status');
  const receiverId = urlParams.get('receiver_id');
  const mcCurrency = urlParams.get('mc_currency');
  const PAYPAL_RECEIVER_ID = env.PAYPAL_RECEIVER_ID;

  if (paymentStatus !== 'Completed') return jsonRes({ error: `סטטוס תשלום: ${paymentStatus || 'חסר'}` }, 402, request);
  if (receiverId !== PAYPAL_RECEIVER_ID) return jsonRes({ error: 'חשבון PayPal לא תואם' }, 402, request);
  if (mcCurrency !== 'USD') return jsonRes({ error: 'מטבע לא תואם' }, 402, request);

  // Prevent duplicate Gelato orders for the same transaction
  const existingOrder = await env.DB.prepare('SELECT id FROM print_orders WHERE paypal_tx = ? LIMIT 1').bind(tx).first();
  if (existingOrder) return jsonRes({ orderId: existingOrder.id }, 200, request);

  // Decode address from custom field (URLSearchParams turns + into space, restore before atob)
  let address;
  try {
    const customRaw = (urlParams.get('custom') || '').replace(/ /g, '+');
    address = JSON.parse(atob(customRaw));
  }
  catch { return jsonRes({ error: 'נתוני כתובת חסרים' }, 400, request); }

  // Get photo URL from DB; prefer pre-cropped URL if client uploaded one
  const origin = new URL(request.url).origin;
  const photo = await env.DB.prepare('SELECT url FROM photos WHERE id=?').bind(photoId).first();
  if (!photo) return jsonRes({ error: 'תמונה לא נמצאה' }, 404, request);
  const originalUrl = photo.url.startsWith('http') ? photo.url : `${origin}${photo.url}`;
  // cropUrl מגיע מהלקוח — מקבלים רק חיתוך שהאתר עצמו שמר
  let cropUrl = null;
  if (typeof address.cropUrl === 'string') {
    try {
      const u = new URL(address.cropUrl);
      if (u.origin === origin && CROP_URL_RE.test(u.pathname) && !u.search && !u.hash) cropUrl = u.href;
    } catch (_) {}
  }
  const photoUrl = cropUrl || originalUrl;

  // Resolve product entry
  const typeEntry = Object.values(PRINT_CATALOG).find(t => t.sizes.some(s => s.sku === sku));
  const sizeEntry = typeEntry?.sizes.find(s => s.sku === sku);

  // Create Gelato order
  const orderId = crypto.randomUUID();
  const gelatoRes = await fetch(`${GELATO_API}/orders`, {
    method: 'POST',
    headers: { 'X-API-KEY': env.GELATO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      orderType: 'order',
      orderReferenceId: orderId,
      customerReferenceId: orderId,
      currency: 'USD',
      shippingAddress: (() => {
        const parts = (address.name || '').trim().split(/\s+/);
        const firstName = parts[0] || 'לקוח';
        const lastName = parts.slice(1).join(' ') || '-';
        return {
          firstName,
          lastName,
          email: address.email || '',
          phone: address.phone || '',
          addressLine1: address.line1,
          city: address.city,
          postCode: address.zip,
          country: 'IL'
        };
      })(),
      items: [{
        itemReferenceId: `item-${orderId}`,
        productUid: sku,
        quantity: 1,
        files: [{ type: 'default', url: photoUrl }]
      }]
    })
  });

  if (!gelatoRes.ok) {
    const err = await gelatoRes.json().catch(() => ({}));
    return jsonRes({ error: `שגיאת Gelato: ${err.message || gelatoRes.status}` }, 500, request);
  }
  const pd = await gelatoRes.json();
  const gelatoOrderId = pd.id || '';

  // Human-readable product label
  const productLabel = typeEntry && sizeEntry ? `${typeEntry.label} — ${sizeEntry.label}` : sku;
  const safeProductLabel = escXml(productLabel);
  const sellPrice = parseFloat(urlParams.get('mc_gross') || 0);

  await env.DB.prepare(
    `INSERT INTO print_orders (id, prodigi_order_id, photo_id, sku, product_label, sell_price, customer_name, customer_email, customer_phone, address_line1, address_city, address_zip, paypal_tx, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_production', ?)`
  ).bind(
    orderId, gelatoOrderId, photoId, sku, productLabel, sellPrice,
    address.name, address.email || '', address.phone || '',
    address.line1, address.city, address.zip,
    tx, new Date().toISOString()
  ).run();

  // Send confirmation email with cancel link
  if (address.email && env.RESEND_API_KEY) {
    const fromEmail = env.FROM_EMAIL || 'contact@amitphotos.com';
    const cancelUrl = `${origin}/api/print/cancel?token=${orderId}`;
    // ea = escaped address — address מגיע מ-custom field שהלקוח שולט בו, לא לסמוך על התוכן ב-HTML
    const ea = {
      name: escXml(address.name || ''),
      phone: escXml(address.phone || ''),
      email: escXml(address.email || ''),
      line1: escXml(address.line1 || ''),
      city: escXml(address.city || ''),
      zip: escXml(address.zip || ''),
    };
    const confirmHtml = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:32px 0">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.08)">
        <tr><td style="background:#0a0a0a;padding:24px 40px;text-align:center">
          <div style="color:#c8a96e;font-size:20px;font-weight:700;letter-spacing:.25em;font-family:Georgia,serif">AMIT PHOTOS</div>
        </td></tr>
        <tr><td style="padding:32px 40px;color:#222;font-size:15px;line-height:1.85;direction:rtl;text-align:right">
          <h2 style="margin:0 0 1rem;font-size:18px">שלום ${ea.name}, ההזמנה התקבלה!</h2>
          <p><strong>מוצר:</strong> ${safeProductLabel}</p>
          <p><strong>כתובת:</strong> ${ea.line1}, ${ea.city} ${ea.zip}</p>
          <p><strong>מחיר ששולם:</strong> $${sellPrice}</p>
          <p style="color:#888;font-size:.9rem">זמן משלוח משוער: 7–10 ימי עסקים.</p>
          <hr style="border:none;border-top:1px solid #eee;margin:1.5rem 0">
          <p style="color:#555;font-size:.88rem">רוצה לבטל? ניתן לבטל תוך שעה מרגע ההזמנה:</p>
          <p style="text-align:center;margin:1rem 0">
            <a href="${cancelUrl}" style="background:#c8a96e;color:#0a0a0a;padding:.7rem 2rem;border-radius:6px;text-decoration:none;font-weight:700;font-size:.95rem">ביטול הזמנה</a>
          </p>
          <p style="color:#aaa;font-size:.78rem;text-align:center">הכפתור יפסיק לעבוד לאחר שעה</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: fromEmail, to: address.email, subject: 'אישור הזמנת הדפסה — Amit Photos', html: confirmHtml })
    });

    // Admin notification
    const adminEmail = env.ADMIN_EMAIL || 'contact@amitphotos.com';
    const adminHtml = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:32px;background:#f4f4f4;font-family:Arial,sans-serif">
  <div style="max-width:500px;margin:0 auto;background:#fff;border-radius:8px;padding:2rem;border:1px solid #ddd">
    <div style="color:#c8a96e;font-size:1rem;font-weight:700;letter-spacing:.2em;margin-bottom:1.5rem">AMIT PHOTOS — הזמנה חדשה 🖨️</div>
    <table style="width:100%;border-collapse:collapse;font-size:.92rem;direction:rtl">
      <tr><td style="padding:.4rem 0;color:#888;width:35%">לקוח</td><td><strong>${ea.name}</strong></td></tr>
      <tr><td style="padding:.4rem 0;color:#888">טלפון</td><td><a href="tel:${ea.phone}" style="color:#c8a96e">${ea.phone||'—'}</a></td></tr>
      <tr><td style="padding:.4rem 0;color:#888">מייל</td><td><a href="mailto:${ea.email}" style="color:#c8a96e">${ea.email}</a></td></tr>
      <tr><td style="padding:.4rem 0;color:#888">כתובת</td><td>${ea.line1}, ${ea.city} ${ea.zip}</td></tr>
      <tr><td style="padding:.4rem 0;color:#888">מוצר</td><td>${safeProductLabel}</td></tr>
      <tr><td style="padding:.4rem 0;color:#888">מחיר</td><td><strong>$${sellPrice}</strong></td></tr>
      <tr><td style="padding:.4rem 0;color:#888">Gelato ID</td><td style="font-size:.82rem;color:#aaa">${gelatoOrderId||'—'}</td></tr>
    </table>
  </div>
</body></html>`;
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: fromEmail, to: adminEmail, subject: `הזמנת הדפסה חדשה — ${ea.name} ($${sellPrice})`, html: adminHtml })
    });
  }

  return jsonRes({ ok: true, orderId: gelatoOrderId || orderId }, 200, request);
}

async function handlePrintCancel(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token');
  if (!token) return new Response('קישור לא תקין', { status: 400 });

  const order = await env.DB.prepare('SELECT * FROM print_orders WHERE id=?').bind(token).first();
  if (!order) return htmlRes(cancelPage('הזמנה לא נמצאה', false), 404);

  if (order.status === 'cancelled') {
    return htmlRes(cancelPage('ההזמנה כבר בוטלה', false));
  }

  // Check 1-hour window
  const created = new Date(order.created_at);
  const diffMin = (Date.now() - created.getTime()) / 60000;
  if (diffMin > 60) {
    return htmlRes(cancelPage('פג תוקף הביטול (שעה אחרי ההזמנה)', false));
  }

  // Cancel at Gelato
  if (order.prodigi_order_id) {
    await fetch('https://api.gelato.com/v2/order/cancel', {
      method: 'POST',
      headers: { 'X-API-KEY': env.GELATO_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderReferenceId: order.prodigi_order_id })
    }).catch(() => {});
  }

  await env.DB.prepare('UPDATE print_orders SET status=? WHERE id=?').bind('cancelled', token).run();

  return htmlRes(cancelPage('ההזמנה בוטלה בהצלחה', true));
}

function cancelPage(message, success) {
  const color = success ? '#4caf7d' : '#e55';
  const icon = success ? '✅' : '❌';
  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${message} — Amit Photos</title>
<style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif;background:#0a0a0a;color:#e0e0e0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:2rem}.card{background:#141414;border:1px solid #222;border-radius:12px;padding:3rem 2.5rem;max-width:440px;width:100%;text-align:center}.logo{color:#c8a96e;font-size:1rem;letter-spacing:.25em;margin-bottom:2rem}.icon{font-size:3rem;margin-bottom:1rem}h1{font-size:1.3rem;margin-bottom:.75rem;color:${color}}p{color:#888;font-size:.9rem;line-height:1.7;margin-bottom:1rem}.btn{display:inline-block;margin-top:1.5rem;padding:.7rem 1.8rem;background:#c8a96e;color:#0a0a0a;border-radius:6px;text-decoration:none;font-weight:700;font-size:.9rem}</style>
</head>
<body>
  <div class="card">
    <div class="logo">AMIT PHOTOS</div>
    <div class="icon">${icon}</div>
    <h1>${message}</h1>
    ${success ? '<p>ההחזר הכספי יבוצע דרך PayPal תוך 3–5 ימי עסקים.</p>' : '<p>לעזרה נוספת צרו קשר: <a href="mailto:contact@amitphotos.com" style="color:#c8a96e">contact@amitphotos.com</a></p>'}
    <a href="https://amitphotos.com" class="btn">חזרה לאתר</a>
  </div>
</body></html>`;
}

async function handlePrintRefreshStatus(request, env) {
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!await checkAuth(request, env)) return unauth(request);

  const { orderId } = await request.json().catch(() => ({}));
  if (!orderId) return jsonRes({ error: 'orderId חסר' }, 400, request);

  const order = await env.DB.prepare(
    'SELECT id, prodigi_order_id, status FROM print_orders WHERE id=?'
  ).bind(orderId).first();
  if (!order) return jsonRes({ error: 'הזמנה לא נמצאה' }, 404, request);

  const gelatoOrderId = order.prodigi_order_id;
  if (!gelatoOrderId) return jsonRes({ error: 'אין Gelato order ID' }, 400, request);

  const gelatoRes = await fetch(
    `https://api.gelato.com/v2/order/status/${gelatoOrderId}`,
    { headers: { 'X-API-KEY': env.GELATO_API_KEY } }
  );
  if (!gelatoRes.ok) {
    const err = await gelatoRes.text();
    return jsonRes({ error: `שגיאת Gelato: ${gelatoRes.status} ${err}` }, 502, request);
  }
  const gelatoData = await gelatoRes.json();

  const STATUS_MAP = {
    'created':       'in_production',
    'passed':        'in_production',
    'in_production': 'in_production',
    'printed':       'in_production',
    'shipped':       'shipped',
    'delivered':     'shipped',
    'cancelled':     'cancelled',
    'failed':        'cancelled',
  };
  const rawStatus = (gelatoData.productionStatus || '').toLowerCase();
  const newStatus = STATUS_MAP[rawStatus];

  if (newStatus && newStatus !== order.status && order.status !== 'cancelled') {
    await env.DB.prepare(
      'UPDATE print_orders SET status=? WHERE id=?'
    ).bind(newStatus, orderId).run();
  }

  const tracking = gelatoData.trackingCode?.[0] || '';
  return jsonRes({
    orderId,
    previousStatus: order.status,
    status: newStatus || order.status,
    gelatoStatus: rawStatus,
    tracking,
    changed: !!(newStatus && newStatus !== order.status && order.status !== 'cancelled'),
  }, 200, request);
}

async function handlePrintWebhook(request, env) {
  if (request.method !== 'POST') return new Response('ok', { status: 200 });
  const payload = await request.json().catch(() => null);
  const invalidPayload = () => jsonRes({ error: 'invalid webhook payload' }, 400, request);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return invalidPayload();

  // Gelato webhook format: { event, orderId, orderReferenceId, fulfillmentStatus, items: [{fulfillments: [{trackingCode, trackingUrl}]}] }
  const rawOrderId = payload.orderId ?? payload.orderReferenceId;
  const rawStatus = payload.fulfillmentStatus;
  if (typeof rawOrderId !== 'string' || typeof rawStatus !== 'string') return invalidPayload();
  const gelatoOrderId = rawOrderId.trim();
  const status = rawStatus.trim().toLowerCase();
  if (!gelatoOrderId || gelatoOrderId.length > 200 || !status || status.length > 50) return invalidPayload();

  // Map Gelato status to our status
  const STATUS_MAP = {
    'created':       'in_production',
    'passed':        'in_production',
    'in_production': 'in_production',
    'printed':       'in_production',
    'shipped':       'shipped',
    'delivered':     'shipped',
    'cancelled':     'cancelled',
    'failed':        'cancelled',
  };
  const newStatus = STATUS_MAP[status];
  if (!newStatus) return invalidPayload();

  let tracking = '';
  if (payload.items !== undefined) {
    if (!Array.isArray(payload.items)) return invalidPayload();
    const fulfillments = payload.items[0]?.fulfillments;
    if (fulfillments !== undefined && !Array.isArray(fulfillments)) return invalidPayload();
    const rawTracking = fulfillments?.[0]?.trackingCode;
    if (rawTracking !== undefined && rawTracking !== null) {
      if (typeof rawTracking !== 'string' || rawTracking.length > 500) return invalidPayload();
      tracking = rawTracking;
    }
  }

  // Ignore events for orders we did not create. This gate deliberately precedes all writes.
  const order = await env.DB.prepare(
    'SELECT * FROM print_orders WHERE prodigi_order_id=?'
  ).bind(gelatoOrderId).first();
  if (!order || order.status === 'cancelled' || order.status === newStatus) {
    return new Response('ok', { status: 200 });
  }

  // Include the previous status in the predicate so concurrent duplicate webhooks cannot both win.
  const updateResult = await env.DB.prepare(
    'UPDATE print_orders SET status=? WHERE prodigi_order_id=? AND status=?'
  ).bind(newStatus, gelatoOrderId, order.status).run();
  const changed = Number(updateResult?.meta?.changes || 0) > 0;

  // Send only for the winning transition into shipped; retries and races stay silent.
  if (changed && newStatus === 'shipped' && env.RESEND_API_KEY && order.customer_email) {
      const fromEmail = env.FROM_EMAIL || 'contact@amitphotos.com';
      const safeOrder = {
        customerName: escXml(order.customer_name || ''),
        productLabel: escXml(order.product_label || ''),
        addressLine1: escXml(order.address_line1 || ''),
        addressCity: escXml(order.address_city || ''),
        addressZip: escXml(order.address_zip || ''),
        tracking: escXml(tracking),
      };
      const html = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:32px 0">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:8px;overflow:hidden">
        <tr><td style="background:#0a0a0a;padding:24px 40px;text-align:center">
          <div style="color:#c8a96e;font-size:20px;font-weight:700;letter-spacing:.25em;font-family:Georgia,serif">AMIT PHOTOS</div>
        </td></tr>
        <tr><td style="padding:32px 40px;color:#222;font-size:15px;line-height:1.85;direction:rtl;text-align:right">
          <h2 style="margin:0 0 1rem">שלום ${safeOrder.customerName}, ההדפסה שלך בדרך! 📦</h2>
          <p><strong>מוצר:</strong> ${safeOrder.productLabel}</p>
          <p><strong>כתובת:</strong> ${safeOrder.addressLine1}, ${safeOrder.addressCity} ${safeOrder.addressZip}</p>
          ${tracking ? `<p><strong>מספר מעקב:</strong> ${safeOrder.tracking}</p>` : ''}
          <p style="color:#888;font-size:.9rem">זמן הגעה משוער: 7–10 ימי עסקים.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: fromEmail, to: order.customer_email, subject: 'ההדפסה שלך נשלחה! — Amit Photos', html })
      });
  }

  return new Response('ok', { status: 200 });
}

async function handlePrintOrders(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const { results } = await env.DB.prepare(
    'SELECT * FROM print_orders ORDER BY created_at DESC'
  ).all();
  return jsonRes(results, 200, request);
}

// ===== NEWSLETTER =====
function buildNewsletterHtml(subject, body, unsubscribeUrl, name) {
  const safeBody = body.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const safeSubject = subject.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  // name מגיע מ-subscribers.name — נשלט ע"י הנרשם דרך /api/subscribers הציבורי,
  // חייב escXml() מלא (לא רק & כמו קודם) כמו כל שאר השדות מבוקרי-משתמש במיילים
  const greeting = name ? `שלום ${escXml(name)},<br><br>` : '';
  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:32px 0">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.08)">
        <tr><td style="background:#0a0a0a;padding:28px 40px;text-align:center">
          <div style="color:#c8a96e;font-size:22px;font-weight:700;letter-spacing:.25em;font-family:Georgia,serif">AMIT PHOTOS</div>
          <div style="color:#888;font-size:11px;letter-spacing:.18em;margin-top:4px">צילום אמנותי</div>
        </td></tr>
        <tr><td style="padding:36px 40px;color:#222;font-size:15px;line-height:1.85;direction:rtl;text-align:right">
          <h2 style="margin:0 0 1.2rem;font-size:18px;color:#111">${safeSubject}</h2>
          <div style="white-space:pre-wrap">${greeting}${safeBody}</div>
        </td></tr>
        <tr><td style="padding:0 40px"><hr style="border:none;border-top:1px solid #e8e8e8"></td></tr>
        <tr><td style="padding:20px 40px 28px;text-align:center">
          <p style="color:#aaa;font-size:12px;margin:0 0 6px">קיבלת מייל זה כי נרשמת לניוזלטר של <a href="https://amitphotos.com" style="color:#c8a96e;text-decoration:none">amitphotos.com</a></p>
          <p style="margin:0"><a href="${unsubscribeUrl}" style="color:#bbb;font-size:11px;text-decoration:underline">הסר אותי מהרשימה</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

// ===== הגבלת קצב לפי IP לנקודות קצה ציבוריות =====
// טבלה אחת לכל ה-buckets. עדכון אחד אטומי (UPSERT ... RETURNING) — חלון קבוע.
let rateLimitTableReady = false;
async function hitRateLimit(env, bucket, ip, max, windowMs) {
  if (!rateLimitTableReady) {
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS rate_limits (bucket TEXT NOT NULL, ip TEXT NOT NULL, count INTEGER NOT NULL, window_start TEXT NOT NULL, PRIMARY KEY (bucket, ip))'
    ).run();
    rateLimitTableReady = true;
  }
  const now = new Date();
  const cutoff = new Date(now.getTime() - windowMs).toISOString();
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (bucket, ip, count, window_start) VALUES (?1, ?2, 1, ?3)
     ON CONFLICT(bucket, ip) DO UPDATE SET
       count = CASE WHEN window_start < ?4 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start < ?4 THEN excluded.window_start ELSE window_start END
     RETURNING count`
  ).bind(bucket, ip, now.toISOString(), cutoff).first();
  return (row?.count || 0) > max;
}

const SUGGEST_MAX_PER_WINDOW = 3;            // כמו forgot-password
const SUGGEST_WINDOW_MS = LOCKOUT_MINUTES * 60 * 1000;
const SUGGEST_MAX_CHARS = { message: 5000, sender_name: 200, location_slug: 200 };
const TRACK_MAX_PER_HOUR = 300;

async function handleTrackEvent(request, env) {
  try {
    const { event_type, photo_id, photo_title, category } = await request.json();
    if (!['photo_view', 'purchase_intent', 'print_intent'].includes(event_type) || !photo_id) return jsonRes({ ok: false });
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (await hitRateLimit(env, 'track', ip, TRACK_MAX_PER_HOUR, 3600 * 1000)) return jsonRes({ ok: false }, 429, request);
    await env.DB.prepare(
      'INSERT INTO photo_events (event_type, photo_id, photo_title, category, created_at) VALUES (?, ?, ?, ?, ?)'
    ).bind(event_type, String(photo_id).slice(0, 200), String(photo_title || '').slice(0, 300),
      String(category || '').slice(0, 100), new Date().toISOString()).run();
    return jsonRes({ ok: true });
  } catch { return jsonRes({ ok: false }); }
}

async function handleAdminPhotoAnalytics(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'Unauthorized' }, 401, request);
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const [views, intents, purchases] = await Promise.all([
    env.DB.prepare(
      `SELECT photo_id, photo_title, category, COUNT(*) as count FROM photo_events
       WHERE event_type='photo_view' AND created_at>=? GROUP BY photo_id ORDER BY count DESC LIMIT 20`
    ).bind(since).all(),
    env.DB.prepare(
      `SELECT photo_id, COUNT(*) as count FROM photo_events
       WHERE event_type='purchase_intent' AND created_at>=? GROUP BY photo_id ORDER BY count DESC LIMIT 20`
    ).bind(since).all(),
    env.DB.prepare(
      `SELECT photo_id, COUNT(*) as count, ROUND(SUM(sell_price),0) as revenue FROM print_orders
       WHERE created_at>=? GROUP BY photo_id ORDER BY count DESC LIMIT 20`
    ).bind(since).all(),
  ]);
  return jsonRes({ views: views.results, intents: intents.results, purchases: purchases.results });
}

// Read-only revenue verification for the weekly GA report — cross-checks GA's client-fired
// "purchase"/print_* event counts (which fire regardless of whether the server actually
// recorded a paid order) against what D1 actually has: download_tokens rows only ever get
// created after handleVerifyPayment's server-side checks pass, and print_orders rows only
// after handlePrintOrderComplete's. Deliberately does not touch payment-flow code — no new
// writes, no failure-attempt logging (that would mean adding INSERTs inside the payment
// handlers themselves, out of scope while PAYMENTS_ENABLED stays false).
async function handleAdminRevenueSummary(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'Unauthorized' }, 401, request);
  const url = new URL(request.url);
  const rawDays = parseInt(url.searchParams.get('days'));
  const days = Math.max(1, Math.min(90, Number.isNaN(rawDays) ? 7 : rawDays));
  const sinceIso = new Date(Date.now() - days * 86400000).toISOString();
  const sinceUnix = Math.floor(Date.now() / 1000) - days * 86400;

  const [digitalRow, printResult] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) as count, ROUND(SUM(amount),2) as revenue FROM download_tokens WHERE created_at >= ?`
    ).bind(sinceUnix).first(),
    env.DB.prepare(
      `SELECT status, COUNT(*) as count, ROUND(SUM(sell_price),0) as revenue FROM print_orders
       WHERE created_at >= ? GROUP BY status`
    ).bind(sinceIso).all(),
  ]);

  const byStatus = printResult.results || [];
  const totalCount = byStatus.reduce((sum, r) => sum + (r.count || 0), 0);
  const totalRevenue = byStatus.reduce((sum, r) => sum + (r.revenue || 0), 0);

  return jsonRes({
    period_days: days,
    payments_enabled: paymentsEnabled(env),
    digital: {
      count: digitalRow?.count || 0,
      revenue_ils: digitalRow?.revenue || 0,
    },
    print: {
      by_status: byStatus,
      total_count: totalCount,
      total_revenue_ils: totalRevenue,
    },
  }, 200, request);
}
export { handleAdminRevenueSummary };

async function getSubscriberSourceSummary(env, days = 7) {
  const safeDays = Math.max(1, Math.min(90, Number.isFinite(Number(days)) ? Number(days) : 7));
  const sinceIso = new Date(Date.now() - safeDays * 86400000).toISOString();

  const [periodResult, periodMarketingResult, activeMarketingResult, totalsRow] = await Promise.all([
    env.DB.prepare(
      `SELECT COALESCE(NULLIF(source,''), 'unknown') as source,
              COUNT(*) as total,
              SUM(CASE WHEN consent_marketing = 1 THEN 1 ELSE 0 END) as marketing_opt_in,
              SUM(CASE WHEN consent_marketing = 0 THEN 1 ELSE 0 END) as marketing_opt_out,
              SUM(CASE WHEN consent_marketing IS NULL THEN 1 ELSE 0 END) as marketing_unknown
       FROM subscribers
       WHERE created_at >= ?
       GROUP BY COALESCE(NULLIF(source,''), 'unknown')
       ORDER BY total DESC`
    ).bind(sinceIso).all(),
    env.DB.prepare(
      `SELECT COALESCE(NULLIF(consent_marketing_source,''), NULLIF(source,''), 'unknown') as source,
              COUNT(*) as count
       FROM subscribers
       WHERE consent_marketing = 1 AND consent_marketing_at >= ?
       GROUP BY COALESCE(NULLIF(consent_marketing_source,''), NULLIF(source,''), 'unknown')
       ORDER BY count DESC`
    ).bind(sinceIso).all(),
    env.DB.prepare(
      `SELECT COALESCE(NULLIF(consent_marketing_source,''), NULLIF(source,''), 'unknown') as source,
              COUNT(*) as count
       FROM subscribers
       WHERE consent_marketing = 1
       GROUP BY COALESCE(NULLIF(consent_marketing_source,''), NULLIF(source,''), 'unknown')
       ORDER BY count DESC`
    ).all(),
    env.DB.prepare(
      `SELECT COUNT(*) as total_subscribers,
              SUM(CASE WHEN consent_marketing = 1 THEN 1 ELSE 0 END) as marketing_subscribers,
              SUM(CASE WHEN consent_marketing = 0 THEN 1 ELSE 0 END) as non_marketing_subscribers,
              SUM(CASE WHEN consent_marketing IS NULL THEN 1 ELSE 0 END) as unknown_marketing_consent
       FROM subscribers`
    ).first(),
  ]);

  return {
    period_days: safeDays,
    period_new_by_source: periodResult.results || [],
    period_marketing_opt_ins_by_source: periodMarketingResult.results || [],
    current_marketing_by_source: activeMarketingResult.results || [],
    totals: {
      total_subscribers: totalsRow?.total_subscribers || 0,
      marketing_subscribers: totalsRow?.marketing_subscribers || 0,
      non_marketing_subscribers: totalsRow?.non_marketing_subscribers || 0,
      unknown_marketing_consent: totalsRow?.unknown_marketing_consent || 0,
    },
  };
}

async function handleAdminSubscriberSummary(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'Unauthorized' }, 401, request);
  const rawDays = parseInt(new URL(request.url).searchParams.get('days'));
  const days = Math.max(1, Math.min(90, Number.isNaN(rawDays) ? 7 : rawDays));
  const summary = await getSubscriberSourceSummary(env, days);
  return jsonRes(summary, 200, request);
}
export { getSubscriberSourceSummary, handleAdminSubscriberSummary };

async function handleNewsletter(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!env.RESEND_API_KEY) return jsonRes({ error: 'RESEND_API_KEY לא מוגדר ב-Cloudflare' }, 500, request);

  const { subject: rawSubject, body } = await request.json().catch(() => ({}));
  if (!rawSubject || !body) return jsonRes({ error: 'נושא ותוכן הם שדות חובה' }, 400, request);
  // חוק הספאם (תיקון 40) — כל דיוור שיווקי חייב סימון "פרסומת" בשורת הנושא
  const subject = /^\s*(פרסומת|advertisement)\s*[:\-]/i.test(rawSubject) ? rawSubject : `פרסומת: ${rawSubject}`;

  // רק מי שהסכים במפורש לדיוור שיווקי — זה בדיוק מה שהמייל הזה הוא, לפי הסימון "פרסומת:" למעלה
  const { results: subscribers } = await env.DB.prepare('SELECT id, email, name FROM subscribers WHERE consent_marketing = 1').all();
  if (!subscribers.length) return jsonRes({ error: 'אין נרשמים ברשימה' }, 400, request);

  const fromEmail = env.FROM_EMAIL || 'contact@amitphotos.com';
  const origin = new URL(request.url).origin;

  const batch = subscribers.map(sub => ({
    from: fromEmail,
    to: sub.email,
    subject,
    html: buildNewsletterHtml(subject, body, `${origin}/api/unsubscribe?token=${sub.id}`, sub.name)
  }));

  const res = await fetch('https://api.resend.com/emails/batch', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(batch)
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const msg = errBody.message || errBody.name || `HTTP ${res.status}`;
    return jsonRes({ error: `שגיאת Resend: ${msg}` }, 500, request);
  }

  const data = await res.json().catch(() => ({}));
  const sent = Array.isArray(data.data) ? data.data.length : subscribers.length;
  return jsonRes({ ok: true, sent, total: subscribers.length }, 200, request);
}
export { handleNewsletter };

// ===== REPLY =====
async function handleReply(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!env.RESEND_API_KEY) return jsonRes({ error: 'RESEND_API_KEY לא מוגדר' }, 500, request);

  const { to, subject, body } = await request.json().catch(() => ({}));
  if (!to || !subject || !body) return jsonRes({ error: 'חסרים שדות' }, 400, request);

  const fromEmail = env.FROM_EMAIL || 'contact@amitphotos.com';
  const safeBody = body.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const html = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:32px 0">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.08)">
        <tr><td style="background:#0a0a0a;padding:20px 40px;text-align:center">
          <div style="color:#c8a96e;font-size:18px;font-weight:700;letter-spacing:.22em;font-family:Georgia,serif">AMIT PHOTOS</div>
        </td></tr>
        <tr><td style="padding:32px 40px;color:#222;font-size:15px;line-height:1.85;direction:rtl;text-align:right">
          <div style="white-space:pre-wrap">${safeBody}</div>
        </td></tr>
        <tr><td style="padding:0 40px"><hr style="border:none;border-top:1px solid #e8e8e8"></td></tr>
        <tr><td style="padding:16px 40px 24px;text-align:center">
          <p style="color:#aaa;font-size:12px;margin:0"><a href="https://amitphotos.com" style="color:#c8a96e;text-decoration:none">amitphotos.com</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: fromEmail, to, subject, html })
  });
  if (!res.ok) {
    const err = await res.text();
    return jsonRes({ error: `Resend: ${err}` }, 502, request);
  }
  return jsonRes({ ok: true }, 200, request);
}

// ===== UNSUBSCRIBE =====
async function handleUnsubscribe(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token');
  const msgHtml = (title, msg, icon) => htmlRes(`<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title></head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f4f4;font-family:Arial,sans-serif">
  <div style="background:#fff;border-radius:8px;padding:48px 40px;max-width:440px;width:100%;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,.08)">
    <div style="color:#c8a96e;font-size:18px;font-weight:700;letter-spacing:.22em;font-family:Georgia,serif;margin-bottom:24px">AMIT PHOTOS</div>
    <div style="font-size:2rem;margin-bottom:16px">${icon}</div>
    <h2 style="margin:0 0 12px;font-size:20px;color:#111">${title}</h2>
    <p style="color:#666;font-size:14px;line-height:1.7;margin:0 0 24px">${msg}</p>
    <a href="https://amitphotos.com" style="display:inline-block;padding:.6rem 1.6rem;background:#0a0a0a;color:#c8a96e;text-decoration:none;border-radius:4px;font-size:14px">חזרה לאתר</a>
  </div>
</body></html>`);

  // Token-based (from email link)
  if (token) {
    const row = await env.DB.prepare('SELECT id FROM subscribers WHERE id=?').bind(token).first().catch(() => null);
    if (!row) return msgHtml('כבר הוסרת', 'כתובת המייל שלך אינה ברשימה.', 'ℹ️');
    await env.DB.prepare('DELETE FROM subscribers WHERE id=?').bind(token).run();
    return msgHtml('הוסרת בהצלחה', 'הוסרת מרשימת הניוזלטר. לא תקבל עוד מיילים מאיתנו.', '✅');
  }

  // Email-based (from website form) — POST only
  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const email = (body.email || '').trim().toLowerCase();
    if (!email) return jsonRes({ error: 'נדרשת כתובת מייל' }, 400, request);
    const row = await env.DB.prepare('SELECT id FROM subscribers WHERE lower(email)=?').bind(email).first().catch(() => null);
    if (!row) return jsonRes({ ok: true, notFound: true }, 200, request);
    await env.DB.prepare('DELETE FROM subscribers WHERE id=?').bind(row.id).run();
    return jsonRes({ ok: true }, 200, request);
  }

  return msgHtml('קישור לא תקין', 'הקישור להסרה אינו תקין.', '❌');
}
export { handleUnsubscribe };

// ===== ANALYTICS =====
async function trackPageView(env, request, page) {
  try {
    const date = new Date().toISOString().slice(0, 10);
    const country = request.headers.get('CF-IPCountry') || 'XX';
    await env.DB.prepare(
      'INSERT INTO analytics (date, views) VALUES (?, 1) ON CONFLICT(date) DO UPDATE SET views = views + 1'
    ).bind(date).run();
    await env.DB.prepare(
      'INSERT INTO analytics_countries (date, country, views) VALUES (?, ?, 1) ON CONFLICT(date, country) DO UPDATE SET views = views + 1'
    ).bind(date, country).run();
    if (page) {
      await env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS analytics_pages (date TEXT NOT NULL, page TEXT NOT NULL, views INTEGER DEFAULT 0, PRIMARY KEY(date,page))'
      ).run().catch(() => {});
      await env.DB.prepare(
        'INSERT INTO analytics_pages (date, page, views) VALUES (?,?,1) ON CONFLICT(date,page) DO UPDATE SET views=views+1'
      ).bind(date, page).run();
    }
  } catch { /* non-critical */ }
}

const CRAWLER_UA = /bot|crawler|spider|slurp|bytespider|facebookexternalhit/i;

// /photo/{id} מריץ 2 שאילתות D1 (אחת מהן ORDER BY RANDOM() שסורקת את כל הקטגוריה) + 2 כתיבות analytics.
// סורק (30.10.2026: ElevenlabsCrawler, ~120 בקשות/שעה) שרף ~80% ממכסת 5M קריאות/יום של D1.
// מטמון קצה של שעה לדף + בוטים לא נספרים באנליטיקס.
async function servePhotoPageCached(request, env, ctx, path) {
  const isGet = request.method === 'GET';
  const cacheKey = new Request(new URL(path, 'https://amitphotos.com').toString(), { method: 'GET' });
  if (isGet) {
    const hit = await caches.default.match(cacheKey);
    if (hit) return hit;
  }
  if (!CRAWLER_UA.test(request.headers.get('User-Agent') || '')) {
    ctx.waitUntil(trackPageView(env, request, 'photo'));
  }
  const res = await servePhotoPage(path.slice('/photo/'.length), env);
  if (isGet && res.status === 200) {
    const toCache = new Response(res.clone().body, res);
    toCache.headers.set('Cache-Control', 'public, max-age=3600');
    ctx.waitUntil(caches.default.put(cacheKey, toCache));
  }
  return res;
}

async function handleAnalytics(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS analytics_pages (date TEXT NOT NULL, page TEXT NOT NULL, views INTEGER DEFAULT 0, PRIMARY KEY(date,page))'
  ).run().catch(() => {});
  const [{ results: daily }, { results: countries }, { results: pages }, thisWeekRow, prevWeekRow] = await Promise.all([
    env.DB.prepare('SELECT date, views FROM analytics ORDER BY date DESC LIMIT 30').all(),
    env.DB.prepare(
      'SELECT country, SUM(views) as total FROM analytics_countries WHERE date >= date("now", "-30 days") GROUP BY country ORDER BY total DESC LIMIT 10'
    ).all(),
    env.DB.prepare(
      'SELECT page, SUM(views) as total FROM analytics_pages WHERE date >= date("now", "-30 days") GROUP BY page ORDER BY total DESC LIMIT 12'
    ).all(),
    env.DB.prepare('SELECT SUM(views) as total FROM analytics WHERE date >= date("now","-7 days")').first(),
    env.DB.prepare('SELECT SUM(views) as total FROM analytics WHERE date >= date("now","-14 days") AND date < date("now","-7 days")').first(),
  ]);
  return jsonRes({
    daily,
    countries,
    pages: pages || [],
    weekTotal: thisWeekRow?.total || 0,
    prevWeekTotal: prevWeekRow?.total || 0,
  }, 200, request);
}

// תמונות קשורות: שאילתה אחת לקטגוריה (מטמון קצה שעה) ובחירה אקראית ב-JS.
// לפני כן כל עמוד /photo/{id} הריץ ORDER BY RANDOM() על כל הקטגוריה ושרף 4.3M
// מתוך 5M קריאות D1 ביום (9.11.2026, 1,700 קריאות ב-~2,550 שורות כל אחת).
async function getRelatedPhotos(env, category, photoId) {
  const cacheKey = new Request(`https://amitphotos.com/__related/${encodeURIComponent(category)}`, { method: 'GET' });
  const edge = typeof caches !== 'undefined' ? caches.default : null;
  let pool = null;
  if (edge) {
    const hit = await edge.match(cacheKey);
    if (hit) pool = await hit.json();
  }
  if (!pool) {
    const { results } = await env.DB.prepare(
      'SELECT id, title, thumbnail FROM photos WHERE published=1 AND category=?'
    ).bind(category).all();
    pool = results || [];
    if (edge) {
      await edge.put(cacheKey, new Response(JSON.stringify(pool), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
      }));
    }
  }
  const others = pool.filter(p => p.id !== photoId);
  for (let i = others.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [others[i], others[j]] = [others[j], others[i]];
  }
  return others.slice(0, 6);
}

// ===== DUPLICATE ALIASES =====
// 25.12.2026: ~900 תמונות נכנסו פעמיים (העלאה ידנית + סנכרון Drive). העותק העודף מוסתר
// (published=0) ו-duplicate_of מצביע על העותק שנשאר, כדי שפינים, פוסטים ודפים מאונדקסים
// שמקשרים למזהה הישן יגיעו לתמונה במקום לדף ריק. מחזיר null אם אין כינוי או שהיעד לא מפורסם.
async function photoAliasTarget(env, photoId) {
  if (!photoId) return null;
  try {
    const row = await env.DB.prepare(
      `SELECT t.id FROM photos d JOIN photos t ON t.id = d.duplicate_of AND t.published = 1
       WHERE d.id = ? AND d.published = 0 AND d.duplicate_of IS NOT NULL AND d.duplicate_of != d.id`
    ).bind(photoId).first();
    return row?.id || null;
  } catch (_) {
    return null;
  }
}

async function handlePhotoAlias(request, env) {
  const id = new URL(request.url).searchParams.get('id') || '';
  const target = await photoAliasTarget(env, id);
  return new Response(JSON.stringify({ id: target }), {
    status: 200,
    headers: { ...corsHeaders(request), 'Cache-Control': 'public, max-age=3600' },
  });
}

// ===== SERVE PHOTO FROM R2 =====
async function servePhotoPage(photoId, env) {
  // נסה לשלוף תמונה מ-D1
  let photo = null;
  try {
    const row = await env.DB.prepare(
      'SELECT id, title, description, thumbnail, url, category, redbubble_url, redbubble_products, zazzle_products FROM photos WHERE id = ? AND published = 1'
    ).bind(photoId).first();
    if (row) photo = row;
  } catch (_) {}

  // עותק כפול שהוסתר: הפניה קבועה לעותק שנשאר (לפני photos.json, שעדיין מכיל את עותק ה-Drive)
  if (!photo) {
    const target = await photoAliasTarget(env, photoId);
    if (target) return Response.redirect(`https://amitphotos.com/photo/${encodeURIComponent(target)}`, 301);
  }

  // אם לא נמצא ב-D1 (או חסום) — שלוף מ-photos.json, חוץ מתמונות חסומות
  if (!photo && !BLOCKED_PHOTO_IDS.has(photoId)) {
    try {
      const jsonRes = await env.ASSETS.fetch(new Request('https://amitphotos.com/data/photos.json'));
      const photos = await jsonRes.json();
      photo = photos.find(p => p.id === photoId) || null;
    } catch (_) {}
  }

  // תמונות קשורות מאותה קטגוריה
  let relatedPhotos = [];
  if (photo?.category) {
    try {
      relatedPhotos = await getRelatedPhotos(env, photo.category, photoId);
    } catch (_) {}
  }

  const title    = photo?.title       || 'עמית ארז | צילום אמנותי';
  // While sales are closed nothing here may present the photo as a product for sale. Metadata follows
  // PAYMENTS_ENABLED; the visible button follows assets/css/sales-mode.css?v=810c59f4, like the rest of the site.
  const salesOpen = paymentsEnabled(env);
  const desc     = photo?.description || (salesOpen
    ? 'תמונות אמנותיות דיגיטליות לרכישה — טבע, פורטרט, נופי ישראל ועוד.'
    : 'צילום אמנותי של עמית ארז — טבע, פורטרט, נופי ישראל ועוד.');
  const category = photo?.category    || '';
  const rawUrl   = photo?.url || photo?.thumbnail || '';
  const imageUrl = rawUrl.startsWith('/') ? `https://amitphotos.com${rawUrl}` : rawUrl || 'https://amitphotos.com/assets/images/og-default.jpg';
  const pageUrl  = `https://amitphotos.com/photo/${photoId}`;
  // title/desc/category מגיעים מ-DB (admin/Drive-pipeline) — לא קלט ציבורי ישיר, אבל כמו בכל
  // דף אחר שמציג שדות תמונה (handleCategoryPage, handleNlIssue) חייבים escXml() לפני הכנסה ל-HTML
  const safeTitle = escXml(title);
  const safeDesc = escXml(desc);
  const safeCategory = escXml(category);
  const safeImageUrl = escXml(imageUrl);
  const safePageUrl = escXml(pageUrl);
  const safePhotoId = escXml(photoId);

  const schema = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "ImageObject",
    "name": title,
    "description": desc,
    "contentUrl": imageUrl,
    "url": pageUrl,
    "license": "https://amitphotos.com/privacy/",
    ...(salesOpen ? { "acquireLicensePage": `https://amitphotos.com/?photo=${photoId}` } : {}),
    "creditText": "עמית ארז",
    "copyrightNotice": "© עמית ארז. כל הזכויות שמורות.",
    "creator": { "@type": "Person", "name": "עמית ארז", "url": "https://amitphotos.com" },
    ...(category ? { "about": category } : {}),
  }).replace(/</g, '\\u003c'); // מונע פריצה מ-<script> אם title/description מכילים "</script>"

  // photo_view לעמוד עצמאי (servePhotoPage אין לו gallery.js/openLightbox בכלל) —
  // בלי זה, כניסה ישירה מחיפוש/סושיאל לעולם לא נספרת במשפך, רק כניסה דרך הגלריה ב-SPA.
  const photoViewEvent = JSON.stringify({ photo_id: photoId, photo_title: title, category }).replace(/</g, '\\u003c');

  const html = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle} | Amit Erez Photography</title>
  <meta name="description" content="${safeDesc}" />
  <meta property="og:site_name" content="Amit Erez Photography" />
  <meta property="og:title" content="${safeTitle} | Amit Erez Photography" />
  <meta property="og:description" content="${salesOpen ? 'Fine art digital photography print — instant download after purchase. Nature, macro & Israel landscapes by Amit Erez.' : safeDesc}" />
  <meta property="og:type" content="${salesOpen ? 'og:product' : 'website'}" />
  <meta property="og:url" content="${safePageUrl}" />
  <meta property="og:image" content="${safeImageUrl}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="${safeTitle}" />
  <meta property="og:locale" content="en_US" />
  ${salesOpen ? `<meta property="product:price:amount" content="5.00" />
  <meta property="product:price:currency" content="USD" />
  <meta property="product:availability" content="in stock" />
  <meta property="product:retailer_item_id" content="${safePhotoId}" />
  <meta property="product:brand" content="Amit Erez Photography" />` : ''}
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:site" content="@amite" />
  <meta name="twitter:title" content="${safeTitle} | Amit Erez Photography" />
  <meta name="twitter:description" content="${safeDesc}" />
  <meta name="twitter:image" content="${safeImageUrl}" />
  <meta name="twitter:image:alt" content="${safeTitle}" />
  <meta name="pinterest-rich-pin" content="true" />
  <link rel="canonical" href="${safePageUrl}" />
  <script type="application/ld+json">${schema}</script>
  ${GA_SNIPPET}
  <script>gtag('event','photo_view',${photoViewEvent});</script>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{background:#0a0a0a;color:#f0f0f0;font-family:'Heebo',sans-serif;min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:2rem 1rem}
    a{color:#c9a96e;text-decoration:none}
    a:hover{text-decoration:underline}
    .back{align-self:flex-start;margin-bottom:1.5rem;font-size:.9rem;opacity:.8}
    .photo-wrap{max-width:900px;width:100%}
    img{width:100%;height:auto;border-radius:8px;display:block}
    .info{max-width:900px;width:100%;margin-top:1.5rem}
    h1{font-size:1.6rem;font-weight:600;margin-bottom:.5rem}
    .category{font-size:.9rem;opacity:.6;margin-bottom:.75rem}
    .desc{font-size:1rem;line-height:1.7;opacity:.85;margin-bottom:1.5rem}
    .buy{display:inline-block;background:#c9a96e;color:#0a0a0a;padding:.7rem 1.8rem;border-radius:4px;font-weight:600;font-size:1rem}
    .buy:hover{background:#e0c080;text-decoration:none}
    .cat-link{color:#c9a96e;font-size:.9rem}
    .cat-link:hover{text-decoration:underline}
    .related{max-width:900px;width:100%;margin-top:3rem}
    .related h2{font-size:1.1rem;margin-bottom:1rem;opacity:.7}
    .rel-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
    .rel-grid a img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:4px;display:block;transition:opacity .2s}
    .rel-grid a img:hover{opacity:.8}
    .credit{margin-top:3rem;font-size:.8rem;opacity:.4}
    .shop-section{max-width:900px;width:100%;margin-top:3rem;border-top:1px solid rgba(255,255,255,.1);padding-top:2rem}
    .shop-section h2{font-size:1.1rem;margin-bottom:1.25rem;opacity:.9}
    .shop-store{margin-bottom:1.75rem}
    .shop-store:last-child{margin-bottom:0}
    .shop-store-label{display:flex;align-items:center;gap:.5rem;font-size:.85rem;font-weight:600;opacity:.75;margin-bottom:.9rem}
    .shop-store-label img{border-radius:3px}
    .rb-grid,.zz-grid{display:grid;grid-template-columns:repeat(auto-fill,150px);gap:14px}
    .rb-item,.zz-item{display:block;width:150px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:10px;overflow:hidden;transition:.15s;text-decoration:none !important}
    .rb-item:hover{border-color:#c9a96e;transform:translateY(-2px)}
    .zz-item:hover{border-color:#4a6cf7;transform:translateY(-2px)}
    .rb-item img,.zz-item img{width:100%;aspect-ratio:1/1;object-fit:cover;display:block;background:#fff}
    .rb-item .rb-label,.zz-item .zz-label{font-size:.78rem;color:#f0f0f0;padding:.6rem .6rem .7rem;text-align:center;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;text-overflow:ellipsis;line-height:1.3}
    .rb-cta{display:inline-block;margin-top:1rem;font-size:.82rem;color:#c9a96e}
    .zz-cta{display:inline-block;margin-top:1rem;font-size:.82rem;color:#4a6cf7}
  </style>
  <link rel="stylesheet" href="/assets/css/sales-mode.css?v=810c59f4">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;600&display=swap" rel="stylesheet">
</head>
<body>
  <a class="back" href="https://amitphotos.com">← חזרה לגלריה</a>
  <main>
  <div class="photo-wrap">
    <img src="${safeImageUrl}" alt="${safeTitle}" loading="lazy" />
  </div>
  <div class="info">
    <h1>${safeTitle}</h1>
    ${category ? `<p class="category"><a href="https://amitphotos.com/category/${encodeURIComponent(category)}" class="cat-link">← כל תמונות ${safeCategory}</a></p>` : ''}
    ${desc ? `<p class="desc">${safeDesc}</p>` : ''}
    <a class="buy sales-only" href="https://amitphotos.com/#photo-${safePhotoId}">לרכישת התמונה</a>
    <a class="buy presale-only" href="https://amitphotos.com/#photo-${safePhotoId}">לצילום בגלריה</a>
  </div>
  ${(() => {
    let rbProducts = [], zzProducts = [];
    try { rbProducts = photo?.redbubble_products ? JSON.parse(photo.redbubble_products) : []; } catch (_) {}
    try { zzProducts = photo?.zazzle_products ? JSON.parse(photo.zazzle_products) : []; } catch (_) {}
    if (!rbProducts.length && !zzProducts.length) return '';

    // design ID משותף לכל וריאנטים של אותו עיצוב ב-Redbubble: .../{title-slug}/{designId}/{variant}
    const designId = rbProducts[0]?.url.match(/\/(\d+)\/[^/]+\/?$/)?.[1];
    const rbIndexUrl = designId
      ? `https://www.redbubble.com/shop/ap/${designId}`
      : 'https://www.redbubble.com/people/erezphoto/shop';

    const rbBlock = rbProducts.length ? `
    <div class="shop-store">
      <div class="shop-store-label"><img src="https://www.redbubble.com/favicon.ico" alt="" width="16" height="16">Redbubble</div>
      <div class="rb-grid">
        ${rbProducts.map(p => `<a class="rb-item" href="${escXml(p.url)}" target="_blank" rel="noopener sponsored">
          <img src="${escXml(p.image)}" alt="${escProductName(p.name)}" loading="lazy">
          <div class="rb-label">${escProductName(p.name)}</div>
        </a>`).join('')}
      </div>
      <a class="rb-cta" href="${rbIndexUrl}" target="_blank" rel="noopener sponsored">כל המוצרים של התמונה הזו ב-Redbubble ←</a>
    </div>` : '';

    const zzBlock = zzProducts.length ? `
    <div class="shop-store">
      <div class="shop-store-label"><img src="https://www.zazzle.com/favicon.ico" alt="" width="16" height="16">Zazzle</div>
      <div class="zz-grid">
        ${zzProducts.map(p => `<a class="zz-item" href="${escXml(p.url)}" target="_blank" rel="noopener sponsored">
          <img src="${escXml(p.image)}" alt="${escProductName(p.name)}" loading="lazy">
          <div class="zz-label">${escProductName(p.name)}</div>
        </a>`).join('')}
      </div>
      <a class="zz-cta" href="https://www.zazzle.com/store/amitphotos/products" target="_blank" rel="noopener sponsored">כל המוצרים בחנות Zazzle ←</a>
    </div>` : '';

    return `
  <div class="shop-section">
    <h2>🛍️ עוד דרכים לקחת את התמונה הזו הביתה</h2>
    ${rbBlock}
    ${zzBlock}
  </div>`;
  })()}
  ${relatedPhotos.length ? `
  <div class="related">
    <h2>תמונות נוספות מ${safeCategory}</h2>
    <div class="rel-grid">
      ${relatedPhotos.map(r => {
        const rImg = (r.thumbnail||'').startsWith('/') ? `https://amitphotos.com${r.thumbnail}` : r.thumbnail||'';
        return `<a href="https://amitphotos.com/photo/${escXml(r.id)}"><img src="${escXml(rImg)}" alt="${escXml(r.title||'')}" loading="lazy" /></a>`;
      }).join('')}
    </div>
  </div>` : ''}
  <p class="credit">© עמית ארז — amitphotos.com</p>
  </main>
</body>
</html>`;

  return htmlRes(html, 200, 'no-cache, no-store, must-revalidate');
}
export { servePhotoPage, photoAliasTarget, handlePhotoAlias };

// ===== CATEGORY PAGE =====
async function handleCategoryPage(category, env) {
  if (!category) return Response.redirect('https://amitphotos.com', 302);

  let photos = [];
  try {
    const { results } = await env.DB.prepare(
      'SELECT id, title, description, thumbnail, url FROM photos WHERE published=1 AND category=? ORDER BY sort_order ASC, created_at DESC LIMIT 200'
    ).bind(category).all();
    photos = results;
  } catch (_) {}

  if (!photos.length) return Response.redirect('https://amitphotos.com', 302);

  const base = 'https://amitphotos.com';
  const pageUrl = `${base}/category/${encodeURIComponent(category)}`;
  const pageTitle = `צילומי ${category} | עמית ארז`;
  const pageDesc = `${photos.length} תמונות צילום מ${category} מאת הצלם עמית ארז.${paymentsEnabled(env) ? ' כל התמונות זמינות לרכישה ולהורדה דיגיטלית.' : ''}`;
  const ogImage = photos[0]?.thumbnail?.startsWith('/') ? `${base}${photos[0].thumbnail}` : photos[0]?.thumbnail || '';
  // pageTitle/pageDesc/category גולמיים כאן זה בסדר (JSON.stringify עושה escaping ל-JSON בעצמו) —
  // אבל חייבים escXml() בכל מקום שבו הם מוכנסים ל-HTML למטה (כמו ב-h1, שכבר היה עם escXml)
  const safePageTitle = escXml(pageTitle);
  const safePageDesc = escXml(pageDesc);

  const schema = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "name": pageTitle,
    "description": pageDesc,
    "url": pageUrl,
    "numberOfItems": photos.length,
    "creator": { "@type": "Person", "name": "עמית ארז", "url": base },
    "hasPart": photos.slice(0, 10).map(p => ({
      "@type": "ImageObject",
      "name": p.title || category,
      "url": `${base}/photo/${p.id}`,
      "contentUrl": p.thumbnail?.startsWith('/') ? `${base}${p.thumbnail}` : p.thumbnail,
    })),
  }).replace(/</g, '\\u003c'); // מונע פריצה מ-<script> אם title/category מכילים "</script>"

  const cards = photos.map(p => {
    const img = p.thumbnail?.startsWith('/') ? `${base}${p.thumbnail}` : p.thumbnail || '';
    const title = p.title || category;
    return `<a href="${base}/photo/${escXml(p.id)}" class="card">
      <img src="${escXml(img)}" alt="${escXml(title)}" loading="lazy" />
      <span>${escXml(title)}</span>
    </a>`;
  }).join('\n');

  const html = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safePageTitle}</title>
  <meta name="description" content="${safePageDesc}" />
  <meta property="og:site_name" content="עמית ארז צילום" />
  <meta property="og:title" content="${safePageTitle}" />
  <meta property="og:description" content="${safePageDesc}" />
  <meta property="og:type" content="website" />
  <meta property="og:url" content="${pageUrl}" />
  ${ogImage ? `<meta property="og:image" content="${escXml(ogImage)}" /><meta property="og:image:alt" content="${escXml(category)}" />` : ''}
  <meta property="og:locale" content="he_IL" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${safePageTitle}" />
  <meta name="twitter:description" content="${safePageDesc}" />
  ${ogImage ? `<meta name="twitter:image" content="${escXml(ogImage)}" />` : ''}
  <link rel="canonical" href="${pageUrl}" />
  <script type="application/ld+json">${schema}</script>
  ${GA_SNIPPET}
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;600&display=swap" rel="stylesheet">
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{background:#0a0a0a;color:#f0f0f0;font-family:'Heebo',sans-serif;padding:2rem 1rem}
    a{color:inherit;text-decoration:none}
    .back{display:inline-block;color:#c9a96e;margin-bottom:2rem;font-size:.9rem}
    .back:hover{text-decoration:underline}
    h1{font-size:2rem;font-weight:600;margin-bottom:.4rem}
    .sub{opacity:.5;font-size:.9rem;margin-bottom:2rem}
    .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
    .card{display:flex;flex-direction:column;border-radius:6px;overflow:hidden;background:#1a1a1a;transition:transform .2s}
    .card:hover{transform:translateY(-3px)}
    .card img{width:100%;aspect-ratio:4/3;object-fit:cover;display:block}
    .card span{padding:.6rem .8rem;font-size:.8rem;opacity:.8}
    .footer{margin-top:3rem;text-align:center}
    .btn{display:inline-block;background:#c9a96e;color:#0a0a0a;padding:.7rem 2rem;border-radius:4px;font-weight:600}
    .btn:hover{background:#e0c080}
  </style>
</head>
<body>
  <a class="back" href="${base}">← עמית ארז | גלריה</a>
  <main>
    <h1>צילומי ${escXml(category)}</h1>
    <p class="sub">${photos.length} תמונות · צלם: עמית ארז</p>
    <div class="grid">${cards}</div>
    <div class="footer">
      <a class="btn" href="${base}">לכל הגלריה</a>
    </div>
  </main>
</body>
</html>`;

  return htmlRes(html, 200, 'no-cache, no-store, must-revalidate');
}
export { handleCategoryPage };

// חסימת קבצים — הוסרו 4.7.2026 בשל חשש להפרת זכויות יוצרים על אמנות רחוב (מוטיב אמנותי שלם/דמות חתומה,
// כולל סגנון OBEY/Banksy) וכן לוגואים מסחריים בולטים (Jack Daniel's, Coca-Cola, Ferrari, Carlsberg).
// חסימה ברמת ה-R2 עצמה, לא רק published=0 ב-D1 —
// כדי שהקובץ לא יוגש גם אם מסונכרן מחדש מ-Drive או נגיש בקישור ישיר/cache ישן.
const BLOCKED_PHOTO_IDS = new Set([
  'f207830f-74e5-4f51-9dfb-3d0e648cddab', '4cff716d-0292-4963-85a4-524f8f051855',
  '15dcWf75qLBeeYQOHLw8q9SoYxvJiM-yJ', '1b8VjVnJmSqr5ND4JIPTGrJjIoM4as42I',
  '1MKQfhUuYBbjtM0gVvNFBDT8B8duGwQsL', '1cIOg80ARIDTH2mTGq0YABLPL1ECVSV8P',
  '1f2p8iDcaJR_LV4w_Vg_bNQ4hIHEqiQac', '1ZU1P_DTM5938hC18_Py9OZZqRob4VUTr',
  '1i-YCIhCY5-e1mleESaJtmaEScx6x5GYX', '1xp0-lpaiDPMZOacy3SqKJ34jaPZ_B4Ua',
  '1-iJPFoC4apVKsGeFa7XxpNBsJanLpn6P', '1BYeD4UV2TOwpbPjV0kmv-Gl-OQT8-ox-',
  '1aeoAauj2Exj0l-7YWujRM53fJix9SpxP', '1tIWrT18_7Wdgywd-AclcIQcYIh3bhuiR',
  '1p2zkOHA94h8rultRemwsyPMXbmxdXFvP', '174zyBopiImSouYyOt1WjpJcoSGY5-f0v',
  '1AfUVDF8p6VyVLa5GbMr0w7wX4_bzv0X2', '1xJ1JIqiGzIBZAYvU4US-EXW7Wv8IEpe7',
  '1kAf2fQlfyNxGcXB1HypjFP_zplffcAdt', '1zTt6-0LettDu0qvauEhq51Q3VF-u-wJV',
  '1OddP-ucH3-6YMj3Jq5h8yn42DTDpKWg6', '1SOUVqUKaOMGvlozKkxzQMq0r6dPuumSX',
  '1w8PifW8LEJAVXGlsGzljvF61b_G4LazJ', '1Ry-vg0OUxMC8ixGN3bzBJ2fxPMetWl_o',
  '1Rk7DVtZoe7fjlzVs6RIutNGYhzDsXyKQ', '1ADfJKqOIF1pA2DxEeWRtz3KkFuaT6Ks5',
  '1w4L8pgyd-7gbqX6ITIUn5_FmaL5nUSPp', '1vqHsXWU4S65naalXFddobDsgWnjT7Ex1',
  '1nXqUjgg5KOrU1m5yyYxbHW_JTT5ylLuN', '1VsaalztTEN45m8prBG4T_RN-kAfByDMZ',
  '1Dzrx-HH4M5K743_NY6lF_UHLW84-SQVC',
  '1QD4S-1KYrb3yTRflZnTlFvwNSapGKtzS', '720030fa-77e4-4a1e-81ff-c3df5a898a24',
  '49f8c03e-72d7-4ff9-ac7f-f76b74903ce5',
  // קטגוריית "אנגליה" — 4.7.2026: מיוריל ספורטאי מזוהה (Ian Rush), לוגו TfL Underground,
  // מוזאיקת דיוקנאות פוליטיקאים מזוהים, לוגו Standard Chartered, ומיורילים שלמים נוספים
  'cabde850-adf5-40c7-a781-78c1f75fac21', 'e378d086-84ae-42f9-9c50-24dae4718136',
  'a3c12c4b-8d79-407b-b7ec-ee229c6899bf', '378362e9-9935-4cd9-8283-13770ae75d9b',
  '66b254e9-2bc5-4b15-acb9-ded6908cc401', 'c66bc1f1-6c60-49be-80b5-2732819cd70b',
  'bd590fcf-1298-43c5-972f-6f206f103382', '62564953-4bf6-446e-b95d-1a581171475e',
  '8ea8b789-daff-4b5b-8b6a-47fb73e1b6fb', '5bb39966-c573-44c6-9679-2734588ea522',
  '3cc24f4e-91b6-4555-b564-6d097e2cdce3', '0a6068b9-f2e5-4550-9023-32fd0be447ef',
  'b24d7b53-f5be-44f9-964e-645fbb37aa84', 'd432b311-38db-4b36-a88f-0487e845ce7a',
  '27e0c832-667c-44cb-8887-07e9dab159e3', '215820bc-841c-42e4-aa8b-02cbb052b23e',
  '16-5H2k9DtEVujMvTExwnMo2fj0YQLI38', '127bJ4h4bzS-cVMO66TEjsJqFcYMcpcZb',
  '1mgqCcujLSnKlKeg4bu7XESwQHNlv11up',
]);

async function servePhoto(key, env, request) {
  const baseId = key.replace(/^thumb\//, '').replace(/\.[a-zA-Z0-9]+$/, '');
  if (BLOCKED_PHOTO_IDS.has(baseId)) {
    return new Response('Not found', { status: 404 });
  }

  const url = new URL(request.url);
  const w = parseInt(url.searchParams.get('w')) || 0;

  // Cloudflare Image Resizing — gracefully degrades if not enabled on the account
  if (w && !request.headers.get('x-no-resize')) {
    try {
      const origin = url.origin;
      const resized = await fetch(`${origin}/photos/${key}`, {
        cf: { image: { width: w, quality: 75, format: 'webp' } },
        headers: { 'x-no-resize': '1' },
      });
      if (resized.ok) {
        const headers = new Headers(resized.headers);
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        headers.set('Access-Control-Allow-Origin', '*');
        return new Response(resized.body, { headers });
      }
    } catch (_) {}
  }

  const object = await env.PHOTOS.get(key);
  if (!object) return new Response('Not found', { status: 404 });
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType || 'image/jpeg',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function handleImageProxy(request, env) {
  const urlParam = new URL(request.url).searchParams.get('url');
  if (!urlParam) return new Response('url missing', { status: 400 });
  let urlObj;
  try { urlObj = new URL(urlParam); } catch { return new Response('invalid url', { status: 400 }); }
  const allowedHosts = ['drive.google.com', 'lh3.googleusercontent.com', 'googleusercontent.com'];
  const host = urlObj.hostname;
  // בדיקת origin באמצעות פירוק URL אמיתי — לא string.startsWith, שניתן לעקוף עם
  // דומיין כמו amitphotos.com.evil.com שמתחיל באותם תווים
  const sameOrigin = urlObj.origin === new URL(request.url).origin;
  if (!sameOrigin && !allowedHosts.some(h => host === h || host.endsWith('.' + h))) {
    return new Response('domain not allowed', { status: 403 });
  }
  const res = await fetch(urlParam);
  if (!res.ok) return new Response('fetch failed', { status: res.status });
  return new Response(res.body, {
    headers: {
      'Content-Type': res.headers.get('Content-Type') || 'image/jpeg',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

// העלאת חיתוך להדפסה — נקודת קצה ציבורית שכותבת ל-R2 ומחזירה כתובת קבועה באתר.
// הקורא היחיד הוא תהליך ההזמנה בגלריה, ולכן היא סגורה כשהרכישות כבויות,
// ומקבלת רק JPEG אמיתי, בגודל סביר, ובכמות מוגבלת לכל IP.
const CROP_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
const CROP_UPLOAD_MAX_PER_HOUR = 10;
const CROP_URL_RE = /^\/photos\/crop-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;

function isJpeg(bytes) {
  return bytes.length >= 4 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
}

async function handlePrintUploadCrop(request, env) {
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!paymentsEnabled(env)) return paymentsDisabledResponse(request);

  const declared = parseInt(request.headers.get('Content-Length') || '0', 10);
  if (declared > CROP_UPLOAD_MAX_BYTES) return jsonRes({ error: 'קובץ גדול מדי' }, 413, request);

  // הגבלת קצב לכל IP — אותו דפוס כמו login_attempts / reset_attempts
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = new Date();
  try {
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS crop_upload_attempts (ip TEXT PRIMARY KEY, count INTEGER, first_attempt TEXT)'
    ).run();
    const row = await env.DB.prepare('SELECT count, first_attempt FROM crop_upload_attempts WHERE ip=?').bind(ip).first();
    if (row && (now - new Date(row.first_attempt)) < 3600 * 1000) {
      if (row.count >= CROP_UPLOAD_MAX_PER_HOUR) {
        return jsonRes({ error: 'יותר מדי העלאות. נסה שוב מאוחר יותר.' }, 429, request);
      }
      await env.DB.prepare('UPDATE crop_upload_attempts SET count=count+1 WHERE ip=?').bind(ip).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO crop_upload_attempts (ip, count, first_attempt) VALUES (?,1,?)
         ON CONFLICT(ip) DO UPDATE SET count=1, first_attempt=excluded.first_attempt`
      ).bind(ip, now.toISOString()).run();
    }
  } catch (_) {
    // בלי D1 אין הגבלת קצב — עדיף לסרב מאשר לפתוח
    return jsonRes({ error: 'שירות לא זמין' }, 503, request);
  }

  const body = await request.arrayBuffer().catch(() => null);
  if (!body || !body.byteLength) return jsonRes({ error: 'גוף ריק' }, 400, request);
  if (body.byteLength > CROP_UPLOAD_MAX_BYTES) return jsonRes({ error: 'קובץ גדול מדי' }, 413, request);
  if (!isJpeg(new Uint8Array(body, 0, Math.min(4, body.byteLength)))) {
    return jsonRes({ error: 'רק JPEG' }, 415, request);
  }
  const key = `crop-${crypto.randomUUID()}.jpg`;
  await env.PHOTOS.put(key, body, { httpMetadata: { contentType: 'image/jpeg' } });
  const origin = new URL(request.url).origin;
  return jsonRes({ url: `${origin}/photos/${key}` }, 200, request);
}

// ===== SITEMAP =====
async function handleSitemap(request, env) {
  const base = 'https://amitphotos.com';
  function absUrl(u) {
    if (!u) return '';
    return u.startsWith('http') ? u : `${base}${u.startsWith('/') ? '' : '/'}${u}`;
  }
  const now = new Date().toISOString().split('T')[0];
  function toDate(str) {
    if (!str) return now;
    const d = new Date(str);
    return isNaN(d.getTime()) ? now : d.toISOString().split('T')[0];
  }

  // דפים סטטיים — ללא hash URLs (Google מתעלם מהם)
  const staticPages = [
    { loc: '/', priority: '1.0', changefreq: 'daily' },
    { loc: '/learn/', priority: '0.8', changefreq: 'weekly' },
    { loc: '/camera/', priority: '0.9', changefreq: 'weekly' },
    { loc: '/camera/composition/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/controls/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/depth-of-field/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/dynamic-range/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/editing/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/exposure/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/filters/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/focus/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/histogram/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/landscape/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/lenses/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/light/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/macro/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/portrait/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/software/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/sports/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/types/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/visual-language/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/white-balance/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/black-and-white/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/color-channels/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/mobile/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/camera/night/', priority: '0.8', changefreq: 'monthly' },
    { loc: '/gear/', priority: '0.7', changefreq: 'monthly' },
    { loc: '/locations/', priority: '0.8', changefreq: 'weekly' },
    { loc: '/newsletter/', priority: '0.6', changefreq: 'weekly' },
    { loc: '/games/', priority: '0.7', changefreq: 'monthly' },
    { loc: '/quiz/', priority: '0.7', changefreq: 'monthly' },
    { loc: '/puzzle/', priority: '0.7', changefreq: 'monthly' },
    { loc: '/sale/', priority: '0.7', changefreq: 'weekly' },
    { loc: '/privacy/', priority: '0.3', changefreq: 'yearly' },
  ];

  // דפי קטגוריה
  let categoryUrls = [];
  try {
    const { results: cats } = await env.DB.prepare(
      'SELECT DISTINCT category, MAX(created_at) as last FROM photos WHERE published=1 AND category!=? GROUP BY category'
    ).bind('').all();
    categoryUrls = cats.map(c => `  <url>
    <loc>${base}/category/${escXml(encodeURIComponent(c.category))}</loc>
    <lastmod>${toDate(c.last)}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>`);
  } catch (_) {}

  // תמונות מ-D1
  let photoUrls = [];
  try {
    const { results } = await env.DB.prepare(
      'SELECT id, title, thumbnail, category, created_at FROM photos WHERE published=1 ORDER BY created_at DESC'
    ).all();

    photoUrls = results.map(p => {
      const lastmod = toDate(p.created_at);
      const imageTag = p.thumbnail ? `
    <image:image>
      <image:loc>${escXml(absUrl(p.thumbnail))}</image:loc>
      <image:title>${escXml(p.title || '')}</image:title>
      <image:caption>${escXml(p.category || '')}</image:caption>
    </image:image>` : '';
      return `  <url>
    <loc>${base}/photo/${escXml(p.id)}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.8</priority>${imageTag}
  </url>`;
    });
  } catch { /* DB לא זמין — sitemap ללא תמונות */ }

  const staticXml = staticPages.map(p => `  <url>
    <loc>${base}${p.loc}</loc>
    <lastmod>${now}</lastmod>
    <changefreq>${p.changefreq}</changefreq>
    <priority>${p.priority}</priority>
  </url>`).join('\n');

  // דפי ניתוח תמונות
  let learnUrls = [];
  try {
    const { results: analyses } = await env.DB.prepare(
      'SELECT a.photo_id, a.published_at FROM photo_analyses a JOIN photos p ON p.id = a.photo_id AND p.published = 1 ORDER BY a.published_at DESC'
    ).all();
    learnUrls = analyses.map(a => `  <url>
    <loc>${base}/learn/${escXml(a.photo_id)}</loc>
    <lastmod>${toDate(a.published_at)}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>
  </url>`);
  } catch (_) {}

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${staticXml}
${categoryUrls.join('\n')}
${photoUrls.join('\n')}
${learnUrls.join('\n')}
</urlset>`;

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=UTF-8',
      'Cache-Control': 'public, max-age=900, s-maxage=0',  // edge: no cache; browser: 15min
    },
  });
}

function escXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Product names scraped from Redbubble are stored already encoded (&quot;Title&quot;), so escape
// everything and then restore those entities. Entities are text in HTML and cannot open a tag.
function escProductName(name) {
  return escXml(name).replace(/&amp;(quot|amp|apos|lt|gt|#\d+|#x[0-9a-f]+);/gi, '&$1;');
}

// ===== LOCATION SPOT PAGE — SERVER-SIDE OG INJECTION =====
async function handleLocationSpotPage(request, env, slugOverride) {
  // תמיכה ב-URL נקי (/locations/{slug}/) ובURL ישן (?slug=)
  const params = new URL(request.url).searchParams;
  const slug = slugOverride || params.get('slug') || params.get('id');

  // Reject obviously invalid slugs (template literals, empty, too long)
  if (!slug || slug.length > 200 || slug.includes('${') || slug.includes('escHtml') || slug.includes('encodeURI')) {
    return new Response('Not Found', { status: 404 });
  }

  // Fetch location data
  const loc = await env.DB.prepare(
    'SELECT id, title, description, region, coordinates FROM locations WHERE id = ? AND published = 1'
  ).bind(slug).first().catch(() => null);

  // 404 for unknown slugs — prevents Google from indexing junk URLs
  if (!loc) {
    return new Response('Not Found', { status: 404 });
  }

  // Fetch the static HTML
  const assetRes = await env.ASSETS.fetch(new Request(new URL('/locations/spot/', request.url).href));
  if (!assetRes.ok) return assetRes;

  let html = await assetRes.text();

  const title = escXml(loc.title + ' | מקומות לצילום — עמית ארז');
  const desc = escXml((loc.description || '').slice(0, 160));
  const canonicalUrl = `https://amitphotos.com/locations/${encodeURIComponent(loc.id)}/`;
  const pageUrl = escXml(canonicalUrl);

  // Get cover photo
  const cover = await env.DB.prepare(
    'SELECT url FROM location_photos WHERE location_id = ? ORDER BY sort_order ASC LIMIT 1'
  ).bind(slug).first().catch(() => null);
  const imgUrl = escXml(cover?.url || 'https://amitphotos.com/assets/img/og-default.jpg');

  const locationSchema = {
    "@context": "https://schema.org",
    "@type": "TouristAttraction",
    "name": loc.title,
    "description": (loc.description || '').slice(0, 300),
    "url": canonicalUrl,
    "image": cover?.url || '',
    "inLanguage": "he",
    ...(loc.coordinates ? (() => { try { const c = JSON.parse(loc.coordinates); return c.lat && c.lng ? { "geo": { "@type": "GeoCoordinates", "latitude": c.lat, "longitude": c.lng } } : {}; } catch(_) { return {}; } })() : {}),
    "creator": { "@type": "Person", "name": "עמית ארז", "url": "https://amitphotos.com" },
    "isPartOf": { "@type": "WebSite", "name": "Amit Photos", "url": "https://amitphotos.com" }
  };

  const ogTags = `
  <link rel="canonical" href="${pageUrl}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${desc}">
  <meta property="og:url" content="${pageUrl}">
  <meta property="og:image" content="${imgUrl}">
  <meta property="og:type" content="website">
  <meta name="description" content="${desc}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${desc}">
  <meta name="twitter:image" content="${imgUrl}">
  <script type="application/ld+json">${JSON.stringify(locationSchema)}</script>`;

  html = html
    .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
    .replace(/<meta\s+name="robots"[^>]*>/gi, '')   // הסר noindex מהתבנית
    .replace(/<link\s+rel="canonical"[^>]*>/i, '')  // הסר canonical הגנרי מהתבנית הסטטית
    .replace('</head>', ogTags + '\n</head>');

  return htmlRes(html, 200, 'no-cache, no-store, must-revalidate');
}

// ===== ROBOTS.TXT =====
function handleRobots(request) {
  const base = 'https://amitphotos.com';
  const txt = `User-agent: *
Disallow: /api/
Disallow: /admin.html

User-agent: ElevenlabsCrawler
Disallow: /

Sitemap: ${base}/sitemap.xml`;

  return new Response(txt, {
    headers: {
      'Content-Type': 'text/plain; charset=UTF-8',
      'Cache-Control': 'public, max-age=86400',
    },
  });
}

// ===== NEW BADGE SETTINGS =====
async function getNewBadgeDays(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'new_badge_days'").first();
  return parseInt(row?.value || '7', 10);
}

async function handleNewBadgeSettings(request, env) {
  if (request.method === 'GET') {
    const days = await getNewBadgeDays(env);
    return jsonRes({ days }, 200, request);
  }
  if (request.method === 'POST') {
    if (!await checkAuth(request, env)) return unauth(request);
    const { days } = await request.json().catch(() => ({}));
    if (!days || isNaN(days) || days < 1) return jsonRes({ error: 'invalid days' }, 400, request);
    await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('new_badge_days', ?)").bind(String(days)).run();
    return jsonRes({ ok: true, days }, 200, request);
  }
  return jsonRes({ error: 'method not allowed' }, 405, request);
}

async function getGlobalPrices(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key='prices'").first();
  if (row?.value) {
    try { return JSON.parse(row.value); } catch {}
  }
  return { small: 19, medium: 59, large: 129 };
}

async function handlePhotoOfWeekSuggest(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const { results } = await env.DB.prepare(`
    SELECT p.id, p.title, p.thumbnail,
           COUNT(t.token) as purchase_count
    FROM photos p
    LEFT JOIN download_tokens t ON json_extract(t.photo_ids, '$[0]') = p.id
    WHERE p.published = 1
    GROUP BY p.id
    ORDER BY purchase_count ASC
  `).all();
  if (!results.length) return jsonRes({ error: 'אין תמונות זמינות' }, 404, request);
  const bottomCount = Math.max(1, Math.floor(results.length * 0.2));
  const candidates = results.slice(0, bottomCount);
  const photo = candidates[Math.floor(Math.random() * candidates.length)];
  return jsonRes({ photo: { id: photo.id, title: photo.title, thumbnail: photo.thumbnail } }, 200, request);
}

async function handlePhotoOfWeekSet(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const { photo_id } = await request.json().catch(() => ({}));
  if (!photo_id) return jsonRes({ error: 'photo_id required' }, 400, request);
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('photo_of_week_id', ?)").bind(photo_id).run();
  await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('photo_of_week_discount', '0.25')").run();
  await env.DB.prepare("DELETE FROM settings WHERE key IN ('photo_of_week_caption','photo_of_week_caption_en')").run();
  dispatchWorkflow('week-photo-social.yml', env);
  return jsonRes({ ok: true }, 200, request);
}

async function handlePhotoOfWeekClear(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  await env.DB.prepare("DELETE FROM settings WHERE key IN ('photo_of_week_id','photo_of_week_caption','photo_of_week_caption_en')").run();
  return jsonRes({ ok: true }, 200, request);
}

async function handlePhotoOfWeekCaption(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  const bearerValid = env.ADMIN_PASSWORD && authHeader === `Bearer ${env.ADMIN_PASSWORD}`;
  if (!bearerValid && !await checkAuth(request, env)) return unauth(request);
  const { caption, caption_en } = await request.json().catch(() => ({}));
  if (!caption) return jsonRes({ error: 'caption required' }, 400, request);
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('photo_of_week_caption', ?)").bind(caption).run();
  if (caption_en) await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('photo_of_week_caption_en', ?)").bind(caption_en).run();
  return jsonRes({ ok: true }, 200, request);
}

async function handleAdminPrices(request, env) {
  if (request.method === 'GET') {
    const prices = await getGlobalPrices(env);
    return jsonRes(prices, 200, request);
  }
  if (request.method === 'POST') {
    if (!await checkAuth(request, env)) return unauth(request);
    const body = await request.json().catch(() => ({}));
    const { small, medium, large } = body;
    if ([small, medium, large].some(v => isNaN(parseFloat(v)) || parseFloat(v) < 0))
      return jsonRes({ error: 'מחיר לא תקין' }, 400, request);
    const prices = { small: parseFloat(small), medium: parseFloat(medium), large: parseFloat(large) };
    await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('prices', ?)").bind(JSON.stringify(prices)).run();
    return jsonRes({ ok: true, prices }, 200, request);
  }
  return jsonRes({ error: 'method not allowed' }, 405, request);
}

async function handlePhotosReorder(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const orders = await request.json().catch(() => null);
  if (!Array.isArray(orders)) return jsonRes({ error: 'expected array [{id, sort_order}]' }, 400, request);
  for (const { id, sort_order } of orders) {
    await env.DB.prepare('UPDATE photos SET sort_order=? WHERE id=?').bind(sort_order, id).run();
  }
  return jsonRes({ ok: true, updated: orders.length }, 200, request);
}

async function handleAdminPhotoPrice(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const { photo_id, price_override } = await request.json().catch(() => ({}));
  if (!photo_id) return jsonRes({ error: 'photo_id required' }, 400, request);
  // price_override is JSON object {small, medium, large} or null
  const val = price_override === null ? null : JSON.stringify(price_override);
  await env.DB.prepare("UPDATE photos SET price_overrides = ? WHERE id = ?").bind(val, photo_id).run();
  return jsonRes({ ok: true }, 200, request);
}

async function handleAdminPhotoDimensions(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const { updates } = await request.json().catch(() => ({}));
  if (!Array.isArray(updates) || !updates.length) return jsonRes({ error: 'updates array required' }, 400, request);
  const stmt = env.DB.prepare('UPDATE photos SET width=?, height=? WHERE id=?');
  await env.DB.batch(updates.map(({ id, width, height }) => stmt.bind(width, height, id)));
  return jsonRes({ ok: true, updated: updates.length }, 200, request);
}

async function handlePhotoGenerateDescriptionEn(request, env, photoId) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  if (!env.ANTHROPIC_API_KEY) return jsonRes({ error: 'ANTHROPIC_API_KEY חסר' }, 500, request);

  await env.DB.prepare("ALTER TABLE photos ADD COLUMN description_en TEXT DEFAULT ''").run().catch(() => {});

  const photo = await env.DB.prepare('SELECT id, title, description FROM photos WHERE id=?').bind(photoId).first();
  if (!photo) return jsonRes({ error: 'לא נמצא' }, 404, request);
  if (!photo.description) return jsonRes({ error: 'אין תיאור לתרגם' }, 400, request);

  const prompt = `You are Amit Erez, an Israeli fine-art photographer. Translate the following Hebrew photo caption to natural, evocative English — first person, personal tone, not literal word-for-word.

Photo title: ${photo.title}
Hebrew caption: ${photo.description}

Return ONLY the English translation text, no quotes, no markdown, no explanation.`;

  const res = await claudeFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 500, messages: [{ role: 'user', content: prompt }] })
  });
  if (!res.ok) return jsonRes({ error: 'Claude API נכשל', status: res.status }, 502, request);

  const data = await res.json();
  const descriptionEn = (data.content?.[0]?.text || '').trim();
  if (!descriptionEn) return jsonRes({ error: 'תרגום ריק' }, 500, request);

  await env.DB.prepare('UPDATE photos SET description_en=? WHERE id=?').bind(descriptionEn, photoId).run();
  return jsonRes({ ok: true, description_en: descriptionEn }, 200, request);
}

async function handleAdminReplacePhoto(request, env, photoId) {
  if (!await checkAuth(request, env)) return unauth(request);
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return jsonRes({ error: 'empty body' }, 400, request);
  const url = new URL(request.url);
  const width  = parseInt(url.searchParams.get('width')  || '0');
  const height = parseInt(url.searchParams.get('height') || '0');
  await env.PHOTOS.put(`${photoId}.jpg`, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
  if (width && height) {
    await env.DB.prepare('UPDATE photos SET width=?, height=? WHERE id=?').bind(width, height, photoId).run();
  }
  return jsonRes({ ok: true }, 200, request);
}

async function handleUploadStory(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return jsonRes({ error: 'empty body' }, 400, request);
  const isVideo = (request.headers.get('Content-Type') || '').startsWith('video/');
  const key = isVideo ? 'story/latest.mp4' : 'story/latest.jpg';
  const contentType = isVideo ? 'video/mp4' : 'image/jpeg';
  await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType } });
  const url = `${new URL(request.url).origin}/photos/${key}`;
  return jsonRes({ url }, 200, request);
}

// Extra Instagram carousel slides for a /learn post (composition marks, camera card). Admin only; the key is
// fixed per photo and slide, so a re-run overwrites instead of piling up files.
async function handleLearnSlideUpload(request, env) {
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!await checkAuth(request, env)) return unauth(request);
  const url = new URL(request.url);
  const photo = url.searchParams.get('photo') || '';
  const n = url.searchParams.get('n') || '';
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(photo) || !/^[2-9]$/.test(n)) return jsonRes({ error: 'bad photo or slide number' }, 400, request);
  if ((request.headers.get('Content-Type') || '') !== 'image/jpeg') return jsonRes({ error: 'image/jpeg only' }, 415, request);
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > 8 * 1024 * 1024) return jsonRes({ error: 'empty or larger than 8MB' }, 400, request);
  const key = `learn/${photo}-${n}.jpg`;
  await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
  return jsonRes({ url: `${url.origin}/photos/${key}` }, 200, request);
}

async function handleAdminFeatured(request, env) {
  if (request.method === 'GET') {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='featured_ids'").first();
    const ids = row?.value ? JSON.parse(row.value).filter(Boolean) : [];
    return jsonRes({ ids }, 200, request);
  }
  if (request.method === 'POST') {
    if (!await checkAuth(request, env)) return unauth(request);
    const { ids } = await request.json().catch(() => ({}));
    if (!Array.isArray(ids)) return jsonRes({ error: 'ids array required' }, 400, request);
    await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('featured_ids', ?)").bind(JSON.stringify(ids)).run();
    return jsonRes({ ok: true }, 200, request);
  }
  return jsonRes({ error: 'method not allowed' }, 405, request);
}

async function handlePricesPage(request, env) {
  const prices = await getGlobalPrices(env);
  const html = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>מחירים — עמית צילום</title>
${GA_SNIPPET}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@300;400;600;700&family=Syne:wght@700&display=swap" rel="stylesheet">
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
body{background:#0a0a0a;color:#f0ede8;font-family:'Heebo',sans-serif;direction:rtl;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:2rem 1rem}
h1{font-family:'Syne',sans-serif;font-size:2rem;color:#c8a96e;margin-bottom:.5rem;text-align:center}
.subtitle{color:#888;margin-bottom:3rem;text-align:center;font-size:.95rem}
.cards{display:flex;gap:1.5rem;flex-wrap:wrap;justify-content:center;max-width:700px;width:100%}
.card{background:#111;border:1px solid #222;border-radius:8px;padding:2rem 1.5rem;flex:1;min-width:180px;max-width:200px;text-align:center;transition:border-color .25s}
.card:hover{border-color:#c8a96e}
.card-label{font-size:.7rem;letter-spacing:.08em;text-transform:uppercase;color:#888;margin-bottom:.75rem}
.card-size{font-family:'Syne',sans-serif;font-size:1.6rem;color:#fff;margin-bottom:.25rem}
.card-dims{font-size:.75rem;color:#888;margin-bottom:1.25rem}
.card-price{font-size:2rem;font-weight:700;color:#c8a96e}
.card-mp{font-size:.72rem;color:#888;margin-top:.3rem}
.note{margin-top:2.5rem;color:#888;font-size:.8rem;text-align:center;max-width:480px;line-height:1.6}
a.back{display:inline-flex;align-items:center;gap:.4rem;margin-top:2rem;color:#888;font-size:.85rem;text-decoration:none;transition:color .2s}
a.back:hover{color:#c8a96e}
</style>
</head>
<body>
<h1>מחירי הורדה</h1>
<p class="subtitle">קבצים דיגיטליים באיכות גבוהה — הורדה מיידית לאחר תשלום</p>
<div class="cards">
  <div class="card">
    <div class="card-label">S</div>
    <div class="card-size">קטן</div>
    <div class="card-dims">2000×1333 פיקסל</div>
    <div class="card-price">₪${prices.small}</div>
    <div class="card-mp">~6MP · הדפסה עד 10×15 ס"מ</div>
  </div>
  <div class="card">
    <div class="card-label">M</div>
    <div class="card-size">בינוני</div>
    <div class="card-dims">4000×2667 פיקסל</div>
    <div class="card-price">₪${prices.medium}</div>
    <div class="card-mp">~24MP · הדפסה 21×30 ס"מ</div>
  </div>
  <div class="card">
    <div class="card-label">L</div>
    <div class="card-size">גדול</div>
    <div class="card-dims">6000×4000 פיקסל</div>
    <div class="card-price">₪${prices.large}</div>
    <div class="card-mp">~54MP · A2 ומעלה</div>
  </div>
</div>
<p class="note">כל התמונות נמכרות לשימוש אישי בלבד. לשימוש מסחרי — <a href="/#contact" style="color:#c8a96e">צרו קשר</a>.</p>
<a class="back" href="/">← חזרה לגלריה</a>
</body>
</html>`;
  return htmlRes(html, 200, 'no-cache, no-store, must-revalidate');
}

async function handleTogglePhotoNew(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const { photo_id, is_new, title, category, url, thumbnail } = await request.json().catch(() => ({}));
  if (!photo_id) return jsonRes({ error: 'photo_id required' }, 400, request);
  const addedAt = is_new ? new Date().toISOString().split('T')[0] : null;
  const result = await env.DB.prepare(
    "UPDATE photos SET is_new = ?, added_at = CASE WHEN ? IS NOT NULL THEN ? ELSE added_at END WHERE id = ?"
  ).bind(is_new ? 1 : 0, addedAt, addedAt, photo_id).run();
  if ((result.meta?.changes ?? result.changes ?? 0) === 0 && is_new) {
    // Drive photo not yet in D1 — insert minimal record
    await env.DB.prepare(
      "INSERT OR IGNORE INTO photos (id, title, category, url, thumbnail, is_new, published, created_at) VALUES (?,?,?,?,?,1,1,datetime('now'))"
    ).bind(photo_id, title||'', category||'', url||'', thumbnail||'').run();
  }
  return jsonRes({ ok: true }, 200, request);
}

// ===== ADMIN PURCHASES =====
async function handleAdminPurchases(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const url = new URL(request.url);
  const filter = url.searchParams.get('filter') || 'all';
  const now = Math.floor(Date.now() / 1000);

  let whereClauses = [];
  if (filter === 'active')  whereClauses.push(`t.used = 0 AND t.expires_at > ${now}`);
  if (filter === 'used')    whereClauses.push(`t.used = 1`);
  if (filter === 'expired') whereClauses.push(`t.used = 0 AND t.expires_at <= ${now}`);
  const where = whereClauses.length ? `WHERE ${whereClauses[0]}` : '';

  const rows = await env.DB.prepare(`
    SELECT t.token, t.photo_ids, t.size, t.tx, t.used, t.expires_at, t.created_at,
           COALESCE(t.amount, 0) as amount,
           p.title
    FROM download_tokens t
    LEFT JOIN photos p ON json_extract(t.photo_ids, '$[0]') = p.id
    ${where}
    ORDER BY t.created_at DESC
    LIMIT 200
  `).all();

  const stats = await env.DB.prepare(`
    SELECT
      COALESCE(SUM(amount), 0) as total_revenue,
      COUNT(*) as total_purchases,
      SUM(CASE WHEN created_at >= ${now - 30*86400} THEN 1 ELSE 0 END) as this_month,
      COALESCE(SUM(CASE WHEN size='small' THEN amount ELSE 0 END), 0) as rev_small,
      COALESCE(SUM(CASE WHEN size='medium' THEN amount ELSE 0 END), 0) as rev_medium,
      COALESCE(SUM(CASE WHEN size='large' THEN amount ELSE 0 END), 0) as rev_large
    FROM download_tokens
  `).first();

  const topPhotos = await env.DB.prepare(`
    SELECT p.title, COUNT(*) as cnt, COALESCE(SUM(t.amount), 0) as revenue
    FROM download_tokens t
    LEFT JOIN photos p ON json_extract(t.photo_ids, '$[0]') = p.id
    WHERE p.title IS NOT NULL
    GROUP BY json_extract(t.photo_ids, '$[0]')
    ORDER BY cnt DESC
    LIMIT 5
  `).all();

  const dailyRev = await env.DB.prepare(`
    SELECT
      strftime('%Y-%m-%d', datetime(created_at, 'unixepoch')) as day,
      COALESCE(SUM(amount), 0) as revenue
    FROM download_tokens
    WHERE created_at >= ${now - 30*86400}
    GROUP BY day
    ORDER BY day ASC
  `).all();

  return jsonRes({
    tokens: rows.results,
    stats: { ...stats, top_photos: topPhotos.results, daily_revenue: dailyRev.results }
  }, 200, request);
}

async function handleAdminCreateToken(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const { photo_id, size } = await request.json().catch(() => ({}));
  if (!photo_id || !size) return jsonRes({ error: 'photo_id and size required' }, 400, request);
  const VALID_SIZES = ['small', 'medium', 'large'];
  if (!VALID_SIZES.includes(size)) return jsonRes({ error: 'invalid size' }, 400, request);

  const now = Math.floor(Date.now() / 1000);
  const expires = now + 30 * 86400;
  const token = crypto.randomUUID();

  await env.DB.prepare(
    'INSERT INTO download_tokens (token, photo_ids, size, tx, used, expires_at, created_at, amount) VALUES (?, ?, ?, ?, 0, ?, ?, 0)'
  ).bind(token, JSON.stringify([photo_id]), size, `MANUAL_${token.slice(0,8)}`, expires, now).run();

  const origin = new URL(request.url).origin;
  return jsonRes({ token, url: `${origin}/api/download/${token}` }, 200, request);
}

async function handleMigrateAnalyses(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS photo_analyses (
        photo_id TEXT PRIMARY KEY,
        composition_rule TEXT NOT NULL,
        secondary_rules_json TEXT NOT NULL DEFAULT '[]',
        annotations_json TEXT NOT NULL DEFAULT '[]',
        camera_json TEXT NOT NULL DEFAULT '{}',
        composition_html TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        title TEXT NOT NULL DEFAULT '',
        published_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
    return jsonRes({ ok: true, message: 'photo_analyses table ready' }, 200, request);
  } catch (e) {
    return jsonRes({ error: String(e) }, 500, request);
  }
}

async function handleAnalysesList(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  try {
    await ensureAnalysisColumns(env);
    const { results } = await env.DB.prepare(
      `SELECT a.photo_id, a.title, a.title_en, a.composition_rule, a.secondary_rules_json, a.published_at,
              a.composition_html, a.camera_json,
              p.thumbnail
       FROM photo_analyses a
       LEFT JOIN photos p ON p.id = a.photo_id
       ORDER BY a.published_at DESC`
    ).all();
    return jsonRes(results || [], 200, request);
  } catch (e) {
    return jsonRes({ error: String(e) }, 500, request);
  }
}

async function handleAnalysesGet(request, env, photoId) {
  if (!await checkAuth(request, env)) return unauth(request);
  try {
    const row = await env.DB.prepare(
      `SELECT a.*, p.thumbnail AS photo_thumbnail, p.url AS photo_url, p.title AS photo_title
       FROM photo_analyses a
       LEFT JOIN photos p ON p.id = a.photo_id
       WHERE a.photo_id = ?`
    ).bind(photoId).first();
    if (!row) return jsonRes({ error: 'לא נמצא' }, 404, request);
    return jsonRes({
      ...row,
      annotations: JSON.parse(row.annotations_json || '[]'),
      camera: JSON.parse(row.camera_json || '{}'),
      tags: JSON.parse(row.tags_json || '[]'),
    }, 200, request);
  } catch (e) {
    return jsonRes({ error: String(e) }, 500, request);
  }
}

async function handleAnalysesPublishAll(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const now = new Date().toISOString();
  await env.DB.prepare('UPDATE photo_analyses SET published_at = ?').bind(now).run();
  return jsonRes({ ok: true }, 200, request);
}

async function handleAnalysesUpdate(request, env, photoId) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'PUT') return jsonRes({ error: 'PUT only' }, 405, request);
  const body = await request.json().catch(() => ({}));
  const fields = [];
  const values = [];
  if (body.composition_rule !== undefined)    { fields.push('composition_rule = COALESCE(?, composition_rule)'); values.push(body.composition_rule || null); }
  if (body.secondary_rules !== undefined) {
    await ensureAnalysisColumns(env);
    fields.push('secondary_rules_json = ?'); values.push(JSON.stringify(cleanSecondaryRules(body.secondary_rules, body.composition_rule)));
  }
  if (body.composition_html !== undefined)    { fields.push('composition_html = ?');    values.push(body.composition_html); }
  if (body.tags_json !== undefined)           { fields.push('tags_json = ?');           values.push(body.tags_json); }
  if (body.camera_json !== undefined)         { fields.push('camera_json = ?');         values.push(body.camera_json); }
  if (body.annotations_json !== undefined)    { fields.push('annotations_json = ?');    values.push(body.annotations_json); }
  if (body.title !== undefined)               { fields.push('title = ?');               values.push(body.title); }
  if (body.published_at !== undefined)        { fields.push('published_at = ?');        values.push(body.published_at); }
  if (body.title_en !== undefined)            { fields.push('title_en = ?');            values.push(body.title_en); }
  if (body.composition_html_en !== undefined) { fields.push('composition_html_en = ?'); values.push(body.composition_html_en); }
  if (body.camera_json_en !== undefined)      { fields.push('camera_json_en = ?');      values.push(body.camera_json_en); }
  if (body.tags_json_en !== undefined)        { fields.push('tags_json_en = ?');        values.push(body.tags_json_en); }
  if (!fields.length) return jsonRes({ error: 'אין שדות לעדכון' }, 400, request);
  values.push(photoId);
  await env.DB.prepare(`UPDATE photo_analyses SET ${fields.join(', ')} WHERE photo_id = ?`).bind(...values).run();
  return jsonRes({ ok: true }, 200, request);
}

async function handleAnalysesDedup(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);

  // Fetch all analyses with photo metadata
  const { results: all } = await env.DB.prepare(`
    SELECT a.photo_id, a.published_at, a.title,
           p.r2_key, p.thumbnail
    FROM photo_analyses a
    LEFT JOIN photos p ON p.id = a.photo_id
    ORDER BY a.published_at DESC NULLS LAST
  `).all();

  const toDelete = [];
  const seenR2  = new Set();
  const seenThumb = new Set();
  const seenTitle = new Set();

  for (const row of (all || [])) {
    const key = row.r2_key && row.r2_key !== '' ? row.r2_key : null;
    const thumb = row.thumbnail && row.thumbnail !== '' ? row.thumbnail : null;
    const title = (row.title || '').trim().toLowerCase();

    const isDupe = (key && seenR2.has(key)) ||
                   (thumb && seenThumb.has(thumb)) ||
                   (title && seenTitle.has(title));

    if (isDupe) {
      toDelete.push(row.photo_id);
    } else {
      if (key)   seenR2.add(key);
      if (thumb) seenThumb.add(thumb);
      if (title) seenTitle.add(title);
    }
  }

  for (const id of toDelete) {
    await env.DB.prepare('DELETE FROM photo_analyses WHERE photo_id = ?').bind(id).run();
  }
  return jsonRes({ deleted: toDelete.length, ids: toDelete }, 200, request);
}

async function handleAnalysesDelete(request, env, photoId) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'DELETE') return jsonRes({ error: 'DELETE only' }, 405, request);
  try {
    await env.DB.prepare('DELETE FROM photo_analyses WHERE photo_id = ?').bind(photoId).run();
    return jsonRes({ ok: true }, 200, request);
  } catch (e) {
    return jsonRes({ error: String(e) }, 500, request);
  }
}

async function handleAnalysesGenerateEn(request, env, photoId) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  if (!env.ANTHROPIC_API_KEY) return jsonRes({ error: 'ANTHROPIC_API_KEY חסר' }, 500, request);

  const row = await env.DB.prepare('SELECT * FROM photo_analyses WHERE photo_id = ?').bind(photoId).first();
  if (!row) return jsonRes({ error: 'לא נמצא' }, 404, request);

  let camera = {};
  try { camera = JSON.parse(row.camera_json || '{}'); } catch (_) {}

  let annotations = [];
  try { annotations = JSON.parse(row.annotations_json || '[]'); } catch (_) {}

  const cameraStr = ['aperture','shutter','iso','focal'].map(k => {
    const c = camera[k] || {};
    return c.value ? `${k}: value="${c.value}", explanation="${c.explanation || ''}"` : '';
  }).filter(Boolean).join('\n');

  let tags = [];
  try { tags = JSON.parse(row.tags_json || '[]'); } catch (_) {}

  const annLabels = annotations
    .filter(a => a.label)
    .map((a, i) => `${i}: "${a.label.replace(/\n/g, '\\n')}"`)
    .join('\n');

  const tagsStr = tags.join(', ');

  const prompt = `You are Amit Erez, an Israeli fine-art photographer writing educational photo analyses for an international audience.
Translate the following Hebrew photography analysis to English. Write in first person, personal and inspiring tone.

Photo title: ${row.title}
Composition rule: ${row.composition_rule}

Camera settings (translate only the explanation, keep the value as-is):
${cameraStr}

Composition analysis HTML (translate text content only, preserve all HTML tags exactly):
${row.composition_html || ''}

${annLabels ? `Annotation labels on the photo (short, concise labels — keep \\n for line breaks):
${annLabels}` : ''}

${tagsStr ? `Tags (translate to short English keywords, same count):
${tagsStr}` : ''}

Return ONLY valid JSON, no markdown:
{
  "title_en": "English title",
  "camera_json_en": {
    "aperture": {"explanation":"English explanation"},
    "shutter": {"explanation":"English explanation"},
    "iso": {"explanation":"English explanation"},
    "focal": {"explanation":"English explanation"}
  },
  "composition_html_en": "<p>...translated HTML...</p>"${annLabels ? `,
  "annotation_labels_en": {"0": "English label", "1": "English label"}` : ''}${tagsStr ? `,
  "tags_en": ["tag1", "tag2", "tag3"]` : ''}
}`;

  // The English page is public: same model as the Hebrew analysis, low effort (translation, not analysis).
  const res = await anthropicFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: LEARN_MODEL, max_tokens: 3000, output_config: { effort: 'low' }, messages: [{ role: 'user', content: prompt }] })
  });
  if (!res.ok) return jsonRes({ error: 'Claude API נכשל', status: res.status }, 502, request);

  const data = await res.json();
  if (data.stop_reason === 'refusal') return jsonRes({ error: 'Claude declined the translation' }, 502, request);
  const text = claudeText(data);
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return jsonRes({ error: 'JSON לא תקין' }, 500, request);
    try { parsed = JSON.parse(match[0]); } catch { return jsonRes({ error: 'JSON לא תקין' }, 500, request); }
  }

  // Merge camera_json_en values (keep original value, add translated explanation)
  const camEnMerged = {};
  for (const k of ['aperture','shutter','iso','focal']) {
    const orig = camera[k] || {};
    const trans = (parsed.camera_json_en || {})[k] || {};
    camEnMerged[k] = { value: orig.value, explanation: trans.explanation || orig.explanation || '' };
  }

  // Merge label_en into each annotation
  const annLabelsEn = parsed.annotation_labels_en || {};
  let annIdx = 0;
  const annotationsUpdated = annotations.map(a => {
    if (!a.label) return a;
    const en = annLabelsEn[String(annIdx++)];
    return en ? { ...a, label_en: en.replace(/\\n/g, '\n') } : a;
  });

  const tagsEnJson = (parsed.tags_en && Array.isArray(parsed.tags_en) && parsed.tags_en.length)
    ? JSON.stringify(parsed.tags_en)
    : null;

  // Try to save tags_en (column may not exist yet — ignore error)
  try {
    await env.DB.prepare('ALTER TABLE photo_analyses ADD COLUMN tags_json_en TEXT DEFAULT \'[]\'').run();
  } catch (_) {}

  const updateFields = tagsEnJson
    ? 'title_en=?, composition_html_en=?, camera_json_en=?, annotations_json=?, tags_json_en=?'
    : 'title_en=?, composition_html_en=?, camera_json_en=?, annotations_json=?';
  const updateValues = tagsEnJson
    ? [parsed.title_en || row.title, parsed.composition_html_en || row.composition_html || '', JSON.stringify(camEnMerged), JSON.stringify(annotationsUpdated), tagsEnJson, photoId]
    : [parsed.title_en || row.title, parsed.composition_html_en || row.composition_html || '', JSON.stringify(camEnMerged), JSON.stringify(annotationsUpdated), photoId];

  await env.DB.prepare(`UPDATE photo_analyses SET ${updateFields} WHERE photo_id=?`).bind(...updateValues).run();

  return jsonRes({ ok: true, title_en: parsed.title_en }, 200, request);
}

async function handleAnalysesGenerate(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  if (!env.ANTHROPIC_API_KEY) return jsonRes({ error: 'ANTHROPIC_API_KEY חסר' }, 500, request);

  // Support optional photo_id in POST body for card-level analysis
  const body = await request.json().catch(() => ({}));
  const requestedPhotoId = body?.photo_id ?? null;
  // dry_run: produce the analysis and return it WITHOUT saving it (nothing becomes public until /api/analyses/save).
  const dryRun = body?.dry_run === true;
  // rule: chosen in advance (the owner picked a photo that was screened for this rule); the model explains it, it does not choose.
  const forcedRule = ANALYSIS_RULES.has(body?.rule) ? body.rule : null;
  // secondary_rules: further rules the owner chose with it (e.g. negative space + the rule of thirds); only with a chosen rule.
  const forcedSecondary = forcedRule ? cleanSecondaryRules(body?.secondary_rules, forcedRule) : [];

  let candidates;
  if (requestedPhotoId) {
    // Specific photo requested — fetch it directly (re-analysis allowed)
    const { results } = await env.DB.prepare(`
      SELECT id, title, thumbnail, url, r2_key, description, width, height
      FROM photos
      WHERE id = ?
    `).bind(requestedPhotoId).all();
    candidates = results;
    if (!candidates || candidates.length === 0) {
      return jsonRes({ error: 'תמונה לא נמצאה' }, 404, request);
    }
  } else {
    // 1. Pick 5 candidates: unanalysed, published, and not another copy of an analysed photo
    const { results } = await env.DB.prepare(`
      SELECT p.id, p.title, p.thumbnail, p.url, p.r2_key, p.description, p.width, p.height
      ${UNANALYSED_PHOTO_SQL}
      ORDER BY RANDOM()
      LIMIT 5
    `).all();
    candidates = results;
    if (!candidates || candidates.length === 0) {
      return jsonRes({ error: 'אין תמונות זמינות לניתוח' }, 404, request);
    }
  }

  // 2. The first candidate whose image Claude accepts: the original when it fits, else its thumbnail
  let chosen = null;
  let imgSource = null;
  for (const candidate of candidates) {
    imgSource = await loadPhotoImageSource(env, request, candidate);
    if (imgSource) { chosen = candidate; break; }
  }
  if (!chosen || !imgSource) {
    const dbg = candidates.map(c => ({ id: c.id, r2: c.r2_key || null, thumb: c.thumbnail || null, url: c.url || null }));
    return jsonRes({ error: 'לא נמצאה תמונה לניתוח', debug: dbg }, 404, request);
  }

  // 3a. Real camera settings: EXIF from data/photos.json (static asset). The model must use these values, never estimate them.
  const exif = await loadPhotoExif(env, request, chosen.id);
  const exifInstruction = exif
    ? `נתוני EXIF אמיתיים מהמצלמה — חובה להשתמש בערכים האלה בדיוק ב-value, אסור לשנות או להעריך אחרים:
${EXIF_KEYS.map(k => `- ${EXIF_LABELS_HE[k]}: ${exif[k] || UNKNOWN_EXIF_VALUE}`).join('\n')}
אם ערך מופיע כ-"${UNKNOWN_EXIF_VALUE}", כתוב בדיוק "${UNKNOWN_EXIF_VALUE}" ב-value. ההסבר (explanation) חייב להתאים לערך האמיתי ולא להזכיר מספר אחר.`
    : `אין נתוני EXIF לתמונה הזו. בכל value של camera_analysis כתוב בדיוק "${UNKNOWN_EXIF_VALUE}" — אסור להמציא מספרים. בהסבר אפשר לתאר מה ניתן לראות (חדות, רעש, טשטוש תנועה) בלי לנקוב בערך.`;

  // 3. Ask Claude sonnet for composition rule selection + full analysis
  const analysisRes = await anthropicFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: LEARN_MODEL,
      max_tokens: 4096,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: imgSource },
          { type: 'text', text: `אתה מורה לצילום כותב מדריך לצלמן מתחיל על התמונה הזו.

כותרת: ${chosen.title || ''}
תיאור: ${chosen.description || ''}

${forcedRule && forcedSecondary.length
  ? `הצלם כבר קבע שהתמונה משלבת כמה חוקים: החוק המרכזי ${forcedRule}, ולצידו ${forcedSecondary.join(' ו-')}. הסבר את התמונה לפי החוקים האלה בלבד, ובעיקר איך הם עובדים יחד. ב-composition_rule כתוב בדיוק "${forcedRule}" וב-secondary_rules בדיוק ${JSON.stringify(forcedSecondary)}. אם חוק מתקיים רק בערך — תאר זאת בכנות.`
  : forcedRule
  ? `החוק שהתמונה מדגימה כבר נקבע: ${forcedRule}. הסבר את התמונה לפי החוק הזה בלבד, ב-composition_rule כתוב בדיוק "${forcedRule}", ב-secondary_rules כתוב [], ואם יש סטיות מהחוק — תאר אותן בכנות.`
  : `בחר את חוק הצילום המרכזי שהתמונה מדגימה הכי ברור מתוך: rule_of_thirds, symmetry, leading_lines, golden_ratio, framing, negative_space.
צלמים משלבים לעתים כמה חוקים בתמונה אחת (למשל מרחב שלילי רחב שבתוכו הנושא יושב על קו שליש). אם עוד חוק אחד או שניים מתקיימים בבירור ותורמים לתמונה — רשום אותם ב-secondary_rules (בלי החוק המרכזי). אם לא — השאר רשימה ריקה. אל תוסיף חוק רק כי הוא מתקיים בערך.`}

נתח את התמונה לפי מה שמצולם בפועל. מיקום הנושא בפריים, סימטריה וקווי שליש — רק לפי מה שרואים בתמונה עצמה.

לפני שאתה כותב, קרא את התמונה כמו צלם מקצועי, בסדר הזה:
1. לאן העין הולכת ראשונה ומה הנושא הראשי. משקל חזותי נקבע לפי גודל, ניגוד, צבע חם או רווי, בידוד, ופנים או טקסט — לא לפי האזור הבהיר ביותר.
2. איפה הנושא הראשי נמצא בפריים, באחוזים משמאל לימין ומלמעלה למטה. השתמש באותם מספרים ב-annotations ובטקסט.
3. האור: כיוון ואיכות (רך או קשה). שעה ביום רק אם היא ברורה מהתמונה.
4. המבנה: קווים, מסגרות, חזרתיות, הפרדת הנושא מהרקע, עומק.
5. הסוג: שפוט לפי הסטנדרט של הז'אנר (נוף, ארכיטקטורה, טבע, רחוב, מאקרו).
אל תכפה את החוק: אם הוא מתקיים רק בערך, כתוב זאת במפורש (למשל "הנושא קרוב לקו השליש הימני אך לא עליו"). אל תמציא מה שלא רואים (מזג אוויר, כוונת הצלם, ציוד, מיקום). משפט זהיר ונכון עדיף על משפט מרשים ושגוי.
${exifInstruction}

החזר JSON בלבד (ללא markdown), בדיוק במבנה הזה:
{
  "composition_rule": "שם_החוק",
  "secondary_rules": [],
  "annotations": [
    {"x_pct": 0-100, "y_pct": 0-100, "label": "שורה1\\nשורה2", "anchor": "left|right|top|bottom"}
  ],
  "camera_analysis": {
    "aperture": {"value": "f/X.X", "explanation": "הסבר קצר בעברית — מה הצמצם הזה משיג בתמונה הספציפית הזו (לא תמיד בוקה — אם הכל חד, הסבר למה צמצם סגור)"},
    "shutter":  {"value": "1/XXXs", "explanation": "הסבר קצר בעברית"},
    "iso":      {"value": "XXX",    "explanation": "הסבר קצר בעברית"},
    "focal":    {"value": "XXXmm",  "explanation": "הסבר קצר בעברית"}
  },
  "composition_html": "<p><strong>כותרת:</strong> טקסט ראשון...</p><p><strong>כותרת:</strong> טקסט שני...</p><p><strong>כותרת:</strong> טקסט שלישי...</p>",
  "tags": ["תג1", "תג2", "תג3", "תג4"]
}

חוקים:
- annotations: 3-5 נקודות שמדגימות את חוק הצילום. ב-leading_lines: זהה את נקודת המגוז — הנקודה שאליה מתכנסים קווי הפרספקטיבה בתמונה הזו (קו גג, קו מדרכה, קו תחתית בניינים). קבע את מיקומה לפי המקום שבו הקווים נפגשים בפועל, לא לפי הנחה מראש. אם הקווים לא מתכנסים לנקודה בתוך הפריים, אל תוסיף נקודת מגוז. אם יש נקודה כזו, הוסף אותה עם label "נקודת מגוז", והשאר 2-3 נקודות על אלמנטים חשובים. הקוד יצייר את קווי הפרספקטיבה אוטומטית. בחוקים אחרים: נקודות על אלמנטים רלוונטיים. כשיש secondary_rules: עד 6 נקודות, ולפחות נקודה אחת לכל חוק
- composition_html כשיש חוק אחד בלבד: בדיוק 3 פסקאות עם <strong> בתחילת כל אחת — פסקה 1: מה חוק הקומפוזיציה ואיך הוא מופיע בתמונה הזו ספציפית; פסקה 2: מה עוד מעניין בתמונה מבחינה ויזואלית; פסקה 3: מה הצלמן המתחיל יכול ללמוד מזה
- composition_html כשיש secondary_rules: בדיוק 4 פסקאות עם <strong> בתחילת כל אחת — פסקה 1: החוק המרכזי ואיך הוא מופיע בתמונה; פסקה 2: החוק או החוקים הנוספים — איפה כל אחד נראה בפריים, ואיך החוקים עובדים יחד: מה כל אחד תורם ולמה השילוב חזק יותר מכל חוק לבד (למשל: המרחב השלילי מבודד את הנושא, וקו השליש נותן לו מקום מאוזן בתוך המרחב במקום שיטבע במרכזו); פסקה 3: מה עוד מעניין בתמונה מבחינה ויזואלית; פסקה 4: מה הצלמן המתחיל יכול ללמוד מהשילוב ואיך לתרגל אותו
- tags: 4-6 מילים קצרות בעברית
- הכל בעברית` }
        ]
      }]
    })
  }, TOOL_ANALYSIS);
  if (!analysisRes.ok) {
    const analysisErr = await analysisRes.text().catch(() => '');
    return jsonRes({ error: `Claude API error (analysis) ${analysisRes.status}: ${analysisErr.slice(0, 300)}` }, 502, request);
  }

  let analysis;
  try {
    const analysisJson = await analysisRes.json();
    const raw = analysisJson.content?.[0]?.text?.trim() || '{}';
    analysis = JSON.parse(raw.replace(/```json\n?|\n?```/g, ''));
  } catch (e) {
    return jsonRes({ error: 'Failed to parse Claude response: ' + String(e) }, 502, request);
  }

  if (typeof analysis.composition_html !== 'string' || analysis.composition_html.trim().length < 20) {
    return jsonRes({ error: 'ANALYSIS_INCOMPLETE', detail: 'composition_html missing or too short' }, 502, request);
  }

  // The stored camera values are always the real EXIF (or "unknown"), whatever the model wrote.
  analysis.camera_analysis = enforceExifValues(analysis.camera_analysis, exif);

  if (forcedRule) analysis.composition_rule = forcedRule;

  // 4. Save to D1 (skipped for a dry run: the owner approves first)
  const rule = ANALYSIS_RULES.has(analysis.composition_rule) ? analysis.composition_rule : 'rule_of_thirds';
  const secondaryRules = forcedRule ? forcedSecondary : cleanSecondaryRules(analysis.secondary_rules, rule);
  if (dryRun) {
    return jsonRes({
      ok: true,
      dry_run: true,
      photo_id: chosen.id,
      title: chosen.title,
      thumbnail: chosen.thumbnail || chosen.url,
      composition_rule: rule,
      secondary_rules: secondaryRules,
      tags: analysis.tags || [],
      composition_html: analysis.composition_html || '',
      annotations: analysis.annotations || [],
      camera_analysis: analysis.camera_analysis || {},
      exif_used: !!exif,
      learn_url: `https://amitphotos.com/learn/${chosen.id}`,
    }, 200, request);
  }
  await ensureAnalysisColumns(env);
  const now = new Date().toISOString();
  await env.DB.prepare(`
    INSERT OR REPLACE INTO photo_analyses
      (photo_id, composition_rule, secondary_rules_json, annotations_json, camera_json, composition_html, tags_json, title, published_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    chosen.id,
    rule,
    JSON.stringify(secondaryRules),
    JSON.stringify(analysis.annotations || []),
    JSON.stringify(analysis.camera_analysis || {}),
    analysis.composition_html || '',
    JSON.stringify(analysis.tags || []),
    chosen.title || '',
    now
  ).run();

  // 5. Return for social posting
  return jsonRes({
    ok: true,
    photo_id: chosen.id,
    title: chosen.title,
    thumbnail: chosen.thumbnail || chosen.url,
    composition_rule: rule,
    secondary_rules: secondaryRules,
    tags: analysis.tags || [],
    composition_html: analysis.composition_html || '',
    learn_url: `https://amitphotos.com/learn/${chosen.id}`,
  }, 200, request);
}

// ----- Claude calls for the learn analyses: structured output (a forced tool with a JSON schema) + one retry -----
// The model's answer arrives as a validated object instead of free text, so a quote inside Hebrew text can no longer
// break the JSON. To keep the callers unchanged the answer is handed back as a text block holding that object.
const RULE_ENUM = ['rule_of_thirds', 'symmetry', 'leading_lines', 'golden_ratio', 'framing', 'negative_space'];
const ANNOTATIONS_SCHEMA = { type: 'array', items: { type: 'object', properties: { x_pct: { type: 'number' }, y_pct: { type: 'number' }, label: { type: 'string' }, anchor: { type: 'string', enum: ['left', 'right', 'top', 'bottom'] } }, required: ['x_pct', 'y_pct', 'label', 'anchor'] } };
const CAMERA_FIELD = { type: 'object', properties: { value: { type: 'string' }, explanation: { type: 'string' } }, required: ['value', 'explanation'] };
const SECONDARY_RULES_SCHEMA = { type: 'array', items: { type: 'string', enum: RULE_ENUM } };
const TOOL_ANALYSIS = { name: 'photo_analysis', description: 'The composition analysis of the photo', input_schema: { type: 'object', properties: {
  composition_rule: { type: 'string', enum: RULE_ENUM }, secondary_rules: SECONDARY_RULES_SCHEMA, annotations: ANNOTATIONS_SCHEMA,
  camera_analysis: { type: 'object', properties: { aperture: CAMERA_FIELD, shutter: CAMERA_FIELD, iso: CAMERA_FIELD, focal: CAMERA_FIELD } },
  composition_html: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } },
}, required: ['composition_rule', 'secondary_rules', 'annotations', 'camera_analysis', 'composition_html', 'tags'] } };
const TOOL_VERIFY = { name: 'claim_check', description: 'Every visual claim judged against the photo', input_schema: { type: 'object', properties: {
  claims: { type: 'array', items: { type: 'object', properties: { claim: { type: 'string' }, verdict: { type: 'string', enum: ['supported', 'contradicted', 'uncertain'] }, reason: { type: 'string' } }, required: ['claim', 'verdict', 'reason'] } },
  rule_fits: { type: 'boolean' }, rule_reason: { type: 'string' }, suggested_rule: { type: ['string', 'null'] },
  // one verdict per secondary rule of the analysis (empty when it has none)
  secondary_check: { type: 'array', items: { type: 'object', properties: { rule: { type: 'string', enum: RULE_ENUM }, fits: { type: 'boolean' }, reason: { type: 'string' } }, required: ['rule', 'fits', 'reason'] } },
}, required: ['claims', 'rule_fits', 'rule_reason'] } };
const TOOL_REVISE = { name: 'revised_analysis', description: 'The rewritten analysis', input_schema: { type: 'object', properties: {
  composition_rule: { type: 'string', enum: RULE_ENUM }, secondary_rules: SECONDARY_RULES_SCHEMA, composition_html: { type: 'string' }, annotations: ANNOTATIONS_SCHEMA, tags: { type: 'array', items: { type: 'string' } },
}, required: ['composition_rule', 'composition_html', 'annotations', 'tags'] } };
const TOOL_SCREEN = { name: 'rule_screen', description: 'Whether the photo clearly demonstrates a composition rule', input_schema: { type: 'object', properties: {
  rule: { type: ['string', 'null'] }, also: SECONDARY_RULES_SCHEMA, clarity: { type: 'number' }, reason: { type: 'string' },
}, required: ['rule', 'clarity', 'reason'] } };
const TOOL_MARKS = { name: 'marks_check', description: 'Every numbered mark checked against what its label names', input_schema: { type: 'object', properties: {
  marks: { type: 'array', items: { type: 'object', properties: { index: { type: 'number' }, on_target: { type: 'boolean' }, x_pct: { type: 'number' }, y_pct: { type: 'number' }, reason: { type: 'string' } }, required: ['index', 'on_target', 'x_pct', 'y_pct', 'reason'] } },
}, required: ['marks'] } };
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504, 529]);
// Models sometimes hand back an array or object field as a JSON STRING inside the tool input ("claims": "[{...}]").
// Parse such fields back according to the schema, recursively for nested objects.
function normalizeToolInput(value, schema) {
  if (!schema || value === null || value === undefined) return value;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (typeof value === 'string' && (types.includes('array') || types.includes('object'))) {
    try { value = JSON.parse(value); } catch (_) { return value; }
  }
  if (Array.isArray(value) && schema.items) return value.map(item => normalizeToolInput(item, schema.items));
  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    const out = { ...value };
    for (const [key, sub] of Object.entries(schema.properties)) if (key in out) out[key] = normalizeToolInput(out[key], sub);
    return out;
  }
  if (typeof value === 'string' && types.includes('number') && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  if (typeof value === 'string' && types.includes('boolean') && (value === 'true' || value === 'false')) return value === 'true';
  return value;
}

// Current Claude models (Opus 5.5, Sonnet 5.5, Haiku 5.5) always think before they answer, and the thinking counts
// toward max_tokens; temperature/top_p/top_k are rejected. This puts every request body in that shape: an explicit
// effort, room for the thinking on top of the reply budget, and server-side fallback where the model has it.
const CLAUDE_THINKING_ROOM = 8000;
const CLAUDE_NON_STREAMING_CAP = 16000;
const CLAUDE_FALLBACK_BETA = 'server-side-fallback-2026-07-01';
function prepareClaudeBody(body, effort = 'medium') {
  for (const key of ['temperature', 'top_p', 'top_k']) delete body[key];
  if (body.thinking && body.thinking.type !== 'adaptive') delete body.thinking;
  body.output_config = { ...(body.output_config || {}), effort: body.output_config?.effort || effort };
  const reply = Number(body.max_tokens) || 4096;
  body.max_tokens = Math.max(reply, Math.min(reply + CLAUDE_THINKING_ROOM, CLAUDE_NON_STREAMING_CAP));
  const fallback = !String(body.model || '').startsWith('claude-haiku');
  if (fallback) body.fallbacks = 'default';
  return fallback;
}
// Text blocks only: an answer can open with thinking blocks, which carry no text.
function claudeText(data) {
  return ((data?.content || []).filter(c => c && (c.type === 'text' || c.type === undefined) && typeof c.text === 'string').map(c => c.text).join('\n')).trim();
}
function jsonError(error, status = 502) {
  return new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });
}

async function anthropicFetch(url, init, tool) {
  const parsed = JSON.parse(init.body);
  if (tool) {
    // A forced tool_choice is rejected by the current models: offer the one tool and ask for it in the prompt.
    parsed.tools = [tool];
    parsed.tool_choice = { type: 'auto' };
    const last = [...(parsed.messages || [])].reverse().find(m => m && m.role === 'user');
    const ask = `Answer only by calling the ${tool.name} tool.`;
    if (last && Array.isArray(last.content)) last.content.push({ type: 'text', text: ask });
    else if (last) last.content = `${last.content}\n\n${ask}`;
  }
  const headers = { ...(init.headers || {}) };
  if (prepareClaudeBody(parsed)) headers['anthropic-beta'] = CLAUDE_FALLBACK_BETA;
  const body = JSON.stringify(parsed);
  let res, data, use;
  // auto does not guarantee the tool call: one more request when the answer has neither the call nor any text
  // (a JSON answer written as text is still parsed and validated by the caller, as before).
  for (let call = 0; call < (tool ? 2 : 1); call++) {
    for (let attempt = 0; attempt < 2; attempt++) {
      res = await fetch(url, { ...init, headers, body });
      if (!RETRYABLE_STATUS.has(res.status) || attempt === 1) break;
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    if (!res.ok || !tool) return res;
    data = await res.json().catch(() => null);
    // An answer cut off by the token limit is incomplete: report it instead of using a half-filled object.
    if (data?.stop_reason === 'max_tokens') return jsonError('max_tokens');
    if (data?.stop_reason === 'refusal') return jsonError(`refusal: ${data?.stop_details?.category || 'unknown'}`);
    use = (data?.content || []).find(c => c && c.type === 'tool_use' && c.name === tool.name);
    if (use || claudeText(data)) break;
  }
  const text = use ? JSON.stringify(normalizeToolInput(use.input, tool.input_schema)) : claudeText(data);
  return new Response(JSON.stringify({ ...(data || {}), content: [{ type: 'text', text }] }), { status: res.status, headers: { 'content-type': 'application/json' } });
}

// Every other Claude call in the worker (locations, newsletter, translations, Pinterest titles) goes through
// claudeFetch. Each caller names a tier (haiku / sonnet / opus, often an old model id); it runs on the current
// model of that tier, so a model change is one line here. The answer comes back in the shape the callers read:
// thinking blocks removed (so content[0] is the text or tool call), a refusal or an empty answer as an error status.
const CLAUDE_MODELS = { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' };
function currentClaudeModel(model) {
  const id = String(model || '');
  const tier = ['haiku', 'sonnet', 'opus'].find(t => id.includes(t));
  return tier ? CLAUDE_MODELS[tier] : id;
}
async function claudeFetch(url, init) {
  const parsed = JSON.parse(init.body);
  parsed.model = currentClaudeModel(parsed.model);
  if (parsed.tool_choice && ['tool', 'any'].includes(parsed.tool_choice.type)) {
    // Forced tool_choice is rejected by the current models: auto, and the tool named in the prompt.
    const name = parsed.tool_choice.name || parsed.tools?.[0]?.name;
    parsed.tool_choice = { type: 'auto' };
    const last = [...(parsed.messages || [])].reverse().find(m => m && m.role === 'user');
    const ask = `Answer only by calling the ${name} tool.`;
    if (last && Array.isArray(last.content)) last.content.push({ type: 'text', text: ask });
    else if (last) last.content = `${last.content}\n\n${ask}`;
  }
  const headers = { ...(init.headers || {}) };
  if (prepareClaudeBody(parsed, parsed.model.startsWith('claude-haiku') ? 'low' : 'medium')) {
    headers['anthropic-beta'] = [headers['anthropic-beta'], CLAUDE_FALLBACK_BETA].filter(Boolean).join(',');
  }
  const body = JSON.stringify(parsed);
  let res;
  for (let attempt = 0; attempt < 2; attempt++) {
    res = await fetch(url, { ...init, headers, body });
    if (!RETRYABLE_STATUS.has(res.status) || attempt === 1) break;
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  if (!res.ok) return res;
  const data = await res.json().catch(() => null);
  if (!data) return jsonError('invalid Claude response');
  if (data.stop_reason === 'refusal') return jsonError(`refusal: ${data.stop_details?.category || 'unknown'}`);
  const content = (data.content || []).filter(c => c && c.type !== 'thinking' && c.type !== 'redacted_thinking');
  if (!content.length) return jsonError(`empty Claude answer (stop_reason: ${data.stop_reason})`);
  return new Response(JSON.stringify({ ...data, content }), { status: res.status, headers: { 'content-type': 'application/json' } });
}
export { claudeFetch, currentClaudeModel };

// ----- real EXIF for the learn analyses (data/photos.json is a public static asset) -----
const EXIF_KEYS = ['aperture', 'shutter', 'iso', 'focal'];
const EXIF_LABELS_HE = { aperture: 'צמצם', shutter: 'מהירות תריס', iso: 'ISO', focal: 'מרחק מוקד' };
const UNKNOWN_EXIF_VALUE = 'לא ידוע';
function formatExif(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  const aperture = Number(raw.aperture), shutter = Number(raw.shutter), iso = Number(raw.iso), focal = Number(raw.focal);
  if (aperture > 0) out.aperture = `f/${Math.round(aperture * 10) / 10}`;
  if (shutter > 0) out.shutter = shutter < 1 ? `1/${Math.round(1 / shutter)}s` : `${Math.round(shutter * 10) / 10}s`;
  if (iso > 0) out.iso = String(Math.round(iso));
  if (focal > 0) out.focal = `${Math.round(focal)}mm`;
  return Object.keys(out).length ? out : null;
}
async function loadPhotoExif(env, request, photoId) {
  try {
    if (!env.ASSETS) return null;
    const res = await env.ASSETS.fetch(new Request(new URL('/data/photos.json', request.url).toString()));
    if (!res.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data) ? data : (data.photos || []);
    return formatExif(list.find(p => p && p.id === photoId)?.exif);
  } catch (_) {
    return null;
  }
}
function enforceExifValues(camera, exif) {
  const source = camera && typeof camera === 'object' && !Array.isArray(camera) ? camera : {};
  const out = {};
  for (const key of EXIF_KEYS) {
    const explanation = typeof source[key]?.explanation === 'string' ? source[key].explanation : '';
    out[key] = { value: (exif && exif[key]) || UNKNOWN_EXIF_VALUE, explanation };
  }
  return out;
}

// Saves an analysis that the owner approved after a dry run (admin only). Validates the shape and the text: nothing that
// could carry script or markup beyond simple paragraphs is stored.
const ANALYSIS_RULES = new Set(['rule_of_thirds', 'symmetry', 'leading_lines', 'golden_ratio', 'framing', 'negative_space']);
const ANNOTATION_ANCHORS = new Set(['left', 'right', 'top', 'bottom']);

// A photo often uses more than one rule (a wide negative space in which the subject sits on a third line).
// composition_rule stays the MAIN rule; secondary_rules holds up to two more, each valid and different from it.
const MAX_SECONDARY_RULES = 2;
function cleanSecondaryRules(value, primary) {
  const list = Array.isArray(value) ? value : (typeof value === 'string' && value.trim() ? value.split(',') : []);
  const out = [];
  for (const item of list) {
    const rule = String(item ?? '').trim();
    if (ANALYSIS_RULES.has(rule) && rule !== primary && !out.includes(rule)) out.push(rule);
  }
  return out.slice(0, MAX_SECONDARY_RULES);
}
function parseSecondaryRules(json) {
  try { const list = JSON.parse(json || '[]'); return Array.isArray(list) ? list.filter(r => ANALYSIS_RULES.has(r)) : []; } catch (_) { return []; }
}
// "מרחב שלילי + חוק השליש": the main rule first.
function analysisRuleLabel(row, labels) {
  return [row.composition_rule, ...parseSecondaryRules(row.secondary_rules_json)].filter(Boolean).map(r => labels[r] || r).join(' + ');
}
// Columns added after the table was created. Tried once per database binding; "duplicate column" means it is there.
const analysisColumnsReady = new WeakSet();
async function ensureAnalysisColumns(env) {
  if (!env?.DB || analysisColumnsReady.has(env.DB)) return;
  for (const sql of [
    "ALTER TABLE photo_analyses ADD COLUMN tags_json_en TEXT DEFAULT '[]'",
    "ALTER TABLE photo_analyses ADD COLUMN secondary_rules_json TEXT NOT NULL DEFAULT '[]'",
  ]) {
    try { await env.DB.prepare(sql).run(); } catch (_) { /* already there */ }
  }
  analysisColumnsReady.add(env.DB);
}
function validateAnalysisPayload(body) {
  const fail = reason => ({ ok: false, reason });
  if (!body || typeof body !== 'object') return fail('BODY_INVALID');
  if (typeof body.photo_id !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(body.photo_id)) return fail('PHOTO_ID_INVALID');
  if (!ANALYSIS_RULES.has(body.composition_rule)) return fail('RULE_INVALID');
  const secondary = body.secondary_rules ?? [];
  if (!Array.isArray(secondary) || secondary.length > MAX_SECONDARY_RULES ||
      cleanSecondaryRules(secondary, body.composition_rule).length !== secondary.length) return fail('SECONDARY_RULES_INVALID');
  const html = body.composition_html;
  if (typeof html !== 'string' || html.length < 20 || html.length > 6000) return fail('HTML_LENGTH');
  if (/<\s*(script|iframe|object|embed|style|link|img|svg|form)|javascript:/i.test(html)) return fail('HTML_UNSAFE');
  if (/<[a-z0-9]+\s[^>]*>/i.test(html)) return fail('HTML_ATTRIBUTES');
  if ((html.match(/<\/?([a-z0-9]+)/gi) || []).some(tag => !/^<\/?(p|strong|em|br)$/i.test(tag))) return fail('HTML_TAGS');
  if (!Array.isArray(body.tags) || body.tags.length > 8 || body.tags.some(t => typeof t !== 'string' || t.length > 40)) return fail('TAGS_INVALID');
  const annotations = body.annotations ?? [];
  if (!Array.isArray(annotations) || annotations.length > 8) return fail('ANNOTATIONS_INVALID');
  for (const a of annotations) {
    if (!a || typeof a.label !== 'string' || a.label.length > 80 || !ANNOTATION_ANCHORS.has(a.anchor) ||
        !Number.isFinite(a.x_pct) || !Number.isFinite(a.y_pct) || a.x_pct < 0 || a.x_pct > 100 || a.y_pct < 0 || a.y_pct > 100) return fail('ANNOTATION_INVALID');
  }
  const camera = body.camera_analysis ?? {};
  if (!camera || typeof camera !== 'object' || Array.isArray(camera)) return fail('CAMERA_INVALID');
  for (const key of Object.keys(camera)) {
    const c = camera[key];
    if (!['aperture', 'shutter', 'iso', 'focal'].includes(key) || !c || typeof c.value !== 'string' || c.value.length > 20 ||
        (c.explanation !== undefined && (typeof c.explanation !== 'string' || c.explanation.length > 500))) return fail('CAMERA_INVALID');
  }
  return { ok: true, annotations, camera, secondary };
}

async function handleAnalysesSave(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  const body = await request.json().catch(() => null);
  const check = validateAnalysisPayload(body);
  if (!check.ok) return jsonRes({ error: 'ANALYSIS_INVALID', reason: check.reason }, 400, request);
  const photo = await env.DB.prepare('SELECT id, title FROM photos WHERE id = ?').bind(body.photo_id).first();
  if (!photo) return jsonRes({ error: 'PHOTO_NOT_FOUND' }, 404, request);
  await ensureAnalysisColumns(env);
  const now = new Date().toISOString();
  await env.DB.prepare(`
    INSERT OR REPLACE INTO photo_analyses
      (photo_id, composition_rule, secondary_rules_json, annotations_json, camera_json, composition_html, tags_json, title, published_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    photo.id, body.composition_rule, JSON.stringify(check.secondary), JSON.stringify(check.annotations), JSON.stringify(check.camera),
    body.composition_html, JSON.stringify(body.tags), photo.title || '', now
  ).run();
  return jsonRes({ ok: true, photo_id: photo.id, learn_url: `https://amitphotos.com/learn/${photo.id}` }, 200, request);
}

// ----- second check: a separate, sceptical pass that tests every visual claim against the picture (admin only) -----
// Nothing is saved. Used by the approval gate before the owner is asked, and usable for a corrected analysis too.
const CLAIM_VERDICTS = new Set(['supported', 'contradicted', 'uncertain']);
// One model for the weekly /learn flow (screen, write, check, repair): reading where things sit in a photo is the
// hard part, and the weekly volume is a handful of calls. anthropicFetch offers each call its one tool (tool_choice auto).
const LEARN_MODEL = 'claude-opus-5-5';
// A second model for the retry when LEARN_MODEL returns no claims.
const VERIFY_FALLBACK_MODEL = 'claude-sonnet-5-5';

// Claude rejects an image over 8000px on a side or over 5 MB; base64 adds a third, so 3.75 MB of file is the most that fits.
const CLAUDE_IMAGE_MAX_BYTES = 3.75 * 1024 * 1024;
const CLAUDE_IMAGE_MAX_SIDE = 8000;

// Photos that have no analysis and are not another copy of an analysed photo. The same picture is often in D1 twice
// (an admin upload under a UUID and the Drive import under the Drive id): different id and r2_key, same title.
const UNANALYSED_PHOTO_SQL = `
  FROM photos p
  LEFT JOIN photo_analyses a ON a.photo_id = p.id
  WHERE a.photo_id IS NULL AND p.published = 1 AND p.r2_key IS NOT NULL AND p.r2_key != '' AND p.width > 0
    AND p.r2_key NOT IN (SELECT p2.r2_key FROM photos p2 INNER JOIN photo_analyses a2 ON a2.photo_id = p2.id WHERE p2.r2_key IS NOT NULL AND p2.r2_key != '')
    AND COALESCE(TRIM(p.title), '') NOT IN (
      SELECT TRIM(p3.title) FROM photos p3 INNER JOIN photo_analyses a3 ON a3.photo_id = p3.id WHERE TRIM(COALESCE(p3.title, '')) != ''
      UNION SELECT TRIM(a4.title) FROM photo_analyses a4 WHERE TRIM(COALESCE(a4.title, '')) != '')`;

async function loadPhotoImageSource(env, request, photo) {
  const toB64 = (buf) => {
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  };
  const fromObject = async (obj, limit) => (obj && obj.size <= limit)
    ? { type: 'base64', media_type: obj.httpMetadata?.contentType || 'image/jpeg', data: toB64(await obj.arrayBuffer()) } : null;
  // The original only when Claude accepts its size in pixels; a larger one goes through its thumbnail.
  const fullFits = !(Number(photo.width) >= CLAUDE_IMAGE_MAX_SIDE || Number(photo.height) >= CLAUDE_IMAGE_MAX_SIDE);
  if (photo.r2_key && env.PHOTOS && fullFits) {
    const source = await fromObject(await env.PHOTOS.get(photo.r2_key), CLAUDE_IMAGE_MAX_BYTES);
    if (source) return source;
  }
  const imgUrl = photo.thumbnail || photo.url;
  if (imgUrl && imgUrl.startsWith('/photos/') && env.PHOTOS) {
    const source = await fromObject(await env.PHOTOS.get(imgUrl.slice('/photos/'.length)), CLAUDE_IMAGE_MAX_BYTES);
    if (source) return source;
  }
  if (imgUrl) {
    try {
      const resp = await fetch(imgUrl.startsWith('/') ? new URL(request.url).origin + imgUrl : imgUrl);
      if (resp.ok) {
        const buf = await resp.arrayBuffer();
        if (buf.byteLength <= CLAUDE_IMAGE_MAX_BYTES) return { type: 'base64', media_type: resp.headers.get('content-type') || 'image/jpeg', data: toB64(buf) };
      }
    } catch (_) { /* reported below */ }
  }
  return null;
}

async function handleAnalysesVerify(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  if (!env.ANTHROPIC_API_KEY) return jsonRes({ error: 'ANTHROPIC_API_KEY missing' }, 500, request);
  const body = await request.json().catch(() => null);
  if (!body || typeof body.photo_id !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(body.photo_id)) return jsonRes({ error: 'PHOTO_ID_INVALID' }, 400, request);
  if (!ANALYSIS_RULES.has(body.composition_rule)) return jsonRes({ error: 'RULE_INVALID' }, 400, request);
  if (typeof body.composition_html !== 'string' || body.composition_html.length < 20 || body.composition_html.length > 6000) return jsonRes({ error: 'HTML_LENGTH' }, 400, request);
  const photo = await env.DB.prepare('SELECT id, title, r2_key, thumbnail, url, width, height FROM photos WHERE id = ?').bind(body.photo_id).first();
  if (!photo) return jsonRes({ error: 'PHOTO_NOT_FOUND' }, 404, request);
  const image = await loadPhotoImageSource(env, request, photo);
  if (!image) return jsonRes({ error: 'IMAGE_NOT_AVAILABLE' }, 502, request);

  const secondary = cleanSecondaryRules(body.secondary_rules, body.composition_rule);
  const text = body.composition_html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const prompt = 'אתה עורך צילום ספקן. תפקידך למצוא טעויות בניתוח שנכתב על התמונה הזו, לא לשבח אותו.\n\n'
    + 'חוק הקומפוזיציה המרכזי שנבחר: ' + body.composition_rule + '\n'
    + (secondary.length ? 'חוקים נוספים שהניתוח טוען שמשתלבים בתמונה: ' + secondary.join(', ') + '\n' : '')
    + 'טקסט הניתוח:\n' + text + '\n\n'
    + 'פרק את הטקסט לטענות עובדתיות על מה שרואים בתמונה (מיקום הנושא בפריים, סימטריה, השתקפות, קווים, אור, צבע, עומק, חלוקת הפריים). '
    + 'לכל טענה קבע לפי התמונה בלבד: supported (נכון בבירור), contradicted (שגוי או מוגזם באופן מהותי), uncertain (אי אפשר לקבוע). '
    + 'היה מחמיר: "משתקף בשלמות" כשרוב החלק התחתון אינו השתקפות הוא contradicted; "במרכז" כשהנושא בצד הוא contradicted. '
    + 'קבע גם אם החוק המרכזי באמת מתאים לתמונה (rule_fits).'
    + (secondary.length ? ' ובנפרד, לכל אחד מהחוקים הנוספים, קבע ב-secondary_check אם הוא באמת מתקיים בתמונה ותורם לה — חוק שמתקיים רק בערך מקבל fits false.' : '')
    + '\n\nהחזר JSON בלבד, בלי markdown:\n'
    + '{"claims":[{"claim":"הטענה בקצרה","verdict":"supported|contradicted|uncertain","reason":"נימוק קצר לפי מה שרואים"}],'
    + '"rule_fits":true,"rule_reason":"נימוק קצר","suggested_rule":"rule_of_thirds|symmetry|leading_lines|golden_ratio|framing|negative_space"'
    + (secondary.length ? ',"secondary_check":[{"rule":"...","fits":true,"reason":"נימוק קצר"}]' : '') + '}';
  const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  // An empty or unreadable answer is retried once on the model this check used before LEARN_MODEL.
  let parsed, claims = [], failure = null;
  for (const model of [LEARN_MODEL, VERIFY_FALLBACK_MODEL]) {
    const res = await anthropicFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 3000, messages: [{ role: 'user', content: [{ type: 'image', source: image }, { type: 'text', text: prompt }] }] }),
    }, TOOL_VERIFY);
    if (!res.ok) return jsonRes({ error: 'CLAUDE_VERIFY_FAILED', status: res.status }, 502, request);
    try {
      const raw = ((await res.json()).content?.[0]?.text || '').trim();
      const json = raw.replace(/```json\n?|\n?```/g, '');
      parsed = JSON.parse(json.match(/\{[\s\S]*\}/)?.[0] || json);
    } catch (_) {
      failure = { error: 'VERIFY_PARSE_FAILED', detail: model };
      continue;
    }
    claims = (Array.isArray(parsed.claims) ? parsed.claims : []).slice(0, 15).map(c => ({
      claim: clip(c?.claim, 200),
      verdict: CLAIM_VERDICTS.has(c?.verdict) ? c.verdict : 'uncertain',
      reason: clip(c?.reason, 240),
    })).filter(c => c.claim);
    if (claims.length) break;
    failure = { error: 'VERIFY_EMPTY', detail: model + ': claims was ' + (Array.isArray(parsed.claims) ? 'an empty array' : typeof parsed.claims) };
  }
  if (!claims.length) return jsonRes(failure, 502, request);
  const ruleFits = parsed.rule_fits === true;
  // Only verdicts on the rules the analysis claims; a claimed rule the check skipped stays unjudged (fits: null).
  const verdicts = Array.isArray(parsed.secondary_check) ? parsed.secondary_check : [];
  const secondaryCheck = secondary.map(rule => {
    const v = verdicts.find(item => item && item.rule === rule);
    return { rule, fits: v ? v.fits === true : null, reason: clip(v?.reason, 240) };
  });
  return jsonRes({
    ok: true,
    photo_id: photo.id,
    claims,
    contradicted: claims.filter(c => c.verdict === 'contradicted').length,
    uncertain: claims.filter(c => c.verdict === 'uncertain').length,
    rule_fits: ruleFits,
    rule_reason: clip(parsed.rule_reason, 240),
    suggested_rule: ANALYSIS_RULES.has(parsed.suggested_rule) ? parsed.suggested_rule : null,
    secondary_check: secondaryCheck,
  }, 200, request);
}

// ----- one repair round: rewrite an analysis after the second check found claims the picture contradicts (admin only) -----
// Nothing is saved; the caller checks the revised text again before the owner is asked. Camera values are not touched here.
async function handleAnalysesRevise(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  if (!env.ANTHROPIC_API_KEY) return jsonRes({ error: 'ANTHROPIC_API_KEY missing' }, 500, request);
  const body = await request.json().catch(() => null);
  if (!body || typeof body.photo_id !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(body.photo_id)) return jsonRes({ error: 'PHOTO_ID_INVALID' }, 400, request);
  if (!ANALYSIS_RULES.has(body.composition_rule)) return jsonRes({ error: 'RULE_INVALID' }, 400, request);
  if (typeof body.composition_html !== 'string' || body.composition_html.length < 20 || body.composition_html.length > 6000) return jsonRes({ error: 'HTML_LENGTH' }, 400, request);
  const problems = (Array.isArray(body.problems) ? body.problems : [])
    .filter(p => p && typeof p.claim === 'string').slice(0, 15)
    .map(p => ({ claim: String(p.claim).slice(0, 200), reason: String(p.reason || '').slice(0, 240) }));
  // lock_rule: the owner chose the rule; the rewrite keeps it whatever the second check suggested.
  const lockRule = body.lock_rule === true;
  const ruleProblem = body.rule_fits === false && !lockRule;
  const secondary = cleanSecondaryRules(body.secondary_rules, body.composition_rule);
  // Secondary rules the second check found absent: dropped by the rewrite unless the owner chose them.
  const unfitSecondary = lockRule ? [] : (Array.isArray(body.secondary_check) ? body.secondary_check : [])
    .filter(v => v && v.fits === false && secondary.includes(v.rule))
    .map(v => ({ rule: v.rule, reason: String(v.reason || '').slice(0, 240) }));
  if (!problems.length && !ruleProblem && !unfitSecondary.length) return jsonRes({ error: 'NOTHING_TO_REVISE' }, 400, request);
  const photo = await env.DB.prepare('SELECT id, title, r2_key, thumbnail, url, width, height FROM photos WHERE id = ?').bind(body.photo_id).first();
  if (!photo) return jsonRes({ error: 'PHOTO_NOT_FOUND' }, 404, request);
  const image = await loadPhotoImageSource(env, request, photo);
  if (!image) return jsonRes({ error: 'IMAGE_NOT_AVAILABLE' }, 502, request);

  const suggested = ANALYSIS_RULES.has(body.suggested_rule) ? body.suggested_rule : null;
  const text = body.composition_html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const keptSecondary = secondary.filter(rule => !unfitSecondary.some(v => v.rule === rule));
  const prompt = 'אתה מורה לצילום. ניתוח שנכתב על התמונה הזו נבדק מולה, ונמצאו בו טעויות. כתוב אותו מחדש כך שכל טענה תהיה נכונה לפי מה שרואים בתמונה.\n\n'
    + 'חוק הקומפוזיציה המרכזי שנבחר: ' + body.composition_rule + '\n'
    + (secondary.length ? 'חוקים נוספים שהניתוח משלב: ' + secondary.join(', ') + '\n' : '')
    + (lockRule && secondary.length ? 'החוקים האלה נקבעו על ידי הצלם — אסור לשנות אותם. ב-composition_rule כתוב בדיוק ' + body.composition_rule + ' וב-secondary_rules בדיוק ' + JSON.stringify(secondary) + '.\n' : '')
    + (lockRule && !secondary.length ? 'החוק הזה נקבע על ידי הצלם — אסור לשנות אותו. ב-composition_rule כתוב בדיוק ' + body.composition_rule + '.\n' : '')
    + (ruleProblem ? 'החוק המרכזי אינו מתאים לתמונה' + (body.rule_reason ? ' (' + String(body.rule_reason).slice(0, 240) + ')' : '') + '. בחר חוק שבאמת מתאים' + (suggested ? ' — ההמלצה היא ' + suggested : '') + '.\n' : '')
    + (unfitSecondary.length ? 'החוקים הנוספים האלה לא נמצאו בתמונה — הסר אותם מ-secondary_rules ומהטקסט: ' + unfitSecondary.map(v => v.rule + (v.reason ? ' (' + v.reason + ')' : '')).join('; ') + '.\n' : '')
    + 'הטקסט הקודם:\n' + text + '\n\n'
    + (problems.length ? 'הטענות שנמצאו שגויות:\n' + problems.map(p => '- ' + p.claim + ' — ' + p.reason).join('\n') + '\n\n' : '')
    + 'כללים: אל תחזור על הטענות השגויות ואל תנסח אותן מחדש באופן אחר; אם אינך בטוח — אל תטען. אל תכתוב מספרי מצלמה. '
    + 'מיקום, סימטריה, השתקפויות, שמיים ואור — רק לפי מה שגלוי בתמונה. '
    + 'composition_html: בעברית, רק התגים p ו-strong, כל פסקה <p><strong>כותרת:</strong> טקסט</p>. '
    + 'כשנשאר חוק אחד בלבד — בדיוק 3 פסקאות; כשנשארו חוקים נוספים — בדיוק 4 פסקאות, והשנייה מסבירה איך החוקים עובדים יחד. '
    + 'annotations: 3-6 נקודות שמדגימות את החוקים (x_pct, y_pct בין 0 ל-100, label קצר, anchor אחד מ-left|right|top|bottom). tags: 4-6 מילים בעברית.\n\n'
    + 'החזר JSON בלבד, בלי markdown: {"composition_rule":"...","secondary_rules":' + JSON.stringify(lockRule ? secondary : keptSecondary) + ',"composition_html":"<p>...</p>","annotations":[...],"tags":[...]}';
  const res = await anthropicFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: LEARN_MODEL, max_tokens: 4096, messages: [{ role: 'user', content: [{ type: 'image', source: image }, { type: 'text', text: prompt }] }] }),
  }, TOOL_REVISE);
  if (!res.ok) return jsonRes({ error: 'CLAUDE_REVISE_FAILED', status: res.status }, 502, request);
  let revised;
  try {
    const raw = ((await res.json()).content?.[0]?.text || '').trim();
    const json = raw.replace(/```json\n?|\n?```/g, '');
    revised = JSON.parse(json.match(/\{[\s\S]*\}/)?.[0] || json);
  } catch (_) {
    return jsonRes({ error: 'REVISE_PARSE_FAILED' }, 502, request);
  }
  const revisedRule = lockRule ? body.composition_rule : revised.composition_rule;
  const candidate = {
    photo_id: photo.id,
    composition_rule: revisedRule,
    // never a rule the check found absent, never one the analysis did not have before
    secondary_rules: lockRule ? secondary : cleanSecondaryRules(revised.secondary_rules ?? keptSecondary, revisedRule).filter(r => keptSecondary.includes(r)),
    composition_html: revised.composition_html,
    tags: Array.isArray(revised.tags) ? revised.tags.slice(0, 8) : [],
    annotations: Array.isArray(revised.annotations) ? revised.annotations.slice(0, 8) : [],
    camera_analysis: {},
  };
  const check = validateAnalysisPayload(candidate);
  if (!check.ok) return jsonRes({ error: 'REVISE_INVALID', reason: check.reason }, 502, request);
  return jsonRes({
    ok: true,
    photo_id: photo.id,
    composition_rule: candidate.composition_rule,
    secondary_rules: candidate.secondary_rules,
    composition_html: candidate.composition_html,
    annotations: check.annotations,
    tags: candidate.tags,
  }, 200, request);
}

// ----- marks check: every numbered mark tested against what its label names (admin only) -----
// The model placed marks beside what they name (stamens on the red petal, "silhouettes" on empty ground). The caller
// (the approval gate) draws the photo with a 10% grid and the numbered marks, so positions are read off the grid
// instead of guessed. Nothing is saved: the caller moves the marks and checks them once more.
const MARKS_IMAGE_MAX_B64 = 4 * 1024 * 1024;
async function handleAnalysesCheckMarks(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  if (!env.ANTHROPIC_API_KEY) return jsonRes({ error: 'ANTHROPIC_API_KEY missing' }, 500, request);
  const body = await request.json().catch(() => null);
  if (!body || typeof body.photo_id !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(body.photo_id)) return jsonRes({ error: 'PHOTO_ID_INVALID' }, 400, request);
  const marks = Array.isArray(body.annotations) ? body.annotations : [];
  if (!marks.length || marks.length > 8 || marks.some(a => !a || typeof a.label !== 'string' || !Number.isFinite(a.x_pct) || !Number.isFinite(a.y_pct))) {
    return jsonRes({ error: 'ANNOTATIONS_INVALID' }, 400, request);
  }
  const grid = body.grid_image;
  // a base64 JPEG (it starts /9j/), the photo with the grid and the numbered marks drawn by the caller
  if (typeof grid !== 'string' || grid.length > MARKS_IMAGE_MAX_B64 || !grid.startsWith('/9j/') || !/^[A-Za-z0-9+/]+=*$/.test(grid)) {
    return jsonRes({ error: 'GRID_IMAGE_INVALID' }, 400, request);
  }
  const photo = await env.DB.prepare('SELECT id FROM photos WHERE id = ?').bind(body.photo_id).first();
  if (!photo) return jsonRes({ error: 'PHOTO_NOT_FOUND' }, 404, request);
  const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const list = marks.map((a, i) => `${i + 1}. (x=${Math.round(a.x_pct)}, y=${Math.round(a.y_pct)}) ${clip(a.label, 80)}`).join('\n');
  const prompt = 'על התמונה מסומנות נקודות ממוספרות (עיגולים צהובים) של ניתוח קומפוזיציה, ומעליה רשת: כל קו תכלת הוא 10%, '
    + 'והמספרים בשוליים הם אחוזים מהשמאל (x) ומלמעלה (y).\n'
    + 'לכל נקודה יש תווית שאומרת על מה היא אמורה להצביע:\n' + list + '\n\n'
    + 'לכל נקודה קבע לפי מה שרואים ולפי הרשת אם העיגול יושב על מה שהתווית מתארת (on_target). '
    + 'תווית של עצם (ראש, פרח, אבקנים, השתקפות, דמות) — העיגול חייב להיות על העצם עצמו, לא לידו. '
    + 'תווית של אזור (רקע, מרחב שלילי, שמיים) — בתוך האזור, במקום שאין בו דבר אחר. '
    + 'תווית של קו (קו שליש, קו אופק, ציר, קו המים) — על הקו. '
    + 'כשהעיגול לא במקום, תן ב-x_pct וב-y_pct (0 עד 100) את מרכז הדבר הנכון, לפי קווי הרשת. כשהוא במקום, החזר את המיקום הקיים. '
    + 'החזר את כל הנקודות, כל אחת עם המספר שלה ב-index ונימוק קצר ב-reason.';
  const res = await anthropicFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: LEARN_MODEL, max_tokens: 2000, messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: grid } }, { type: 'text', text: prompt },
    ] }] }),
  }, TOOL_MARKS);
  if (!res.ok) return jsonRes({ error: 'CLAUDE_MARKS_FAILED', status: res.status }, 502, request);
  let parsed;
  try {
    const raw = ((await res.json()).content?.[0]?.text || '').trim();
    const json = raw.replace(/```json\n?|\n?```/g, '');
    parsed = JSON.parse(json.match(/\{[\s\S]*\}/)?.[0] || json);
  } catch (_) {
    return jsonRes({ error: 'MARKS_PARSE_FAILED' }, 502, request);
  }
  const answers = Array.isArray(parsed?.marks) ? parsed.marks : [];
  if (!answers.length) return jsonRes({ error: 'MARKS_EMPTY' }, 502, request);
  const pct = (v, fallback) => (Number.isFinite(Number(v)) ? Math.round(Math.min(100, Math.max(0, Number(v))) * 10) / 10 : fallback);
  // One answer per mark, in the marks' order; a mark the model skipped stays where it is, unjudged (on_target: null).
  const out = marks.map((mark, i) => {
    const a = answers.find(item => item && Number(item.index) === i + 1);
    if (!a) return { index: i + 1, on_target: null, x_pct: mark.x_pct, y_pct: mark.y_pct, reason: '' };
    const onTarget = a.on_target === true ? true : (a.on_target === false ? false : null);
    return {
      index: i + 1,
      on_target: onTarget,
      x_pct: onTarget === false ? pct(a.x_pct, mark.x_pct) : mark.x_pct,
      y_pct: onTarget === false ? pct(a.y_pct, mark.y_pct) : mark.y_pct,
      reason: clip(a.reason, 240),
    };
  });
  return jsonRes({ ok: true, photo_id: photo.id, marks: out, off_target: out.filter(m => m.on_target === false).length }, 200, request);
}

// ----- weekly pick: screen a few unanalysed photos and propose the ones that CLEARLY demonstrate a rule (admin only) -----
// Nothing is saved. The owner picks one of the proposals; the analysis is then written for that photo and that rule.
async function handleAnalysesCandidates(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  if (!env.ANTHROPIC_API_KEY) return jsonRes({ error: 'ANTHROPIC_API_KEY missing' }, 500, request);
  const body = await request.json().catch(() => ({}));
  const count = Math.min(Math.max(parseInt(body?.count, 10) || 3, 1), 5);
  const pool = Math.min(Math.max(parseInt(body?.pool, 10) || 8, count), 12);
  // Photos proposed in recent weeks (sent by the weekly job) are not proposed again.
  const exclude = (Array.isArray(body?.exclude) ? body.exclude : []).filter(id => typeof id === 'string' && /^[A-Za-z0-9_-]{6,80}$/.test(id)).slice(0, 100);
  const minClarity = Number.isFinite(Number(body?.min_clarity)) ? Math.min(Math.max(Number(body.min_clarity), 0), 1) : 0.7;
  const { results } = await env.DB.prepare(`
    SELECT p.id, p.title, p.thumbnail, p.url, p.r2_key, p.width, p.height
    ${UNANALYSED_PHOTO_SQL}
      AND p.id NOT IN (SELECT value FROM json_each(?))
    ORDER BY RANDOM()
    LIMIT ?
  `).bind(JSON.stringify(exclude), pool).all();
  const prompt = 'אתה עורך צילום מחמיר. האם התמונה הזו מדגימה בצורה ברורה ומובהקת אחד מחוקי הקומפוזיציה האלה: rule_of_thirds, symmetry, leading_lines, golden_ratio, framing, negative_space? '
    + 'אם אף חוק לא מודגם בבירור (למשל הנושא קרוב למרכז בלי סימטריה אמיתית), החזר rule null. clarity בין 0 ל-1: 0.9 ומעלה רק כשתלמיד מתחיל יזהה את החוק מיד. '
    + 'שפוט לפי הנושא הראשי (לאן העין הולכת ראשונה) ומיקומו בפריים, לא לפי תחושה כללית. חוק שמתקיים רק בערך מקבל clarity מתחת ל-0.7. '
    + 'reason: משפט אחד בעברית שמתאר מה בדיוק בתמונה מדגים את החוק (מיקום, קווים, מסגרת). '
    + 'also: אם בנוסף לחוק המרכזי מתקיימים בבירור עוד חוק אחד או שניים מהרשימה (למשל מרחב שלילי יחד עם חוק השליש) — רשום אותם, בלי החוק המרכזי; '
    + 'רק חוק שתלמיד מתחיל יזהה מיד. אחרת רשימה ריקה. כשיש כמה חוקים, ה-reason מתאר גם איך הם משתלבים. '
    + 'החזר JSON בלבד: {"rule":"..."|null,"also":[],"clarity":0.0,"reason":"..."}';
  const screened = [];
  for (const photo of results || []) {
    const image = await loadPhotoImageSource(env, request, photo);
    if (!image) continue;
    try {
      const res = await anthropicFetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: LEARN_MODEL, max_tokens: 600, messages: [{ role: 'user', content: [{ type: 'image', source: image }, { type: 'text', text: prompt }] }] }),
      }, TOOL_SCREEN);
      if (!res.ok) continue;
      const raw = ((await res.json()).content?.[0]?.text || '').trim();
      const parsed = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] || raw);
      const clarity = Number(parsed.clarity);
      if (!ANALYSIS_RULES.has(parsed.rule) || !Number.isFinite(clarity) || clarity < minClarity) continue;
      screened.push({
        photo_id: photo.id,
        title: photo.title || '',
        thumbnail: photo.thumbnail || photo.url || '',
        rule: parsed.rule,
        secondary_rules: cleanSecondaryRules(parsed.also, parsed.rule),
        clarity: Math.round(Math.min(clarity, 1) * 100) / 100,
        reason: String(parsed.reason || '').replace(/\s+/g, ' ').trim().slice(0, 240),
      });
    } catch (_) { /* a photo the model could not judge is simply not proposed */ }
  }
  screened.sort((a, b) => b.clarity - a.clarity);
  return jsonRes({ ok: true, screened: (results || []).length, candidates: screened.slice(0, count) }, 200, request);
}

// ===== LEARN INDEX =====
const RULE_LABELS = {
  rule_of_thirds: 'חוק השליש',
  symmetry: 'סימטריה',
  leading_lines: 'קווים מובילים',
  golden_ratio: 'יחס הזהב',
  framing: 'מסגור',
  negative_space: 'מרחב שלילי',
};
const RULE_LABELS_EN = {
  rule_of_thirds: 'Rule of Thirds',
  symmetry: 'Symmetry',
  leading_lines: 'Leading Lines',
  golden_ratio: 'Golden Ratio',
  framing: 'Framing',
  negative_space: 'Negative Space',
};

async function handleLearnIndex(env, request) {
  // Ensure the later columns (tags_json_en, secondary_rules_json) exist
  await ensureAnalysisColumns(env);

  const PAGE_SIZE = 12;
  const page = Math.max(1, parseInt(new URL(request.url).searchParams.get('page') || '1', 10));
  const offset = (page - 1) * PAGE_SIZE;

  const { results: [{ total }] } = await env.DB.prepare(
    `SELECT COUNT(*) as total FROM photo_analyses a JOIN photos p ON p.id = a.photo_id AND p.published = 1`
  ).all().catch(() => ({ results: [{ total: 0 }] }));

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);

  const { results: analyses } = await env.DB.prepare(
    `SELECT a.photo_id, a.title, a.title_en, a.composition_rule, a.secondary_rules_json, a.tags_json, a.tags_json_en, a.published_at,
            p.thumbnail
     FROM photo_analyses a
     JOIN photos p ON p.id = a.photo_id AND p.published = 1
     ORDER BY a.published_at DESC
     LIMIT ? OFFSET ?`
  ).bind(PAGE_SIZE, (currentPage - 1) * PAGE_SIZE).all().catch(() => ({ results: [] }));

  const cards = (analyses || []).map(a => {
    const thumb = a.thumbnail || '';
    const ruleLabelHe = analysisRuleLabel(a, RULE_LABELS);
    const ruleLabelEn = analysisRuleLabel(a, RULE_LABELS_EN);
    const titleEn = a.title_en || a.title;
    const tagsHe = JSON.parse(a.tags_json || '[]').slice(0, 3);
    const tagsEn = JSON.parse(a.tags_json_en || '[]').slice(0, 3);
    const tags = tagsHe.map((t, i) => {
      const en = tagsEn[i];
      return en
        ? `<span class="tag"><span class="lang-he">${escXml(t)}</span><span class="lang-en" style="display:none">${escXml(en)}</span></span>`
        : `<span class="tag">${escXml(t)}</span>`;
    }).join('');
    const date = a.published_at ? a.published_at.slice(0, 10) : '';
    return `<a class="learn-card" href="/learn/${escXml(a.photo_id)}">
      <img src="${escXml(thumb)}" alt="${escXml(a.title)}" loading="lazy">
      <div class="learn-card-body">
        <div class="learn-card-rule" data-he="${escXml(ruleLabelHe)}" data-en="${escXml(ruleLabelEn)}">${escXml(ruleLabelHe)}</div>
        <div class="learn-card-title" data-he="${escXml(a.title)}" data-en="${escXml(titleEn)}">${escXml(a.title)}</div>
        <div class="learn-card-tags">${tags}</div>
        <div class="learn-card-date">${escXml(date)}</div>
      </div>
    </a>`;
  }).join('\n');

  const empty = analyses.length === 0
    ? '<p style="text-align:center;color:var(--muted);padding:4rem" data-he="הניתוח הראשון יפורסם בקרוב — חזרו מחר!" data-en="First analysis coming soon — check back tomorrow!">הניתוח הראשון יפורסם בקרוב — חזרו מחר!</p>'
    : '';

  // Share preview: the newest analysis on this page that has an image
  const shareItem = (analyses || []).find(a => a.thumbnail);
  const shareImage = shareItem ? new URL(shareItem.thumbnail, 'https://amitphotos.com').href : '';
  const shareTags = shareItem ? `
<meta property="og:image" content="${escXml(shareImage)}">
<meta property="og:image:alt" content="${escXml(shareItem.title)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${escXml(shareImage)}">` : '';

  const canonicalUrl = currentPage === 1 ? 'https://amitphotos.com/learn/' : `https://amitphotos.com/learn/?page=${currentPage}`;
  const prevLink = currentPage > 1 ? `<link rel="prev" href="https://amitphotos.com/learn/${currentPage === 2 ? '' : `?page=${currentPage - 1}`}">` : '';
  const nextLink = currentPage < totalPages ? `<link rel="next" href="https://amitphotos.com/learn/?page=${currentPage + 1}">` : '';

  const pagination = totalPages > 1 ? `
<nav class="pagination" aria-label="pagination">
  ${currentPage > 1 ? `<a class="pag-btn" href="/learn/${currentPage === 2 ? '' : `?page=${currentPage - 1}`}" data-he="← הקודם" data-en="← Prev">← הקודם</a>` : '<span class="pag-btn pag-disabled" data-he="← הקודם" data-en="← Prev">← הקודם</span>'}
  <span class="pag-info" data-he="עמוד ${currentPage} מתוך ${totalPages}" data-en="Page ${currentPage} of ${totalPages}">עמוד ${currentPage} מתוך ${totalPages}</span>
  ${currentPage < totalPages ? `<a class="pag-btn" href="/learn/?page=${currentPage + 1}" data-he="הבא →" data-en="Next →">הבא →</a>` : '<span class="pag-btn pag-disabled" data-he="הבא →" data-en="Next →">הבא →</span>'}
</nav>` : '';

  const html = `<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${currentPage === 1 ? 'ניתוח תמונות' : `ניתוח תמונות — עמוד ${currentPage}`} — Amit Photos</title>
<meta name="description" content="ניתוח צילומי מעמיק של תמונות אמנות — חוק השליש, בוקה, קומפוזיציה. מדריך לצלמן מתחיל.">
<meta property="og:title" content="📸 ניתוח תמונות | Amit Photos">
<meta property="og:description" content="ניתוח צילומי מעמיק — חוקי קומפוזיציה, הגדרות מצלמה, ופירוש כל בחירה של הצלם.">
<meta property="og:type" content="website">
<meta property="og:url" content="https://amitphotos.com/learn/">
<meta property="og:locale" content="he_IL">
<meta property="og:locale:alternate" content="en_US">${shareTags}
<link rel="canonical" href="${canonicalUrl}">
${prevLink}
${nextLink}
${GA_SNIPPET}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;600;700&family=Syne:wght@700&family=Frank+Ruhl+Libre:wght@400;500&display=swap" rel="stylesheet">
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#f5f1e9;--surface:#fffdf9;--surface2:#f0ebe0;--border:#ded8ce;--accent:#7a5c3f;--text:#302d28;--muted:#645f57}
body{font-family:'Heebo',sans-serif;background:var(--bg);color:var(--text);direction:rtl;min-height:100vh;padding:0 0 4rem}
.page-hero{text-align:center;padding:2.5rem 1.25rem 1.5rem}
.page-hero h1{font-family:'Frank Ruhl Libre',Georgia,serif;font-weight:500;font-size:1.8rem;color:var(--accent);margin-bottom:.5rem}
.page-hero p{color:var(--muted);font-size:.9rem;max-width:380px;margin:0 auto}
.grid{display:grid;grid-template-columns:1fr;gap:1rem;padding:1.25rem;max-width:900px;margin:0 auto}
@media(min-width:520px){.grid{grid-template-columns:1fr 1fr}}
@media(min-width:800px){.grid{grid-template-columns:1fr 1fr 1fr}}
.learn-card{background:var(--surface);border:1px solid var(--border);border-radius:12px;overflow:hidden;text-decoration:none;color:inherit;transition:border-color .2s,transform .15s;display:flex;flex-direction:column}
.learn-card:hover{border-color:var(--accent);transform:translateY(-3px)}
.learn-card img{width:100%;aspect-ratio:4/3;object-fit:cover;background:var(--surface2)}
.learn-card-body{padding:.75rem}
.learn-card-rule{font-size:.7rem;color:var(--accent);background:rgba(122,92,63,.1);border:1px solid rgba(122,92,63,.25);border-radius:4px;display:inline-block;padding:2px 7px;margin-bottom:.4rem}
.learn-card-title{font-family:'Frank Ruhl Libre',Georgia,serif;font-weight:500;font-size:.95rem;color:var(--text);margin-bottom:.4rem}
.learn-card-tags{display:flex;flex-wrap:wrap;gap:3px;margin-bottom:.3rem}
.tag{font-size:.65rem;color:var(--muted);background:var(--surface2);border:1px solid var(--border);border-radius:4px;padding:1px 5px}
.learn-card-date{font-size:.65rem;color:var(--muted)}
.back-link{text-align:center;padding:1rem}
.back-link a{color:var(--accent);font-size:.85rem;text-decoration:none}
.learn-affiliate{max-width:900px;margin:1rem auto;padding:0 1.25rem}
.learn-affiliate-inner{background:linear-gradient(135deg,rgba(122,92,63,.08),rgba(122,92,63,.03));border:1px solid rgba(122,92,63,.3);border-radius:14px;padding:1.1rem 1.4rem;display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}
.learn-affiliate-text{}
.learn-affiliate-title{font-family:'Frank Ruhl Libre',Georgia,serif;font-weight:500;font-size:.9rem;color:var(--accent);margin-bottom:.25rem}
.learn-affiliate-desc{font-size:.78rem;color:var(--muted)}
.learn-affiliate-btn{flex-shrink:0;background:var(--accent);color:#fffdf9;font-weight:700;font-size:.8rem;padding:.5rem 1.1rem;border-radius:8px;text-decoration:none;white-space:nowrap;transition:background .15s}
.learn-affiliate-btn:hover{background:#654a30}
.pagination{display:flex;align-items:center;justify-content:center;gap:1rem;padding:1.5rem 1.25rem}
.pag-btn{background:var(--surface);border:1px solid var(--border);color:var(--accent);font-size:.85rem;padding:.5rem 1.1rem;border-radius:8px;text-decoration:none;transition:border-color .2s}
.pag-btn:hover{border-color:var(--accent)}
.pag-disabled{background:transparent;border:1px solid var(--border);color:var(--muted);cursor:default}
.pag-info{font-size:.8rem;color:var(--muted)}
</style>
<link rel="stylesheet" href="/assets/css/guide-cream.css?v=645d1432">
<script src="/assets/js/nav.js" defer></script>
<script src="/assets/js/share.js" defer></script>
</head>
<body>
<div class="page-hero">
  <h1 data-he="ניתוח תמונות" data-en="Photo Analysis">ניתוח תמונות</h1>
  <p data-he="ניתוח צילומי מעמיק — חוקי קומפוזיציה, הגדרות מצלמה, ומה הצלם חשב" data-en="Deep photographic analysis — composition rules, camera settings, and the photographer's vision">ניתוח צילומי מעמיק — חוקי קומפוזיציה, הגדרות מצלמה, ומה הצלם חשב</p>
</div>
<div class="grid">${cards}${empty}</div>
${pagination}
<div class="learn-affiliate">
  <div class="learn-affiliate-inner">
    <div class="learn-affiliate-text">
      <div class="learn-affiliate-title" data-he="רוצה לערוך כמו הצלמים שניתחת?" data-en="Want to edit like the photographers you just analyzed?">רוצה לערוך כמו הצלמים שניתחת?</div>
      <div class="learn-affiliate-desc" data-he="Luminar Neo — עריכת AI חכמה, מוצר מצוין למתחילים ולמקצוענים" data-en="Luminar Neo — smart AI editing, great for beginners and pros alike">Luminar Neo — עריכת AI חכמה, מוצר מצוין למתחילים ולמקצוענים</div>
    </div>
    <a class="learn-affiliate-btn" href="https://skylum.evyy.net/c/7325979/1142920/3255" target="_blank" rel="noopener sponsored" data-he="נסה חינם ←" data-en="Try Free →">נסה חינם ←</a>
  </div>
</div>
<div class="back-link nav-prev"><a href="https://amitphotos.com" data-he="← לגלריה המלאה" data-en="← Back to Gallery">← לגלריה המלאה</a></div>
<script>
function getLang(){return localStorage.getItem('lang')||'he'}
function applyLang(){
  const lang=getLang(),isEn=lang==='en';
  document.documentElement.dir=isEn?'ltr':'rtl';
  document.documentElement.lang=lang;
  document.body.style.direction=isEn?'ltr':'rtl';
  document.querySelectorAll('[data-he][data-en]').forEach(el=>{el.textContent=el.dataset[lang]||el.dataset.he});
}
document.addEventListener('DOMContentLoaded',applyLang);
window.addEventListener('storage',e=>{if(e.key==='lang')applyLang()});
</script>
</body>
</html>`;

  return htmlRes(html);
}

function buildPhysicsDiagram(camera) {
  const gold = '#c8a96e', green = '#4ade80', muted = '#888';
  const apertureVal = parseFloat((camera.aperture?.value || '').replace('f/', ''));
  const focalVal    = parseFloat((camera.focal?.value    || '').replace(/[^0-9.]/g, ''));
  const shutterStr  = camera.shutter?.value || '';
  let shutterSec = null;
  const m1 = shutterStr.match(/^1\/(\d+)/);
  if (m1) shutterSec = 1 / parseInt(m1[1]);
  else { const m2 = shutterStr.match(/^(\d*\.?\d+)/); if (m2) shutterSec = parseFloat(m2[1]); }

  if (!isNaN(apertureVal) && apertureVal <= 4) return {
    title: 'עומק שדה ובוקה', titleEn: 'Depth of Field & Bokeh',
    svg: `<svg viewBox="0 0 500 180" style="width:100%;max-width:500px;display:block;margin:0 auto">
      <rect x="20" y="65" width="55" height="50" rx="5" fill="#1a1a1a" stroke="${gold}" stroke-width="1.5"/>
      <text x="47" y="94" text-anchor="middle" fill="${gold}" font-size="10" font-family="Heebo" data-he="מצלמה" data-en="Camera">מצלמה</text>
      <ellipse cx="75" cy="90" rx="9" ry="20" fill="#222" stroke="${gold}" stroke-width="1.5"/>
      <line x1="84" y1="72" x2="210" y2="90" stroke="rgba(200,169,110,.7)" stroke-width="1"/>
      <line x1="84" y1="90" x2="210" y2="90" stroke="rgba(200,169,110,.7)" stroke-width="1"/>
      <line x1="84" y1="108" x2="210" y2="90" stroke="rgba(200,169,110,.7)" stroke-width="1"/>
      <line x1="210" y1="0" x2="210" y2="180" stroke="${green}" stroke-width="2" stroke-dasharray="4,3"/>
      <text x="214" y="20" fill="${green}" font-size="10" font-family="Heebo" data-he="נושא (חד)" data-en="Subject (Sharp)">נושא (חד)</text>
      <circle cx="210" cy="90" r="5" fill="${green}"/>
      <line x1="210" y1="90" x2="410" y2="50" stroke="rgba(136,136,136,.5)" stroke-width="1"/>
      <line x1="210" y1="90" x2="410" y2="90" stroke="rgba(136,136,136,.5)" stroke-width="1"/>
      <line x1="210" y1="90" x2="410" y2="130" stroke="rgba(136,136,136,.5)" stroke-width="1"/>
      <line x1="410" y1="0" x2="410" y2="180" stroke="${muted}" stroke-width="1.5" stroke-dasharray="4,3"/>
      <text x="414" y="20" fill="${muted}" font-size="10" font-family="Heebo" data-he="רקע (מטושטש)" data-en="Background (Blurred)">רקע (מטושטש)</text>
      <circle cx="410" cy="50" r="16" fill="none" stroke="rgba(200,169,110,.4)" stroke-width="1.5"/>
      <circle cx="410" cy="90" r="16" fill="none" stroke="rgba(200,169,110,.4)" stroke-width="1.5"/>
      <circle cx="410" cy="130" r="16" fill="none" stroke="rgba(200,169,110,.4)" stroke-width="1.5"/>
      <text x="75" y="158" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="פתח עדשה רחב = עומק שדה רדוד = בוקה" data-en="Wide open aperture = Shallow DOF = Bokeh">פתח עדשה רחב = עומק שדה רדוד = בוקה</text>
    </svg>`
  };

  if (!isNaN(focalVal) && focalVal <= 28) return {
    title: 'זווית רחבה ופרספקטיבה', titleEn: 'Wide Angle & Perspective',
    svg: `<svg viewBox="0 0 500 180" style="width:100%;max-width:500px;display:block;margin:0 auto">
      <rect x="10" y="70" width="48" height="40" rx="5" fill="#1a1a1a" stroke="${gold}" stroke-width="1.5"/>
      <text x="34" y="93" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="מצלמה" data-en="Camera">מצלמה</text>
      <text x="34" y="105" text-anchor="middle" fill="${gold}" font-size="8" font-family="Heebo">${focalVal}mm</text>
      <line x1="58" y1="90" x2="470" y2="15"  stroke="rgba(200,169,110,.5)" stroke-width="1.5" stroke-dasharray="4,3"/>
      <line x1="58" y1="90" x2="470" y2="165" stroke="rgba(200,169,110,.5)" stroke-width="1.5" stroke-dasharray="4,3"/>
      <rect x="100" y="52" width="18" height="76" rx="3" fill="${green}" opacity="0.85"/>
      <text x="109" y="143" text-anchor="middle" fill="${green}" font-size="9" font-family="Heebo" data-he="קרוב" data-en="Near">קרוב</text>
      <rect x="240" y="72" width="12" height="36" rx="2" fill="${gold}" opacity="0.65"/>
      <text x="246" y="122" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="ביניים" data-en="Mid">ביניים</text>
      <rect x="370" y="83" width="7" height="14" rx="2" fill="${muted}" opacity="0.7"/>
      <text x="374" y="108" text-anchor="middle" fill="${muted}" font-size="9" font-family="Heebo" data-he="רחוק" data-en="Far">רחוק</text>
      <line x1="100" y1="52"  x2="378" y2="81"  stroke="rgba(200,169,110,.3)" stroke-width="1"/>
      <line x1="118" y1="128" x2="378" y2="97" stroke="rgba(200,169,110,.3)" stroke-width="1"/>
      <text x="250" y="170" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="שדה ראייה רחב — קרוב נראה גדול, רחוק קטן → עומק דרמטי" data-en="Wide field of view — near appears large, far small → dramatic depth">שדה ראייה רחב — קרוב נראה גדול, רחוק קטן → עומק דרמטי</text>
    </svg>`
  };

  if (!isNaN(focalVal) && focalVal >= 85) return {
    title: 'דחיסת טלה', titleEn: 'Telephoto Compression',
    svg: `<svg viewBox="0 0 500 180" style="width:100%;max-width:500px;display:block;margin:0 auto">
      <rect x="10" y="70" width="55" height="40" rx="5" fill="#1a1a1a" stroke="${gold}" stroke-width="1.5"/>
      <text x="37" y="93" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="מצלמה" data-en="Camera">מצלמה</text>
      <text x="37" y="105" text-anchor="middle" fill="${gold}" font-size="8" font-family="Heebo">${focalVal}mm</text>
      <line x1="65" y1="90" x2="460" y2="68"  stroke="rgba(200,169,110,.5)" stroke-width="1.5" stroke-dasharray="4,3"/>
      <line x1="65" y1="90" x2="460" y2="112" stroke="rgba(200,169,110,.5)" stroke-width="1.5" stroke-dasharray="4,3"/>
      <rect x="210" y="72" width="16" height="36" rx="3" fill="${green}" opacity="0.85"/>
      <text x="218" y="122" text-anchor="middle" fill="${green}" font-size="9" font-family="Heebo" data-he="קרוב" data-en="Near">קרוב</text>
      <rect x="320" y="74" width="14" height="32" rx="3" fill="${gold}" opacity="0.7"/>
      <text x="327" y="120" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="רחוק" data-en="Far">רחוק</text>
      <line x1="226" y1="90" x2="318" y2="90" stroke="rgba(200,169,110,.5)" stroke-width="1.5" stroke-dasharray="3,2"/>
      <text x="272" y="84" text-anchor="middle" fill="${muted}" font-size="9" font-family="Heebo" data-he="נראים קרובים" data-en="Appear close">נראים קרובים</text>
      <text x="260" y="170" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="שדה ראייה צר — מרחקים נדחסים, רקע נראה קרוב יותר" data-en="Narrow field of view — distances compressed, background appears closer">שדה ראייה צר — מרחקים נדחסים, רקע נראה קרוב יותר</text>
    </svg>`
  };

  if (shutterSec !== null && shutterSec >= 1/30) return {
    title: 'חשיפה ארוכה ותנועה', titleEn: 'Long Exposure & Motion',
    svg: `<svg viewBox="0 0 500 180" style="width:100%;max-width:500px;display:block;margin:0 auto">
      <rect x="20" y="70" width="50" height="40" rx="5" fill="#1a1a1a" stroke="${gold}" stroke-width="1.5"/>
      <text x="45" y="93" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="מצלמה" data-en="Camera">מצלמה</text>
      <text x="45" y="105" text-anchor="middle" fill="${gold}" font-size="8" font-family="Heebo">${shutterStr}</text>
      <rect x="200" y="58" width="18" height="64" rx="3" fill="${green}" opacity="0.9"/>
      <text x="209" y="136" text-anchor="middle" fill="${green}" font-size="9" font-family="Heebo" data-he="נייח (חד)" data-en="Stationary (Sharp)">נייח (חד)</text>
      <ellipse cx="370" cy="90" rx="65" ry="14" fill="rgba(200,169,110,.18)" stroke="rgba(200,169,110,.35)" stroke-width="1"/>
      <ellipse cx="335" cy="90" rx="14" ry="14" fill="rgba(200,169,110,.55)"/>
      <text x="370" y="118" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="נע (מטושטש)" data-en="Moving (Blurred)">נע (מטושטש)</text>
      <line x1="200" y1="158" x2="430" y2="158" stroke="${muted}" stroke-width="1.5"/>
      <polygon points="430,154 440,158 430,162" fill="${muted}"/>
      <text x="315" y="172" text-anchor="middle" fill="${muted}" font-size="9" font-family="Heebo" data-he="זמן חשיפה" data-en="Exposure Time">זמן חשיפה</text>
      <text x="250" y="22" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="שאטר פתוח זמן רב → תנועה נרשמת כטשטוש" data-en="Long shutter → motion recorded as blur">שאטר פתוח זמן רב → תנועה נרשמת כטשטוש</text>
    </svg>`
  };

  if (shutterSec !== null && shutterSec <= 1/500) return {
    title: 'הקפאת תנועה', titleEn: 'Freezing Motion',
    svg: `<svg viewBox="0 0 500 180" style="width:100%;max-width:500px;display:block;margin:0 auto">
      <rect x="20" y="70" width="50" height="40" rx="5" fill="#1a1a1a" stroke="${gold}" stroke-width="1.5"/>
      <text x="45" y="93" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="מצלמה" data-en="Camera">מצלמה</text>
      <text x="45" y="105" text-anchor="middle" fill="${gold}" font-size="8" font-family="Heebo">${shutterStr}</text>
      <line x1="185" y1="90" x2="270" y2="90" stroke="rgba(200,169,110,.3)" stroke-width="6" stroke-linecap="round"/>
      <polygon points="272,85 282,90 272,95" fill="rgba(200,169,110,.4)"/>
      <text x="228" y="60" text-anchor="middle" fill="${muted}" font-size="9" font-family="Heebo" data-he="כיוון תנועה" data-en="Motion direction">כיוון תנועה</text>
      <circle cx="330" cy="90" r="22" fill="none" stroke="${gold}" stroke-width="2"/>
      <circle cx="330" cy="90" r="6"  fill="${gold}"/>
      <text x="330" y="128" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="קפוא ברגע" data-en="Frozen in moment">קפוא ברגע</text>
      <text x="260" y="170" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="שאטר מהיר מאוד = תנועה קפואה לחלוטין" data-en="Very fast shutter = motion completely frozen">שאטר מהיר מאוד = תנועה קפואה לחלוטין</text>
    </svg>`
  };

  return {
    title: 'ISO ורעש דיגיטלי', titleEn: 'ISO & Digital Noise',
    svg: `<svg viewBox="0 0 500 180" style="width:100%;max-width:500px;display:block;margin:0 auto">
      <text x="120" y="25" text-anchor="middle" fill="${green}" font-size="11" font-family="Heebo" data-he="ISO נמוך (נקי)" data-en="Low ISO (Clean)">ISO נמוך (נקי)</text>
      ${Array.from({length:36},(_,i)=>`<rect x="${40+(i%6)*16}" y="${35+Math.floor(i/6)*16}" width="13" height="13" rx="1" fill="rgba(74,222,128,.7)" stroke="rgba(74,222,128,.3)" stroke-width=".5"/>`).join('')}
      <text x="370" y="25" text-anchor="middle" fill="#ef4444" font-size="11" font-family="Heebo" data-he="ISO גבוה (רעש)" data-en="High ISO (Noisy)">ISO גבוה (רעש)</text>
      ${Array.from({length:36},(_,i)=>{const c=['rgba(239,68,68,.8)','rgba(200,169,110,.6)','rgba(136,136,136,.9)','rgba(239,68,68,.4)','rgba(74,222,128,.5)'];return`<rect x="${290+(i%6)*16}" y="${35+Math.floor(i/6)*16}" width="13" height="13" rx="1" fill="${c[(i*37+13)%5]}" stroke="rgba(0,0,0,.3)" stroke-width=".5"/>`;}).join('')}
      <line x1="200" y1="80" x2="273" y2="80" stroke="${muted}" stroke-width="1.5"/>
      <polygon points="273,76 283,80 273,84" fill="${muted}"/>
      <text x="237" y="73" text-anchor="middle" fill="${muted}" font-size="9" font-family="Heebo" data-he="ISO עולה" data-en="ISO increases">ISO עולה</text>
      <text x="250" y="168" text-anchor="middle" fill="${gold}" font-size="9" font-family="Heebo" data-he="רגישות גבוהה לאור = יותר רעש בפיקסלים" data-en="Higher light sensitivity = more pixel noise">רגישות גבוהה לאור = יותר רעש בפיקסלים</text>
    </svg>`
  };
}

function buildRuleOverlay(rule, annotations) {
  const red = '#e05555';
  const dash = '5,5';
  if (rule === 'rule_of_thirds') return `
    <line x1="33.3%" y1="0" x2="33.3%" y2="100%" stroke="${red}" stroke-width="0.6" stroke-dasharray="${dash}" opacity="0.85"/>
    <line x1="66.6%" y1="0" x2="66.6%" y2="100%" stroke="${red}" stroke-width="0.6" stroke-dasharray="${dash}" opacity="0.85"/>
    <line x1="0" y1="33.3%" x2="100%" y2="33.3%" stroke="${red}" stroke-width="0.6" stroke-dasharray="${dash}" opacity="0.85"/>
    <line x1="0" y1="66.6%" x2="100%" y2="66.6%" stroke="${red}" stroke-width="0.6" stroke-dasharray="${dash}" opacity="0.85"/>
    <circle cx="33.3%" cy="33.3%" r="1.5" fill="${red}" opacity="0.7"/>
    <circle cx="66.6%" cy="33.3%" r="1.5" fill="${red}" opacity="0.7"/>
    <circle cx="33.3%" cy="66.6%" r="1.5" fill="${red}" opacity="0.7"/>
    <circle cx="66.6%" cy="66.6%" r="1.5" fill="${red}" opacity="0.7"/>`;
  if (rule === 'symmetry') return `
    <line x1="50%" y1="0" x2="50%" y2="100%" stroke="${red}" stroke-width="0.6" stroke-dasharray="${dash}" opacity="0.85"/>`;
  if (rule === 'leading_lines') {
    // If explicit line/arrow annotations already exist, skip the auto overlay
    if (annotations.some(a => a.type === 'line' || a.type === 'arrow')) return '';
    // Lines only toward a vanishing point the analysis actually marked; with none, no lines are invented.
    const vp = annotations.find(a => !a.type && a.label && (a.label.includes('מגוז') || a.label.includes('התכנסות')));
    if (!vp) return '';
    const vx = parseFloat(vp.x_pct) ?? 80;
    const vy = parseFloat(vp.y_pct) ?? 50;
    const sx = vx >= 50 ? 0 : 100;
    const lines = [-35, -12, 12, 35].map(off => {
      const sy = Math.max(2, Math.min(98, vy + off));
      return `<line x1="${sx}%" y1="${sy}%" x2="${vx}%" y2="${vy}%" stroke="${red}" stroke-width="0.6" opacity="0.85" stroke-linecap="round"/>`;
    }).join('');
    return `<g>${lines}</g>`;
  }
  if (rule === 'framing') return `
    <rect x="10%" y="10%" width="80%" height="80%" fill="none" stroke="${red}" stroke-width="0.6" stroke-dasharray="${dash}" opacity="0.85"/>`;
  if (rule === 'negative_space') return `
    <rect x="0" y="0" width="40%" height="100%" fill="rgba(224,85,85,0.07)"/>`;
  if (rule === 'golden_ratio') {
    const g = 0.618;
    return `
    <g stroke="${red}" fill="none" stroke-width="0.6" opacity="0.85">
      <rect x="0" y="0" width="100%" height="100%" fill="none" stroke-dasharray="4,4" opacity="0.5"/>
      <line x1="${g*100}%" y1="0" x2="${g*100}%" y2="100%" stroke-dasharray="4,4"/>
      <path d="M ${g*100}%,0 A ${g*100}%,100% 0 0 0 0,100%"/>
      <path d="M 0,${g*100}% A ${(1-g)*100}%,${(1-g)*100}% 0 0 1 ${(1-g)*100}%,100%"/>
      <path d="M ${(1-g)*100}%,${g*(1-g)*100}% A ${g*(1-g)*100}%,${g*(1-g)*100}% 0 0 0 0,${g*(1-g)*100}%"/>
    </g>`;
  }
  return '';
}

function buildAnnotationSVGLines(annotations) {
  const lineAnns = annotations.filter(a => a.type === 'line' || a.type === 'arrow');
  if (!lineAnns.length) return '';
  const gold = '#c8a96e';
  const defs = `<defs>
    <marker id="pw-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="4" markerHeight="4" orient="auto">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="${gold}"/>
    </marker>
  </defs>`;
  const els = lineAnns.map(ann => {
    const idx = annotations.indexOf(ann);
    const x1 = parseFloat(ann.x1_pct) || 0, y1 = parseFloat(ann.y1_pct) || 0;
    const x2 = parseFloat(ann.x2_pct) || 0, y2 = parseFloat(ann.y2_pct) || 0;
    const arrowAttr = ann.type === 'arrow' ? ` marker-end="url(#pw-arr)"` : '';
    return `<line data-ann-idx="${idx}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${gold}" stroke-width="0.8" stroke-linecap="round"${arrowAttr} style="opacity:0;transition:opacity .4s"/>`;
  }).join('\n');
  return defs + els;
}

function buildAnnotationLabels(annotations) {
  return annotations.filter(a => (a.type === 'line' || a.type === 'arrow') && a.label).map(ann => {
    const idx = annotations.indexOf(ann);
    const x1 = parseFloat(ann.x1_pct) || 0, y1 = parseFloat(ann.y1_pct) || 0;
    const x2 = parseFloat(ann.x2_pct) || 0, y2 = parseFloat(ann.y2_pct) || 0;
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    const labelContent = ann.label_en
      ? `<span class="lang-he">${escXml(ann.label)}</span><span class="lang-en" style="display:none">${escXml(ann.label_en)}</span>`
      : escXml(ann.label);
    return `<div data-ann-idx="${idx}" style="position:absolute;left:${mx}%;top:${my}%;transform:translate(-50%,-130%);background:rgba(0,0,0,.85);border:1px solid rgba(200,169,110,.4);border-radius:6px;padding:3px 8px;font-size:.68rem;color:#f0ede8;white-space:nowrap;pointer-events:none;opacity:0;transition:opacity .4s">${labelContent}</div>`;
  }).join('\n');
}

function buildAnnotations(annotations) {
  return annotations.filter(a => a.type !== 'line' && a.type !== 'arrow').map((ann, _) => {
    const idx = annotations.indexOf(ann);
    const x = parseFloat(ann.x_pct) || 0;
    const y = parseFloat(ann.y_pct) || 0;
    const anchorClass = `ann-${ann.anchor || 'right'}`;
    const labelHe = (ann.label || '').split('\n').map(l => escXml(l)).join('<br>');
    const labelContent = ann.label_en
      ? `<span class="lang-he">${labelHe}</span><span class="lang-en" style="display:none">${ann.label_en.split('\n').map(l => escXml(l)).join('<br>')}</span>`
      : labelHe;
    return `<div class="ann" data-ann-idx="${idx}" style="left:${x}%;top:${y}%;opacity:0;transition:opacity .4s">
      <div class="ann-dot"></div>
      <div class="ann-label ${anchorClass}">${labelContent}</div>
    </div>`;
  }).join('\n');
}

async function handleLearnAnalysis(env, photoId) {
  await ensureAnalysisColumns(env);
  const row = await env.DB.prepare(
    'SELECT * FROM photo_analyses WHERE photo_id = ?'
  ).bind(photoId).first().catch(() => null);

  const photo = await env.DB.prepare(
    'SELECT id, title, thumbnail, url, category FROM photos WHERE id = ? AND published = 1'
  ).bind(photoId).first().catch(() => null);

  if (!row || !photo) {
    const target = !photo ? await photoAliasTarget(env, photoId) : null;
    if (target) return Response.redirect(`https://amitphotos.com/learn/${encodeURIComponent(target)}`, 301);
    return htmlRes(`<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>לא נמצא</title><style>body{background:#f5f1e9;color:#302d28;font-family:'Heebo',sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;gap:1rem}</style></head><body><h1 style="color:var(--accent);font-size:2rem">404</h1><p>הניתוח לא נמצא</p><a href="/learn/" style="color:var(--accent)">← חזרה לניתוח תמונות</a></body></html>`, 404);
  }

  // Prev/next and more analyses — run in parallel
  const [prevRow, nextRow, moreRows] = await Promise.all([
    env.DB.prepare(`SELECT a.photo_id, a.title, a.title_en FROM photo_analyses a JOIN photos p ON p.id = a.photo_id AND p.published = 1 WHERE a.published_at > ? AND a.published_at IS NOT NULL ORDER BY a.published_at ASC LIMIT 1`).bind(row.published_at || '').first().catch(() => null),
    env.DB.prepare(`SELECT a.photo_id, a.title, a.title_en FROM photo_analyses a JOIN photos p ON p.id = a.photo_id AND p.published = 1 WHERE a.published_at < ? AND a.published_at IS NOT NULL ORDER BY a.published_at DESC LIMIT 1`).bind(row.published_at || '').first().catch(() => null),
    env.DB.prepare(`SELECT a.photo_id, a.title, a.title_en, a.composition_rule, a.secondary_rules_json, p.thumbnail, p.url FROM photo_analyses a JOIN photos p ON p.id = a.photo_id AND p.published = 1 WHERE a.photo_id != ? AND a.published_at IS NOT NULL ORDER BY RANDOM() LIMIT 4`).bind(photoId).all().catch(() => ({ results: [] })),
  ]);
  const moreAnalyses = moreRows?.results || [];

  let annotations = [], camera = {}, cameraEn = {}, tags = [];
  try { annotations = JSON.parse(row.annotations_json || '[]'); } catch (_) { annotations = []; }

  function buildAnalysisAffiliate(cam) {
    const aperture = parseFloat((cam.aperture?.value || '').replace('f/', ''));
    const focal = parseFloat((cam.focal?.value || '').replace(/[^0-9.]/g, ''));
    const shutterStr = cam.shutter?.value || '';
    const m1 = shutterStr.match(/^1\/(\d+)/);
    const m2 = shutterStr.match(/^(\d*\.?\d+)/);
    const shutterSec = m1 ? 1 / parseInt(m1[1]) : (m2 ? parseFloat(m2[1]) : null);

    let link, titleHe, titleEn, descHe, descEn, btnHe, btnEn;
    if (!isNaN(aperture) && aperture <= 2) {
      link = 'https://adorama.prf.hn/click/camref:1101l5Km5i/destination:https://www.adorama.com/catalog.tpl?SearchInfo=50mm+85mm+f1.8+prime+lens';
      titleHe = 'עדשת פריים מהירה — הסוד מאחורי הבוקה';
      titleEn = 'Fast Prime Lens — The Secret Behind the Bokeh';
      descHe = `הצילום הזה בוצע עם פתח f/${aperture} — עדשת פריים מהירה היא ההשקעה שמשפרת יותר מכל.`;
      descEn = `This shot was taken at f/${aperture} — a fast prime lens is the single investment that improves your photos most.`;
      btnHe = 'ראה עדשות באדוראמה ←'; btnEn = 'View Lenses at Adorama →';
    } else if (shutterSec !== null && shutterSec >= 1) {
      link = 'https://adorama.prf.hn/click/camref:1101l5Km5i/destination:https://www.adorama.com/catalog.tpl?SearchInfo=travel+tripod+lightweight';
      titleHe = 'חצובה — חובה לחשיפות ארוכות';
      titleEn = 'Tripod — Essential for Long Exposures';
      descHe = `חשיפה של ${cam.shutter?.value || ''} דורשת יציבות מושלמת. חצובה קלה ואיכותית משנה הכל.`;
      descEn = `An exposure of ${cam.shutter?.value || ''} demands perfect stability. A lightweight quality tripod changes everything.`;
      btnHe = 'ראה חצובות באדוראמה ←'; btnEn = 'View Tripods at Adorama →';
    } else if (!isNaN(focal) && focal >= 100) {
      link = 'https://adorama.prf.hn/click/camref:1101l5Km5i/destination:https://www.adorama.com/catalog.tpl?SearchInfo=70-200mm+telephoto+zoom+lens';
      titleHe = 'עדשת טלה — דחיסת מרחקים ופרספקטיבה דרמטית';
      titleEn = 'Telephoto Lens — Distance Compression and Dramatic Perspective';
      descHe = `עם ${Math.round(focal)}mm השגת דחיסת מרחקים מרשימה. עדשת זום 70-200 מאפשרת לך לשחק עם הפרספקטיבה.`;
      descEn = `With ${Math.round(focal)}mm you achieved impressive compression. A 70-200 zoom lets you play with perspective.`;
      btnHe = 'ראה עדשות טלה ←'; btnEn = 'View Telephoto Lenses →';
    } else {
      link = 'https://skylum.evyy.net/c/3782640/1738804/5925';
      titleHe = 'Luminar Neo — ערוך כמו הצלמים שאתה לומד מהם';
      titleEn = 'Luminar Neo — Edit Like the Photographers You Learn From';
      descHe = 'עריכת AI חכמה — שיפור אוטומטי, שליטה על ניגוד ואור, כלי שחור-לבן מקצועיים.';
      descEn = 'Smart AI editing — auto-enhance, contrast and light control, professional B&W tools.';
      btnHe = 'נסה חינם ←'; btnEn = 'Try Free →';
    }
    return `<div class="analysis-affiliate">
  <div class="analysis-affiliate-inner">
    <div>
      <div class="analysis-affiliate-title" data-he="${escXml(titleHe)}" data-en="${escXml(titleEn)}">${escXml(titleHe)}</div>
      <div class="analysis-affiliate-desc" data-he="${escXml(descHe)}" data-en="${escXml(descEn)}">${escXml(descHe)}</div>
      <div class="analysis-affiliate-disclose" data-he="קישור שותף — עמלה קטנה, ללא עלות נוספת לך" data-en="Affiliate link — small commission, no extra cost to you">קישור שותף — עמלה קטנה, ללא עלות נוספת לך</div>
    </div>
    <a class="analysis-affiliate-btn" href="${escXml(link)}" target="_blank" rel="noopener sponsored"
       data-he="${escXml(btnHe)}" data-en="${escXml(btnEn)}">${escXml(btnHe)}</a>
  </div>
</div>`;
  }
  try { camera = JSON.parse(row.camera_json || '{}'); } catch (_) { camera = {}; }
  try { cameraEn = JSON.parse(row.camera_json_en || '{}'); } catch (_) { cameraEn = {}; }
  try { tags = JSON.parse(row.tags_json || '[]'); } catch (_) { tags = []; }
  const ruleLabelHe = analysisRuleLabel(row, RULE_LABELS);
  const ruleLabelEn = analysisRuleLabel(row, RULE_LABELS_EN);
  // every rule the photo combines is drawn on it, the main one first
  const allRules = [row.composition_rule, ...parseSecondaryRules(row.secondary_rules_json)].filter(Boolean);
  const titleEn = row.title_en || row.title;
  const imgUrl = (photo.url || photo.thumbnail || '') + '?w=900';
  const buyUrl = `https://amitphotos.com/?photo=${encodeURIComponent(photoId)}`;
  const catLabelEn = HE_TO_EN_CATEGORY[photo.category] || photo.category || '';
  const shopUrl = `https://amitphotos.com/#filter-${photo.category || ''}`;

  const labelsHe = { aperture: 'צמצם', shutter: 'מהירות תריס', iso: 'ISO', focal: 'מרחק מוקד' };
  const labelsEn = { aperture: 'Aperture', shutter: 'Shutter Speed', iso: 'ISO', focal: 'Focal Length' };
  const cameraCards = ['aperture', 'shutter', 'iso', 'focal'].map(key => {
    const c = camera[key] || {};
    const cEn = cameraEn[key] || {};
    const descEn = cEn.explanation || c.explanation || '';
    return `<div class="cam-card">
      <div class="cam-label" data-he="${escXml(labelsHe[key])}" data-en="${escXml(labelsEn[key])}">${escXml(labelsHe[key])}</div>
      <div class="cam-value">${escXml(c.value || '—')}</div>
      <div class="cam-desc lang-he">${escXml(c.explanation || '')}</div>
      <div class="cam-desc lang-en" style="display:none">${escXml(descEn)}</div>
    </div>`;
  }).join('\n');

  const tagPills = tags.map(t => `<span class="tag">${escXml(t)}</span>`).join('');

  const html = `<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escXml(row.title)} — ניתוח צילום | Amit Photos</title>
<meta name="description" content="ניתוח צילומי של &quot;${escXml(row.title)}&quot; — ${escXml(ruleLabelHe)}, הגדרות מצלמה, ופירוש הקומפוזיציה.">
<meta property="og:title" content="📸 ${escXml(row.title)} | ניתוח צילום">
<meta property="og:description" content="ניתוח ${escXml(ruleLabelHe)} — הגדרות מצלמה ופירוש הקומפוזיציה. מדריך לצלמן מתחיל.">
<meta property="og:image" content="${escXml(photo.thumbnail || photo.url || '')}">
<meta property="og:type" content="article">
<meta property="og:url" content="https://amitphotos.com/learn/${escXml(photoId)}">
<meta property="og:locale" content="he_IL">
<meta property="og:locale:alternate" content="en_US">
<link rel="canonical" href="https://amitphotos.com/learn/${escXml(photoId)}">
<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "Article",
  "headline": row.title,
  "description": `ניתוח צילומי של "${row.title}" — ${ruleLabelHe}, הגדרות מצלמה, ופירוש הקומפוזיציה.`,
  "url": `https://amitphotos.com/learn/${photoId}`,
  "inLanguage": "he",
  "image": photo.thumbnail || photo.url || '',
  "author": { "@type": "Person", "name": "עמית ארז", "url": "https://amitphotos.com" },
  "publisher": { "@type": "Organization", "name": "Amit Photos", "url": "https://amitphotos.com" },
  "isPartOf": { "@type": "WebSite", "name": "Amit Photos", "url": "https://amitphotos.com" }
})}</script>
${GA_SNIPPET}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;600;700&family=Syne:wght@700&family=Frank+Ruhl+Libre:wght@400;500&display=swap" rel="stylesheet">
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#f5f1e9;--surface:#fffdf9;--surface2:#f0ebe0;--border:#ded8ce;--accent:#7a5c3f;--text:#302d28;--muted:#645f57}
body{font-family:'Heebo',sans-serif;background:var(--bg);color:var(--text);direction:rtl;min-height:100vh;padding:0 0 4rem}
.page-header{padding:1.5rem 1.25rem .5rem;max-width:900px;margin:0 auto;display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:.5rem}
.page-title{font-family:'Frank Ruhl Libre',Georgia,serif;font-weight:500;font-size:1.4rem;color:var(--text)}
.rule-badge{font-size:.72rem;color:var(--accent);background:rgba(122,92,63,.1);border:1px solid rgba(122,92,63,.25);border-radius:4px;padding:3px 9px;margin-top:.3rem;display:inline-block}
.buy-btn{background:var(--accent);color:#fffdf9;font-weight:700;font-size:.82rem;border-radius:8px;padding:.5rem 1rem;text-decoration:none;white-space:nowrap;flex-shrink:0}
.photo-wrap{position:relative;max-width:900px;margin:0 auto 1.5rem;padding:0 .75rem}
.photo-wrap img{width:100%;border-radius:10px;display:block}
.rule-overlay{position:absolute;top:.75rem;left:.75rem;right:.75rem;bottom:0;width:calc(100% - 1.5rem);height:100%;pointer-events:none}
.ann{position:absolute;transform:translate(-50%,-50%);pointer-events:none;opacity:0;transition:opacity .4s}
.ann-dot{width:10px;height:10px;border-radius:50%;background:#e4bd7a;border:2px solid #000;position:relative;z-index:2}
.ann-label{position:absolute;background:rgba(0,0,0,.85);border:1px solid #e4bd7a;border-radius:7px;padding:.3rem .55rem;font-size:.68rem;color:#f5f1ea;line-height:1.45;white-space:nowrap;z-index:3}
.ann-right{left:16px;top:-10px}
.ann-left{right:16px;top:-10px}
.ann-bottom{top:16px;left:50%;transform:translateX(-50%)}
.ann-top{bottom:16px;left:50%;transform:translateX(-50%)}
.cam-cards{display:grid;grid-template-columns:1fr 1fr;gap:.75rem;padding:0 .75rem;max-width:900px;margin:0 auto 1.5rem}
@media(min-width:600px){.cam-cards{grid-template-columns:repeat(4,1fr)}}
.cam-card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:.85rem}
.cam-label{font-size:.7rem;color:var(--muted);margin-bottom:.25rem}
.cam-value{font-family:'Frank Ruhl Libre',Georgia,serif;font-weight:500;font-size:1.05rem;color:var(--accent)}
.cam-desc{font-size:.7rem;color:var(--muted);margin-top:.3rem;line-height:1.4}
.section{max-width:900px;margin:0 auto 1.5rem;padding:0 .75rem}
.section h2{font-family:'Frank Ruhl Libre',Georgia,serif;font-weight:500;color:var(--accent);font-size:1.05rem;margin-bottom:.75rem}
.bokeh-box{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:1.25rem}
.comp-box{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:1.1rem;font-size:.85rem;color:var(--muted);line-height:1.75}
.comp-box p{margin-bottom:.7rem}
.comp-box p:last-child{margin-bottom:0}
.comp-box strong{color:var(--text)}
.tags-row{display:flex;flex-wrap:wrap;gap:.3rem;margin-top:.75rem}
.tag{font-size:.72rem;color:var(--accent);background:rgba(122,92,63,.1);border:1px solid rgba(122,92,63,.25);border-radius:5px;padding:2px 8px}
.nav-row{text-align:center;padding:1rem}
.nav-row a{color:var(--accent);font-size:.85rem;text-decoration:none;margin:0 .75rem}
.analysis-nav{display:flex;justify-content:space-between;align-items:center;max-width:900px;margin:0 auto 2rem;padding:0 .75rem;gap:.5rem}
.analysis-nav a{display:flex;flex-direction:column;gap:.2rem;padding:.6rem 1rem;background:var(--surface);border:1px solid var(--border);border-radius:8px;text-decoration:none;flex:1;max-width:45%;transition:border-color .2s}
.analysis-nav a:hover{border-color:var(--accent)}
.analysis-nav .nav-dir{font-size:.68rem;color:var(--muted)}
.analysis-nav .nav-title{font-size:.82rem;color:var(--text);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.analysis-nav .nav-next{text-align:right}
.analysis-nav .nav-older{text-align:left}
.more-section{max-width:900px;margin:0 auto 2rem;padding:0 .75rem}
.more-section h2{font-family:'Frank Ruhl Libre',Georgia,serif;font-weight:500;color:var(--accent);font-size:1.05rem;margin-bottom:.75rem}
.more-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:.75rem}
@media(min-width:600px){.more-grid{grid-template-columns:repeat(4,1fr)}}
.more-card{display:block;text-decoration:none;background:var(--surface);border:1px solid var(--border);border-radius:8px;overflow:hidden;transition:border-color .2s}
.more-card:hover{border-color:var(--accent)}
.more-card img{width:100%;aspect-ratio:4/3;object-fit:cover;display:block}
.more-card-body{padding:.5rem .6rem}
.more-card-rule{font-size:.65rem;color:var(--accent);margin-bottom:.2rem}
.more-card-title{font-size:.78rem;color:var(--text);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.analysis-affiliate{max-width:900px;margin:1.5rem auto;padding:0 .75rem}
.analysis-affiliate-inner{background:linear-gradient(135deg,rgba(122,92,63,.08),rgba(122,92,63,.03));border:1px solid rgba(122,92,63,.3);border-radius:14px;padding:1.1rem 1.4rem;display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}
.analysis-affiliate-title{font-family:'Frank Ruhl Libre',Georgia,serif;font-weight:500;font-size:.9rem;color:var(--accent);margin-bottom:.25rem}
.analysis-affiliate-desc{font-size:.78rem;color:var(--muted)}
.analysis-affiliate-disclose{font-size:.63rem;color:var(--muted);margin-top:.2rem}
.analysis-affiliate-btn{flex-shrink:0;background:var(--accent);color:#fffdf9;font-weight:700;font-size:.8rem;padding:.5rem 1.1rem;border-radius:8px;text-decoration:none;white-space:nowrap;transition:background .15s}
.analysis-affiliate-btn:hover{background:#654a30}
.shop-cta{max-width:900px;margin:1.5rem auto;padding:0 .75rem}
.shop-cta-inner{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:1.1rem 1.4rem;display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}
.shop-cta-title{font-family:'Frank Ruhl Libre',Georgia,serif;font-weight:500;font-size:.95rem;color:var(--text);margin-bottom:.25rem}
.shop-cta-desc{font-size:.78rem;color:var(--muted)}
.shop-cta-btn{flex-shrink:0;background:transparent;color:var(--accent);font-weight:700;font-size:.82rem;padding:.5rem 1.1rem;border:1px solid var(--accent);border-radius:8px;text-decoration:none;white-space:nowrap;transition:background .15s}
.shop-cta-btn:hover{background:rgba(122,92,63,.1)}
</style>
<link rel="stylesheet" href="/assets/css/guide-cream.css?v=645d1432">
<link rel="stylesheet" href="/assets/css/sales-mode.css?v=810c59f4">
<script src="/assets/js/nav.js" defer></script>
<script src="/assets/js/share.js" defer></script>
</head>
<body>
<div class="page-header">
  <div>
    <h1 class="page-title" data-he="${escXml(row.title)}" data-en="${escXml(titleEn)}">${escXml(row.title)}</h1>
    <span class="rule-badge" data-he="${escXml(ruleLabelHe)}" data-en="${escXml(ruleLabelEn)}">${escXml(ruleLabelHe)}</span>
  </div>
  <a class="buy-btn sales-only" href="${escXml(buyUrl)}" data-he="רכוש תמונה זו ←" data-en="Buy This Photo ←">רכוש תמונה זו ←</a>
  <a class="buy-btn presale-only" href="${escXml(buyUrl)}" data-he="לצילום בגלריה ←" data-en="View in Gallery →">לצילום בגלריה ←</a>
</div>

<div class="photo-wrap">
  <img src="${escXml(imgUrl)}" alt="${escXml(row.title)}">
  <svg class="rule-overlay" viewBox="0 0 100 100" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
    ${allRules.map(rule => buildRuleOverlay(rule, annotations)).join('')}
    ${buildAnnotationSVGLines(annotations)}
  </svg>
  ${buildAnnotations(annotations)}
  ${buildAnnotationLabels(annotations)}
</div>
${annotations.length > 0 ? `<div style="text-align:center;margin-top:.5rem;margin-bottom:.5rem;min-height:2rem">
  <button id="ann-hide-btn" onclick="annHideAll()" style="display:none;background:rgba(122,92,63,.1);border:1px solid rgba(122,92,63,.3);color:var(--accent);border-radius:20px;padding:.35rem 1.2rem;font-family:'Heebo',sans-serif;font-size:.82rem;cursor:pointer" data-he="הסתר ביאורים" data-en="Hide Annotations">הסתר ביאורים</button>
</div>` : ''}

<div class="cam-cards">${cameraCards}</div>

${(() => { const d = buildPhysicsDiagram(camera); return `<div class="section"><h2 data-he="${escXml(d.title)}" data-en="${escXml(d.titleEn||d.title)}">${escXml(d.title)}</h2><div class="bokeh-box guide-dark">${d.svg}</div></div>`; })()}

<div class="section">
  <h2 data-he="ניתוח קומפוזיציה" data-en="Composition Analysis">ניתוח קומפוזיציה</h2>
  <div class="comp-box">
    <div class="lang-he">${String(row.composition_html || '').replace(/<(?!\/?(?:p|strong|em|br|span|div)\b)[^>]*>/gi, '')}</div>
    <div class="lang-en" style="display:none">${String(row.composition_html_en || row.composition_html || '').replace(/<(?!\/?(?:p|strong|em|br|span|div)\b)[^>]*>/gi, '')}</div>
    <div class="tags-row">${tagPills}</div>
  </div>
</div>

${(prevRow || nextRow) ? `
<div class="analysis-nav">
  ${prevRow ? `<a href="/learn/${escXml(prevRow.photo_id)}" class="nav-next"><span class="nav-dir" data-he="← ניתוח חדש יותר" data-en="← Newer Analysis">← ניתוח חדש יותר</span><span class="nav-title" data-he="${escXml(prevRow.title)}" data-en="${escXml(prevRow.title_en||prevRow.title)}">${escXml(prevRow.title)}</span></a>` : '<span></span>'}
  ${nextRow ? `<a href="/learn/${escXml(nextRow.photo_id)}" class="nav-older"><span class="nav-dir" data-he="ניתוח קודם →" data-en="Older Analysis →">ניתוח קודם →</span><span class="nav-title" data-he="${escXml(nextRow.title)}" data-en="${escXml(nextRow.title_en||nextRow.title)}">${escXml(nextRow.title)}</span></a>` : '<span></span>'}
</div>` : ''}

${moreAnalyses.length > 0 ? `
<div class="more-section">
  <h2 data-he="ניתוחים נוספים" data-en="More Analyses">ניתוחים נוספים</h2>
  <div class="more-grid">
    ${moreAnalyses.map(a => {
      const thumb = (a.thumbnail || a.url || '') + '?w=300';
      const labelHe = analysisRuleLabel(a, RULE_LABELS);
      const labelEn = analysisRuleLabel(a, RULE_LABELS_EN);
      const aTitleEn = a.title_en || a.title;
      return `<a class="more-card" href="/learn/${escXml(a.photo_id)}">
        <img src="${escXml(thumb)}" alt="${escXml(a.title)}" loading="lazy">
        <div class="more-card-body">
          <div class="more-card-rule" data-he="${escXml(labelHe)}" data-en="${escXml(labelEn)}">${escXml(labelHe)}</div>
          <div class="more-card-title" data-he="${escXml(a.title)}" data-en="${escXml(aTitleEn)}">${escXml(a.title)}</div>
        </div>
      </a>`;
    }).join('')}
  </div>
</div>` : ''}

${buildAnalysisAffiliate(camera)}

${photo.category ? `<div class="shop-cta">
  <div class="shop-cta-inner">
    <div>
      <div class="shop-cta-title" data-he="אהבת את הסגנון?" data-en="Love this style?">אהבת את הסגנון?</div>
      <div class="shop-cta-desc" data-he="גלה עוד תמונות מקטגוריית &quot;${escXml(photo.category)}&quot; בגלריה" data-en="Discover more ${escXml(catLabelEn)} photos in the gallery">גלה עוד תמונות מקטגוריית &quot;${escXml(photo.category)}&quot; בגלריה</div>
    </div>
    <a class="shop-cta-btn" href="${escXml(shopUrl)}" data-he="לתמונות נוספות ←" data-en="Browse More →">לתמונות נוספות ←</a>
  </div>
</div>` : ''}

<div class="nav-row nav-prev">
  <a href="/learn/" data-he="← כל הניתוחים" data-en="← All Analyses">← כל הניתוחים</a>
  <a class="sales-only" href="${escXml(buyUrl)}" data-he="רכוש תמונה זו" data-en="Buy This Photo">רכוש תמונה זו</a>
  <a href="https://amitphotos.com" data-he="לגלריה" data-en="Gallery">לגלריה</a>
</div>
<script>
function getLang(){return localStorage.getItem('lang')||'he'}
function applyLang(){
  const lang=getLang(),isEn=lang==='en';
  document.documentElement.dir=isEn?'ltr':'rtl';
  document.documentElement.lang=lang;
  document.body.style.direction=isEn?'ltr':'rtl';
  document.querySelectorAll('[data-he][data-en]').forEach(el=>{el.textContent=el.dataset[lang]||el.dataset.he});
  document.querySelectorAll('.lang-he,.lang-en').forEach(el=>{
    el.style.display=el.classList.contains('lang-'+lang)?'':'none';
  });
}
document.addEventListener('DOMContentLoaded',applyLang);
window.addEventListener('storage',e=>{if(e.key==='lang')applyLang()});
(function() {
  const all = document.querySelectorAll('[data-ann-idx]');
  if (!all.length) return;
  const byIdx = {};
  all.forEach(el => {
    const i = el.dataset.annIdx;
    if (!byIdx[i]) byIdx[i] = [];
    byIdx[i].push(el);
  });
  const indices = Object.keys(byIdx).map(Number).sort((a, b) => a - b);
  const hideBtn = document.getElementById('ann-hide-btn');
  indices.forEach((idx, step) => {
    setTimeout(() => {
      byIdx[idx].forEach(el => { el.style.opacity = '1'; });
      if (step === indices.length - 1 && hideBtn) hideBtn.style.display = 'inline-block';
    }, 700 + step * 2000);
  });
  window.annHideAll = function() {
    all.forEach(el => { el.style.opacity = '0'; });
    if (hideBtn) hideBtn.style.display = 'none';
  };
})();
</script>
</body>
</html>`;

  return htmlRes(html);
}

export { handleLearnIndex, handleLearnAnalysis };

// ===== LOCATIONS API =====

async function handleLocationsList(request, env) {
  const { results } = await env.DB.prepare(`
    SELECT l.id, l.title, l.title_en, l.region, l.best_time, l.best_time_en, l.coordinates,
           lp.url AS cover_url, lp.thumbnail AS cover_thumb
    FROM locations l
    LEFT JOIN location_photos lp ON lp.location_id = l.id AND lp.sort_order = (
      SELECT MIN(sort_order) FROM location_photos WHERE location_id = l.id
    )
    WHERE l.published = 1
    ORDER BY l.created_at DESC
  `).all();
  return jsonRes(results || [], 200, request);
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

async function handleLocationsGet(request, env, slug) {
  const loc = await env.DB.prepare(
    'SELECT * FROM locations WHERE id = ? AND published = 1'
  ).bind(slug).first();
  if (!loc) return jsonRes({ error: 'לא נמצא' }, 404, request);

  const { results: photos } = await env.DB.prepare(
    'SELECT * FROM location_photos WHERE location_id = ? ORDER BY sort_order ASC'
  ).bind(slug).all();

  // Compute nearby (up to 3 closest published locations with coordinates)
  let nearby = [];
  if (loc.coordinates) {
    const [lat, lng] = loc.coordinates.split(',').map(s => parseFloat(s.trim()));
    if (!isNaN(lat) && !isNaN(lng)) {
      const { results: others } = await env.DB.prepare(
        "SELECT l.id, l.title, l.title_en, l.coordinates, (SELECT lp.thumbnail FROM location_photos lp WHERE lp.location_id = l.id ORDER BY lp.sort_order ASC LIMIT 1) AS cover_thumb FROM locations l WHERE l.published = 1 AND l.id != ? AND l.coordinates IS NOT NULL AND l.coordinates != ''"
      ).bind(slug).all();
      nearby = (others || [])
        .map(o => {
          const [olat, olng] = o.coordinates.split(',').map(s => parseFloat(s.trim()));
          return isNaN(olat) ? null : { id: o.id, title: o.title, title_en: o.title_en || null, cover_thumb: o.cover_thumb, km: Math.round(haversineKm(lat, lng, olat, olng)) };
        })
        .filter(Boolean)
        .sort((a, b) => a.km - b.km)
        .slice(0, 3);
    }
  }

  const safeJson = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };
  return jsonRes({
    ...loc,
    related_guides:      safeJson(loc.related_guides, []),
    extra_links:         safeJson(loc.extra_links, []),
    when_to_visit:       safeJson(loc.when_to_visit, null),
    recommended_gear:    safeJson(loc.recommended_gear, null),
    when_to_visit_en:    safeJson(loc.when_to_visit_en, null),
    recommended_gear_en: safeJson(loc.recommended_gear_en, null),
    nearby,
    photos: photos || []
  }, 200, request);
}

async function handleLocationsSuggest(request, env) {
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  if (!env.RESEND_API_KEY) return jsonRes({ error: 'RESEND_API_KEY חסר' }, 500, request);

  const { type, location_slug, sender_name, message } = await request.json().catch(() => ({}));
  if (typeof message !== 'string' || !message.trim()) return jsonRes({ error: 'הודעה ריקה' }, 400, request);
  if (message.length > SUGGEST_MAX_CHARS.message
      || (sender_name && String(sender_name).length > SUGGEST_MAX_CHARS.sender_name)
      || (location_slug && String(location_slug).length > SUGGEST_MAX_CHARS.location_slug)) {
    return jsonRes({ error: 'ההודעה ארוכה מדי' }, 413, request);
  }

  // כל קריאה שולחת מייל — מגבילים לפי IP, ונכשלים סגור אם D1 לא זמין
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  try {
    if (await hitRateLimit(env, 'locations_suggest', ip, SUGGEST_MAX_PER_WINDOW, SUGGEST_WINDOW_MS)) {
      return jsonRes({ error: 'יותר מדי הצעות. נסה שוב מאוחר יותר.' }, 429, request);
    }
  } catch (_) {
    return jsonRes({ error: 'שירות לא זמין' }, 503, request);
  }

  const isNew = type === 'new';
  // subject = כותרת המייל (plain text, לא HTML) — sender_name/location_slug גולמיים כאן זה בסדר
  const subject = isNew
    ? `הצעת מקום חדש${sender_name ? ` מ-${sender_name}` : ''}`
    : `תיקון למקום: ${location_slug}${sender_name ? ` מ-${sender_name}` : ''}`;

  // כל תוכן שמגיע מהמשתמש חייב escaping לפני הכנסה ל-HTML של המייל
  const safeSubject = escXml(subject);
  const safeSenderName = sender_name ? escXml(sender_name) : '';
  const safeLocationSlug = escXml(location_slug || '');
  const safeMessage = escXml(message);

  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;max-width:520px;margin:auto">
    <h2 style="color:#c8a96e">${safeSubject}</h2>
    ${safeSenderName ? `<p><strong>שם:</strong> ${safeSenderName}</p>` : ''}
    ${!isNew ? `<p><strong>מקום:</strong> ${safeLocationSlug}</p>` : ''}
    <p><strong>הודעה:</strong></p>
    <p style="background:#111;padding:1rem;border-radius:4px;white-space:pre-wrap">${safeMessage}</p>
  </div>`;

  const emailRes = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'Amit Photos <onboarding@resend.dev>', to: ['erez.family@gmail.com'], subject, html })
  });
  if (!emailRes.ok) return jsonRes({ error: 'שגיאה בשליחת המייל' }, 502, request);

  return jsonRes({ ok: true }, 200, request);
}

// ===== ADMIN LOCATIONS CRUD =====

async function enrichLocationWithAI(locationName, env) {
  if (!env.ANTHROPIC_API_KEY) return null;

  const GUIDE_PATHS = [
    '/camera/filters/', '/camera/composition/', '/camera/exposure/',
    '/camera/depth-of-field/', '/camera/white-balance/', '/camera/histogram/',
    '/camera/light/', '/camera/dynamic-range/', '/camera/controls/',
    '/camera/lenses/', '/camera/types/'
  ];

  const prompt = `You are helping a professional Israeli photographer catalog shooting locations.
For the location "${locationName}", return a JSON object with these fields:
- description: 2-3 sentences in Hebrew about the location and its photographic qualities
- best_time: best time(s) to photograph there (Hebrew, e.g. "זריחה — שעת הזהב")
- equipment: recommended camera equipment (Hebrew, e.g. "חצובה, עדשה 14-24mm, פילטר ND")
- my_tip: one personal photography tip in Hebrew, first person (e.g. "אני ממליץ להגיע...")
- coordinates: "lat,lng" GPS string for this location (e.g. "31.7683,35.2137"). For international locations use real GPS.
- related_guides: array of 1-3 paths from this list that are most relevant: ${JSON.stringify(GUIDE_PATHS)}
- when_to_visit: object with keys "summer","fall","winter","spring". Each value: {"rating":"good"|"ok"|"bad","note":"one short Hebrew sentence about light/weather/crowds"}
- recommended_gear: array of objects [{name:"Hebrew gear name", primary:true|false}]. Mark the single most important lens/item as primary:true. 3-6 items total.

Return ONLY valid JSON, no markdown fences, no extra text.`;

  try {
    const res = await claudeFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 1500,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      console.error('Anthropic API error:', res.status, errText.slice(0, 300));
      return null;
    }
    const data = await res.json();
    const text = data?.content?.[0]?.text || '';
    // Strip markdown fences if present
    const clean = text.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
    return JSON.parse(clean);
  } catch (e) {
    console.error('enrichLocationWithAI error:', e?.message);
    return null;
  }
}

async function handleAdminLocationsList(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  const { results } = await env.DB.prepare(`
    SELECT l.id, l.title, l.title_en, l.region, l.published,
           COUNT(lp.id) AS photo_count
    FROM locations l
    LEFT JOIN location_photos lp ON lp.location_id = l.id
    GROUP BY l.id
    ORDER BY l.created_at DESC
  `).all();
  return jsonRes(results || [], 200, request);
}

async function handleAdminLocationsCreate(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);

  const { title, region } = await request.json().catch(() => ({}));
  if (!title || !title.trim()) return jsonRes({ error: 'כותרת חסרה' }, 400, request);

  const id = slugify(title);
  const now = new Date().toISOString();

  const existing = await env.DB.prepare('SELECT id FROM locations WHERE id = ?').bind(id).first();
  if (existing) return jsonRes({ error: `slug "${id}" כבר קיים` }, 409, request);

  await env.DB.prepare(
    'INSERT INTO locations (id, title, region, published, created_at) VALUES (?,?,?,0,?)'
  ).bind(id, title.trim(), region || '', now).run();

  const enriched = await enrichLocationWithAI(title, env);
  if (enriched) {
    await env.DB.prepare(`
      UPDATE locations SET
        description = ?, best_time = ?, equipment = ?,
        my_tip = ?, coordinates = ?, related_guides = ?,
        when_to_visit = ?, recommended_gear = ?
      WHERE id = ?
    `).bind(
      enriched.description || '',
      enriched.best_time || '',
      enriched.equipment || '',
      enriched.my_tip || '',
      enriched.coordinates || '',
      JSON.stringify(enriched.related_guides || []),
      enriched.when_to_visit ? JSON.stringify(enriched.when_to_visit) : null,
      enriched.recommended_gear ? JSON.stringify(enriched.recommended_gear) : null,
      id
    ).run();
  }

  // האנגלית נוצרת כאן ולא רק בכפתור "Generate English" — אחרת מקום חדש מוצג בעברית בגרסה האנגלית של האתר
  if (enriched) {
    try { await handleAdminLocationsGenerateEn(request, env, id); } catch (e) { console.error('auto generate-en failed', id, e); }
  }

  const loc = await env.DB.prepare('SELECT * FROM locations WHERE id = ?').bind(id).first();
  const safeJson = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch { return fb; } };
  // extra_links חייב להיות מערך — renderEditor באדמין קורא לו .map (מחרוזת "[]" קורסת והעורך נשאר ריק)
  return jsonRes({ ...loc, related_guides: safeJson(loc.related_guides, []), extra_links: safeJson(loc.extra_links, []) }, 201, request);
}

async function handleAdminLocationsUpdate(request, env, slug) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'PUT') return jsonRes({ error: 'PUT only' }, 405, request);

  const body = await request.json().catch(() => ({}));
  const fields = [
    'title','region','description','best_time','equipment','my_tip','coordinates','published',
    'when_to_visit','recommended_gear',
    'title_en','description_en','best_time_en','equipment_en','my_tip_en'
  ];
  const sets = [];
  const vals = [];

  for (const f of fields) {
    if (body[f] !== undefined) {
      sets.push(`${f} = ?`);
      vals.push(f === 'published' ? (body[f] ? 1 : 0) : body[f]);
    }
  }
  if (body.related_guides !== undefined) {
    sets.push('related_guides = ?');
    vals.push(JSON.stringify(body.related_guides));
  }
  if (body.extra_links !== undefined) {
    sets.push('extra_links = ?');
    vals.push(JSON.stringify(body.extra_links));
  }
  if (body.when_to_visit_en !== undefined) {
    sets.push('when_to_visit_en = ?');
    vals.push(body.when_to_visit_en);
  }
  if (body.recommended_gear_en !== undefined) {
    sets.push('recommended_gear_en = ?');
    vals.push(body.recommended_gear_en);
  }

  if (sets.length === 0) return jsonRes({ error: 'אין שדות לעדכון' }, 400, request);

  const exists = await env.DB.prepare('SELECT id FROM locations WHERE id = ?').bind(slug).first();
  if (!exists) return jsonRes({ error: 'לא נמצא' }, 404, request);

  vals.push(slug);
  await env.DB.prepare(`UPDATE locations SET ${sets.join(', ')} WHERE id = ?`).bind(...vals).run();
  const loc = await env.DB.prepare('SELECT * FROM locations WHERE id = ?').bind(slug).first();
  if (!loc) return jsonRes({ error: 'לא נמצא' }, 404, request);
  const safeJson = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch { return fb; } };
  return jsonRes({ ...loc, related_guides: safeJson(loc.related_guides, []), extra_links: safeJson(loc.extra_links, []) }, 200, request);
}

async function handleAdminLocationsDelete(request, env, slug) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'DELETE') return jsonRes({ error: 'DELETE only' }, 405, request);

  const { results: exclusivePhotos } = await env.DB.prepare(
    "SELECT r2_key FROM location_photos WHERE location_id = ? AND type = 'exclusive' AND r2_key IS NOT NULL"
  ).bind(slug).all();
  for (const p of exclusivePhotos || []) {
    await env.PHOTOS.delete(p.r2_key).catch(() => {});
  }

  await env.DB.prepare('DELETE FROM location_photos WHERE location_id = ?').bind(slug).run();
  await env.DB.prepare('DELETE FROM locations WHERE id = ?').bind(slug).run();
  return jsonRes({ ok: true }, 200, request);
}

async function handleAdminLocationsEnrich(request, env, slug) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);

  const loc = await env.DB.prepare('SELECT title FROM locations WHERE id = ?').bind(slug).first();
  if (!loc) return jsonRes({ error: 'לא נמצא' }, 404, request);

  const enriched = await enrichLocationWithAI(loc.title, env);
  if (!enriched) return jsonRes({ error: 'AI enrich נכשל' }, 500, request);

  await env.DB.prepare(`
    UPDATE locations SET
      description = ?, best_time = ?, equipment = ?,
      my_tip = ?, coordinates = ?, related_guides = ?,
      when_to_visit = ?, recommended_gear = ?
    WHERE id = ?
  `).bind(
    enriched.description || '',
    enriched.best_time || '',
    enriched.equipment || '',
    enriched.my_tip || '',
    enriched.coordinates || '',
    JSON.stringify(enriched.related_guides || []),
    enriched.when_to_visit ? JSON.stringify(enriched.when_to_visit) : null,
    enriched.recommended_gear ? JSON.stringify(enriched.recommended_gear) : null,
    slug
  ).run();

  const updated = await env.DB.prepare('SELECT * FROM locations WHERE id = ?').bind(slug).first();
  return jsonRes({
    ...updated,
    related_guides: JSON.parse(updated.related_guides || '[]'),
    extra_links: JSON.parse(updated.extra_links || '[]'),
    when_to_visit: updated.when_to_visit ? JSON.parse(updated.when_to_visit) : null,
    recommended_gear: updated.recommended_gear ? JSON.parse(updated.recommended_gear) : null
  }, 200, request);
}

async function handleAdminLocationsGet(request, env, slug) {
  if (!await checkAuth(request, env)) return unauth(request);
  const loc = await env.DB.prepare('SELECT * FROM locations WHERE id = ?').bind(slug).first();
  if (!loc) return jsonRes({ error: 'לא נמצא' }, 404, request);
  const { results: photos } = await env.DB.prepare(
    'SELECT * FROM location_photos WHERE location_id = ? ORDER BY sort_order ASC'
  ).bind(slug).all();
  const safeJson = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };
  return jsonRes({
    ...loc,
    related_guides:     safeJson(loc.related_guides, []),
    extra_links:        safeJson(loc.extra_links, []),
    when_to_visit:      safeJson(loc.when_to_visit, null),
    recommended_gear:   safeJson(loc.recommended_gear, null),
    when_to_visit_en:   safeJson(loc.when_to_visit_en, null),
    recommended_gear_en: safeJson(loc.recommended_gear_en, null),
    photos: photos || []
  }, 200, request);
}

async function handleAdminLocationsGenerateEn(request, env, slug) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);
  if (!env.ANTHROPIC_API_KEY) return jsonRes({ error: 'ANTHROPIC_API_KEY חסר' }, 500, request);

  const loc = await env.DB.prepare('SELECT * FROM locations WHERE id = ?').bind(slug).first();
  if (!loc) return jsonRes({ error: 'לא נמצא' }, 404, request);

  const prompt = `You are Amit Erez, an Israeli travel photographer writing for an international photography audience.
Translate and adapt the following Hebrew photography location data to English. Write in first person, personal and inspiring tone, as if you visited this place yourself and want to help other photographers get the best shots.

Location data:
Title: ${loc.title}
Region: ${loc.region}
Description: ${loc.description || ''}
Best time to visit: ${loc.best_time || ''}
Equipment: ${loc.equipment || ''}
My tip: ${loc.my_tip || ''}
When to visit (JSON): ${loc.when_to_visit || 'null'}
Recommended gear (JSON): ${loc.recommended_gear || 'null'}

Return ONLY valid JSON with these exact keys — no markdown, no explanation:
{
  "title_en": "English title",
  "description_en": "Full adapted English description (3-5 sentences, vivid and location-specific)",
  "best_time_en": "Best time in English",
  "equipment_en": "Equipment in English",
  "my_tip_en": "Personal shooting tip in English",
  "when_to_visit_en": {"summer":{"rating":"ok","note":"English note"},"fall":{"rating":"good","note":"English note"},"winter":{"rating":"ok","note":"English note"},"spring":{"rating":"good","note":"English note"}},
  "recommended_gear_en": [{"name":"English gear name","primary":true}]
}

Rules:
- For when_to_visit_en: keep the exact same "rating" values from the Hebrew input, translate only the "note" values.
- For recommended_gear_en: keep the exact same "primary" boolean values, translate gear names to standard English photography terminology (e.g. "עדשה רחבה 16-35mm" becomes "Wide-angle 16-35mm").
- If a field is empty or null in Hebrew, return an empty string for its English version.`;

  const res = await claudeFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 1500,
      messages: [{ role: 'user', content: prompt }]
    })
  });

  if (!res.ok) return jsonRes({ error: 'Claude API נכשל', status: res.status }, 502, request);
  const data = await res.json();
  const text = (data.content?.[0]?.text || '').trim();

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return jsonRes({ error: 'JSON לא תקין מ-Claude' }, 500, request);
    try { parsed = JSON.parse(match[0]); } catch { return jsonRes({ error: 'JSON לא תקין מ-Claude' }, 500, request); }
  }

  const when_to_visit_en = typeof parsed.when_to_visit_en === 'object' ? JSON.stringify(parsed.when_to_visit_en) : (parsed.when_to_visit_en || null);
  const recommended_gear_en = Array.isArray(parsed.recommended_gear_en) ? JSON.stringify(parsed.recommended_gear_en) : (parsed.recommended_gear_en || null);

  await env.DB.prepare(`
    UPDATE locations SET
      title_en = ?, description_en = ?, best_time_en = ?,
      equipment_en = ?, my_tip_en = ?,
      when_to_visit_en = ?, recommended_gear_en = ?
    WHERE id = ?
  `).bind(
    parsed.title_en || '',
    parsed.description_en || '',
    parsed.best_time_en || '',
    parsed.equipment_en || '',
    parsed.my_tip_en || '',
    when_to_visit_en,
    recommended_gear_en,
    slug
  ).run();

  // העורך באדמין ממלא את כל שדות ה-EN מהתשובה — בלי זה רק הכותרת מופיעה ושמירה מוחקת את השאר
  return jsonRes({
    message: 200,
    title_en: parsed.title_en || '',
    description_en: parsed.description_en || '',
    best_time_en: parsed.best_time_en || '',
    equipment_en: parsed.equipment_en || '',
    my_tip_en: parsed.my_tip_en || '',
    when_to_visit_en: when_to_visit_en || '',
    recommended_gear_en: recommended_gear_en || ''
  }, 200, request);
}

// ===== LOCATION PHOTOS MANAGEMENT =====

async function handleAdminLocationPhotosAdd(request, env, slug) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);

  const loc = await env.DB.prepare('SELECT id FROM locations WHERE id = ?').bind(slug).first();
  if (!loc) return jsonRes({ error: 'מקום לא נמצא' }, 404, request);

  const contentType = request.headers.get('content-type') || '';

  if (contentType.includes('multipart/form-data')) {
    const formData = await request.formData();
    const file = formData.get('file');
    const forSale = formData.get('for_sale') === '1' ? 1 : 0;
    if (!file) return jsonRes({ error: 'קובץ חסר' }, 400, request);

    const ext = file.name.split('.').pop().toLowerCase() || 'jpg';
    const uuid = crypto.randomUUID();
    const r2Key = `locations/${slug}/${uuid}.${ext}`;
    const buf = await file.arrayBuffer();
    await env.PHOTOS.put(r2Key, buf, { httpMetadata: { contentType: file.type || 'image/jpeg' } });

    const url = `${new URL(request.url).origin}/photos/${r2Key}`;
    const { results: maxSort } = await env.DB.prepare(
      'SELECT MAX(sort_order) AS m FROM location_photos WHERE location_id = ?'
    ).bind(slug).all();
    const nextSort = (maxSort?.[0]?.m ?? -1) + 1;

    const id = crypto.randomUUID();
    await env.DB.prepare(
      'INSERT INTO location_photos (id, location_id, type, r2_key, url, thumbnail, sort_order, for_sale) VALUES (?,?,?,?,?,?,?,?)'
    ).bind(id, slug, 'exclusive', r2Key, url, url, nextSort, forSale).run();

    return jsonRes({ id, type: 'exclusive', url, thumbnail: url, sort_order: nextSort, for_sale: forSale }, 201, request);

  } else {
    const { photo_id, for_sale } = await request.json().catch(() => ({}));
    if (!photo_id) return jsonRes({ error: 'photo_id חסר' }, 400, request);

    const photo = await env.DB.prepare('SELECT url, thumbnail FROM photos WHERE id = ?').bind(photo_id).first();
    if (!photo) return jsonRes({ error: 'תמונה לא נמצאה' }, 404, request);

    const { results: maxSort } = await env.DB.prepare(
      'SELECT MAX(sort_order) AS m FROM location_photos WHERE location_id = ?'
    ).bind(slug).all();
    const nextSort = (maxSort?.[0]?.m ?? -1) + 1;

    const id = crypto.randomUUID();
    await env.DB.prepare(
      'INSERT INTO location_photos (id, location_id, type, photo_id, url, thumbnail, sort_order, for_sale) VALUES (?,?,?,?,?,?,?,?)'
    ).bind(id, slug, 'gallery', photo_id, photo.url, photo.thumbnail, nextSort, for_sale ? 1 : 0).run();

    return jsonRes({ id, type: 'gallery', photo_id, url: photo.url, thumbnail: photo.thumbnail, sort_order: nextSort, for_sale: for_sale ? 1 : 0 }, 201, request);
  }
}

async function handleAdminLocationPhotosDelete(request, env, slug, photoEntryId) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'DELETE') return jsonRes({ error: 'DELETE only' }, 405, request);

  const entry = await env.DB.prepare(
    "SELECT type, r2_key FROM location_photos WHERE id = ? AND location_id = ?"
  ).bind(photoEntryId, slug).first();
  if (!entry) return jsonRes({ error: 'לא נמצא' }, 404, request);

  if (entry.type === 'exclusive' && entry.r2_key) {
    await env.PHOTOS.delete(entry.r2_key).catch(() => {});
  }

  await env.DB.prepare('DELETE FROM location_photos WHERE id = ?').bind(photoEntryId).run();
  return jsonRes({ ok: true }, 200, request);
}

async function handleAdminLocationPhotosReorder(request, env, slug) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'POST only' }, 405, request);

  const { order } = await request.json().catch(() => ({}));
  if (!Array.isArray(order)) return jsonRes({ error: 'order חסר' }, 400, request);

  for (let i = 0; i < order.length; i++) {
    await env.DB.prepare(
      'UPDATE location_photos SET sort_order = ? WHERE id = ? AND location_id = ?'
    ).bind(i, order[i], slug).run();
  }
  return jsonRes({ ok: true }, 200, request);
}

async function handleAdminLocationPhotoAddToGallery(request, env, slug, photoId) {
  if (!await checkAuth(request, env)) return unauth(request);

  const { category } = await request.json().catch(() => ({}));
  if (!category) return jsonRes({ error: 'קטגוריה חסרה' }, 400, request);

  // Get the location photo record
  const locPhoto = await env.DB.prepare(
    'SELECT url, thumbnail, r2_key FROM location_photos WHERE id = ? AND location_id = ?'
  ).bind(photoId, slug).first();
  if (!locPhoto) return jsonRes({ error: 'תמונה לא נמצאה' }, 404, request);

  // Generate AI title
  const title = await generateHebrewTitle(locPhoto.url, category, env) || category;

  // Insert into photos table
  const newId = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO photos (id, title, category, description, filename, r2_key, url, thumbnail, created_at, published, is_new)
     VALUES (?,?,?,?,?,?,?,?,?,1,1)`
  ).bind(
    newId, title, category, '', '',
    locPhoto.r2_key || '',
    locPhoto.url,
    locPhoto.thumbnail || locPhoto.url,
    now
  ).run();

  // Link the new gallery photo back to the location photo entry
  await env.DB.prepare(
    'UPDATE location_photos SET photo_id = ?, for_sale = 1 WHERE id = ? AND location_id = ?'
  ).bind(newId, photoId, slug).run();

  return jsonRes({ id: newId, title, category }, 201, request);
}

// ===== PINTEREST =====
async function findOrCreateBoard(categoryName, env, token) {
  const cacheKey = `pinterest_board_${categoryName}`;
  const cached = await env.DB.prepare(`SELECT value FROM settings WHERE key=?`).bind(cacheKey).first();
  if (cached) return cached.value;

  const boardsRes = await fetch('https://api.pinterest.com/v5/boards?page_size=100', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const boardsData = await boardsRes.json();
  const boards = boardsData.items || [];

  const match = boards.find(b => b.name.toLowerCase() === categoryName.toLowerCase());
  const upsertCache = (id) => env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`
  ).bind(cacheKey, id).run();

  if (match) {
    await upsertCache(match.id);
    return match.id;
  }

  const createRes = await fetch('https://api.pinterest.com/v5/boards', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: categoryName, privacy: 'PUBLIC' }),
  });
  const board = await createRes.json();
  if (board.id) {
    await upsertCache(board.id);
    return board.id;
  }
  return null;
}

function toAbsolutePhotoUrl(url) {
  if (!url) return '';
  const s = url.trim();
  if (s.startsWith('http')) return s;
  return `https://amitphotos.com${s.startsWith('/') ? '' : '/'}${s}`;
}

function pinterestCampaignLink(photoId) {
  const params = new URLSearchParams({
    photo: String(photoId),
    buy: '1',
    utm_source: 'pinterest',
    utm_medium: 'organic_social',
    utm_campaign: 'gallery_pins',
    utm_content: String(photoId),
  });
  return `https://amitphotos.com/?${params}`;
}

async function autoPostPhotoToPinterest(photoId, photo, env) {
  try {
    const token = await getPinterestToken(env);
    if (!token || !photo.category) return;
    const photoUrl = toAbsolutePhotoUrl(photo.url);
    const link = pinterestCampaignLink(photoId);
    const [boardId, boardIdEn, titleEn] = await Promise.all([
      findOrCreateBoard(photo.category, env, token),
      findOrCreateBoardEn(photo.category, env, token),
      translateTitleEn(photo.title, photo.description, photo.category, env),
    ]);
    if (boardId) {
      const pinRes = await fetch('https://api.pinterest.com/v5/pins', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          link, title: photo.title || '',
          description: (photo.description || '') + '\n\nעמית ארז צילום | amitphotos.com',
          board_id: boardId,
          media_source: { source_type: 'image_url', url: photoUrl },
        }),
      });
      const pinData = await pinRes.json();
      if (pinData.id) await env.DB.prepare(`UPDATE photos SET pinterest_pin_id=? WHERE id=?`).bind(pinData.id, photoId).run();
    }
    if (boardIdEn) {
      await new Promise(r => setTimeout(r, 600));
      const englishCategory = HE_TO_EN_CATEGORY[photo.category] || photo.category;
      const pinResEn = await fetch('https://api.pinterest.com/v5/pins', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          link, title: titleEn || `${englishCategory} | Amit Erez`,
          description: pinterestDescriptionEn(photo, englishCategory, paymentsEnabled(env)),
          board_id: boardIdEn,
          media_source: { source_type: 'image_url', url: photoUrl },
        }),
      });
      const pinDataEn = await pinResEn.json();
      if (pinDataEn.id) await env.DB.prepare(`UPDATE photos SET pinterest_pin_id_en=? WHERE id=?`).bind(pinDataEn.id, photoId).run();
    }
  } catch { /* silent */ }
}

async function handlePinterestRenameBoards(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'unauth' }, 401, request);
  const token = await getPinterestToken(env);
  if (!token) return jsonRes({ error: 'Pinterest לא מחובר' }, 400, request);

  const boardsRes = await fetch('https://api.pinterest.com/v5/boards?page_size=100', {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!boardsRes.ok) return jsonRes({ error: 'שגיאה בטעינת לוחות' }, 500, request);
  const { items: boards } = await boardsRes.json();

  const renamed = [], skipped = [];
  for (const board of boards) {
    const englishName = HE_TO_EN_CATEGORY[board.name];
    if (!englishName) { skipped.push(board.name); continue; }
    if (board.name === englishName) { skipped.push(board.name); continue; }
    const patch = await fetch(`https://api.pinterest.com/v5/boards/${board.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: englishName })
    });
    if (patch.ok) renamed.push({ from: board.name, to: englishName });
    else skipped.push(`${board.name} (error ${patch.status})`);
  }
  return jsonRes({ renamed, skipped, total: boards.length }, 200, request);
}

async function handlePinterestSyncByCategory(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'unauth' }, 401, request);
  const token = await getPinterestToken(env);
  if (!token) return jsonRes({ error: 'Pinterest לא מחובר' }, 400, request);
  const perCategory = Math.min(parseInt(new URL(request.url).searchParams.get('per') || '3'), 5);

  // Select up to N unpinned photos per category
  const { results } = await env.DB.prepare(`
    SELECT * FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY category ORDER BY created_at DESC) as rn
      FROM photos
      WHERE (pinterest_pin_id IS NULL OR pinterest_pin_id='') AND published=1 AND r2_key IS NOT NULL AND r2_key != ''
    ) WHERE rn <= ?
  `).bind(perCategory).all();

  let posted = 0, failed = 0;
  const errors = [];
  for (const photo of results) {
    try {
      const boardId = await findOrCreateBoard(photo.category, env, token);
      if (!boardId) { failed++; errors.push(`no_board:${photo.category}`); continue; }
      const photoUrl = toAbsolutePhotoUrl(photo.url);
      const pinRes = await fetch('https://api.pinterest.com/v5/pins', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          link: pinterestCampaignLink(photo.id),
          title: photo.title || '',
          description: (photo.description || '') + '\n\nעמית ארז צילום | amitphotos.com',
          board_id: boardId,
          media_source: { source_type: 'image_url', url: photoUrl },
        }),
      });
      const pinData = await pinRes.json();
      if (pinData.id) {
        await env.DB.prepare(`UPDATE photos SET pinterest_pin_id=? WHERE id=?`).bind(pinData.id, photo.id).run();
        posted++;
      } else {
        failed++;
        if (errors.length < 10) errors.push(pinData.message || pinData.code || JSON.stringify(pinData).slice(0, 120));
      }
    } catch(e) { failed++; if (errors.length < 10) errors.push(e.message); }
    await new Promise(r => setTimeout(r, 600));
  }
  const remaining = await env.DB.prepare(
    `SELECT COUNT(*) as cnt FROM photos WHERE (pinterest_pin_id IS NULL OR pinterest_pin_id='') AND published=1 AND r2_key IS NOT NULL AND r2_key != ''`
  ).first();
  return jsonRes({ posted, failed, errors, remaining: remaining?.cnt || 0, categories: [...new Set(results.map(p => p.category))] }, 200, request);
}

async function handlePinterestSyncAll(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'unauth' }, 401, request);
  const token = await getPinterestToken(env);
  if (!token) return jsonRes({ error: 'Pinterest לא מחובר' }, 400, request);
  const limit = Math.min(parseInt(new URL(request.url).searchParams.get('limit') || '20'), 20);
  const { results } = await env.DB.prepare(
    `SELECT * FROM photos WHERE (pinterest_pin_id IS NULL OR pinterest_pin_id='') AND published=1 AND r2_key IS NOT NULL AND r2_key != '' ORDER BY created_at DESC LIMIT ?`
  ).bind(limit).all();
  let posted = 0, failed = 0;
  const errors = [];
  for (const photo of results) {
    try {
      const boardId = await findOrCreateBoard(photo.category, env, token);
      if (!boardId) { failed++; errors.push(`no_board:${photo.category}`); continue; }
      const photoUrl = toAbsolutePhotoUrl(photo.url);
      const pinRes = await fetch('https://api.pinterest.com/v5/pins', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          link: pinterestCampaignLink(photo.id),
          title: photo.title || '',
          description: (photo.description || '') + '\n\nעמית ארז צילום | amitphotos.com',
          board_id: boardId,
          media_source: { source_type: 'image_url', url: photoUrl },
        }),
      });
      const pinData = await pinRes.json();
      if (pinData.id) {
        await env.DB.prepare(`UPDATE photos SET pinterest_pin_id=? WHERE id=?`).bind(pinData.id, photo.id).run();
        posted++;
      } else {
        failed++;
        if (errors.length < 10) errors.push(pinData.message || pinData.code || JSON.stringify(pinData).slice(0, 120));
      }
    } catch(e) { failed++; if (errors.length < 10) errors.push(e.message); }
    await new Promise(r => setTimeout(r, 600));
  }
  const remaining = await env.DB.prepare(
    `SELECT COUNT(*) as cnt FROM photos WHERE (pinterest_pin_id IS NULL OR pinterest_pin_id='') AND published=1 AND r2_key IS NOT NULL AND r2_key != ''`
  ).first();
  return jsonRes({ posted, failed, errors, remaining: remaining?.cnt || 0 }, 200, request);
}

async function handlePinterestSyncEn(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'unauth' }, 401, request);
  const token = await getPinterestToken(env);
  if (!token) return jsonRes({ error: 'Pinterest לא מחובר' }, 400, request);
  const limit = Math.min(parseInt(new URL(request.url).searchParams.get('limit') || '3'), 5);
  const { results } = await env.DB.prepare(
    `SELECT * FROM photos WHERE (pinterest_pin_id_en IS NULL OR pinterest_pin_id_en='') AND published=1 AND r2_key IS NOT NULL AND r2_key != '' ORDER BY created_at DESC LIMIT ?`
  ).bind(limit).all();
  let posted = 0, failed = 0;
  const errors = [];
  for (const photo of results) {
    try {
      const [boardIdEn, titleEn] = await Promise.all([
        findOrCreateBoardEn(photo.category, env, token),
        translateTitleEn(photo.title, photo.description, photo.category, env),
      ]);
      if (!boardIdEn) { failed++; errors.push(`no_en_board:${photo.category}`); continue; }
      const photoUrl = toAbsolutePhotoUrl(photo.url);
      const englishCategory = HE_TO_EN_CATEGORY[photo.category] || photo.category;
      const pinRes = await fetch('https://api.pinterest.com/v5/pins', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          link: pinterestCampaignLink(photo.id),
          title: titleEn || `${englishCategory} | Amit Erez`,
          description: pinterestDescriptionEn(photo, englishCategory, paymentsEnabled(env)),
          board_id: boardIdEn,
          media_source: { source_type: 'image_url', url: photoUrl },
        }),
      });
      const pinData = await pinRes.json();
      if (pinData.id) {
        await env.DB.prepare(`UPDATE photos SET pinterest_pin_id_en=? WHERE id=?`).bind(pinData.id, photo.id).run();
        posted++;
      } else {
        failed++;
        if (errors.length < 5) errors.push(pinData.message || pinData.code || JSON.stringify(pinData).slice(0, 100));
      }
    } catch(e) { failed++; if (errors.length < 5) errors.push(e.message); }
    await new Promise(r => setTimeout(r, 500));
  }
  const remaining = await env.DB.prepare(
    `SELECT COUNT(*) as cnt FROM photos WHERE (pinterest_pin_id_en IS NULL OR pinterest_pin_id_en='') AND published=1 AND r2_key IS NOT NULL AND r2_key != ''`
  ).first();
  return jsonRes({ posted, failed, errors, remaining: remaining?.cnt || 0 }, 200, request);
}


async function handlePinterestUpdateLinks(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'unauth' }, 401, request);
  const token = await getPinterestToken(env);
  if (!token) return jsonRes({ error: 'Pinterest לא מחובר' }, 400, request);
  const { results } = await env.DB.prepare(
    `SELECT id, pinterest_pin_id FROM photos WHERE pinterest_pin_id IS NOT NULL AND pinterest_pin_id != '' AND published=1`
  ).all();
  let updated = 0, failed = 0;
  const errors = [];
  for (const photo of results) {
    try {
      const res = await fetch(`https://api.pinterest.com/v5/pins/${photo.pinterest_pin_id}`, {
        method: 'PATCH',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ link: pinterestCampaignLink(photo.id) }),
      });
      if (res.ok) { updated++; }
      else {
        failed++;
        if (errors.length < 5) {
          const d = await res.json().catch(() => ({}));
          errors.push(d.message || res.status);
        }
      }
    } catch(e) { failed++; if (errors.length < 5) errors.push(e.message); }
    await new Promise(r => setTimeout(r, 300));
  }
  return jsonRes({ updated, failed, errors, total: results.length }, 200, request);
}

async function storePinterestTokens(env, tokenData) {
  const { access_token, refresh_token, expires_in, refresh_token_expires_in } = tokenData;
  const expiresAt = Date.now() + (expires_in || 2592000) * 1000;
  const upsert = (k, v) => env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`
  ).bind(k, String(v)).run();
  const ops = [
    upsert('pinterest_access_token', access_token),
    upsert('pinterest_token_expires_at', expiresAt),
  ];
  if (refresh_token) ops.push(upsert('pinterest_refresh_token', refresh_token));
  await Promise.all(ops);
}

async function getPinterestToken(env) {
  const [tokenRow, expiryRow, refreshRow] = await Promise.all([
    env.DB.prepare("SELECT value FROM settings WHERE key='pinterest_access_token'").first(),
    env.DB.prepare("SELECT value FROM settings WHERE key='pinterest_token_expires_at'").first(),
    env.DB.prepare("SELECT value FROM settings WHERE key='pinterest_refresh_token'").first(),
  ]);
  if (!tokenRow) return null;
  const expiresAt = parseInt(expiryRow?.value || '0');
  if (Date.now() < expiresAt - 60000) return tokenRow.value;
  if (!refreshRow) return null;
  try {
    const credentials = btoa(`${env.PINTEREST_APP_ID}:${env.PINTEREST_APP_SECRET}`);
    const res = await fetch('https://api.pinterest.com/v5/oauth/token', {
      method: 'POST',
      headers: { 'Authorization': `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshRow.value }),
    });
    const data = await res.json();
    if (!data.access_token) return null;
    await storePinterestTokens(env, data);
    return data.access_token;
  } catch { return null; }
}

async function handlePinterestStatus(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'unauth' }, 401, request);
  const token = await getPinterestToken(env);
  if (!token) return jsonRes({ connected: false }, 200, request);
  const [usernameRow, boardsRes] = await Promise.all([
    env.DB.prepare("SELECT value FROM settings WHERE key='pinterest_username'").first(),
    fetch('https://api.pinterest.com/v5/boards?page_size=50', { headers: { Authorization: `Bearer ${token}` } }),
  ]);
  if (!boardsRes.ok) return jsonRes({ connected: false, expired: true }, 200, request);
  const boardsData = await boardsRes.json();
  return jsonRes({ connected: true, username: usernameRow?.value || '', boards: boardsData.items || [] }, 200, request);
}

async function handlePinterestPost(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'unauth' }, 401, request);
  const { photo_id, board_id, description } = await request.json();
  if (!photo_id || !board_id) return jsonRes({ error: 'photo_id ו-board_id נדרשים' }, 400, request);
  const token = await getPinterestToken(env);
  if (!token) return jsonRes({ error: 'Pinterest לא מחובר — חבר חשבון בהגדרות' }, 400, request);
  const photo = await env.DB.prepare('SELECT * FROM photos WHERE id=?').bind(photo_id).first();
  if (!photo) return jsonRes({ error: 'תמונה לא נמצאה' }, 404, request);
  const pinRes = await fetch('https://api.pinterest.com/v5/pins', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      link: pinterestCampaignLink(photo_id),
      title: photo.title || '',
      description: description || ((photo.description || '') + ' | עמית ארז צילום'),
      board_id,
      media_source: { source_type: 'image_url', url: toAbsolutePhotoUrl(photo.url) },
    }),
  });
  const pinData = await pinRes.json();
  if (!pinRes.ok) return jsonRes({ error: pinData.message || 'שגיאה ביצירת פין' }, 500, request);
  return jsonRes({ success: true, pin_id: pinData.id, pin_url: `https://www.pinterest.com/pin/${pinData.id}/` }, 200, request);
}

async function handlePinterestBoards(request, env) {
  if (!await checkAuth(request, env)) return jsonRes({ error: 'unauth' }, 401, request);
  const token = await getPinterestToken(env);
  if (!token) return jsonRes({ error: 'Pinterest לא מחובר' }, 400, request);
  const boardsRes = await fetch('https://api.pinterest.com/v5/boards?page_size=50', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const boards = await boardsRes.json();
  return jsonRes({ boards: boards.items || [] }, 200, request);
}

// OAuth של Pinterest: רק אדמין מחובר יכול להתחיל חיבור, וה-state נשמר ב-D1
// (חד-פעמי, 10 דקות) וגם בעוגייה של הדפדפן שהתחיל. בלי זה כל אחד יכל לשלוח
// ל-callback קוד של חשבון Pinterest שלו ולהחליף את החשבון המחובר לאתר.
const PINTEREST_STATE_TTL_MS = 10 * 60 * 1000;
const PINTEREST_STATE_COOKIE = 'pinterest_oauth_state';

async function handlePinterestAuth(request, env) {
  const origin = new URL(request.url).origin;
  if (!await checkAuth(request, env)) {
    return Response.redirect(`${origin}/admin.html?section=pinterest&pinterest_error=login_required`, 302);
  }
  const appId = env.PINTEREST_APP_ID;
  if (!appId) return new Response('PINTEREST_APP_ID לא מוגדר', { status: 500 });
  const redirectUri = `${origin}/api/pinterest/callback`;
  const state = crypto.randomUUID();
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS oauth_states (state TEXT PRIMARY KEY, provider TEXT NOT NULL, expires_at TEXT NOT NULL)'
  ).run();
  await env.DB.prepare('DELETE FROM oauth_states WHERE expires_at < ?').bind(new Date().toISOString()).run();
  await env.DB.prepare('INSERT INTO oauth_states (state, provider, expires_at) VALUES (?, ?, ?)')
    .bind(state, 'pinterest', new Date(Date.now() + PINTEREST_STATE_TTL_MS).toISOString()).run();
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'boards:read,boards:write,pins:read,pins:write,user_accounts:read',
    state,
  });
  return new Response(null, {
    status: 302,
    headers: {
      Location: `https://www.pinterest.com/oauth/?${params}`,
      // Lax ולא Strict: העוגייה צריכה לחזור בהפניה מ-pinterest.com
      'Set-Cookie': `${PINTEREST_STATE_COOKIE}=${state}; Path=/api/pinterest/callback; HttpOnly; Secure; SameSite=Lax; Max-Age=${PINTEREST_STATE_TTL_MS / 1000}`,
      'Cache-Control': 'no-store',
    },
  });
}

async function consumePinterestState(request, env, state) {
  if (!state) return false;
  const cookieState = (request.headers.get('Cookie') || '')
    .match(new RegExp(`(?:^|;\\s*)${PINTEREST_STATE_COOKIE}=([^;]+)`))?.[1];
  if (!cookieState || cookieState !== state) return false;
  try {
    const res = await env.DB.prepare(
      "DELETE FROM oauth_states WHERE state = ? AND provider = 'pinterest' AND expires_at > ?"
    ).bind(state, new Date().toISOString()).run();
    return (res?.meta?.changes || 0) === 1;
  } catch (_) {
    return false;
  }
}

async function handlePinterestCallback(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error');
  const origin = url.origin;
  const redirectUri = `${origin}/api/pinterest/callback`;

  // בודקים את ה-state לפני כל דבר אחר, ומוחקים אותו (חד-פעמי)
  if (!await consumePinterestState(request, env, url.searchParams.get('state'))) {
    return Response.redirect(`${origin}/admin.html?section=pinterest&pinterest_error=invalid_state`, 302);
  }

  if (error || !code) {
    return Response.redirect(`${origin}/admin.html?section=pinterest&pinterest_error=${encodeURIComponent(error || 'no_code')}`, 302);
  }

  try {
    const credentials = btoa(`${env.PINTEREST_APP_ID}:${env.PINTEREST_APP_SECRET}`);
    const tokenRes = await fetch('https://api.pinterest.com/v5/oauth/token', {
      method: 'POST',
      headers: { 'Authorization': `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) throw new Error(tokenData.message || 'no token');

    await storePinterestTokens(env, tokenData);

    const userRes = await fetch('https://api.pinterest.com/v5/user_account', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const userData = await userRes.json();
    if (userData.username) {
      await env.DB.prepare(
        `INSERT INTO settings (key, value) VALUES ('pinterest_username', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`
      ).bind(userData.username).run();
    }

    return Response.redirect(`${origin}/admin.html?section=pinterest&pinterest=connected`, 302);
  } catch (e) {
    return Response.redirect(`${origin}/admin.html?section=pinterest&pinterest_error=${encodeURIComponent(e.message)}`, 302);
  }
}

// ===== NEWSLETTER SYSTEM =====

const NL_GUIDE_SLUGS = [
  'lenses','light','exposure','depth-of-field','filters',
  'composition','white-balance','histogram','dynamic-range',
  'editing','software','sports','macro','types',
  'visual-language','controls','landscape','portrait','focus'
];

const NL_GUIDE_TITLES = {
  'lenses':         { he: 'עדשות',             en: 'Lenses' },
  'light':          { he: 'אור וצבע',           en: 'Light & Color' },
  'exposure':       { he: 'חשיפה',              en: 'Exposure' },
  'depth-of-field': { he: 'עומק שדה',           en: 'Depth of Field' },
  'filters':        { he: 'פילטרים',            en: 'Filters' },
  'composition':    { he: 'קומפוזיציה',         en: 'Composition' },
  'white-balance':  { he: 'איזון לבן',          en: 'White Balance' },
  'histogram':      { he: 'היסטוגרם',           en: 'Histogram' },
  'dynamic-range':  { he: 'טווח דינמי',         en: 'Dynamic Range' },
  'editing':        { he: 'עריכה בסיסית',       en: 'Basic Editing' },
  'software':       { he: 'תוכנות עריכה',       en: 'Editing Software' },
  'sports':         { he: 'ספורט ותנועה',       en: 'Sports & Motion' },
  'macro':          { he: 'צילום מאקרו',         en: 'Macro Photography' },
  'types':          { he: 'סוגי מצלמות',        en: 'Camera Types' },
  'visual-language':{ he: 'שפה ויזואלית',       en: 'Visual Language' },
  'controls':       { he: 'כפתורי המצלמה',      en: 'Camera Controls' },
  'landscape':      { he: 'לנדסקייפ',           en: 'Landscape' },
  'portrait':       { he: 'פורטרט',             en: 'Portrait' },
  'focus':          { he: 'פוקוס',              en: 'Focus Techniques' },
};

async function nlGetSetting(env, key) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first();
  return row?.value ?? null;
}

async function nlSetSetting(env, key, value) {
  await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`
  ).bind(key, String(value)).run();
}

async function nlPickHeroPhoto(env) {
  const lastId = await nlGetSetting(env, 'nl_last_hero_id') || '';
  const row = await env.DB.prepare(
    `SELECT id, title, url, thumbnail, category FROM photos WHERE id != ? AND published=1 ORDER BY created_at DESC LIMIT 1`
  ).bind(lastId).first();
  return row || null;
}

async function nlPickGuide(env) {
  const raw = await nlGetSetting(env, 'nl_guide_index');
  const idx = parseInt(raw || '0', 10) || 0;
  const slug = NL_GUIDE_SLUGS[idx % NL_GUIDE_SLUGS.length];
  return { slug, idx, ...NL_GUIDE_TITLES[slug] };
}

async function nlPickLocation(env) {
  const raw = await nlGetSetting(env, 'nl_location_index');
  const idx = parseInt(raw || '0', 10) || 0;
  const { results } = await env.DB.prepare(
    `SELECT id, title, description, best_time, my_tip FROM locations WHERE published=1 ORDER BY id LIMIT 1 OFFSET ?`
  ).bind(idx).all();
  let loc = null;
  if (!results.length) {
    const first = await env.DB.prepare(
      `SELECT id, title, description, best_time, my_tip FROM locations WHERE published=1 ORDER BY id LIMIT 1`
    ).first();
    loc = first ? { ...first, idx: 0 } : null;
  } else {
    loc = results[0] ? { ...results[0], idx } : null;
  }
  if (!loc) return null;
  const { results: locPhotos } = await env.DB.prepare(
    'SELECT url, thumbnail FROM location_photos WHERE location_id = ? ORDER BY sort_order ASC LIMIT 4'
  ).bind(loc.id).all();
  loc.photos = (locPhotos || []).map(p => toAbsolutePhotoUrl(p.url || p.thumbnail));
  return loc;
}

async function nlPickGalleryPhotos(env, heroPhotoId, heroCategory) {
  if (heroCategory) {
    const { results: samecat } = await env.DB.prepare(
      'SELECT id, title, url FROM photos WHERE published=1 AND id != ? AND category=? ORDER BY RANDOM() LIMIT 3'
    ).bind(heroPhotoId, heroCategory).all();
    if ((samecat || []).length >= 2)
      return samecat.map(p => ({ id: p.id, title: p.title || '', url: toAbsolutePhotoUrl(p.url) }));
  }
  const { results } = await env.DB.prepare(
    'SELECT id, title, url FROM photos WHERE published=1 AND id != ? ORDER BY RANDOM() LIMIT 3'
  ).bind(heroPhotoId).all();
  return (results || []).map(p => ({ id: p.id, title: p.title || '', url: toAbsolutePhotoUrl(p.url) }));
}

async function nlPickNewPhotos(env, heroPhotoId) {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { results } = await env.DB.prepare(
    'SELECT id, title, url, thumbnail, category FROM photos WHERE published=1 AND id != ? AND created_at >= ? ORDER BY created_at DESC LIMIT 6'
  ).bind(heroPhotoId, cutoff).all();
  return (results || []).map(p => ({
    id: p.id, title: p.title || '',
    url: toAbsolutePhotoUrl(p.url || p.thumbnail),
    category: p.category || ''
  }));
}

async function nlGenerateContent(env, heroPhoto, guide, location, type) {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set');

  let userPrompt;
  if (type === 'full') {
    userPrompt = `כתוב תוכן לניוזלטר צילום חודשי. החזר JSON בלבד (ללא markdown), עם השדות הבאים:

{
  "hero_text_he": "פסקה קצרה (2-3 משפטים) בעברית תקנית על התמונה",
  "hero_text_en": "same paragraph in English",
  "guide_text_he": "2 משפטים מעניינים על המדריך הזה",
  "guide_text_en": "same in English",
  "location_text_he": "2-3 משפטים על המקום — מה מיוחד בו, מתי ללכת",
  "location_text_en": "same in English",
  "tip_title_he": "כותרת קצרה לטיפ (5-7 מילים)",
  "tip_title_en": "short tip title in English",
  "tip_text_he": "טיפ צילום שלא קיים באתר — מקורי, פרקטי, 2-3 משפטים",
  "tip_text_en": "same tip in English",
  "guide_steps": [
    {"num": 1, "title_he": "שם השלב (3-5 מילים)", "title_en": "step name", "text_he": "הסבר קצר (2-3 משפטים)", "text_en": "same in English"},
    {"num": 2, "title_he": "...", "title_en": "...", "text_he": "...", "text_en": "..."},
    {"num": 3, "title_he": "...", "title_en": "...", "text_he": "...", "text_en": "..."}
  ]
}

פרטים לתוכן:
- תמונה: "${heroPhoto.title}" (קטגוריה: ${heroPhoto.category || 'טבע'})
- מדריך: "${guide.he}"
- מקום: "${location.title}" — ${location.description || ''} — הזמן הטוב: ${location.best_time || 'לא צוין'}`;
  } else {
    userPrompt = `כתוב תוכן להבזק — ניוזלטר קצר ומהיר. כתוב בגוף ראשון, כאילו עמית שולח הודעה ספונטנית לחברים. החזר JSON בלבד:

{
  "hero_text_he": "1-2 משפטים אישיים — מה אני מרגיש כלפי התמונה הזו, או מה קרה ברגע הצילום",
  "hero_text_en": "same in English",
  "tip_text_he": "טיפ אחד שימושי שאני עצמי משתמש בו — קצר, ספציפי, לא כללי",
  "tip_text_en": "same in English"
}

תמונה: "${heroPhoto.title}" (קטגוריה: ${heroPhoto.category || 'טבע'})`;
  }

  const reqBody = JSON.stringify({
    model: 'claude-opus-4-7',
    max_tokens: 3500,
    system: 'אתה כותב בשמו של עמית, צלם ישראלי. כתוב תמיד בגוף ראשון ("אני", "לי", "שלי", "צילמתי"). טון אישי וחם, כאילו עמית כותב לחברים קרובים שאוהבים צילום — לא שיווקי, לא פורמלי, אמיתי. החזר JSON תקין בלבד, ללא שום טקסט נוסף.',
    messages: [{ role: 'user', content: userPrompt }]
  });
  const reqHeaders = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };

  let res;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, attempt * 3000));
    res = await claudeFetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: reqHeaders, body: reqBody });
    if (res.status !== 529) break;
  }

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Claude API ${res.status}: ${err.slice(0, 200)}`);
  }

  const data = await res.json();
  const raw = (data.content?.[0]?.text ?? '').trim();
  if (!raw) throw new Error('Claude returned empty response');
  const jsonStr = raw.startsWith('```') ? raw.replace(/^```json?\n?/, '').replace(/\n?```$/, '') : raw;
  try { return JSON.parse(jsonStr); } catch { throw new Error(`Claude JSON parse failed: ${jsonStr.slice(0, 100)}`); }
}

async function nlGenerateDraft(env, type, monthOverride) {
  // Get next issue number
  const rawNum = await nlGetSetting(env, 'nl_issue_number');
  const issueNumber = parseInt(rawNum || '0', 10) + 1;

  const now = monthOverride ? new Date(monthOverride + '-01') : new Date();
  const monthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const slug = `${monthStr}-${type}`;

  // Skip if already exists
  const existing = await env.DB.prepare('SELECT id FROM newsletter_issues WHERE slug=?').bind(slug).first();
  if (existing) return { skipped: true, slug };

  // Pick content
  const heroPhoto = await nlPickHeroPhoto(env);
  if (!heroPhoto) throw new Error('No photos found');

  const galleryPhotos = await nlPickGalleryPhotos(env, heroPhoto.id, heroPhoto.category);
  const newPhotos = await nlPickNewPhotos(env, heroPhoto.id);
  const guide = await nlPickGuide(env);
  const location = type === 'full' ? await nlPickLocation(env) : null;

  // Generate text via Claude
  const generated = await nlGenerateContent(env, heroPhoto, guide, location, type);

  // Build content_json
  const photoUrl = toAbsolutePhotoUrl(heroPhoto.url || heroPhoto.thumbnail);
  const content = type === 'full' ? {
    hero: { photo_id: heroPhoto.id, photo_url: photoUrl,
      title_he: heroPhoto.title, category: heroPhoto.category || '',
      text_he: generated.hero_text_he, text_en: generated.hero_text_en },
    guide: { slug: guide.slug, title_he: guide.he, title_en: guide.en,
      text_he: generated.guide_text_he, text_en: generated.guide_text_en,
      steps: Array.isArray(generated.guide_steps) ? generated.guide_steps : [] },
    location: location ? { id: location.id, title_he: location.title,
      text_he: generated.location_text_he, text_en: generated.location_text_en,
      photos: location.photos || [] } : null,
    tip: { title_he: generated.tip_title_he, title_en: generated.tip_title_en,
      text_he: generated.tip_text_he, text_en: generated.tip_text_en },
    gallery_photos: galleryPhotos,
    new_photos: newPhotos,
    links: [
      { label_he: 'גלריה', label_en: 'Gallery', url: '/' },
      { label_he: 'מדריכים', label_en: 'Guides', url: '/camera/' },
      { label_he: 'מקומות', label_en: 'Locations', url: '/locations/' },
      { label_he: 'ניתוחי תמונות', label_en: 'Photo Analyses', url: '/learn/' }
    ]
  } : {
    hero: { photo_id: heroPhoto.id, photo_url: photoUrl,
      title_he: heroPhoto.title, category: heroPhoto.category || '',
      text_he: generated.hero_text_he, text_en: generated.hero_text_en },
    tip: { text_he: generated.tip_text_he, text_en: generated.tip_text_en },
    gallery_photos: galleryPhotos,
    new_photos: newPhotos
  };

  const titleHe = type === 'full'
    ? `גיליון #${issueNumber} — ${['ינואר','פברואר','מרץ','אפריל','מאי','יוני','יולי','אוגוסט','ספטמבר','אוקטובר','נובמבר','דצמבר'][now.getMonth()]} ${now.getFullYear()}`
    : `הבזק — ${['ינואר','פברואר','מרץ','אפריל','מאי','יוני','יולי','אוגוסט','ספטמבר','אוקטובר','נובמבר','דצמבר'][now.getMonth()]} ${now.getFullYear()}`;
  const titleEn = type === 'full'
    ? `Issue #${issueNumber} — ${now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}`
    : `Flash — ${now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}`;

  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO newsletter_issues (id, slug, type, issue_number, title_he, title_en, content_json, status, created_at)
     VALUES (?,?,?,?,?,?,?,'draft',?)`
  ).bind(id, slug, type, issueNumber, titleHe, titleEn, JSON.stringify(content), now.toISOString()).run();

  // Update rotation (only on full issues)
  if (type === 'full') {
    await nlSetSetting(env, 'nl_last_hero_id', heroPhoto.id);
    await nlSetSetting(env, 'nl_guide_index', String((guide.idx + 1) % NL_GUIDE_SLUGS.length));
    if (location) {
      const { results: total } = await env.DB.prepare('SELECT COUNT(*) as c FROM locations WHERE published=1').all();
      const totalLocs = total[0]?.c || 1;
      await nlSetSetting(env, 'nl_location_index', String((location.idx + 1) % totalLocs));
    }
    await nlSetSetting(env, 'nl_issue_number', String(issueNumber));
  }

  return { id, slug, issueNumber };
}

async function runNewsletterCron(env) {
  const day = new Date().getDate();
  const type = day <= 2 ? 'full' : 'flash'; // days 1-2 = full, rest = flash
  try {
    const result = await nlGenerateDraft(env, type);
    console.log('[newsletter cron]', result.skipped ? 'skipped' : `draft created: ${result.slug}`);
  } catch (e) {
    console.error('[newsletter cron] error:', e.message);
  }
}

async function handleNlList(env) {
  const { results } = await env.DB.prepare(
    `SELECT id, slug, type, issue_number, title_he, published_at, content_json
     FROM newsletter_issues WHERE status='published' ORDER BY published_at DESC LIMIT 24`
  ).all();

  const cards = (results || []).map(issue => {
    const c = JSON.parse(issue.content_json || '{}');
    const thumb = c.hero?.photo_url || '';
    const badge = issue.type === 'full' ? 'גיליון מלא' : 'הבזק';
    const badgeEn = issue.type === 'full' ? 'Full Issue' : 'Flash';
    const date = issue.published_at ? issue.published_at.slice(0, 10) : '';
    return `<a class="nl-card" href="/newsletter/${escXml(issue.slug)}/">
      ${thumb ? `<img src="${escXml(thumb)}" alt="${escXml(issue.title_he)}" loading="lazy">` : '<div class="nl-card-placeholder"></div>'}
      <div class="nl-card-body">
        <span class="nl-badge" data-he="${escXml(badge)}" data-en="${escXml(badgeEn)}">${escXml(badge)}</span>
        <div class="nl-card-title">${escXml(issue.title_he)}</div>
        <div class="nl-card-date">${escXml(date)}</div>
      </div>
    </a>`;
  }).join('\n');

  const empty = !results?.length
    ? '<p style="text-align:center;color:#888;padding:4rem">הניוזלטר הראשון יפורסם בקרוב</p>'
    : '';

  return htmlRes(`<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ניוזלטר | Amit Photos</title>
<link rel="canonical" href="https://amitphotos.com/newsletter/">
${GA_SNIPPET}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;600;700&family=Syne:wght@700&display=swap" rel="stylesheet">
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#0a0a0a;--surface:#111;--border:#222;--accent:#c8a96e;--text:#f0ede8;--muted:#888}
body{font-family:'Heebo',sans-serif;background:var(--bg);color:var(--text);direction:rtl;min-height:100vh;padding:0 0 4rem}
.page-hero{text-align:center;padding:2.5rem 1.25rem 1.5rem}
.page-hero h1{font-family:'Syne',sans-serif;font-size:1.8rem;color:var(--accent);margin-bottom:.5rem}
.page-hero p{color:var(--muted);font-size:.9rem}
.nl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:1.25rem;padding:1.25rem;max-width:1100px;margin:0 auto}
.nl-card{background:var(--surface);border:1px solid var(--border);border-radius:14px;overflow:hidden;text-decoration:none;color:inherit;transition:border-color .2s}
.nl-card:hover{border-color:var(--accent)}
.nl-card img,.nl-card-placeholder{width:100%;height:160px;object-fit:cover;display:block;background:#1a1a1a}
.nl-card-body{padding:.75rem 1rem}
.nl-badge{display:inline-block;font-size:.68rem;background:rgba(200,169,110,.12);border:1px solid rgba(200,169,110,.3);color:var(--accent);border-radius:20px;padding:2px 8px;margin-bottom:.5rem}
.nl-card-title{font-family:'Syne',sans-serif;font-size:.95rem;color:var(--text);margin-bottom:.3rem}
.nl-card-date{font-size:.75rem;color:var(--muted)}
</style>
<script src="/assets/js/nav.js" defer></script>
</head>
<body>
<div class="page-hero">
  <h1 data-he="ניוזלטר" data-en="Newsletter">ניוזלטר</h1>
  <p data-he="גיליונות חודשיים — תמונות, מדריכים ומקומות צילום" data-en="Monthly issues — photos, guides and shooting locations">גיליונות חודשיים — תמונות, מדריכים ומקומות צילום</p>
</div>
<div class="nl-grid">${cards}${empty}</div>
<script>
function getLang(){return localStorage.getItem('lang')||'he'}
function applyLang(){const lang=getLang(),isEn=lang==='en';document.documentElement.dir=isEn?'ltr':'rtl';document.documentElement.lang=lang;document.body.style.direction=isEn?'ltr':'rtl';document.querySelectorAll('[data-he]').forEach(el=>{el.innerHTML=isEn?(el.dataset.en||el.dataset.he):el.dataset.he})}
applyLang();window.setLang=applyLang;window.addEventListener('storage',e=>{if(e.key==='lang')applyLang()})
</script>
</body></html>`, 200, 'no-cache');
}

export async function handleNlIssue(env, slug, isPreview) {
  const issue = await env.DB.prepare(
    `SELECT * FROM newsletter_issues WHERE slug=?${isPreview ? '' : " AND status='published'"}`
  ).bind(slug).first();
  if (!issue) return new Response('Not found', { status: 404 });

  const purchasesEnabled = paymentsEnabled(env);
  const c = JSON.parse(issue.content_json || '{}');
  const isFull = issue.type === 'full';
  const dateStr = issue.published_at ? issue.published_at.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const pageUrl = `https://amitphotos.com/newsletter/${slug}/`;
  const waHref = escXml(`https://wa.me/?text=${encodeURIComponent(issue.title_he + ' — ' + pageUrl)}`);
  const purchaseInquiryHref = escXml(`https://wa.me/972503333227?text=${encodeURIComponent(
    `היי עמית, אשמח לקבל פרטים על הצילום "${c.hero?.title_he || ''}".\nמזהה צילום: ${c.hero?.photo_id || ''}\nקישור: ${pageUrl}\nהשימוש המתוכנן: אישי בלבד.`
  )}`);

  const heroPriceHtml = purchasesEnabled && c.sale?.sale_price ? `
      <div class="nl-hero-price">
        <span class="nl-hero-price-orig">${escXml(c.sale.original_price || '')}</span>
        <span class="nl-hero-price-sale">${escXml(c.sale.sale_price)}</span>
      </div>` : '';
  const heroOrderHtml = purchasesEnabled
    ? `<a class="nl-btn-secondary nl-hero-order" href="/?photo=${escXml(c.hero?.photo_id || '')}" data-he="רכוש קובץ ב-PayPal ←" data-en="Buy with PayPal →">רכוש קובץ ב-PayPal ←</a>`
    : `<a class="nl-btn-secondary nl-hero-order" href="${purchaseInquiryHref}" target="_blank" rel="noopener" data-he="בירור רכישה לשימוש אישי ←" data-en="Personal-use Purchase Inquiry →">בירור רכישה לשימוש אישי ←</a>`;
  const heroSection = c.hero ? `
    <section class="nl-section nl-hero-section">
      <a href="/?photo=${escXml(c.hero.photo_id)}" style="display:block;text-decoration:none">
        <img src="${escXml(c.hero.photo_url)}" alt="${escXml(c.hero.title_he)}" class="nl-hero-img">
      </a>
      <h2 class="nl-photo-title" data-he="${escXml(c.hero.title_he)}" data-en="${escXml(c.hero.title_he)}">${escXml(c.hero.title_he)}</h2>
      <p class="nl-body-text" data-he="${escXml(c.hero.text_he)}" data-en="${escXml(c.hero.text_en || c.hero.text_he)}">${escXml(c.hero.text_he)}</p>
      <div class="nl-hero-footer">${heroPriceHtml}${heroOrderHtml}</div>
    </section>` : '';

  const guideSection = isFull && c.guide ? (() => {
    const hasSteps = Array.isArray(c.guide.steps) && c.guide.steps.length > 0;
    if (hasSteps) {
      const pillsHtml = c.guide.steps.map((s, i) =>
        `<button class="nl-step-pill${i === 0 ? ' nl-step-active' : ''}" onclick="showStep(${i + 1})">
          <span class="nl-step-num">${String(i + 1).padStart(2, '0')}</span>
          <span class="nl-step-label" data-he="${escXml(s.title_he)}" data-en="${escXml(s.title_en || s.title_he)}">${escXml(s.title_he)}</span>
        </button>`
      ).join('');
      const heroThumb = c.hero?.photo_url || '';
      const _stepOverlays = [
        `<svg class="nl-vis-svg" viewBox="0 0 300 200" fill="none" xmlns="http://www.w3.org/2000/svg"><line x1="100" y1="0" x2="100" y2="200" stroke="rgba(200,169,110,.55)" stroke-width="1.5"/><line x1="200" y1="0" x2="200" y2="200" stroke="rgba(200,169,110,.55)" stroke-width="1.5"/><line x1="0" y1="67" x2="300" y2="67" stroke="rgba(200,169,110,.55)" stroke-width="1.5"/><line x1="0" y1="133" x2="300" y2="133" stroke="rgba(200,169,110,.55)" stroke-width="1.5"/><circle cx="100" cy="67" r="5" fill="rgba(200,169,110,.85)"/><circle cx="200" cy="67" r="5" fill="rgba(200,169,110,.85)"/><circle cx="100" cy="133" r="5" fill="rgba(200,169,110,.85)"/><circle cx="200" cy="133" r="5" fill="rgba(200,169,110,.85)"/></svg>`,
        `<svg class="nl-vis-svg" viewBox="0 0 300 200" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><marker id="nl-arr" markerWidth="7" markerHeight="7" refX="3.5" refY="3.5" orient="auto"><polygon points="0,0 7,3.5 0,7" fill="rgba(200,169,110,.85)"/></marker></defs><line x1="15" y1="195" x2="190" y2="78" stroke="rgba(200,169,110,.7)" stroke-width="1.5" marker-end="url(#nl-arr)"/><line x1="70" y1="200" x2="190" y2="78" stroke="rgba(200,169,110,.5)" stroke-width="1.5" marker-end="url(#nl-arr)"/><line x1="0" y1="150" x2="190" y2="78" stroke="rgba(200,169,110,.35)" stroke-width="1.5" marker-end="url(#nl-arr)"/><circle cx="190" cy="78" r="7" stroke="rgba(200,169,110,.9)" stroke-width="1.5"/></svg>`,
        `<svg class="nl-vis-svg" viewBox="0 0 300 200" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="48" height="200" fill="rgba(0,0,0,.32)"/><rect x="252" y="0" width="48" height="200" fill="rgba(0,0,0,.32)"/><rect x="0" y="0" width="300" height="36" fill="rgba(0,0,0,.32)"/><rect x="0" y="164" width="300" height="36" fill="rgba(0,0,0,.32)"/><path d="M20,20 L20,48 M20,20 L48,20" stroke="rgba(200,169,110,.9)" stroke-width="2.5" stroke-linecap="round"/><path d="M280,20 L280,48 M280,20 L252,20" stroke="rgba(200,169,110,.9)" stroke-width="2.5" stroke-linecap="round"/><path d="M20,180 L20,152 M20,180 L48,180" stroke="rgba(200,169,110,.9)" stroke-width="2.5" stroke-linecap="round"/><path d="M280,180 L280,152 M280,180 L252,180" stroke="rgba(200,169,110,.9)" stroke-width="2.5" stroke-linecap="round"/></svg>`
      ];
      const stepsHtml = c.guide.steps.map((s, i) =>
        `<div class="nl-step-content" id="step-${i + 1}"${i > 0 ? ' style="display:none"' : ''}>
          <div class="nl-step-body">
            <div class="nl-step-info">
              <div class="nl-step-num-bg">${String(i + 1).padStart(2, '0')}</div>
              <h3 class="nl-step-title" data-he="${escXml(s.title_he)}" data-en="${escXml(s.title_en || s.title_he)}">${escXml(s.title_he)}</h3>
              <p class="nl-body-text" data-he="${escXml(s.text_he)}" data-en="${escXml(s.text_en || s.text_he)}">${escXml(s.text_he)}</p>
            </div>
            ${heroThumb ? `<div class="nl-step-vis"><div class="nl-vis-wrap"><img src="${escXml(heroThumb)}" class="nl-vis-img" loading="lazy" alt="">${_stepOverlays[i] || _stepOverlays[0]}</div></div>` : ''}
          </div>
        </div>`
      ).join('');
      const guideCtaBanner = `
      <a class="nl-guide-cta-banner" href="/camera/${escXml(c.guide.slug)}/">
        <div class="nl-guide-cta-text">
          <div class="nl-guide-cta-label" data-he="המדריך המלא באתר" data-en="Full Guide on Site">המדריך המלא באתר</div>
          <div class="nl-guide-cta-title" data-he="${escXml(c.guide.title_he)}" data-en="${escXml(c.guide.title_en || c.guide.title_he)}">${escXml(c.guide.title_he)}</div>
        </div>
        <span class="nl-guide-cta-arrow" data-he="←" data-en="→">←</span>
      </a>`;
      return `
    <section class="nl-section nl-guide-section">
      <div class="nl-section-badge" data-he="מדריך החודש" data-en="Guide of the Month">מדריך החודש</div>
      <h2 class="nl-section-title" data-he="${escXml(c.guide.title_he)}" data-en="${escXml(c.guide.title_en || c.guide.title_he)}">${escXml(c.guide.title_he)}</h2>
      <div class="nl-steps-nav">${pillsHtml}</div>
      ${stepsHtml}
      ${guideCtaBanner}
    </section>`;
    } else {
      return `
    <section class="nl-section nl-guide-section">
      <div class="nl-section-badge" data-he="מדריך החודש" data-en="Guide of the Month">מדריך החודש</div>
      <h2 class="nl-section-title" data-he="${escXml(c.guide.title_he)}" data-en="${escXml(c.guide.title_en || c.guide.title_he)}">${escXml(c.guide.title_he)}</h2>
      <p class="nl-body-text" data-he="${escXml(c.guide.text_he)}" data-en="${escXml(c.guide.text_en || c.guide.text_he)}">${escXml(c.guide.text_he)}</p>
      <a class="nl-guide-cta-banner" href="/camera/${escXml(c.guide.slug)}/">
        <div class="nl-guide-cta-text">
          <div class="nl-guide-cta-label">המדריך המלא באתר</div>
          <div class="nl-guide-cta-title">${escXml(c.guide.title_he)}</div>
        </div>
        <span class="nl-guide-cta-arrow">←</span>
      </a>
    </section>`;
    }
  })() : '';

  const locationSection = isFull && c.location ? (() => {
    const lPhotos = Array.isArray(c.location.photos) ? c.location.photos.filter(Boolean) : [];
    const mainPhoto = lPhotos[0] || '';
    const stripPhotos = lPhotos.slice(1, 4);
    return `
    <section class="nl-section nl-location-section">
      <div class="nl-section-badge" data-he="מקום לצילום" data-en="Photo Location">מקום לצילום</div>
      <h2 class="nl-section-title" data-he="${escXml(c.location.title_he)}" data-en="${escXml(c.location.title_he)}">${escXml(c.location.title_he)}</h2>
      ${mainPhoto ? `<div class="nl-loc-photos">
        <a href="/locations/${escXml(c.location.id || '')}/" style="display:block;text-decoration:none">
          <img src="${escXml(mainPhoto)}" alt="${escXml(c.location.title_he)}" class="nl-loc-main-img" loading="lazy">
        </a>
        ${stripPhotos.length ? `<div class="nl-loc-strip">${stripPhotos.map(u =>
          `<a href="/locations/${escXml(c.location.id || '')}/" style="text-decoration:none"><img src="${escXml(u)}" alt="" class="nl-loc-strip-img" loading="lazy"></a>`
        ).join('')}</div>` : ''}
      </div>` : ''}
      <p class="nl-body-text" data-he="${escXml(c.location.text_he)}" data-en="${escXml(c.location.text_en || c.location.text_he)}">${escXml(c.location.text_he)}</p>
      <div class="nl-location-links">
        <a class="nl-location-btn" href="/locations/">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
          <span data-he="לכל המקומות" data-en="All Locations">לכל המקומות</span>
        </a>
        <a class="nl-location-btn" href="https://www.google.com/maps/search/${encodeURIComponent(c.location.title_he)}" target="_blank" rel="noopener">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>
          <span data-he="פתח במפה" data-en="Open in Maps">פתח במפה</span>
        </a>
      </div>
    </section>`;
  })() : '';

  const tipSection = c.tip ? `
    <section class="nl-section nl-tip-section">
      <div class="nl-tip-card">
        <div class="nl-tip-header">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="nl-tip-icon"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>
          <div class="nl-tip-title" data-he="${escXml(c.tip.title_he || 'טיפ החודש')}" data-en="${escXml(c.tip.title_en || 'Tip of the Month')}">${escXml(c.tip.title_he || 'טיפ החודש')}</div>
        </div>
        <div class="nl-tip-grid">
          <div>
            <p class="nl-tip-text" data-he="${escXml(c.tip.text_he)}" data-en="${escXml(c.tip.text_en || c.tip.text_he)}">${escXml(c.tip.text_he)}</p>
            <a class="nl-link nl-tip-more" href="/camera/" data-he="לטיפים נוספים ומדריכים ←" data-en="More Tips & Guides →">לטיפים נוספים ומדריכים ←</a>
          </div>
          ${(c.tip?.photo_url || c.hero?.photo_url) ? `<a class="nl-tip-img-wrap" href="${escXml(c.tip?.photo_url ? '/locations/' : '/?photo=' + (c.hero?.photo_id || ''))}">
            <img src="${escXml(c.tip?.photo_url || c.hero?.photo_url)}" alt="${escXml(c.tip?.title_he || c.hero?.title_he || '')}" class="nl-tip-img" loading="lazy">
          </a>` : ''}
        </div>
      </div>
    </section>` : '';

  const linksSection = isFull && c.links ? `
    <section class="nl-section nl-links-section">
      <div class="nl-section-badge" data-he="קישורים שימושיים" data-en="Useful Links">קישורים שימושיים</div>
      <div class="nl-links-row">${c.links.map(l =>
        `<a class="nl-link-pill" href="${escXml(l.url)}" data-he="${escXml(l.label_he)}" data-en="${escXml(l.label_en)}">${escXml(l.label_he)}</a>`
      ).join('')}</div>
    </section>` : '';

  const newPhotosSection = (c.new_photos && c.new_photos.length) ? `
    <section class="nl-section nl-new-photos-section">
      <div class="nl-section-badge" data-he="חדש בגלריה" data-en="New in Gallery">חדש בגלריה</div>
      <div class="nl-new-photos-grid">
        ${c.new_photos.map(p => `
          <a class="nl-new-photo-card" href="/?photo=${escXml(p.id)}">
            <div class="nl-new-photo-img-wrap">
              <img src="${escXml(p.url)}" alt="${escXml(p.title)}" loading="lazy">
              <span class="nl-new-badge" data-he="חדש" data-en="New">חדש</span>
            </div>
            <span class="nl-new-photo-title">${escXml(p.title)}</span>
          </a>`).join('')}
      </div>
      <a class="nl-new-gallery-link" href="/" data-he="לכל הגלריה ←" data-en="Full Gallery →">לכל הגלריה ←</a>
    </section>` : '';

  const galleryBadgeHe = c.hero?.category ? `עוד ${escXml(c.hero.category)}` : 'עוד מהגלריה';
  const galleryBadgeEn = c.hero?.category ? `More ${escXml(c.hero.category)}` : 'More from Gallery';
  const galleryStripSection = (c.gallery_photos && c.gallery_photos.length) ? `
    <section class="nl-section nl-gallery-section">
      <div class="nl-section-badge" data-he="${galleryBadgeHe}" data-en="${galleryBadgeEn}">${galleryBadgeHe}</div>
      <div class="nl-gallery-strip">
        ${c.gallery_photos.slice(0, 3).map(photo =>
          `<a class="nl-gallery-thumb" href="/?photo=${escXml(photo.id)}">
            <img src="${escXml(photo.url)}" alt="${escXml(photo.title)}" loading="lazy">
            <span>${escXml(photo.title)}</span>
          </a>`
        ).join('')}
        <a class="nl-gallery-more" href="/" data-he="לכל הגלריה ←" data-en="Full Gallery →">לכל הגלריה ←</a>
      </div>
    </section>` : '';

  const saleBannerSection = purchasesEnabled && isFull && c.sale?.title_he ? `
    <section class="nl-section nl-sale-section">
      <div class="nl-sale-banner">
        <div class="nl-sale-header">
          <span class="nl-sale-tag">${escXml(c.sale.discount_label)}</span>
          <span class="nl-sale-title">${escXml(c.sale.title_he)}</span>
        </div>
        <p class="nl-sale-desc">${escXml(c.sale.desc_he)}</p>
        <div class="nl-sale-pricing">
          <span class="nl-sale-original">${escXml(c.sale.original_price)}</span>
          <span class="nl-sale-price">${escXml(c.sale.sale_price)}</span>
        </div>
        <a class="nl-btn-primary" href="/">לכל המבצעים ←</a>
      </div>
    </section>` : '';

  const _svgWa = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="display:inline;vertical-align:middle;margin-left:4px"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
  const _svgPhone = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="display:inline;vertical-align:middle;margin-left:4px"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12 19.79 19.79 0 0 1 1.61 3.42 2 2 0 0 1 3.6 1.24h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L7.91 8.82a16 16 0 0 0 6 6l.87-.87a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`;
  const _svgPerson = `<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"/></svg>`;
  const _icoHome = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`;
  const _icoBrief = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="7" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>`;
  const _icoGift = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 12 20 22 4 22 4 12"/><rect width="20" height="5" x="2" y="7"/><line x1="12" x2="12" y1="22" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/></svg>`;
  const _icoPrint = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect width="12" height="8" x="6" y="14"/></svg>`;
  const _icoCamera = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/><circle cx="12" cy="13" r="3"/></svg>`;
  const _icoUser = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
  const _icoImage = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`;
  const _heroPhotoHref = c.hero?.photo_id ? `/?photo=${escXml(c.hero.photo_id)}` : '/';
  const _heroCat = c.hero?.category || '';
  const _ctaByCategory = {
    'פורטרט': [
      { ico: _icoUser,   label: 'רכוש קובץ פורטרט',      href: _heroPhotoHref },
      { ico: _icoGift,   label: 'מתנה מרגשת',            href: '/contact/' },
      { ico: _icoCamera, label: 'סשן צילום אישי',         href: '/contact/' },
      { ico: _icoImage,  label: 'כל הגלריה',              href: '/' }
    ],
    'עירוני': [
      { ico: _icoHome,   label: 'קובץ לסלון / משרד',     href: _heroPhotoHref },
      { ico: _icoBrief,  label: 'עיצוב ואדריכלות',        href: '/?category=%D7%A2%D7%99%D7%A8%D7%95%D7%A0%D7%99' },
      { ico: _icoGift,   label: 'מתנה ייחודית',            href: '/contact/' },
      { ico: _icoImage,  label: 'כל הגלריה',              href: '/' }
    ],
    'אירועים': [
      { ico: _icoCamera, label: 'צלם לאירוע שלך',         href: '/contact/' },
      { ico: _icoBrief,  label: 'חתונה / כנס / תאגיד',   href: '/contact/' },
      { ico: _icoGift,   label: 'מתנה עסקית',             href: '/contact/' },
      { ico: _icoHome,   label: 'קובץ לסלון',             href: _heroPhotoHref }
    ]
  };
  const paymentAvailabilityNote = purchasesEnabled
    ? `<p class="nl-contact-note" data-he="ניתן לשלם: ביט · פייבוקס · PayPal" data-en="Payment: Bit · Paybox · PayPal">ניתן לשלם: ביט · פייבוקס · PayPal</p>`
    : `<p class="nl-contact-note" data-he="הרכישה המקוונת ב־PayPal עדיין לא נפתחה — אפשר לשלוח בירור לרכישה לשימוש אישי ב־WhatsApp. שימוש עסקי, מסחרי או פרסומי אינו זמין כרגע." data-en="Online PayPal purchasing is not open yet — send an inquiry for personal-use purchase on WhatsApp. Business, commercial and advertising use is currently unavailable.">הרכישה המקוונת ב־PayPal עדיין לא נפתחה — אפשר לשלוח בירור לרכישה לשימוש אישי ב־WhatsApp. שימוש עסקי, מסחרי או פרסומי אינו זמין כרגע.</p>`;
  const contactOutreachSection = `
    <section class="nl-section nl-contact-section">
      <div class="nl-contact-card">
        <h2 class="nl-contact-heading" data-he="מחפש תמונה לבית ולמשרד?" data-en="Looking for a photo for home or office?">מחפש תמונה לבית ולמשרד?</h2>
        <div class="nl-contact-header">
          <span class="nl-contact-avatar">${_svgPerson}</span>
          <div class="nl-contact-name" data-he="עמית ארז" data-en="Amit Erez">עמית ארז</div>
        </div>
        <div class="nl-contact-btns">
          <a class="nl-contact-btn nl-contact-wa" href="https://wa.me/972503333227" target="_blank" rel="noopener">${_svgWa} <span data-he="וואטסאפ" data-en="WhatsApp">וואטסאפ</span></a>
          <a class="nl-contact-btn" href="tel:+972503333227">${_svgPhone} 050-3333227</a>
        </div>
        <p class="nl-contact-quote" data-he="רוצה לבחור תמונה לבית? לקנות קובץ, או סתם לשאול? אני כאן." data-en="Want to choose a photo for your home? Buy a file, or just ask? I'm here.">רוצה לבחור תמונה לבית? לקנות קובץ, או סתם לשאול? אני כאן.</p>
        ${paymentAvailabilityNote}
      </div>
    </section>`;

  const previewBanner = isPreview
    ? `<div style="background:#7c3f00;color:#fff;text-align:center;padding:.5rem;font-size:.8rem">טיוטה — לא פורסמה</div>` : '';

  const html = `<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escXml(issue.title_he)} | Amit Photos</title>
${!isPreview ? `<link rel="canonical" href="https://amitphotos.com/newsletter/${escXml(slug)}/">` : ''}
${!isPreview ? GA_SNIPPET : ''}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;600;700&family=Syne:wght@700&display=swap" rel="stylesheet">
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#0a0a0a;--surface:#111;--border:#222;--accent:#c8a96e;--text:#f0ede8;--muted:#888}
body{font-family:'Heebo',sans-serif;background:var(--bg);color:var(--text);direction:rtl;min-height:100vh}
.nl-header{display:flex;justify-content:space-between;align-items:center;padding:1rem 1.5rem;border-bottom:1px solid var(--border);max-width:800px;margin:0 auto}
.nl-header-logo{font-family:'Syne',sans-serif;color:var(--accent);text-decoration:none;font-size:1rem}
.nl-header-meta{font-size:.75rem;color:var(--muted)}
.nl-issue-title{font-family:'Syne',sans-serif;font-size:1.6rem;color:var(--accent);text-align:center;padding:2rem 1.5rem 1rem;max-width:800px;margin:0 auto}
.nl-section{max-width:800px;margin:0 auto;padding:1.5rem}
.nl-hero-img{width:100%;max-height:480px;object-fit:cover;border-radius:12px;display:block;margin-bottom:1rem}
.nl-photo-title{font-family:'Syne',sans-serif;font-size:1.1rem;color:var(--accent);margin-bottom:.5rem}
.nl-body-text{color:var(--text);font-size:.95rem;line-height:1.7;margin-bottom:.75rem}
.nl-section-badge{display:inline-block;font-size:.68rem;background:rgba(200,169,110,.12);border:1px solid rgba(200,169,110,.3);color:var(--accent);border-radius:20px;padding:3px 10px;margin-bottom:.75rem}
.nl-section-title{font-family:'Syne',sans-serif;font-size:1.1rem;color:var(--text);margin-bottom:.6rem}
.nl-link{color:var(--accent);font-size:.85rem;text-decoration:none;display:inline-block;margin-top:.25rem}
.nl-link:hover{text-decoration:underline}
.nl-tip-card{background:rgba(200,169,110,.08);border:1px solid rgba(200,169,110,.25);border-radius:12px;padding:1.25rem}
.nl-tip-title{font-family:'Syne',sans-serif;font-size:.95rem;color:var(--accent);margin-bottom:.5rem}
.nl-links-row{display:flex;gap:.6rem;flex-wrap:wrap;margin-top:.5rem}
.nl-link-pill{background:var(--surface);border:1px solid var(--border);border-radius:20px;padding:.4rem .9rem;font-size:.8rem;color:var(--text);text-decoration:none;transition:border-color .2s}
.nl-link-pill:hover{border-color:var(--accent);color:var(--accent)}
.nl-divider{max-width:800px;margin:0 auto;border:none;border-top:1px solid var(--border)}
.nl-wall-section{background:var(--surface);border-radius:16px;overflow:hidden;margin:1rem auto;max-width:800px;padding:1.25rem 1.5rem}
.nl-wall-room{background:#1a1209;border-radius:12px;padding:1.5rem 2rem .5rem;margin:.75rem 0;position:relative;display:flex;flex-direction:column;align-items:center}
.nl-wall-frame{border:8px solid #5a3e1b;border-radius:4px;box-shadow:0 8px 32px #0009,inset 0 2px 4px #fff1;width:min(340px,90%);aspect-ratio:4/3;overflow:hidden}
.nl-wall-photo{width:100%;height:100%;object-fit:cover;display:block}
.nl-wall-floor{width:calc(100% + 4rem);height:18px;background:linear-gradient(#8b6914,#5a3e1b);margin:0 -2rem -.5rem;opacity:.7}
.nl-wall-cta{display:flex;align-items:center;gap:.75rem;flex-wrap:wrap;margin:.75rem 0 .25rem}
.nl-wall-price{font-size:1.1rem;font-weight:700;color:var(--accent)}
.nl-btn-primary{background:var(--accent);color:#000;text-decoration:none;border-radius:20px;padding:.4rem 1.1rem;font-size:.85rem;font-weight:700}
.nl-btn-secondary{background:transparent;color:var(--accent);border:1px solid var(--accent);text-decoration:none;border-radius:20px;padding:.4rem 1.1rem;font-size:.85rem}
.nl-hero-order{display:inline-block;margin-top:.25rem}
.nl-hero-footer{display:flex;align-items:center;gap:1rem;margin-top:.5rem;flex-wrap:wrap}
.nl-hero-price{display:flex;align-items:center;gap:.5rem}
.nl-hero-price-orig{font-size:.9rem;color:var(--muted);text-decoration:line-through}
.nl-hero-price-sale{font-size:1.1rem;font-weight:700;color:var(--accent)}
.nl-tip-header{display:flex;align-items:center;gap:.5rem;margin-bottom:.75rem}
.nl-tip-icon{color:var(--accent);flex-shrink:0}
.nl-tip-grid{display:grid;grid-template-columns:1fr 1fr;gap:1rem;align-items:center}
.nl-tip-text{font-size:.85rem;color:var(--text);line-height:1.7}
.nl-tip-img-wrap{display:block;border-radius:8px;overflow:hidden;border:1px solid var(--border);text-decoration:none}
.nl-tip-img{width:100%;aspect-ratio:4/3;object-fit:cover;display:block}
@media(max-width:520px){.nl-tip-grid{grid-template-columns:1fr}.nl-tip-img-wrap{order:-1}}
.nl-loc-photos{margin:.75rem 0}
.nl-loc-main-img{width:100%;max-height:320px;object-fit:cover;border-radius:10px;display:block}
.nl-loc-strip{display:grid;grid-template-columns:repeat(3,1fr);gap:.4rem;margin-top:.4rem}
.nl-loc-strip-img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:6px;display:block}
.nl-location-links{display:flex;gap:.6rem;align-items:center;flex-wrap:wrap;margin-top:.75rem}
.nl-location-btn{display:inline-flex;align-items:center;gap:.35rem;background:var(--surface);border:1px solid var(--border);color:var(--text);text-decoration:none;border-radius:20px;padding:.4rem .9rem;font-size:.8rem;transition:border-color .2s}
.nl-location-btn:hover{border-color:var(--accent);color:var(--accent)}
.nl-tip-more{display:inline-block;margin-top:.6rem;font-size:.8rem}
.nl-guide-cta-banner{display:flex;align-items:center;justify-content:space-between;background:rgba(200,169,110,.1);border:1px solid rgba(200,169,110,.35);border-radius:12px;padding:1rem 1.25rem;margin-top:1rem;text-decoration:none;transition:background .2s,border-color .2s}
.nl-guide-cta-banner:hover{background:rgba(200,169,110,.18);border-color:var(--accent)}
.nl-guide-cta-label{font-size:.72rem;color:var(--accent);letter-spacing:.04em;margin-bottom:.2rem;text-transform:uppercase}
.nl-guide-cta-title{font-family:'Syne',sans-serif;font-size:.95rem;color:var(--text)}
.nl-guide-cta-arrow{font-size:1.3rem;color:var(--accent);flex-shrink:0;margin-right:.5rem}
.nl-contact-heading{font-family:'Syne',sans-serif;font-size:1rem;color:var(--accent);margin-bottom:.75rem}
.nl-contact-quote{font-size:.92rem;color:var(--text);line-height:1.65;margin-top:.75rem}
.nl-contact-note{font-size:.85rem;color:var(--muted);margin-top:.35rem}
.nl-unsub-link{background:none;border:none;color:var(--muted);font-size:.78rem;cursor:pointer;text-decoration:underline;padding:0;font-family:inherit}
.nl-wall-materials{font-size:.75rem;color:var(--muted)}
.nl-print-section{background:var(--surface);border-radius:16px;margin:1rem auto;max-width:800px;padding:1.5rem;display:flex;flex-direction:column;align-items:center;gap:1rem}
.nl-print-frame{display:block;text-decoration:none;width:min(380px,90%)}
.nl-print-mat{background:#f8f6f1;padding:14px 14px 28px;border-radius:2px;box-shadow:0 4px 24px #0008,0 1px 3px #0004}
.nl-print-photo{width:100%;aspect-ratio:4/3;object-fit:cover;display:block}
.nl-new-photos-section{max-width:800px;margin:0 auto;padding:1rem 1.5rem}
.nl-new-photos-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:.75rem;margin:.75rem 0}
@media(max-width:520px){.nl-new-photos-grid{grid-template-columns:repeat(2,1fr)}}
.nl-new-photo-card{display:block;text-decoration:none;color:var(--text)}
.nl-new-photo-img-wrap{position:relative;border-radius:10px;overflow:hidden;aspect-ratio:4/3;background:#111;margin-bottom:.35rem}
.nl-new-photo-img-wrap img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .3s}
.nl-new-photo-card:hover img{transform:scale(1.04)}
.nl-new-badge{position:absolute;top:.45rem;right:.45rem;background:var(--accent);color:#000;font-size:.6rem;font-weight:700;padding:.12rem .38rem;border-radius:4px;letter-spacing:.05em}
.nl-new-photo-title{font-size:.75rem;color:var(--muted);display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nl-new-gallery-link{display:inline-block;margin-top:.5rem;font-size:.82rem;color:var(--accent);text-decoration:none}
.nl-new-gallery-link:hover{text-decoration:underline}
.nl-gallery-section{max-width:800px;margin:0 auto;padding:1rem 1.5rem}
.nl-gallery-strip{display:flex;gap:.75rem;overflow-x:auto;padding-bottom:.5rem;scrollbar-width:thin;scrollbar-color:var(--border) transparent}
.nl-gallery-thumb{flex:0 0 auto;width:120px;text-decoration:none;color:var(--text)}
.nl-gallery-thumb img{width:120px;height:80px;object-fit:cover;border-radius:8px;display:block;border:1px solid var(--border)}
.nl-gallery-thumb span{display:block;font-size:.7rem;color:var(--muted);margin-top:.25rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:120px}
.nl-gallery-more{flex:0 0 auto;display:flex;align-items:center;justify-content:center;width:72px;height:80px;background:rgba(200,169,110,.08);border:1px solid rgba(200,169,110,.25);border-radius:8px;color:var(--accent);font-size:.72rem;text-decoration:none;text-align:center;padding:.25rem}
.nl-sale-section{max-width:800px;margin:0 auto;padding:1rem 1.5rem}
.nl-sale-banner{background:linear-gradient(135deg,rgba(200,169,110,.12),rgba(200,169,110,.05));border:1px solid rgba(200,169,110,.35);border-radius:14px;padding:1.25rem 1.5rem}
.nl-sale-header{display:flex;align-items:center;gap:.75rem;margin-bottom:.5rem;flex-wrap:wrap}
.nl-sale-tag{background:var(--accent);color:#000;font-size:.72rem;font-weight:700;border-radius:12px;padding:2px 10px}
.nl-sale-title{font-family:'Syne',sans-serif;font-size:1rem;color:var(--text)}
.nl-sale-desc{font-size:.85rem;color:var(--muted);margin-bottom:.75rem}
.nl-sale-pricing{display:flex;align-items:center;gap:.75rem;margin-bottom:.75rem}
.nl-sale-original{font-size:.9rem;color:var(--muted);text-decoration:line-through}
.nl-sale-price{font-size:1.2rem;font-weight:700;color:var(--accent)}
.nl-steps-nav{display:grid;grid-template-columns:repeat(3,1fr);gap:.5rem;margin:.75rem 0}
.nl-step-pill{background:var(--surface);border:1px solid var(--border);color:var(--muted);border-radius:10px;padding:.6rem .5rem;font-size:.75rem;cursor:pointer;font-family:inherit;transition:all .2s;display:flex;flex-direction:column;align-items:center;gap:.2rem;text-align:center;line-height:1.35}
.nl-step-num{font-family:'Syne',sans-serif;font-size:1.1rem;color:var(--border);transition:color .2s}
.nl-step-label{font-size:.72rem}
.nl-step-pill.nl-step-active{background:rgba(200,169,110,.1);border-color:var(--accent);color:var(--text)}
.nl-step-pill.nl-step-active .nl-step-num{color:var(--accent)}
.nl-step-title{font-family:'Syne',sans-serif;font-size:.95rem;color:var(--accent);margin-bottom:.4rem}
.nl-step-body{display:grid;grid-template-columns:1fr 132px;gap:1rem;align-items:start;margin-top:.25rem}
.nl-step-info{position:relative}
.nl-step-num-bg{font-family:'Syne',sans-serif;font-size:3.2rem;font-weight:700;color:rgba(200,169,110,.11);line-height:1;margin-bottom:-.6rem;letter-spacing:-.02em}
.nl-step-vis{width:132px;flex-shrink:0}
.nl-vis-wrap{position:relative;border-radius:8px;overflow:hidden;aspect-ratio:3/2;background:#111}
.nl-vis-img{width:100%;height:100%;object-fit:cover;display:block}
.nl-vis-svg{position:absolute;inset:0;width:100%;height:100%}
@media(max-width:480px){.nl-step-body{grid-template-columns:1fr}.nl-step-vis{display:none}}
.nl-cta-section{max-width:800px;margin:0 auto;padding:1rem 1.5rem}
.nl-cta-grid{display:grid;grid-template-columns:1fr 1fr;gap:.75rem;margin-top:.75rem}
.nl-cta-card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:1rem;display:flex;flex-direction:column;align-items:center;text-decoration:none;gap:.4rem;transition:border-color .2s}
.nl-cta-card:hover{border-color:var(--accent)}
.nl-cta-icon{display:flex;align-items:center;justify-content:center;color:var(--accent)}
.nl-cta-label{font-size:.82rem;color:var(--text);text-align:center}
.nl-contact-section{max-width:800px;margin:0 auto;padding:1rem 1.5rem}
.nl-contact-card{background:var(--surface);border:1px solid rgba(200,169,110,.3);border-radius:14px;padding:1.25rem 1.5rem}
.nl-contact-header{display:flex;gap:1rem;align-items:flex-start;margin-bottom:1rem}
.nl-contact-avatar{display:flex;align-items:center;justify-content:center;width:48px;height:48px;border-radius:50%;background:rgba(200,169,110,.12);border:1px solid rgba(200,169,110,.3);flex-shrink:0;color:var(--accent)}
.nl-contact-name{font-family:'Syne',sans-serif;font-size:.95rem;color:var(--accent);margin-bottom:.25rem}
.nl-contact-intro{font-size:.85rem;color:var(--muted)}
.nl-contact-btns{display:flex;gap:.6rem;flex-wrap:wrap;margin-bottom:.75rem}
.nl-contact-btn{background:var(--surface);border:1px solid var(--border);color:var(--text);text-decoration:none;border-radius:20px;padding:.4rem 1rem;font-size:.82rem;transition:border-color .2s,color .2s}
.nl-contact-btn:hover,.nl-contact-wa{border-color:#25d366;color:#25d366}
.nl-contact-btn:hover:not(.nl-contact-wa){border-color:var(--accent);color:var(--accent)}
.nl-contact-note{font-size:.72rem;color:var(--muted)}
.nl-lang-btn{background:transparent;border:1px solid var(--border);color:var(--muted);padding:.22rem .55rem;border-radius:6px;cursor:pointer;font-size:.72rem;font-weight:700;font-family:'Syne',sans-serif;letter-spacing:.06em;transition:border-color .2s,color .2s;line-height:1}
.nl-lang-btn:hover{border-color:var(--accent);color:var(--accent)}
.nl-footer{text-align:center;padding:2rem;color:var(--muted);font-size:.75rem;max-width:800px;margin:0 auto}
.nl-footer a{color:var(--muted)}
.nl-actions{display:flex;gap:.75rem;flex-wrap:wrap;align-items:center;max-width:800px;margin:1.5rem auto;padding:0 1.5rem}
.nl-actions button,.nl-actions a{background:transparent;border:1px solid var(--accent);color:var(--accent);border-radius:20px;padding:.4rem 1rem;font-size:.8rem;cursor:pointer;text-decoration:none;font-family:inherit;transition:background .2s,color .2s}
.nl-actions button:hover,.nl-actions a:hover{background:var(--accent);color:#000}
.nl-subscribe-section{max-width:800px;margin:1.5rem auto 3rem;padding:0 1.5rem}
.nl-subscribe-card{background:rgba(200,169,110,.07);border:1px solid rgba(200,169,110,.25);border-radius:14px;padding:1.5rem}
.nl-subscribe-card h3{font-family:'Syne',sans-serif;font-size:1.05rem;color:var(--accent);margin-bottom:.4rem}
.nl-subscribe-card p{font-size:.85rem;color:var(--muted);margin-bottom:1rem}
.nl-sub-form{display:flex;gap:.5rem;flex-wrap:wrap}
.nl-sub-form input{flex:1;min-width:180px;background:var(--surface);border:1px solid var(--border);color:var(--text);padding:.45rem .75rem;border-radius:8px;font-family:inherit;font-size:.85rem}
.nl-sub-form button{background:var(--accent);color:#000;border:none;padding:.45rem 1.2rem;border-radius:8px;cursor:pointer;font-weight:700;font-size:.85rem}
.nl-consent-row{flex-basis:100%;display:flex;align-items:flex-start;gap:.4rem;font-size:.72rem;color:var(--muted);cursor:pointer}
.nl-consent-row input{flex:none;margin-top:.15rem;cursor:pointer}
.nl-consent-row a{color:var(--accent)}
#nl-sub-msg{font-size:.8rem;margin-top:.5rem;min-height:1.2em}
@media print{
  body{background:#fff;color:#111}
  :root{--bg:#fff;--surface:#f5f5f5;--border:#ccc;--accent:#8b6914;--text:#111;--muted:#555}
  .nl-header{border-bottom:1px solid #ccc}
  .nl-link-pill{border:1px solid #ccc;color:#333}
  nav,.no-print{display:none!important}
  @page{size:A4;margin:15mm}
  .nl-section{page-break-inside:avoid}
}
</style>
<script src="/assets/js/nav.js" defer></script>
</head>
<body>
${previewBanner}
<header class="nl-header">
  <a class="nl-header-logo" href="/">Amit Photos</a>
  <div style="display:flex;align-items:center;gap:.75rem">
    <span class="nl-header-meta">${escXml(dateStr)}</span>
    <button class="nl-lang-btn" id="nl-lang-btn" onclick="toggleLang()">EN</button>
  </div>
</header>
<h1 class="nl-issue-title" data-he="${escXml(issue.title_he)}" data-en="${escXml(issue.title_en || issue.title_he)}">${escXml(issue.title_he)}</h1>
${heroSection}
<hr class="nl-divider">
${newPhotosSection}
${newPhotosSection ? '<hr class="nl-divider">' : ''}
${galleryStripSection}
${saleBannerSection}
${(galleryStripSection || saleBannerSection) ? '<hr class="nl-divider">' : ''}
${guideSection}
${guideSection ? '<hr class="nl-divider">' : ''}
${locationSection}
${locationSection ? '<hr class="nl-divider">' : ''}
${tipSection}
${tipSection ? '<hr class="nl-divider">' : ''}
${linksSection}
${(tipSection || linksSection) ? '<hr class="nl-divider">' : ''}
${contactOutreachSection}
<footer class="nl-footer">
  <p>© Amit Photos | <a href="/">amitphotos.com</a></p>
</footer>
<div class="nl-actions no-print">
  <button onclick="window.print()">🖨 <span data-he="הדפס / שמור PDF" data-en="Print / Save PDF">הדפס / שמור PDF</span></button>
  <a href="${waHref}" target="_blank" rel="noopener">📲 <span data-he="שתף ב-WhatsApp" data-en="Share on WhatsApp">שתף ב-WhatsApp</span></a>
  <button onclick="copyLink()">🔗 <span id="copy-label" data-he="העתק קישור" data-en="Copy Link">העתק קישור</span></button>
</div>
<section class="nl-subscribe-section no-print">
  <div class="nl-subscribe-card">
    <h3 data-he="רוצה לקבל את הניוזלטר?" data-en="Want to receive the newsletter?">רוצה לקבל את הניוזלטר?</h3>
    <p data-he="גיליונות חודשיים — תמונות, מדריכים ומקומות צילום ישירות למייל." data-en="Monthly issues — photos, guides and shooting locations delivered to your inbox.">גיליונות חודשיים — תמונות, מדריכים ומקומות צילום ישירות למייל.</p>
    <form class="nl-sub-form" onsubmit="nlSubscribe(event)">
      <input type="email" id="nl-email" placeholder="כתובת המייל שלך" aria-label="כתובת המייל שלך" required>
      <label class="nl-consent-row">
        <input type="checkbox" id="nl-consent-privacy" required>
        <span data-he='קראתי ואני מאשר/ת את <a href="/privacy/" target="_blank" rel="noopener">מדיניות הפרטיות</a>' data-en='I have read and agree to the <a href="/privacy/" target="_blank" rel="noopener">privacy policy</a>'>קראתי ואני מאשר/ת את <a href="/privacy/" target="_blank" rel="noopener">מדיניות הפרטיות</a></span>
      </label>
      <label class="nl-consent-row">
        <input type="checkbox" id="nl-consent-marketing" required>
        <span data-he="מעוניין/ת לקבל את הניוזלטר החודשי במייל" data-en="I want to receive the monthly newsletter by email">מעוניין/ת לקבל את הניוזלטר החודשי במייל</span>
      </label>
      <button type="submit" data-he="הרשמה" data-en="Subscribe">הרשמה</button>
    </form>
    <p id="nl-sub-msg"></p>
    <div id="nl-unsub-wrap" style="margin-top:.6rem">
      <button class="nl-unsub-link" onclick="nlShowUnsub()" data-he="הסר אותי מהרשימה" data-en="Unsubscribe">הסר אותי מהרשימה</button>
    </div>
    <div id="nl-unsub-form" style="display:none;margin-top:.5rem">
      <form class="nl-sub-form" onsubmit="nlUnsubscribe(event)">
        <input type="email" id="nl-unsub-email" placeholder="כתובת המייל שלך" aria-label="כתובת המייל שלך" required>
        <button type="submit" style="background:#444;color:#fff" data-he="הסר" data-en="Remove">הסר</button>
      </form>
      <p id="nl-unsub-msg"></p>
    </div>
  </div>
</section>
<script>
function getLang(){const qp=new URLSearchParams(location.search).get('lang');if(qp==='en'||qp==='he'){localStorage.setItem('lang',qp);return qp}return localStorage.getItem('lang')||'he'}
function applyLang(forceLang){if(window.__langChanging)return;window.__langChanging=true;const lang=forceLang||getLang();if(forceLang)localStorage.setItem('lang',forceLang);const isEn=lang==='en';document.documentElement.dir=isEn?'ltr':'rtl';document.documentElement.lang=lang;document.body.style.direction=isEn?'ltr':'rtl';document.querySelectorAll('[data-he]').forEach(el=>{el.innerHTML=isEn?(el.dataset.en||el.dataset.he):el.dataset.he});const btn=document.getElementById('nl-lang-btn');if(btn)btn.textContent=isEn?'HE':'EN';if(typeof window.applyNavLang==='function')window.applyNavLang(lang);window.__langChanging=false}
function toggleLang(){applyLang(getLang()==='he'?'en':'he')}
applyLang();window.setLang=applyLang;window.addEventListener('storage',e=>{if(e.key==='lang')applyLang()})
function showStep(n){document.querySelectorAll('.nl-step-content').forEach((el,i)=>{el.style.display=(i+1===n)?'':'none'});document.querySelectorAll('.nl-step-pill').forEach((el,i)=>{el.classList.toggle('nl-step-active',i+1===n)})}
function copyLink(){navigator.clipboard.writeText(location.href).then(()=>{const el=document.getElementById('copy-label');const orig=el.innerHTML;el.textContent='✓ הועתק!';setTimeout(()=>{el.innerHTML=orig;applyLang()},2000)}).catch(()=>{})}
async function nlSubscribe(e){e.preventDefault();const email=document.getElementById('nl-email').value.trim();const consentPrivacy=document.getElementById('nl-consent-privacy').checked;const consentMarketing=document.getElementById('nl-consent-marketing').checked;const msg=document.getElementById('nl-sub-msg');const btn=e.target.querySelector('button[type="submit"]');if(!consentPrivacy||!consentMarketing){msg.style.color='#f44336';msg.textContent=getLang()==='en'?'Please check both boxes to subscribe.':'יש לאשר את שתי התיבות כדי להירשם.';return}btn.disabled=true;try{const r=await fetch('/api/subscribers?source=newsletter_issue',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,lang:getLang(),consent_privacy:consentPrivacy,consent_marketing:consentMarketing})});const d=await r.json();if(r.ok&&d.ok&&d.lead_created){if(typeof window.trackUxEvent==='function')window.trackUxEvent('generate_lead',{source:'newsletter_issue'});else if(typeof gtag==='function')gtag('event','generate_lead',{source:'newsletter_issue'})}if(d.already){msg.style.color='#c8a96e';msg.textContent='כבר רשום/ה — תקבל את הגיליון הבא!'}else if(d.ok){msg.style.color='#4caf50';msg.textContent='נרשמת! תקבל את הגיליון הבא ישירות למייל 🎉';document.getElementById('nl-email').value='';document.getElementById('nl-consent-privacy').checked=false;document.getElementById('nl-consent-marketing').checked=false}else{msg.style.color='#f44336';msg.textContent=d.error||'שגיאה'}}catch{msg.style.color='#f44336';msg.textContent='שגיאת רשת'}btn.disabled=false}
function nlShowUnsub(){document.getElementById('nl-unsub-form').style.display='';document.getElementById('nl-unsub-wrap').style.display='none'}
async function nlUnsubscribe(e){e.preventDefault();const email=document.getElementById('nl-unsub-email').value.trim();const msg=document.getElementById('nl-unsub-msg');const btn=e.target.querySelector('button[type="submit"]');btn.disabled=true;try{const r=await fetch('/api/unsubscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})});const d=await r.json();if(d.ok&&d.notFound){msg.style.color='#c8a96e';msg.textContent='כתובת זו אינה ברשימה'}else if(d.ok){msg.style.color='#4caf50';msg.textContent='הוסרת מהרשימה בהצלחה'}else{msg.style.color='#f44336';msg.textContent=d.error||'שגיאה'}}catch{msg.style.color='#f44336';msg.textContent='שגיאת רשת'}btn.disabled=false}
</script>
</body></html>`;

  return htmlRes(html, 200, 'no-cache');
}

async function handleAdminNlList(request, env) {
  if (!await checkAuth(request, env)) return new Response('Unauthorized', { status: 401 });

  const { results } = await env.DB.prepare(
    `SELECT id, slug, type, issue_number, title_he, status, published_at, created_at
     FROM newsletter_issues ORDER BY created_at DESC LIMIT 50`
  ).all();

  const rows = (results || []).map(issue => {
    const statusBadge = issue.status === 'published'
      ? `<span style="color:#4caf50">פורסם</span>`
      : `<span style="color:#ff9800">טיוטה</span>`;
    const date = issue.created_at ? issue.created_at.slice(0, 10) : '';
    const previewUrl = `/admin/newsletter/${escXml(issue.id)}/preview/`;
    const issueTitle = escXml(issue.title_he || 'גיליון');
    return `<tr class="issue-row">
      <td data-label="מספר">${escXml(String(issue.issue_number))}</td>
      <td data-label="סטטוס">${statusBadge}</td>
      <td data-label="סוג">${escXml(issue.type === 'full' ? 'מלא' : 'הבזק')}</td>
      <td data-label="כותרת" class="issue-title">${issueTitle}</td>
      <td data-label="תאריך">${escXml(date)}</td>
      <td data-label="פעולות">
        <div class="row-actions">
          <a class="action-link primary" href="/admin/newsletter/${escXml(issue.id)}/">ערוך</a>
          <a class="action-link" href="${previewUrl}" target="_blank" rel="noopener">תצוגה מקדימה</a>
          <a class="action-link" href="#" onclick="showTestModal('${escXml(issue.id)}','${escXml(issue.slug)}');return false">שלח לבדיקה</a>
          ${issue.status === 'published' ? `<a class="action-link" href="/newsletter/${escXml(issue.slug)}/" target="_blank" rel="noopener">צפה</a>` : ''}
          <a class="action-link danger" aria-label="מחק ויצור מחדש: ${issueTitle}" href="#" onclick="deleteAndRecreate('${escXml(issue.id)}','${escXml(issue.type)}');return false">מחק ויצור מחדש</a>
        </div>
      </td>
    </tr>`;
  }).join('');

  return htmlRes(`<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ניהול ניוזלטר | Admin</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Heebo',Arial,sans-serif;background:#0a0a0a;color:#f0ede8;padding:1.5rem;direction:rtl;min-height:100vh}
.page-shell{width:min(100%,1180px);margin:0 auto}
h1{font-size:1.4rem;color:#c8a96e;margin-bottom:1.25rem}
.actions{display:flex;gap:.75rem;margin-bottom:1.5rem;flex-wrap:wrap;align-items:center}
button,.btn,.action-link{min-height:44px;display:inline-flex;align-items:center;justify-content:center;background:#c8a96e;color:#000;border:1px solid transparent;padding:.55rem 1rem;border-radius:8px;cursor:pointer;font:700 .88rem 'Heebo',Arial,sans-serif;text-decoration:none;touch-action:manipulation}
button:disabled{opacity:.5;cursor:default}
.btn-back{background:transparent;color:#c8a96e;border:1px solid #c8a96e55;font-weight:600}
.btn-back:hover{border-color:#c8a96e}
#msg{font-size:.85rem;padding:.5rem;border-radius:6px;margin-bottom:1rem;display:none}
.table-wrap{overflow-x:auto;border:1px solid #222;border-radius:10px}
table{width:100%;border-collapse:collapse;font-size:.85rem}
th,td{padding:.6rem .75rem;border-bottom:1px solid #222;text-align:right}
th{color:#888;font-weight:600}
a{color:#c8a96e;text-decoration:none}
a:hover{text-decoration:underline}
.row-actions{display:flex;align-items:center;gap:.45rem;flex-wrap:wrap}
.action-link{min-height:38px;background:#181818;border-color:#333;color:#ddd;padding:.35rem .7rem;font-size:.8rem}
.action-link.primary{background:#c8a96e;color:#000;border-color:#c8a96e}
.action-link.danger{color:#ff7676;border-color:#5d2929;background:#241111}
button:focus-visible,.btn:focus-visible,.action-link:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid #c8a96e;outline-offset:3px}
.modal-overlay{display:none;position:fixed;inset:0;background:#000a;z-index:100;align-items:center;justify-content:center}
.modal-overlay.open{display:flex}
.modal{background:#111;border:1px solid #333;border-radius:12px;padding:1.5rem;width:min(420px,90vw);direction:rtl}
.modal h2{font-size:1.1rem;color:#c8a96e;margin-bottom:1.25rem}
.modal label{display:block;font-size:.8rem;color:#888;margin-bottom:.35rem;margin-top:.9rem}
.modal input{width:100%;background:#0d0d0d;border:1px solid #333;color:#f0ede8;padding:.55rem .75rem;border-radius:7px;font-size:.9rem;font-family:inherit}
.modal input:focus{outline:none;border-color:#c8a96e55}
.modal-actions{display:flex;gap:.75rem;margin-top:1.25rem;flex-wrap:wrap}
.btn-wa{background:#25d366;color:#000}
.btn-cancel{background:transparent;color:#888;border:1px solid #333}
#test-msg{font-size:.82rem;margin-top:.75rem;min-height:1.2em}
.sub-card{background:#111;border:1px solid #222;border-radius:10px;margin-bottom:1.5rem;overflow:hidden}
.sub-header{display:flex;width:100%;justify-content:space-between;align-items:center;padding:.75rem 1rem;cursor:pointer;user-select:none;color:#c8a96e;font-weight:700;font-size:.95rem;background:transparent;border:0;border-radius:0}
.sub-header:hover{background:#181818}
.sub-table{width:100%;border-collapse:collapse;font-size:.82rem}
.sub-table th,.sub-table td{padding:.5rem .75rem;border-bottom:1px solid #1a1a1a;text-align:right}
.sub-table th{color:#888;font-weight:600}
.sub-table tr:last-child td{border-bottom:none}
.btn-del{background:none;border:none;color:#aaa;cursor:pointer;font-size:.9rem;padding:.2rem .5rem;border-radius:4px;min-width:44px;min-height:44px}
.btn-del:hover{color:#f44336;background:#2a0a0a}
@media(max-width:700px){
  body{padding:1rem max(1rem,env(safe-area-inset-right)) calc(1rem + env(safe-area-inset-bottom)) max(1rem,env(safe-area-inset-left))}
  h1{font-size:1.25rem;margin-bottom:1rem}
  .top-actions{display:grid;grid-template-columns:1fr;gap:.65rem}
  .top-actions .btn,.top-actions button{width:100%}
  .table-wrap{overflow:visible;border:0}
  .responsive-table,.responsive-table tbody,.responsive-table tr,.responsive-table td{display:block;width:100%}
  .responsive-table thead{display:none}
  .responsive-table tr{background:#111;border:1px solid #2b2b2b;border-radius:12px;margin-bottom:.85rem;padding:.4rem .8rem}
  .responsive-table td{display:grid;grid-template-columns:minmax(76px,32%) minmax(0,1fr);gap:.75rem;padding:.55rem 0;border-bottom:1px solid #222;overflow-wrap:anywhere}
  .responsive-table td:last-child{border-bottom:0}
  .responsive-table td::before{content:attr(data-label);color:#aaa;font-size:.78rem;font-weight:600}
  .responsive-table td[data-label="פעולות"]{display:block;padding-top:.8rem}
  .responsive-table td[data-label="פעולות"]::before{display:none}
  .responsive-table .empty-cell{display:block;text-align:center!important;padding:1.25rem}
  .responsive-table .empty-cell::before{display:none}
  .issue-title{font-weight:700;color:#fff}
  .row-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.55rem}
  .row-actions .action-link{min-height:44px;text-align:center}
  .row-actions .danger{grid-column:1/-1;margin-top:.15rem}
  .sub-card{overflow:visible}
  .sub-card .sub-header{border-radius:10px}
  .modal{width:calc(100vw - 2rem);max-height:calc(100vh - 2rem);overflow-y:auto;padding:1.1rem}
  .modal-actions{display:grid;grid-template-columns:1fr}
  .modal-actions button{width:100%}
}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}
</style>
</head>
<body>
<main class="page-shell">
<h1>ניהול ניוזלטר</h1>
<div class="actions top-actions">
  <a href="/admin.html" class="btn btn-back">← חזרה לאדמין</a>
  <button onclick="generate('full')">📰 צור גיליון מלא</button>
  <button onclick="generate('flash')">⚡ צור הבזק</button>
</div>
<div id="msg" role="status" aria-live="polite"></div>

<div class="sub-card">
  <button type="button" class="sub-header" onclick="toggleSubs()" aria-expanded="false" aria-controls="sub-body">
    <span>👥 מנויים: <span id="sub-count">...</span></span>
    <span id="sub-toggle-icon">▼</span>
  </button>
  <div id="sub-body" style="display:none">
    <div style="padding:0 .5rem .5rem">
    <table class="sub-table responsive-table">
      <thead><tr><th>שם</th><th>אימייל</th><th>תאריך</th><th></th></tr></thead>
      <tbody id="sub-rows"><tr><td class="empty-cell" colspan="4" style="text-align:center;color:#aaa;padding:1rem">טוען...</td></tr></tbody>
    </table>
    </div>
  </div>
</div>

<div class="table-wrap">
  <table class="responsive-table issues-table">
    <thead><tr><th>#</th><th>סטטוס</th><th>סוג</th><th>כותרת</th><th>תאריך</th><th>פעולות</th></tr></thead>
    <tbody>${rows || '<tr><td class="empty-cell" colspan="6" style="text-align:center;color:#aaa;padding:2rem">אין גיליונות עדיין</td></tr>'}</tbody>
  </table>
</div>

<div class="modal-overlay" id="test-modal">
  <div class="modal">
    <h2>שלח לבדיקה</h2>
    <label for="test-email">שלח למייל</label>
    <input type="email" id="test-email" autocomplete="email" placeholder="email@example.com">
    <div class="modal-actions">
      <button onclick="sendTestEmail()">📧 שלח מייל</button>
      <button class="btn-wa" onclick="shareWhatsApp()">💬 שתף בווטסאפ</button>
      <button class="btn-cancel" onclick="closeTestModal()">ביטול</button>
    </div>
    <div id="test-msg" role="status" aria-live="polite"></div>
  </div>
</div>
</main>

<script>
let _testId = '', _testSlug = '';

function showTestModal(id, slug) {
  _testId = id; _testSlug = slug;
  document.getElementById('test-email').value = '';
  document.getElementById('test-msg').textContent = '';
  document.getElementById('test-modal').classList.add('open');
}
function closeTestModal() {
  document.getElementById('test-modal').classList.remove('open');
}
document.getElementById('test-modal').addEventListener('click', e => { if (e.target === e.currentTarget) closeTestModal(); });

async function sendTestEmail() {
  const email = document.getElementById('test-email').value.trim();
  const msgEl = document.getElementById('test-msg');
  if (!email) { msgEl.style.color='#f44336'; msgEl.textContent='הכנס כתובת מייל'; return; }
  msgEl.style.color='#888'; msgEl.textContent='שולח...';
  const tok = sessionStorage.getItem('admin_session') || localStorage.getItem('admin_session') || '';
  try {
    const r = await fetch('/api/admin/newsletter/' + _testId + '/send-test', {
      method: 'POST',
      headers: {'Content-Type':'application/json','X-Session-Token':tok},
      body: JSON.stringify({ email })
    });
    const d = await r.json();
    if (d.ok) { msgEl.style.color='#4caf50'; msgEl.textContent='✓ נשלח! בדוק את תיבת הדואר.'; }
    else { msgEl.style.color='#f44336'; msgEl.textContent='✗ ' + (d.error || 'שגיאה'); }
  } catch(e) { msgEl.style.color='#f44336'; msgEl.textContent='✗ שגיאת רשת'; }
}

function shareWhatsApp() {
  const previewUrl = 'https://amitphotos.com/admin/newsletter/' + _testId + '/preview/';
  const text = encodeURIComponent('תוכל להסתכל על הניוזלטר לפני פרסום? ' + previewUrl);
  window.open('https://wa.me/?text=' + text, '_blank');
}

async function generate(type) {
  const msg = document.getElementById('msg');
  const btns = document.querySelectorAll('button');
  btns.forEach(b => b.disabled = true);
  msg.style.cssText = 'display:block;background:#1a2a1a;color:#c8a96e;border:1px solid #c8a96e33;padding:.75rem 1rem;border-radius:8px;font-size:.95rem;margin-bottom:1rem';
  msg.innerHTML = '<span style="display:inline-block;animation:spin 1s linear infinite;margin-left:.4rem">⏳</span> יוצר טיוטה עם Claude... (עד 30 שניות)';
  const tok = sessionStorage.getItem('admin_session') || localStorage.getItem('admin_session') || '';
  try {
    const r = await fetch('/api/admin/newsletter/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Session-Token': tok },
      body: JSON.stringify({ type })
    });
    const d = await r.json();
    if (d.skipped) {
      msg.style.cssText = 'display:block;background:#2a1a00;color:#ff9800;border:1px solid #ff980033;padding:.75rem 1rem;border-radius:8px;font-size:.95rem;margin-bottom:1rem';
      msg.textContent = 'גיליון לתקופה זו כבר קיים';
      btns.forEach(b => b.disabled = false);
    } else if (d.slug) {
      msg.style.cssText = 'display:block;background:#0a2a0a;color:#4caf50;border:1px solid #4caf5033;padding:.75rem 1rem;border-radius:8px;font-size:.95rem;margin-bottom:1rem';
      msg.textContent = '✓ נוצר בהצלחה! מעביר לעריכה...';
      setTimeout(() => location.href = '/admin/newsletter/' + d.id + '/', 800);
    } else {
      msg.style.cssText = 'display:block;background:#2a0a0a;color:#f44336;border:1px solid #f4433633;padding:.75rem 1rem;border-radius:8px;font-size:.95rem;margin-bottom:1rem';
      msg.textContent = '✗ ' + (d.error || 'שגיאה');
      btns.forEach(b => b.disabled = false);
    }
  } catch(e) {
    msg.style.cssText = 'display:block;background:#2a0a0a;color:#f44336;border:1px solid #f4433633;padding:.75rem 1rem;border-radius:8px;font-size:.95rem;margin-bottom:1rem';
    msg.textContent = '✗ שגיאת רשת: ' + e.message;
    btns.forEach(b => b.disabled = false);
  }
}

async function deleteAndRecreate(id, type) {
  if (!confirm('בטוח? הגיליון יימחק וייווצר גיליון חדש מאפס.')) return;
  const msg = document.getElementById('msg');
  const btns = document.querySelectorAll('button');
  btns.forEach(b => b.disabled = true);
  msg.style.cssText = 'display:block;background:#1a0a0a;color:#f44336;border:1px solid #f4433633;padding:.75rem 1rem;border-radius:8px;font-size:.95rem;margin-bottom:1rem';
  msg.textContent = 'מוחק...';
  const tok = sessionStorage.getItem('admin_session') || localStorage.getItem('admin_session') || '';
  try {
    const r = await fetch('/api/admin/newsletter/' + id, {
      method: 'DELETE',
      headers: {'X-Session-Token': tok}
    });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      msg.textContent = '✗ ' + (d.error || 'שגיאה במחיקה');
      btns.forEach(b => b.disabled = false);
      return;
    }
    await generate(type);
  } catch(e) {
    msg.textContent = '✗ שגיאת רשת: ' + e.message;
    btns.forEach(b => b.disabled = false);
  }
}

// ===== SUBSCRIBERS =====
let _subs = [], _subsLoaded = false;
function _nlTok() { var m = document.cookie.match(/(?:^|;\\s*)admin_session=([^;]+)/); return m ? decodeURIComponent(m[1]) : ''; }
function _escH(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

function renderSubRows() {
  var tbody = document.getElementById('sub-rows');
  if (!Array.isArray(_subs) || !_subs.length) {
    tbody.innerHTML = '<tr><td class="empty-cell" colspan="4" style="text-align:center;color:#aaa;padding:1rem">אין מנויים עדיין</td></tr>';
    return;
  }
  tbody.innerHTML = _subs.map(function(s) {
    return '<tr><td data-label="שם">' + _escH(s.name) + '</td><td data-label="אימייל"><a href="mailto:' + _escH(s.email) + '">' + _escH(s.email) + '</a></td><td data-label="תאריך">' + (s.created_at ? s.created_at.slice(0,10) : '') + '</td><td data-label="פעולות"><button class="btn-del" aria-label="מחק מנוי" onclick="deleteSub(\\'' + _escH(s.id) + '\\')">✕</button></td></tr>';
  }).join('');
}

async function deleteSub(id) {
  if (!confirm('למחוק מנוי זה?')) return;
  var r = await fetch('/api/subscribers?id=' + id, { method:'DELETE', headers:{'X-Session-Token':_nlTok()} });
  if (r.ok) {
    _subs = _subs.filter(function(s){ return s.id !== id; });
    document.getElementById('sub-count').textContent = _subs.length;
    renderSubRows();
  }
}

function toggleSubs() {
  var body = document.getElementById('sub-body');
  var icon = document.getElementById('sub-toggle-icon');
  var trigger = document.querySelector('.sub-header');
  var open = body.style.display !== 'none';
  body.style.display = open ? 'none' : 'block';
  icon.textContent = open ? '▼' : '▲';
  trigger.setAttribute('aria-expanded', String(!open));
  if (!open && !_subsLoaded) loadSubsFull();
}

async function loadSubsFull() {
  if (_subsLoaded) { renderSubRows(); return; }
  var r = await fetch('/api/subscribers', { headers:{'X-Session-Token':_nlTok()} });
  if (!r.ok) { document.getElementById('sub-rows').innerHTML = '<tr><td colspan="4" style="color:#f44336;padding:1rem">שגיאת אימות</td></tr>'; return; }
  _subs = await r.json();
  _subsLoaded = true;
  renderSubRows();
}

(async function loadSubCount() {
  var r = await fetch('/api/subscribers', { headers:{'X-Session-Token':_nlTok()} });
  if (!r.ok) { document.getElementById('sub-count').textContent = '?'; return; }
  _subs = await r.json();
  _subsLoaded = true;
  document.getElementById('sub-count').textContent = Array.isArray(_subs) ? _subs.length : '?';
})();
</script>
<style>@keyframes spin{to{transform:rotate(360deg)}}</style>
</body></html>`);
}

async function handleAdminNlEditor(request, env, id) {
  if (!await checkAuth(request, env)) return new Response('Unauthorized', { status: 401 });
  const issue = await env.DB.prepare('SELECT * FROM newsletter_issues WHERE id=?').bind(id).first();
  if (!issue) return new Response('Not found', { status: 404 });
  const c = JSON.parse(issue.content_json || '{}');

  const field = (label, key, subkey, val) => {
    const fieldId = `nl-${key}-${subkey}`;
    return `<div class="field">
      <label for="${escXml(fieldId)}">${escXml(label)}</label>
      <textarea id="${escXml(fieldId)}" name="${escXml(key + '.' + subkey)}" rows="3">${escXml(val || '')}</textarea>
    </div>`;
  };

  const heroFields = c.hero ? `
    <h2 style="display:flex;justify-content:space-between;align-items:center"><span>תמונה ראשית</span><button type="button" class="btn-secondary" onclick="swapPhoto()" style="font-size:.75rem;padding:.3rem .7rem">🔄 החלף תמונה</button></h2>
    <div class="field"><label for="hero-photo-id">Photo ID</label><input id="hero-photo-id" name="hero.photo_id" value="${escXml(c.hero.photo_id||'')}"></div>
    ${field('טקסט עברית','hero','text_he',c.hero.text_he)}
    ${field('טקסט אנגלית','hero','text_en',c.hero.text_en)}` : '';

  const guideFields = c.guide ? `
    <h2>מדריך החודש</h2>
    <div class="field"><label for="guide-slug">Slug</label><input id="guide-slug" name="guide.slug" value="${escXml(c.guide.slug||'')}"></div>
    ${field('טקסט עברית','guide','text_he',c.guide.text_he)}
    ${field('טקסט אנגלית','guide','text_en',c.guide.text_en)}` : '';

  const locationFields = c.location ? `
    <h2>מקום לצילום</h2>
    ${field('טקסט עברית','location','text_he',c.location.text_he)}
    ${field('טקסט אנגלית','location','text_en',c.location.text_en)}` : '';

  const tipFields = c.tip ? `
    <h2 style="display:flex;justify-content:space-between;align-items:center"><span>טיפ החודש</span><button type="button" class="btn-secondary" onclick="regenTip()" style="font-size:.75rem;padding:.3rem .7rem">🎲 טיפ אחר</button></h2>
    ${field('כותרת עברית','tip','title_he',c.tip.title_he)}
    ${field('טקסט עברית','tip','text_he',c.tip.text_he)}
    ${field('טקסט אנגלית','tip','text_en',c.tip.text_en)}` : '';

  const saleFields = issue.type === 'full' ? `
  <h2>מבצע החודש</h2>
  <p style="font-size:.8rem;color:#888;margin-bottom:.75rem">המבצע אינו נוצר אוטומטית — מלא ידנית כאשר יש מבצע אמיתי להציע.</p>
  ${field('כותרת המבצע (עברית)', 'sale', 'title_he', c.sale?.title_he)}
  ${field('תיאור (עברית, עד 10 מילים)', 'sale', 'desc_he', c.sale?.desc_he)}
  ${field('מחיר מקורי', 'sale', 'original_price', c.sale?.original_price)}
  ${field('מחיר מבצע', 'sale', 'sale_price', c.sale?.sale_price)}
  ${field('תווית הנחה', 'sale', 'discount_label', c.sale?.discount_label)}` : '';

  const guideStepsFields = issue.type === 'full' && c.guide ? `
  <h2>שלבי המדריך</h2>
  ${[0, 1, 2].map(i => {
    const step = c.guide?.steps?.[i] || {};
    return `<div class="field"><label for="guide-step-${i}-title">שלב ${i+1} — כותרת</label>
      <input id="guide-step-${i}-title" name="guide.steps.${i}.title_he" value="${escXml(step.title_he || '')}"></div>
    <div class="field"><label for="guide-step-${i}-text">שלב ${i+1} — טקסט</label>
      <textarea id="guide-step-${i}-text" name="guide.steps.${i}.text_he" rows="3">${escXml(step.text_he || '')}</textarea></div>`;
  }).join('')}` : '';

  const publishBtn = issue.status === 'draft'
    ? `<button type="button" onclick="publish()">🚀 פרסם</button>`
    : `<span style="color:#4caf50">✓ פורסם ב-${escXml((issue.published_at||'').slice(0,10))}</span>`;

  const issuePublicUrl = `https://amitphotos.com/newsletter/${escXml(issue.slug)}/`;
  const fbShareUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent('https://amitphotos.com/newsletter/' + issue.slug + '/')}`;
  const sendSection = issue.status === 'published' ? `
<div class="send-actions">
  <button type="button" id="send-btn" onclick="sendToSubs()">📧 שלח לנרשמים (<span id="sub-count">...</span>)</button>
  <a class="btn fb-share" href="${fbShareUrl}" target="_blank" rel="noopener">
    <svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24"><path d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.1 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047V9.413c0-3.026 1.791-4.697 4.533-4.697 1.313 0 2.686.236 2.686.236v2.97h-1.513c-1.491 0-1.956.93-1.956 1.886v2.267h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.1 24 12.073z"/></svg>
    שתף בפייסבוק
  </a>
  <span id="send-msg" role="status" aria-live="polite" style="font-size:.85rem;display:none"></span>
</div>` : '';

  return htmlRes(`<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>עורך ניוזלטר | Admin</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Heebo',Arial,sans-serif;background:#0a0a0a;color:#f0ede8;padding:1.5rem;direction:rtl;min-height:100vh}
.editor-shell{width:min(100%,800px);margin:0 auto}
h1{font-size:1.3rem;color:#c8a96e;margin-bottom:1rem}
h2{font-size:1rem;color:#c8a96e;margin:1.5rem 0 .75rem;border-bottom:1px solid #222;padding-bottom:.4rem}
.field{margin-bottom:1rem}
label{display:block;font-size:.85rem;color:#aaa;margin-bottom:.35rem}
input,textarea{width:100%;background:#111;border:1px solid #3d3d3d;color:#f0ede8;padding:.65rem .75rem;border-radius:8px;font-family:inherit;font-size:.9rem;resize:vertical}
.actions{display:flex;gap:.75rem;margin:1.5rem 0;flex-wrap:wrap;align-items:center}
button,.btn{min-height:44px;display:inline-flex;align-items:center;justify-content:center;background:#c8a96e;color:#000;border:1px solid transparent;padding:.55rem 1rem;border-radius:8px;cursor:pointer;font:700 .88rem 'Heebo',Arial,sans-serif;text-decoration:none;touch-action:manipulation}
.btn-secondary{background:#222;color:#f0ede8}
.send-actions{margin-top:1.5rem;padding-top:1rem;border-top:1px solid #222;display:flex;align-items:center;gap:1rem;flex-wrap:wrap}
.fb-share{background:#1877f2;color:#fff;gap:.4rem}
#msg{font-size:.85rem;padding:.5rem;border-radius:6px;margin-top:.5rem;display:none}
button:focus-visible,.btn:focus-visible,input:focus-visible,textarea:focus-visible,a:focus-visible{outline:3px solid #c8a96e;outline-offset:3px}
@media(max-width:700px){
  body{padding:1rem max(1rem,env(safe-area-inset-right)) calc(10rem + env(safe-area-inset-bottom)) max(1rem,env(safe-area-inset-left))}
  h1{font-size:1.15rem;line-height:1.45}
  h2{display:flex;gap:.65rem;align-items:center;flex-wrap:wrap;line-height:1.45}
  input,textarea{font-size:1rem}
  .editor-actions{position:fixed;right:0;bottom:0;left:0;z-index:50;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.55rem;margin:0;padding:.75rem max(.85rem,env(safe-area-inset-right)) calc(.75rem + env(safe-area-inset-bottom)) max(.85rem,env(safe-area-inset-left));background:rgba(10,10,10,.97);border-top:1px solid #333;box-shadow:0 -10px 24px #0008}
  .editor-actions button,.editor-actions .btn{width:100%;min-height:44px;padding:.5rem;font-size:.82rem;text-align:center}
  .editor-actions span{grid-column:1/-1;text-align:center}
  .send-actions{display:grid;grid-template-columns:1fr;gap:.65rem}
  .send-actions button,.send-actions .btn{width:100%}
}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}
</style>
</head>
<body>
<main class="editor-shell">
<h1>${escXml(issue.title_he)}</h1>
<div class="actions editor-actions">
  <button onclick="save()">💾 שמור טיוטה</button>
  <a class="btn btn-secondary" href="/admin/newsletter/${escXml(id)}/preview/" target="_blank" rel="noopener">👁 תצוגה מקדימה</a>
  ${publishBtn}
  <a class="btn btn-secondary" href="/admin/newsletter/">← חזרה לרשימה</a>
</div>
<div id="msg" role="status" aria-live="polite"></div>
${sendSection}
<div class="field" style="max-width:180px;margin-top:1rem"><label for="issue-number">מספר גיליון</label><input id="issue-number" type="number" inputmode="numeric" value="${escXml(String(issue.issue_number || ''))}"></div>
${heroFields}${guideFields}${guideStepsFields}${locationFields}${tipFields}${saleFields}
</main>
<script>
const tok = sessionStorage.getItem('admin_session') || localStorage.getItem('admin_session') || '';
${issue.status === 'published' ? `
fetch('/api/subscribers', { headers: {'X-Session-Token': tok} })
  .then(r => r.json())
  .then(d => { if (Array.isArray(d)) document.getElementById('sub-count').textContent = d.length; })
  .catch(() => {});
async function sendToSubs() {
  if (!confirm('לשלוח את הגיליון לכל הנרשמים?')) return;
  const btn = document.getElementById('send-btn');
  const msg = document.getElementById('send-msg');
  btn.disabled = true;
  msg.style.display = 'inline'; msg.style.color = '#888'; msg.textContent = 'שולח...';
  try {
    const r = await fetch('/api/admin/newsletter/${escXml(id)}/send', {
      method: 'POST', headers: {'X-Session-Token': tok}
    });
    const d = await r.json();
    if (d.ok) { msg.style.color = '#4caf50'; msg.textContent = 'נשלח ל-' + d.sent + ' נרשמים ✓'; }
    else { msg.style.color = '#f44336'; msg.textContent = d.error || 'שגיאה'; }
  } catch { msg.style.color = '#f44336'; msg.textContent = 'שגיאת רשת'; }
  btn.disabled = false;
}` : ''}
function collectContent() {
  const content = ${JSON.stringify(c)};
  document.querySelectorAll('input[name],textarea[name]').forEach(el => {
    const parts = el.name.split('.');
    // 2-part: section.key
    if (parts.length === 2) {
      const [section, key] = parts;
      if (!content[section]) content[section] = {};
      content[section][key] = el.value;
    }
    // 4-part: section.steps.index.key (e.g. guide.steps.0.title_he)
    else if (parts.length === 4 && parts[1] === 'steps') {
      const [section, , idxStr, key] = parts;
      const idx = parseInt(idxStr, 10);
      if (!content[section]) content[section] = {};
      if (!Array.isArray(content[section].steps)) content[section].steps = [];
      while (content[section].steps.length <= idx) content[section].steps.push({});
      content[section].steps[idx][key] = el.value;
    }
  });
  return content;
}
async function save() {
  const msg = document.getElementById('msg');
  msg.style.display = 'block'; msg.style.color = '#888'; msg.textContent = 'שומר...';
  const body = { content_json: JSON.stringify(collectContent()) };
  const issueNumEl = document.getElementById('issue-number');
  if (issueNumEl && issueNumEl.value !== '') body.issue_number = parseInt(issueNumEl.value, 10) || 0;
  const r = await fetch('/api/admin/newsletter/${escXml(id)}', {
    method: 'PATCH',
    headers: {'Content-Type':'application/json','X-Session-Token':tok},
    body: JSON.stringify(body)
  });
  const d = await r.json();
  msg.style.color = d.ok ? '#4caf50' : '#f44336';
  msg.textContent = d.ok ? 'נשמר!' : (d.error || 'שגיאה');
}
async function swapPhoto() {
  const msg = document.getElementById('msg');
  msg.style.display = 'block'; msg.style.color = '#888'; msg.textContent = 'מחליף תמונה...';
  try {
    const r = await fetch('/api/admin/newsletter/${escXml(id)}/swap-photo', { method: 'POST', headers: {'X-Session-Token': tok} });
    const d = await r.json();
    if (d.ok) { msg.style.color = '#4caf50'; msg.textContent = 'תמונה הוחלפה! טוען...'; setTimeout(() => location.reload(), 700); }
    else { msg.style.color = '#f44336'; msg.textContent = d.error || 'שגיאה'; }
  } catch { msg.style.color = '#f44336'; msg.textContent = 'שגיאת רשת'; }
}
async function regenTip() {
  const msg = document.getElementById('msg');
  msg.style.display = 'block'; msg.style.color = '#888'; msg.textContent = 'יוצר טיפ חדש...';
  try {
    const r = await fetch('/api/admin/newsletter/${escXml(id)}/regen-tip', { method: 'POST', headers: {'X-Session-Token': tok} });
    const d = await r.json();
    if (d.ok) { msg.style.color = '#4caf50'; msg.textContent = 'טיפ חדש! טוען...'; setTimeout(() => location.reload(), 700); }
    else { msg.style.color = '#f44336'; msg.textContent = d.error || 'שגיאה'; }
  } catch { msg.style.color = '#f44336'; msg.textContent = 'שגיאת רשת'; }
}
async function publish() {
  if (!confirm('לפרסם את הגיליון?')) return;
  const msg = document.getElementById('msg');
  msg.style.display = 'block'; msg.style.color = '#888'; msg.textContent = 'מפרסם...';
  const r = await fetch('/api/admin/newsletter/${escXml(id)}/publish', {
    method: 'POST', headers: {'X-Session-Token':tok}
  });
  const d = await r.json();
  if (d.url) { msg.style.color = '#4caf50'; msg.textContent = 'פורסם! מנתב...'; setTimeout(() => location.href = d.url, 800); }
  else { msg.style.color = '#f44336'; msg.textContent = d.error || 'שגיאה'; }
}
</script>
</body></html>`);
}

async function handleAdminNlGenerate(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  const { type, month } = await request.json().catch(() => ({}));
  if (!['full', 'flash'].includes(type)) return jsonRes({ error: 'type must be full or flash' }, 400, request);
  try {
    const result = await nlGenerateDraft(env, type, month || null);
    return jsonRes(result, 200, request);
  } catch(e) {
    return jsonRes({ error: e.message }, 500, request);
  }
}

async function handleAdminNlUpdate(request, env, id) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'PATCH') return jsonRes({ error: 'method not allowed' }, 405, request);
  const body = await request.json().catch(() => ({}));
  const issue = body.issue_number !== undefined
    ? await env.DB.prepare('SELECT type, title_he, title_en FROM newsletter_issues WHERE id=?').bind(id).first()
    : null;
  const updates = [];
  const binds = [];
  if (body.title_he !== undefined) { updates.push('title_he=?'); binds.push(body.title_he); }
  if (body.title_en !== undefined) { updates.push('title_en=?'); binds.push(body.title_en); }
  if (body.content_json !== undefined) { updates.push('content_json=?'); binds.push(body.content_json); }
  if (body.issue_number !== undefined) {
    updates.push('issue_number=?'); binds.push(body.issue_number);
    if (issue && issue.type === 'full') {
      const n = body.issue_number;
      const newHe = (issue.title_he || '').replace(/גיליון #\d+/, `גיליון #${n}`);
      const newEn = (issue.title_en || '').replace(/Issue #\d+/, `Issue #${n}`);
      if (newHe !== issue.title_he && !body.title_he) { updates.push('title_he=?'); binds.push(newHe); }
      if (newEn !== issue.title_en && !body.title_en) { updates.push('title_en=?'); binds.push(newEn); }
    }
  }
  if (!updates.length) return jsonRes({ error: 'no fields to update' }, 400, request);
  binds.push(id);
  await env.DB.prepare(`UPDATE newsletter_issues SET ${updates.join(',')} WHERE id=?`).bind(...binds).run();
  if (body.issue_number !== undefined)
    await nlSetSetting(env, 'nl_issue_number', String(Math.max(0, body.issue_number - 1)));
  return jsonRes({ ok: true }, 200, request);
}

async function handleAdminNlPublish(request, env, id) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  const issue = await env.DB.prepare('SELECT slug, status FROM newsletter_issues WHERE id=?').bind(id).first();
  if (!issue) return jsonRes({ error: 'not found' }, 404, request);
  await env.DB.prepare(
    `UPDATE newsletter_issues SET status='published', published_at=? WHERE id=?`
  ).bind(new Date().toISOString(), id).run();
  return jsonRes({ ok: true, url: `/newsletter/${issue.slug}/` }, 200, request);
}

async function handleAdminNlSwapPhoto(request, env, id) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  const issue = await env.DB.prepare('SELECT * FROM newsletter_issues WHERE id=?').bind(id).first();
  if (!issue) return jsonRes({ error: 'not found' }, 404, request);
  const c = JSON.parse(issue.content_json || '{}');
  const currentPhotoId = c.hero?.photo_id || '';
  const newPhoto = await env.DB.prepare(
    'SELECT id, title, url, thumbnail, category FROM photos WHERE published=1 AND id != ? ORDER BY RANDOM() LIMIT 1'
  ).bind(currentPhotoId).first();
  if (!newPhoto) return jsonRes({ error: 'no other photos available' }, 400, request);
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) return jsonRes({ error: 'ANTHROPIC_API_KEY not set' }, 500, request);
  const userPrompt = issue.type === 'full'
    ? `כתוב תוכן לניוזלטר צילום. החזר JSON בלבד:\n{"hero_text_he": "פסקה קצרה (2-3 משפטים) בעברית על התמונה", "hero_text_en": "same in English"}\n\nתמונה: "${newPhoto.title}" (קטגוריה: ${newPhoto.category || 'טבע'})`
    : `כתוב תוכן להבזק. החזר JSON בלבד:\n{"hero_text_he": "1-2 משפטים אישיים על התמונה", "hero_text_en": "same in English"}\n\nתמונה: "${newPhoto.title}" (קטגוריה: ${newPhoto.category || 'טבע'})`;
  const res = await claudeFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'claude-opus-4-7', max_tokens: 500,
      system: 'אתה כותב בשמו של עמית, צלם ישראלי. כתוב תמיד בגוף ראשון. החזר JSON תקין בלבד, ללא שום טקסט נוסף.',
      messages: [{ role: 'user', content: userPrompt }]
    })
  });
  if (!res.ok) return jsonRes({ error: `Claude API ${res.status}` }, 500, request);
  const data = await res.json();
  const raw = (data.content?.[0]?.text ?? '').trim();
  const jsonStr = raw.startsWith('```') ? raw.replace(/^```json?\n?/, '').replace(/\n?```$/, '') : raw;
  let generated;
  try { generated = JSON.parse(jsonStr); } catch { return jsonRes({ error: 'Claude JSON parse failed' }, 500, request); }
  c.hero = {
    ...c.hero,
    photo_id: newPhoto.id,
    photo_url: toAbsolutePhotoUrl(newPhoto.url || newPhoto.thumbnail),
    title_he: newPhoto.title,
    category: newPhoto.category || '',
    text_he: generated.hero_text_he || c.hero?.text_he || '',
    text_en: generated.hero_text_en || c.hero?.text_en || ''
  };
  await env.DB.prepare('UPDATE newsletter_issues SET content_json=? WHERE id=?').bind(JSON.stringify(c), id).run();
  await nlSetSetting(env, 'nl_last_hero_id', newPhoto.id);
  return jsonRes({ ok: true }, 200, request);
}

async function handleAdminNlRegenTip(request, env, id) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  const issue = await env.DB.prepare('SELECT * FROM newsletter_issues WHERE id=?').bind(id).first();
  if (!issue) return jsonRes({ error: 'not found' }, 404, request);
  const c = JSON.parse(issue.content_json || '{}');
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) return jsonRes({ error: 'ANTHROPIC_API_KEY not set' }, 500, request);
  const userPrompt = `כתוב טיפ צילום מקורי ופרקטי. החזר JSON בלבד:\n{"tip_title_he": "כותרת קצרה (5-7 מילים)", "tip_title_en": "short tip title", "tip_text_he": "טיפ מקורי ופרקטי, 2-3 משפטים, לא גנרי", "tip_text_en": "same in English"}\n\nהקשר: תמונה "${c.hero?.title_he || ''}" (קטגוריה: ${c.hero?.category || 'טבע'})`;
  const res = await claudeFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'claude-opus-4-7', max_tokens: 400,
      system: 'אתה כותב בשמו של עמית, צלם ישראלי. כתוב תמיד בגוף ראשון. החזר JSON תקין בלבד, ללא שום טקסט נוסף.',
      messages: [{ role: 'user', content: userPrompt }]
    })
  });
  if (!res.ok) return jsonRes({ error: `Claude API ${res.status}` }, 500, request);
  const data = await res.json();
  const raw = (data.content?.[0]?.text ?? '').trim();
  const jsonStr = raw.startsWith('```') ? raw.replace(/^```json?\n?/, '').replace(/\n?```$/, '') : raw;
  let generated;
  try { generated = JSON.parse(jsonStr); } catch { return jsonRes({ error: 'Claude JSON parse failed' }, 500, request); }
  c.tip = {
    title_he: generated.tip_title_he || c.tip?.title_he || 'טיפ החודש',
    title_en: generated.tip_title_en || c.tip?.title_en || '',
    text_he: generated.tip_text_he || c.tip?.text_he || '',
    text_en: generated.tip_text_en || c.tip?.text_en || ''
  };
  await env.DB.prepare('UPDATE newsletter_issues SET content_json=? WHERE id=?').bind(JSON.stringify(c), id).run();
  return jsonRes({ ok: true }, 200, request);
}

function nlBuildEmailHtml(issue, issueUrl, unsubscribeUrl, subscriberName, lang = 'he') {
  const isEn = lang === 'en';
  const c = typeof issue.content_json === 'string'
    ? JSON.parse(issue.content_json || '{}')
    : (issue.content_json || {});
  const greeting = subscriberName
    ? `<p style="margin:0 0 16px;font-size:14px;color:#d0cdc8">${isEn ? 'Hello' : 'שלום'} ${escXml(subscriberName)},</p>`
    : '';
  const heroHtml = c.hero ? `
    <img src="${escXml(c.hero.photo_url)}" alt="${escXml(c.hero.title_he)}" width="560" style="width:100%;max-width:560px;height:auto;display:block;border-radius:8px;margin-bottom:16px">
    <h2 style="margin:0 0 8px;font-size:18px;color:#c8a96e;font-family:Georgia,serif">${escXml(c.hero.title_he)}</h2>
    <p style="margin:0 0 24px;font-size:14px;line-height:1.7;color:#d0cdc8">${escXml(isEn ? (c.hero.text_en || c.hero.text_he) : c.hero.text_he)}</p>` : '';
  const guideHtml = c.guide ? `
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px">
      <tr><td style="background:#1a1a1a;border-radius:8px;padding:14px 16px">
        <div style="font-size:10px;color:#c8a96e;letter-spacing:.1em;margin-bottom:6px;text-transform:uppercase">${isEn ? 'GUIDE OF THE MONTH' : 'מדריך החודש'}</div>
        <div style="font-size:14px;font-weight:700;color:#f0ede8;margin-bottom:6px">${escXml(isEn ? (c.guide.title_en || c.guide.title_he) : c.guide.title_he)}</div>
        <p style="margin:0;font-size:13px;color:#999;line-height:1.6">${escXml(isEn ? (c.guide.text_en || c.guide.text_he) : c.guide.text_he)}</p>
      </td></tr>
    </table>` : '';
  const tipHtml = c.tip ? `
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px">
      <tr><td style="background:#1f1a10;border:1px solid #4a3a1a;border-radius:8px;padding:14px 16px">
        <div style="font-size:13px;font-weight:700;color:#c8a96e;margin-bottom:6px">${escXml(isEn ? (c.tip.title_en || 'Tip of the Month') : (c.tip.title_he || 'טיפ החודש'))}</div>
        <p style="margin:0;font-size:13px;color:#d0cdc8;line-height:1.6">${escXml(isEn ? (c.tip.text_en || c.tip.text_he) : c.tip.text_he)}</p>
      </td></tr>
    </table>` : '';
  const dir = isEn ? 'ltr' : 'rtl';
  const textAlign = isEn ? 'left' : 'right';
  const issueTitle = isEn ? (issue.title_en || issue.title_he) : issue.title_he;
  const readMore = isEn ? 'Read the full issue →' : 'קרא את הגיליון המלא ←';
  const coffeeLabel = isEn ? '☕ Enjoy the newsletter? Buy me a coffee' : '☕ אהבת את הגיליון? קנה לי קפה';
  const receivedText = isEn
    ? `You received this email because you subscribed to <a href="https://amitphotos.com" style="color:#c8a96e;text-decoration:none">amitphotos.com</a>`
    : `קיבלת מייל זה כי נרשמת ל<a href="https://amitphotos.com" style="color:#c8a96e;text-decoration:none">amitphotos.com</a>`;
  return `<!DOCTYPE html>
<html lang="${isEn ? 'en' : 'he'}" dir="${dir}">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#0a0a0a;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a0a;padding:24px 0">
  <tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#111;border-radius:12px;overflow:hidden">
      <tr><td style="background:#0a0a0a;padding:24px 32px;text-align:center;border-bottom:1px solid #222">
        <div style="color:#c8a96e;font-size:20px;font-weight:700;letter-spacing:.2em;font-family:Georgia,serif">AMIT PHOTOS</div>
        <div style="color:#888;font-size:11px;margin-top:4px">${escXml(issueTitle)}</div>
      </td></tr>
      <tr><td style="padding:28px 32px;direction:${dir};text-align:${textAlign}">
        ${greeting}${heroHtml}${guideHtml}${tipHtml}
        <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px">
          <tr><td align="center">
            <a href="${escXml(issueUrl)}" style="display:inline-block;background:#c8a96e;color:#000;font-weight:700;font-size:14px;padding:12px 28px;border-radius:8px;text-decoration:none">${readMore}</a>
          </td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:16px 32px 8px;text-align:center">
        <a href="https://ko-fi.com/amitphotos" style="display:inline-block;background:#f5f0e8;color:#7c5c2e;font-size:13px;font-weight:700;padding:10px 22px;border-radius:8px;text-decoration:none">${coffeeLabel}</a>
      </td></tr>
      <tr><td style="padding:8px 32px 24px;text-align:center;border-top:1px solid #222;margin-top:8px">
        <p style="margin:8px 0 8px;color:#888;font-size:11px">${receivedText}</p>
        <a href="${escXml(unsubscribeUrl)}" style="color:#888;font-size:12px;text-decoration:underline">Unsubscribe / הסר אותי מהרשימה</a>
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;
}

async function handleAdminNlDelete(request, env, id) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'DELETE') return jsonRes({ error: 'method not allowed' }, 405, request);
  const issue = await env.DB.prepare('SELECT id FROM newsletter_issues WHERE id=?').bind(id).first();
  if (!issue) return jsonRes({ error: 'not found' }, 404, request);
  await env.DB.prepare('DELETE FROM newsletter_issues WHERE id=?').bind(id).run();
  return jsonRes({ ok: true }, 200, request);
}

async function handleAdminNlSendTest(request, env, id) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!env.RESEND_API_KEY) return jsonRes({ error: 'RESEND_API_KEY לא מוגדר' }, 500, request);
  const body = await request.json().catch(() => ({}));
  const email = (body.email || '').trim();
  if (!email) return jsonRes({ error: 'חסר כתובת מייל' }, 400, request);
  const issue = await env.DB.prepare('SELECT * FROM newsletter_issues WHERE id=?').bind(id).first();
  if (!issue) return jsonRes({ error: 'not found' }, 404, request);
  const origin = new URL(request.url).origin;
  const issueUrl = `${origin}/newsletter/${issue.slug}/`;
  const fromEmail = env.FROM_EMAIL || 'contact@amitphotos.com';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: fromEmail,
      to: email,
      subject: `[בדיקה] ${issue.title_he}`,
      html: nlBuildEmailHtml(issue, issueUrl, null, '')
    })
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    return jsonRes({ error: `שגיאת Resend: ${errBody.message || res.status}` }, 500, request);
  }
  return jsonRes({ ok: true }, 200, request);
}

async function handleAdminNlSend(request, env, id) {
  if (!await checkAuth(request, env)) return unauth(request);
  if (request.method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405, request);
  if (!env.RESEND_API_KEY) return jsonRes({ error: 'RESEND_API_KEY לא מוגדר' }, 500, request);

  const issue = await env.DB.prepare('SELECT * FROM newsletter_issues WHERE id=?').bind(id).first();
  if (!issue) return jsonRes({ error: 'not found' }, 404, request);
  if (issue.status !== 'published') return jsonRes({ error: 'יש לפרסם את הגיליון לפני שליחה' }, 400, request);

  await env.DB.prepare("ALTER TABLE subscribers ADD COLUMN lang TEXT DEFAULT 'he'").run().catch(() => {});
  // רק מי שהסכים במפורש לדיוור שיווקי
  const { results: subscribers } = await env.DB.prepare('SELECT id, email, name, lang FROM subscribers WHERE consent_marketing = 1').all();
  if (!subscribers.length) return jsonRes({ error: 'אין נרשמים ברשימה' }, 400, request);

  const origin = new URL(request.url).origin;
  const issueUrl = `${origin}/newsletter/${issue.slug}/`;
  const fromEmail = env.FROM_EMAIL || 'contact@amitphotos.com';

  const batch = subscribers.map(sub => {
    const lang = sub.lang || 'he';
    return {
      from: fromEmail,
      to: sub.email,
      subject: lang === 'en' ? (issue.title_en || issue.title_he) : issue.title_he,
      html: nlBuildEmailHtml(issue, issueUrl, `${origin}/api/unsubscribe?token=${sub.id}`, sub.name, lang)
    };
  });

  const res = await fetch('https://api.resend.com/emails/batch', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(batch)
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    return jsonRes({ error: `שגיאת Resend: ${errBody.message || res.status}` }, 500, request);
  }

  const data = await res.json().catch(() => ({}));
  const sent = Array.isArray(data.data) ? data.data.length : subscribers.length;
  return jsonRes({ ok: true, sent }, 200, request);
}
export { handleAdminNlSend };

// ===== FLOWER CURATION PILOT DECISIONS =====
// Pilot-scoped persistence: keep owner decisions in the existing settings table so
// this review flow does not require a production schema migration. If the workflow
// expands beyond the flower pilot, move this to a dedicated table.
const FLOWER_CURATION_DECISIONS_KEY = 'flower_curation_decisions_v1';
const FLOWER_CURATION_ALLOWED_DECISIONS = new Set([
  'KEEP',
  'KEEP_SECONDARY',
  'HIDE',
  'DELETE',
  'CHANGE_CATEGORY',
]);

async function handleAdminCurationDecisions(request, env) {
  if (!await checkAuth(request, env)) return unauth(request);

  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key=?')
      .bind(FLOWER_CURATION_DECISIONS_KEY).first();
    let decisions = {};
    if (row?.value) {
      try {
        const parsed = JSON.parse(row.value);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) decisions = parsed;
      } catch {}
    }
    return jsonRes({ decisions }, 200, request);
  }

  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const photoId = String(body.photo_id || '').trim();
    if (!photoId) return jsonRes({ error: 'photo_id required' }, 400, request);

    const decision = body.decision == null ? '' : String(body.decision).trim();
    if (decision && !FLOWER_CURATION_ALLOWED_DECISIONS.has(decision)) {
      return jsonRes({ error: 'invalid curation decision' }, 400, request);
    }
    const record = decision ? {
      decision,
      category: body.category == null ? '' : String(body.category).trim(),
      note: body.note == null ? '' : String(body.note).trim().slice(0, 500),
      updated_at: new Date().toISOString(),
    } : null;

    // A single SQLite upsert patches only this photo's key. Reading the whole
    // document then replacing it lost decisions when two Admin saves overlapped.
    // JSON Merge Patch removes the key for a null value (decision reset).
    const patch = JSON.stringify({ [photoId]: record });
    await env.DB.prepare(`
      INSERT INTO settings (key, value) VALUES (?, json_patch('{}', json(?)))
      ON CONFLICT(key) DO UPDATE SET value=json_patch(COALESCE(settings.value, '{}'), json(?))
    `).bind(FLOWER_CURATION_DECISIONS_KEY, patch, patch).run();
    await invalidatePublicPhotosCache(request);

    return jsonRes({ ok: true, decision: record }, 200, request);
  }

  return jsonRes({ error: 'method not allowed' }, 405, request);
}
export { handleAdminCurationDecisions, FLOWER_CURATION_ALLOWED_DECISIONS, orderPublicPhotosByCuration };

// ===== MAIN ROUTER =====
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // Keep one canonical homepage URL so GA, SEO, and shared links do not split
    // the same visit between `/` and `/index.html`. Normalize www in the same
    // hop and preserve campaign query parameters.
    if (url.hostname === 'www.amitphotos.com' || path === '/index.html') {
      const canonicalPath = path === '/index.html' ? '/' : path;
      return Response.redirect('https://amitphotos.com' + canonicalPath + url.search, 301);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    if (path === '/api/login')             return handleLogin(request, env);
    if (path === '/api/logout')            return handleLogout(request, env);
    if (path === '/api/forgot-password')   return handleForgotPassword(request, env);
    if (path === '/api/reset-password')    return handleResetPassword(request, env);
    if (path === '/api/subscribers')       return handleSubscribers(request, env);
    if (path === '/api/customers')         return handleCustomers(request, env);
    if (path === '/api/experience-preview-photos') return handleExperiencePreviewPublicPhotos(request, env);
    if (path === '/api/photos')            return handlePhotos(request, env);
    if (path === '/api/photo-alias' && request.method === 'GET') return handlePhotoAlias(request, env);
    if (path === '/api/quiz-photos')       return handleQuizPhotos(request, env);
    if (path === '/api/sale-photos')       return handleSalePhotos(request, env);
    if (path === '/api/sale/rotate' && request.method === 'POST') return handleSaleRotate(request, env);
    if (path === '/api/upload')            return handleUpload(request, env, ctx);
    if (path === '/api/repair-r2')         return handleRepairR2(request, env);
    if (path === '/api/track' && request.method === 'POST') return handleTrackEvent(request, env);
    if (path === '/api/pinterest/auth') return handlePinterestAuth(request, env);
    if (path === '/api/pinterest/callback') return handlePinterestCallback(request, env);
    if (path === '/api/pinterest/boards') return handlePinterestBoards(request, env);
    if (path === '/api/pinterest/status') return handlePinterestStatus(request, env);
    if (path === '/api/pinterest/post' && request.method === 'POST') return handlePinterestPost(request, env);
    if (path === '/api/pinterest/sync-all' && request.method === 'POST') return handlePinterestSyncAll(request, env);
    if (path === '/api/pinterest/sync-by-category' && request.method === 'POST') return handlePinterestSyncByCategory(request, env);
    if (path === '/api/pinterest/rename-boards' && request.method === 'POST') return handlePinterestRenameBoards(request, env);
    if (path === '/api/pinterest/update-links' && request.method === 'POST') return handlePinterestUpdateLinks(request, env);
    if (path === '/api/pinterest/sync-en' && request.method === 'POST') return handlePinterestSyncEn(request, env);
    if (path === '/api/admin/photo-analytics') return handleAdminPhotoAnalytics(request, env);
    if (path === '/api/admin/revenue-summary') return handleAdminRevenueSummary(request, env);
    if (path === '/api/admin/subscriber-summary') return handleAdminSubscriberSummary(request, env);
    if (path === '/api/admin/curation-decisions') return handleAdminCurationDecisions(request, env);
    if (path === '/api/fill-titles')       return handleFillTitles(request, env);
    if (path === '/api/generate-alt')      return handleGenerateAlt(request, env);
    if (path === '/api/trigger-workflow')  return handleTriggerWorkflow(request, env);
    if (path === '/api/breakdown' && request.method === 'POST') return handleBreakdown(request, env);
    if (path === '/api/reels')             return handleReels(request, env);
    if (path.startsWith('/api/reels/file/')) return handleReelsFile(request, env, path.slice('/api/reels/file/'.length));
    if (path.startsWith('/video/'))        return handleVideoFile(request, env, path.slice('/video/'.length));
    if (path === '/api/admin/social-activity') return handleAdminSocialActivity(request, env);
    if (path === '/api/admin/videos')      return handleAdminVideos(request, env);
    if (path === '/api/admin/promo-automation') return handleAdminPromoAutomation(request, env);
    if (path === '/api/newsletter')        return handleNewsletter(request, env);
    if (path === '/api/unsubscribe')       return handleUnsubscribe(request, env);
    if (path === '/api/reply')             return handleReply(request, env);
    if (path === '/api/admin/paypal/sandbox-status') {
      if (!await checkAuth(request, env)) return unauth(request);
      return handlePayPalSandboxStatus(request, env);
    }
    if (path === '/api/admin/paypal/create-order') {
      if (!await checkAuth(request, env)) return unauth(request);
      return handlePayPalCreateOrder(request, env, { allowWhenPaymentsDisabled: true, includeApproveUrl: true });
    }
    if (path === '/api/admin/paypal/capture-order') {
      if (!await checkAuth(request, env)) return unauth(request);
      return handlePayPalCaptureOrder(request, env, { allowWhenPaymentsDisabled: true });
    }
    if (path === '/api/admin/paypal/cleanup') {
      if (!await checkAuth(request, env)) return unauth(request);
      return handlePayPalSandboxCleanup(request, env);
    }
    if (path === '/api/paypal/webhook') return handlePayPalWebhook(request, env);
    if (path === '/api/paypal/approved') return handlePayPalCheckoutReturn(request, true);
    if (path === '/api/paypal/cancelled') return handlePayPalCheckoutReturn(request, false);
    if (path === '/api/paypal/create-order') return handlePayPalCreateOrder(request, env);
    if (path === '/api/paypal/capture-order') return handlePayPalCaptureOrder(request, env);
    if (path === '/api/verify-payment') return jsonRes({ error: 'LEGACY_PAYMENT_ENDPOINT_REMOVED' }, 410, request);
    if (path === '/api/payments-status') return handlePaymentsStatus(request, env);
    if (path === '/api/admin/purchases')   return handleAdminPurchases(request, env);
    if (path === '/api/admin/create-token' && request.method === 'POST') return handleAdminCreateToken(request, env);
    if (path === '/api/new-badge-settings') return handleNewBadgeSettings(request, env);
    if (path === '/api/admin/prices') return handleAdminPrices(request, env);
    if (path === '/api/admin/photo-price' && request.method === 'POST') return handleAdminPhotoPrice(request, env);
    if (path === '/api/photos/reorder' && request.method === 'POST') return handlePhotosReorder(request, env);
    if (path === '/api/admin/photo-of-week/suggest' && request.method === 'POST') return handlePhotoOfWeekSuggest(request, env);
    if (path === '/api/admin/photo-of-week/set' && request.method === 'POST') return handlePhotoOfWeekSet(request, env);
    if (path === '/api/admin/photo-of-week/clear' && request.method === 'POST') return handlePhotoOfWeekClear(request, env);
    if (path === '/api/admin/photo-of-week/caption' && request.method === 'POST') return handlePhotoOfWeekCaption(request, env);
    if (path === '/api/admin/toggle-photo-new' && request.method === 'POST') return handleTogglePhotoNew(request, env);
    if (path === '/api/admin/featured') return handleAdminFeatured(request, env);
    if (path === '/api/admin/upload-story' && request.method === 'POST') return handleUploadStory(request, env);
    if (path === '/api/admin/learn-slide') return handleLearnSlideUpload(request, env);
    if (path.startsWith('/api/admin/replace-photo/') && request.method === 'POST') return handleAdminReplacePhoto(request, env, path.slice('/api/admin/replace-photo/'.length));
    if (path === '/api/admin/photo-dimensions' && request.method === 'POST') return handleAdminPhotoDimensions(request, env);
    if (path.startsWith('/api/photos/') && path.endsWith('/generate-description-en') && request.method === 'POST')
      return handlePhotoGenerateDescriptionEn(request, env, path.slice('/api/photos/'.length).replace('/generate-description-en', ''));
    if (path === '/free-guide' || path === '/free-guide/') return handleFreeGuide(request, env);
    if (path === '/prices') return handlePricesPage(request, env);
    if (path === '/api/admin/migrate-amount' && request.method === 'POST') {
      if (!await checkAuth(request, env)) return unauth(request);
      await env.DB.prepare('ALTER TABLE download_tokens ADD COLUMN amount REAL DEFAULT 0').run().catch(() => {});
      return jsonRes({ ok: true }, 200, request);
    }
    if (path === '/api/admin/migrate-photo-dimensions' && request.method === 'POST') {
      if (!await checkAuth(request, env)) return unauth(request);
      await env.DB.prepare('ALTER TABLE photos ADD COLUMN width INTEGER').run().catch(() => {});
      await env.DB.prepare('ALTER TABLE photos ADD COLUMN height INTEGER').run().catch(() => {});
      return jsonRes({ ok: true }, 200, request);
    }
    if (path === '/api/admin/photos/import' && request.method === 'POST') {
      if (!await checkAuth(request, env)) return unauth(request);
      // מייבא תמונה עם ID מוגדר (Drive ID) — לאוטומציה מ-Drive
      const body = await request.json().catch(() => ({}));
      const { id, title, category, description, url, thumbnail, r2_key, filename, width, height, added_at } = body;
      if (!id || !url) return jsonRes({ error: 'id ו-url חובה' }, 400, request);
      // בדוק אם כבר קיים
      const existing = await env.DB.prepare('SELECT id FROM photos WHERE id=?').bind(id).first();
      if (existing) return jsonRes({ ok: true, skipped: true, id }, 200, request);
      await env.DB.prepare(
        `INSERT INTO photos (id, title, category, description, filename, r2_key, url, thumbnail, width, height, added_at, published, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      ).bind(
        id, title||'', category||'', description||'',
        filename||'', r2_key||'', url, thumbnail||url,
        width||0, height||0,
        added_at||'', new Date().toISOString()
      ).run();
      return jsonRes({ ok: true, id }, 200, request);
    }

    if (path === '/api/admin/photos/sync-thumbnails' && request.method === 'POST') {
      if (!await checkAuth(request, env)) return unauth(request);
      // Sync thumbnail/url from request body (photos.json content) to DB
      const body = await request.json().catch(() => ({}));
      const photos = Array.isArray(body.photos) ? body.photos : [];
      if (!photos.length) return jsonRes({ error: 'no photos' }, 400, request);
      let updated = 0;
      const stmts = photos.map(p =>
        env.DB.prepare("UPDATE photos SET thumbnail=?, url=? WHERE id=? AND (thumbnail != ? OR thumbnail LIKE '%lh3.googleusercontent%')")
          .bind(p.thumbnail, p.url, p.id, p.thumbnail)
      );
      // Batch in groups of 100
      for (let i = 0; i < stmts.length; i += 100) {
        const batch = stmts.slice(i, i + 100);
        const results = await env.DB.batch(batch);
        updated += results.reduce((s, r) => s + (r.meta?.changes || 0), 0);
      }
      return jsonRes({ ok: true, updated }, 200, request);
    }
    if (path === '/api/admin/photos/translate-titles' && request.method === 'POST') {
      if (!await checkAuth(request, env)) return unauth(request);
      // Add title_en column if missing
      await env.DB.prepare("ALTER TABLE photos ADD COLUMN title_en TEXT DEFAULT ''").run().catch(() => {});
      // Get batch of untranslated photos
      const { limit: bLimit } = await request.json().catch(() => ({}));
      const batchSize = Math.min(parseInt(bLimit) || 30, 50);
      const { results: batch } = await env.DB.prepare(
        "SELECT id, title, description, category FROM photos WHERE (title_en IS NULL OR title_en = '') AND published = 1 ORDER BY created_at DESC LIMIT ?"
      ).bind(batchSize).all();
      const { results: totalRow } = await env.DB.prepare(
        "SELECT COUNT(*) as cnt FROM photos WHERE (title_en IS NULL OR title_en = '') AND published = 1"
      ).all();
      const remaining = totalRow[0]?.cnt || 0;
      if (!batch.length) return jsonRes({ ok: true, done: 0, remaining: 0 }, 200, request);
      // Translate concurrently
      const results = await Promise.allSettled(batch.map(async p => {
        const en = await translateTitleEn(p.title, p.description, p.category, env);
        if (en) await env.DB.prepare("UPDATE photos SET title_en=? WHERE id=?").bind(en, p.id).run();
        return { id: p.id, title_en: en };
      }));
      const done = results.filter(r => r.status === 'fulfilled' && r.value?.title_en).length;
      return jsonRes({ ok: true, done, remaining: remaining - done }, 200, request);
    }
    if (path === '/api/admin/migrate-analyses' && request.method === 'POST') return handleMigrateAnalyses(request, env);
    if (path === '/api/analyses' && request.method === 'GET')                    return handleAnalysesList(request, env);
    if (path === '/api/analyses/dedup' && request.method === 'POST')             return handleAnalysesDedup(request, env);
    if (path === '/api/analyses/publish-all' && request.method === 'POST')       return handleAnalysesPublishAll(request, env);
    if (path === '/api/analyses/generate' && request.method === 'POST')          return handleAnalysesGenerate(request, env);
    if (path === '/api/analyses/save' && request.method === 'POST')              return handleAnalysesSave(request, env);
    if (path === '/api/analyses/verify' && request.method === 'POST')            return handleAnalysesVerify(request, env);
    if (path === '/api/analyses/revise' && request.method === 'POST')            return handleAnalysesRevise(request, env);
    if (path === '/api/analyses/check-marks' && request.method === 'POST')       return handleAnalysesCheckMarks(request, env);
    if (path === '/api/analyses/candidates' && request.method === 'POST')        return handleAnalysesCandidates(request, env);
    if (path.startsWith('/api/analyses/') && path.endsWith('/generate-en') && request.method === 'POST')
      return handleAnalysesGenerateEn(request, env, path.slice('/api/analyses/'.length).replace('/generate-en',''));
    if (path.startsWith('/api/analyses/') && request.method === 'GET')           return handleAnalysesGet(request, env, path.slice('/api/analyses/'.length));
    if (path.startsWith('/api/analyses/') && request.method === 'PUT')           return handleAnalysesUpdate(request, env, path.slice('/api/analyses/'.length));
    if (path.startsWith('/api/analyses/') && request.method === 'DELETE')        return handleAnalysesDelete(request, env, path.slice('/api/analyses/'.length));
    // Locations public API
    if (path === '/api/locations' && request.method === 'GET')          return handleLocationsList(request, env);
    if (path === '/api/locations/suggest' && request.method === 'POST') return handleLocationsSuggest(request, env);
    if (path.startsWith('/api/locations/') && request.method === 'GET') return handleLocationsGet(request, env, path.slice('/api/locations/'.length));
    // Locations admin API
    if (path === '/api/admin/locations' && request.method === 'GET')    return handleAdminLocationsList(request, env);
    if (path === '/api/admin/locations' && request.method === 'POST')   return handleAdminLocationsCreate(request, env);
    if (path.startsWith('/api/admin/locations/') && request.method === 'GET')
      return handleAdminLocationsGet(request, env, path.slice('/api/admin/locations/'.length).split('/')[0]);
    if (path.startsWith('/api/admin/locations/') && request.method === 'PUT') {
      const slug = path.slice('/api/admin/locations/'.length).split('/')[0];
      return handleAdminLocationsUpdate(request, env, slug);
    }
    if (path.startsWith('/api/admin/locations/') && request.method === 'POST') {
      const afterPrefix = path.slice('/api/admin/locations/'.length);
      const parts = afterPrefix.split('/');
      const locSlug = parts[0];
      if (parts[1] === 'generate-en') return handleAdminLocationsGenerateEn(request, env, locSlug);
      if (parts[1] === 'enrich') return handleAdminLocationsEnrich(request, env, locSlug);
      if (parts[1] === 'photos') {
        if (parts[2] === 'reorder') return handleAdminLocationPhotosReorder(request, env, locSlug);
        if (parts[2] && parts[3] === 'add-to-gallery') return handleAdminLocationPhotoAddToGallery(request, env, locSlug, parts[2]);
        if (parts[2] && parts[3] === 'forsale') {
          if (!await checkAuth(request, env)) return unauth(request);
          const { for_sale } = await request.json().catch(() => ({}));
          await env.DB.prepare('UPDATE location_photos SET for_sale = ? WHERE id = ? AND location_id = ?')
            .bind(for_sale ? 1 : 0, parts[2], locSlug).run();
          return jsonRes({ ok: true }, 200, request);
        }
        return handleAdminLocationPhotosAdd(request, env, locSlug);
      }
      return jsonRes({ error: 'לא נמצא' }, 404, request);
    }
    if (path.startsWith('/api/admin/locations/') && request.method === 'DELETE') {
      const afterPrefix = path.slice('/api/admin/locations/'.length);
      const parts = afterPrefix.split('/');
      if (parts[1] === 'photos' && parts[2]) {
        return handleAdminLocationPhotosDelete(request, env, parts[0], parts[2]);
      }
      return handleAdminLocationsDelete(request, env, parts[0]);
    }
    if (path.startsWith('/api/download/')) return handleDownload(request, env, path.slice('/api/download/'.length));
    if (path === '/api/print/catalog')        return handlePrintCatalog(request, env);
    if (path === '/api/print/quote')          return handlePrintQuote(request, env);
    if (path === '/api/print/upload-crop')    return handlePrintUploadCrop(request, env);
    if (path === '/api/print/order-complete') return jsonRes({ error: 'LEGACY_PAYMENT_ENDPOINT_REMOVED' }, 410, request);
    if (path === '/api/print/cancel')         return handlePrintCancel(request, env);
    if (path === '/api/print/webhook')        return handlePrintWebhook(request, env);
    if (path === '/api/print/refresh-status') return handlePrintRefreshStatus(request, env);
    if (path === '/api/print/orders')         return handlePrintOrders(request, env);
    if (path === '/api/admin/redbubble-export/meta')     return handleRedbubbleExportMeta(request, env);
    if (path === '/api/admin/redbubble-export/download') return handleRedbubbleExportDownload(request, env);
    if (path === '/api/admin/redbubble-product-scrape')  return handleRedbubbleProductScrape(request, env);
    if (path === '/api/admin/redbubble-products-list')   return handleRedbubbleProductsList(request, env);
    if (path === '/api/admin/zazzle-products-list')       return handleZazzleProductsList(request, env);
    if (path === '/api/proxy-image')          return handleImageProxy(request, env);
    if (path === '/api/analytics')         return handleAnalytics(request, env);
    if (path.startsWith('/photos/'))       return servePhoto(path.slice('/photos/'.length), env, request);
    if (path.startsWith('/photo/'))        return servePhotoPageCached(request, env, ctx, path);
    if (path.startsWith('/category/'))     { trackPageView(env, request, 'category'); return handleCategoryPage(decodeURIComponent(path.slice('/category/'.length)), env); }
    // Newsletter public routes
    if (path === '/newsletter' || path === '/newsletter/') return handleNlList(env);
    if (path.startsWith('/newsletter/') && path.length > '/newsletter/'.length) {
      const slug = path.slice('/newsletter/'.length).replace(/\/$/, '');
      return handleNlIssue(env, slug, false);
    }

    // Newsletter admin pages
    if (path === '/admin/newsletter' || path === '/admin/newsletter/') return handleAdminNlList(request, env);
    if (path.match(/^\/admin\/newsletter\/[^/]+\/preview\/?$/)) {
      const id = path.slice('/admin/newsletter/'.length).replace(/\/preview\/?$/, '');
      if (!await checkAuth(request, env)) return new Response('Unauthorized', { status: 401 });
      const issue = await env.DB.prepare('SELECT * FROM newsletter_issues WHERE id=?').bind(id).first();
      return issue ? handleNlIssue(env, issue.slug, true) : new Response('Not found', { status: 404 });
    }
    if (path.match(/^\/admin\/newsletter\/[^/]+\/?$/)) {
      const id = path.slice('/admin/newsletter/'.length).replace(/\/$/, '');
      return handleAdminNlEditor(request, env, id);
    }

    // Newsletter API routes
    if (path === '/api/admin/newsletter/generate' && request.method === 'POST') return handleAdminNlGenerate(request, env);
    if (path.match(/^\/api\/admin\/newsletter\/[^/]+$/) && request.method === 'GET') {
      if (!await checkAuth(request, env)) return unauth(request);
      const id = path.slice('/api/admin/newsletter/'.length);
      const issue = await env.DB.prepare('SELECT * FROM newsletter_issues WHERE id=? OR slug=?').bind(id, id).first();
      return issue ? jsonRes(issue, 200, request) : jsonRes({ error: 'not found' }, 404, request);
    }
    if (path.match(/^\/api\/admin\/newsletter\/[^/]+$/) && request.method === 'PATCH') {
      const id = path.slice('/api/admin/newsletter/'.length);
      return handleAdminNlUpdate(request, env, id);
    }
    if (path.match(/^\/api\/admin\/newsletter\/[^/]+\/publish$/) && request.method === 'POST') {
      const id = path.slice('/api/admin/newsletter/'.length).replace(/\/publish$/, '');
      return handleAdminNlPublish(request, env, id);
    }
    if (path.match(/^\/api\/admin\/newsletter\/[^/]+\/send$/) && request.method === 'POST') {
      const id = path.slice('/api/admin/newsletter/'.length).replace(/\/send$/, '');
      return handleAdminNlSend(request, env, id);
    }
    if (path.match(/^\/api\/admin\/newsletter\/[^/]+\/send-test$/) && request.method === 'POST') {
      const id = path.slice('/api/admin/newsletter/'.length).replace(/\/send-test$/, '');
      return handleAdminNlSendTest(request, env, id);
    }
    if (path.match(/^\/api\/admin\/newsletter\/[^/]+\/swap-photo$/) && request.method === 'POST') {
      const id = path.slice('/api/admin/newsletter/'.length).replace(/\/swap-photo$/, '');
      return handleAdminNlSwapPhoto(request, env, id);
    }
    if (path.match(/^\/api\/admin\/newsletter\/[^/]+\/regen-tip$/) && request.method === 'POST') {
      const id = path.slice('/api/admin/newsletter/'.length).replace(/\/regen-tip$/, '');
      return handleAdminNlRegenTip(request, env, id);
    }
    if (path.match(/^\/api\/admin\/newsletter\/[^/]+$/) && request.method === 'DELETE') {
      const id = path.slice('/api/admin/newsletter/'.length);
      return handleAdminNlDelete(request, env, id);
    }

    if (path.startsWith('/learn/') && path.length > '/learn/'.length)  { trackPageView(env, request, 'learn_detail'); return handleLearnAnalysis(env, decodeURIComponent(path.slice('/learn/'.length))); }
    if (path === '/learn' || path === '/learn/')   { trackPageView(env, request, 'learn'); return handleLearnIndex(env, request); }
    if (path === '/sitemap.xml')           return handleSitemap(request, env);
    if (path === '/robots.txt')            return handleRobots(request);

    // admin.html — cache-bust redirect: אם אין ?_v= נפנה לגרסה עם timestamp
    if (path === '/admin.html') {
      const adminUrl = new URL(request.url);
      if (!adminUrl.searchParams.has('_v')) {
        adminUrl.searchParams.set('_v', ADMIN_VERSION);
        return Response.redirect(adminUrl.toString(), 302);
      }
    }

    // URL נקי: /locations/{slug}/ → SSR
    const locSlugMatch = path.match(/^\/locations\/([^\/]+)\/?$/);
    if (locSlugMatch && locSlugMatch[1] !== 'spot') {
      trackPageView(env, request, 'location');
      return handleLocationSpotPage(request, env, locSlugMatch[1]);
    }

    // URL ישן: /locations/spot/?slug=... → redirect 301 ל-URL נקי
    if ((path === '/locations/spot/' || path === '/locations/spot/index.html')) {
      const oldSlug = new URL(request.url).searchParams.get('slug') || new URL(request.url).searchParams.get('id');
      if (oldSlug) {
        return Response.redirect(`https://amitphotos.com/locations/${encodeURIComponent(oldSlug)}/`, 301);
      }
    }

    // Static assets — track page views for HTML pages
    const res = await env.ASSETS.fetch(request);
    if (request.method === 'GET' && !path.startsWith('/api/') && (path === '/' || path.endsWith('.html') || path === '')) {
      // Map known static paths to page names
      const staticPage = path === '/' || path === '' ? 'home'
        : path.startsWith('/camera/') ? 'camera'
        : path.startsWith('/games/') || path.startsWith('/quiz/') || path.startsWith('/puzzle/') ? 'games'
        : path.startsWith('/sale/') ? 'sale'
        : path.startsWith('/locations/') ? 'locations'
        : 'other';
      trackPageView(env, request, staticPage);
    }

    // קבצים שמשתנים בכל deploy — תמיד לאמת עם השרת
    const ext = path.includes('.') ? path.split('.').pop().toLowerCase() : '';
    const isHtml = ext === 'html' || ext === '' || path === '/'; // נתיבים ללא סיומת = HTML
    const isDynamic = isHtml || ['js', 'css', 'json'].includes(ext);
    if (isDynamic) {
      const newRes = new Response(res.body, res);
      newRes.headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      newRes.headers.set('CDN-Cache-Control', 'no-store');
      newRes.headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
      return newRes;
    }

    return res;
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runPinterestCronSync(env));
    ctx.waitUntil(runNewsletterCron(env));
    ctx.waitUntil(runWelcomeSequenceCron(env));
  },
};

// ── רצף Welcome למנויי ניוזלטר חדשים ─────────────────────────────────────────
// מייל 1 (PDF) נשלח מיידית ב-handleSubscribers. הרצף כאן ממשיך:
// שלב 2 — יומיים אחרי הרשמה: 3 מדריכים מובילים
// שלב 3 — 5 ימים אחרי הרשמה: היכרות + הזמנה לעקוב ברשתות
const WELCOME_LAUNCH_DATE = '2026-07-03'; // מנויים שנרשמו לפני — לא נכנסים לרצף

function welcomeEmailShell(inner, unsubToken, en) {
  return `<div dir="${en ? 'ltr' : 'rtl'}" style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:2rem;background:#111;color:#f0ede8">
    <h2 style="color:#c8a96e;margin-bottom:1rem">AMIT PHOTOS</h2>
    ${inner}
    <hr style="border-color:#333;margin-top:2rem">
    <p style="color:#888;font-size:.8rem">${en ? 'Unsubscribe' : 'לביטול הרשמה'}: <a href="https://amitphotos.com/api/unsubscribe?token=${unsubToken}" style="color:#888">${en ? 'click here' : 'לחץ כאן'}</a></p>
  </div>`;
}

function welcomeEmail2(sub, en) {
  const guides = [
    { url: 'https://amitphotos.com/camera/exposure/', he: 'משולש החשיפה — ISO, צמצם ותריס', en: 'The Exposure Triangle — ISO, Aperture & Shutter' },
    { url: 'https://amitphotos.com/camera/composition/', he: 'קומפוזיציה — לגרום לעין להישאר בתמונה', en: 'Composition — Making the Eye Stay in the Frame' },
    { url: 'https://amitphotos.com/camera/night/', he: 'צילום לילה — מסלולי אור וחשיפה ארוכה', en: 'Night Photography — Light Trails & Long Exposure' },
  ];
  const items = guides.map(g =>
    `<li style="margin-bottom:.8rem"><a href="${g.url}" style="color:#c8a96e;text-decoration:none;font-weight:700">${en ? g.en : g.he}</a></li>`
  ).join('');
  // sub.name מגיע מ-subscribers.name — נשלט ע"י הנרשם דרך /api/subscribers הציבורי, חייב escXml()
  const safeName = sub.name ? escXml(sub.name) : '';
  const inner = en
    ? `<h3>Did the 50 tips help? Here's the next level</h3>
       <p style="color:#ccc">Hi${safeName ? ' ' + safeName : ''}, these are the 3 most-loved interactive guides on the site — each one takes ~5 minutes and includes a hands-on simulator:</p>
       <ul style="color:#ccc;line-height:1.7;padding-${en ? 'left' : 'right'}:1.2rem">${items}</ul>
       <p style="color:#aaa;font-size:.9rem">Got a photography question? Just reply to this email — I read everything.</p>`
    : `<h3>ה-50 טיפים עזרו? הנה השלב הבא</h3>
       <p style="color:#ccc">היי${safeName ? ' ' + safeName : ''}, אלה 3 המדריכים האינטראקטיביים הכי אהובים באתר — כל אחד לוקח בערך 5 דקות וכולל סימולטור לתרגול:</p>
       <ul style="color:#ccc;line-height:1.7;padding-right:1.2rem">${items}</ul>
       <p style="color:#aaa;font-size:.9rem">יש לך שאלה על צילום? פשוט השב למייל הזה — אני קורא הכל.</p>`;
  return {
    subject: en ? '3 guides that will level up your photography 📷' : '3 מדריכים שיקפיצו לך את הצילום 📷',
    html: welcomeEmailShell(inner, sub.id, en),
  };
}

// salesOpen = paymentsEnabled(env): while sales are closed the email must not offer prints.
function welcomeEmail3(sub, en, salesOpen = false) {
  const gallery = '<a href="https://amitphotos.com" style="color:#c8a96e">';
  const printNote = en
    ? (salesOpen
      ? `And if a photo ever catches your eye — every piece in the ${gallery}gallery</a> is available as a print, shipped from a local printer near you.`
      : `Prints and personal-use files are coming soon. If a photo in the ${gallery}gallery</a> catches your eye, you'll hear about it here first.`)
    : (salesOpen
      ? `ואם תמונה תופסת לך את העין — כל תמונה ב${gallery}גלריה</a> זמינה כהדפס איכותי עם משלוח.`
      : `הדפסים וקבצים לשימוש אישי ייפתחו בקרוב. אם תמונה ב${gallery}גלריה</a> תופסת לך את העין, כאן תשמע על זה ראשון.`);
  const socials = `<div style="text-align:center;margin:1.2rem 0">
    <a href="https://www.instagram.com/amite" style="color:#c8a96e;text-decoration:none;margin:0 .6rem;font-weight:700">Instagram</a> ·
    <a href="https://www.threads.com/@amite" style="color:#c8a96e;text-decoration:none;margin:0 .6rem;font-weight:700">Threads</a> ·
    <a href="https://www.pinterest.com/amitphotos" style="color:#c8a96e;text-decoration:none;margin:0 .6rem;font-weight:700">Pinterest</a>
  </div>`;
  // sub.name מגיע מ-subscribers.name — נשלט ע"י הנרשם דרך /api/subscribers הציבורי, חייב escXml()
  const safeName = sub.name ? escXml(sub.name) : '';
  const inner = en
    ? `<h3>Behind the lens 👋</h3>
       <p style="color:#ccc">Hi${safeName ? ' ' + safeName : ''}, I'm Amit — an Israeli photographer. Everything on the site, from Tanzania to night skies, was shot on real trips with a lot of patience (and a lot of deleted frames).</p>
       <p style="color:#ccc">Between newsletters, I share new photos, locations and behind-the-scenes on social — that's where things happen first:</p>
       ${socials}
       <p style="color:#aaa;font-size:.9rem">${printNote}</p>`
    : `<h3>מאחורי העדשה 👋</h3>
       <p style="color:#ccc">היי${safeName ? ' ' + safeName : ''}, אני עמית — צלם ישראלי. כל מה שבאתר, מטנזניה ועד שמי הלילה, צולם בטיולים אמיתיים עם המון סבלנות (והמון פריימים שנמחקו).</p>
       <p style="color:#ccc">בין ניוזלטר לניוזלטר אני משתף תמונות חדשות, מקומות לצילום ומאחורי הקלעים ברשתות — שם הדברים קורים קודם:</p>
       ${socials}
       <p style="color:#aaa;font-size:.9rem">${printNote}</p>`;
  return {
    subject: en ? 'Behind the lens — let\'s stay in touch 👋' : 'מאחורי העדשה — בוא נישאר בקשר 👋',
    html: welcomeEmailShell(inner, sub.id, en),
  };
}

async function runWelcomeSequenceCron(env) {
  if (!env.RESEND_API_KEY) return;
  try {
    await env.DB.prepare("ALTER TABLE subscribers ADD COLUMN welcome_stage INTEGER DEFAULT 0").run().catch(() => {});
    // רק מי שהסכים במפורש לדיוור שיווקי — מיילים 2/3 הם המשך רצף שיווקי-קידומי, לא מסירה
    // חד-פעמית של המדריך (מייל 1, שנשלח מ-handleSubscribers ונחשב transactional)
    const { results } = await env.DB.prepare(
      `SELECT id, email, name, lang, created_at, COALESCE(welcome_stage, 0) AS ws
       FROM subscribers
       WHERE created_at >= ? AND COALESCE(welcome_stage, 0) < 3 AND consent_marketing = 1
       LIMIT 50`
    ).bind(WELCOME_LAUNCH_DATE).all();

    const fromEmail = env.FROM_EMAIL || 'Amit Photos <contact@amitphotos.com>';
    const now = Date.now();

    for (const sub of results || []) {
      const ageDays = (now - Date.parse(sub.created_at)) / 86400000;
      if (Number.isNaN(ageDays)) continue;
      let nextStage = null;
      if (sub.ws < 2 && ageDays >= 2) nextStage = 2;
      else if (sub.ws === 2 && ageDays >= 5) nextStage = 3;
      if (!nextStage) continue;

      const en = sub.lang === 'en';
      const { subject, html } = nextStage === 2 ? welcomeEmail2(sub, en) : welcomeEmail3(sub, en, paymentsEnabled(env));
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: fromEmail, to: sub.email, subject, html }),
      }).catch(() => null);
      if (res && res.ok) {
        await env.DB.prepare('UPDATE subscribers SET welcome_stage=? WHERE id=?').bind(nextStage, sub.id).run();
      }
      await new Promise(r => setTimeout(r, 400));
    }
  } catch (e) {
    console.error('[welcome cron] error:', e.message);
  }
}
export { runWelcomeSequenceCron, welcomeEmail3, pinterestDescriptionEn, autoPostPhotoToPinterest, handlePinterestSyncEn };

// English pin text: the photo's own English description when it has one, and a print offer
// only while sales are open (Pinterest pins outlive the moment they were posted).
function pinterestDescriptionEn(photo, englishCategory, salesOpen) {
  const own = String(photo.description_en || '').trim().split(/\n\n+/).filter(Boolean);
  // description_en sometimes starts with a short heading line ("Street Art in London"): skip it.
  const body = own.length > 1 && own[0].length < 60 ? own.slice(1).join(' ') : own.join(' ');
  const lead = body ? body.slice(0, 300) : `Fine art photography by Israeli photographer Amit Erez.\n${englishCategory}.`;
  const offer = salesOpen ? 'Available as high-quality prints at amitphotos.com.' : 'More at amitphotos.com.';
  return `${lead}\n${offer}\n#photography #fineartphotography #israeliphotographer #amiterezphotography`;
}

async function runPinterestCronSync(env) {
  try {
    const token = await getPinterestToken(env);
    if (!token) return;

    // סבב עברית — 1 לכל קטגוריה
    const { results: heResults } = await env.DB.prepare(`
      SELECT * FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY category ORDER BY created_at DESC) as rn
        FROM photos
        WHERE (pinterest_pin_id IS NULL OR pinterest_pin_id='') AND published=1 AND r2_key IS NOT NULL AND r2_key != ''
      ) WHERE rn <= 1
    `).all();

    for (const photo of heResults) {
      try {
        const boardId = await findOrCreateBoard(photo.category, env, token);
        if (!boardId) continue;
        const pinRes = await fetch('https://api.pinterest.com/v5/pins', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            link: pinterestCampaignLink(photo.id),
            title: photo.title || '',
            description: (photo.description || '') + '\n\nעמית ארז צילום | amitphotos.com',
            board_id: boardId,
            media_source: { source_type: 'image_url', url: toAbsolutePhotoUrl(photo.url) },
          }),
        });
        const pinData = await pinRes.json();
        if (pinData.id) await env.DB.prepare(`UPDATE photos SET pinterest_pin_id=? WHERE id=?`).bind(pinData.id, photo.id).run();
      } catch { /* silent */ }
      await new Promise(r => setTimeout(r, 600));
    }

    // הפסקה בין עברית לאנגלית
    await new Promise(r => setTimeout(r, 3000));

    // סבב אנגלית — 3 תמונות
    const { results: enResults } = await env.DB.prepare(
      `SELECT * FROM photos WHERE (pinterest_pin_id_en IS NULL OR pinterest_pin_id_en='') AND published=1 AND r2_key IS NOT NULL AND r2_key != '' ORDER BY created_at DESC LIMIT 3`
    ).all();

    for (const photo of enResults) {
      try {
        const [boardIdEn, titleEn] = await Promise.all([
          findOrCreateBoardEn(photo.category, env, token),
          translateTitleEn(photo.title, photo.description, photo.category, env),
        ]);
        if (!boardIdEn) continue;
        const englishCategory = HE_TO_EN_CATEGORY[photo.category] || photo.category;
        const pinRes = await fetch('https://api.pinterest.com/v5/pins', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            link: pinterestCampaignLink(photo.id),
            title: titleEn || `${englishCategory} | Amit Erez`,
            description: pinterestDescriptionEn(photo, englishCategory, paymentsEnabled(env)),
            board_id: boardIdEn,
            media_source: { source_type: 'image_url', url: toAbsolutePhotoUrl(photo.url) },
          }),
        });
        const pinData = await pinRes.json();
        if (pinData.id) await env.DB.prepare(`UPDATE photos SET pinterest_pin_id_en=? WHERE id=?`).bind(pinData.id, photo.id).run();
      } catch { /* silent */ }
      await new Promise(r => setTimeout(r, 600));
    }
  } catch { /* silent */ }
}
