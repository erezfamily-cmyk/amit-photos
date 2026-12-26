// ===== MODAL A11Y — focus trap + restore on close =====
// חל על כל דיאלוג מודאלי (lightbox, wall/cart/buy/print-modal): מעביר פוקוס פנימה בפתיחה,
// לוכד Tab/Shift+Tab בתוך הדיאלוג (לא בורח לתוכן שמאחור), ומחזיר פוקוס לאלמנט שהיה ממוקד
// לפני הפתיחה בסגירה — כולל מודאלים מקוננים (wall-modal נפתח מתוך lb-wall בתוך ה-lightbox).
const MODAL_FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])';

function getModalFocusableElements(container) {
  // offsetParent is null for position:fixed elements even when fully visible (lb-close/lb-prev/lb-next
  // all are) — getClientRects().length catches display:none/detached without that false negative.
  return Array.from(container.querySelectorAll(MODAL_FOCUSABLE_SELECTOR))
    .filter(el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
}

// Keeps body.modal-open in sync so floating widgets (a11y button) can hide behind any open viewer,
// without relying on :has() support. Called after the caller toggled the modal's 'open' class.
function syncModalOpenClass() {
  document.body.classList.toggle('modal-open', !!document.querySelector('.lightbox.open, .wall-modal.open'));
}

function openModalA11y(modalEl, focusSelector) {
  modalEl._a11yPrevFocus = document.activeElement;
  syncModalOpenClass();
  const focusTarget = (focusSelector && modalEl.querySelector(focusSelector)) || getModalFocusableElements(modalEl)[0];
  requestAnimationFrame(() => { if (focusTarget) focusTarget.focus(); });

  function onKeydown(e) {
    if (e.key !== 'Tab') return;
    const focusable = getModalFocusableElements(modalEl);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  modalEl.addEventListener('keydown', onKeydown);
  modalEl._a11yKeydownHandler = onKeydown;
}

function closeModalA11y(modalEl) {
  syncModalOpenClass();
  if (modalEl._a11yKeydownHandler) {
    modalEl.removeEventListener('keydown', modalEl._a11yKeydownHandler);
    modalEl._a11yKeydownHandler = null;
  }
  const prevFocus = modalEl._a11yPrevFocus;
  modalEl._a11yPrevFocus = null;
  if (prevFocus && document.body.contains(prevFocus)) prevFocus.focus();
}

function trackEvent(type, photo) {
  if (typeof gtag === 'function') {
    gtag('event', type, { photo_id: photo.id, photo_title: photo.title, category: photo.category });
  }
  fetch('/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_type: type, photo_id: photo.id, photo_title: photo.title, category: photo.category })
  }).catch(() => {});
}

let NEW_DAYS = 7;
fetch('/api/new-badge-settings').then(r => r.ok ? r.json() : null).then(d => { if (d?.days) NEW_DAYS = d.days; }).catch(() => {});

let globalPrices = { small: 19, medium: 59, large: 129 };
fetch('/api/admin/prices').then(r => r.ok ? r.json() : null).then(d => { if (d) globalPrices = d; }).catch(() => {});

const ILS_TO_USD = 3.7;
function formatPrice(ils) {
  const isEn = (localStorage.getItem('lang') || 'he') === 'en';
  if (!isEn) return `₪${ils}`;
  return `$${Math.round(ils / ILS_TO_USD)}`;
}
// PayPal charges USD (not just displays it) for EN visitors, matching the print-shop flow
function payPalAmount(ils) {
  const isEn = (localStorage.getItem('lang') || 'he') === 'en';
  return isEn ? { amount: Math.round(ils / ILS_TO_USD), currency: 'USD' } : { amount: ils, currency: 'ILS' };
}

function isOnSale(photo) {
  if (photo.on_sale) return true;
  if (!photo.price_overrides) return false;
  try {
    const ov = typeof photo.price_overrides === 'string' ? JSON.parse(photo.price_overrides) : photo.price_overrides;
    return (ov.small != null && ov.small < globalPrices.small) ||
           (ov.medium != null && ov.medium < globalPrices.medium) ||
           (ov.large != null && ov.large < globalPrices.large);
  } catch { return false; }
}
function isWeekPhoto(photo) {
  return !!photo.is_week_photo;
}

// Never show Hebrew photo copy in the English interface when a translation is missing.
function hasHebrewText(value) { return /[\u0590-\u05FF]/.test(String(value || '')); }
function localizedPhotoTitle(photo) {
  if (getLang() !== 'en') return photo?.title || '';
  const title = photo?.title_en || photo?.title;
  if (title && !hasHebrewText(title)) return title;
  const category = getCategoryLabel(photo?.category || '');
  return category && !hasHebrewText(category) ? `${category} photograph` : 'Fine art photograph';
}
function localizedPhotoDescription(photo) {
  if (getLang() !== 'en') return photo?.description || '';
  const description = photo?.description_en || photo?.description || '';
  return hasHebrewText(description) ? '' : description;
}
function localizedPhotoAlt(photo) {
  if (getLang() !== 'en') return photo?.alt || photo?.title || '';
  const alt = photo?.alt_en || photo?.title_en || photo?.alt || '';
  return alt && !hasHebrewText(alt) ? alt : localizedPhotoTitle(photo);
}

function isNew(photo) {
  const dateField = photo.added_at || photo.created_at;
  if (dateField) return (Date.now() - new Date(dateField)) / 86400000 <= NEW_DAYS;
  return !!photo.is_new;
}

// ===== STATE =====
// Fail-closed: starts disabled, flips on only if the server confirms PAYMENTS_ENABLED=true
// (see loadPhotos()). No per-photo bypass — a real PayPal charge with no server-side
// fulfillment would leave a customer paid and empty-handed.
let PURCHASES_ENABLED = false;
function applyPaymentsAvailability(enabled) {
  PURCHASES_ENABLED = enabled === true;
  if (document.body) {
    document.body.dataset.paymentsState = PURCHASES_ENABLED ? 'enabled' : 'disabled';
  }
}
// Photos of someone else's artwork or a trademark (flagged by the worker from
// data/third_party_art.json) are portfolio-only: never sold or linked to shops.
function isThirdPartyArt(photo) { return !!photo?.third_party_art; }
function canBuy(photo) { return PURCHASES_ENABLED && !isThirdPartyArt(photo); }
let allPhotos = [];
// Experience cards must never use the unverified JSON/demo fallback after a D1/API failure.
let experiencePublicGalleryVerified = false;
let filteredPhotos = [];
let featuredIds = [];
// Experience discovery pilot: a curated allowlist, never a separate photo source.
// Only render IDs found in the already-public allPhotos (D1 primary) collection.
const EXPERIENCE_PATHS = Object.freeze({
  quiet: ['20d72bb3-e052-4338-aa68-2d95133cbb08', '749ce210-a5a6-45c3-8c7f-e45a13b925b6', 'fce8588d-061f-43f0-bf80-2cebb748cb15', '1IY3Qa2NQIvhchDjAGUdlY7NPfegOirPo'],
  wonder: ['1TCAfgJ9pl3T0G8RRtIAa5_0FOoxXrjso', '1toLLUZrvlD_zP5qosJLEabgyh1WOEWZc', '99870af0-93d5-41a0-ab2b-586d05f9114d', '1G_dn5hHrv_1cZ-VVGfECEYzi9J6pDGhI'],
  details: ['1fb50756-c5db-4885-9923-a933b44d4064', '656e9748-85cc-4f86-9784-0a8fec03caa5', '6831fae6-c904-4e91-b0a9-3eba4b7f3b73', 'b6f3a48e-f597-4428-9153-aaa52e519a5a'],
  places: ['1rVBJnzQ8onOOR-qQHUzuK6zr_dMd_vHN', '1z_OKuttSBnZOehYvPVa774CillJuylnh', '4d3d6298-7f64-401f-9646-719a39440b6c', 'aca2de8a-0836-448a-a61d-45bead7fb4ed']
});
let activeExperiencePath = null;

// The Sandbox Preview has a separate R2 bucket. Static public-catalog fallback
// paths such as /photos/thumb/id.webp otherwise resolve against that empty bucket.
// Use the existing public production assets only for known photo-image paths.
// No change to production URLs, publication checks, IDs or image visibility.
function normalizePhotoAssetUrlsForPreview(photo) {
  if (!location.hostname.endsWith('-amit-photos-paypal-sandbox.erez-family.workers.dev')) return photo;
  const publicPhotoUrl = value => typeof value === 'string'
    && /^\/photos\/(?:thumb\/)?[\w-]+\.(?:webp|jpe?g|png)$/i.test(value)
    ? 'https://amitphotos.com' + value
    : value;
  return { ...photo, thumbnail: publicPhotoUrl(photo.thumbnail), url: publicPhotoUrl(photo.url) };
}

function clearExperienceSelection() {
  activeExperiencePath = null;
  document.querySelectorAll('.experience-card').forEach(card => {
    card.classList.remove('is-active');
    card.setAttribute('aria-pressed', 'false');
  });
}

function showExperiencePath(pathId, { track = true, scroll = true } = {}) {
  if (!experiencePublicGalleryVerified) return;
  const ids = EXPERIENCE_PATHS[pathId];
  if (!ids) return;
  const published = new Map(allPhotos.map(photo => [String(photo.id), photo]));
  const matches = ids.map(id => published.get(id)).filter(Boolean);
  if (matches.length < 2) return;
  activeExperiencePath = pathId;
  document.querySelectorAll('.filter-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.experience-card').forEach(card => {
    const selected = card.dataset.experience === pathId;
    card.classList.toggle('is-active', selected);
    card.setAttribute('aria-pressed', String(selected));
  });
  const search = document.getElementById('gallery-search');
  if (search) search.value = '';
  filteredPhotos = matches;
  displayedCount = matches.length;
  isHomePreview = false;
  const label = document.getElementById('gallery-context-label');
  if (label) label.textContent = t('experience.' + pathId + '.title');
  setHomeView(false);
  renderGallery();
  if (track) {
    window.trackUxEvent?.('experience_path_click', { label: pathId, result_count: matches.length });
    // Per-path GA4 event names are reportable without creating custom dimensions.
    window.trackUxEvent?.(`experience_${pathId}_click`, { label: pathId });
  }
  if (scroll) document.getElementById('gallery-grid-wrap')?.scrollIntoView({
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    block: 'start'
  });
}

function initExperiencePaths() {
  const section = document.getElementById('experience');
  if (!section) return;
  if (!experiencePublicGalleryVerified) {
    section.hidden = true;
    return;
  }
  const published = new Map(allPhotos.map(photo => [String(photo.id), photo]));
  let available = 0;
  section.querySelectorAll('.experience-card').forEach(card => {
    const ids = EXPERIENCE_PATHS[card.dataset.experience] || [];
    const matches = ids.map(id => published.get(id)).filter(Boolean);
    card.hidden = matches.length < 2;
    if (card.hidden) return;
    available++;
    card.disabled = false;
    const photo = matches[0];
    if (photo.thumbnail || photo.url) {
      const img = document.createElement('img');
      img.src = getGalleryThumbUrl(photo.thumbnail || photo.url);
      img.alt = ''; // Decorative; the card's title is already accessible.
      img.loading = 'lazy';
      img.width = 480;
      img.height = 320;
      card.querySelector('.experience-card-media')?.appendChild(img);
    }
    card.addEventListener('click', () => {
      history.replaceState(null, '', '#experience-' + card.dataset.experience);
      showExperiencePath(card.dataset.experience);
    });
  });
  section.hidden = available === 0;
  // Deep links to a previously-hidden section are not reliably scrolled by browsers
  // before the asynchronous public gallery has finished loading.
  if (available > 0 && window.location.hash === '#experience') {
    requestAnimationFrame(() => section.scrollIntoView({ behavior: 'auto', block: 'start' }));
  }
  // The homepage invitation should open the experience only when it is available.
  // If the public API fails, the original #gallery link remains the fallback.
  const heroCta = document.querySelector('.hero-cta[href="#gallery"]');
  if (available > 0 && heroCta) heroCta.setAttribute('href', '#experience');
}

let currentIndex = 0;
let displayedCount = 0;
const PAGE_SIZE = 12;
const HOME_PREVIEW_SIZE = 20;
let isHomePreview = true; // true when showing "all" filter = random 30

function buildHomePreview() {
  return featuredIds.map(id => allPhotos.find(p => p.id === id)).filter(Boolean);
}
let slideshowTimer = null;
let isZoomed = false;
let puzzleDiscountPhotoId = null; // set when arriving from puzzle with ?discount=puzzle
const PUZZLE_DISCOUNT = 0.20;
let quizDiscountActive = false; // set when arriving from quiz with ?discount=quiz
const QUIZ_DISCOUNT = 0.20;
const SALE_DISCOUNT = 0.20;

// ===== IMAGE PROTECTION =====
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') e.preventDefault();
});

// ===== INIT =====
document.addEventListener('DOMContentLoaded', async () => {
  initNav();
  initScrollReveal();
  initGalleryReveal();
  initBackToTop();
  initStickyFilterBar();
  await loadPhotos();
  initFilters();
  initSearch();
  await initFeatured();
  initFilters(); // rebuild after featuredIds are known
  initExperiencePaths();
  // בדף הבית: הפעל פילטר "מובחרות" כברירת מחדל
  if (document.getElementById('featured-grid') && featuredIds.length > 0) {
    applyFilters();
  } else if (isHomePreview) {
    filteredPhotos = buildHomePreview();
    displayedCount = filteredPhotos.length;
    renderGallery();
  }
  initLightbox();
  initContactForm();
  initCart();
  handleInitialHash();
});

function initStickyFilterBar() {
  const bar = document.getElementById('filter-bar');
  if (!bar) return;
  const sentinel = document.createElement('div');
  bar.parentElement.insertBefore(sentinel, bar);
  new IntersectionObserver(
    ([e]) => bar.classList.toggle('is-stuck', e.intersectionRatio < 1),
    { threshold: [1], rootMargin: '-64px 0px 0px 0px' }
  ).observe(sentinel);
}

