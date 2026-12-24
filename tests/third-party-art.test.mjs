import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleSalePhotos, servePhotoPage, isThirdPartyArt } from '../worker.js';

const list = JSON.parse(readFileSync(fileURLToPath(new URL('../data/third_party_art.json', import.meta.url)), 'utf8'));
const ART_ID = list.photos[0].id;
const OWN_ID = 'not-on-the-list-0001';

function envWith(row, results = []) {
  return {
    DB: {
      prepare() {
        return {
          bind() { return this; },
          first: async () => row,
          all: async () => ({ results }),
        };
      },
    },
  };
}

test('the list has unique ids, each with a tier and a kind', () => {
  const ids = list.photos.map(p => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const p of list.photos) {
    assert.match(p.tier, /^[AB]$/);
    assert.ok(['street_art', 'sculpture_or_installation', 'trademark'].includes(p.kind), p.id);
  }
  assert.equal(isThirdPartyArt(ART_ID), true);
  assert.equal(isThirdPartyArt(OWN_ID), false);
});

test('the sale endpoint never returns third-party art', async () => {
  const env = envWith(null, [{ id: ART_ID, title: 'mural' }, { id: OWN_ID, title: 'own' }]);
  const res = await handleSalePhotos(new Request('https://amitphotos.com/api/sale-photos'), env);
  const ids = (await res.json()).map(p => p.id);
  assert.deepEqual(ids, [OWN_ID]);
});

test('a third-party art photo page has no buy link, shop links or product price', async () => {
  const products = JSON.stringify([{ url: 'https://www.redbubble.com/i/sticker/x/123/abc', image: 'x.jpg', name: 'Sticker' }]);
  const row = { id: ART_ID, title: 'Mural', description: '', thumbnail: '/photos/thumb/a.webp', url: '/photos/a.webp', category: '', redbubble_products: products, zazzle_products: products };
  const html = await (await servePhotoPage(ART_ID, envWith(row))).text();
  assert.doesNotMatch(html, /class="buy"/);
  assert.doesNotMatch(html, /shop-section"/);
  assert.doesNotMatch(html, /product:price:amount/);
  assert.doesNotMatch(html, /acquireLicensePage/);
  assert.match(html, /אינו למכירה/);
});

test('an own photo page keeps its buy link and shop links', async () => {
  const products = JSON.stringify([{ url: 'https://www.redbubble.com/i/sticker/x/123/abc', image: 'x.jpg', name: 'Sticker' }]);
  const row = { id: OWN_ID, title: 'Flower', description: '', thumbnail: '/photos/thumb/b.webp', url: '/photos/b.webp', category: '', redbubble_products: products, zazzle_products: null };
  const html = await (await servePhotoPage(OWN_ID, envWith(row))).text();
  assert.match(html, /class="buy"/);
  assert.match(html, /shop-section"/);
  assert.match(html, /product:price:amount/);
});

test('the gallery never offers third-party art for sale or in shop strips', () => {
  const js = readFileSync(fileURLToPath(new URL('../assets/js/gallery.js', import.meta.url)), 'utf8');
  assert.match(js, /function canBuy\(photo\) \{ return PURCHASES_ENABLED && !isThirdPartyArt\(photo\); \}/);
  assert.match(js, /if \(isThirdPartyArt\(photo\)\) rbProducts = \[\];/);
  assert.match(js, /if \(isThirdPartyArt\(photo\)\) zzProducts = \[\];/);
});
