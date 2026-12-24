// Shared navigation — injected into all sub-pages
(function () {
  const isHome = window.location.pathname === '/' || window.location.pathname === '/index.html';

  // Sub-pages share the same privacy-safe UX measurement as the homepage.
  if (!window.trackUxEvent && !document.querySelector('script[data-site-analytics]')) {
    const analyticsScript = document.createElement('script');
    analyticsScript.src = '/assets/js/analytics.js?v=e69201d3';
    analyticsScript.defer = true;
    analyticsScript.dataset.siteAnalytics = '';
    document.head.appendChild(analyticsScript);
  }

  // The sales switch (sales-mode.css) hides the nav's sale/purchase items while sales are
  // closed. Static pages link it in <head>; a page without it (e.g. one rendered by the Worker) gets it here.
  if (!document.querySelector('link[href*="sales-mode.css"]')) {
    const salesMode = document.createElement('link');
    salesMode.rel = 'stylesheet';
    salesMode.href = '/assets/css/sales-mode.css?v=810c59f4';
    document.head.appendChild(salesMode);
  }

  // ── Wrap existing page content in <main> (a11y landmark) ─────────────────────
  // חייב לרוץ לפני הזרקת ה-nav/footer/strip כדי שהם יישארו מחוץ ל-main
  (function wrapMain() {
    const existing = Array.from(document.body.children);
    const main = document.createElement('main');
    main.id = 'page-main';
    existing.forEach(function (el) { main.appendChild(el); });
    document.body.appendChild(main);
  })();

  // ── Nav translations (standalone, no dependency on i18n.js) ──────────────────
  const NAV_T = {
    he: {
      logoName: 'עמית ארז',
      logoTagline: ' | עולם של צבעים מבעד לעדשה',
      gallery: 'גלריה', navSale: 'מבצע',
      challenges: 'אתגרים', camera: 'למד לצלם', learn: 'ניתוח תמונות', gear: 'הציוד שלי',
      howToBuy: 'רכישה', more: 'עוד', contact: 'צור קשר', locations: 'מקומות לצילום',
      newsletter: 'ניוזלטר',
      videos: 'סרטונים',
      menu: 'תפריט'
    },
    en: {
      logoName: 'Amit Erez',
      logoTagline: ' | A World of Colors Through the Lens',
      gallery: 'Gallery', navSale: 'Sale',
      challenges: 'Challenges', camera: 'Learn Photography', learn: 'Photo School', gear: 'My Gear',
      howToBuy: 'Purchase', more: 'More', contact: 'Contact', locations: 'Locations',
      newsletter: 'Newsletter',
      videos: 'Videos',
      menu: 'Menu'
    }
  };

  let currentLang = (localStorage.getItem('lang') || 'he');

  function applyNavLang(lang) {
    currentLang = lang;
    const t = NAV_T[lang] || NAV_T.he;
    const nav = document.getElementById('main-nav');
    if (!nav) return;
    const q = function (sel) { return nav.querySelector(sel); };
    const logoName = q('[data-nav="logo.name"]');
    const logoTag  = q('[data-nav="logo.tagline"]');
    if (logoName) logoName.textContent = t.logoName;
    if (logoTag)  logoTag.textContent  = t.logoTagline;
    const map = {
      'nav.gallery': t.gallery, 'nav.sale': t.navSale,
      'nav.challenges': t.challenges, 'nav.camera': t.camera, 'nav.learn': t.learn, 'nav.gear': t.gear,
      'nav.how-to-buy': t.howToBuy, 'nav.more': t.more, 'nav.contact': t.contact,
      'nav.locations': t.locations, 'nav.newsletter': t.newsletter, 'nav.videos': t.videos
    };
    nav.querySelectorAll('[data-i18n]').forEach(function (el) {
      const key = el.dataset.i18n;
      if (map[key] !== undefined) el.textContent = map[key];
    });
    nav.querySelectorAll('.lang-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.lang === lang);
    });
    // sync with global setLang if available
    if (typeof setLang === 'function' && typeof window.__navLangApplying === 'undefined') {
      window.__navLangApplying = true;
      setLang(lang);
      delete window.__navLangApplying;
    }
  }

  function a(href) {
    return (!isHome && href.startsWith('#')) ? '/' + href : href;
  }

  // ── CSS ─────────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
:root {
  --bg-nav: rgba(10,10,10,0.95);
  --text-muted-nav: #888;
  --font-nav: 'Heebo', sans-serif;
  --font-display-nav: 'Syne', sans-serif;
}
body { padding-top: 64px !important; }
nav#main-nav {
  position: fixed; top: 0; left: 0; right: 0;
  z-index: 1000;
  background: var(--bg-nav, rgba(10,10,10,0.95));
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border-bottom: 1px solid transparent;
  padding: 0 2.5rem;
  height: 64px;
  display: flex; align-items: center; justify-content: space-between;
  transition: border-color 0.3s;
  font-family: var(--font-nav, 'Heebo', sans-serif);
}
nav#main-nav.scrolled { border-bottom-color: rgba(200,169,110,0.3); }
@media (max-width: 768px) {
  nav#main-nav { transition: border-color 0.3s, transform 0.25s ease; }
  nav#main-nav.nav-hidden { transform: translateY(-100%); }
}
@media (prefers-reduced-motion: reduce) { nav#main-nav { transition: border-color 0.3s; } }
nav#main-nav .nav-logo {
  font-family: var(--font-display-nav, 'Syne', sans-serif);
  font-size: 1.25rem; font-weight: 800; letter-spacing: -0.02em;
  color: var(--text, #f0ede8); text-decoration: none;
}
nav#main-nav .nav-logo .nav-logo-tagline {
  color: var(--accent, #c8a96e);
  font-family: var(--font-nav, 'Heebo', sans-serif);
  font-weight: 700; font-size: 0.8rem; letter-spacing: 0.03em;
}
nav#main-nav .nav-links {
  display: flex; gap: 2.5rem; list-style: none;
}
nav#main-nav .nav-links a {
  font-size: 0.85rem; color: var(--text-muted-nav, #888);
  transition: color 0.2s; letter-spacing: 0.05em;
  position: relative; text-decoration: none;
}
nav#main-nav .nav-links a#nav-sale { color: #34d399 !important; font-weight: 600; }
nav#main-nav .nav-links a::after {
  content: ''; position: absolute; bottom: -3px; right: 0;
  width: 0; height: 1px; background: var(--accent, #c8a96e);
  transition: width 0.25s ease;
}
nav#main-nav .nav-links a:hover::after,
nav#main-nav .nav-links a.active::after { width: 100%; }
nav#main-nav .nav-links a:hover,
nav#main-nav .nav-links a.active { color: var(--text, #f0ede8); }
nav#main-nav .nav-more { position: relative; }
nav#main-nav .nav-more summary {
  font-size: 0.85rem; color: var(--text-muted-nav, #888);
  cursor: pointer; letter-spacing: 0.05em; list-style: none;
  transition: color 0.2s;
}
nav#main-nav .nav-more summary::-webkit-details-marker { display: none; }
nav#main-nav .nav-more summary::after { content: ' ▾'; font-size: 0.7em; }
nav#main-nav .nav-more summary:hover,
nav#main-nav .nav-more[open] summary { color: var(--text, #f0ede8); }
nav#main-nav .nav-more-menu {
  position: absolute; top: calc(100% + 0.75rem); right: 0;
  min-width: 160px; margin: 0; padding: 0.5rem;
  list-style: none; background: var(--bg-nav, rgba(10,10,10,0.95));
  border: 1px solid var(--border, #222); border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0,0,0,0.4);
  display: flex; flex-direction: column; gap: 0.25rem;
}
nav#main-nav .nav-more-menu a {
  display: block; padding: 0.5rem 0.75rem; font-size: 0.85rem;
  color: var(--text-muted-nav, #888); text-decoration: none; white-space: nowrap;
}
nav#main-nav .nav-more-menu a:hover { color: var(--text, #f0ede8); }
nav#main-nav .lang-toggle {
  display: flex; align-items: center; gap: 0.3rem;
  font-size: 0.7rem; color: var(--text-muted-nav, #888);
  margin-inline-start: 0.5rem;
}
nav#main-nav .lang-btn {
  background: none; border: none; color: var(--text-muted-nav, #888);
  cursor: pointer; font-size: 0.7rem;
  min-width: 36px; min-height: 44px;
  display: inline-flex; align-items: center; justify-content: center;
  padding: 0.25rem 0.4rem;
  font-family: inherit; letter-spacing: 0.05em; transition: color 0.2s;
}
nav#main-nav .lang-btn.active { color: var(--accent, #c8a96e); font-weight: 700; }
nav#main-nav .lang-btn:hover { color: var(--accent, #c8a96e); }
nav#main-nav .lang-sep { color: #333; }
nav#main-nav .nav-yt-btn, nav#main-nav .nav-tt-btn {
  color: #888; transition: color .2s; display: flex; align-items: center; justify-content: center;
  padding: 9px; margin-inline-end: -1px;
  min-width: 24px; min-height: 24px;
}
nav#main-nav .nav-yt-btn:hover { color: #ff0000; }
nav#main-nav .nav-tt-btn:hover { color: #000; }
nav#main-nav .nav-hamburger {
  display: none; flex-direction: column; gap: 5px;
  cursor: pointer; background: none; border: none; padding: 4px;
}
nav#main-nav .nav-hamburger span {
  display: block; width: 24px; height: 2px;
  background: var(--text, #f0ede8); transition: all 0.3s;
}
nav#main-nav .nav-hamburger.open span:nth-child(1) { transform: translateY(7px) rotate(45deg); }
nav#main-nav .nav-hamburger.open span:nth-child(2) { opacity: 0; transform: scaleX(0); }
nav#main-nav .nav-hamburger.open span:nth-child(3) { transform: translateY(-7px) rotate(-45deg); }
@media (max-width: 768px) {
  nav#main-nav { padding: 0 1.25rem; }
  nav#main-nav .nav-links {
    position: fixed; top: 64px; left: 0; right: 0;
    background: var(--bg-nav, rgba(10,10,10,0.95));
    flex-direction: column; padding: 1.5rem 2rem; gap: 1.5rem;
    border-bottom: 1px solid var(--border, #222);
    display: none;
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
  }
  nav#main-nav .nav-links.open { display: flex; }
  nav#main-nav .nav-hamburger { display: flex; }
  nav#main-nav .nav-more-menu {
    position: static; margin-top: 0.75rem; padding: 0; border: none;
    background: none; box-shadow: none; padding-inline-start: 1rem;
  }
}
`;
  document.head.appendChild(style);

  // ── HTML ─────────────────────────────────────────────────────────────────────
  const nav = document.createElement('nav');
  nav.id = 'main-nav';
  nav.innerHTML = `