// ===== NAV =====
function initNav() {
  const nav = document.getElementById('main-nav');
  const hamburger = document.querySelector('.nav-hamburger');
  const navLinks = document.querySelector('.nav-links');

  // Scrolled state
  window.addEventListener('scroll', () => {
    nav.classList.toggle('scrolled', window.scrollY > 40);
  }, { passive: true });

  // Hero parallax
  const heroBg = document.querySelector('.hero-bg');
  if (heroBg && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    let ticking = false;
    window.addEventListener('scroll', () => {
      if (!ticking) {
        requestAnimationFrame(() => {
          const scrollY = window.scrollY;
          if (scrollY < window.innerHeight) {
            heroBg.style.transform = `translateY(${scrollY * 0.4}px)`;
          }
          ticking = false;
        });
        ticking = true;
      }
    }, { passive: true });
  }

  // Hamburger
  if (hamburger) {
    hamburger.addEventListener('click', () => {
      const isOpen = !navLinks.classList.contains('open');
      navLinks.classList.toggle('open', isOpen);
      hamburger.classList.toggle('open', isOpen);
      hamburger.setAttribute('aria-expanded', String(isOpen));
    });
  }

  // Close menu on link click
  navLinks.querySelectorAll('a').forEach(a => {
    a.addEventListener('click', () => {
      navLinks.classList.remove('open');
      hamburger.classList.remove('open');
      hamburger.setAttribute('aria-expanded', 'false');
    });
  });

  nav.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && navLinks.classList.contains('open')) {
      navLinks.classList.remove('open');
      hamburger.classList.remove('open');
      hamburger.setAttribute('aria-expanded', 'false');
      hamburger.focus();
    }
  });

  // "עוד" dropdown
  const moreDetails = navLinks.querySelector('.nav-more details');
  if (moreDetails) {
    moreDetails.addEventListener('click', (e) => {
      if (e.target.tagName === 'A') moreDetails.removeAttribute('open');
    });
    document.addEventListener('click', (e) => {
      if (moreDetails.open && !moreDetails.contains(e.target)) moreDetails.removeAttribute('open');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && moreDetails.open) moreDetails.removeAttribute('open');
    });
  }

  // Active link on scroll
  const sections = document.querySelectorAll('[data-section]');
  const io = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (e.isIntersecting) {
        navLinks.querySelectorAll('a').forEach(a => a.classList.remove('active'));
        const link = navLinks.querySelector(`a[href="#${e.target.id}"]`);
        if (link) link.classList.add('active');
      }
    });
  }, { threshold: 0.35 });

  sections.forEach(s => io.observe(s));
}

// ===== SCROLL REVEAL =====
function initScrollReveal() {
  const io = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (e.isIntersecting) {
        e.target.classList.add('visible');
        io.unobserve(e.target);
      }
    });
  }, { threshold: 0.12 });

  document.querySelectorAll('.reveal').forEach(el => io.observe(el));
}

// ===== GALLERY SCROLL REVEAL =====
let galRevealObs = null;

function initGalleryReveal() {
  if (galRevealObs) return;
  const pending = [];
  let flush;
  galRevealObs = new IntersectionObserver(entries => {
    entries.forEach(e => { if (e.isIntersecting) pending.push(e.target); });
    clearTimeout(flush);
    flush = setTimeout(() => {
      // Sort top-to-bottom for natural stagger direction
      pending.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      pending.forEach((el, i) => {
        el.style.transitionDelay = Math.min(i * 55, 330) + 'ms';
        el.classList.add('loaded');
        galRevealObs.unobserve(el);
      });
      pending.length = 0;
    }, 40);
  }, { threshold: 0.05, rootMargin: '60px 0px 0px 0px' });
}

// ===== LOAD PHOTOS =====
async function loadPhotos() {
  const grid = document.getElementById('gallery-grid');
  if (!grid) return;

  experiencePublicGalleryVerified = false;
  showSkeletons(grid);

  try {
    // In the isolated Cloudflare Sandbox Preview, the D1 gallery can be empty.
    // Ask the local Worker to proxy the already-published public gallery only.
    // The production website continues to use its own D1-backed /api/photos.
    const isSandboxPreview = location.hostname.endsWith('-amit-photos-paypal-sandbox.erez-family.workers.dev');
    const publicGalleryEndpoint = isSandboxPreview ? '/api/experience-preview-photos' : '/api/photos';
    const [jsonRes, apiRes, paymentsRes] = await Promise.all([
      fetch('data/photos.json'),
      fetch(publicGalleryEndpoint).catch(() => null),
      fetch('/api/payments-status').catch(() => null)
    ]);
    if (paymentsRes?.ok) {
      const status = await paymentsRes.json().catch(() => null);
      applyPaymentsAvailability(status?.enabled);
    } else applyPaymentsAvailability(false);
    const jsonPhotos = jsonRes.ok ? await jsonRes.json().catch(() => []) : [];
    if (apiRes?.ok) {
      const apiPhotos = await apiRes.json().catch(() => []);
      if (Array.isArray(apiPhotos) && apiPhotos.length > 0) {
        // The original D1 route or Preview's public-production proxy returns only published images.
        experiencePublicGalleryVerified = true;
        // API is primary — merge thumbnail/url from JSON for photos that have them
        const jsonMap = new Map(jsonPhotos.map(p => [p.id, p]));
        allPhotos = apiPhotos.map(p => {
          const j = jsonMap.get(p.id);
          // D1 WebP wins; JSON URL/thumbnail only as fallback when D1 has no WebP
          const thumb = (p.thumbnail?.endsWith('.webp')) ? p.thumbnail : (j?.thumbnail || p.thumbnail);
          const url   = (p.url?.endsWith('.webp'))       ? p.url       : (j?.url       || p.url);
          if (!j) return p;
          const merged = { ...j, ...p, thumbnail: thumb, url };
          // D1 may contain empty translation columns; keep the curated JSON translation then.
          for (const field of ['title_en', 'description_en', 'alt_en']) {
            if (!String(p[field] || '').trim() && String(j[field] || '').trim()) merged[field] = j[field];
          }
          return merged;
        });
      } else {
        allPhotos = jsonPhotos;
      }
    } else {
      allPhotos = jsonPhotos;
    }
    if (!allPhotos.length) allPhotos = getDemoPhotos();
    // dedup by id
    const seen = new Set();
    allPhotos = allPhotos.filter(p => { if (seen.has(p.id)) return false; seen.add(p.id); return true; });
  } catch {
    allPhotos = getDemoPhotos();
  }

  // Featured cards and lightbox also read from allPhotos. Normalize both the
  // verified public API and the existing JSON fallback before any image renders.
  // This never upgrades fallback catalog rows to published experience cards.
  allPhotos = allPhotos.map(normalizePhotoAssetUrlsForPreview);

  // קבץ מדינות תחת "מקומות בעולם" אם אין parent_category מוגדר
  allPhotos = allPhotos.map(p =>
    LOCATION_CATEGORIES.has(p.category) && !p.parent_category
      ? { ...p, parent_category: 'מקומות בעולם' }
      : p
  );

  // "About" section stat used to hardcode "500+", which drifted out of sync with the real count
  // shown elsewhere on the same page (the "all" filter badge already uses allPhotos.length).
  const aboutPhotoCount = document.getElementById('about-photo-count');
  if (aboutPhotoCount && allPhotos.length) aboutPhotoCount.textContent = allPhotos.length.toLocaleString();

  isHomePreview = true;
  filteredPhotos = buildHomePreview();
  displayedCount = filteredPhotos.length;
  renderGallery();
  injectImageObjectSchemas(allPhotos);
  updateWeekPhotoStrip();
  window.dispatchEvent(new Event('photos-ready'));
}

function injectImageObjectSchemas(photos) {
  const existing = document.getElementById('gallery-images-jsonld');
  if (existing) existing.remove();
  const items = photos.slice(0, 10).map(p => ({
    '@type': 'ImageObject',
    '@context': 'https://schema.org',
    'name': p.title || '',
    'description': p.description || p.title || '',
    'contentUrl': p.url || '',
    'thumbnailUrl': p.thumbnail || p.url || '',
    'license': 'https://amitphotos.com/privacy/',
    'acquireLicensePage': 'https://amitphotos.com/#gallery',
    'creditText': 'עמית ארז',
    'copyrightNotice': '© עמית ארז. כל הזכויות שמורות.',
    'copyrightYear': '2024',
    'creator': { '@type': 'Person', 'name': 'עמית ארז', 'url': 'https://amitphotos.com/' }
  }));
  const script = document.createElement('script');
  script.id = 'gallery-images-jsonld';
  script.type = 'application/ld+json';
  script.textContent = JSON.stringify(items);
  document.head.appendChild(script);
}

function updateWeekPhotoStrip() {
  const strip = document.getElementById('week-photo-strip');
  if (!strip) return;
  const weekPhoto = allPhotos.find(p => p.is_week_photo);
  if (!weekPhoto) { strip.style.display = 'none'; return; }

  const src = weekPhoto.thumbnail || weekPhoto.url;
  document.getElementById('wps-img').src = src;
  document.getElementById('wps-img').alt = weekPhoto.title;
  const lgImg = document.getElementById('wps-img-lg');
  lgImg.src = getLightboxUrl(weekPhoto.url || src);
  lgImg.alt = weekPhoto.title;
  lgImg.onerror = () => { if (lgImg.src !== src) lgImg.src = src; };
  document.getElementById('wps-title').textContent = weekPhoto.title;
  const isEn = getLang() === 'en';
  const caption = isEn ? (weekPhoto.week_photo_caption_en || '') : (weekPhoto.week_photo_caption || '');
  const shortEl = document.getElementById('wps-caption-short');
  const fullEl  = document.getElementById('wps-caption-full');
  const captionDir = isEn ? 'ltr' : 'rtl';
  const captionAlign = isEn ? 'left' : 'right';
  if (shortEl) { shortEl.textContent = caption.length > 80 ? caption.slice(0, 80) + '…' : caption; shortEl.style.display = caption ? '' : 'none'; shortEl.style.direction = captionDir; shortEl.style.textAlign = captionAlign; }
  if (fullEl)  { fullEl.textContent = caption; fullEl.style.display = caption ? '' : 'none'; fullEl.style.direction = captionDir; fullEl.style.textAlign = captionAlign; }
  document.getElementById('wps-buy-btn').onclick = () => openBuyModal(weekPhoto);
  lgImg.onclick = () => openBuyModal(weekPhoto);

  const toggle = document.getElementById('wps-toggle');
  const expanded = document.getElementById('wps-expanded');
  const smallImg = document.getElementById('wps-img');

  function toggleExpand() {
    const isOpen = expanded.classList.toggle('open');
    toggle.textContent = isOpen ? t('week.collapse') : t('week.expand');
  }

  toggle.onclick = toggleExpand;
  smallImg.onclick = toggleExpand;
  smallImg.style.cursor = 'pointer';

  strip.style.display = '';
}

// ===== SKELETONS =====
function showSkeletons(grid) {
  const heights = [280, 200, 340, 220, 300, 180, 260, 310];
  grid.innerHTML = heights.map(h => `
    <div class="skeleton" style="height:${h}px"></div>
  `).join('');
}

// ===== DEMO DATA =====
function getDemoPhotos() {
  const items = [
    { title: 'שקיעה בנגב', cat: 'טבע', w: 800, h: 1100, bg: '1a1208/c8a96e' },
    { title: 'פורטרט עירוני', cat: 'פורטרט', w: 800, h: 1000, bg: '111111/f0ede8' },
    { title: 'רחוב יפו', cat: 'עירוני', w: 800, h: 600, bg: '0d1b2a/c8a96e' },
    { title: 'חתונה על הים', cat: 'אירועים', w: 800, h: 800, bg: '1a0f0f/e0c080' },
    { title: 'פרח בר', cat: 'טבע', w: 800, h: 1200, bg: '0f1a0f/c8a96e' },
    { title: 'עיניים', cat: 'פורטרט', w: 800, h: 700, bg: '1a1a1a/888888' },
    { title: 'מגדל דוד', cat: 'עירוני', w: 800, h: 1100, bg: '1a1208/c8a96e' },
    { title: 'בר מצווה', cat: 'אירועים', w: 800, h: 600, bg: '0a0a1a/c8a96e' },
    { title: 'ים בעלות השחר', cat: 'טבע', w: 800, h: 900, bg: '0a1520/e0c080' },
    { title: 'סמטת ירושלים', cat: 'עירוני', w: 800, h: 1300, bg: '180f08/c8a96e' },
    { title: 'אמא ובת', cat: 'פורטרט', w: 800, h: 800, bg: '111111/f0ede8' },
    { title: 'אירוסין', cat: 'אירועים', w: 800, h: 650, bg: '12090a/e0c080' },
  ];

  return items.map((it, i) => ({
    id: `demo-${i}`,
    title: it.title,
    category: it.cat,
    url: `https://placehold.co/${it.w}x${it.h}/${it.bg}?text=${encodeURIComponent(it.title)}`,
    thumbnail: `https://placehold.co/${it.w}x${it.h}/${it.bg}?text=${encodeURIComponent(it.title)}`,
    description: '',
  }));
}

// ===== RENDER GALLERY =====
function renderGallery(append = false) {
  const grid = document.getElementById('gallery-grid');
  if (!grid) return;

  if (filteredPhotos.length === 0) {
    grid.innerHTML = `<p style="text-align:center;color:var(--text-muted);padding:4rem">${t('gallery.empty')}</p>`;
    updateSentinel();
    return;
  }

  const slice = filteredPhotos.slice(append ? displayedCount - PAGE_SIZE : 0, displayedCount);
  const startIdx = append ? displayedCount - PAGE_SIZE : 0;

  if (!append) grid.innerHTML = '';

  const wishlist = getWishlist();
  slice.forEach((photo, i) => {
    const idx = startIdx + i;
    const item = document.createElement('div');
    item.className = 'gallery-item';
    item.dataset.idx = idx;
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.setAttribute('aria-label', `${localizedPhotoTitle(photo)} — ${t('gallery.item.aria')}`);
    const wished = wishlist.has(photo.id);
    item.innerHTML = `
      <img
        src="${getGalleryThumbUrl(photo.thumbnail || photo.url)}"
        alt="${localizedPhotoAlt(photo)}"
        width="${photo.width || 800}"
        height="${photo.height || 600}"
        ${idx < 3 ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"'}
        onerror="this.closest('.gallery-item').style.display='none'"
        draggable="false"
        oncontextmenu="return false"
      />
      <div class="img-protect-overlay"></div>
      ${isNew(photo) ? `<div class="gallery-new-badge">${t('gallery.badge.new')}</div>` : ''}
      ${isOnSale(photo) ? `<div class="gallery-sale-badge">${t('gallery.badge.sale')}</div>` : ''}
      ${isWeekPhoto(photo) ? `<div class="gallery-week-badge">${t('gallery.badge.week')}</div>` : ''}
      <button class="gallery-wish-btn${wished ? ' wished' : ''}" data-id="${photo.id}" aria-label="${t('gallery.wishlist.save')}">${wished ? '♥' : '♡'}</button>
      <div class="gallery-item-overlay">
        <div class="gallery-item-info">
      <h3>${localizedPhotoTitle(photo)}</h3>
          <span>${getCategoryLabel(photo.category)}</span>
          ${canBuy(photo) ? `<span class="gallery-item-price">${t('gallery.price.from')}${formatPrice(getEffectivePrice(photo.id, 'small'))}</span>` : ''}
        </div>
        <div class="gallery-item-actions">
          ${canBuy(photo) ? `<button class="gallery-cart-btn" data-idx="${idx}" aria-label="${t('gallery.btn.cart')}">${t('gallery.btn.cart')}</button>` : ''}
          ${canBuy(photo) ? `<button class="gallery-buy-btn" data-idx="${idx}" aria-label="${t('gallery.btn.buy')}">${t('gallery.btn.buy')}</button>` : ''}
        </div>
      </div>`;
    galRevealObs?.observe(item);
    item.addEventListener('click', e => {
      if (e.target.closest('.gallery-wish-btn')) {
        const btn = e.target.closest('.gallery-wish-btn');
        toggleWishlist(photo.id);
        const w = getWishlist().has(photo.id);
        btn.textContent = w ? '♥' : '♡';
        btn.classList.toggle('wished', w);
      } else if (e.target.closest('.gallery-cart-btn')) {
        addToCart(photo, item);
      } else if (e.target.closest('.gallery-buy-btn')) {
        openBuyModal(photo);
      } else {
        openLightbox(idx);
      }
    });
    // keyboard equivalent of the click-to-open behavior above. Guarded to the card itself
    // (not its descendants) because the wish/cart/buy buttons are real <button> elements that
    // already handle their own Enter/Space natively and dispatch their own click — reacting here
    // too would double-fire their actions.
    item.addEventListener('keydown', e => {
      if (e.target !== item) return;
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        openLightbox(idx);
      }
    });
    grid.appendChild(item);
  });

  updateSentinel();
}

