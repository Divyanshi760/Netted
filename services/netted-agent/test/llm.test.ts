import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLlm } from '../src/llm/client.js';

const ctx = { decision: 'credit_limit', member: '0x1', features: {}, market: {}, candidates: [{ id: 'change' }] };
const valid = JSON.stringify({ candidateId: 'change', reason: 'lowest liquidity-adjusted cost', confidence: 'high' });
const ok = (content: string, usage = { prompt_tokens: 10, completion_tokens: 4 }) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }], usage }), { status: 200 });

test('a valid completion is parsed, tagged with the model, and its token usage is accumulated', async ({ mock }) => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => ok(valid));
  const llm = createLlm({ provider: 'gemini', key: 'k' });
  const result = await llm(ctx);
  assert.deepEqual(result, { candidateId: 'change', reason: 'lowest liquidity-adjusted cost', confidence: 'high', model: 'gemini-3.5-flash-lite' });
  assert.equal(llm.stats.calls, 1);
  assert.equal(llm.stats.inputTokens, 10);
  assert.equal(llm.stats.outputTokens, 4);

  // The request carries the deterministic settings and the verbatim system prompt (§9.2, §9.4).
  const init = fetchMock.mock.calls[0].arguments[1] as { body: string };
  const sent = JSON.parse(init.body);
  assert.equal(sent.model, 'gemini-3.5-flash-lite');
  assert.equal(sent.temperature, 0.2);
  assert.deepEqual(sent.response_format, { type: 'json_object' });
  assert.match(sent.messages[0].content, /^You are the Netted agent/);
});

test('a non-JSON completion rejects so the caller falls back (§16)', async ({ mock }) => {
  mock.method(globalThis, 'fetch', async () => ok('not json at all'));
  await assert.rejects(createLlm({ provider: 'gemini', key: 'k' })(ctx));
});

test('a schema-violating completion rejects (missing confidence)', async ({ mock }) => {
  mock.method(globalThis, 'fetch', async () => ok(JSON.stringify({ candidateId: 'change', reason: 'r' })));
  await assert.rejects(createLlm({ provider: 'gemini', key: 'k' })(ctx));
});

test('a provider error (e.g. a timeout/abort) rejects so the caller falls back', async ({ mock }) => {
  mock.method(globalThis, 'fetch', async () => { throw new DOMException('aborted', 'AbortError'); });
  await assert.rejects(createLlm({ provider: 'gemini', key: 'k' })(ctx));
});

test('a 5xx is retried once, then succeeds; two 5xx in a row reject', async ({ mock }) => {
  let n = 0;
  const retry = mock.method(globalThis, 'fetch', async () => (n++ === 0 ? new Response(null, { status: 503 }) : ok(valid)));
  assert.ok(await createLlm({ provider: 'gemini', key: 'k' })(ctx));
  assert.equal(retry.mock.callCount(), 2);

  mock.restoreAll();
  const down = mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(createLlm({ provider: 'gemini', key: 'k' })(ctx), /HTTP 503/);
  assert.equal(down.mock.callCount(), 2); // the single retry, then it gives up
});

test('a 429 opens a cooldown so the next call skips the provider entirely', async ({ mock }) => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429, headers: { 'retry-after': '60' } }));
  const llm = createLlm({ provider: 'gemini', key: 'k' });
  await assert.rejects(llm(ctx), /HTTP 429/);
  const afterFirst = fetchMock.mock.callCount();
  await assert.rejects(llm(ctx), /quota cooldown/);
  assert.equal(fetchMock.mock.callCount(), afterFirst); // no second network call during the cooldown
});

test('missing configuration never reaches the network, and ollama runs keyless', async ({ mock }) => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => ok(valid));
  await assert.rejects(createLlm({ provider: 'gemini' })(ctx), /not configured/);        // no key
  await assert.rejects(createLlm({ provider: 'bogus', key: 'k' })(ctx), /not configured/); // unknown provider
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.ok(await createLlm({ provider: 'ollama', model: 'llama3' })(ctx)); // ollama needs no key
});
