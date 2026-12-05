import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keccak256, stringToHex } from 'viem';
import { base64ToBytes, parseMessage, pairDecisions, recomputeReasonHash, type MirrorTopicMessage } from './hcs.ts';

// A decision body as the agent submits it (canonical JSON; keys happen to be sorted here).
const decisionBody = JSON.stringify({
  v: 1, type: 'decision', id: 'dec-1', ts: 1796421696, kind: 'credit_limit', policy: 'ai',
  subject: 'editor.netted.eth', inputs: { a: 1 }, chosen: { action: 'setCreditLimit', amount: '18.6 LUSD' },
  reason: 'within step-up cap', llm: 'gemini',
});
const expectedHash = keccak256(stringToHex(decisionBody));

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

const decisionMsg: MirrorTopicMessage = { consensus_timestamp: '1796421696.0', message: b64(decisionBody), sequence_number: 22 };
const execBody = JSON.stringify({ v: 1, type: 'exec', decisionId: 'dec-1', reasonHash: expectedHash, status: 'ok', tx: '0xabc' });
const execMsg: MirrorTopicMessage = { consensus_timestamp: '1796421708.0', message: b64(execBody), sequence_number: 23 };

test('base64ToBytes round-trips utf8 bytes', () => {
  const bytes = base64ToBytes(b64(decisionBody));
  assert.equal(new TextDecoder().decode(bytes), decisionBody);
});

test('recomputeReasonHash hashes raw bytes exactly like the agent', () => {
  const bytes = base64ToBytes(b64(decisionBody));
  assert.equal(recomputeReasonHash(bytes), expectedHash);
});

test('parseMessage tags decision/exec/unknown', () => {
  assert.equal(parseMessage(decisionMsg).kind, 'decision');
  assert.equal(parseMessage(execMsg).kind, 'exec');
  assert.equal(parseMessage({ consensus_timestamp: '1.0', message: b64('not json'), sequence_number: 1 }).kind, 'unknown');
});

test('pairDecisions verifies the hash match in-browser', () => {
  const rows = pairDecisions([decisionMsg, execMsg].map(parseMessage));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].recomputedHash, expectedHash);
  assert.equal(rows[0].hashMatch, true);
  assert.equal(rows[0].exec?.seq, 23);
});

test('pairDecisions flags a tampered reasonHash and a missing exec', () => {
  const badExec: MirrorTopicMessage = {
    consensus_timestamp: '2.0', sequence_number: 24,
    message: b64(JSON.stringify({ v: 1, type: 'exec', decisionId: 'dec-1', reasonHash: '0xdead', status: 'ok', tx: null })),
  };
  assert.equal(pairDecisions([decisionMsg, badExec].map(parseMessage))[0].hashMatch, false);
  assert.equal(pairDecisions([decisionMsg].map(parseMessage))[0].hashMatch, false); // no exec yet
});

test('a correction attaches to the original decision without rewriting its hash', () => {
  const correction: MirrorTopicMessage = {
    consensus_timestamp: '1796472983.0',
    message: b64(JSON.stringify({
      type: 'correction', corrects: { topic: '0.0.11727266', sequence: 22 },
      correctAddress: '0x0bbb', correctLabel: 'editor', recordedLabel: 'render',
    })),
    sequence_number: 78,
  };
  const [row] = pairDecisions([correction, execMsg, decisionMsg].map(parseMessage));
  assert.equal(row.correction?.seq, 78);
  assert.equal(row.correction?.body.correctLabel, 'editor');
  assert.equal(row.hashMatch, true);
  assert.equal(row.recomputedHash, expectedHash);
});