function updateSentinel() {
  const sentinel = document.getElementById('gallery-sentinel');
  if (!sentinel) return;
  sentinel.style.display = (!isHomePreview && displayedCount < filteredPhotos.length) ? 'block' : 'none';
}


// ===== WISHLIST =====
function getWishlist() {
  try { return new Set(JSON.parse(localStorage.getItem('amit_wishlist') || '[]')); }
  catch { return new Set(); }
}
function toggleWishlist(id) {
  const w = getWishlist();
  w.has(id) ? w.delete(id) : w.add(id);
  localStorage.setItem('amit_wishlist', JSON.stringify([...w]));
  refreshWishlistFilter();
}
function refreshWishlistFilter() {
  const bar = document.getElementById('filter-bar');
  if (!bar) return;
  const count = getWishlist().size;
  let btn = bar.querySelector('[data-cat="wishlist"]');
  if (count === 0) {
    btn?.remove();
  } else {
    if (!btn) {
      btn = document.createElement('button');
      btn.className = 'filter-btn filter-btn-wishlist';
      btn.dataset.cat = 'wishlist';
      btn.addEventListener('click', () => {
        bar.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        applyFilters();
      });
      bar.appendChild(btn);
    }
    btn.innerHTML = `❤ ${t('gallery.filter.wishlist')} <span class="filter-count">${count}</span>`;
  }
}

// ===== FEATURED =====
const MAX_FEATURED = 8; // keep the homepage's featured strip short regardless of how many the admin curates
async function initFeatured() {
  if (allPhotos.length === 0) return;

  let picks = [];
  try {
    const r = await fetch('/api/admin/featured');
    if (r.ok) {
      const { ids } = await r.json();
      if (ids && ids.length > 0)
        picks = ids.map(id => allPhotos.find(p => p.id === id)).filter(Boolean);
    }
  } catch {}

  if (picks.length === 0) {
    // Fallback: deterministic weekly selection
    const weekNum = Math.floor(Date.now() / (7 * 24 * 60 * 60 * 1000));
    const seededSort = (a, b) => {
      const ha = (weekNum * 2654435761 + hashStr(a.id)) >>> 0;
      const hb = (weekNum * 2654435761 + hashStr(b.id)) >>> 0;
      return ha - hb;
    };
    picks = [...allPhotos].sort(seededSort).slice(0, 5);
  }

  picks = picks.slice(0, MAX_FEATURED);
  featuredIds = picks.map(p => p.id);

  const grid = document.getElementById('featured-grid');
  if (!grid) return;

  grid.innerHTML = picks.map((photo, i) => `
    <div class="featured-item" data-id="${photo.id}">
      <img src="${photo.thumbnail || photo.url}" alt="${localizedPhotoAlt(photo)}" width="${photo.width || 800}" height="${photo.height || 600}" loading="lazy" />
      <div class="featured-item-overlay">
        <span class="featured-item-title">${localizedPhotoTitle(photo)}</span>
      </div>
    </div>
  `).join('');

  grid.querySelectorAll('.featured-item').forEach(item => {
    const photo = allPhotos.find(p => String(p.id) === String(item.dataset.id));
    const title = localizedPhotoTitle(photo);
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.setAttribute('aria-label', `${title} — ${t('gallery.item.aria')}`);

    const openFeaturedItem = () => {
      const id = item.dataset.id;
      filteredPhotos = [...allPhotos];
      displayedCount = Math.min(PAGE_SIZE, filteredPhotos.length);
      const idx = filteredPhotos.findIndex(p => p.id === id);
      if (idx !== -1) openLightbox(idx);
    };

    item.addEventListener('click', openFeaturedItem);
    item.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      e.preventDefault();
      openFeaturedItem();
    });
  });

  const bestCount = allPhotos.filter(p => featuredIds.includes(p.id)).length;
  const cta = document.createElement('div');
  cta.className = 'featured-cta-wrap';
  cta.innerHTML = `<button class="featured-cta-btn" id="featured-cta-btn">${t('featured.cta')} <span class="filter-count">${bestCount}</span></button>`;
  grid.parentElement.appendChild(cta);
  cta.querySelector('#featured-cta-btn').addEventListener('click', () => {
    document.getElementById('gallery')?.scrollIntoView({ behavior: 'smooth' });
    setTimeout(() => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      const bestBtn = document.querySelector('.filter-btn-best');
      if (bestBtn) bestBtn.classList.add('active');
      applyFilters();
    }, 600);
  });
}

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(31, h) + s.charCodeAt(i) | 0;
  return h >>> 0;
}

// ===== SEARCH =====
function initSearch() {
  const input = document.getElementById('gallery-search');
  if (!input) return;
  let debounceTimer;
  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(applyFilters, 200);
  });
}

function getActiveCategory() {
  const active = document.querySelector('.filter-btn.active');
  if (!active) return { cat: 'all', parent: null };
  return { cat: active.dataset.cat || 'all', parent: active.dataset.parent || null };
}

function applyFilters() {
  clearExperienceSelection();
  const query = (document.getElementById('gallery-search')?.value || '').trim().toLowerCase();
  const { cat, parent } = getActiveCategory();

  let pool = allPhotos.filter(p => {
    let matchCat;
    if (cat === 'all') {
      matchCat = true;
    } else if (cat === 'best') {
      matchCat = featuredIds.includes(p.id);
    } else if (cat === 'new') {
      matchCat = isNew(p);
    } else if (cat === 'sale') {
      matchCat = isOnSale(p);
    } else if (cat === 'wishlist') {
      matchCat = getWishlist().has(p.id);
    } else if (parent) {
      // תת-קטגוריה ספציפית
      matchCat = p.category === cat && p.parent_category === parent;
    } else {
      matchCat = p.category === cat && !p.parent_category;
    }
    const matchSearch = !query || (p.title || '').toLowerCase().includes(query);
    return matchCat && matchSearch;
  });

  const onHomepage = !!document.getElementById('featured-grid');
  if (onHomepage && cat === 'best' && !query) {
    // בדף הבית: "מובחרות" = גריד מועדפות קומפקטי
    isHomePreview = true;
    filteredPhotos = buildHomePreview();
    displayedCount = filteredPhotos.length;
  } else {
    isHomePreview = false;
    const withOrder    = pool.filter(p => p.sort_order != null).sort((a, b) => a.sort_order - b.sort_order);
    const withoutOrder = pool.filter(p => p.sort_order == null).sort(() => Math.random() - 0.5);
    filteredPhotos = [...withOrder, ...withoutOrder];
    displayedCount = Math.min(PAGE_SIZE, filteredPhotos.length);
  }

  // עדכון כותרת הסקציה
  const ctxLabel = document.getElementById('gallery-context-label');
  if (ctxLabel) {
    if (isHomePreview) {
      ctxLabel.textContent = getLang() === 'en' ? 'My Picks' : 'הבחירות שלי';
    } else {
      const catName = cat === 'best' ? t('gallery.filter.best')
                    : cat === 'new'  ? t('gallery.filter.new')
                    : cat === 'sale' ? t('gallery.filter.sale')
                    : getCategoryLabel(cat);
      ctxLabel.textContent = catName;
    }
  }

  // On homepage: animated toggle between featured grid and masonry gallery
  setHomeView(isHomePreview);

  renderGallery();
}

function setHomeView(showFeatured) {
  const featuredSec = document.getElementById('featured');
  const galleryWrap = document.getElementById('gallery-grid-wrap');
  if (!featuredSec && !galleryWrap) return;

  const from = showFeatured ? galleryWrap : featuredSec;
  const to   = showFeatured ? featuredSec : galleryWrap;

  if (from && from.style.display !== 'none') {
    from.style.opacity = '0';
    setTimeout(() => { from.style.display = 'none'; }, 170);
  }
  if (to && to.style.display === 'none') {
    to.style.opacity = '0';
    to.style.display = '';
    requestAnimationFrame(() => requestAnimationFrame(() => { to.style.opacity = '1'; }));
  }
}

