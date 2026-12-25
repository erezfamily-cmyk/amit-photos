import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLearnIndex } from '../worker.js';

function envWith(rows) {
  const prepare = (q) => {
    const api = {
      bind: () => api,
      all: async () => ({ results: /COUNT\(\*\)/.test(q) ? [{ total: rows.length }] : /SELECT a\.photo_id/.test(q) ? rows : [] }),
      first: async () => null,
      run: async () => ({}),
    };
    return api;
  };
  return { DB: { prepare } };
}
const row = (id, title, thumbnail) => ({ photo_id: id, title, thumbnail, composition_rule: 'framing', tags_json: '[]', published_at: '2026-12-01' });
const render = async (rows) => (await handleLearnIndex(envWith(rows), new Request('https://amitphotos.com/learn/'))).text();

test('/learn/ shares the newest analysis that has an image, as an absolute URL', async () => {
  const html = await render([row('a', 'ללא תמונה', ''), row('b', 'אור "רך"', '/photos/thumb/b.webp'), row('c', 'ישן', '/photos/thumb/c.webp')]);
  assert.match(html, /<meta property="og:image" content="https:\/\/amitphotos\.com\/photos\/thumb\/b\.webp">/);
  assert.match(html, /<meta name="twitter:image" content="https:\/\/amitphotos\.com\/photos\/thumb\/b\.webp">/);
  assert.match(html, /<meta property="og:image:alt" content="אור &quot;רך&quot;">/);
  assert.equal(html.match(/property="og:image"/g).length, 1);
});

test('/learn/ keeps a full image URL as it is', async () => {
  const html = await render([row('a', 'א', 'https://amitphotos.com/photos/thumb/a.webp')]);
  assert.match(html, /property="og:image" content="https:\/\/amitphotos\.com\/photos\/thumb\/a\.webp"/);
});

test('/learn/ without analyses has no empty image tag', async () => {
  assert.doesNotMatch(await render([]), /og:image|twitter:image/);
});