<a href="${isHome ? '#hero' : '/'}" class="nav-logo" data-analytics-event="nav_click" data-analytics-label="home">
  <span data-nav="logo.name" data-i18n="nav.logo.name">עמית ארז</span><span class="nav-logo-tagline" data-nav="logo.tagline" data-i18n="nav.logo.tagline"> | עולם של צבעים מבעד לעדשה</span>
</a>
<ul class="nav-links" id="main-nav-links">
  <li><a href="${a('#gallery')}" data-i18n="nav.gallery" data-analytics-event="nav_click" data-analytics-label="gallery">גלריה</a></li>
  <li class="sales-only"><a href="${a('#gallery')}" id="nav-sale" data-i18n="nav.sale" data-analytics-event="nav_click" data-analytics-label="sale">מבצע</a></li>
  <li><a href="/camera/" data-i18n="nav.camera" data-analytics-event="nav_click" data-analytics-label="camera">למד לצלם</a></li>
  <li><a href="/locations/" data-i18n="nav.locations" data-analytics-event="nav_click" data-analytics-label="locations">מקומות לצילום</a></li>
  <li class="sales-only"><a href="${a('#how-to-buy')}" data-i18n="nav.how-to-buy" data-analytics-event="nav_click" data-analytics-label="purchase_info">רכישה</a></li>
  <li><a href="/newsletter/" data-i18n="nav.newsletter" data-analytics-event="nav_click" data-analytics-label="newsletter">ניוזלטר</a></li>
  <li><a href="${a('#contact')}" data-i18n="nav.contact" data-analytics-event="nav_click" data-analytics-label="contact">צור קשר</a></li>
  <li class="nav-more">
    <details>
      <summary data-i18n="nav.more" data-analytics-event="nav_click" data-analytics-label="more">עוד</summary>
      <ul class="nav-more-menu">
        <li><a href="/games/" data-i18n="nav.challenges" data-analytics-event="nav_click" data-analytics-label="games">אתגרים</a></li>
        <li><a href="/videos/" data-i18n="nav.videos" data-analytics-event="nav_click" data-analytics-label="videos">סרטונים</a></li>
        <li><a href="/learn/" data-i18n="nav.learn" data-analytics-event="nav_click" data-analytics-label="learn">ניתוח תמונות</a></li>
        <li><a href="/gear/" data-i18n="nav.gear" data-analytics-event="nav_click" data-analytics-label="gear">הציוד שלי</a></li>
      </ul>
    </details>
  </li>