// ===== FILTERS =====
function initFilters() {
  const bar = document.getElementById('filter-bar');
  if (!bar) return;

  const newCount = allPhotos.filter(isNew).length;
  const saleCount = allPhotos.filter(isOnSale).length;
  const bestCount = allPhotos.filter(p => featuredIds.includes(p.id)).length;
  const newBadgeBtn = newCount > 0 ? `<button class="filter-btn filter-btn-new" data-cat="new">✦ ${t('gallery.filter.new')} <span class="filter-count">${newCount}</span></button>` : '';
  const saleBadgeBtn = saleCount > 0 ? `<button class="filter-btn filter-btn-sale" data-cat="sale">🏷 ${t('gallery.filter.sale')} <span class="filter-count">${saleCount}</span></button>` : '';
  const bestBadgeBtn = bestCount > 0 ? `<button class="filter-btn filter-btn-best" data-cat="best">⭐ ${t('gallery.filter.best')} <span class="filter-count">${bestCount}</span></button>` : '';

  const isHomepage = !!document.getElementById('featured-grid');

  // שורה 1: פילטרים מיוחדים — בדף הבית BEST OF פעיל כברירת מחדל
  let row1 = `<div class="filter-row filter-row-special">
    <button class="filter-btn${isHomepage ? '' : ' active'}" data-cat="all">${t('gallery.filter.all')} <span class="filter-count">${allPhotos.length}</span></button>${bestBadgeBtn.replace('class="filter-btn', `class="filter-btn${isHomepage ? ' active' : ''}`)}${newBadgeBtn}${saleBadgeBtn}
  </div>`;

  const esc = s => s.replace(/"/g, '&quot;');

  // שורה 2: גלריות ראשיות + קבוצה אחת של מקומות בעולם
  const primaryCats = PRIMARY_GALLERY_ORDER.filter(cat => allPhotos.some(p => p.category === cat));
  const locationCats = [...LOCATION_CATEGORIES]
    .filter(cat => allPhotos.some(p => p.category === cat))
    .sort((a, b) => getCategoryLabel(a).localeCompare(getCategoryLabel(b), getLang() === 'he' ? 'he' : 'en'));
  const styleCats = STYLE_FILTER_ORDER.filter(cat => allPhotos.some(p => p.category === cat));

  let row2 = '<div class="filter-row filter-row-cats">';
  row2 += `<span class="filter-taxonomy-label">${t('gallery.filter.galleries')}</span>`;
  primaryCats.forEach(cat => {
    const count = allPhotos.filter(p => p.category === cat).length;
    row2 += `<button class="filter-btn" data-cat="${esc(cat)}">${getCategoryLabel(cat)} <span class="filter-count">${count}</span></button>`;
  });

  const locationCount = allPhotos.filter(p => LOCATION_CATEGORIES.has(p.category)).length;
  if (locationCats.length) {
    const parent = 'מקומות בעולם';
    row2 += `<div class="filter-group">
      <button class="filter-btn filter-group-btn" data-parent="${esc(parent)}">
        ${getCategoryLabel(parent)} <span class="filter-count">${locationCount}</span> <span class="filter-arrow">▾</span>
      </button>
      <div class="filter-group-sub" style="display:none">`;
    locationCats.forEach(sub => {
      const count = allPhotos.filter(p => p.category === sub).length;
      row2 += `<button class="filter-btn filter-sub-btn" data-cat="${esc(sub)}" data-parent="${esc(parent)}">${getCategoryLabel(sub)} <span class="filter-count">${count}</span></button>`;
    });
    row2 += '</div></div>';
  }
  row2 += '</div>';

  // שורה 3: style filters — these remain searchable collections, not top-level galleries.
  let row3 = '';
  if (styleCats.length) {
    row3 = '<div class="filter-row filter-row-styles">';
    row3 += `<span class="filter-taxonomy-label">${t('gallery.filter.styles')}</span>`;
    styleCats.forEach(cat => {
      const count = allPhotos.filter(p => p.category === cat).length;
      row3 += `<button class="filter-btn filter-btn-style" data-cat="${esc(cat)}">${getCategoryLabel(cat)} <span class="filter-count">${count}</span></button>`;
    });
    row3 += '</div>';
  }

  bar.innerHTML = row1 + row2 + row3;

  // הזרקת שדה חיפוש מעל הפילטרים (פעם אחת בלבד)
  if (!document.getElementById('gallery-search')) {
    const wrap = document.createElement('div');
    wrap.className = 'gallery-search-wrap';
    const inp = document.createElement('input');
    inp.id = 'gallery-search';
    inp.type = 'search';
    inp.className = 'gallery-search';
    inp.setAttribute('aria-label', t('gallery.search.aria'));
    inp.placeholder = t('gallery.search.placeholder');
    wrap.appendChild(inp);
    bar.parentElement.insertBefore(wrap, bar);
  } else {
    const inp = document.getElementById('gallery-search');
    inp.placeholder = t('gallery.search.placeholder');
    inp.setAttribute('aria-label', t('gallery.search.aria'));
  }

  // לחיצה על כפתור רגיל
  bar.querySelectorAll('.filter-btn:not(.filter-group-btn)').forEach(btn => {
    btn.addEventListener('click', () => {
      bar.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const cat = btn.dataset.cat;
      window.trackUxEvent?.('gallery_filter', { filter: cat || 'all' });
      if (cat && cat !== 'all') {
        history.replaceState(null, '', '#filter-' + cat);
      } else {
        history.replaceState(null, '', window.location.pathname);
      }
      localStorage.setItem('gallery_filter', JSON.stringify({ cat: cat || 'all', parent: btn.dataset.parent || null }));
      applyFilters();
    });
  });

  // שחזור פילטר אחרון מ-localStorage (רק מחוץ לדף הבית; hash מנצח)
  if (!isHomepage && !window.location.hash.startsWith('#filter-')) {
    try {
      const saved = JSON.parse(localStorage.getItem('gallery_filter'));
      if (saved && saved.cat && saved.cat !== 'all') {
        const sel = saved.parent
          ? `.filter-btn[data-cat="${saved.cat}"][data-parent="${saved.parent}"]`
          : `.filter-btn[data-cat="${saved.cat}"]:not([data-parent])`;
        const savedBtn = bar.querySelector(sel);
        if (savedBtn) {
          bar.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
          savedBtn.classList.add('active');
          applyFilters();
        }
      }
    } catch (e) { /* localStorage בלתי-זמין */ }
  }

  // לחיצה על כפתור קבוצה — פתח/סגור תפריט
  bar.querySelectorAll('.filter-group-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const sub = btn.nextElementSibling;
      const isOpen = sub.style.display !== 'none';
      // סגור כל שאר הקבוצות
      bar.querySelectorAll('.filter-group-sub').forEach(s => s.style.display = 'none');
      bar.querySelectorAll('.filter-group-btn .filter-arrow').forEach(a => a.textContent = '▾');
      if (!isOpen) {
        sub.style.display = 'flex';
        btn.querySelector('.filter-arrow').textContent = '▴';
      }
    });
  });
}

// ===== INFINITE SCROLL =====
function initInfiniteScroll() {
  const sentinel = document.getElementById('gallery-sentinel');
  if (!sentinel) return;
  const io = new IntersectionObserver(entries => {
    if (!entries[0].isIntersecting) return;
    if (displayedCount >= filteredPhotos.length) return;
    displayedCount = Math.min(displayedCount + PAGE_SIZE, filteredPhotos.length);
    renderGallery(true);
  }, { rootMargin: '200px' });
  io.observe(sentinel);
}

// ===== LIGHTBOX =====
function initLightbox() {
  const lb = document.getElementById('lightbox');
  if (!lb) return;

  initInfiniteScroll();

  const lbImg = document.getElementById('lb-img');
  if (lbImg) {
    lbImg.setAttribute('draggable', 'false');
    lbImg.addEventListener('contextmenu', e => e.preventDefault());
  }

  document.getElementById('lb-close').addEventListener('click', closeLightbox);
  document.getElementById('lb-prev').addEventListener('click', () => { stopSlideshow(); navigateLightbox(-1); });
  document.getElementById('lb-next').addEventListener('click', () => { stopSlideshow(); navigateLightbox(1); });
  lb.addEventListener('click', e => { if (e.target === lb) closeLightbox(); });

  // Buy button
  const buyBtn = document.getElementById('lb-buy');
  if (buyBtn) {
    buyBtn.addEventListener('click', () => openBuyModal(filteredPhotos[currentIndex]));
  }
  // A WhatsApp click is contact *intent*, not a verified lead or sale.
  // The existing generic photo_contact_click event remains intact.
  document.getElementById('lb-contact')?.addEventListener('click', () => {
    const photo = window._currentLightboxPhoto;
    if (!photo || !activeExperiencePath || !filteredPhotos.some(p => String(p.id) === String(photo.id))) return;
    window.trackUxEvent?.('experience_contact_click', { label: activeExperiencePath, photo_id: String(photo.id) });
    window.trackUxEvent?.(`experience_${activeExperiencePath}_contact_click`, { photo_id: String(photo.id) });
  });

  PrintShop.init();

  // ===== WALL MOCKUP =====
  const wallModal   = document.getElementById('wall-modal');
  const wallImg     = document.getElementById('wall-img');
  const wallLabel   = document.getElementById('wall-label');

  function openWallMockup(photo, origin = 'lightbox') {
    wallImg.src = getLightboxUrl(photo.url);
    wallImg.alt = localizedPhotoAlt(photo);
    wallLabel.textContent = localizedPhotoTitle(photo);
    wallModal.classList.add('open');
    document.body.style.overflow = 'hidden';
    openModalA11y(wallModal, '#wall-modal-close');
    const isExperiencePhoto = origin === 'lightbox'
      && activeExperiencePath
      && filteredPhotos.some(p => String(p.id) === String(photo.id));
    window.trackUxEvent?.('wall_preview_open', {
      source: isExperiencePhoto ? 'experience' : origin,
      label: isExperiencePhoto ? activeExperiencePath : '',
      photo_id: String(photo.id),
    });
    if (isExperiencePhoto) {
      window.trackUxEvent?.(`experience_${activeExperiencePath}_wall_open`, { photo_id: String(photo.id) });
    }
  }
  function closeWallMockup() {
    wallModal.classList.remove('open');
    document.body.style.overflow = '';
    closeModalA11y(wallModal);
  }

  // The editorial CTA opens the exact same wall-preview control, not checkout.
  document.getElementById('lb-experience-wall')?.addEventListener('click', () => {
    document.getElementById('lb-wall')?.click();
  });
  document.getElementById('lb-wall').addEventListener('click', () => {
    const photo = window._currentLightboxPhoto;
    if (photo) openWallMockup(photo);
  });
  document.getElementById('wall-modal-close').addEventListener('click', closeWallMockup);
  wallModal.addEventListener('click', e => { if (e.target === wallModal) closeWallMockup(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && wallModal.classList.contains('open')) closeWallMockup(); });

  document.getElementById('wps-preview-btn').addEventListener('click', () => {
    const weekPhoto = allPhotos.find(p => p.is_week_photo);
    if (weekPhoto) openWallMockup(weekPhoto, 'weekly_photo');
  });

  document.getElementById('wall-color-picker').addEventListener('input', e => {
    wallModal.style.background = e.target.value;
  });

  // Back to gallery button (mobile)
  const backBtn = document.getElementById('lb-back');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      closeLightbox();
      document.getElementById('gallery')?.scrollIntoView({ behavior: 'smooth' });
    });
  }

  // Buy modal
  initBuyModal();

  // Slideshow
  const ssBtn = document.getElementById('lb-slideshow');
  if (ssBtn) {
    ssBtn.addEventListener('click', () => {
      if (slideshowTimer) { stopSlideshow(); } else { startSlideshow(); }
    });
  }

  // Zoom on image click
  const img = document.getElementById('lb-img');
  if (img) {
    img.addEventListener('click', () => {
      isZoomed = !isZoomed;
      img.classList.toggle('zoomed', isZoomed);
    });
  }

  document.addEventListener('keydown', e => {
    if (!lb.classList.contains('open')) return;
    if (e.key === 'Escape') { if (isZoomed) { isZoomed = false; img.classList.remove('zoomed'); } else { closeLightbox(); } }
    if (e.key === 'ArrowRight') { stopSlideshow(); navigateLightbox(-1); }
    if (e.key === 'ArrowLeft') { stopSlideshow(); navigateLightbox(1); }
    if (e.key === ' ') { e.preventDefault(); slideshowTimer ? stopSlideshow() : startSlideshow(); }
  });

  // Touch swipe support
  // The photo follows the finger 1:1; on release the flick velocity is projected forward (same
  // exponential-decay formula as scroll deceleration) so a short fast flick still turns the page.
  let swipe = null;
  let swipeBusy = false;
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const project = (v /* px/ms */) => v * 1000 / 1000 * 0.998 / (1 - 0.998);
  const slideImg = (x, ms, ease) => {
    img.style.transition = x === null ? '' : ms ? `transform ${ms}ms ${ease}, opacity ${ms}ms ease` : 'none';
    img.style.transform = x === null ? '' : `translateX(${x}px)`;
  };
  lb.addEventListener('touchstart', e => {
    if (swipeBusy || isZoomed || e.touches.length !== 1 || e.target.closest('button, a, input, select, textarea')) { swipe = null; return; }
    const t = e.touches[0];
    swipe = { x: t.clientX, y: t.clientY, dx: 0, active: false, samples: [[t.clientX, e.timeStamp]] };
  }, { passive: true });
  lb.addEventListener('touchmove', e => {
    if (!swipe) return;
    const t = e.touches[0];
    const dx = t.clientX - swipe.x, dy = t.clientY - swipe.y;
    if (!swipe.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; } // vertical: let the info panel scroll
      if (Math.abs(dx) < 10) return; // small hysteresis before committing to a horizontal swipe
      swipe.active = true;
      swipe.x += dx > 0 ? 10 : -10; // start tracking from the commit point so the photo doesn't jump
    }
    swipe.dx = t.clientX - swipe.x;
    swipe.samples.push([t.clientX, e.timeStamp]);
    if (swipe.samples.length > 6) swipe.samples.shift();
    slideImg(swipe.dx, 0);
  }, { passive: true });
  const endSwipe = e => {
    if (!swipe) return;
    const s = swipe; swipe = null;
    if (!s.active) return;
    const first = s.samples[0], last = s.samples[s.samples.length - 1];
    const v = last[1] > first[1] ? (last[0] - first[0]) / (last[1] - first[1]) : 0;
    const landing = s.dx + project(v);
    const commit = e.type === 'touchend' && (Math.abs(s.dx) > 50 || Math.abs(landing) > 120) && Math.sign(landing || s.dx) === Math.sign(s.dx || landing);
    const dur = reduceMotion() ? 0 : 1;
    if (!commit) { slideImg(0, dur * 300, 'cubic-bezier(.2,.8,.2,1)'); setTimeout(() => slideImg(null, 0), dur * 300 + 20); return; }
    const dir = (landing || s.dx) < 0 ? 1 : -1; // finger moved left = next photo (unchanged behaviour)
    const off = Math.sign(landing || s.dx) * window.innerWidth * 0.6;
    swipeBusy = true;
    stopSlideshow();
    slideImg(off, dur * 160, 'ease-in');
    img.style.opacity = '0';
    setTimeout(() => {
      currentIndex = (currentIndex + dir + filteredPhotos.length) % filteredPhotos.length;
      openLightbox(currentIndex);
      slideImg(-off * 0.25, 0); // enter from the opposite side, then settle
      void img.offsetWidth;
      slideImg(0, dur * 300, 'cubic-bezier(.2,.8,.2,1)');
      setTimeout(() => { slideImg(null, 0); img.style.transition = ''; swipeBusy = false; }, dur * 300 + 20);
    }, dur * 160);
  };
  lb.addEventListener('touchend', endSwipe);
  lb.addEventListener('touchcancel', endSwipe);
}

function startSlideshow() {
  const btn = document.getElementById('lb-slideshow');
  if (btn) btn.textContent = t('lb.slideshow.stop');
  slideshowTimer = setInterval(() => navigateLightbox(1), 3000);
}

function stopSlideshow() {
  clearInterval(slideshowTimer);
  slideshowTimer = null;
  const btn = document.getElementById('lb-slideshow');
  if (btn) btn.textContent = t('lb.slideshow.start');
}

function getGalleryThumbUrl(url) {
  if (!url) return url;
  // Google Drive — cap at 600px for grid
  const driveMatch = url.match(/[?&]id=([\w-]+)/);
  if (driveMatch && url.includes('drive.google.com')) {
    return `https://drive.google.com/thumbnail?id=${driveMatch[1]}&sz=w600`;
  }
  // Google Photos / lh3 — replace or append width param
  if (url.includes('lh3.googleusercontent.com')) {
    return url.replace(/=w\d+(-h\d+)?$/, '').replace(/=s\d+$/, '') + '=w600';
  }
  return url;
}

function getLightboxUrl(url) {
  const match = url.match(/[?&]id=([\w-]+)/);
  if (match && url.includes('drive.google.com')) {
    return `https://drive.google.com/thumbnail?id=${match[1]}&sz=w1600`;
  }
  return url;
}

// Short, catalog-grounded editorial captions for a limited visual pilot.
// No personal shooting memories, invented locations, prices or extra photo API calls.
const EXPERIENCE_EDITORIAL_CAPTIONS = Object.freeze({
  '1fb50756-c5db-4885-9923-a933b44d4064': { he: "מקרוב, האבקנים הצהובים הופכים את מרכז הפרח לעולם בפני עצמו. עומק השדה הרדוד מזמין להתעכב על פרט אחד קטן.", en: "Up close, the yellow stamens become a world of their own. Shallow depth of field invites a closer look at one small detail." },
  '656e9748-85cc-4f86-9784-0a8fec03caa5': { he: "שכבות של ורוד, שמנת וזהב נפגשות בפריים צפוף ועדין. לפעמים היופי נמצא דווקא במה שמגלים כשמתקרבים.", en: "Layers of pink, cream and gold meet in a delicate close-up. Sometimes beauty reveals itself when we come closer." },
  '6831fae6-c904-4e91-b0a9-3eba4b7f3b73': { he: "ורד ורוד בפריחה מלאה ממלא את הפריים ברכות של עלי הכותרת. הזמנה להתבונן בצבע ובמרקם בלי למהר.", en: "A pink rose in full bloom fills the frame with the softness of its petals. An invitation to linger over color and texture." },
  'b6f3a48e-f597-4428-9153-aaa52e519a5a': { he: "זרעים עדינים ותאורה רכה יוצרים כמעט רישום של הטבע. לפעמים הפרטים הקטנים הם הסיפור כולו.", en: "Delicate seeds in soft light look almost like a drawing made by nature. Sometimes the smallest details tell the whole story." },
  '20d72bb3-e052-4338-aa68-2d95133cbb08': { he: "האגם משקף את היער ואת גוני הסתיו, והנוף כולו נדמה שקט. רגע שאפשר לשוב אליו במבט.", en: "The lake reflects the forest and its autumn colors in a quiet scene. A moment to return to, even with just a glance." },
  '749ce210-a5a6-45c3-8c7f-e45a13b925b6': { he: "ערפל בוקר עוטף את השדה, וקרני שמש חודרות מבעד לעננים. האור מגלה רק חלק מהנוף ומשאיר מקום לדמיון.", en: "Morning mist wraps around a field as sunlight filters through the clouds. The light reveals only part of the scene, leaving room for imagination." },
  '1TCAfgJ9pl3T0G8RRtIAa5_0FOoxXrjso': { he: "מעגל של אור זהוב נרשם בחשכת הלילה מתנועת צמר פלדה. כאן התנועה עצמה הופכת לציור.", en: "A golden circle of light is drawn into the night by spinning steel wool. Here, movement becomes the artwork." },
  '1rVBJnzQ8onOOR-qQHUzuK6zr_dMd_vHN': { he: "חווה כפרית, בעלי חיים ושדות ירוקים בגאורגיה נפרשים לאורך העמק. נוף שאפשר לתת למבט לשוטט בו.", en: "A rural farm, animals and green fields stretch across a valley in Georgia. A landscape where the eye can wander." }
});

function renderExperienceEditorialCaption(photo) {
  const box = document.getElementById('lb-experience-story');
  const textEl = document.getElementById('lb-experience-story-text');
  if (!box || !textEl) return false;
  const caption = photo && EXPERIENCE_EDITORIAL_CAPTIONS[String(photo.id)];
  const available = experiencePublicGalleryVerified && photo
    && allPhotos.some(p => String(p.id) === String(photo.id));
  if (!available || !caption) {
    textEl.textContent = '';
    box.hidden = true;
    return false;
  }
  textEl.textContent = caption[getLang() === 'en' ? 'en' : 'he'];
  box.hidden = false;
  return true;
}

