import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeFetch, currentClaudeModel } from '../worker.js';

// claudeFetch: the wrapper every non-learn Claude call in the worker goes through. Fake fetch, no network.

const URL_ = 'https://api.anthropic.com/v1/messages';

function withFakeFetch(reply, fn) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = typeof reply === 'function' ? reply(calls.length) : reply;
    return new Response(JSON.stringify(r.body), { status: r.status || 200, headers: { 'content-type': 'application/json' } });
  };
  return fn(calls).finally(() => { globalThis.fetch = original; });
}

function init(body, headers = {}) {
  return { method: 'POST', headers: { 'x-api-key': 'k', 'anthropic-version': '2023-06-01', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

test('old model ids run on the current model of the same tier', () => {
  assert.equal(currentClaudeModel('claude-haiku-4-5-20251001'), 'claude-haiku-5-5');
  assert.equal(currentClaudeModel('claude-sonnet-4-6'), 'claude-sonnet-5-5');
  assert.equal(currentClaudeModel('claude-opus-4-8'), 'claude-opus-5-5');
  assert.equal(currentClaudeModel('claude-opus-5-5'), 'claude-opus-5-5');
});

test('request: current model, effort by tier, thinking room, no sampling params, fallback only off Haiku', async () => {
  const ok = { body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }] } };
  await withFakeFetch(ok, async (calls) => {
    await claudeFetch(URL_, init({ model: 'claude-sonnet-4-6', max_tokens: 1500, temperature: 0.7, messages: [{ role: 'user', content: 'x' }] }));
    const b = calls[0].body;
    assert.equal(b.model, 'claude-sonnet-5-5');
    assert.equal(b.output_config.effort, 'medium');
    assert.equal(b.max_tokens, 9500);
    assert.equal('temperature' in b, false);
    assert.equal(b.fallbacks, 'default');
    assert.equal(calls[0].init.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  });
  await withFakeFetch(ok, async (calls) => {
    await claudeFetch(URL_, init({ model: 'claude-haiku-4-5-20251001', max_tokens: 200, messages: [{ role: 'user', content: 'x' }] }));
    const b = calls[0].body;
    assert.equal(b.model, 'claude-haiku-5-5');
    assert.equal(b.output_config.effort, 'low');
    assert.equal('fallbacks' in b, false);
    assert.equal(calls[0].init.headers['anthropic-beta'], undefined);
  });
});

test('thinking blocks are removed so content[0] is the answer', async () => {
  const reply = { body: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"a":1}' }] } };
  await withFakeFetch(reply, async () => {
    const res = await claudeFetch(URL_, init({ model: 'claude-opus-4-8', max_tokens: 100, messages: [{ role: 'user', content: 'x' }] }));
    const data = await res.json();
    assert.equal(data.content[0].text, '{"a":1}');
  });
});

test('forced tool_choice becomes auto with the tool named in the prompt, and the tool call is kept', async () => {
  const reply = { body: { stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '' }, { type: 'tool_use', name: 'save', input: { a: 1 } }] } };
  await withFakeFetch(reply, async (calls) => {
    const res = await claudeFetch(URL_, init({
      model: 'claude-sonnet-4-6', max_tokens: 100,
      tools: [{ name: 'save', input_schema: { type: 'object' } }], tool_choice: { type: 'tool', name: 'save' },
      messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }],
    }));
    const b = calls[0].body;
    assert.deepEqual(b.tool_choice, { type: 'auto' });
    assert.match(b.messages[0].content.at(-1).text, /calling the save tool/);
    const data = await res.json();
    assert.equal(data.content[0].type, 'tool_use');
  });
});

test('refusal and empty answers come back as errors, and a 529 is retried once', async () => {
  await withFakeFetch({ body: { stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] } }, async () => {
    const res = await claudeFetch(URL_, init({ model: 'claude-sonnet-4-6', max_tokens: 10, messages: [{ role: 'user', content: 'x' }] }));
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /refusal: cyber/);
  });
  await withFakeFetch({ body: { stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: '' }] } }, async () => {
    const res = await claudeFetch(URL_, init({ model: 'claude-sonnet-4-6', max_tokens: 10, messages: [{ role: 'user', content: 'x' }] }));
    assert.equal(res.status, 502);
  });
  const flaky = (n) => (n === 1 ? { status: 529, body: { error: 'overloaded' } } : { body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } });
  await withFakeFetch(flaky, async (calls) => {
    const res = await claudeFetch(URL_, init({ model: 'claude-haiku-4-5', max_tokens: 10, messages: [{ role: 'user', content: 'x' }] }));
    assert.equal(res.status, 200);
    assert.equal(calls.length, 2);
  });
});
