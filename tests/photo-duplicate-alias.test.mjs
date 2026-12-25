import test from 'node:test';
import assert from 'node:assert/strict';
import { servePhotoPage, photoAliasTarget, handlePhotoAlias, handleLearnAnalysis } from '../worker.js';

// 25.12.2026: duplicate photos are hidden (published=0) with duplicate_of pointing at the kept copy.
// Old Pinterest pins, posts and indexed /photo/{id} pages must reach the kept copy, not an empty page.
const KEPT = 'kept-uuid';
const DUP = '1DriveDuplicateId';

function aliasEnv({ aliasTo = KEPT, throws = false } = {}) {
  const sql = [];
  let assetsFetched = false;
  const env = {
    DB: {
      prepare(q) {
        sql.push(q);
        const api = {
          bind: () => api,
          first: async () => {
            if (q.includes('duplicate_of')) {
              if (throws) throw new Error('no such column: duplicate_of');
              return aliasTo ? { id: aliasTo } : null;
            }
            return null; // the hidden copy is not published
          },
          all: async () => ({ results: [] }),
          run: async () => ({}),
        };
        return api;
      },
    },
    ASSETS: { fetch: async () => { assetsFetched = true; return new Response('[]'); } },
  };
  return { env, sql, assetsFetched: () => assetsFetched };
}

test('photoAliasTarget returns the kept id only for a hidden copy whose target is published', async () => {
  const { env, sql } = aliasEnv();
  assert.equal(await photoAliasTarget(env, DUP), KEPT);
  const q = sql.find(s => s.includes('duplicate_of'));
  assert.match(q, /d\.published = 0/);
  assert.match(q, /t\.published = 1/);
  assert.equal(await photoAliasTarget(aliasEnv({ aliasTo: null }).env, DUP), null);
  assert.equal(await photoAliasTarget(env, ''), null);
});

test('photoAliasTarget fails soft when the column does not exist yet', async () => {
  assert.equal(await photoAliasTarget(aliasEnv({ throws: true }).env, DUP), null);
});

test('/photo/{hidden duplicate} answers 301 to the kept copy before the photos.json fallback', async () => {
  const ctx = aliasEnv();
  const res = await servePhotoPage(DUP, ctx.env);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('Location'), `https://amitphotos.com/photo/${KEPT}`);
  assert.equal(ctx.assetsFetched(), false);
});

test('/photo/{unknown id} without an alias keeps the old behaviour', async () => {
  const ctx = aliasEnv({ aliasTo: null });
  const res = await servePhotoPage('nothing-here', ctx.env);
  assert.equal(res.status, 200);
  assert.equal(ctx.assetsFetched(), true);
});

test("/learn/{hidden duplicate} redirects to the kept copy's analysis", async () => {
  const res = await handleLearnAnalysis(aliasEnv().env, DUP);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('Location'), `https://amitphotos.com/learn/${KEPT}`);
  const missing = await handleLearnAnalysis(aliasEnv({ aliasTo: null }).env, DUP);
  assert.equal(missing.status, 404);
});

test('/api/photo-alias returns {id} for the gallery deep link', async () => {
  const req = (id) => new Request(`https://amitphotos.com/api/photo-alias?id=${encodeURIComponent(id)}`);
  assert.deepEqual(await (await handlePhotoAlias(req(DUP), aliasEnv().env)).json(), { id: KEPT });
  assert.deepEqual(await (await handlePhotoAlias(req(DUP), aliasEnv({ aliasTo: null }).env)).json(), { id: null });
});