function openLightbox(idx) {
  currentIndex = idx;
  const photo = filteredPhotos[idx];
  if (!photo) return;
  const img = document.getElementById('lb-img');
  const spinner = document.getElementById('lb-spinner');
  img.style.opacity = '0';
  spinner.style.display = 'block';
  img.onload = () => {
    spinner.style.display = 'none';
    img.style.opacity = '1';
  };
  window._currentLightboxPhoto = photo;
  img.src = getLightboxUrl(photo.thumbnail || photo.url);
  img.alt = localizedPhotoAlt(photo);
  document.getElementById('lb-title').textContent = localizedPhotoTitle(photo);
  const catEl = document.getElementById('lb-cat');
  catEl.textContent = getCategoryLabel(photo.category);
  catEl.className = 'lb-cat-link';
  catEl.onclick = () => {
    closeLightbox();
    const btn = document.querySelector(`.filter-btn[data-cat="${photo.category}"]`);
    if (btn) { btn.click(); }
    document.getElementById('gallery')?.scrollIntoView({ behavior: 'smooth' });
  };
  document.getElementById('lb-counter').textContent = `${idx + 1} / ${filteredPhotos.length}`;
  const descEl = document.getElementById('lb-desc');
  const descText = localizedPhotoDescription(photo);
  descEl.textContent = descText || '';
  const hasEditorialCaption = renderExperienceEditorialCaption(photo);
  // Show one clear story, not two repetitive paragraphs in a small mobile lightbox.
  descEl.style.display = !hasEditorialCaption && descText ? 'block' : 'none';

  // Progress bar
  const progress = document.getElementById('lb-progress');
  if (progress) progress.style.width = `${((idx + 1) / filteredPhotos.length) * 100}%`;

  // EXIF
  const exifEl = document.getElementById('lb-exif');
  if (exifEl) {
    const e = photo.exif;
    if (e && Object.keys(e).length) {
      const chips = [];
      if (e.camera) chips.push(`<span class="lb-exif-chip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="6" width="20" height="14" rx="1.5"/><circle cx="12" cy="13" r="3.5"/><path d="M8 6l1.5-3h5L16 6" stroke-linecap="round"/></svg>${e.camera}</span>`);
      if (e.focal) chips.push(`<span class="lb-exif-chip">${Math.round(e.focal)}mm</span>`);
      if (e.aperture) chips.push(`<span class="lb-exif-chip">f/${e.aperture}</span>`);
      if (e.shutter) chips.push(`<span class="lb-exif-chip">${e.shutter < 1 ? '1/' + Math.round(1 / e.shutter) : e.shutter}s</span>`);
      if (e.iso) chips.push(`<span class="lb-exif-chip">ISO ${e.iso}</span>`);
      exifEl.innerHTML = chips.join('');
      exifEl.classList.toggle('hidden', chips.length === 0);
    } else {
      exifEl.classList.add('hidden');
    }
  }

  // Redbubble products for this specific photo
  const rbEl = document.getElementById('lb-rb-products');
  const rbTrack = document.getElementById('lb-rb-track');
  if (rbEl && rbTrack) {
    let rbProducts = [];
    try { rbProducts = photo.redbubble_products ? JSON.parse(photo.redbubble_products) : []; } catch (_) {}
    if (isThirdPartyArt(photo)) rbProducts = [];
    if (rbProducts.length) {
      const rbTypeFromUrl = (url) => {
        const m = url.match(/\/i\/([a-z0-9-]+)\//);
        if (!m) return '';
        return m[1].split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      };
      const rbDesignId = rbProducts[0].url.match(/\/(\d+)\/[^/]+\/?$/)?.[1];
      const rbIndexUrl = rbDesignId
        ? `https://www.redbubble.com/shop/ap/${rbDesignId}`
        : 'https://www.redbubble.com/people/erezphoto/shop';
      const rbIsEn = (localStorage.getItem('lang') || 'he') === 'en';
      const rbAllLabel = rbIsEn ? 'See all →' : 'כל המוצרים ←';
      rbTrack.innerHTML = rbProducts.map(p => {
        const label = rbTypeFromUrl(p.url) || p.name || '';
        return `<a class="lb-rb-item" href="${p.url}" target="_blank" rel="noopener sponsored">
          <img src="${p.image}" alt="${p.name || label}" loading="lazy" />
          <span>${label}</span>
        </a>`;
      }).join('') + `<a class="lb-rb-item lb-shop-all" href="${rbIndexUrl}" target="_blank" rel="noopener sponsored">
          <span class="lb-shop-all-label">${rbAllLabel}</span>
        </a>`;
      rbEl.classList.remove('hidden');
    } else {
      rbEl.classList.add('hidden');
    }
  }

  // Zazzle products for this specific photo
  const zzEl = document.getElementById('lb-zz-products');
  const zzTrack = document.getElementById('lb-zz-track');
  if (zzEl && zzTrack) {
    let zzProducts = [];
    try { zzProducts = photo.zazzle_products ? JSON.parse(photo.zazzle_products) : []; } catch (_) {}
    if (isThirdPartyArt(photo)) zzProducts = [];
    if (zzProducts.length) {
      const zzIsEn = (localStorage.getItem('lang') || 'he') === 'en';
      const zzAllLabel = zzIsEn ? 'See all →' : 'כל המוצרים ←';
      zzTrack.innerHTML = zzProducts.map(p =>
        `<a class="lb-zz-item" href="${p.url}" target="_blank" rel="noopener sponsored">
          <img src="${p.image}" alt="${p.name || ''}" loading="lazy" />
          <span>${p.name || ''}</span>
        </a>`
      ).join('') + `<a class="lb-zz-item lb-shop-all" href="https://www.zazzle.com/store/amitphotos/products" target="_blank" rel="noopener sponsored">
          <span class="lb-shop-all-label">${zzAllLabel}</span>
        </a>`;
      zzEl.classList.remove('hidden');
    } else {
      zzEl.classList.add('hidden');
    }
  }

  // Related photos from same category
  const relatedEl = document.getElementById('lb-related');
  const relatedTrack = document.getElementById('lb-related-track');
  if (relatedEl && relatedTrack) {
    const related = allPhotos.filter(p => p.category === photo.category && p.id !== photo.id).slice(0, 10);
    if (related.length >= 2) {
      relatedTrack.innerHTML = related.map(p => {
        const relIdx = filteredPhotos.findIndex(x => x.id === p.id);
        const src = p.thumbnail || p.url;
        const thumbSrc = src?.startsWith('/photos/') ? src + '?w=150' : src;
        return `<div class="lb-related-thumb" data-id="${p.id}" data-idx="${relIdx}">
          <img src="${thumbSrc}" alt="${localizedPhotoAlt(p)}" width="${p.width || 800}" height="${p.height || 600}" loading="lazy" />
        </div>`;
      }).join('');
      relatedTrack.querySelectorAll('.lb-related-thumb').forEach(t => {
        t.addEventListener('click', () => {
          const ridx = parseInt(t.dataset.idx);
          if (ridx >= 0) { openLightbox(ridx); return; }
          // photo not in current filtered set — add it and open
          const p = allPhotos.find(x => x.id === t.dataset.id);
          if (p) { filteredPhotos.push(p); openLightbox(filteredPhotos.length - 1); }
        });
      });
      relatedEl.classList.remove('hidden');
    } else {
      relatedEl.classList.add('hidden');
    }
  }

  // Download button — עם הגנת סיסמה
  const dlBtn = document.getElementById('lb-download');
  if (dlBtn) {
    dlBtn.onclick = (e) => {
      e.preventDefault();
      const driveMatch = photo.url.match(/[?&]id=([\w-]+)/);
      if (!driveMatch) { window.open(photo.url, '_blank'); return; }
      const fileId = driveMatch[1];
      const pwd = prompt(t('lb.password.prompt'));
      if (!pwd) return;
      fetch('/functions/download', {
        method: 'POST',
        body: JSON.stringify({ password: pwd, fileId }),
      }).then(r => r.json()).then(data => {
        if (data.url) {
          window.open(data.url, '_blank');
        } else {
          alert(t('lb.password.wrong'));
        }
      }).catch(() => alert(t('lb.error')));
    };
    dlBtn.href = '#';
  }

  // Share buttons — use /photo/{id} so bots get dynamic OG tags
  const shareUrl = window.location.origin + '/photo/' + photo.id;
  const hashUrl  = window.location.href.split('#')[0] + '#photo-' + photo.id;
  const waBtn = document.getElementById('lb-share-wa');
  if (waBtn) waBtn.href = `https://api.whatsapp.com/send?text=${encodeURIComponent(localizedPhotoTitle(photo) + ' — ' + shareUrl)}`;

  const contactBtn = document.getElementById('lb-contact');
  if (contactBtn) {
    const contactMessage = getLang() === 'en'
      ? `Hi Amit, I'd like details about the photograph "${localizedPhotoTitle(photo)}".\nPhoto ID: ${photo.id}\nLink: ${shareUrl}\nIntended use: personal use.`
      : `היי עמית, אשמח לקבל פרטים על הצילום "${photo.title}".\nמזהה צילום: ${photo.id}\nקישור: ${shareUrl}\nהשימוש המתוכנן: אישי בלבד.`;
    contactBtn.href = `https://wa.me/972503333227?text=${encodeURIComponent(contactMessage)}`;
    contactBtn.dataset.analyticsPhotoId = String(photo.id || '');
  }

  const fbBtn = document.getElementById('lb-share-fb');
  if (fbBtn) fbBtn.href = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`;

  const pinBtn = document.getElementById('lb-share-pin');
  if (pinBtn) {
    const imgUrl = window.location.origin + '/photos/' + photo.id + '.jpg';
    pinBtn.href = `https://pinterest.com/pin/create/button/?url=${encodeURIComponent(shareUrl)}&media=${encodeURIComponent(photo.url || imgUrl)}&description=${encodeURIComponent(localizedPhotoTitle(photo) + (localizedPhotoDescription(photo) ? ' — ' + localizedPhotoDescription(photo) : '') + (getLang() === 'en' ? ' | Amit Erez Photography' : ' | עמית ארז צילום'))}`;
  }

  const copyBtn = document.getElementById('lb-copy-link');
  if (copyBtn) {
    copyBtn.onclick = () => {
      navigator.clipboard.writeText(shareUrl).then(() => {
        const orig = copyBtn.textContent;
        copyBtn.textContent = t('lb.copied');
        setTimeout(() => { copyBtn.textContent = orig; }, 2000);
      });
    };
  }

  // Update meta tags for sharing
  const photoThumb = photo.thumbnail || photo.url;
  document.querySelector('meta[property="og:title"]')?.setAttribute('content', `${localizedPhotoTitle(photo)} — ${getLang() === 'en' ? 'Amit Erez' : 'עמית ארז'}`);
  document.querySelector('meta[property="og:description"]')?.setAttribute('content', localizedPhotoDescription(photo) || (getLang() === 'en' ? 'Fine art photograph from Amit Erez Photography' : 'תמונה אמנותית מגלריית עמית ארז'));
  document.querySelector('meta[property="og:image"]')?.setAttribute('content', photoThumb);
  document.querySelector('meta[property="og:url"]')?.setAttribute('content', shareUrl);

  // URL hash for direct sharing
  history.replaceState(null, '', '#photo-' + photo.id);

  // Buy / Print button visibility per photo
  const lbBuy   = document.getElementById('lb-buy');
  const lbPrint = document.getElementById('lb-print');
  if (lbBuy)   lbBuy.style.display   = canBuy(photo) ? '' : 'none';
  if (lbPrint) lbPrint.style.display = canBuy(photo) ? '' : 'none';
  const priceHint = document.getElementById('lb-price-hint');
  if (priceHint && canBuy(photo)) {
    const minPrice = getEffectivePrice(photo.id, 'small');
    priceHint.textContent = `— ${t('gallery.price.from')}${formatPrice(minPrice)}`;
  } else if (priceHint) {
    priceHint.textContent = '';
  }

  const lightboxEl = document.getElementById('lightbox');
  lightboxEl.classList.add('open');
  document.body.style.overflow = 'hidden';
  openModalA11y(lightboxEl, '#lb-close');
  trackEvent('photo_view', photo);
  if (activeExperiencePath && filteredPhotos.some(p => String(p.id) === String(photo.id))) {
    window.trackUxEvent?.('experience_photo_view', { label: activeExperiencePath, photo_id: String(photo.id) });
    window.trackUxEvent?.(`experience_${activeExperiencePath}_photo_view`, { photo_id: String(photo.id) });
  }
}

function closeLightbox() {
  stopSlideshow();
  isZoomed = false;
  const img = document.getElementById('lb-img');
  if (img) img.classList.remove('zoomed');
  const lightboxEl = document.getElementById('lightbox');
  lightboxEl.classList.remove('open');
  document.body.style.overflow = '';
  closeModalA11y(lightboxEl);
  history.replaceState(null, '', window.location.pathname + window.location.search);
}

function navigateLightbox(dir) {
  // reset zoom
  isZoomed = false;
  const img = document.getElementById('lb-img');
  if (img) img.classList.remove('zoomed');

  // fade out then switch
  if (img) img.style.opacity = '0';
  setTimeout(() => {
    currentIndex = (currentIndex + dir + filteredPhotos.length) % filteredPhotos.length;
    openLightbox(currentIndex);
  }, 200);
}

