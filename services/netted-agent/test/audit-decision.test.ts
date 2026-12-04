import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keccak256, stringToHex } from 'viem';
import { canonicalJson, prepareDecision } from '../src/hcs/log.js';
import { loadConfig } from '@netted/shared';
import { projectSnapshot, type SnapshotParams } from '../src/state/snapshot.js';
import { createTick, type AuditAdapter } from '../src/policies/decide.js';

test('the reason hash commits to precisely the auditable, trimmed UTF-8 payload', () => {
  const original = { v: 1, reason: '🚀'.repeat(240), alternatives: ['x'.repeat(1000)],
    inputs: { limit: 123n, y: 2, z: 3, a: 4, b: 'x'.repeat(500) } };
  const result = prepareDecision(original);
  const submitted = canonicalJson(result.decision);
  assert.ok(Buffer.byteLength(submitted) < 1000);
  assert.equal(result.reasonHash, keccak256(stringToHex(submitted)));
  assert.equal(JSON.parse(submitted).inputs.limit, '123');
  assert.equal(JSON.parse(submitted).alternatives, undefined);
  assert.equal(original.reason, '🚀'.repeat(240));
});


const debtor = '0x0000000000000000000000000000000000000001';
const creditor = '0x0000000000000000000000000000000000000002';
const hash = `0x${'0'.repeat(64)}` as const;
const parameters: SnapshotParams = [4000, 6000, 7500, 5000, 5_000_000n, 20_000_000n, 40_000_000n, 100,
  900n, 7500, 100_000n, 1_000_000n, 3400, 10n, 300, 10_000n, 64, 75n];

test('missing credentials and quota exhaustion fall back while pause blocks officer writes', async ({ mock }) => {
  const snapshot = projectSnapshot({
    contract: creditor, reserve: 1_000_000n, grace: 60, endSec: 700, params: parameters, nowSec: 600,
    fund: 200_000_000n, spot: 850_000n, vol5m: 0, drift5m: 0, round: 1n,
    members: [{
      address: debtor, status: 1, joinedAt: 0n, deposit: 1n, creditLimit: 1_000_000n, outstanding: 1_000_000n,
      settledVolume: 0n, cash: 0n, collateralValue: 0n, seized: 0n, seizedAtDefault: 0n, recoveryPot: 0n, lastSwap: 0,
    }],
    ious: [{ id: 1n, debtor, creditor, original: 1_000_000n, remaining: 1_000_000n, dueAt: 400n,
      createdAt: 100n, defaultedAt: 0n, state: 1, senior: false, released: false, refHash: hash }],
  });
  const messages: Record<string, unknown>[] = [];
  let writes = 0;
  const submit = async (message: object) => {
    messages.push(message as Record<string, unknown>);
    return async () => ({ topic: 'test', sequence: '1', transaction: 'audit' });
  };
  const audit: AuditAdapter = Object.assign(async (message: object) => (await submit(message))(), { submit });
  const deps = {
    audit, simulated: true, publish() {},
    execution: { async execute() { assert.equal(messages.at(-1)?.type, 'decision'); writes++; return 'tx'; } },
  };
  const tick = createTick(loadConfig({ LLM_MODE: 'always' }), deps);
  await tick.run(snapshot);
  assert.equal(messages[0].llm, 'fallback');
  assert.equal(messages[1].status, 'ok');
  tick.setPaused(true);
  await tick.run(snapshot);
  assert.equal(writes, 1);
  assert.equal(messages[2].kind, 'declare_default');
  assert.equal(messages[3].status, 'skipped');

  const fetch = mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 429, headers: { 'retry-after': '60' },
  }));
  const quotaTick = createTick(loadConfig({ LLM_MODE: 'always', LLM_PROVIDER: 'gemini', LLM_API_KEY: 'test-key' }), deps);
  await quotaTick.run(snapshot);
  await quotaTick.run(snapshot);

  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(writes, 3);
  for (const [decision, outcome] of [[messages[4], messages[5]], [messages[6], messages[7]]]) {
    assert.equal(decision.llm, 'fallback');
    assert.equal(outcome.status, 'ok');
    assert.equal(outcome.decisionId, decision.id);
    assert.equal(outcome.reasonHash, keccak256(stringToHex(canonicalJson(decision))));
  }

  const fixed = createTick(loadConfig({ LLM_MODE: 'always', LLM_API_KEY: 'test-key' }), deps);
  fixed.setPolicy('fixed');
  const fixedSnapshot = { ...snapshot, get stress(): never { throw new Error('Fixed policy read the stress model'); } };
  await fixed.run(fixedSnapshot);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(writes, 4);
  assert.equal(messages[8].policy, 'fixed');
  assert.equal(messages[8].llm, 'none');
  assert.equal(messages[9].status, 'ok');
});
