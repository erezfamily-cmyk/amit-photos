import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePinterestAuth, handlePinterestCallback } from '../worker.js';

// Only a signed-in admin can start the Pinterest connection, and the callback must
// carry a one-time state that the server stored and the same browser holds in a cookie.
// Otherwise anyone could post their own Pinterest code to the callback and swap the
// account the site posts to.

function makeEnv() {
  const states = new Map();
  const state = { tokenExchanges: 0 };
  globalThis.fetch = async (url) => {
    if (String(url).includes('/oauth/token')) {
      state.tokenExchanges += 1;
      return new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }));
    }
    return new Response(JSON.stringify({ username: 'u' }));
  };
  const env = {
    state, PINTEREST_APP_ID: 'app', PINTEREST_APP_SECRET: 'sec',
    DB: {
      prepare(sql) {
        const stmt = (args) => ({
          async run() {
            if (sql.startsWith('INSERT INTO oauth_states')) states.set(args[0], { provider: args[1], expires_at: args[2] });
            if (sql.startsWith('DELETE FROM oauth_states WHERE state')) {
              const r = states.get(args[0]);
              if (r && r.expires_at > args[1]) { states.delete(args[0]); return { meta: { changes: 1 } }; }
              return { meta: { changes: 0 } };
            }
            return { meta: { changes: 0 } };
          },
          async first() {
            if (sql.includes('FROM sessions')) return args[0] === 'good-session' ? { token: 'good-session' } : null;
            return null;
          },
          async all() { return { results: [] }; },
        });
        return { ...stmt([]), bind: (...a) => stmt(a) };
      },
    },
  };
  return env;
}

const get = (path, cookie) => new Request(`https://amitphotos.com${path}`, { headers: cookie ? { Cookie: cookie } : {} });

test('auth: anonymous visitor cannot start the flow', async () => {
  const env = makeEnv();
  const res = await handlePinterestAuth(get('/api/pinterest/auth'), env);
  assert.equal(res.status, 302);
  assert.match(res.headers.get('Location'), /login_required/);
});

test('callback: no state means no token exchange', async () => {
  const env = makeEnv();
  const res = await handlePinterestCallback(get('/api/pinterest/callback?code=attacker'), env);
  assert.match(res.headers.get('Location'), /invalid_state/);
  assert.equal(env.state.tokenExchanges, 0);
});

test('admin flow works once, and the state cannot be replayed', async () => {
  const env = makeEnv();
  const start = await handlePinterestAuth(get('/api/pinterest/auth', 'admin_session=good-session'), env);
  const loc = new URL(start.headers.get('Location'));
  const st = loc.searchParams.get('state');
  assert.ok(st);
  assert.match(start.headers.get('Set-Cookie'), new RegExp(`pinterest_oauth_state=${st};.*SameSite=Lax`));

  const ok = await handlePinterestCallback(get(`/api/pinterest/callback?code=c&state=${st}`, `pinterest_oauth_state=${st}`), env);
  assert.match(ok.headers.get('Location'), /pinterest=connected/);
  assert.equal(env.state.tokenExchanges, 1);

  const replay = await handlePinterestCallback(get(`/api/pinterest/callback?code=c2&state=${st}`, `pinterest_oauth_state=${st}`), env);
  assert.match(replay.headers.get('Location'), /invalid_state/);
  assert.equal(env.state.tokenExchanges, 1);
});

test('callback: valid state from another browser (no matching cookie) is refused', async () => {
  const env = makeEnv();
  const start = await handlePinterestAuth(get('/api/pinterest/auth', 'admin_session=good-session'), env);
  const st = new URL(start.headers.get('Location')).searchParams.get('state');
  const res = await handlePinterestCallback(get(`/api/pinterest/callback?code=c&state=${st}`), env);
  assert.match(res.headers.get('Location'), /invalid_state/);
  assert.equal(env.state.tokenExchanges, 0);
});