// ===== DEEP LINK — פתיחה לפי hash =====
// תמונה כפולה שהוסתרה (photos.duplicate_of ב-D1) עדיין מקושרת מפינים ופוסטים ישנים.
// אם המזהה לא בגלריה, שואלים את השרת לאיזה עותק הוא הפך ופותחים אותו במקומו.
let photoAliasTried = false;
function handleInitialHash() {
  // Puzzle discount: ?photo=ID&discount=puzzle
  const urlParams = new URLSearchParams(window.location.search);
  const linkedId = urlParams.get('photo');
  if (linkedId && !photoAliasTried && !allPhotos.some(p => String(p.id) === linkedId)) {
    photoAliasTried = true;
    fetch('/api/photo-alias?id=' + encodeURIComponent(linkedId))
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data && data.id) {
          urlParams.set('photo', data.id);
          history.replaceState(null, '', `${location.pathname}?${urlParams}${location.hash}`);
        }
      })
      .catch(() => {})
      .finally(() => handleInitialHash());
    return;
  }
  if (urlParams.get('discount') === 'puzzle') {
    const photoId = urlParams.get('photo');
    if (photoId) {
      puzzleDiscountPhotoId = photoId;
      let idx = filteredPhotos.findIndex(p => String(p.id) === photoId);
      if (idx === -1) {
        const photo = allPhotos.find(p => String(p.id) === photoId);
        if (photo) {
          filteredPhotos.unshift(photo);
          displayedCount = Math.max(displayedCount, 1);
          renderGallery();
          idx = 0;
        }
      }
      if (idx !== -1) {
        openLightbox(idx);
        const banner = document.getElementById('puzzle-discount-banner');
        if (banner) {
          banner.classList.remove('hidden');
          const photo = filteredPhotos[idx];
          const waText = encodeURIComponent(
            `היי עמית, ניצחתי בפאזל ורוצה לרכוש את התמונה "${photo.title}" במחיר המוזל 😊`
          );
          document.getElementById('puzzle-discount-contact').href =
            `https://wa.me/972503333227?text=${waText}`;
        }
      }
    }
    return;
  }
  if (urlParams.get('discount') === 'sale') {
    const photoId = urlParams.get('photo');
    if (photoId) {
      let idx = filteredPhotos.findIndex(p => String(p.id) === photoId);
      if (idx === -1) {
        const photo = allPhotos.find(p => String(p.id) === photoId);
        if (photo) {
          filteredPhotos.unshift(photo);
          displayedCount = Math.max(displayedCount, 1);
          renderGallery();
          idx = 0;
        }
      }
      if (idx !== -1) openBuyModal(filteredPhotos[idx]);
    }
    return;
  }
  if (urlParams.get('discount') === 'quiz') {
    quizDiscountActive = true;
    const banner = document.getElementById('puzzle-discount-banner');
    if (banner) {
      banner.classList.remove('hidden');
      banner.innerHTML = '🎁 ניצחת בקוויז! <strong>20% הנחה</strong> על כל תמונות הגלריה';
    }
    return;
  }
  if (urlParams.get('photo') && !urlParams.get('discount')) {
    const photoId = urlParams.get('photo');
    const openBuy = urlParams.get('buy') === '1';
    let idx = filteredPhotos.findIndex(p => String(p.id) === photoId);
    if (idx === -1) {
      const photo = allPhotos.find(p => String(p.id) === photoId);
      if (photo) {
        filteredPhotos.unshift(photo);
        displayedCount = Math.max(displayedCount, 1);
        renderGallery();
        idx = 0;
      }
    }
    if (idx !== -1) {
      if (openBuy) openBuyModal(filteredPhotos[idx]);
      else openLightbox(idx);
    }
    return;
  }
  const hash = window.location.hash;
  if (hash.startsWith('#experience-')) {
    showExperiencePath(hash.slice('#experience-'.length), { track: false });
    return;
  }
  if (hash.startsWith('#filter-')) {
    let cat = hash.replace('#filter-', '');
    try { cat = decodeURIComponent(cat); } catch (_) { /* already decoded */ }
    const btn = document.querySelector(`.filter-btn[data-cat="${CSS.escape(cat)}"]`);
    if (btn) {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      applyFilters();
      document.getElementById('gallery')?.scrollIntoView({ behavior: 'smooth' });
    }
    return;
  }
  if (!hash.startsWith('#photo-')) return;
  const photoId = hash.replace('#photo-', '');
  let idx = filteredPhotos.findIndex(p => String(p.id) === photoId);
  if (idx === -1) {
    // חפש ב-allPhotos והוסף לתצוגה
    const photo = allPhotos.find(p => String(p.id) === photoId);
    if (photo) {
      filteredPhotos.unshift(photo);
      displayedCount = Math.max(displayedCount, 1);
      renderGallery();
      idx = 0;
    }
  }
  if (idx !== -1) {
    if (idx >= displayedCount) {
      displayedCount = idx + 1;
      renderGallery();
    }
    setTimeout(() => openLightbox(idx), 300);
  }
}

// ===== BACK TO TOP =====
function initBackToTop() {
  const btn = document.getElementById('back-to-top');
  if (!btn) return;
  window.addEventListener('scroll', () => {
    btn.classList.toggle('visible', window.scrollY > 400);
  }, { passive: true });
  btn.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
}

// ===== CONTACT FORM =====
function validateForm(form) {
  let valid = true;
  form.querySelectorAll('.field-error-msg').forEach(el => el.remove());
  form.querySelectorAll('.field-error').forEach(el => el.classList.remove('field-error'));

  const name = form.querySelector('[name="name"]');
  if (!name.value.trim()) {
    showFieldError(name, t('form.v.name'));
    valid = false;
  }

  const email = form.querySelector('[name="email"]');
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim());
  if (!emailOk) {
    showFieldError(email, t('form.v.email'));
    valid = false;
  }

  const msg = form.querySelector('[name="message"]');
  if (!msg.value.trim()) {
    showFieldError(msg, t('form.v.message'));
    valid = false;
  }

  return valid;
}

function showFieldError(input, text) {
  input.classList.add('field-error');
  const err = document.createElement('span');
  err.className = 'field-error-msg';
  err.textContent = text;
  input.parentElement.appendChild(err);
  input.addEventListener('input', () => {
    input.classList.remove('field-error');
    err.remove();
  }, { once: true });
}

function getBusinessContactContext() {
  const allowed = new Set(['digital_display', 'wall_art', 'custom_collection', 'business_quote']);
  try {
    const raw = sessionStorage.getItem('amit_b2b_context');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.source !== 'business' || !allowed.has(parsed?.package)) {
      sessionStorage.removeItem('amit_b2b_context');
      return null;
    }
    if (!Number.isFinite(parsed.createdAt) || Date.now() - parsed.createdAt > 30 * 60 * 1000) {
      sessionStorage.removeItem('amit_b2b_context');
      return null;
    }
    return { source: 'business', package: parsed.package };
  } catch {
    try { sessionStorage.removeItem('amit_b2b_context'); } catch {}
    return null;
  }
}

function applyBusinessContactContext(form) {
  const context = getBusinessContactContext();
  if (!context) return null;

  const topic = form.querySelector('#topic');
  const inquiryOption = topic?.querySelector('option[data-i18n="contact.f.t4"]');
  if (topic && inquiryOption) topic.value = inquiryOption.value;

  const subject = form.querySelector('[name="subject"]');
  if (subject) subject.value = 'Amit Photos B2B inquiry — ' + context.package;

  const message = form.querySelector('[name="message"]');
  if (message) {
    const isEn = getLang() === 'en';
    const hints = {
      digital_display: isEn
        ? 'Tell me where the image will be used (website, displays, campaign) and roughly how many images you need.'
        : 'ספר לי היכן התמונה תשמש (אתר, מסכים, קמפיין) וכמה תמונות בערך נדרשות.',
      wall_art: isEn
        ? 'Tell me about the space, approximate wall count/size and the atmosphere you want.'
        : 'ספר לי על החלל, מספר/גודל הקירות בקירוב והאווירה שאתה מחפש.',
      custom_collection: isEn
        ? 'Tell me about the project, number of spaces/locations and the visual direction you need.'
        : 'ספר לי על הפרויקט, מספר החללים/המיקומים והכיוון החזותי שאתה מחפש.',
      business_quote: isEn
        ? 'Tell me about the business, intended use and roughly how many images you need.'
        : 'ספר לי על העסק, השימוש המיועד וכמה תמונות בערך אתה מחפש.',
    };
    message.placeholder = hints[context.package];
  }

  return context;
}

function initContactForm() {
  const form = document.getElementById('contact-form');
  if (!form) return;

  const businessContext = applyBusinessContactContext(form);

  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!validateForm(form)) return;

    const btn = form.querySelector('.form-submit');
    btn.textContent = t('form.sending');
    btn.disabled = true;

    try {
      const formData = new FormData(form);
      const name    = formData.get('name')    || '';
      const email   = formData.get('email')   || '';
      const subject = formData.get('subject') || '';
      const message = formData.get('message') || '';

      // שמור פנייה בDB
      await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, subject, notes: message, type: 'פנייה', status: 'ממתין' }),
      });

      // שלח התראה למייל דרך Web3Forms
      const res = await fetch('https://api.web3forms.com/submit', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || `status ${res.status}`);
    } catch (err) {
      console.error('Form error:', err);
      btn.textContent = t('form.submit');
      btn.disabled = false;
      alert(t('form.error'));
      return;
    }

    form.style.display = 'none';
    document.getElementById('form-success').style.display = 'block';
    window.trackUxEvent?.('contact_form_success', businessContext
      ? { source: 'business', label: businessContext.package }
      : { source: 'homepage' });
    if (businessContext) {
      try { sessionStorage.removeItem('amit_b2b_context'); } catch {}
    }
  });
}

// ===== CART =====
let cart = []; // [{ id, title, thumbnail, url, width, height }]
let cartSize = 'small';
function getCartPrices() { return globalPrices; }
const BUNDLE_DISCOUNT = 0.2;
const BUNDLE_MIN = 3;

function initCart() {
  document.getElementById('cart-open-btn')?.addEventListener('click', openCartModal);
  document.getElementById('cart-modal-close')?.addEventListener('click', closeCartModal);
  document.getElementById('cart-modal')?.addEventListener('click', e => {
    if (e.target === document.getElementById('cart-modal')) closeCartModal();
  });

  document.querySelectorAll('.cart-size-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.cart-size-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      cartSize = btn.dataset.size;
      renderCartSummary();
    });
  });

  const checkoutBtn = document.getElementById('cart-checkout-btn');
  if (checkoutBtn) {
    if (!PURCHASES_ENABLED) {
      checkoutBtn.style.display = 'none';
    } else {
      checkoutBtn.addEventListener('click', cartCheckout);
    }
  }
}

function addToCart(photo, itemEl) {
  if (isThirdPartyArt(photo)) return;
  if (cart.find(p => p.id === photo.id)) {
    // כבר בסל — הסר
    cart = cart.filter(p => p.id !== photo.id);
    itemEl?.classList.remove('in-cart');
  } else {
    cart.push(photo);
    itemEl?.classList.add('in-cart');
  }
  updateCartBadge();
}

function updateCartBadge() {
  const count = cart.length;
  document.getElementById('cart-count').textContent = count;
  document.getElementById('cart-float').style.display = count > 0 ? 'flex' : 'none';
}

function openCartModal() {
  renderCartItems();
  renderCartSummary();
  const cartModalEl = document.getElementById('cart-modal');
  cartModalEl.classList.add('open');
  document.body.style.overflow = 'hidden';
  openModalA11y(cartModalEl, '#cart-modal-close');
}

function closeCartModal() {
  const cartModalEl = document.getElementById('cart-modal');
  cartModalEl.classList.remove('open');
  document.body.style.overflow = '';
  closeModalA11y(cartModalEl);
}

function renderCartItems() {
  const container = document.getElementById('cart-items');
  if (cart.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted);text-align:center;padding:1rem">${t('cart.empty')}</p>`;
    return;
  }
  container.innerHTML = cart.map(photo => `
    <div class="cart-item" data-id="${photo.id}">
      <img src="${photo.thumbnail || photo.url}" alt="${photo.title}" />
      <span class="cart-item-title">${photo.title}</span>
      <button class="cart-item-remove" data-id="${photo.id}" aria-label="${t('cart.remove.aria')}">✕</button>
    </div>
  `).join('');

  container.querySelectorAll('.cart-item-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      cart = cart.filter(p => String(p.id) !== id);
      // עדכן סימון בגלריה
      document.querySelectorAll('.gallery-item').forEach(el => {
        const idx = parseInt(el.dataset.idx);
        const photo = filteredPhotos[idx];
        if (photo && String(photo.id) === id) el.classList.remove('in-cart');
      });
      updateCartBadge();
      renderCartItems();
      renderCartSummary();
    });
  });
}

function renderCartSummary() {
  const price = getCartPrices()[cartSize] || 39;
  const total = cart.length * price;
  const hasDiscount = cart.length >= BUNDLE_MIN;
  const discount = hasDiscount ? Math.round(total * BUNDLE_DISCOUNT) : 0;
  const final = total - discount;

  document.getElementById('cart-total-original').textContent = formatPrice(total);
  document.getElementById('cart-discount-row').style.display = hasDiscount ? 'flex' : 'none';
  document.getElementById('cart-discount-amount').textContent = `-${formatPrice(discount)}`;
  document.getElementById('cart-total-final').textContent = formatPrice(final);
}

function cartCheckout() {
  if (!PURCHASES_ENABLED) { alert(t('payments.disabled')); return; }
  if (cart.length === 0) return;
  const price = getCartPrices()[cartSize] || 39;
  const total = cart.length * price;
  const hasDiscount = cart.length >= BUNDLE_MIN;
  const discount = hasDiscount ? Math.round(total * BUNDLE_DISCOUNT) : 0;
  const finalPrice = total - discount;

  const itemIds = cart.map(p => p.id).join(',');
  const itemNames = cart.map(p => p.title).join(', ');
  const itemNumber = `CART_${cartSize}_${itemIds}`;

  localStorage.setItem('pending_item_number', itemNumber);

  const { amount, currency } = payPalAmount(finalPrice);
  const params = new URLSearchParams({
    cmd: '_xclick',
    business: PAYPAL_EMAIL,
    item_name: `חבילת תמונות (${cart.length}) — ${cartSize}`,
    item_number: itemNumber,
    amount: amount,
    currency_code: currency,
    no_shipping: '1',
    return: `${SITE_URL}/download.html`,
    cancel_return: `${SITE_URL}/`,
    rm: '2',
  });

  window.location.href = `https://www.paypal.com/cgi-bin/webscr?${params.toString()}`;
}

// ===== BUY MODAL =====
const PAYPAL_EMAIL = 'erez.family@gmail.com';
const SITE_URL = 'https://amitphotos.com';

// קטגוריות מיקום — יקובצו אוטומטית תחת "מקומות בעולם"
const LOCATION_CATEGORIES = new Set([
  'אבו דאבי','איחוד האמירויות','איטליה','אנגליה','גרמניה','הולנד','גאורגיה',
  'וינה','טנזניה','יוון','הונגריה','רומניה','מונטנגרו','סלובקיה','סלובקיה, סלובניה וקרואטיה',
  'סן דיאגו - ארה"ב','ספרד ואנדורה','צכיה',
  'בולגריה','ישראל',
]);

// Business taxonomy: keep the top-level gallery choice intentionally small.
// Locations stay discoverable under one collection, while style-only categories
// are exposed as filters rather than competing with subject galleries.
const PRIMARY_GALLERY_ORDER = [
  'פרחים וצמחים',
  'בעלי חיים',
  'צילום מופשט',
  'טבע דומם',
  'מאקרו-צילומי תקריב',
  'אומנות רחוב',
  'פורטרטים',
];
const PRIMARY_GALLERY_CATEGORIES = new Set(PRIMARY_GALLERY_ORDER);
const STYLE_FILTER_ORDER = ['שחור-לבן', 'צילומי לילה'];
const STYLE_FILTER_CATEGORIES = new Set(STYLE_FILTER_ORDER);

const SIZES = {
  small:  { label: 'קובץ רשת (1500px)',   sz: 'w1500' },
  medium: { label: 'קובץ הדפסה (3000px)', sz: 'w3000' },
  large:  { label: 'קובץ מלא',            sz: 'w6000' },
};

function getEffectivePrice(photoId, size) {
  const photo = allPhotos.find(p => p.id === photoId);
  if (photo?.price_overrides) {
    try {
      const ov = typeof photo.price_overrides === 'string' ? JSON.parse(photo.price_overrides) : photo.price_overrides;
      if (ov[size] != null) return ov[size];
    } catch {}
  }
  if (photo?.is_week_photo && photo?.week_photo_discount) {
    return Math.round(globalPrices[size] * (1 - photo.week_photo_discount));
  }
  if (puzzleDiscountPhotoId && String(photoId) === String(puzzleDiscountPhotoId)) {
    return Math.round(globalPrices[size] * (1 - PUZZLE_DISCOUNT));
  }
  if (quizDiscountActive) {
    return Math.round(globalPrices[size] * (1 - QUIZ_DISCOUNT));
  }
  if (photo?.on_sale) {
    return Math.round(globalPrices[size] * (1 - SALE_DISCOUNT));
  }
  return globalPrices[size];
}