</ul>
<a href="https://www.youtube.com/@amiterez3747" target="_blank" rel="noopener" class="nav-yt-btn" aria-label="YouTube">
  <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18"><path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2C0 8.1 0 12 0 12s0 3.9.5 5.8a3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1C24 15.9 24 12 24 12s0-3.9-.5-5.8zm-13.9 9.4V8.4l6.3 3.6-6.3 3.6z"/></svg>
</a>
<a href="https://www.tiktok.com/@amitphotos.com" target="_blank" rel="noopener" class="nav-tt-btn" aria-label="TikTok">
  <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1V9.01a6.27 6.27 0 0 0-.79-.05 6.34 6.34 0 0 0-6.34 6.34 6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.33-6.34v-7.1a8.16 8.16 0 0 0 4.77 1.52V6.27a4.85 4.85 0 0 1-1-.58z"/></svg>
</a>
<div class="lang-toggle">
  <button type="button" class="lang-btn active" data-lang="he" aria-label="HE — עברית">HE</button>
  <span class="lang-sep">|</span>
  <button type="button" class="lang-btn" data-lang="en" aria-label="EN — English">EN</button>
</div>
<button type="button" class="nav-hamburger" aria-label="תפריט" aria-controls="main-nav-links" aria-expanded="false">
  <span></span><span></span><span></span>
