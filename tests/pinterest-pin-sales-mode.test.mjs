import test from 'node:test';
import assert from 'node:assert/strict';
import { autoPostPhotoToPinterest, handlePinterestSyncEn } from '../worker.js';

// Both routes that post English pins outside the daily job must follow the sales switch too.

const photo = { id: 'p1', title: 'אגם', category: 'יוון', url: '/photos/p1.webp', description: 'אגם' };

function envWith(vars) {
  const settings = { pinterest_access_token: 'tok', pinterest_token_expires_at: String(Date.now() + 3600e3) };
  const prepare = (sql) => {
    let args = [];
    const stmt = {
      bind: (...a) => { args = a; return stmt; },
      first: async () => {
        const key = sql.match(/key='(\w+)'/)?.[1] ?? args[0];
        if (String(key).startsWith('pinterest_board')) return { value: String(key).includes('_en_') ? 'board-en' : 'board-he' };
        return settings[key] ? { value: settings[key] } : null;
      },
      all: async () => ({ results: [photo] }),
      run: async () => ({}),
    };
    return stmt;
  };
  return { ADMIN_PASSWORD: 'test', DB: { prepare }, ...vars };
}

async function englishPin(post, vars) {
  const pins = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.pinterest.com/v5/pins');
    pins.push(JSON.parse(init.body));
    return Response.json({ id: 'pin' });
  };
  try { await post(envWith(vars)); } finally { globalThis.fetch = realFetch; }
  const english = pins.filter((p) => p.board_id === 'board-en');
  assert.equal(english.length, 1);
  return english[0].description;
}

const routes = {
  'pin posted after an upload': (env) => autoPostPhotoToPinterest('p1', photo, env),
  'English pin sync': (env) => handlePinterestSyncEn(
    new Request('https://amitphotos.com/api/pinterest/sync-en', { method: 'POST', headers: { 'X-Admin-Password': 'test' } }), env),
};

for (const [name, post] of Object.entries(routes)) {
  test(`${name}: offers prints only while sales are open`, async () => {
    const closed = await englishPin(post, { PAYMENTS_ENABLED: 'false' });
    assert.doesNotMatch(closed, /prints/);
    assert.match(closed, /More at amitphotos\.com\./);
    assert.match(await englishPin(post, { PAYMENTS_ENABLED: 'true' }), /Available as high-quality prints/);
  });
}
