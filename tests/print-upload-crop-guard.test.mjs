import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePrintUploadCrop, servePhoto } from '../worker.js';

// /api/print/upload-crop is public and writes to R2 with a permanent URL on the site.
// It must stay closed while purchases are off, accept only real JPEGs of a sane size,
// and be rate-limited per IP.

const JPEG = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4]);

function makeEnv({ payments = 'true', attempts = null } = {}) {
  const state = { puts: [], row: attempts };
  return {
    state,
    PAYMENTS_ENABLED: payments,
    PHOTOS: { async put(key, body) { state.puts.push(key); } },
    DB: {
      prepare(sql) {
        const stmt = {
          async run() {
            if (sql.startsWith('UPDATE crop_upload_attempts')) state.row.count += 1;
            if (sql.includes('INSERT INTO crop_upload_attempts')) state.row = { count: 1, first_attempt: new Date().toISOString() };
            return { success: true };
          },
          async first() { return sql.includes('FROM crop_upload_attempts') ? state.row : null; },
        };
        return { ...stmt, bind: () => stmt };
      },
    },
  };
}

const req = (body, headers = {}) => new Request('https://amitphotos.com/api/print/upload-crop', {
  method: 'POST', body, headers: { 'CF-Connecting-IP': '203.0.113.5', ...headers },
});

test('closed while purchases are disabled', async () => {
  const env = makeEnv({ payments: 'false' });
  const res = await handlePrintUploadCrop(req(JPEG), env);
  assert.equal(res.status, 503);
  assert.equal(env.state.puts.length, 0);
});

test('accepts a JPEG when purchases are on', async () => {
  const env = makeEnv();
  const res = await handlePrintUploadCrop(req(JPEG), env);
  assert.equal(res.status, 200);
  const { url } = await res.json();
  assert.match(url, /^https:\/\/amitphotos\.com\/photos\/crop-[0-9a-f-]{36}\.jpg$/);
  assert.equal(env.state.puts.length, 1);
});

test('rejects anything that is not a JPEG', async () => {
  const env = makeEnv();
  const res = await handlePrintUploadCrop(req(new TextEncoder().encode('<html><script>x</script>')), env);
  assert.equal(res.status, 415);
  assert.equal(env.state.puts.length, 0);
});

test('rejects oversized uploads by Content-Length', async () => {
  const env = makeEnv();
  const res = await handlePrintUploadCrop(req(JPEG, { 'Content-Length': String(26 * 1024 * 1024) }), env);
  assert.equal(res.status, 413);
  assert.equal(env.state.puts.length, 0);
});

test('rate-limits one IP after 10 uploads in an hour', async () => {
  const env = makeEnv({ attempts: { count: 10, first_attempt: new Date().toISOString() } });
  const res = await handlePrintUploadCrop(req(JPEG), env);
  assert.equal(res.status, 429);
  assert.equal(env.state.puts.length, 0);
});

test('served photos carry nosniff', async () => {
  const env = { PHOTOS: { async get() { return { body: 'x', httpMetadata: { contentType: 'image/jpeg' } }; } } };
  const res = await servePhoto('crop-x.jpg', env, new Request('https://amitphotos.com/photos/crop-x.jpg'));
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
});