</button>
`;
  document.body.insertBefore(nav, document.body.firstChild);

  // ── Hamburger ─────────────────────────────────────────────────────────────────
  const hamburger = nav.querySelector('.nav-hamburger');
  const links = nav.querySelector('.nav-links');
  hamburger.addEventListener('click', function () {
    const isOpen = !links.classList.contains('open');
    this.classList.toggle('open', isOpen);
    links.classList.toggle('open', isOpen);
    this.setAttribute('aria-expanded', String(isOpen));
  });

  // close mobile menu on link click
  links.addEventListener('click', function (e) {
    if (e.target.tagName === 'A') {
      hamburger.classList.remove('open');
      links.classList.remove('open');
      hamburger.setAttribute('aria-expanded', 'false');
    }
  });

  nav.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && links.classList.contains('open')) {
      hamburger.classList.remove('open');
      links.classList.remove('open');
      hamburger.setAttribute('aria-expanded', 'false');
      hamburger.focus();
    }
  });

  // ── "עוד" dropdown ───────────────────────────────────────────────────────────
  const moreDetails = nav.querySelector('.nav-more details');
  if (moreDetails) {
    moreDetails.addEventListener('click', function (e) {
      if (e.target.tagName === 'A') moreDetails.removeAttribute('open');
    });
    document.addEventListener('click', function (e) {
      if (moreDetails.open && !moreDetails.contains(e.target)) moreDetails.removeAttribute('open');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && moreDetails.open) moreDetails.removeAttribute('open');
    });
  }

  // ── Scroll border ──────────────────────────────────────────────────────────────
  // On phones the fixed bar slides away while reading downwards and returns on the first scroll up,
  // so it stops eating a 64px strip of a small screen (it stays put while the menu is open).
  var lastY = window.scrollY;
  var phone = window.matchMedia('(max-width: 768px)');
  window.addEventListener('scroll', function () {
    var y = window.scrollY;
    nav.classList.toggle('scrolled', y > 10);
    var menuOpen = nav.querySelector('.nav-links.open');
    if (!phone.matches || menuOpen || y < 120) nav.classList.remove('nav-hidden');
    else if (y > lastY + 6) nav.classList.add('nav-hidden');
    else if (y < lastY - 6) nav.classList.remove('nav-hidden');
    lastY = y;
  }, { passive: true });

  // ── Active link ────────────────────────────────────────────────────────────────
  const path = window.location.pathname.replace(/\/$/, '') || '/';
  nav.querySelectorAll('.nav-links a').forEach(function (a) {
    const href = (a.getAttribute('href') || '').replace(/\/$/, '');
    if (!href || href.startsWith('#') || href.startsWith('/#')) return;
    if (href === path || (href !== '/' && path.startsWith(href))) {
      a.classList.add('active');
    }
  });

  // ── Lang toggle ────────────────────────────────────────────────────────────────
  nav.querySelectorAll('.lang-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const lang = this.dataset.lang;
      const previousLang = currentLang;
      const sharedI18nTracksLanguage = typeof applyTranslations === 'function';
      applyNavLang(lang);
      if (typeof setLang !== 'function') {
        localStorage.setItem('lang', lang);
        window.dispatchEvent(new StorageEvent('storage', { key: 'lang', newValue: lang, storageArea: localStorage }));
      }
      if (!sharedI18nTracksLanguage && previousLang !== lang) {
        window.trackUxEvent?.('language_change', { from_language: previousLang, to_language: lang });
      }
    });
  });

  // ── i18n sync ───────────────────────────────────────────────────────────────
  if (typeof applyTranslations === 'function') {
    applyTranslations();
  }
  applyNavLang(currentLang);

  // Expose so external code (e.g. i18n.js setLang) can re-translate the nav
  window.applyNavLang = applyNavLang;

  // ── Newsletter strip (lead magnet) — subpages only ──────────────────────────
  // דף הבית כבר מכיל באנר + פופאפ + סקציית ניוזלטר; עמוד שמכיל טופס משלו מדולג
  const NL_T = {
    he: {
      eyebrow: 'מתנה חינמית',
      title: '50 טיפים לצילום — PDF חינם',
      sub: 'המדריך המעשי לצלם המתחיל, ישירות למייל + ניוזלטר חודשי. ביטול בכל עת.',
      placeholder: 'כתובת המייל שלך',
      btn: 'שלחו לי ←',
      ok: 'תודה! המדריך בדרך למייל שלך',
      err: 'משהו השתבש — נסו שוב',
      more: 'לדף ההורדה המלא ←',
      consentPrivacy: 'קראתי ואני מאשר/ת את <a href="/privacy/" target="_blank" rel="noopener">מדיניות הפרטיות</a>',
      consentMarketing: 'מעוניין/ת לקבל עדכונים ותוכן שיווקי במייל'
    },
    en: {
      eyebrow: 'Free Gift',
      title: '50 Photography Tips — Free PDF',
      sub: 'The practical beginner\'s guide, straight to your inbox + monthly newsletter. Unsubscribe anytime.',
      placeholder: 'Your email address',
      btn: 'Send it →',
      ok: 'Thanks! The guide is on its way 📬',
      err: 'Something went wrong — try again',
      more: 'Full download page →',
      consentPrivacy: 'I have read and agree to the <a href="/privacy/" target="_blank" rel="noopener">Privacy Policy</a>',
      consentMarketing: 'I want to receive updates and marketing content by email'
    }
  };

  function injectNewsletterStrip() {
    if (isHome) return;
    if (document.getElementById('newsletter-form') || document.getElementById('guide-email')) return;
    const p = window.location.pathname;
    if (p.startsWith('/admin') || p.startsWith('/newsletter') || p.startsWith('/free-guide')) return;

    const nlStyle = document.createElement('style');
    nlStyle.textContent = `
