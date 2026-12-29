import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLocationsSuggest, handleTrackEvent } from '../worker.js';

// /api/locations/suggest sends Amit an email per call and /api/track writes to D1 per call.
// Both are public, so each IP is capped (fixed window, one atomic UPSERT in rate_limits).

function makeEnv({ failDb = false } = {}) {
  const limits = new Map();
  const state = { mails: 0, events: 0 };
  globalThis.fetch = async (url) => {
    if (String(url).includes('resend.com')) state.mails += 1;
    return new Response('{}', { status: 200 });
  };
  const env = {
    state,
    RESEND_API_KEY: 'test',
    DB: {
      prepare(sql) {
        const stmt = (args) => ({
          async run() {
            if (failDb) throw new Error('D1 down');
            if (sql.includes('INSERT INTO photo_events')) state.events += 1;
            return { success: true };
          },
          async first() {
            if (failDb) throw new Error('D1 down');
            if (sql.includes('INSERT INTO rate_limits')) {
              const [bucket, ip, now, cutoff] = args;
              const k = `${bucket}|${ip}`;
              const r = limits.get(k);
              if (!r || r.window_start < cutoff) limits.set(k, { count: 1, window_start: now });
              else r.count += 1;
              return { count: limits.get(k).count };
            }
            return null;
          },
        });
        return { ...stmt([]), bind: (...a) => stmt(a) };
      },
    },
  };
  return env;
}

const post = (path, body, ip = '198.51.100.7') => new Request(`https://amitphotos.com${path}`, {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
});

test('suggest: 3 per IP per window, the 4th gets 429 and sends no mail', async () => {
  const env = makeEnv();
  for (let i = 0; i < 3; i++) {
    const r = await handleLocationsSuggest(post('/api/locations/suggest', { type: 'new', message: 'hi' }), env);
    assert.equal(r.status, 200);
  }
  const r4 = await handleLocationsSuggest(post('/api/locations/suggest', { type: 'new', message: 'hi' }), env);
  assert.equal(r4.status, 429);
  assert.equal(env.state.mails, 3);
  const other = await handleLocationsSuggest(post('/api/locations/suggest', { type: 'new', message: 'hi' }, '198.51.100.8'), env);
  assert.equal(other.status, 200);
});

test('suggest: oversized message rejected before any mail', async () => {
  const env = makeEnv();
  const r = await handleLocationsSuggest(post('/api/locations/suggest', { type: 'new', message: 'x'.repeat(5001) }), env);
  assert.equal(r.status, 413);
  assert.equal(env.state.mails, 0);
});

test('suggest: fails closed when D1 is unavailable', async () => {
  const env = makeEnv({ failDb: true });
  const r = await handleLocationsSuggest(post('/api/locations/suggest', { type: 'new', message: 'hi' }), env);
  assert.equal(r.status, 503);
  assert.equal(env.state.mails, 0);
});

test('track: capped at 300 events per IP per hour', async () => {
  const env = makeEnv();
  const body = { event_type: 'photo_view', photo_id: 'p1' };
  for (let i = 0; i < 300; i++) await handleTrackEvent(post('/api/track', body), env);
  const r = await handleTrackEvent(post('/api/track', body), env);
  assert.equal(r.status, 429);
  assert.equal(env.state.events, 300);
});