function initBuyModal() {
  const modal = document.getElementById('buy-modal');
  if (!modal) return;

  document.getElementById('buy-modal-close').addEventListener('click', closeBuyModal);
  modal.addEventListener('click', e => { if (e.target === modal) closeBuyModal(); });

  // Step 1: clicking a size row auto-advances to step 2
  document.getElementById('buy-step-1').querySelectorAll('.buy-size-row').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.disabled || btn.classList.contains('buy-size-unavailable')) return;
      const photo = modal._photo;
      if (!photo) return;
      showBuyStep2(photo, btn.dataset.size);
    });
  });

  // Step 2: PayPal button
  document.getElementById('buy-paypal-btn').addEventListener('click', () => {
    const photo = modal._photo;
    const size  = modal._selectedSize;
    if (!photo || !size) return;
    redirectToPayPal(photo, size);
  });

  // Step 2: back button
  document.getElementById('buy-back-btn').addEventListener('click', () => {
    transitionBuyStep('buy-step-2', 'buy-step-1', 'back');
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && modal.classList.contains('open')) closeBuyModal();
  });
}

function openBuyModal(photo) {
  if (!photo) return;
  if (!PURCHASES_ENABLED) { alert(t('payments.disabled')); return; }
  if (isThirdPartyArt(photo)) return;
  trackEvent('purchase_intent', photo);
  const modal = document.getElementById('buy-modal');
  modal._photo = photo;

  // Photo preview + title
  const previewImg = document.getElementById('buy-modal-img');
  if (previewImg) {
    previewImg.alt = photo.title;
    previewImg.src = photo.thumbnail || photo.url;
    previewImg.onerror = () => { if (photo.url && previewImg.src !== photo.url) previewImg.src = photo.url; };
  }
  document.getElementById('buy-modal-title').textContent = photo.title;

  // Size availability based on source resolution (only restrict if dimensions are known)
  const maxDim = Math.max(photo.width || 0, photo.height || 0);
  const knownDims = maxDim > 0;
  document.getElementById('buy-step-1').querySelectorAll('.buy-size-row').forEach(btn => {
    const size = btn.dataset.size;
    let available = true;
    if (knownDims && size === 'medium' && maxDim < 3000) available = false;
    if (knownDims && size === 'large'  && maxDim < 5000) available = false;

    btn.disabled = !available;
    btn.classList.toggle('buy-size-unavailable', !available);

    const price = getEffectivePrice(photo.id, size);
    const priceEl = btn.querySelector('.buy-size-price');
    btn.dataset.price = price;

    // sale badge + strikethrough original price
    btn.querySelector('.buy-size-sale-badge')?.remove();
    if (price < globalPrices[size]) {
      if (priceEl) priceEl.innerHTML = `<s class="buy-size-original-price">${formatPrice(globalPrices[size])}</s> <span class="buy-size-sale-price">${formatPrice(price)}</span>`;
      const badge = document.createElement('span');
      badge.className = 'buy-size-sale-badge';
      const isPuzzle = puzzleDiscountPhotoId && String(photo.id) === String(puzzleDiscountPhotoId);
      badge.textContent = photo.is_week_photo
        ? '⭐ תמונת השבוע'
        : isPuzzle
          ? '🧩 הנחת פאזל'
          : quizDiscountActive
            ? '🌍 הנחת קוויז'
            : '🏷 מבצע';
      btn.appendChild(badge);
    } else {
      if (priceEl) priceEl.textContent = formatPrice(price);
    }

    const pxEl = btn.querySelector('.buy-size-px');
    if (size === 'large' && pxEl) {
      if (maxDim >= 5000) pxEl.textContent = `${photo.width}×${photo.height}px`;
      else if (knownDims) pxEl.textContent = t('buy.size.requires', { min: 5000, actual: maxDim });
    }
    if (size === 'medium' && pxEl && knownDims && maxDim < 3000) {
      pxEl.textContent = t('buy.size.requires', { min: 3000, actual: maxDim });
    }
  });

  // Always start at step 1 (no animation on open)
  document.getElementById('buy-step-1').classList.remove('buy-step-hidden');
  document.getElementById('buy-step-2').classList.add('buy-step-hidden');

  modal.classList.add('open');
  document.body.style.overflow = 'hidden';
  openModalA11y(modal, '#buy-modal-close');
}

function transitionBuyStep(fromId, toId, direction) {
  const from = document.getElementById(fromId);
  const to   = document.getElementById(toId);
  const exitCls  = `buy-step-exit-${direction}`;
  const enterCls = `buy-step-enter-${direction}`;
  from.classList.add(exitCls);
  from.addEventListener('animationend', () => {
    from.classList.remove(exitCls);
    from.classList.add('buy-step-hidden');
    to.classList.remove('buy-step-hidden');
    to.classList.add(enterCls);
    to.addEventListener('animationend', () => to.classList.remove(enterCls), { once: true });
  }, { once: true });
}

function showBuyStep2(photo, size) {
  const modal = document.getElementById('buy-modal');
  modal._selectedSize = size;
  trackEvent('add_size', photo);

  // Thumbnail
  const confirmImg = document.getElementById('buy-confirm-img');
  confirmImg.alt = photo.title;
  confirmImg.src = photo.thumbnail || photo.url;
  confirmImg.onerror = () => { if (photo.url && confirmImg.src !== photo.url) confirmImg.src = photo.url; };

  // Title + size label
  document.getElementById('buy-confirm-title').textContent = photo.title;

  const maxDim = Math.max(photo.width || 0, photo.height || 0);
  let pxLabel;
  if (size === 'small')  pxLabel = '1500px';
  if (size === 'medium') pxLabel = '3000px';
  if (size === 'large')  pxLabel = maxDim >= 5000 ? `${photo.width}×${photo.height}px` : t('buy.size.large.px');
  document.getElementById('buy-confirm-size').textContent = `${t('buy.size.' + size)} · ${pxLabel}`;

  // Price breakdown
  const originalPrice  = globalPrices[size];
  const effectivePrice = getEffectivePrice(photo.id, size);
  document.getElementById('buy-original-price').textContent = formatPrice(originalPrice);
  const discountRow = document.getElementById('buy-discount-row');
  if (effectivePrice < originalPrice) {
    document.getElementById('buy-discount-label').textContent = photo.is_week_photo
      ? '⭐ הנחת תמונת השבוע'
      : puzzleDiscountPhotoId && String(photo.id) === String(puzzleDiscountPhotoId)
        ? '🧩 הנחת פאזל'
        : quizDiscountActive
          ? '🌍 הנחת קוויז'
          : '🏷 הנחה';
    document.getElementById('buy-discount-amount').textContent = `−${formatPrice(originalPrice - effectivePrice)}`;
    discountRow.classList.add('visible');
  } else {
    discountRow.classList.remove('visible');
  }
  document.getElementById('buy-total-amount').textContent = formatPrice(effectivePrice);

  transitionBuyStep('buy-step-1', 'buy-step-2', 'fwd');
}

function closeBuyModal() {
  const modal = document.getElementById('buy-modal');
  modal.classList.remove('open');
  document.body.style.overflow = '';
  closeModalA11y(modal);
}

function redirectToPayPal(photo, size) {
  const s = SIZES[size];
  const itemNumber = `${photo.id}_${size}`;
  const email = document.getElementById('buy-email')?.value?.trim() || '';

  localStorage.setItem('pending_item_number', itemNumber);
  if (email) localStorage.setItem('pending_buyer_email', email);

  const { amount, currency } = payPalAmount(getEffectivePrice(photo.id, size));
  const params = new URLSearchParams({
    cmd: '_xclick',
    business: PAYPAL_EMAIL,
    item_name: `${photo.title} — ${s.label}`,
    item_number: itemNumber,
    amount: amount,
    currency_code: currency,
    no_shipping: '1',
    return: `${SITE_URL}/download.html`,
    cancel_return: `${SITE_URL}/`,
    rm: '2',
  });

  window.location.href = `https://www.paypal.com/cgi-bin/webscr?${params.toString()}`;
}

// ===== FAQ ACCORDION =====
document.querySelectorAll('.faq-question').forEach(btn => {
  btn.addEventListener('click', () => {
    const isOpen = btn.getAttribute('aria-expanded') === 'true';
    // Close all
    document.querySelectorAll('.faq-question').forEach(b => {
      b.setAttribute('aria-expanded', 'false');
      b.nextElementSibling.style.maxHeight = null;
    });
    // Open clicked if it was closed
    if (!isOpen) {
      btn.setAttribute('aria-expanded', 'true');
      btn.nextElementSibling.style.maxHeight = btn.nextElementSibling.scrollHeight + 'px';
    }
  });
});