#nav-nl-strip { max-width: 760px; margin: 2.5rem auto 0; padding: 1.5rem 1.25rem;
  background: #111; border: 1px solid rgba(200,169,110,.35); border-radius: 14px;
  font-family: 'Heebo', sans-serif; text-align: center; }
#nav-nl-strip .nl-eyebrow { font-size: .68rem; letter-spacing: .14em; color: #c8a96e; margin-bottom: .3rem; }
#nav-nl-strip h2 { font-size: 1.15rem; color: #f0ede8; margin: 0 0 .3rem; font-weight: 700; }
#nav-nl-strip .nl-sub { font-size: .82rem; color: #999; margin-bottom: 1rem; line-height: 1.55; }
#nav-nl-strip form { display: flex; gap: .5rem; max-width: 420px; margin: 0 auto; flex-wrap: wrap; justify-content: center; }
#nav-nl-strip input[type=email] { flex: 1 1 220px; padding: .6rem 1rem; background: #0a0a0a;
  border: 1px solid #333; border-radius: 6px; color: #f0ede8; font-size: .9rem; font-family: 'Heebo', sans-serif; }
#nav-nl-strip input[type=email]:focus { outline: none; border-color: #c8a96e; }
#nav-nl-strip button { padding: .6rem 1.4rem; background: #c8a96e; color: #111; border: none;
  border-radius: 6px; font-weight: 700; font-size: .9rem; cursor: pointer; font-family: 'Heebo', sans-serif; }
#nav-nl-strip button:disabled { opacity: .6; cursor: default; }
#nav-nl-strip .nl-msg { font-size: .8rem; margin-top: .5rem; min-height: 1.1em; }
#nav-nl-strip .nl-more { font-size: .72rem; color: #888; text-decoration: none; display: inline-block; margin-top: .4rem; }
#nav-nl-strip .nl-more:hover { color: #c8a96e; }
#nav-nl-strip .nl-consent-row { display: flex; align-items: flex-start; gap: .4rem; font-size: .72rem;
  color: #999; max-width: 420px; margin: .4rem auto 0; text-align: start; cursor: pointer;
  flex-basis: 100%; }
