import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keccak256, stringToHex } from 'viem';
import { canonicalJson, prepareDecision } from '../src/hcs/log.js';

test('canonicalJson sorts keys recursively, stringifies bigints, and emits no whitespace', () => {
  assert.equal(canonicalJson({ b: 1n, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":"1"}');
  assert.equal(canonicalJson({ reason: 'hi', v: 1 }), '{"reason":"hi","v":1}');
});

test('canonicalJson is independent of key insertion order, including integer-like keys', () => {
  assert.equal(canonicalJson({ x: 1, y: 2 }), canonicalJson({ y: 2, x: 1 }));
  // JS iterates integer keys numerically (2 before 10); canonicalJson re-sorts lexicographically,
  // so the output is stable no matter how the object was built. This is why the reasonHash reproduces.
  assert.equal(canonicalJson({ '10': 'a', '2': 'b' }), '{"10":"a","2":"b"}');
  assert.equal(canonicalJson({ '2': 'b', '10': 'a' }), '{"10":"a","2":"b"}');
});

test('canonicalJson preserves array order, canonicalizes elements, and matches JSON null/undefined semantics', () => {
  assert.equal(canonicalJson([{ b: 1n, a: 2 }, 3n]), '[{"a":2,"b":"1"},"3"]');
  assert.equal(canonicalJson({ a: undefined, b: 1 }), '{"b":1}'); // undefined object fields dropped
  assert.equal(canonicalJson([undefined, 1]), '[null,1]');        // undefined array holes become null
});

test('the bytes submitted to HCS are exactly the bytes the reasonHash commits to (even after a JSON round-trip)', () => {
  // prepareDecision hashes canonicalJson(decision) and stores JSON.parse of it; createAudit later
  // submits canonicalJson(stored message). This asserts those two byte strings are identical, which
  // is the whole guarantee linking the on-chain event's reasonHash to the audited message.
  const original = {
    v: 1, type: 'decision', id: 'abc', ts: 100, kind: 'bridge_loan', policy: 'ai', subject: '0xabc',
    inputs: { principal: 11_000_000n, '10': 'x', '2': 'y' }, chosen: { kind: 'bridge_loan' },
    alternatives: ['noop'], reason: 'short', llm: 'ok',
  };
  const { decision, reasonHash } = prepareDecision(original);
  const hashedBytes = canonicalJson(decision);                 // what reasonHash was taken over
  const submittedBytes = canonicalJson(JSON.parse(hashedBytes)); // what createAudit submits (audit.ts)
  assert.equal(submittedBytes, hashedBytes);
  assert.equal(reasonHash, keccak256(stringToHex(submittedBytes)));
});

test('prepareDecision produces the same reasonHash regardless of how the caller ordered the fields', () => {
  const build = (inputs: object) => prepareDecision({
    v: 1, type: 'decision', id: 'd', ts: 1, kind: 'credit_limit', policy: 'ai', subject: '0x1',
    inputs, chosen: { kind: 'credit_limit' }, alternatives: [], reason: 'r', llm: 'none',
  }).reasonHash;
  assert.equal(build({ a: 1n, b: 2n }), build({ b: 2n, a: 1n }));
});

test('prepareDecision trims alternatives, then inputs to 4 keys, then the reason, and the hash tracks the trimmed body', () => {
  const original = {
    v: 1, type: 'decision', reason: '🚀'.repeat(240), alternatives: ['x'.repeat(1000)],
    inputs: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 'y'.repeat(600) },
  };
  const { decision, reasonHash } = prepareDecision(original);
  const body = canonicalJson(decision);
  assert.ok(Buffer.byteLength(body) < 1000);
  assert.equal((decision as { alternatives?: unknown }).alternatives, undefined); // dropped first
  assert.equal(Object.keys((decision as { inputs: object }).inputs).length, 4);   // then inputs to 4 keys
  assert.equal(reasonHash, keccak256(stringToHex(body)));                         // hash over the trimmed body
  assert.deepEqual(original.alternatives, ['x'.repeat(1000)]);                    // original is not mutated
});
