import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';

// A /learn analysis may combine rules: composition_rule is the main rule, secondary_rules up to two more
// (e.g. negative space + the rule of thirds). Real SQLite, fake Claude, fake R2. No network.

const ADMIN = 'test-admin-password';
const PHOTO = '1TestPhotoId_abc123';
const ctx = { waitUntil() {}, passThroughOnException() {} };

// The photo_analyses table as it is in production today: WITHOUT secondary_rules_json (the Worker adds it).
function setup() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE photos (id TEXT PRIMARY KEY, title TEXT, thumbnail TEXT, url TEXT, r2_key TEXT, description TEXT, category TEXT, published INTEGER DEFAULT 1, width INTEGER DEFAULT 1500, height INTEGER DEFAULT 1000);
    CREATE TABLE photo_analyses (photo_id TEXT PRIMARY KEY, composition_rule TEXT, annotations_json TEXT, camera_json TEXT, composition_html TEXT, tags_json TEXT, title TEXT, published_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, title_en TEXT, composition_html_en TEXT, camera_json_en TEXT);
    CREATE TABLE sessions (token TEXT, expires_at TEXT);
  `);
  sqlite.prepare("INSERT INTO photos (id, title, thumbnail, url, r2_key, description) VALUES (?, 'סירה בים', '/photos/thumb/x.webp', '/photos/x.webp', 'x.jpg', 'סירה')").run(PHOTO);
  const DB = {
    prepare(sql) {
      const run = args => ({
        async first() { return sqlite.prepare(sql).get(...args) || null; },
        async run() { const r = sqlite.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
      });
      return { bind: (...args) => run(args), ...run([]) };
    },
  };
  const PHOTOS = { async get() { return { size: 10, httpMetadata: { contentType: 'image/jpeg' }, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }; } };
  return { sqlite, env: { DB, PHOTOS, ADMIN_PASSWORD: ADMIN, ANTHROPIC_API_KEY: 'fake-claude-key' } };
}

const HTML = '<p><strong>מרחב שלילי:</strong> הים הריק.</p><p><strong>יחד:</strong> הסירה על קו השליש.</p>';
const valid = (extra = {}) => ({
  photo_id: PHOTO, composition_rule: 'negative_space', secondary_rules: ['rule_of_thirds'], composition_html: HTML,
  tags: ['מרחב שלילי'], annotations: [{ x_pct: 66, y_pct: 60, label: 'קו השליש', anchor: 'left' }], camera_analysis: {}, ...extra,
});
const call = (env, path, body, headers = { 'X-Admin-Password': ADMIN }) => worker.fetch(new Request('https://amitphotos.com' + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
}), env, ctx);
const get = (env, path) => worker.fetch(new Request('https://amitphotos.com' + path), env, ctx);

// Fake Claude: answers every call with `answer` and records the prompts.
function fakeClaude(answer) {
  const prompts = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).startsWith('https://api.anthropic.com/')) {
      try { prompts.push(JSON.parse(options.body).messages[0].content.find(c => c.type === 'text').text); } catch { prompts.push(''); }
      return Response.json({ content: [{ text: JSON.stringify(answer) }] });
    }
    return Response.json({}, { status: 404 });
  };
  return { prompts, restore: () => { globalThis.fetch = original; } };
}

// ----- save ------------------------------------------------------------------------------------------------------------------

test('save: the secondary rules are stored (the column is added to an older table)', async () => {
  const { sqlite, env } = setup();
  const res = await call(env, '/api/analyses/save', valid());
  assert.equal(res.status, 200);
  const stored = sqlite.prepare('SELECT composition_rule, secondary_rules_json FROM photo_analyses').get();
  assert.equal(stored.composition_rule, 'negative_space');
  assert.deepEqual(JSON.parse(stored.secondary_rules_json), ['rule_of_thirds']);
});

test('save: a single-rule analysis still saves, with no secondary rules', async () => {
  const { sqlite, env } = setup();
  const { secondary_rules, ...single } = valid();
  assert.equal((await call(env, '/api/analyses/save', single)).status, 200);
  assert.deepEqual(JSON.parse(sqlite.prepare('SELECT secondary_rules_json FROM photo_analyses').get().secondary_rules_json), []);
});

test('save: invalid secondary rules are refused and nothing is written', async () => {
  const cases = {
    'unknown rule': ['golden_spiral'],
    'the main rule again': ['negative_space'],
    'a repeat': ['rule_of_thirds', 'rule_of_thirds'],
    'more than two': ['rule_of_thirds', 'framing', 'symmetry'],
    'not a list': 'rule_of_thirds',
  };
  for (const [label, secondary] of Object.entries(cases)) {
    const { sqlite, env } = setup();
    const res = await call(env, '/api/analyses/save', valid({ secondary_rules: secondary }));
    assert.equal(res.status, 400, label);
    assert.equal((await res.json()).reason, 'SECONDARY_RULES_INVALID', label);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM photo_analyses').get().n, 0, label);
  }
});

// ----- generate ----------------------------------------------------------------------------------------------------------------

const modelAnswer = extra => ({
  composition_rule: 'negative_space', secondary_rules: [], annotations: [{ x_pct: 66, y_pct: 60, label: 'x', anchor: 'left' }],
  camera_analysis: {}, composition_html: HTML, tags: ['a'], ...extra,
});

test('generate: the owner rules are explained together and returned exactly, whatever the model wrote', async () => {
  const { sqlite, env } = setup();
  const claude = fakeClaude(modelAnswer({ composition_rule: 'symmetry', secondary_rules: ['framing'] }));
  try {
    const res = await call(env, '/api/analyses/generate', { photo_id: PHOTO, dry_run: true, rule: 'negative_space', secondary_rules: ['rule_of_thirds'] });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.composition_rule, 'negative_space');
    assert.deepEqual(body.secondary_rules, ['rule_of_thirds']);
    assert.ok(claude.prompts[0].includes('negative_space') && claude.prompts[0].includes('rule_of_thirds'), 'both rules are in the prompt');
    assert.ok(claude.prompts[0].includes('איך הם עובדים יחד'), 'the prompt asks how the rules work together');
    assert.ok(claude.prompts[0].includes('בדיוק 4 פסקאות'), 'a combined analysis gets its own paragraph on the combination');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM photo_analyses').get().n, 0, 'dry run: nothing saved');
  } finally { claude.restore(); }
});

test('generate: without a chosen rule the model may add secondary rules, cleaned (valid, no repeats, not the main, at most two)', async () => {
  const { env } = setup();
  const claude = fakeClaude(modelAnswer({ secondary_rules: ['rule_of_thirds', 'negative_space', 'rule_of_thirds', 'spiral', 'framing', 'symmetry'] }));
  try {
    const body = await (await call(env, '/api/analyses/generate', { photo_id: PHOTO, dry_run: true })).json();
    assert.deepEqual(body.secondary_rules, ['rule_of_thirds', 'framing']);
    assert.ok(claude.prompts[0].includes('secondary_rules'), 'the model is told it may name more rules');
  } finally { claude.restore(); }
});

test('generate: secondary rules without a chosen main rule are ignored', async () => {
  const { env } = setup();
  const claude = fakeClaude(modelAnswer());
  try {
    const body = await (await call(env, '/api/analyses/generate', { photo_id: PHOTO, dry_run: true, secondary_rules: ['rule_of_thirds'] })).json();
    assert.deepEqual(body.secondary_rules, []);
  } finally { claude.restore(); }
});

test('generate (saving): the secondary rules are stored with the analysis', async () => {
  const { sqlite, env } = setup();
  const claude = fakeClaude(modelAnswer({ secondary_rules: ['rule_of_thirds'] }));
  try {
    assert.equal((await call(env, '/api/analyses/generate', { photo_id: PHOTO })).status, 200);
    assert.deepEqual(JSON.parse(sqlite.prepare('SELECT secondary_rules_json FROM photo_analyses').get().secondary_rules_json), ['rule_of_thirds']);
  } finally { claude.restore(); }
});

// ----- second check and repair -------------------------------------------------------------------------------------------------

test('verify: each secondary rule gets its own verdict; one the check skipped is reported as unjudged', async () => {
  const { env } = setup();
  const claude = fakeClaude({
    claims: [{ claim: 'ים ריק', verdict: 'supported', reason: 'r' }], rule_fits: true, rule_reason: 'ok',
    secondary_check: [{ rule: 'rule_of_thirds', fits: false, reason: 'הסירה במרכז' }, { rule: 'symmetry', fits: true, reason: 'not claimed' }],
  });
  try {
    const res = await call(env, '/api/analyses/verify', { photo_id: PHOTO, composition_rule: 'negative_space', secondary_rules: ['rule_of_thirds', 'framing'], composition_html: HTML });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(body.secondary_check, [
      { rule: 'rule_of_thirds', fits: false, reason: 'הסירה במרכז' },
      { rule: 'framing', fits: null, reason: '' },
    ]);
    assert.ok(claude.prompts[0].includes('rule_of_thirds, framing'));
  } finally { claude.restore(); }
});

test('revise: a secondary rule the check found absent is dropped, never a new one added', async () => {
  const { env } = setup();
  const claude = fakeClaude({ composition_rule: 'negative_space', secondary_rules: ['rule_of_thirds', 'symmetry'], composition_html: HTML, annotations: [], tags: ['t'] });
  try {
    const res = await call(env, '/api/analyses/revise', {
      photo_id: PHOTO, composition_rule: 'negative_space', secondary_rules: ['rule_of_thirds'], composition_html: HTML,
      secondary_check: [{ rule: 'rule_of_thirds', fits: false, reason: 'במרכז' }],
    });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(body.secondary_rules, []);
    assert.ok(claude.prompts[0].includes('הסר אותם'));
  } finally { claude.restore(); }
});

test('revise with the lock: the owner rules are kept whatever the model wrote', async () => {
  const { env } = setup();
  const claude = fakeClaude({ composition_rule: 'symmetry', secondary_rules: [], composition_html: HTML, annotations: [], tags: ['t'] });
  try {
    const res = await call(env, '/api/analyses/revise', {
      photo_id: PHOTO, composition_rule: 'negative_space', secondary_rules: ['rule_of_thirds'], composition_html: HTML, lock_rule: true,
      problems: [{ claim: 'c', reason: 'r' }], secondary_check: [{ rule: 'rule_of_thirds', fits: false, reason: 'x' }],
    });
    const body = await res.json();
    assert.equal(body.composition_rule, 'negative_space');
    assert.deepEqual(body.secondary_rules, ['rule_of_thirds']);
  } finally { claude.restore(); }
});

// ----- weekly screening --------------------------------------------------------------------------------------------------------

test('candidates: the screening reports the further rules a photo clearly combines', async () => {
  const { env } = setup();
  const claude = fakeClaude({ rule: 'negative_space', also: ['rule_of_thirds', 'negative_space'], clarity: 0.9, reason: 'ים ריק, סירה על קו השליש' });
  try {
    const body = await (await call(env, '/api/analyses/candidates', { count: 1, pool: 1 })).json();
    assert.equal(body.candidates.length, 1);
    assert.equal(body.candidates[0].rule, 'negative_space');
    assert.deepEqual(body.candidates[0].secondary_rules, ['rule_of_thirds']);
  } finally { claude.restore(); }
});

// ----- public pages ------------------------------------------------------------------------------------------------------------

test('the analysis page names every rule and draws each one on the photo; the index card names them too', async () => {
  const { env } = setup();
  assert.equal((await call(env, '/api/analyses/save', valid())).status, 200);
  const page = await (await get(env, '/learn/' + PHOTO)).text();
  assert.ok(page.includes('מרחב שלילי + חוק השליש'), 'Hebrew badge');
  assert.ok(page.includes('Negative Space + Rule of Thirds'), 'English badge');
  assert.ok(page.includes('x1="33.3%"'), 'the rule-of-thirds grid is drawn');
  assert.ok(page.includes('rgba(224,85,85,0.07)'), 'the negative-space area is drawn');
  const index = await (await get(env, '/learn/')).text();
  assert.ok(index.includes('מרחב שלילי + חוק השליש'));
});

test('an older single-rule analysis renders as before', async () => {
  const { sqlite, env } = setup();
  sqlite.prepare("INSERT INTO photo_analyses (photo_id, composition_rule, annotations_json, camera_json, composition_html, tags_json, title, published_at) VALUES (?, 'symmetry', '[]', '{}', ?, '[]', 'סירה בים', '2026-01-01')").run(PHOTO, HTML);
  const res = await get(env, '/learn/' + PHOTO);
  assert.equal(res.status, 200);
  const page = await res.text();
  assert.ok(page.includes('>סימטריה<'));
  assert.ok(!page.includes('סימטריה + '), 'no combined label');
});
