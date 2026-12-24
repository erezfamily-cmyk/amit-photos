import test from 'node:test';
import assert from 'node:assert/strict';
import { welcomeEmail3, pinterestDescriptionEn } from '../worker.js';

// While sales are closed (PAYMENTS_ENABLED !== 'true'), automatic emails and pins must not offer prints.

const sub = { id: 'tok123', name: 'Dana' };

test('welcome email 3 says prints are coming soon while sales are closed, in both languages', () => {
  const he = welcomeEmail3(sub, false, false).html;
  const en = welcomeEmail3(sub, true, false).html;
  assert.match(he, /ייפתחו בקרוב/);
  assert.doesNotMatch(he, /זמינה כהדפס/);
  assert.match(en, /coming soon/);
  assert.doesNotMatch(en, /is available as a print/);
});

test('welcome email 3 offers prints once sales are open', () => {
  assert.match(welcomeEmail3(sub, false, true).html, /זמינה כהדפס איכותי/);
  assert.match(welcomeEmail3(sub, true, true).html, /available as a print/);
});

test('welcome email 3 defaults to the closed wording when the flag is not passed', () => {
  assert.doesNotMatch(welcomeEmail3(sub, true).html, /is available as a print/);
});

test('english pin uses the photo description, skips a heading line, and offers prints only when open', () => {
  const photo = { description_en: 'Street Art in London\n\nA heron painted in black lines on old brick.' };
  const closed = pinterestDescriptionEn(photo, 'England', false);
  assert.ok(closed.startsWith('A heron painted in black lines on old brick.'));
  assert.doesNotMatch(closed, /Street Art in London/);
  assert.doesNotMatch(closed, /prints/);
  assert.match(pinterestDescriptionEn(photo, 'England', true), /Available as high-quality prints/);
});

test('english pin falls back to the generic line when the photo has no english description', () => {
  const text = pinterestDescriptionEn({ description_en: '' }, 'Israel', false);
  assert.match(text, /^Fine art photography by Israeli photographer Amit Erez\.\nIsrael\./);
  assert.ok(text.length < 500);
});
