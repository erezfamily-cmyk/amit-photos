import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const js = read('assets/js/gallery.js');
const html = read('index.html');
const css = read('assets/css/style.css');
const i18n = read('assets/js/i18n.js');
const catalog = JSON.parse(read('data/photos.json'));
const photos = new Map(catalog.map(p => [String(p.id), p]));
// photos.json lists Drive IDs only. After duplicate hiding (PR #274) these captions
// sit on the copy that stayed published; the hidden Drive copy is the same photo.
const SAME_PHOTO_DRIVE_ID = {
  '20d72bb3-e052-4338-aa68-2d95133cbb08': '19Q-SGNEyuCzAc8cbmMMeXeSzVpaFJazV',
  '749ce210-a5a6-45c3-8c7f-e45a13b925b6': '1DKV8fePHvPbFLArxDDCRuGsX9eT48ZKd',
  '1fb50756-c5db-4885-9923-a933b44d4064': '1c_MjQDRqBDKXXUs8J2IRYpUtq68hF0d5',
  '656e9748-85cc-4f86-9784-0a8fec03caa5': '1T_sZuDJIECAtqscPBtZ1qoi7KECxxmLu',
  '6831fae6-c904-4e91-b0a9-3eba4b7f3b73': '1qAYmV4wg-5I8isvUTrP1kZnT1leAHkvA',
  'b6f3a48e-f597-4428-9153-aaa52e519a5a': '1WZUI8vzx_VBpg6yfXb_mAth6guweU2JH',
};
const catalogPhoto = id => photos.get(id) || photos.get(SAME_PHOTO_DRIVE_ID[id]);

const matched = js.match(/const EXPERIENCE_EDITORIAL_CAPTIONS = Object\.freeze\((\{[\s\S]*?\})\);/);
assert.ok(matched, 'Editorial pilot is an explicit, finite photo allowlist');
const captions = JSON.parse(JSON.stringify(vm.runInNewContext('(' + matched[1] + ')')));

test('eight bilingual editorial captions point to real catalog photographs', () => {
  const ids = Object.keys(captions);
  assert.equal(ids.length, 8);
  assert.equal(new Set(ids).size, 8);
  for (const id of ids) {
    assert.ok(catalogPhoto(id), 'missing catalog photo ' + id);
    assert.equal(typeof captions[id].he, 'string');
    assert.equal(typeof captions[id].en, 'string');
    assert.ok(captions[id].he.length >= 65 && captions[id].he.length <= 240);
    assert.ok(captions[id].en.length >= 70 && captions[id].en.length <= 270);
    assert.ok(catalogPhoto(id).thumbnail, 'no preview for photo ' + id);
  }
});

test('experience text is an optional lightbox enhancement and never a second repeated paragraph', () => {
  assert.match(html, /<div id="lb-experience-story"[^>]*hidden/);
  assert.match(html, /id="lb-experience-story-text"/);
  assert.match(html, /id="lb-experience-wall"/);
  assert.match(html, /data-i18n="experience\.story\.eyebrow"/);
  assert.match(html, /data-i18n="experience\.story\.wall"/);
  assert.match(js, /const available = experiencePublicGalleryVerified && photo/);
  assert.match(js, /allPhotos\.some\(p => String\(p\.id\) === String\(photo\.id\)\)/);
  assert.match(js, /box\.hidden = true/);
  assert.match(js, /box\.hidden = false/);
  assert.match(js, /descEl\.style\.display = !hasEditorialCaption && descText \? 'block' : 'none'/);
  assert.match(js, /const hasEditorialCaption = renderExperienceEditorialCaption\(photo\)/);
  assert.doesNotMatch(html, /<p[^>]*id="lb-experience-story-text"[^>]*>[^<\s]/);
});

test('localized captions change with language and wall CTA calls the existing safe preview', () => {
  assert.match(js, /caption\[getLang\(\) === 'en' \? 'en' : 'he'\]/);
  assert.match(js, /if \(document\.getElementById\('lightbox'\)\?\.classList\.contains\('open'\)/);
  assert.match(js, /document\.getElementById\('lb-wall'\)\?\.click\(\)/);
  for (const key of ['experience.story.eyebrow', 'experience.story.wall', 'experience.story.aria']) {
    assert.equal(i18n.split("'" + key + "':").length, 3, key + ' must have both HE and EN');
  }
});

test('story UI is tasteful, mobile-friendly, hidden without data and respects existing payment guards', () => {
  assert.match(css, /\.lb-experience-story\[hidden\] \{ display: none !important; \}/);
  assert.match(css, /#lb-experience-story-text \{/);
  assert.match(css, /@media \(max-width: 600px\)/);
  assert.match(js, /let PURCHASES_ENABLED = false;/);
  assert.doesNotMatch(js.slice(js.indexOf('function renderExperienceEditorialCaption('), js.indexOf('function openLightbox(idx)')), /openBuyModal|fetch\(|PAYMENTS_ENABLED = true/);
});
