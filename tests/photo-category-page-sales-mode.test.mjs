import test from 'node:test';
import assert from 'node:assert/strict';
import { servePhotoPage, handleCategoryPage } from '../worker.js';

const photo = { id: 'p1', title: 'אגם', description: 'אגם בסתיו', category: 'טבע', thumbnail: '/photos/thumb/p1.webp', url: '/photos/p1.webp' };

function envWith(row, vars = {}) {
  const stmt = { bind: () => stmt, first: async () => row, all: async () => ({ results: row ? [row] : [] }), run: async () => ({}) };
  return { DB: { prepare: () => stmt }, ...vars };
}
const OPEN = { PAYMENTS_ENABLED: 'true' };
const photoPage = async (vars, row = photo) => (await servePhotoPage('p1', envWith(row, vars))).text();
const categoryPage = async (vars) => (await handleCategoryPage('טבע', envWith(photo, vars))).text();
const schemaOf = (html) => JSON.parse(html.match(/ld\+json">([\s\S]*?)<\/script>/)[1]);

test('sales closed: the photo page is not presented as a product for sale', async () => {
  for (const vars of [{}, { PAYMENTS_ENABLED: 'false' }]) {
    const html = await photoPage(vars);
    assert.doesNotMatch(html, /product:|og:product|in stock|after purchase/);
    assert.match(html, /<meta property="og:description" content="אגם בסתיו" \/>/);
    assert.equal(schemaOf(html).acquireLicensePage, undefined);
  }
});

test('sales closed: the default description does not offer a purchase', async () => {
  assert.doesNotMatch(await photoPage({}, { ...photo, description: '' }), /דיגיטליות לרכישה/);
});

test('sales open: product metadata and purchase text are back', async () => {
  const html = await photoPage(OPEN);
  assert.match(html, /product:price:amount" content="5\.00"/);
  assert.match(html, /og:type" content="og:product"/);
  assert.match(schemaOf(html).acquireLicensePage, /photo=p1/);
});

test('the visible button follows the site-wide sales switch', async () => {
  const html = await photoPage({});
  assert.match(html, /href="\/assets\/css\/sales-mode\.css\?v=[0-9a-f]{8}"/);
  assert.match(html, /class="buy sales-only"[^>]*>לרכישת התמונה</);
  assert.match(html, /class="buy presale-only"[^>]*>לצילום בגלריה</);
});

test('category description offers purchases only while sales are open', async () => {
  assert.doesNotMatch(await categoryPage({}), /לרכישה/);
  assert.match(await categoryPage(OPEN), /זמינות לרכישה ולהורדה דיגיטלית/);
});
