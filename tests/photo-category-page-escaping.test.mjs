import test from 'node:test';
import assert from 'node:assert/strict';
import { servePhotoPage, handleCategoryPage } from '../worker.js';

const EVIL = `x"><img src=q onerror=alert(1)></title></script><script>alert(1)</script>`;

function envWith(photo, list = []) {
  const stmt = { bind: () => stmt, first: async () => photo, all: async () => ({ results: list }), run: async () => ({}) };
  return { DB: { prepare: () => stmt } };
}

// Every field the two pages read from the database, filled with markup.
const evilPhoto = {
  id: 'p1', title: EVIL, description: EVIL, category: EVIL,
  thumbnail: `/photos/thumb/${EVIL}`, url: `/photos/${EVIL}`,
  redbubble_products: JSON.stringify([{ url: `https://r.example/${EVIL}`, image: `https://r.example/${EVIL}`, name: EVIL }]),
  zazzle_products: JSON.stringify([{ url: `https://z.example/${EVIL}`, image: `https://z.example/${EVIL}`, name: EVIL }]),
};
const related = { id: `p2${EVIL}`, title: EVIL, thumbnail: `/photos/thumb/${EVIL}` };

function assertNoInjection(html) {
  assert.ok(!html.includes('<img src=q'), 'no injected element');
  assert.ok(!html.includes('<script>alert(1)'), 'no injected script');
  for (const [, json] of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) JSON.parse(json);
}

test('/photo/{id} escapes text, URLs and shop product data', async () => {
  const html = await (await servePhotoPage('p1', envWith(evilPhoto, [related]))).text();
  assertNoInjection(html);
  assert.match(html, /class="rb-item"/, 'Redbubble block rendered');
  assert.match(html, /class="zz-item"/, 'Zazzle block rendered');
  assert.match(html, /class="rel-grid"/, 'related photos rendered');
});

test('/category/{name} escapes text and URLs', async () => {
  const html = await (await handleCategoryPage(EVIL, envWith(null, [evilPhoto, related]))).text();
  assertNoInjection(html);
  assert.match(html, /class="card"/);
});

test('Redbubble names that are stored already encoded are not encoded twice', async () => {
  const products = JSON.stringify([{ url: 'https://r.example/1', image: 'https://r.example/1.jpg', name: '&quot;Sea &amp; Sand&quot; Pillow' }]);
  const html = await (await servePhotoPage('p1', envWith({ ...evilPhoto, redbubble_products: products, zazzle_products: null }))).text();
  assert.ok(html.includes('<div class="rb-label">&quot;Sea &amp; Sand&quot; Pillow</div>'));
  assert.ok(!html.includes('&amp;quot;'));
});

test('ordinary Hebrew titles and quotes display unchanged', async () => {
  const photo = { ...evilPhoto, title: 'סן דיאגו - ארה"ב', description: 'חוף & ים', category: 'ישראל', url: '/photos/a.webp', thumbnail: '/photos/thumb/a.webp', redbubble_products: null, zazzle_products: null };
  const html = await (await servePhotoPage('p1', envWith(photo))).text();
  assert.match(html, /<h1>סן דיאגו - ארה&quot;ב<\/h1>/);
  assert.match(html, /<p class="desc">חוף &amp; ים<\/p>/);
  assert.match(html, /<meta property="og:image" content="https:\/\/amitphotos\.com\/photos\/a\.webp" \/>/);
  const schema = JSON.parse(html.match(/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(schema.name, 'סן דיאגו - ארה"ב');
});
