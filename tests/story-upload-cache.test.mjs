import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

// Every social post overwrites the same story/ file. On 27.12.2026 Instagram showed the previous reel under a
// new caption, because the address never changed and was marked as cacheable for a year.
function makeEnv() {
  const files = new Map();
  const statement = { bind: () => statement, first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) };
  return {
    ADMIN_PASSWORD: 'test-password',
    DB: { prepare: () => statement },
    ASSETS: { fetch: async () => new Response('', { status: 404 }) },
    PHOTOS: {
      put: async (key, body, options) => { files.set(key, { body, httpMetadata: options.httpMetadata }); },
      get: async (key) => files.get(key) || null,
    },
  };
}
const ctx = { waitUntil() {}, passThroughOnException() {} };
const upload = async (env, text) => {
  const res = await worker.fetch(new Request('https://amitphotos.com/api/admin/upload-story', {
    method: 'POST', body: text, headers: { 'X-Admin-Password': 'test-password', 'Content-Type': 'video/mp4' },
  }), env, ctx);
  assert.equal(res.status, 200);
  return (await res.json()).url;
};

test('each upload gets its own address and serves the new file uncached', async () => {
  const env = makeEnv();
  const first = await upload(env, 'first reel');
  const second = await upload(env, 'second reel');
  assert.notEqual(first, second);
  assert.match(second, /^https:\/\/amitphotos\.com\/photos\/story\/latest\.mp4\?v=/);
  const res = await worker.fetch(new Request(second), env, ctx);
  assert.equal(await res.text(), 'second reel');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
});

test('gallery photos keep their long cache', async () => {
  const env = makeEnv();
  await env.PHOTOS.put('abc.webp', 'photo', { httpMetadata: { contentType: 'image/webp' } });
  const res = await worker.fetch(new Request('https://amitphotos.com/photos/abc.webp'), env, ctx);
  assert.match(res.headers.get('Cache-Control'), /immutable/);
});