// ===== PRINT SHOP =====
const PrintShop = (() => {
  let catalog = null;
  let currentPhoto = null;
  let selectedType = null;
  let selectedSku = null;
  let selectedPrice = null;

  function showStep(n) {
    [1, 2, 3].forEach(i => {
      document.getElementById(`print-step-${i}`).classList.toggle('active', i === n);
      const prog = document.getElementById(`print-prog-${i}`);
      if (prog) prog.className = 'print-prog-item' + (i === n ? ' current' : i < n ? ' done' : '');
    });
  }

  async function open(photo) {
    if (!PURCHASES_ENABLED) { alert(t('payments.disabled')); return; }
    trackEvent('print_intent', photo);
    currentPhoto = photo;
    selectedType = null; selectedSku = null; selectedPrice = null;
    document.getElementById('print-modal-img').src = photo.thumbnail || photo.url;
    document.getElementById('print-modal-title').textContent = photo.title || '';
    document.getElementById('print-price-display').textContent = '';
    document.getElementById('print-error').textContent = '';
    // Reset crop state so old photo doesn't show for new selection
    const cropImg = document.getElementById('print-crop-img');
    if (cropImg) cropImg.src = '';
    const previewWrap = document.getElementById('print-preview-wrap');
    if (previewWrap) previewWrap.classList.add('hidden');
    currentCropImageUrl = '';
    cropOffsetX = 0; cropOffsetY = 0;
    showStep(1);
    const printModalEl = document.getElementById('print-modal');
    printModalEl.classList.add('open');
    document.body.style.overflow = 'hidden';
    openModalA11y(printModalEl, '#print-modal-close');

    if (!catalog) {
      try {
        const r = await fetch('/api/print/catalog');
        catalog = await r.json();
      } catch { catalog = {}; }
    }
    renderTypes();
  }

  const TYPE_ICONS = {
    canvas:   `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 8h18M3 16h18M8 3v18M16 3v18" stroke-width="1" opacity=".5"/><circle cx="12" cy="12" r="2" stroke-width="1.5"/></svg>`,
    poster:   `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="5" y="2" width="14" height="20" rx="1"/><path d="M8 7h8M8 11h8M8 15h5" stroke-linecap="round"/></svg>`,
    metallic: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 3l5 5m8-5l-5 5m-3 6l-5 5m16-5l-5 5" stroke-width="1" opacity=".6"/><rect x="6" y="6" width="12" height="12" rx=".5" stroke-width="1.2"/></svg>`,
  };

  function typeLabel(key, val) {
    return t(`print.type.${key}.label`) || val.label;
  }
  function typeDesc(key, val) {
    return t(`print.type.${key}.desc`) || val.desc;
  }
  function sizeLabel(label) {
    return getLang() === 'en' ? label.replace(/ס"מ/g, 'cm') : label;
  }

  function renderTypes() {
    const container = document.getElementById('print-type-options');
    container.innerHTML = Object.entries(catalog).map(([key, val]) =>
      `<button type="button" class="print-type-btn" data-type="${key}">
        <span class="print-type-icon">${TYPE_ICONS[key] || ''}</span>
        <span class="print-type-text">
          <strong>${typeLabel(key, val)}</strong>
          <span class="print-type-desc">${typeDesc(key, val)}</span>
        </span>
      </button>`
    ).join('');
    container.querySelectorAll('.print-type-btn').forEach(btn => {
      btn.addEventListener('click', () => selectType(btn.dataset.type));
    });
  }

  function sizeVisual(w, h) {
    const maxDim = 28;
    const fw = parseFloat(w), fh = parseFloat(h);
    const isSquare = fw === fh;
    if (isSquare) return `<div class="size-vis" style="width:${maxDim}px;height:${maxDim}px"></div>`;
    const landscape = fw > fh;
    const ratio = landscape ? fh / fw : fw / fh;
    const vW = landscape ? maxDim : Math.max(12, Math.round(maxDim * ratio));
    const vH = landscape ? Math.max(12, Math.round(maxDim * ratio)) : maxDim;
    return `<div class="size-vis" style="width:${vW}px;height:${vH}px"></div>`;
  }

  function swapDimLabel(label) {
    // swap every N×M pair so portrait labels become landscape (e.g. "30×40 ס״מ" → "40×30 ס״מ")
    return label.replace(/(\d+)×(\d+)/g, '$2×$1');
  }

  function selectType(type) {
    if (currentPhoto) trackEvent('print_type_selected', currentPhoto);
    selectedType = type;
    selectedSku = null; selectedPrice = null;
    const entry = catalog[type];
    document.getElementById('print-type-label').textContent = typeLabel(type, entry);
    document.getElementById('print-to-details-btn').classList.remove('visible');
    const container = document.getElementById('print-size-options');
    container.innerHTML = entry.sizes.map(s =>
      `<button type="button" class="print-size-btn" data-sku="${s.sku}" data-minw="${s.minW}" data-minh="${s.minH}">
        ${sizeVisual(s.minW, s.minH)}
        <span>${sizeLabel(s.label)}</span>
      </button>`
    ).join('');
    container.querySelectorAll('.print-size-btn').forEach(btn => {
      btn.addEventListener('click', () => selectSize(btn));
    });
    document.getElementById('print-price-display').textContent = '';
    showStep(2);
  }

  // Crop preview state
  let cropOffsetX = 0, cropOffsetY = 0;
  let cropDragStartX, cropDragStartY, cropDragOffsetX, cropDragOffsetY;
  let cropImgNaturalW = 0, cropImgNaturalH = 0;
  let cropFrameW = 0, cropFrameH = 0;
  let currentCropImageUrl = '';

  function getFullResUrl(photo) {
    const url = photo.url;
    const match = url.match(/[?&]id=([\w-]+)/);
    if (match && url.includes('drive.google.com')) {
      // Request largest available Google Drive thumbnail (up to 4000px)
      return `https://drive.google.com/thumbnail?id=${match[1]}&sz=w4000`;
    }
    // R2-hosted photo — already full resolution
    return url.startsWith('http') ? url : (window.location.origin + url);
  }

  async function buildCroppedBlob() {
    const img = document.getElementById('print-crop-img');
    if (!currentCropImageUrl || !cropImgNaturalW || !cropImgNaturalH) return null;
    const dispW = parseFloat(img.style.width);
    const dispH = parseFloat(img.style.height);
    if (!dispW || !dispH || !cropFrameW || !cropFrameH) return null;

    // Calculate crop as fractions of the displayed image (resolution-independent)
    const fracX = Math.max(0, -cropOffsetX / dispW);
    const fracY = Math.max(0, -cropOffsetY / dispH);
    const fracW = Math.min(cropFrameW / dispW, 1 - fracX);
    const fracH = Math.min(cropFrameH / dispH, 1 - fracY);
    if (fracW <= 0 || fracH <= 0) return null;

    // Load the highest-resolution version via proxy
    const fullResUrl = getFullResUrl(currentPhoto);
    const proxyImg = await new Promise((resolve, reject) => {
      const i = new Image();
      i.crossOrigin = 'anonymous';
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = '/api/proxy-image?url=' + encodeURIComponent(fullResUrl);
    });

    // Apply fractions to the full-res dimensions
    const srcX = Math.round(fracX * proxyImg.naturalWidth);
    const srcY = Math.round(fracY * proxyImg.naturalHeight);
    const srcW = Math.min(Math.round(fracW * proxyImg.naturalWidth), proxyImg.naturalWidth - srcX);
    const srcH = Math.min(Math.round(fracH * proxyImg.naturalHeight), proxyImg.naturalHeight - srcY);
    if (srcW <= 0 || srcH <= 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = srcW;
    canvas.height = srcH;
    canvas.getContext('2d').drawImage(proxyImg, srcX, srcY, srcW, srcH, 0, 0, srcW, srcH);
    return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  }

  function initCropPreview(imageUrl, aspectW, aspectH, minW, minH) {
    currentCropImageUrl = imageUrl;
    const wrap = document.getElementById('print-preview-wrap');
    const frame = document.getElementById('print-crop-frame');
    const img = document.getElementById('print-crop-img');

    // Set frame aspect ratio, capped at 220px height
    const MAX_CROP_H = 220;
    const maxW = frame.parentElement.clientWidth || 400;
    const rawH = Math.round(maxW * aspectH / aspectW);
    if (rawH > MAX_CROP_H) {
      cropFrameH = MAX_CROP_H;
      cropFrameW = Math.round(MAX_CROP_H * aspectW / aspectH);
    } else {
      cropFrameH = rawH;
      cropFrameW = maxW;
    }
    frame.style.width = cropFrameW + 'px';
    frame.style.height = cropFrameH + 'px';

    // Reset offset
    cropOffsetX = 0;
    cropOffsetY = 0;

    img.onload = () => {
      cropImgNaturalW = img.naturalWidth;
      cropImgNaturalH = img.naturalHeight;

      // Auto-rotate frame to match photo orientation
      const photoLandscape = cropImgNaturalW > cropImgNaturalH;
      const frameLandscape = cropFrameW > cropFrameH;
      if (photoLandscape !== frameLandscape) {
        [cropFrameW, cropFrameH] = [cropFrameH, cropFrameW];
        [minW, minH] = [minH, minW];
        frame.style.width = cropFrameW + 'px';
        frame.style.height = cropFrameH + 'px';
      }

      // Scale image so it covers the frame (like object-fit: cover)
      const scaleX = cropFrameW / cropImgNaturalW;
      const scaleY = cropFrameH / cropImgNaturalH;
      const scale = Math.max(scaleX, scaleY);
      const dispW = Math.round(cropImgNaturalW * scale);
      const dispH = Math.round(cropImgNaturalH * scale);
      img.style.width = dispW + 'px';
      img.style.height = dispH + 'px';

      // Center
      cropOffsetX = Math.round((cropFrameW - dispW) / 2);
      cropOffsetY = Math.round((cropFrameH - dispH) / 2);
      img.style.transform = `translate(${cropOffsetX}px, ${cropOffsetY}px)`;

      // Resolution check (300 DPI requirement)
      if (minW && minH) {
        const resEl = document.getElementById('print-res-warning');
        const level = checkResolution(img, minW, minH);
        if (level === 'block') {
          resEl.className = 'print-res-block';
          resEl.textContent = t('print.res.low');
          document.getElementById('print-to-details-btn').classList.remove('visible');
          selectedPrice = null;
        } else if (level === 'warn') {
          resEl.className = 'print-res-warn';
          resEl.textContent = t('print.res.warn');
        } else {
          resEl.className = 'print-res-ok';
          resEl.textContent = t('print.res.ok');
        }
      }
    };
    img.src = imageUrl;
    wrap.classList.remove('hidden');

    // Drag — mouse
    frame.onmousedown = e => {
      e.preventDefault();
      frame.classList.add('dragging');
      cropDragStartX = e.clientX;
      cropDragStartY = e.clientY;
      cropDragOffsetX = cropOffsetX;
      cropDragOffsetY = cropOffsetY;
      document.onmousemove = dragMove;
      document.onmouseup = dragEnd;
    };

    // Drag — touch
    frame.ontouchstart = e => {
      const t = e.touches[0];
      frame.classList.add('dragging');
      cropDragStartX = t.clientX;
      cropDragStartY = t.clientY;
      cropDragOffsetX = cropOffsetX;
      cropDragOffsetY = cropOffsetY;
      document.ontouchmove = dragMoveTouch;
      document.ontouchend = dragEnd;
    };
  }

  function clampOffset(ox, oy) {
    const img = document.getElementById('print-crop-img');
    const dispW = parseInt(img.style.width);
    const dispH = parseInt(img.style.height);
    const minX = cropFrameW - dispW;
    const minY = cropFrameH - dispH;
    return {
      x: Math.min(0, Math.max(minX, ox)),
      y: Math.min(0, Math.max(minY, oy))
    };
  }

  function applyOffset(ox, oy) {
    const { x, y } = clampOffset(ox, oy);
    cropOffsetX = x; cropOffsetY = y;
    document.getElementById('print-crop-img').style.transform = `translate(${x}px, ${y}px)`;
  }

  function dragMove(e) {
    applyOffset(cropDragOffsetX + e.clientX - cropDragStartX, cropDragOffsetY + e.clientY - cropDragStartY);
  }
  function dragMoveTouch(e) {
    const t = e.touches[0];
    applyOffset(cropDragOffsetX + t.clientX - cropDragStartX, cropDragOffsetY + t.clientY - cropDragStartY);
  }
  function dragEnd() {
    document.getElementById('print-crop-frame').classList.remove('dragging');
    document.onmousemove = document.onmouseup = document.ontouchmove = document.ontouchend = null;
  }

  function checkResolution(imgEl, minW, minH) {
    // Returns: 'ok' | 'warn' | 'block'
    // minW x minH = minimum pixels required at 300 DPI for this print size
    const pw = imgEl.naturalWidth;
    const ph = imgEl.naturalHeight;
    if (!pw || !ph || !minW || !minH) return 'ok';

    // Image must cover the print area — take the worst dimension
    const scaleW = minW / pw;
    const scaleH = minH / ph;
    const scale = Math.max(scaleW, scaleH);

    if (scale > 2.0) return 'block';  // יותר מ-2x הגדלה — איכות גרועה
    if (scale > 1.0) return 'warn';   // כל הגדלה — עלולה לפגוע בחדות
    return 'ok';
  }


  async function selectSize(btn) {
    document.getElementById('print-size-options').querySelectorAll('.print-size-btn')
      .forEach(b => b.classList.toggle('active', b === btn));
    selectedSku = btn.dataset.sku;
    selectedPrice = null;
    document.getElementById('print-to-details-btn').classList.remove('visible');

    const minW = parseFloat(btn.dataset.minw);
    const minH = parseFloat(btn.dataset.minh);
    initCropPreview(getFullResUrl(currentPhoto), minW, minH, minW, minH);

    document.getElementById('print-price-display').textContent = t('print.loading');
    try {
      const r = await fetch('/api/print/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sku: selectedSku })
      });
      const data = await r.json();
      if (r.ok) {
        selectedPrice = data.sellPrice;
        document.getElementById('print-price-display').textContent = t('print.price', { price: data.sellPrice });
        // Show customs warning if price may exceed $75 threshold
        const customsEl = document.getElementById('print-customs-notice');
        if (customsEl) customsEl.classList.toggle('visible', data.sellPrice >= 75);
        // Show continue button only if resolution is ok
        const resEl = document.getElementById('print-res-warning');
        if (!resEl || !resEl.classList.contains('print-res-block')) {
          document.getElementById('print-to-details-btn').classList.add('visible');
        }
      } else {
        document.getElementById('print-price-display').textContent = data.error || t('print.price.err');
      }
    } catch {
      document.getElementById('print-price-display').textContent = t('print.err.net');
    }
  }

  function goToDetails() {
    if (!selectedSku || !selectedPrice) return;
    document.getElementById('print-pay-amount').textContent = `$${selectedPrice}`;
    document.getElementById('print-error').textContent = '';
    showStep(3);
  }

  function close() {
    const printModalEl = document.getElementById('print-modal');
    printModalEl.classList.remove('open');
    document.body.style.overflow = '';
    closeModalA11y(printModalEl);
  }

  async function pay() {
    if (!PURCHASES_ENABLED) { alert(t('payments.disabled')); return; }
    const name = document.getElementById('print-name').value.trim();
    const phone = document.getElementById('print-phone').value.trim();
    const email = document.getElementById('print-email').value.trim();
    const line1 = document.getElementById('print-line1').value.trim();
    const city = document.getElementById('print-city').value.trim();
    const zip = document.getElementById('print-zip').value.trim();

    if (!name || !phone || !line1 || !city || !zip) {
      document.getElementById('print-error').textContent = t('print.v.fields');
      return;
    }

    if (currentPhoto) trackEvent('print_checkout', currentPhoto);
    const payBtn = document.getElementById('print-pay-btn');
    const origHtml = payBtn.innerHTML;
    payBtn.disabled = true;
    payBtn.textContent = t('print.processing');

    let cropUrl = null;
    try {
      const blob = await buildCroppedBlob();
      if (blob) {
        const r = await fetch('/api/print/upload-crop', {
          method: 'POST',
          headers: { 'Content-Type': 'image/jpeg' },
          body: blob,
        });
        const data = await r.json();
        if (r.ok) cropUrl = data.url;
      }
    } catch { /* fall back to original image */ }

    payBtn.disabled = false;
    payBtn.innerHTML = origHtml;

    const address = { name, phone, email, line1, city, zip, cropUrl };
    const customB64 = btoa(unescape(encodeURIComponent(JSON.stringify(address))));
    const itemNumber = `PRINT_${currentPhoto.id}_${selectedSku}`;
    const sizeEntry = catalog[selectedType]?.sizes.find(s => s.sku === selectedSku);
    const itemName = `${currentPhoto.title || 'תמונה'} — ${sizeEntry?.label || ''}`;

    const params = new URLSearchParams({
      cmd: '_xclick',
      business: PAYPAL_EMAIL,
      item_name: itemName,
      item_number: itemNumber,
      amount: selectedPrice,
      currency_code: 'USD',
      no_shipping: '1',
      custom: customB64,
      return: `${SITE_URL}/print-complete.html`,
      cancel_return: `${SITE_URL}/`,
      rm: '2',
    });
    window.location.href = `https://www.paypal.com/cgi-bin/webscr?${params.toString()}`;
  }

  function init() {
    document.getElementById('print-modal-close').addEventListener('click', close);
    document.getElementById('print-modal').addEventListener('click', e => {
      if (e.target === document.getElementById('print-modal')) close();
    });
    document.getElementById('print-back-1').addEventListener('click', () => {
      showStep(1);
      document.getElementById('print-preview-wrap').classList.add('hidden');
    });
    document.getElementById('print-back-2').addEventListener('click', () => {
      showStep(2);
      if (!selectedPrice) document.getElementById('print-to-details-btn').classList.remove('visible');
    });
    document.getElementById('lb-print').addEventListener('click', () => {
      const photo = window._currentLightboxPhoto;
      if (photo) open(photo);
    });
    document.getElementById('print-to-details-btn').addEventListener('click', goToDetails);
    document.getElementById('print-pay-btn').addEventListener('click', pay);
  }

  function onLangChange() {
    if (catalog) renderTypes();
  }

  return { init, open, onLangChange };
})();

// Re-render gallery and filters when language changes
window.onLangChange = function() {
  initFilters();
  if (activeExperiencePath) showExperiencePath(activeExperiencePath, { track: false, scroll: false });
  else renderGallery();
  updateWeekPhotoStrip();
  // The existing lightbox can remain open while the visitor switches HE/EN.
  if (document.getElementById('lightbox')?.classList.contains('open') && window._currentLightboxPhoto) {
    const photo = window._currentLightboxPhoto;
    const hasEditorialCaption = renderExperienceEditorialCaption(photo);
    const descEl = document.getElementById('lb-desc');
    const originalDesc = localizedPhotoDescription(photo);
    if (descEl) {
      descEl.textContent = originalDesc || '';
      descEl.style.display = !hasEditorialCaption && originalDesc ? 'block' : 'none';
    }
    const titleEl = document.getElementById('lb-title');
    if (titleEl) titleEl.textContent = localizedPhotoTitle(photo);
    const catEl = document.getElementById('lb-cat');
    if (catEl) catEl.textContent = getCategoryLabel(photo.category);
    const img = document.getElementById('lb-img');
    if (img) img.alt = localizedPhotoAlt(photo);
  }
  PrintShop.onLangChange();
};

// ===== WEEK PHOTO POPUP =====
(function initWeekPopup() {
  const STORAGE_KEY = 'week_popup_dismissed';
  const DELAY_MS = 30000;

  function dismissed() {
    try { return !!sessionStorage.getItem(STORAGE_KEY); } catch { return false; }
  }
  function dismiss() {
    try { sessionStorage.setItem(STORAGE_KEY, '1'); } catch {}
    document.getElementById('week-popup').classList.remove('open');
  }

  function show(photo) {
    if (!PURCHASES_ENABLED) return;
    const popup = document.getElementById('week-popup');
    document.getElementById('week-popup-img').src = photo.thumbnail || photo.url;
    document.getElementById('week-popup-img').alt = photo.title || '';
    document.getElementById('week-popup-title').textContent = photo.title || '';

    const pct = photo.week_photo_discount ? Math.round(photo.week_photo_discount * 100) : 25;
    document.querySelector('.week-popup-discount').textContent = `${pct}% הנחה השבוע על רכישה!`;

    document.getElementById('week-popup-close').onclick = dismiss;
    popup.addEventListener('click', e => { if (e.target === popup) dismiss(); });
    document.getElementById('week-popup-cta').onclick = () => { dismiss(); openBuyModal(photo); };

    popup.classList.add('open');
  }

  // אל תקפוץ באמצע רכישה/הדפסה בתהליך — נסה שוב בעוד קצת, אל תפריע למשתמש שכבר בתוך ה-funnel
  function anyPurchaseModalOpen() {
    return !!document.querySelector('.buy-modal.open, #cart-modal.open');
  }

  function showWhenFree(weekPhoto, retriesLeft) {
    if (dismissed()) return;
    if (anyPurchaseModalOpen()) {
      if (retriesLeft > 0) setTimeout(() => showWhenFree(weekPhoto, retriesLeft - 1), 5000);
      return;
    }
    show(weekPhoto);
  }

  window.addEventListener('photos-ready', () => {
    if (!PURCHASES_ENABLED || dismissed()) return;
    const weekPhoto = allPhotos.find(p => p.is_week_photo);
    if (!weekPhoto) return;
    setTimeout(() => showWhenFree(weekPhoto, 6), DELAY_MS);
  });
})();

// ===== SERVICE WORKER =====
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