#nav-nl-strip .nl-consent-row input[type=checkbox] { width: 24px; height: 24px; margin-top: 0; flex-shrink: 0; cursor: pointer; }
#nav-nl-strip .nl-consent-row a { color: #c8a96e; }`;
    document.head.appendChild(nlStyle);

    const strip = document.createElement('div');
    strip.id = 'nav-nl-strip';
    strip.innerHTML = `
      <div class="nl-eyebrow" id="nl-eyebrow"></div>
      <h2 id="nl-title"></h2>
      <div class="nl-sub" id="nl-sub"></div>
      <form id="nav-nl-form">
        <input type="email" id="nav-nl-email" autocomplete="email" required>
        <button type="submit" id="nav-nl-btn"></button>
        <label class="nl-consent-row"><input type="checkbox" id="nav-nl-consent-privacy" required><span id="nl-consent-privacy"></span></label>
        <label class="nl-consent-row"><input type="checkbox" id="nav-nl-consent-marketing"><span id="nl-consent-marketing"></span></label>
      </form>
      <div class="nl-msg" id="nav-nl-msg"></div>
      <a class="nl-more" id="nl-more" href="/free-guide/"></a>`;
    document.body.appendChild(strip);

    function applyStripLang(lang) {
      const t = NL_T[lang] || NL_T.he;
      document.getElementById('nl-eyebrow').textContent = t.eyebrow;
      document.getElementById('nl-title').textContent = t.title;
      document.getElementById('nl-sub').textContent = t.sub;
      document.getElementById('nav-nl-email').placeholder = t.placeholder;
      document.getElementById('nav-nl-btn').textContent = t.btn;
      document.getElementById('nl-more').textContent = t.more;
      document.getElementById('nl-consent-privacy').innerHTML = t.consentPrivacy;
      document.getElementById('nl-consent-marketing').textContent = t.consentMarketing;
    }
    applyStripLang(currentLang);
    window._applyNlStripLang = applyStripLang;

    document.getElementById('nav-nl-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      const t = NL_T[currentLang] || NL_T.he;
      const btn = document.getElementById('nav-nl-btn');
      const msg = document.getElementById('nav-nl-msg');
      const email = document.getElementById('nav-nl-email').value.trim();
      btn.disabled = true;
      try {
        const r = await fetch('/api/subscribers?source=subpage_strip', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email, lang: currentLang, source: 'subpage_strip',
            consent_privacy: document.getElementById('nav-nl-consent-privacy').checked,
            consent_marketing: document.getElementById('nav-nl-consent-marketing').checked
          })
        });
        const data = await r.json().catch(() => ({}));
        msg.style.color = r.ok ? '#4caf7d' : '#e05555';
        msg.textContent = r.ok ? t.ok : t.err;
        if (r.ok) {
          document.getElementById('nav-nl-email').value = '';
          window.trackUxEvent?.('guide_request_success', { source: 'subpage_strip' });
          if (data.lead_created) {
            window.trackUxEvent?.('generate_lead', { source: 'subpage_strip' });
          }
        }
      } catch {
        msg.style.color = '#e05555';
        msg.textContent = t.err;
      }
      btn.disabled = false;
    });
  }
  injectNewsletterStrip();

  // ── Footer ────────────────────────────────────────────────────────────────────
  const footerStyle = document.createElement('style');
  footerStyle.textContent = `
footer#main-footer {
  text-align: center; padding: 1.5rem 1.25rem;
  border-top: 1px solid #222; margin-top: 2rem;
  font-family: 'Heebo', sans-serif; font-size: 0.78rem; color: #555;
}
footer#main-footer a { color: #888; text-decoration: none; transition: color 0.2s; }
footer#main-footer a:hover { color: #c8a96e; }
`;
  document.head.appendChild(footerStyle);

  const footer = document.createElement('footer');
  footer.id = 'main-footer';
  const privacyHe = 'מדיניות פרטיות';
  const privacyEn = 'Privacy Policy';
  const a11yHe = 'הצהרת נגישות';
  const a11yEn = 'Accessibility Statement';
  footer.innerHTML = `<a href="/privacy/" id="footer-privacy">${currentLang === 'en' ? privacyEn : privacyHe}</a> · <a href="/accessibility/" id="footer-a11y">${currentLang === 'en' ? a11yEn : a11yHe}</a>`;
  document.body.appendChild(footer);

  // ── Accessibility widget + cookie notice (site-wide) ────────────────────────
  if (!document.querySelector('script[src*="accessibility-widget.js"]')) {
    const a11yScript = document.createElement('script');
    a11yScript.src = '/assets/js/accessibility-widget.js';
    document.body.appendChild(a11yScript);
  }
  if (!document.querySelector('script[src*="cookie-notice.js"]')) {
    const cookieScript = document.createElement('script');
    cookieScript.src = '/assets/js/cookie-notice.js';
    document.body.appendChild(cookieScript);
  }

  const origApplyNavLang = applyNavLang;
  applyNavLang = function(lang) {
    origApplyNavLang(lang);
    // Set document direction for all pages
    var isEn = lang === 'en';
    document.documentElement.dir = isEn ? 'ltr' : 'rtl';
    document.documentElement.lang = lang;
    document.body.style.direction = isEn ? 'ltr' : 'rtl';
    const fp = document.getElementById('footer-privacy');
    if (fp) fp.textContent = lang === 'en' ? privacyEn : privacyHe;
    const fa = document.getElementById('footer-a11y');
    if (fa) fa.textContent = lang === 'en' ? a11yEn : a11yHe;
    // update "read also" section language
    const raTitle = document.getElementById('nav-read-also-title');
    const raTitleText = { he: 'קרא גם', en: 'Read Also' };
    if (raTitle) raTitle.textContent = raTitleText[lang] || raTitleText.he;
    document.querySelectorAll('.nav-read-also-card').forEach(function(card) {
      const t = card.dataset[lang] || card.dataset.he;
      const span = card.querySelector('.nav-rac-title');
      if (span && t) span.textContent = t;
    });
    var bcLink = document.getElementById('nav-bc-link');
    if (bcLink) bcLink.textContent = lang === 'en' ? '← All Guides' : '← כל המדריכים';
    if (typeof window._applyNlStripLang === 'function') window._applyNlStripLang(lang);
  };
  window.applyNavLang = applyNavLang;

  // ── Universal back-to-top (injected if page has no #back-to-top) ──────────────
  document.addEventListener('DOMContentLoaded', function () {
    if (!document.getElementById('back-to-top')) {
      var bttStyle = document.createElement('style');
      bttStyle.textContent = [
        '.nav-btt{position:fixed;bottom:2rem;left:1.5rem;width:40px;height:40px;border-radius:50%;',
        'background:rgba(200,169,110,0.9);color:#0a0a0a;border:none;cursor:pointer;',
        'font-size:1.1rem;opacity:0;transform:translateY(8px);',
        'transition:opacity .3s,transform .3s;z-index:500;',
        'display:flex;align-items:center;justify-content:center;font-weight:700;}',
        '.nav-btt.visible{opacity:1;transform:translateY(0);}'
      ].join('');
      document.head.appendChild(bttStyle);
      var btt = document.createElement('button');
      btt.id = 'back-to-top';
      btt.className = 'nav-btt';
      btt.setAttribute('aria-label', 'חזרה למעלה');
      btt.textContent = '↑';
      document.body.appendChild(btt);
      window.addEventListener('scroll', function () {
        btt.classList.toggle('visible', window.scrollY > 400);
      }, { passive: true });
      btt.addEventListener('click', function () {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }
  });

  // ── Article Schema + "קרא גם" for /camera/ guides ────────────────────────────
  const camPath = window.location.pathname.replace(/\/?$/, '/');
  if (camPath.startsWith('/camera/') && camPath !== '/camera/') {
    // 1. Article JSON-LD
    const canonical = (document.querySelector('link[rel="canonical"]') || {}).href || window.location.href;
    const titleEl = document.querySelector('title');
    const headline = titleEl ? titleEl.textContent.replace(/\s*\|[^|]*$/, '').trim() : '';
    const descEl = document.querySelector('meta[name="description"]');
    const description = descEl ? descEl.getAttribute('content') : '';
    const schema = {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: headline,
      description: description,
      url: canonical,
      inLanguage: 'he',
      author: { '@type': 'Person', name: 'עמית ארז', url: 'https://amitphotos.com' },
      publisher: { '@type': 'Organization', name: 'Amit Photos', url: 'https://amitphotos.com' },
      isPartOf: { '@type': 'WebSite', name: 'Amit Photos', url: 'https://amitphotos.com' }
    };
    const schemaScript = document.createElement('script');
    schemaScript.type = 'application/ld+json';
    schemaScript.textContent = JSON.stringify(schema);
    document.head.appendChild(schemaScript);

    // 2. Breadcrumb
    var bcStyle = document.createElement('style');
    bcStyle.textContent = [
      '#nav-breadcrumb{max-width:960px;margin:1.5rem auto 0;padding:0 1.25rem;',
      'font-family:\'Heebo\',sans-serif;font-size:0.85rem;}',
      '#nav-breadcrumb a{color:#888;text-decoration:none;transition:color .2s;}',
      '#nav-breadcrumb a:hover{color:#c8a96e;}'
    ].join('');
    document.head.appendChild(bcStyle);
    var bc = document.createElement('div');
    bc.id = 'nav-breadcrumb';
    var bcTexts = { he: '← כל המדריכים', en: '← All Guides' };
    bc.innerHTML = '<a href="/camera/" id="nav-bc-link">' + (bcTexts[currentLang] || bcTexts.he) + '</a>';
    nav.insertAdjacentElement('afterend', bc);

    // 3. "קרא גם" related guides
    const GUIDES = [
      { slug: 'lenses',         he: 'עדשות',             en: 'Lenses' },
      { slug: 'light',          he: 'אור',                en: 'Light' },
      { slug: 'visual-language',he: 'שפה ויזואלית',       en: 'Visual Language' },
      { slug: 'editing',        he: 'עריכה',              en: 'Editing' },
      { slug: 'software',       he: 'תוכנות',             en: 'Software' },
      { slug: 'exposure',       he: 'חשיפה',              en: 'Exposure' },
      { slug: 'composition',    he: 'קומפוזיציה',         en: 'Composition' },
      { slug: 'filters',        he: 'פילטרים',            en: 'Filters' },
      { slug: 'types',          he: 'סוגי צילום',         en: 'Photography Types' },
      { slug: 'controls',       he: 'בקרות מצלמה',        en: 'Camera Controls' },
      { slug: 'sports',         he: 'ספורט',              en: 'Sports' },
      { slug: 'macro',          he: 'מאקרו',              en: 'Macro' },
      { slug: 'depth-of-field', he: 'עומק שדה',           en: 'Depth of Field' },
      { slug: 'white-balance',  he: 'איזון לבן',          en: 'White Balance' },
      { slug: 'histogram',      he: 'היסטוגרמה',          en: 'Histogram' },
      { slug: 'dynamic-range',  he: 'טווח דינמי',         en: 'Dynamic Range' },
      { slug: 'landscape',      he: 'נוף',                en: 'Landscape' },
      { slug: 'portrait',       he: 'פורטרט',             en: 'Portrait' },
      { slug: 'focus',          he: 'פוקוס',              en: 'Focus' },
      { slug: 'mobile',         he: 'צילום מטלפון',       en: 'Mobile Photography' }
    ];
    // detect current slug
    const currentSlug = camPath.replace('/camera/', '').replace(/\//g, '');
    const others = GUIDES.filter(function(g) { return g.slug !== currentSlug; });
    // pick 3 related guides: try adjacent slugs first, fill with random selection
    const idx = GUIDES.findIndex(function(g) { return g.slug === currentSlug; });
    const related = [];
    if (idx > 0) related.push(GUIDES[idx - 1]);
    if (idx < GUIDES.length - 1) related.push(GUIDES[idx + 1]);
    // fill to 3 from pool
    for (var i = 0; i < others.length && related.length < 3; i++) {
      if (!related.includes(others[i])) related.push(others[i]);
    }
    const raTitleText = { he: 'קרא גם', en: 'Read Also' };
    const raStyle = document.createElement('style');
    raStyle.textContent = `
#nav-read-also {
  max-width: 960px; margin: 3rem auto 1.5rem; padding: 0 1.25rem;
  font-family: 'Heebo', sans-serif;
}
#nav-read-also-title {
  font-size: 1rem; color: #888; letter-spacing: 0.06em;
  text-transform: uppercase; margin-bottom: 1rem; display: block;
}
#nav-read-also-cards {
  display: flex; gap: 1rem; flex-wrap: wrap;
}
.nav-read-also-card {
  flex: 1 1 180px; background: #111; border: 1px solid #222;
  border-radius: 10px; padding: 1rem 1.25rem;
  text-decoration: none; color: #f0ede8;
  transition: border-color 0.2s, transform 0.2s;
  display: flex; align-items: center; gap: 0.6rem;
}
.nav-read-also-card:hover {
  border-color: #c8a96e; transform: translateY(-2px);
}
.nav-rac-arrow { color: #c8a96e; font-size: 1.1rem; flex-shrink: 0; }
.nav-rac-title { font-size: 0.9rem; font-weight: 600; }
`;
    document.head.appendChild(raStyle);
    const raSection = document.createElement('section');
    raSection.id = 'nav-read-also';
    raSection.innerHTML = '<span id="nav-read-also-title">' + (raTitleText[currentLang] || raTitleText.he) + '</span><div id="nav-read-also-cards"></div>';
    const cardsDiv = raSection.querySelector('#nav-read-also-cards');
    related.slice(0, 3).forEach(function(g) {
      const card = document.createElement('a');
      card.href = '/camera/' + g.slug + '/';
      card.className = 'nav-read-also-card';
      card.dataset.he = g.he;
      card.dataset.en = g.en;
      card.innerHTML = '<span class="nav-rac-arrow">&#8592;</span><span class="nav-rac-title">' + (g[currentLang] || g.he) + '</span>';
      cardsDiv.appendChild(card);
    });
    // insert before footer
    const mainFooter = document.getElementById('main-footer');
    if (mainFooter) {
      mainFooter.parentNode.insertBefore(raSection, mainFooter);
    } else {
      document.body.appendChild(raSection);
    }
  }
})();
